import { randomUUID } from 'node:crypto';
import { WOO_PER_PAGE, wooCategory, wooPage, wooProduct, wooUrls, wooVariation, wooVariationImages, skipCategory } from '@/features/site-import/woocommerce';
import { memberIds, shopifyCollection, shopifyCurrency, shopifyPage, shopifyProduct, shopifyUrls } from '@/features/site-import/shopify';
import { homeFacts } from '@/features/site-import/home';
import { lowestPrice, priceCents } from '@/features/site-import/money';
import {
  ACTION_HE, SkuBook, emptyCounts, imageSourceId, linkKey, pageImageSourceId, planCollection, planPage, planProduct, splitIfTooBig,
  type Counts, type DreamState, type LinkInfo, type ProductPlan, type RowPlan,
} from '@/features/site-import/plan';
import { CAPS, cleanOptions, type Finding, type HomeFacts, type ItemKind, type SrcCollection, type SrcPage, type SrcProduct } from '@/features/site-import/types';
import { CapReached, FetchProblem, type SiteFetcher } from './fetch';
import { readAll, upsertItems, type Cursor, type Db, type Item, type Job } from './common';

/**
 * Site import (2.127.0) — the scan: reads the source site step by step (a step stops at its deadline and the runner calls it again
 * — the cursor says where it got to) and writes ONLY the job's own rows (site_import_items, and the job's scan / cursor). The
 * preview is its result; nothing of Dream is written until the admin confirms.
 */
export interface StepCtx {
  db: Db; job: Job; fetcher: SiteFetcher;
  /** when to stop starting work (the runner's budget, ~40s) */
  deadline: number;
  cursor: Cursor;
  /** the request's hard end (maxDuration 60s): a picture is not started without its time before it */
  hardStop?: number;
  /** is the job still this runner's and still running? (asked every few items of the import; a pause / cancel stops the step) */
  alive?: () => Promise<boolean>;
  /** set once alive() said no */
  stopped?: boolean;
  /** items worked on in this call (for asking alive() every few) */
  worked?: number;
}

/**
 * still this runner's job, still running? (a pause / cancel / rescan clears the lease and changes the status). Once false the
 * step stops; the runner's saves are conditional on its lease, so they then change nothing (the cancel's message stays).
 */
export async function stillRunning(c: StepCtx): Promise<boolean> {
  if (c.stopped) return false;
  if (!c.alive) return true;
  if (!(await c.alive())) c.stopped = true;
  return !c.stopped;
}

/** the plan step made no progress in 3 calls in a row (its reads alone take the whole budget): the job fails, it never loops */
export class PlanStalled extends CapReached {}
export const PLAN_STALLED = 'התכנון של הייבוא לא התקדם בשלושה צעדים ברצף (יותר מדי פריטים לצעד אחד) — העבודה נעצרה. אפשר לנסות "סריקה מחדש", ואם זה חוזר — לפנות לתמיכה.';
export const UNKNOWN_CURRENCY = 'לא ידוע באיזה מטבע המחירים באתר המקור — לא מייבאים';
const MAX_PLAN_STALLS = 3;

/**
 * The items the plan needs, by kind, with only the columns it uses: products, collections and pages with their source (it is
 * planned again); the setting and the forms for the preview; variants and pictures without it (the plan writes their source
 * again) — only what carries over (ids, state, reason, the old plan's ids, parent, address, position). Redirects not at all.
 */
const FULL_COLS = 'id, kind, source_id, parent_source_id, source_url, position, source, plan, state, reason';
const LIGHT_COLS = 'id, kind, source_id, parent_source_id, source_url, position, plan, state, reason';
async function planItems(db: Db, job: Job): Promise<Item[]> {
  const of = (cols: string, kinds: ItemKind[]) => readAll<Item>(() => db.from('site_import_items').select(cols).eq('job_id', job.id).eq('business_id', job.business_id)
    .in('kind', kinds).order('position', { ascending: true }).order('id', { ascending: true }));
  const [full, light] = await Promise.all([of(FULL_COLS, ['collection', 'product', 'page', 'setting', 'form']), of(LIGHT_COLS, ['variant', 'image', 'page_image'])]);
  return [...full, ...light];
}

