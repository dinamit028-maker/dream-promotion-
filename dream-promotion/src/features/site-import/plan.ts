/**
 * What the import does with each thing it found — pure, so the preview (the scan) and the writer decide the same way, and the
 * tests check it directly. CLAUDE.md "ייבוא אתר": this is the one approved third path that creates products, and every product
 * still goes through the editor's rules — emptyDraft → draftError → itemColumns, variantColumns, slugify / uniqueSlug
 * (catalog.ts). Nothing here is ever published: publish_online = false (products and collections), published = false (pages).
 *
 * Actions: create (new, with an id chosen now — the crash-safe writer inserts with it), update (a linked row: three-way merge —
 * a column the owner changed in Dream since the last import is theirs, never overwritten), unchanged, link (a product of Dream
 * with the same SKU: linked and left alone, unless "לעדכן מוצרים קיימים לפי מק״ט"), skip (with the reason).
 * On an update publish_online, active and the address (slug) never change; variants are upserted by (item, option1..3) and never
 * deleted; a picture is added only when its source id is new; stock_qty is never written (the source's stock is reported only).
 */
import {
  LIMITS, MAX_CHOICES, MAX_OPTIONS, MAX_PICTURES, MAX_VARIANTS, draftError, emptyDraft, isSlug, itemColumns, slugify, uniqueSlug, variantColumns,
} from '@/features/catalog/catalog';
import { isSale, priceCents } from './money';
import { decodeSegment, hashId, sourcePath, type ImportOptions, type ItemKind, type Platform, type SrcCollection, type SrcPage, type SrcProduct, type SrcVariant } from './types';

export type Action = 'create' | 'update' | 'unchanged' | 'link' | 'skip';
export const ACTION_HE: Record<Action, string> = { create: 'ייווצר', update: 'יעודכן', unchanged: 'ללא שינוי', link: 'יקושר למוצר קיים', skip: 'ידולג' };

export const SALE_NOTE = 'מחיר מבצע יובא כמחיר קבוע';
export const DELETED_NOTE = 'נמחק ב-Dream — לא נוצר מחדש';

/** a link across runs (site_import_links), as the plan needs it */
export interface LinkInfo { destId: string; destTable: string; state: 'creating' | 'done'; applied: Record<string, unknown>; firstJobId: string | null }
/** what the plan needs to know about Dream (read once, of the job's business only) */
export interface DreamState {
  /** the slugs taken now (items, collections, the store's pages) */
  itemSlugs: Set<string>; collectionSlugs: Set<string>; pageSlugs: Set<string>;
  /** SKU (lower case) → the item / variant that has it */
  skus: Map<string, { table: 'catalog_items' | 'catalog_variants'; id: string }>;
  /** `${kind}|${sourceId}` → the link */
  links: Map<string, LinkInfo>;
  /** the current columns of a linked row, by its id (missing = deleted in Dream) */
  rows: Map<string, Record<string, unknown>>;
}
export const linkKey = (kind: ItemKind, sourceId: string) => `${kind}|${sourceId}`;
/**
 * A product of the owner's that the import only linked by SKU (no "לעדכן מוצרים קיימים לפי מק״ט"): its link's `applied` carries
 * { linkedOnly: true } (the link's `state` is creating / done only, in the database), and a later run never writes to it —
 * not its columns, variants or pictures — unless "update by SKU" is ticked then. A done product link with nothing applied is
 * one too: a link written by an early build of 2.127.0 marked link-only by an empty `applied`.
 */
export const LINKED_ONLY = 'linkedOnly';
export const isLinkedOnly = (l: { state: string; applied: Record<string, unknown> | null } | null | undefined) =>
  !!l && (l.applied?.[LINKED_ONLY] === true || (l.state === 'done' && Object.keys(l.applied ?? {}).length === 0));
export const LINKED_NOTE = 'מוצר עם אותו מק״ט כבר קיים ב-Dream — קושר, לא שונה';
/** a picture's source id is per product (one WooCommerce media can be the picture of two products) */
export const imageSourceId = (productId: string, imageId: string) => `${productId}/${imageId}`.slice(0, 200);
/** a page's picture: its address, or (past the 200 characters of source_id — a Hebrew file name, percent-encoded) a hash of it,
 *  so two long addresses that differ only at the end never share a key */
