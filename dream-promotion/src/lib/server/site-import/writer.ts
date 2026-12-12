import { randomUUID } from 'node:crypto';
import { catalogError, uniqueSlug } from '@/features/catalog/catalog';
import { contrast, draftOf } from '@/features/store/theme-fields';
import { CAPS, cleanOptions, hashId, uniqueImages, type HomeFacts, type ItemKind, type SrcCollection, type SrcPage, type SrcProduct } from '@/features/site-import/types';
import {
  COLLECTION_MERGE, DELETED_NOTE, ITEM_MERGE, LINKED_NOTE, LINKED_ONLY, PAGE_MERGE, isLinkedOnly, mergeColumns, newPath, oldPath, redirectPaths,
  type ProductPlan, type RowPlan,
} from '@/features/site-import/plan';
import { wooUrls } from '@/features/site-import/woocommerce';
import { CapReached, FetchProblem, RetryLater } from './fetch';
import { PictureError, importProductPicture, importStorePicture } from './pictures';
import { actor, clip, readAll, saveItem, upsertItems, type Item } from './common';
import { planAll, stillRunning, type StepCtx } from './scan';

/**
 * Site import (2.127.0) — the import: every write of Dream the importer makes is here, in this order:
 *   plan (again, against Dream as it is now) → collections → products (+ options + variants) → product pictures → which product is in
 *   which collection → pages → page pictures → the store's settings → 301s → the report (Dream read back and compared).
 * Rules (CLAUDE.md "ייבוא אתר"):
 *  - every insert sets business_id = the job's; every select / update filters .eq('business_id', the job's); user_id / created_by = the admin
 *  - never stock_qty, never stores.status / slug / password, store_domains, payments, documents or VAT
 *  - nothing published: products and collections publish_online = false, pages published = false
 *  - crash-safe: the link (site_import_links, state 'creating', with the id chosen in the plan) is written BEFORE the row, and set to
 *    'done' after it. A retry finds the link: row there → the update path; no row → this job inserts it (with the same id); a later job
 *    skips it ("נמחק ב-Dream")
 *  - an item that fails 3 times is "failed" with the reason; the rest go on
 */
export const IMPORT_STEPS = ['plan', 'collections', 'products', 'variants', 'images', 'collection_links', 'pages', 'page_images', 'settings', 'redirects', 'report'] as const;
const PER_CALL = 25;
const MAX_ATTEMPTS = 3;
/** how often (in items) a running import asks whether it was paused / cancelled meanwhile */
const CHECK_EVERY = 10;
/** a picture is started only when it can finish (its fetch deadline + 10s) before the request's hard end (maxDuration 60s) */
export const PICTURE_ROOM_MS = CAPS.imageMs + 10_000;
const roomForPicture = (c: StepCtx) => (c.hardStop ?? Infinity) - Date.now() >= PICTURE_ROOM_MS;