const STEPS = {
  woocommerce: ['home', 'categories', 'products', 'variations', 'pages', 'finish'],
  shopify: ['home', 'collections', 'members', 'products', 'pages', 'finish'],
} as const;
const next = (c: StepCtx) => {
  const list = STEPS[c.job.platform] as readonly string[];
  c.cursor.step = list[list.indexOf(c.cursor.step) + 1] ?? 'finish';
  c.cursor.page = 1; c.cursor.i = 0; c.cursor.j = 0;
};
/** a paged list: WordPress answers 400 (rest_post_invalid_page_number) for a page past the last one — that is the end, not a problem */
export async function pageJson(c: Pick<StepCtx, 'fetcher' | 'cursor' | 'job'>, url: string): Promise<{ status: number; body: unknown }> {
  try { return await c.fetcher.json(url); } catch (e) {
    if (e instanceof FetchProblem && e.status === 400 && c.job.platform === 'woocommerce' && c.cursor.page! > 1) {
      (c.cursor.findings ??= []).push({ level: 'info', text: `האתר החזיר 400 בעמוד ${c.cursor.page} של הרשימה — נחשב סוף הרשימה (כך WordPress עונה על עמוד שאחרי האחרון)` });
      return { status: 200, body: [] };
    }
    throw e;
  }
}
/** WooCommerce / WordPress: a page shorter than per_page is the last one — no request for the page after it */
const lastWooPage = (c: StepCtx, n: number) => c.job.platform === 'woocommerce' && n < WOO_PER_PAGE;
const finding = (c: StepCtx, f: Finding) => { (c.cursor.findings ??= []).push(f); };
const time = (c: StepCtx) => Date.now() < c.deadline;