export const pageImageSourceId = (pageId: string, src: string) => {
  const full = `${pageId}/${src}`;
  return full.length <= 200 ? full : `${pageId}/h${hashId(src)}`;
};
const linkedCache = new WeakMap<DreamState, Set<string>>();
/** the Dream rows some source thing is linked to already */
export function linkedDestIds(d: DreamState): Set<string> {
  let s = linkedCache.get(d);
  if (!s) { s = new Set([...d.links.values()].map((l) => l.destId)); linkedCache.set(d, s); }
  return s;
}

// ---- the three-way merge ------------------------------------------------------------------------------------------------------
const stable = (v: unknown): string => JSON.stringify(v ?? null, (_k, x) =>
  x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);
export const same = (a: unknown, b: unknown) => {
  const n = (v: unknown) => (typeof v === 'number' ? String(v) : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? String(Number(v)) : stable(v));
  return n(a) === n(b);
};
/**
 * source = the columns the source says now; applied = as the importer last wrote them (null: never — a product linked by SKU with
 * "update by SKU"); current = as they are in Dream now. A column is written when the owner did not touch it since (current =
 * applied) and the source changed it; a column the owner changed stays theirs (reported when the source changed it too).
 */
export function mergeColumns(source: Record<string, unknown>, applied: Record<string, unknown> | null, current: Record<string, unknown>):
  { write: Record<string, unknown>; kept: string[]; applied: Record<string, unknown> } {
  const write: Record<string, unknown> = {}; const kept: string[] = [];
  const next: Record<string, unknown> = { ...(applied ?? {}) };
  for (const k of Object.keys(source)) {
    const s = source[k], c = current[k];
    if (applied === null || !(k in applied)) {
      if (!same(s, c)) write[k] = s;
      next[k] = s;
      continue;
    }
    const a = applied[k];
    if (same(c, a)) { if (!same(s, c)) write[k] = s; next[k] = s; }
    else if (!same(s, a)) kept.push(k);
  }
  return { write, kept, applied: next };
}

// ---- products ---------------------------------------------------------------------------------------------------------------------
/** the columns of an item the import keeps in step on a later run (never publish_online, active, the address or the kind) */
export const ITEM_MERGE = ['name', 'price', 'compare_at_price', 'description', 'seo_description', 'sku', 'tags', 'manufacturer'] as const;
export const COLLECTION_MERGE = ['title', 'description'] as const;
export const PAGE_MERGE = ['title', 'body'] as const;
const pick = (o: Record<string, unknown>, keys: readonly string[]) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

/** a product too big for Dream (more than 3 options, 50 values, 100 variants) → one product per variation (reported) */
export function splitIfTooBig(p: SrcProduct): { products: SrcProduct[]; note: string | null } {
  const tooMany = p.options.length > MAX_OPTIONS ? `${p.options.length} אפשרויות (עד ${MAX_OPTIONS})`
    : p.options.some((o) => o.values.length > MAX_CHOICES) ? `יותר מ-${MAX_CHOICES} ערכים לאפשרות`
    : p.variants.length > MAX_VARIANTS ? `${p.variants.length} וריאנטים (עד ${MAX_VARIANTS})` : null;
  if (!tooMany || !p.variants.length) return { products: [p], note: null };
  const note = `${tooMany} — כל וריאנט יובא כמוצר נפרד`;
  return {
    note,
    products: p.variants.map((v, n) => {
      const label = v.options.filter(Boolean).join(' / ');
      const img = p.images.find((i) => i.id === v.imageId);
      return {
        ...p, id: `${p.id}~${v.id}`, type: 'simple' as const, name: `${p.name.slice(0, Math.max(10, LIMITS.name - label.length - 3))} — ${label}`.slice(0, LIMITS.name),
        slug: `${p.slug}-${n + 1}`, sku: v.sku, price: v.price, regular: v.regular, images: img ? [img] : p.images.slice(0, 1),
        options: [], variants: [], variationRefs: [], stock: v.stock, notes: [...p.notes, note],
      };
    }),
  };
}