interface LinkRow { id: string; dest_id: string; dest_table: string; state: 'creating' | 'done'; applied: Record<string, unknown>; first_job_id: string | null }
/** an item / link key of a redirect (source ids are ≤ 200 characters; a path can be 300) */
const redirectKey = (from: string) => (from.length <= 200 ? from : `h:${hashId(from)}`);
const pick = (o: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

async function getLink(c: StepCtx, kind: ItemKind, sid: string): Promise<LinkRow | null> {
  const { data } = await c.db.from('site_import_links').select('*').eq('business_id', c.job.business_id).eq('source_origin', c.job.source_origin)
    .eq('kind', kind).eq('source_id', sid).maybeSingle();
  return (data as LinkRow | null) ?? null;
}
/**
 * the link first ('creating'), then the row it names. `applied` is what the link says from its first write: an owner's product
 * (linked by SKU, or updated by SKU) is marked link-only already here — if the run dies before finishLink, a later run still
 * never treats it as the importer's own product.
 */
async function startLink(c: StepCtx, kind: ItemKind, sid: string, destTable: string, destId: string, applied: Record<string, unknown> = {}): Promise<LinkRow> {
  const row = { business_id: c.job.business_id, source_origin: c.job.source_origin, platform: c.job.platform, kind, source_id: sid, dest_table: destTable,
    dest_id: destId, state: 'creating', applied, first_job_id: c.job.id, last_job_id: c.job.id };
  const { data, error } = await c.db.from('site_import_links').insert(row).select('*').single();
  if (!error && data) return data as LinkRow;
  const had = await getLink(c, kind, sid);
  if (had) return had;
  throw new Error(`site_import_links: ${error?.message ?? 'not saved'}`);
}
async function finishLink(c: StepCtx, link: LinkRow, applied: Record<string, unknown>, destId?: string) {
  const patch: Record<string, unknown> = { state: 'done', applied, last_job_id: c.job.id };
  if (destId) patch.dest_id = destId;
  const { error } = await c.db.from('site_import_links').update(patch).eq('id', link.id).eq('business_id', c.job.business_id);
  if (error) throw new Error(`site_import_links: ${error.message}`);
}
/** the columns as the import last wrote them — never of a product only linked by SKU (the importer wrote none of it) */
const hasApplied = (l: LinkRow) => l.state === 'done' && !isLinkedOnly(l) && l.applied && Object.keys(l.applied).length > 0;
const MARKED = { [LINKED_ONLY]: true } as const;

/** the pending items of a kind, in the source's order — each at most once per call */
async function pending(c: StepCtx, kind: ItemKind, tried: Set<string>): Promise<Item[]> {
  const { data } = await c.db.from('site_import_items').select('*').eq('job_id', c.job.id).eq('business_id', c.job.business_id).eq('kind', kind).eq('state', 'pending')
    .lt('attempts', MAX_ATTEMPTS).order('position', { ascending: true }).order('id', { ascending: true }).limit(PER_CALL + tried.size);
  return ((data ?? []) as Item[]).filter((i) => !tried.has(i.id)).slice(0, PER_CALL);
}
/** one item, its failures counted (a request the site asked to slow down, or a cap, stops the whole step) */
async function each(c: StepCtx, kind: ItemKind, work: (it: Item) => Promise<Partial<Item>>, o: { picture?: boolean } = {}): Promise<boolean> {
  const tried = new Set<string>();
  while (Date.now() < c.deadline) {
    if (!(await stillRunning(c))) return false;
    const list = await pending(c, kind, tried);
    if (!list.length) {
      // only items that failed in this call are left: the next run tries them again (an item fails for good after 3 attempts)
      if (!tried.size) return true;
      const { data: left } = await c.db.from('site_import_items').select('id').eq('job_id', c.job.id).eq('business_id', c.job.business_id).eq('kind', kind)
        .eq('state', 'pending').lt('attempts', MAX_ATTEMPTS).limit(1);
      return !((left ?? []) as unknown[]).length;
    }
    for (const it of list) {
      if (Date.now() >= c.deadline) return false;
      if (o.picture && !roomForPicture(c)) return false;
      c.worked = (c.worked ?? 0) + 1;
      if (c.worked % CHECK_EVERY === 0 && !(await stillRunning(c))) return false;
      tried.add(it.id);
      try {
        const patch = await work(it);
        await saveItem(c.db, c.job, it.id, { attempts: it.attempts + 1, ...patch });
      } catch (e: any) {
        if (e instanceof RetryLater || e instanceof CapReached) throw e;
        const attempts = it.attempts + 1;
        await saveItem(c.db, c.job, it.id, { attempts, state: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', reason: clip(e, 500) });
      }
    }
  }
  return false;
}
const itemOf = async (c: StepCtx, kind: ItemKind, sid: string): Promise<Item | null> => {
  const { data } = await c.db.from('site_import_items').select('*').eq('job_id', c.job.id).eq('business_id', c.job.business_id).eq('kind', kind).eq('source_id', sid).maybeSingle();
  return (data as Item | null) ?? null;
};
const DONE_STATES = ['created', 'updated', 'unchanged'];

// ---- collections, pages: one row each ----------------------------------------------------------------------------------------
async function writeRow(c: StepCtx, it: Item, table: 'catalog_collections' | 'store_pages', merge: readonly string[]): Promise<Partial<Item>> {
  const plan = it.plan as RowPlan;
  if (!plan || plan.action === 'skip') return { state: 'skipped', reason: plan?.reason ?? 'לא בתוכנית' };
  const b = c.job.business_id;
  const link = (await getLink(c, it.kind, it.source_id)) ?? await startLink(c, it.kind, it.source_id, table, plan.destId ?? randomUUID());
  const { data: row } = await c.db.from(table).select('*').eq('id', link.dest_id).eq('business_id', b).maybeSingle();
  if (!row) {
    if (link.state === 'done' && link.first_job_id !== c.job.id) return { state: 'skipped', reason: DELETED_NOTE, dest_table: table, dest_id: link.dest_id };
    if (!plan.cols || !('slug' in plan.cols)) return { state: 'skipped', reason: DELETED_NOTE };
    const extra = table === 'store_pages' ? { store_id: c.job.store_id, created_by: actor(c.job) } : { user_id: actor(c.job) };
    let cols = { ...plan.cols };
    let { error } = await c.db.from(table).insert({ ...cols, ...extra, id: link.dest_id, business_id: b });
    if (error && /slug|duplicate/i.test(`${error.message} ${(error as any).code}`)) {
      // the address was taken in Dream since the plan: the next free one
      const field = table === 'store_pages' ? 'store_id' : 'business_id';
      const { data: taken } = await c.db.from(table).select('slug').eq('business_id', b).eq(field, table === 'store_pages' ? c.job.store_id : b);
      cols = { ...cols, slug: uniqueSlug(String(cols.slug), ((taken ?? []) as { slug: string }[]).map((t) => t.slug)) };
      ({ error } = await c.db.from(table).insert({ ...cols, ...extra, id: link.dest_id, business_id: b }));
    }
    if (error) throw new Error(error.message);
    await finishLink(c, link, pick(cols, merge));
    return { state: 'created', reason: plan.notes.join(' · ').slice(0, 500) || null, dest_table: table, dest_id: link.dest_id };
  }
  const m = mergeColumns(pick(plan.cols ?? {}, merge), hasApplied(link) ? link.applied : null, row as Record<string, unknown>);
  if (Object.keys(m.write).length) {
    const { error } = await c.db.from(table).update(m.write).eq('id', link.dest_id).eq('business_id', b);
    if (error) throw new Error(error.message);
  }
  await finishLink(c, link, m.applied);
  const mine = link.first_job_id === c.job.id && link.state === 'creating';
  const notes = [...plan.notes, ...(m.kept.length ? [`שינויים שנעשו ב-Dream נשמרו (${m.kept.join(', ')})`] : [])];
  return { state: mine ? 'created' : Object.keys(m.write).length ? 'updated' : 'unchanged', reason: notes.join(' · ').slice(0, 500) || null, dest_table: table, dest_id: link.dest_id };
}

// ---- a product, its options and variants ------------------------------------------------------------------------------------------
async function writeProduct(c: StepCtx, it: Item, sort: { next: number }): Promise<Partial<Item>> {
  const plan = it.plan as ProductPlan | null;
  const b = c.job.business_id;
  if (!plan || plan.action === 'skip') {
    await skipChildren(c, it.source_id, plan?.reason ?? 'המוצר דולג');
    return { state: 'skipped', reason: plan?.reason ?? 'לא בתוכנית', ...(plan?.destId ? { dest_table: 'catalog_items', dest_id: plan.destId } : {}) };
  }
  const linked = async (link: LinkRow) => {
    // marked link-only (in `applied` — the link's state is creating / done only), so a later run never writes to the owner's product
    if (link.state !== 'done' || isLinkedOnly(link)) await finishLink(c, link, { [LINKED_ONLY]: true });
    await skipChildren(c, it.source_id, 'המוצר קיים ב-Dream — לא שונה');
    return { state: 'linked' as const, reason: plan.reason ?? LINKED_NOTE, dest_table: 'catalog_items', dest_id: link.dest_id };
  };
  if (plan.action === 'link') return linked((await getLink(c, 'product', it.source_id)) ?? await startLink(c, 'product', it.source_id, 'catalog_items', plan.destId!, { ...MARKED }));
  // a new link of an 'update' is an owner's product found by SKU ("update by SKU"): link-only from its first write
  const link = (await getLink(c, 'product', it.source_id))
    ?? await startLink(c, 'product', it.source_id, 'catalog_items', plan.destId!, plan.action === 'create' ? {} : { ...MARKED });
  // an owner's product linked by SKU is never written to (whatever the plan says), unless "update by SKU" is ticked
  if (isLinkedOnly(link) && !cleanOptions(c.job.options).updateBySku) return linked(link);
  const { data: row } = await c.db.from('catalog_items').select('*').eq('id', link.dest_id).eq('business_id', b).maybeSingle();
  let state: 'created' | 'updated' | 'unchanged';
  let applied: Record<string, unknown>;
  const notes = [...plan.notes];
  if (!row) {
    // an owner's product (link-only, found by SKU) that is gone from Dream is never re-created by the import
    if (isLinkedOnly(link) || (link.state === 'done' && link.first_job_id !== c.job.id)) { await skipChildren(c, it.source_id, DELETED_NOTE); return { state: 'skipped', reason: DELETED_NOTE, dest_table: 'catalog_items', dest_id: link.dest_id }; }
    let cols = { ...plan.cols! };
    const ins = () => c.db.from('catalog_items').insert({ ...cols, id: link.dest_id, business_id: b, user_id: actor(c.job), sort: sort.next });
    let { error } = await ins();
    if (error && /slug/i.test(error.message)) {
      const { data: taken } = await c.db.from('catalog_items').select('slug').eq('business_id', b);
      cols = { ...cols, slug: uniqueSlug(String(cols.slug), ((taken ?? []) as { slug: string | null }[]).map((t) => t.slug ?? '')) };
      ({ error } = await ins());
    }
    if (error) throw new Error(catalogError(error) ?? error.message);
    sort.next++;
    state = 'created';
    applied = pick(cols, ITEM_MERGE);
  } else {
    const m = mergeColumns(pick(plan.cols ?? {}, ITEM_MERGE), hasApplied(link) ? link.applied : null, row as Record<string, unknown>);
    if (Object.keys(m.write).length) {
      const { error } = await c.db.from('catalog_items').update(m.write).eq('id', link.dest_id).eq('business_id', b);
      if (error) throw new Error(catalogError(error) ?? error.message);
    }
    if (m.kept.length) notes.push(`שינויים שנעשו ב-Dream נשמרו (${m.kept.join(', ')})`);
    // 'created' only for a row this import inserted: here, a retry of this job's own create whose insert went in before a crash.
    // An owner's product (updated by SKU) is never 'created'.
    const ownCreate = plan.action === 'create' && !isLinkedOnly(link) && link.first_job_id === c.job.id && link.state === 'creating';
    state = ownCreate ? 'created' : Object.keys(m.write).length ? 'updated' : 'unchanged';
    // an owner's product stays link-only after an "update by SKU" run: a later run without the tick never writes to it (owner decision)
    applied = isLinkedOnly(link) ? { ...m.applied, ...MARKED } : m.applied;
  }
  // options: only positions the product does not have yet (an owner's options are never changed)
  if (plan.options.length) {
    const { data: have } = await c.db.from('catalog_options').select('position').eq('item_id', link.dest_id).eq('business_id', b);
    const taken = new Set(((have ?? []) as { position: number }[]).map((o) => o.position));
    const add = plan.options.map((o, i) => ({ business_id: b, item_id: link.dest_id, position: i + 1, name: o.name, choices: o.choices, created_by: actor(c.job) }))
      .filter((o) => !taken.has(o.position) && o.choices.length);
    if (add.length) { const { error } = await c.db.from('catalog_options').insert(add); if (error) throw new Error(catalogError(error) ?? error.message); }
  }
  // variants: by (item, option1..3), never deleted
  let vn = 0;
  for (const v of plan.variants) {
    const vit = await itemOf(c, 'variant', v.sourceId);
    if (vit && (vit.state !== 'pending' || vit.attempts >= MAX_ATTEMPTS)) continue;
    try {
      const r = await writeVariant(c, link.dest_id, v, (vit?.plan as any)?.destId ?? randomUUID(), vn++);
      if (vit) await saveItem(c.db, c.job, vit.id, { state: r.state, reason: r.reason, dest_table: 'catalog_variants', dest_id: r.id, attempts: vit.attempts + 1 });
    } catch (e) {
      if (e instanceof RetryLater || e instanceof CapReached) throw e;
      // like each(): pending again, failed for good only on the 3rd attempt (the 'variants' step tries it again — retryVariant)
      const attempts = (vit?.attempts ?? 0) + 1;
      if (vit) await saveItem(c.db, c.job, vit.id, { state: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', reason: clip(e, 500), attempts });
      notes.push(`וריאנט ${v.key.filter(Boolean).join(' / ')}: ${clip(e, 120)}`);
    }
  }
  await finishLink(c, link, applied);
  return { state, reason: notes.join(' · ').slice(0, 500) || null, dest_table: 'catalog_items', dest_id: link.dest_id };
}

async function writeVariant(c: StepCtx, itemId: string, v: ProductPlan['variants'][number], destId: string, position: number) {
  const b = c.job.business_id;
  const link = (await getLink(c, 'variant', v.sourceId)) ?? await startLink(c, 'variant', v.sourceId, 'catalog_variants', destId);
  // (item, option1..3) — a missing option is NULL, which only .is() matches
  let q = c.db.from('catalog_variants').select('*').eq('item_id', itemId).eq('business_id', b);
  for (const [n, val] of v.key.entries()) q = val == null ? q.is(`option${n + 1}`, null) : q.eq(`option${n + 1}`, val);
  const { data: same } = await q.maybeSingle();
  const cols = { price: v.cols.price, online_price: v.cols.online_price, sku: v.cols.sku };
  if (same) {
    const m = mergeColumns(cols, hasApplied(link) && link.dest_id === (same as any).id ? link.applied : null, same as Record<string, unknown>);
    if (Object.keys(m.write).length) {
      const { error } = await c.db.from('catalog_variants').update(m.write).eq('id', (same as any).id).eq('business_id', b);
      if (error) throw new Error(catalogError(error) ?? error.message);
    }
    await finishLink(c, link, m.applied, (same as any).id);
    return { id: (same as any).id as string, state: (link.state === 'creating' && link.first_job_id === c.job.id ? 'created' : Object.keys(m.write).length ? 'updated' : 'unchanged') as Item['state'], reason: m.kept.length ? `שינויים שנעשו ב-Dream נשמרו (${m.kept.join(', ')})` : null };
  }
  if (link.state === 'done' && link.first_job_id !== c.job.id) return { id: link.dest_id, state: 'skipped' as const, reason: DELETED_NOTE };
  const { error } = await c.db.from('catalog_variants').insert({ id: link.dest_id, business_id: b, item_id: itemId, option1: v.key[0], option2: v.key[1], option3: v.key[2],
    ...v.cols, position, created_by: actor(c.job) });
  if (error) throw new Error(catalogError(error) ?? error.message);
  await finishLink(c, link, cols);
  return { id: link.dest_id, state: 'created' as const, reason: v.stock ? `מלאי באתר המקור: ${v.stock} (לא יובא)` : null };
}

/** a variant that failed with its product: tried again (up to 3 attempts in all) once every product is written */
async function retryVariant(c: StepCtx, it: Item): Promise<Partial<Item>> {
  const parent = await itemOf(c, 'product', it.parent_source_id ?? '');
  if (!parent?.dest_id || !DONE_STATES.includes(parent.state)) return { state: 'skipped', reason: 'המוצר לא נוצר' };
  const v = it.plan as ProductPlan['variants'][number] & { destId?: string };
  const { data: have } = await c.db.from('catalog_variants').select('id').eq('item_id', parent.dest_id).eq('business_id', c.job.business_id);
  const r = await writeVariant(c, parent.dest_id, v, v.destId ?? randomUUID(), ((have ?? []) as unknown[]).length);
  return { state: r.state, reason: r.reason, dest_table: 'catalog_variants', dest_id: r.id };
}

/**
 * A picture's address: an old WordPress content's http:// is tried as https:// (requests are https only). When that fails it is
 * skipped at once with the reason — never three tries of the same refusal.
 */
const HTTP_NOTE = 'התמונה בכתובת http:// (לא מאובטחת) — ניסינו אותה ב-https:// והיא לא נטענה; דולגה';
const httpsOf = (src: string) => src.replace(/^http:\/\//i, 'https://');
async function pictureOrSkip(src: string, run: (src: string) => Promise<Partial<Item>>): Promise<Partial<Item>> {
  if (!/^http:\/\//i.test(src)) return run(src);
  try { return await run(httpsOf(src)); } catch (e) {
    if (e instanceof RetryLater || e instanceof CapReached || !(e instanceof FetchProblem || e instanceof PictureError)) throw e;
    return { state: 'skipped', reason: `${HTTP_NOTE} (${clip(e, 120)})`.slice(0, 500) };
  }
}

/** a skipped / linked product: its variants and pictures are skipped with it */
async function skipChildren(c: StepCtx, parent: string, reason: string) {
  await c.db.from('site_import_items').update({ state: 'skipped', reason: reason.slice(0, 500) }).eq('job_id', c.job.id).eq('business_id', c.job.business_id)
    .eq('parent_source_id', parent).eq('state', 'pending').in('kind', ['variant', 'image']);
}

// ---- the steps --------------------------------------------------------------------------------------------------------------------
/** one call of the import: as much as fits before the deadline. true = the import is complete. */
export async function importStep(c: StepCtx): Promise<boolean> {
  const b = c.job.business_id;
  while (Date.now() < c.deadline) {
    // every step (also settings, collection_links, redirects, report) first asks: still this runner's, still importing?
    if (!(await stillRunning(c))) return false;
    const step = c.cursor.step;
    const advance = () => { c.cursor.step = IMPORT_STEPS[IMPORT_STEPS.indexOf(step as any) + 1] ?? 'report'; c.cursor.i = 0; };
    if (step === 'plan') { if (!(await planAll(c, 'import'))) return false; advance(); continue; }
    if (step === 'collections') { if (!(await each(c, 'collection', (it) => writeRow(c, it, 'catalog_collections', COLLECTION_MERGE)))) return false; advance(); continue; }
    if (step === 'products') {
      const { data: last } = await c.db.from('catalog_items').select('sort').eq('business_id', b).order('sort', { ascending: false }).limit(1);
      const sort = { next: Number(((last ?? []) as { sort: number }[])[0]?.sort ?? 0) + 1 };
      if (!(await each(c, 'product', (it) => writeProduct(c, it, sort)))) return false;
      advance(); continue;
    }
    if (step === 'variants') { if (!(await each(c, 'variant', (it) => retryVariant(c, it)))) return false; advance(); continue; }
    if (step === 'images') {
      const ok = await each(c, 'image', async (it) => {
        const parent = await itemOf(c, 'product', it.parent_source_id ?? '');
        if (!parent?.dest_id || !DONE_STATES.includes(parent.state)) return { state: 'skipped', reason: 'המוצר לא נוצר' };
        const had = await getLink(c, 'image', it.source_id);
        if (had?.state === 'done') return { state: 'unchanged', dest_table: 'catalog_media', dest_id: had.dest_id };
        const plan = it.plan as { uploadId: string; src: string; alt: string; variantIds: string[] };
        let variantId: string | null = null;
        for (const sv of plan.variantIds ?? []) { const l = await getLink(c, 'variant', sv); if (l?.state === 'done') { variantId = l.dest_id; break; } }
        return pictureOrSkip(plan.src, async (src) => {
          const media = await importProductPicture(c.db, c.fetcher, { business: b, item: parent.dest_id!, uploadId: plan.uploadId, src, alt: plan.alt, variantId, userId: actor(c.job) });
          const link = await startLink(c, 'image', it.source_id, 'catalog_media', String(media.id));
          await finishLink(c, link, { path: media.path }, String(media.id));
          return { state: 'created', dest_table: 'catalog_media', dest_id: String(media.id), reason: null };
        });
      }, { picture: true });
      if (!ok) return false; advance(); continue;
    }
    if (step === 'collection_links') {
      const colls = (await readAll<Item>(() => c.db.from('site_import_items').select('id, source_id, state, dest_id, source').eq('job_id', c.job.id).eq('business_id', b).eq('kind', 'collection').order('position')))
        .filter((x) => x.dest_id && DONE_STATES.includes(x.state));
      const prods = (await readAll<Item>(() => c.db.from('site_import_items').select('source_id, state, dest_id, plan').eq('job_id', c.job.id).eq('business_id', b).eq('kind', 'product')))
        .filter((x) => x.dest_id && DONE_STATES.includes(x.state));
      for (let i = c.cursor.i ?? 0; i < colls.length; i++) {
        if (Date.now() >= c.deadline || !(await stillRunning(c))) { c.cursor.i = i; return false; }
        const col = colls[i];
        const rows = prods.filter((p) => ((p.plan as ProductPlan | null)?.collections ?? []).includes(col.source_id))
          .map((p, n) => ({ collection_id: col.dest_id, item_id: p.dest_id, business_id: b, position: n }));
        if (rows.length) {
          const { error } = await c.db.from('catalog_collection_items').upsert(rows, { onConflict: 'collection_id,item_id', ignoreDuplicates: true });
          if (error) await saveItem(c.db, c.job, col.id, { reason: clip(`המוצרים לא שויכו לקטגוריה: ${error.message}`, 500) });
        }
      }
      advance(); continue;
    }
    if (step === 'pages') { if (!(await each(c, 'page', (it) => writeRow(c, it, 'store_pages', PAGE_MERGE)))) return false; advance(); continue; }
    if (step === 'page_images') {
      const ok = await each(c, 'page_image', async (it) => {
        const page = await itemOf(c, 'page', it.parent_source_id ?? '');
        if (!page?.dest_id || !DONE_STATES.includes(page.state)) return { state: 'skipped', reason: 'העמוד לא נוצר' };
        if ((await getLink(c, 'page_image', it.source_id))?.state === 'done') return { state: 'unchanged' };
        let src = String((it.source as any).src ?? '');
        const wp = /^wp-media:(\d+)$/.exec(src);
        if (wp) {
          const r = await c.fetcher.json(wooUrls.media(c.job.source_origin, wp[1]));
          src = String((r.body as any)?.source_url ?? '');
          if (!/^https?:\/\//.test(src)) return { state: 'skipped', reason: 'התמונה לא נמצאה באתר המקור' };
        }
        return pictureOrSkip(src, async (from) => {
          const url = await importStorePicture(c.db, c.fetcher, { business: b, uploadId: (it.plan as any).uploadId, src: from });
          const link = await startLink(c, 'page_image', it.source_id, 'stores', c.job.store_id);
          await finishLink(c, link, { url });
          return { state: 'created', compare: { url, page: (page.source as SrcPage).title }, reason: 'התמונה הועתקה לתמונות החנות — להוסיף לעמוד בעורך' };
        });
      }, { picture: true });
      if (!ok) return false; advance(); continue;
    }
    if (step === 'settings') {
      if (!roomForPicture(c)) return false;   // the logo may be fetched: only with the time for a picture
      await applySettings(c); advance(); continue;
    }
    if (step === 'redirects') { if (!(await writeRedirects(c))) return false; advance(); continue; }
    if (step === 'report') { if (!(await report(c))) return false; return true; }
    throw new Error(`unknown import step ${step}`);
  }
  return false;
}

// ---- the store's settings: only into an empty field of a draft store, only when ticked; else suggestions ----------------------------
async function applySettings(c: StepCtx) {
  const b = c.job.business_id;
  const it = (await readAll<Item>(() => c.db.from('site_import_items').select('*').eq('job_id', c.job.id).eq('business_id', b).eq('kind', 'setting')))[0];
  if (!it || it.state !== 'pending') return;
  const facts = it.source as HomeFacts;
  const opts = cleanOptions(c.job.options);
  const { data: store } = await c.db.from('stores').select('id, status, logo_url, phone, whatsapp, email').eq('id', c.job.store_id).eq('business_id', b).maybeSingle();
  const applied: string[] = [], suggestions: string[] = [];
  const compare: Record<string, unknown> = {};
  const draft = (store as any)?.status === 'draft';
  const fill = async (col: 'logo_url' | 'phone' | 'whatsapp' | 'email', value: string, ticked: boolean, label: string) => {
    if (!value) return;
    if (!ticked || !draft || (store as any)?.[col]) { suggestions.push(`${label}: ${value}`); return; }
    // conditional: still empty at the moment of the write
    const { data, error } = await c.db.from('stores').update({ [col]: value }).eq('id', c.job.store_id).eq('business_id', b).eq(col, '').select('id');
    if (!error && ((data ?? []) as unknown[]).length) { applied.push(label); compare[col] = { before: '', after: value }; } else suggestions.push(`${label}: ${value}`);
  };
  try {
    if (facts.logo) {
      if (opts.applyLogo && draft && !(store as any)?.logo_url) {
        // the upload id is kept in the item's plan BEFORE the picture, so a retry writes the same folder (no orphan files)
        let uploadId = (it.plan as any)?.logoUpload as string | undefined;
        if (!uploadId) {
          uploadId = randomUUID();
          await saveItem(c.db, c.job, it.id, { plan: { ...(it.plan ?? {}), logoUpload: uploadId } });
          it.plan = { ...(it.plan ?? {}), logoUpload: uploadId };
        }
        const url = await importStorePicture(c.db, c.fetcher, { business: b, uploadId, src: httpsOf(facts.logo) });
        await fill('logo_url', url, true, 'לוגו');
      } else suggestions.push(`לוגו: ${facts.logo}`);
    }
  } catch (e) { suggestions.push(`לוגו: ${facts.logo} (${clip(e, 80)})`); }
  await fill('phone', facts.phone, opts.applyContact, 'טלפון');
  await fill('whatsapp', facts.whatsapp, opts.applyContact, 'וואטסאפ');
  await fill('email', facts.email, opts.applyContact, 'מייל');
  // colours: only into the DRAFT theme version, only with enough contrast against its background; the old value kept for a revert
  const found = (['primary', 'accent'] as const).filter((k) => facts.colors?.[k]);
  if (found.length) {
    const { data: tv } = await c.db.from('store_theme_versions').select('id, template, settings').eq('store_id', c.job.store_id).eq('business_id', b).eq('status', 'draft').maybeSingle();
    if (opts.applyColors && draft && tv) {
      const settings = ((tv as any).settings ?? {}) as Record<string, any>;
      const current = draftOf((tv as any).template, settings).colors;
      const next: Record<string, string> = {};
      for (const k of found) {
        const v = facts.colors[k];
        if (contrast(v, current.background) >= 4.5) next[k] = v; else suggestions.push(`צבע ${k === 'primary' ? 'ראשי' : 'משני'} ${v} — ניגוד נמוך מול הרקע, לא הוחל`);
      }
      if (Object.keys(next).length) {
        const { error } = await c.db.from('store_theme_versions').update({ settings: { ...settings, colors: { ...(settings.colors ?? {}), ...next } } })
          .eq('id', (tv as any).id).eq('business_id', b).eq('status', 'draft');
        if (!error) { applied.push('צבעים'); compare.colors = { before: Object.fromEntries(Object.keys(next).map((k) => [k, (settings.colors ?? {})[k] ?? null])), after: next, version: (tv as any).id }; }
      }
    } else for (const k of found) suggestions.push(`צבע ${k === 'primary' ? 'ראשי' : 'משני'}: ${facts.colors[k]}`);
  }
  if (facts.socials?.length) suggestions.push(`רשתות חברתיות (אין שדה ב-Dream): ${facts.socials.join(' · ')}`);
  await saveItem(c.db, c.job, it.id, {
    state: applied.length ? 'updated' : 'skipped', attempts: it.attempts + 1, dest_table: applied.length ? 'stores' : null, dest_id: applied.length ? c.job.store_id : null,
    reason: (applied.length ? `הוחל: ${applied.join(', ')}` : 'הצעות בלבד — לא הוחל').slice(0, 500), compare: { ...compare, applied, suggestions },
  });
}

// ---- 301s: from the old addresses to the new ones (they work once the domain points to Dream) ----------------------------------------
async function writeRedirects(c: StepCtx): Promise<boolean> {
  const b = c.job.business_id;
  const things = (await readAll<Item>(() => c.db.from('site_import_items').select('kind, source_id, source_url, source, state, dest_id, position').eq('job_id', c.job.id).eq('business_id', b)
    .in('kind', ['product', 'collection', 'page']).order('position'))).filter((x) => x.dest_id && DONE_STATES.includes(x.state));
  if (!things.length) return true;
  const slugs = new Map<string, string>();
  for (const [table, kind] of [['catalog_items', 'product'], ['catalog_collections', 'collection'], ['store_pages', 'page']] as const) {
    const ids = things.filter((t) => t.kind === kind).map((t) => t.dest_id!);
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await c.db.from(table).select('id, slug').eq('business_id', b).in('id', ids.slice(i, i + 200));
      for (const r of (data ?? []) as { id: string; slug: string | null }[]) if (r.slug) slugs.set(r.id, r.slug);
    }
  }
  const rows: { kind: ItemKind; source_id: string; source: any; position: number; state: 'pending' }[] = [];
  const seen = new Set<string>();
  for (const t of things) {
    const slug = slugs.get(t.dest_id!);
    if (!slug) continue;
    const src = t.source as SrcProduct | SrcCollection | SrcPage;
    const kind = t.kind as 'product' | 'collection' | 'page';
    const r = redirectPaths(oldPath(c.job.platform, kind, { url: t.source_url ?? (src as any).url ?? '', slug: (src as any).slug ?? '' }, c.job.source_origin), newPath(kind, slug));
    if (!r.ok || seen.has(r.from)) continue;
    seen.add(r.from);
    rows.push({ kind: 'redirect', source_id: redirectKey(r.from), source: { from: r.from, to: r.to, of: t.source_id }, position: t.position, state: 'pending' });
  }
  const existing = new Set((await readAll<Item>(() => c.db.from('site_import_items').select('source_id').eq('job_id', c.job.id).eq('business_id', b).eq('kind', 'redirect'))).map((x) => x.source_id));
  const fresh = rows.filter((r) => !existing.has(r.source_id));
  if (fresh.length) await upsertItems(c.db, c.job, fresh);
  return each(c, 'redirect', async (it) => {
    const { from, to } = it.source as { from: string; to: string };
    const { data: have } = await c.db.from('store_redirects').select('id, to_path').eq('store_id', c.job.store_id).eq('business_id', b).eq('from_path', from).maybeSingle();
    const link = await getLink(c, 'redirect', redirectKey(from));
    if (have) {
      if (!link) return { state: 'skipped', reason: 'כבר יש הפניה מהכתובת הזו (של בעל העסק) — לא שונתה' };
      if ((link.applied as any)?.to_path && (have as any).to_path !== (link.applied as any).to_path) return { state: 'skipped', reason: 'ההפניה שונתה ב-Dream — לא נגענו' };
      if ((have as any).to_path === to) { await finishLink(c, link, { to_path: to }, (have as any).id); return { state: 'unchanged', dest_table: 'store_redirects', dest_id: (have as any).id }; }
      const { error } = await c.db.from('store_redirects').update({ to_path: to }).eq('id', (have as any).id).eq('business_id', b).eq('store_id', c.job.store_id);
      if (error) throw new Error(error.message);
      await finishLink(c, link, { to_path: to }, (have as any).id);
      return { state: 'updated', dest_table: 'store_redirects', dest_id: (have as any).id };
    }
    if (link?.state === 'done' && link.first_job_id !== c.job.id) return { state: 'skipped', reason: 'ההפניה נמחקה ב-Dream — לא נוצרה מחדש' };
    const l = link ?? await startLink(c, 'redirect', redirectKey(from), 'store_redirects', randomUUID());
    const { error } = await c.db.from('store_redirects').insert({ id: l.dest_id, business_id: b, store_id: c.job.store_id, from_path: from, to_path: to, auto: false, created_by: actor(c.job) });
    if (error) throw new Error(error.message);
    await finishLink(c, l, { to_path: to });
    return { state: 'created', dest_table: 'store_redirects', dest_id: l.dest_id };
  });
}

// ---- the report: Dream read back, compared with what the source said ----------------------------------------------------------------
async function report(c: StepCtx): Promise<boolean> {
  const b = c.job.business_id;
  const prods = (await readAll<Item>(() => c.db.from('site_import_items').select('id, source_id, state, dest_id, plan, source, compare').eq('job_id', c.job.id).eq('business_id', b).eq('kind', 'product')))
    .filter((x) => x.dest_id && DONE_STATES.includes(x.state) && !x.compare);
  for (const p of prods) {
    if (Date.now() >= c.deadline) return false;
    const { data: row } = await c.db.from('catalog_items').select('id, name, price, compare_at_price, sku, description, publish_online, active, slug').eq('id', p.dest_id!).eq('business_id', b).maybeSingle();
    const { data: media } = await c.db.from('catalog_media').select('id').eq('item_id', p.dest_id!).eq('business_id', b);
    const { data: vars } = await c.db.from('catalog_variants').select('id').eq('item_id', p.dest_id!).eq('business_id', b);
    const plan = p.plan as ProductPlan;
    const src = p.source as SrcProduct;
    const mism: string[] = [];
    if (!row) mism.push('המוצר לא נמצא ב-Dream');
    else {
      const r = row as any;
      if (plan.cols && String(r.name) !== String(plan.cols.name)) mism.push('שם');
      if (plan.cols && Number(r.price) !== Number(plan.cols.price)) mism.push('מחיר');
      if (plan.cols && (r.compare_at_price == null ? null : Number(r.compare_at_price)) !== (plan.cols.compare_at_price == null ? null : Number(plan.cols.compare_at_price))) mism.push('מחיר לפני הנחה');
      if (plan.cols && String(r.sku ?? '') !== String(plan.cols.sku ?? '')) mism.push('מק״ט');
      if (r.publish_online) mism.push('מפורסם באתר');
    }
    const pictures = ((media ?? []) as unknown[]).length, variants = ((vars ?? []) as unknown[]).length;
    const wantPics = Math.min(uniqueImages(src.images).length, 12);
    if (pictures < wantPics) mism.push(`תמונות ${pictures}/${wantPics}`);
    if (variants < plan.variants.length) mism.push(`וריאנטים ${variants}/${plan.variants.length}`);
    await saveItem(c.db, c.job, p.id, { compare: {
      ok: mism.length === 0, mismatches: mism, name: (row as any)?.name ?? null, slug: (row as any)?.slug ?? null,
      source: { name: src.name, price: src.price, regular: src.regular, sku: src.sku, images: src.images.length, variants: src.variants.length, stock: src.stock },
      dream: row ? { price: Number((row as any).price), compare: (row as any).compare_at_price, sku: (row as any).sku, images: pictures, variants, published: (row as any).publish_online } : null,
    } });
  }
  return true;
}