/** one call: as many requests of the scan as fit before the deadline. true = the scan is complete (preview written). */
export async function scanStep(c: StepCtx): Promise<boolean> {
  const o = c.job.source_origin;
  c.cursor.page ??= 1; c.cursor.pos ??= 0; c.cursor.products ??= 0; c.cursor.pages ??= 0;
  while (time(c)) {
    // between requests: a pause / rescan stops this runner, so it never writes the old scan's items into the new one
    if (!(await stillRunning(c))) return false;
    const step = c.cursor.step;
    if (step === 'home') {
      const h = await c.fetcher.html(`${o}/`);
      const facts = homeFacts(h.text, `${o}/`);
      if (c.job.platform === 'shopify') await shopifyMeta(c);
      await upsertItems(c.db, c.job, [{ kind: 'setting', source_id: 'home', source_url: `${o}/`, position: 0, source: facts as any, state: 'pending' }]);
      if (facts.forms.length) await upsertItems(c.db, c.job, [{ kind: 'form', source_id: 'form:home', source_url: `${o}/`, position: 0, source: { page: 'דף הבית', forms: facts.forms }, state: 'skipped', reason: 'טופס לא מיובא — לבנות מחדש ב"יצירת קשר"' }]);
      next(c); continue;
    }
    if (step === 'categories' || step === 'collections') {
      const url = c.job.platform === 'woocommerce' ? wooUrls.categories(o, c.cursor.page!) : shopifyUrls.collections(o, c.cursor.page!);
      const r = await pageJson(c, url);
      const list: unknown[] = c.job.platform === 'woocommerce' ? (Array.isArray(r.body) ? r.body : []) : ((r.body as any)?.collections ?? []);
      if (!list.length || c.cursor.page! > 50) { next(c); continue; }
      const rows = list.map((x) => (c.job.platform === 'woocommerce' ? wooCategory(x) : shopifyCollection(x, o)));
      if (c.job.platform === 'shopify') for (const col of rows) (c.cursor.colls ??= []).push([col.id, decodeURIComponent(col.url.split('/collections/')[1] ?? col.slug)]);
      await upsertItems(c.db, c.job, rows.map((col) => ({ kind: 'collection', source_id: col.id, source_url: col.url || null, position: c.cursor.pos!++, source: col as any, state: 'pending' })));
      if (lastWooPage(c, list.length)) { next(c); continue; }
      c.cursor.page!++; continue;
    }
    if (step === 'members') {
      const colls = c.cursor.colls ?? [];
      if (c.cursor.i! >= colls.length) { next(c); continue; }
      const [sid, handle] = colls[c.cursor.i!];
      const r = await c.fetcher.json(shopifyUrls.members(o, handle, c.cursor.page!));
      const ids = memberIds(r.body);
      if (ids.length) {
        const { data } = await c.db.from('site_import_items').select('id, source').eq('job_id', c.job.id).eq('business_id', c.job.business_id).eq('kind', 'collection').eq('source_id', sid).maybeSingle();
        if (data) {
          const src = (data as any).source ?? {};
          await c.db.from('site_import_items').update({ source: { ...src, members: [...new Set([...(src.members ?? []), ...ids])] } }).eq('id', (data as any).id).eq('business_id', c.job.business_id);
        }
      }
      if (!ids.length || c.cursor.page! >= 40) { c.cursor.i!++; c.cursor.page = 1; } else c.cursor.page!++;
      continue;
    }
    if (step === 'products') {
      if (c.cursor.products! >= CAPS.products) { finding(c, { level: 'warn', text: `באתר יותר מ-${CAPS.products} מוצרים — יובאו ${CAPS.products} הראשונים` }); next(c); continue; }
      let list: unknown[];
      if (c.job.platform === 'woocommerce') {
        const r = await pageJson(c, wooUrls.products(o, c.cursor.page!));
        list = Array.isArray(r.body) ? r.body : [];
      } else {
        const url = c.cursor.mode === 'since' ? shopifyUrls.productsSince(o, c.cursor.since ?? '0') : shopifyUrls.products(o, c.cursor.page!);
        const r = await c.fetcher.json(url);
        list = (r.body as any)?.products ?? [];
        // Shopify's page= may stop working (or repeat the first page): from here, since_id
        const first = list.length ? String((list[0] as any).id) : null;
        if (c.cursor.mode !== 'since' && (r.status !== 200 || (first && first === c.cursor.lastFirst))) { c.cursor.mode = 'since'; continue; }
        c.cursor.lastFirst = first;
        const max = list.reduce<string | null>((m, p: any) => (m === null || BigInt(String(p.id)) > BigInt(m) ? String(p.id) : m), c.cursor.since ?? null);
        c.cursor.since = max;
      }
      if (!list.length || c.cursor.page! > 200) { next(c); continue; }
      const cur = c.job.platform === 'shopify' ? (c.cursor.currencies?.[0] ?? '') : '';
      const take = list.slice(0, CAPS.products - c.cursor.products!);
      const mapped = take.map((x) => (c.job.platform === 'woocommerce' ? wooProduct(x, o) : shopifyProduct(x, o, cur)));
      const rows: Partial<Item>[] = [];
      for (const p of mapped) {
        if (p.currency && !(c.cursor.currencies ??= []).includes(p.currency)) c.cursor.currencies.push(p.currency);
        if (p.type === 'variable' && p.variationRefs.length) (c.cursor.variable ??= []).push(p.id);
        const parts = p.type === 'variable' && !p.variationRefs.length ? splitIfTooBig(p) : { products: [p], note: null };
        for (const q of parts.products) rows.push({ kind: 'product', source_id: q.id, source_url: q.url.slice(0, 2000), position: c.cursor.pos!++, source: q as any, state: 'pending' });
      }
      await upsertItems(c.db, c.job, rows);
      c.cursor.products! += mapped.length;
      if (lastWooPage(c, list.length)) { next(c); continue; }
      c.cursor.page!++; continue;
    }
    if (step === 'variations') {
      const todo = c.cursor.variable ?? [];
      if (c.cursor.i! >= todo.length) { next(c); continue; }
      const sid = todo[c.cursor.i!];
      const { data } = await c.db.from('site_import_items').select('*').eq('job_id', c.job.id).eq('business_id', c.job.business_id).eq('kind', 'product').eq('source_id', sid).maybeSingle();
      const item = data as Item | null;
      if (!item) { c.cursor.i!++; c.cursor.j = 0; continue; }
      const p = item.source as SrcProduct;
      const ref = p.variationRefs[c.cursor.j!];
      if (ref) {
        const r = await c.fetcher.json(wooUrls.variation(o, ref.id));
        if (r.body) {
          p.variants.push(...wooVariation(r.body, p, ref));
          for (const im of wooVariationImages(r.body)) if (!p.images.some((x) => x.id === im.id)) p.images.push(im);
        } else p.notes.push(`וריאנט ${ref.id} לא נמצא באתר (${r.status})`);
        c.cursor.j!++;
        const done = c.cursor.j! >= p.variationRefs.length;
        if (done) {
          const low = lowestPrice(p.variants.map((v) => v.price));
          if (low !== null) { p.price = low; p.regular = p.variants.find((v) => v.price !== null && priceCents(v.price) === priceCents(low))?.regular ?? low; }
          const split = splitIfTooBig(p);
          if (split.products.length > 1) {
            await c.db.from('site_import_items').update({ source: { ...p, split: true } }).eq('id', item.id).eq('business_id', c.job.business_id);
            await upsertItems(c.db, c.job, split.products.map((q) => ({ kind: 'product' as ItemKind, source_id: q.id, parent_source_id: p.id, source_url: q.url.slice(0, 2000),
              position: item.position, source: q as any, state: 'pending' as const })));
          } else await c.db.from('site_import_items').update({ source: p }).eq('id', item.id).eq('business_id', c.job.business_id);
          c.cursor.i!++; c.cursor.j = 0;
        } else await c.db.from('site_import_items').update({ source: p }).eq('id', item.id).eq('business_id', c.job.business_id);
      } else { c.cursor.i!++; c.cursor.j = 0; }
      continue;
    }
    if (step === 'pages') {
      if (c.cursor.pages! >= CAPS.pages) { finding(c, { level: 'warn', text: `באתר יותר מ-${CAPS.pages} עמודים — יובאו ${CAPS.pages} הראשונים` }); next(c); continue; }
      const url = c.job.platform === 'woocommerce' ? wooUrls.pages(o, c.cursor.page!) : shopifyUrls.pages(o, c.cursor.page!);
      const r = await pageJson(c, url);
      if (r.status !== 200) {
        finding(c, { level: 'info', text: `העמודים לא זמינים באתר המקור (${r.status}) — לא יובאו עמודים` });
        next(c); continue;
      }
      const list: unknown[] = c.job.platform === 'woocommerce' ? (Array.isArray(r.body) ? r.body : []) : ((r.body as any)?.pages ?? []);
      if (!list.length || c.cursor.page! > 20) { next(c); continue; }
      const pages = list.slice(0, CAPS.pages - c.cursor.pages!).map((x) => (c.job.platform === 'woocommerce' ? wooPage(x, o) : shopifyPage(x, o)));
      const rows: Partial<Item>[] = [];
      for (const g of pages) {
        rows.push({ kind: 'page', source_id: g.id, source_url: g.url.slice(0, 2000), position: c.cursor.pos!++, source: g as any, state: 'pending' });
        if (g.forms.length) rows.push({ kind: 'form', source_id: `form:${g.id}`, source_url: g.url.slice(0, 2000), position: c.cursor.pos!, source: { page: g.title, forms: g.forms }, state: 'skipped', reason: 'טופס לא מיובא — לבנות מחדש ב"יצירת קשר"' });
      }
      await upsertItems(c.db, c.job, rows);
      c.cursor.pages! += pages.length;
      if (lastWooPage(c, list.length)) { next(c); continue; }
      c.cursor.page!++; continue;
    }
    if (step === 'finish') {
      const done = await planAll(c, 'scan');
      return done;
    }
    throw new Error(`unknown scan step ${step}`);
  }
  return false;
}