export interface VariantPlan { sourceId: string; key: [string, string, string]; cols: Record<string, unknown>; regular: string | null; stock: string; imageId: string | null }
export interface ProductPlan {
  action: Action; reason: string | null; destId: string | null;
  /** the item's columns (itemColumns of the draft) — the create writes them all, the update merges ITEM_MERGE */
  cols: Record<string, unknown> | null;
  options: { name: string; choices: string[] }[];
  variants: VariantPlan[];
  /** the pictures to add (first 12, each with its pre-chosen upload id) */
  images: { sourceId: string; src: string; alt: string; uploadId: string; variantIds: string[] }[];
  collections: string[];
  notes: string[];
  /** the source's stock — reported only */
  stock: string;
}

/** a SKU the import may give: not used yet by this import, nor by a Dream product other than this source's own row */
export class SkuBook {
  private used = new Set<string>();
  constructor(private dream: DreamState['skus']) {}
  free(sku: string, ownIds: string[] = []): boolean {
    const k = sku.trim().toLowerCase();
    if (!k) return true;
    if (this.used.has(k)) return false;
    const d = this.dream.get(k);
    return !d || ownIds.includes(d.id);
  }
  unusedByImport(sku: string) { return !this.used.has(sku.trim().toLowerCase()); }
  take(sku: string) { const k = sku.trim().toLowerCase(); if (k) this.used.add(k); }
  owner(sku: string) { return this.dream.get(sku.trim().toLowerCase()) ?? null; }
}

/** "wc-<id>" / "sh-<id>" — the importer's own SKU when the source has none (or a clashing one) */
export const fallbackSku = (platform: Platform, sourceId: string) =>
  `${platform === 'woocommerce' ? 'wc' : 'sh'}-${sourceId.replace(/^[a-z]+:/, '').replace(/[^\w-]+/g, '-')}`.slice(0, LIMITS.sku);

/**
 * One product → its plan. `newId` makes the ids of a new row and of each picture's upload (the scan stores them; the writer
 * uses the same ones on a retry). Slugs and SKUs are given in order (takenSlugs and the SkuBook remember what earlier products got).
 */
export function planProduct(p: SrcProduct, ctx: {
  platform: Platform; options: ImportOptions; dream: DreamState; skus: SkuBook; takenSlugs: Set<string>; jobId: string;
  newId: () => string; prior?: Partial<Pick<ProductPlan, 'destId' | 'images'>>;
}): ProductPlan {
  const notes = [...p.notes];
  const base: ProductPlan = { action: 'skip', reason: null, destId: null, cols: null, options: [], variants: [], images: [], collections: p.collectionIds, notes, stock: p.stock };
  if (p.type === 'grouped' || p.type === 'external' || p.type === 'other') return { ...base, reason: p.notes[0] ?? 'סוג מוצר שלא מיובא' };
  if (!p.name) return { ...base, reason: 'חסר שם למוצר' };
  if (p.price === null) return { ...base, reason: 'אין מחיר באתר המקור (או מחיר עם יותר מ-2 ספרות אחרי הנקודה)' };

  const link = ctx.dream.links.get(linkKey('product', p.id)) ?? null;
  const current = link ? ctx.dream.rows.get(link.destId) ?? null : null;
  const ownIds = link ? [link.destId] : [];

  // the SKU: the source's, else (or when it clashes) the importer's own; a Dream product with the source's SKU = the same product
  let sku = p.sku;
  let byDreamSku: string | null = null;
  if (sku && !link) {
    // a Dream product with the source's SKU, not linked to another source thing, and not given to an earlier product of this import
    const o = ctx.skus.owner(sku);
    if (o?.table === 'catalog_items' && !linkedDestIds(ctx.dream).has(o.id) && ctx.skus.unusedByImport(sku)) byDreamSku = o.id;
  }
  if (!byDreamSku && (!sku || !ctx.skus.free(sku, ownIds))) {
    const fb = fallbackSku(ctx.platform, p.id);
    if (sku) notes.push(`המק״ט ${sku} כבר בשימוש — נשמר כ-${ctx.skus.free(fb, ownIds) ? fb : 'ללא מק״ט'}`);
    sku = ctx.skus.free(fb, ownIds) ? fb : '';
  }
  ctx.skus.take(sku);

  // the price: the current one; a sale → the regular one as "מחיר לפני הנחה" (display only)
  const sale = isSale(p.price, p.regular);
  if (sale) notes.push(SALE_NOTE);
  const slugBase = isSlug(decodeSegment(p.slug)) ? decodeSegment(p.slug) : slugify(p.slug || p.name);
  const draft = emptyDraft({
    name: p.name, kind: 'product', price: p.price, active: ctx.options.active, description: p.description, seoDescription: p.seoDescription,
    slug: '', publishOnline: false, compareAtPrice: sale ? p.regular ?? '' : '', sku, tags: p.tags.slice(0, LIMITS.tags).join(', '),
    manufacturer: p.manufacturer,
  });

  // the options and variants (Dream's limits were checked by splitIfTooBig)
  const options = p.options.slice(0, MAX_OPTIONS).map((o) => ({ name: o.name, choices: o.values.slice(0, MAX_CHOICES) }));
  const variants: VariantPlan[] = [];
  let variantSaleLost = false;
  const seenKeys = new Set<string>();
  for (const v of p.variants as SrcVariant[]) {
    const key: [string, string, string] = [v.options[0] ?? '', v.options[1] ?? '', v.options[2] ?? ''];
    const k = JSON.stringify(key);
    if (seenKeys.has(k)) { notes.push(`וריאנט כפול (${key.filter(Boolean).join(' / ')}) — דולג`); continue; }
    seenKeys.add(k);
    let vsku = v.sku;
    const ownVariant = ctx.dream.links.get(linkKey('variant', v.id))?.destId;
    if (!ctx.skus.free(vsku, ownVariant ? [ownVariant] : [])) {
      const fb = fallbackSku(ctx.platform, v.id);
      vsku = ctx.skus.free(fb, ownVariant ? [ownVariant] : []) ? fb : '';
      notes.push(`המק״ט ${v.sku} של וריאנט כבר בשימוש — נשמר כ-${vsku || 'ללא מק״ט'}`);
    }
    ctx.skus.take(vsku);
    if (isSale(v.price, v.regular)) variantSaleLost = true;
    const r = variantColumns({ price: v.price !== null && v.price !== p.price ? v.price : '', onlinePrice: '', sku: vsku, barcode: '', lowStock: '', active: true });
    if (!r.ok) { notes.push(`וריאנט ${key.filter(Boolean).join(' / ')}: ${r.error}`); continue; }
    variants.push({ sourceId: v.id, key, cols: r.cols, regular: v.regular, stock: v.stock, imageId: v.imageId });
  }
  if (variantSaleLost) notes.push('לווריאנט אין "מחיר לפני הנחה" ב-Dream — מחיר המבצע של הווריאנטים נשמר כמחיר הקבוע');

  // the pictures: the first 12, each once — only those not added by an earlier run (a picture's link is per product)
  const images = p.images.slice(0, MAX_PICTURES).filter((i) => !ctx.dream.links.has(linkKey('image', imageSourceId(p.id, i.id)))).map((i) => ({
    sourceId: i.id, src: i.src, alt: i.alt, variantIds: i.variantIds,
    uploadId: ctx.prior?.images?.find((x) => x.sourceId === i.id)?.uploadId ?? ctx.newId(),
  }));
  if (p.images.length > MAX_PICTURES) notes.push(`${p.images.length} תמונות — יובאו ${MAX_PICTURES} הראשונות`);

  const plan = { ...base, options, variants, images, notes };
  // a product of the owner's, linked by SKU before: left alone, unless "update by SKU" is ticked now
  if (link && isLinkedOnly(link)) {
    if (!current) return { ...plan, action: 'skip', reason: DELETED_NOTE, destId: link.destId, variants: [], images: [] };
    if (!ctx.options.updateBySku) return { ...plan, action: 'link', reason: LINKED_NOTE, destId: link.destId, variants: [], images: [] };
    const err = draftError({ ...draft, slug: '' });
    if (err) return { ...plan, action: 'skip', reason: err };
    return { ...plan, action: 'update', reason: 'עודכן לפי מק״ט', destId: link.destId, cols: itemColumns({ ...draft, slug: '' }, []) };
  }
  // a product linked before
  if (link) {
    if (!current) {
      if (link.firstJobId === ctx.jobId) return finishCreate(plan, draft, link.destId, slugBase, ctx);   // this job's own, not written yet
      return { ...plan, action: 'skip', reason: DELETED_NOTE, destId: link.destId, variants: [], images: [] };
    }
    const err = draftError({ ...draft, slug: '' });
    if (err) return { ...plan, action: 'skip', reason: err };
    const cols = itemColumns({ ...draft, slug: '' }, []);
    const m = mergeColumns(pick(cols, ITEM_MERGE), link.applied, current);
    const newVariants = variants.filter((v) => !ctx.dream.links.has(linkKey('variant', v.sourceId))).length;
    return { ...plan, action: Object.keys(m.write).length || newVariants || images.length ? 'update' : 'unchanged', destId: link.destId, cols };
  }
  if (byDreamSku) {
    if (!ctx.options.updateBySku) return { ...plan, action: 'link', reason: LINKED_NOTE, destId: byDreamSku, variants: [], images: [] };
    const err = draftError(draft);
    if (err) return { ...plan, action: 'skip', reason: err };
    return { ...plan, action: 'update', reason: 'עודכן לפי מק״ט', destId: byDreamSku, cols: itemColumns(draft, []) };
  }
  return finishCreate(plan, draft, ctx.prior?.destId ?? ctx.newId(), slugBase, ctx);
}