/** Shopify's currency, before the products (meta.json) */
export async function shopifyMeta(c: StepCtx) {
  const r = await c.fetcher.json(shopifyUrls.meta(c.job.source_origin));
  const cur = shopifyCurrency(r.body);
  if (cur) c.cursor.currencies = [cur];
}

// ---- the plan of everything (the scan's last step, and again when the import starts) ----------------------------------------------
export async function dreamState(db: Db, job: Job): Promise<{ dream: DreamState; store: Record<string, any> | null; maxSort: number }> {
  const b = job.business_id;
  const [items, variants, colls, pages, links, store] = await Promise.all([
    readAll<any>(() => db.from('catalog_items').select('id, slug, sku, name, price, compare_at_price, description, seo_description, tags, manufacturer, sort').eq('business_id', b)),
    readAll<any>(() => db.from('catalog_variants').select('id, item_id, sku, option1, option2, option3, price').eq('business_id', b)),
    readAll<any>(() => db.from('catalog_collections').select('id, slug, title, description').eq('business_id', b)),
    readAll<any>(() => db.from('store_pages').select('id, slug, title, body').eq('business_id', b).eq('store_id', job.store_id)),
    readAll<any>(() => db.from('site_import_links').select('*').eq('business_id', b).eq('source_origin', job.source_origin)),
    db.from('stores').select('id, status, currency, logo_url, phone, whatsapp, email, slug').eq('id', job.store_id).eq('business_id', b).maybeSingle().then((r: any) => r.data),
  ]);
  const skus = new Map<string, { table: 'catalog_items' | 'catalog_variants'; id: string }>();
  for (const v of variants) if (v.sku) skus.set(String(v.sku).toLowerCase(), { table: 'catalog_variants', id: v.id });
  for (const i of items) if (i.sku) skus.set(String(i.sku).toLowerCase(), { table: 'catalog_items', id: i.id });
  const rows = new Map<string, Record<string, unknown>>();
  for (const r of [...items, ...variants, ...colls, ...pages]) rows.set(r.id, r);
  const linkMap = new Map<string, LinkInfo>();
  for (const l of links) linkMap.set(linkKey(l.kind, l.source_id), { destId: l.dest_id, destTable: l.dest_table, state: l.state, applied: l.applied ?? {}, firstJobId: l.first_job_id });
  return {
    dream: { itemSlugs: new Set(items.map((i) => i.slug).filter(Boolean)), collectionSlugs: new Set(colls.map((x) => x.slug)), pageSlugs: new Set(pages.map((x) => x.slug)), skus, links: linkMap, rows },
    store, maxSort: items.reduce((m, i) => Math.max(m, Number(i.sort) || 0), 0),
  };
}