function finishCreate(plan: ProductPlan, draft: ReturnType<typeof emptyDraft>, destId: string, slugBase: string,
  ctx: { dream: DreamState; takenSlugs: Set<string> }): ProductPlan {
  const slug = uniqueSlug(slugBase, new Set([...ctx.dream.itemSlugs, ...ctx.takenSlugs]));
  ctx.takenSlugs.add(slug);
  const d = { ...draft, slug };
  const err = draftError(d);
  if (err) return { ...plan, action: 'skip', reason: err, variants: [], images: [] };
  return { ...plan, action: 'create', destId, cols: itemColumns(d, []) };
}

// ---- collections and pages ------------------------------------------------------------------------------------------------------
export interface RowPlan { action: Action; reason: string | null; destId: string | null; cols: Record<string, unknown> | null; notes: string[] }

export function planCollection(c: SrcCollection, ctx: { dream: DreamState; takenSlugs: Set<string>; jobId: string; newId: () => string; priorId?: string | null }): RowPlan {
  if (!c.title) return { action: 'skip', reason: 'חסר שם לקטגוריה', destId: null, cols: null, notes: [] };
  const notes: string[] = [];
  if (c.imageUrl) notes.push('תמונת הקטגוריה לא הועתקה — אפשר להוסיף בעורך');
  const desc = c.description.slice(0, 2000);
  const link = ctx.dream.links.get(linkKey('collection', c.id));
  const current = link ? ctx.dream.rows.get(link.destId) : undefined;
  if (link && current) {
    const m = mergeColumns({ title: c.title, description: desc }, link.applied, current);
    return { action: Object.keys(m.write).length ? 'update' : 'unchanged', reason: null, destId: link.destId, cols: { title: c.title, description: desc }, notes };
  }
  if (link && link.firstJobId !== ctx.jobId) return { action: 'skip', reason: DELETED_NOTE, destId: link.destId, cols: null, notes };
  const base = isSlug(c.slug) && c.slug !== 'all' ? c.slug : slugify(c.slug || c.title) || 'קטגוריה';
  const slug = uniqueSlug(base === 'all' ? 'all-1' : base, new Set([...ctx.dream.collectionSlugs, ...ctx.takenSlugs, 'all']));
  ctx.takenSlugs.add(slug);
  return { action: 'create', reason: null, destId: link?.destId ?? ctx.priorId ?? ctx.newId(), notes,
    cols: { title: c.title, slug, description: desc, kind: 'manual', publish_online: false } };
}