/** the plan of every item + (stage 'scan') the preview. Its writes go in batches; true = all written. */
export async function planAll(c: StepCtx, stage: 'scan' | 'import'): Promise<boolean> {
  const { db, job } = c;
  const all = await planItems(db, job);
  const { dream, store } = await dreamState(db, job);
  const options = cleanOptions(job.options);
  const ctx = { platform: job.platform, options, dream, skus: new SkuBook(dream.skus), jobId: job.id, newId: randomUUID };
  const byKind = (k: ItemKind) => all.filter((i) => i.kind === k);
  const prior = new Map(all.map((i) => [`${i.kind}|${i.source_id}`, i]));
  const writes: Partial<Item>[] = [];
  const counts: Record<'product' | 'collection' | 'page', Counts> = { product: emptyCounts(), collection: emptyCounts(), page: emptyCounts() };
  const skipped: { kind: string; name: string; reason: string }[] = [];

  // collections (Woo's empty "uncategorized" is not one)
  const collTaken = new Set<string>();
  const members = new Map<string, string[]>();
  for (const it of byKind('collection')) {
    const col = it.source as SrcCollection & { members?: string[] };
    for (const m of col.members ?? []) members.set(m, [...(members.get(m) ?? []), col.id]);
    const plan: RowPlan = skipCategory(col) ? { action: 'skip', reason: 'קטגוריה ריקה של WooCommerce (uncategorized)', destId: null, cols: null, notes: [] }
      : planCollection(col, { dream, takenSlugs: collTaken, jobId: job.id, newId: randomUUID, priorId: it.plan?.destId ?? null });
    counts.collection[plan.action]++;
    if (plan.action === 'skip') skipped.push({ kind: 'קטגוריה', name: col.title, reason: plan.reason ?? '' });
    writes.push({ id: it.id, kind: 'collection', source_id: it.source_id, plan: plan as any });
  }

  // products, in the source's order
  const itemTaken = new Set<string>();
  const sample: any[] = [];
  let variantsN = 0, imagesN = 0;
  for (const it of byKind('product')) {
    const p = it.source as SrcProduct & { split?: boolean };
    if (p.split) { writes.push({ id: it.id, kind: 'product', source_id: it.source_id, plan: { action: 'skip', reason: p.notes[p.notes.length - 1] ?? 'פוצל', split: true } as any, state: 'skipped', reason: 'פוצל למוצר לכל וריאנט' }); continue; }
    if (job.platform === 'shopify') p.collectionIds = members.get(p.id.split('~')[0]) ?? [];
    const old = it.plan as ProductPlan | null;
    const plan = planProduct(p, { ...ctx, takenSlugs: itemTaken, prior: old ? { destId: old.destId, images: old.images } : undefined });
    counts.product[plan.action]++;
    if (plan.action === 'skip') skipped.push({ kind: 'מוצר', name: p.name || p.id, reason: plan.reason ?? '' });
    writes.push({ id: it.id, kind: 'product', source_id: it.source_id, plan: plan as any });
    if (plan.action === 'create' || plan.action === 'update') {
      for (const v of plan.variants) {
        variantsN++;
        writes.push({ kind: 'variant', source_id: v.sourceId, parent_source_id: p.id, position: it.position, source: { key: v.key, stock: v.stock, regular: v.regular } as any,
          plan: { ...v, itemSourceId: p.id, destId: (prior.get(`variant|${v.sourceId}`)?.plan as any)?.destId ?? dream.links.get(linkKey('variant', v.sourceId))?.destId ?? randomUUID() } as any });
      }
      for (const im of plan.images) {
        imagesN++;
        writes.push({ kind: 'image', source_id: imageSourceId(p.id, im.sourceId), parent_source_id: p.id, source_url: im.src.slice(0, 2000), position: it.position,
          source: { src: im.src, alt: im.alt } as any, plan: { ...im, itemSourceId: p.id } as any });
      }
    }
    if (sample.length < 40) sample.push({ name: p.name, price: p.price, regular: p.regular, sku: plan.cols?.sku ?? p.sku, images: p.images.length, variants: p.variants.length,
      collections: plan.collections.length, action: plan.action, actionHe: ACTION_HE[plan.action], reason: plan.reason, notes: plan.notes.slice(0, 6), stock: p.stock });
  }

  // pages
  const pageTaken = new Set<string>();
  let pageImages = 0;
  const policies: string[] = [];
  for (const it of byKind('page')) {
    const g = it.source as SrcPage;
    const plan = planPage(g, { dream, takenSlugs: pageTaken, jobId: job.id, newId: randomUUID, priorId: it.plan?.destId ?? null });
    counts.page[plan.action]++;
    if (plan.action === 'skip') skipped.push({ kind: 'עמוד', name: g.title, reason: plan.reason ?? '' });
    if (g.policyLike && plan.action !== 'skip') policies.push(g.title);
    writes.push({ id: it.id, kind: 'page', source_id: it.source_id, plan: plan as any });
    if (plan.action === 'create') {
      for (const src of g.images.slice(0, CAPS.pageImages)) {
        pageImages++;
        const sid = pageImageSourceId(g.id, src);
        if (dream.links.has(linkKey('page_image', sid))) continue;
        writes.push({ kind: 'page_image', source_id: sid, parent_source_id: g.id, source_url: src.slice(0, 2000), position: it.position, source: { src } as any,
          plan: { uploadId: (prior.get(`page_image|${sid}`)?.plan as any)?.uploadId ?? randomUUID(), pageSourceId: g.id } as any });
      }
    }
  }

  // the writes: in batches, from where the last call got to (the plan is the same every time: ids come back from the prior plan)
  const from = c.cursor.planAt ?? 0;
  for (let i = from; i < writes.length; i += 200) {
    if (!time(c)) {
      c.cursor.planAt = i;
      // no batch written in this call: a third time in a row → the job fails with the reason (never a loop that does nothing)
      c.cursor.planStalls = i === from ? (c.cursor.planStalls ?? 0) + 1 : 0;
      if (c.cursor.planStalls >= MAX_PLAN_STALLS) throw new PlanStalled(PLAN_STALLED);
      return false;
    }
    // every row with the same columns (an array upsert fills a missing key with null)
    await upsertItems(db, job, writes.slice(i, i + 200).map((w) => {
      const p = prior.get(`${w.kind}|${w.source_id}`);
      return {
        kind: w.kind, source_id: w.source_id, parent_source_id: w.parent_source_id ?? p?.parent_source_id ?? null, source_url: w.source_url ?? p?.source_url ?? null,
        position: p?.position ?? w.position ?? 0, source: w.source ?? p?.source ?? {}, plan: w.plan ?? null,
        state: w.state ?? (p && p.state !== 'failed' ? p.state : 'pending'), reason: w.reason ?? (p && p.state !== 'failed' ? p.reason : null),
      };
    }));
  }
  c.cursor.planAt = 0;
  c.cursor.planStalls = 0;

  if (stage === 'scan') {
    const home = byKind('setting')[0]?.source as HomeFacts | undefined;
    const findings = [...(c.cursor.findings ?? [])];
    const currencies = c.cursor.currencies ?? [];
    const storeCur = String(store?.currency ?? 'ILS');
    const mismatch = currencies.filter((x) => x && x !== storeCur);
    // no currency known (Shopify's meta.json blocked, Woo without currency_code): prices could be dollars — never imported as shekels
    const priced = byKind('product').some((i) => (i.source as SrcProduct).price != null);
    if (!currencies.filter(Boolean).length && priced) findings.unshift({ level: 'block', text: UNKNOWN_CURRENCY });
    if (mismatch.length) findings.unshift({ level: 'block', text: `המטבע באתר המקור (${mismatch.join(', ')}) שונה מהמטבע של החנות ב-Dream (${storeCur}) — לא ממירים מחירים. צריך לשנות את מטבע החנות לפני הייבוא.` });
    if (!byKind('product').length) findings.push({ level: 'warn', text: 'לא נמצאו מוצרים באתר המקור.' });
    if (store?.status && store.status !== 'draft') findings.push({ level: 'warn', text: 'החנות ב-Dream כבר באוויר — המוצרים ייכנסו כטיוטות (לא באתר), אבל לוגו, פרטי קשר וצבעים לא יוחלו.' });
    if (policies.length) findings.push({ level: 'info', text: `עמודים שנראים כמו מדיניות (${policies.slice(0, 8).join(', ')}) ייובאו כעמודים רגילים שלא פורסמו — להעביר ידנית למדיניות.` });
    if (home?.socials?.length) findings.push({ level: 'info', text: `רשתות חברתיות שנמצאו (אין להן שדה ב-Dream): ${home.socials.join(' · ')}` });
    const scan = {
      platform: job.platform, origin: job.source_origin, scannedAt: new Date().toISOString(), currencies, storeCurrency: storeCur, storeStatus: store?.status ?? null,
      counts: { products: byKind('product').filter((i) => !(i.source as any).split).length, variants: variantsN, images: imagesN, collections: byKind('collection').length,
        pages: byKind('page').length, pageImages, forms: byKind('form').length },
      plan: counts, sample, skipped: skipped.slice(0, 300),
      categories: byKind('collection').map((i) => ({ id: i.source_id, title: (i.source as SrcCollection).title, parent: (i.source as SrcCollection).parentId })).slice(0, 300),
      forms: byKind('form').map((i) => i.source).slice(0, 100),
      settings: home ? { found: home, store: store ? { logo: !!store.logo_url, phone: !!store.phone, whatsapp: !!store.whatsapp, email: !!store.email } : null } : null,
      findings, blocked: findings.some((f) => f.level === 'block'),
    };
    let text = JSON.stringify(scan);
    while (text.length > 290_000 && scan.skipped.length) { scan.skipped = scan.skipped.slice(0, Math.floor(scan.skipped.length / 2)); scan.sample = scan.sample.slice(0, 20); text = JSON.stringify(scan); }
    c.job.scan = scan;
  }
  return true;
}