export const POLICY_NOTE = 'ייתכן שזו מדיניות — להעביר ידנית';
export function planPage(g: SrcPage, ctx: { dream: DreamState; takenSlugs: Set<string>; jobId: string; newId: () => string; priorId?: string | null }): RowPlan {
  if (g.skip) return { action: 'skip', reason: g.skip, destId: null, cols: null, notes: [] };
  const notes = g.policyLike ? [POLICY_NOTE] : [];
  if (g.forms.length) notes.push(`בעמוד יש טופס (${g.forms.join(', ')}) — לא יובא`);
  const link = ctx.dream.links.get(linkKey('page', g.id));
  const current = link ? ctx.dream.rows.get(link.destId) : undefined;
  if (link && current) {
    const m = mergeColumns({ title: g.title, body: g.body }, link.applied, current);
    return { action: Object.keys(m.write).length ? 'update' : 'unchanged', reason: null, destId: link.destId, cols: { title: g.title, body: g.body }, notes };
  }
  if (link && link.firstJobId !== ctx.jobId) return { action: 'skip', reason: DELETED_NOTE, destId: link.destId, cols: null, notes };
  const base = isSlug(g.slug) ? g.slug : slugify(g.slug || g.title) || 'עמוד';
  const slug = uniqueSlug(base, new Set([...ctx.dream.pageSlugs, ...ctx.takenSlugs]));
  ctx.takenSlugs.add(slug);
  return { action: 'create', reason: null, destId: link?.destId ?? ctx.priorId ?? ctx.newId(), notes,
    cols: { kind: 'page', slug, title: g.title.slice(0, 120), body: g.body.slice(0, 30_000), published: false } };
}

// ---- 301s -----------------------------------------------------------------------------------------------------------------------
const FROM = /^\/[^/\s<>"'\\][^\s<>"'\\]*$/;
const TO = /^\/([^/\s<>"'\\][^\s<>"'\\]*)?$/;
/** the old address of a thing on the source site (decoded, no trailing slash — the storefront looks it up like that) */
export function oldPath(platform: Platform, kind: 'product' | 'collection' | 'page', src: { url: string; slug: string }, origin: string): string | null {
  const fromUrl = src.url ? sourcePath(src.url, origin) : null;
  const def = platform === 'woocommerce'
    ? { product: `/product/${src.slug}`, collection: `/product-category/${src.slug}`, page: `/${src.slug}` }[kind]
    : { product: `/products/${src.slug}`, collection: `/collections/${src.slug}`, page: `/pages/${src.slug}` }[kind];
  const p = fromUrl ?? (src.slug ? def : null);
  return p && p.length >= 2 && p.length <= 300 && FROM.test(p) ? p : null;
}
export const newPath = (kind: 'product' | 'collection' | 'page', slug: string) =>
  `/${kind === 'product' ? 'products' : kind === 'collection' ? 'collections' : 'pages'}/${slug}`;
/** a redirect row's paths, or why not */
export function redirectPaths(from: string | null, to: string): { ok: true; from: string; to: string } | { ok: false; reason: string } {
  if (!from) return { ok: false, reason: 'אין כתובת ישנה תקינה' };
  if (from === to) return { ok: false, reason: 'אותה כתובת — אין צורך בהפניה' };
  if (to.length > 300 || !TO.test(to)) return { ok: false, reason: 'הכתובת החדשה לא תקינה' };
  return { ok: true, from, to };
}

// ---- the preview's counts ---------------------------------------------------------------------------------------------------------
export type Counts = Record<Action, number>;
export const emptyCounts = (): Counts => ({ create: 0, update: 0, unchanged: 0, link: 0, skip: 0 });
/** for sorting: the lowest price first */
export const byPrice = (a: string | null, b: string | null) => (a === null ? 1 : b === null ? -1 : priceCents(a) < priceCents(b) ? -1 : 1);
