/**
 * 2.145: Shop the Look — the looks of a store (sf_looks, migration 20261221008500) and the pure rules of the carousel and the
 * look's panel. No React here: the page (server) and LookCarousel (browser) both read these, and tests/unit/looks.test.ts checks
 * them. A look shows only products the store sells on the site; their price, colors, sizes and stock are always the product's
 * own (sf_product) — never a variant the look made up.
 */
import type { Product, Tr, Variant } from './types';
import type { Lang } from './i18n/langs';

export const AUDIENCES = ['women', 'men', 'mixed'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const isAudience = (v: unknown): v is Audience => typeof v === 'string' && (AUDIENCES as readonly string[]).includes(v);

export interface LookItemRef { item_id: string; slug: string; variant_id: string | null; position: number }
export interface Look {
  id: string; audience: Audience; title: string; caption: string; alt: string; image: string; sizes: Record<string, string>;
  translations?: Tr; items: LookItemRef[];
}

/** what sf_looks answered → only well-formed looks (an image of https, at least one product) */
export function cleanLooks(raw: unknown): Look[] {
  if (!Array.isArray(raw)) return [];
  const out: Look[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    const image = typeof o.image === 'string' ? o.image : '';
    if (typeof o.id !== 'string' || !/^https:\/\//.test(image) || !isAudience(o.audience)) continue;
    const items = (Array.isArray(o.items) ? o.items : [])
      .filter((i): i is LookItemRef => !!i && typeof i === 'object' && typeof (i as LookItemRef).item_id === 'string' && typeof (i as LookItemRef).slug === 'string')
      .map((i) => ({ item_id: i.item_id, slug: i.slug, variant_id: typeof i.variant_id === 'string' ? i.variant_id : null, position: Number(i.position) || 0 }))
      .sort((a, b) => a.position - b.position);
    if (!items.length) continue;
    const sizes = o.sizes && typeof o.sizes === 'object' && !Array.isArray(o.sizes)
      ? Object.fromEntries(Object.entries(o.sizes as Record<string, unknown>).filter(([k, v]) => /^\d{2,4}$/.test(k) && typeof v === 'string' && /^https:\/\//.test(v)) as [string, string][])
      : {};
    out.push({
      id: o.id, audience: o.audience, image, sizes, items,
      title: typeof o.title === 'string' ? o.title : '', caption: typeof o.caption === 'string' ? o.caption : '',
      alt: typeof o.alt === 'string' ? o.alt : '',
      translations: o.translations && typeof o.translations === 'object' ? (o.translations as Tr) : undefined,
    });
  }
  return out;
}

/** a look's words in the page's language — the translation when it has a title, else the store's own words */
export function localizeLook(l: Look, lang: Lang, own: Lang): Look {
  if (lang === own) return l;
  const tr = (l.translations as Record<string, Record<string, unknown>> | undefined)?.[lang];
  const title = typeof tr?.title === 'string' ? tr.title.trim() : '';
  if (!title) return l;
  const s = (k: string) => (typeof tr?.[k] === 'string' ? (tr[k] as string).trim() : '');
  return { ...l, title, caption: s('caption'), alt: s('alt') };
}

/** the srcset of a look's picture from its sizes ("<width>" → url) */
export function lookSrcSet(sizes: Record<string, string>): string | undefined {
  const e = Object.entries(sizes).sort((a, b) => Number(a[0]) - Number(b[0]));
  return e.length > 1 ? e.map(([w, u]) => `${u} ${w}w`).join(', ') : undefined;
}

/**
 * where a card stands in the carousel: 0 = the selected one, ±1 / ±2 its neighbours, 'far' the rest — the shortest way round
 * (a loop), so the last look is the first one's neighbour. Every position has a CSS class (no style= — the CSP).
 */
export type Slot = -2 | -1 | 0 | 1 | 2 | 'far';
export function slotOf(index: number, active: number, count: number): Slot {
  if (count <= 0) return 'far';
  let d = (((index - active) % count) + count) % count;
  if (d > count / 2) d -= count;
  // with 4 looks the one across is either side — keep it on one side (+2), never both
  if (count % 2 === 0 && d === -count / 2) d = count / 2;
  return d >= -2 && d <= 2 ? (d as Slot) : 'far';
}
export const wrap = (i: number, count: number) => (count ? ((i % count) + count) % count : 0);

/** a product's choice in the panel: its options' values, and the variant they make (null: no such combination) */
export function variantFor(p: Pick<Product, 'options' | 'variants'>, picked: string[]): Variant | null {
  if (!p.options.length) return p.variants[0] ?? null;
  return p.variants.find((v) => p.options.every((o) => v.options[o.position - 1] === picked[o.position - 1])) ?? null;
}

/** the first choice of an item: the look's own variant when the product still has it (in stock first), else the first in stock */
export function startPick(p: Pick<Product, 'options' | 'variants'>, preferred: string | null): string[] {
  const pref = preferred ? p.variants.find((v) => v.id === preferred) : undefined;
  const v = (pref && pref.in_stock ? pref : undefined) ?? p.variants.find((x) => x.in_stock) ?? pref ?? p.variants[0];
  return v ? v.options.slice() : ['', '', ''];
}

/** a value picked on one option: keep a combination that exists (the first one with that value, in stock first) */
export function repick(p: Pick<Product, 'options' | 'variants'>, picked: string[], pos: number, value: string): string[] {
  const next = picked.slice(); next[pos - 1] = value;
  if (!p.variants.some((v) => p.options.every((o) => v.options[o.position - 1] === next[o.position - 1]))) {
    const v = p.variants.find((x) => x.options[pos - 1] === value && x.in_stock) ?? p.variants.find((x) => x.options[pos - 1] === value);
    if (v) for (const o of p.options) next[o.position - 1] = v.options[o.position - 1];
  }
  return next;
}

/** whether a value can be picked with the other choices (an existing variant) */
export function valueExists(p: Pick<Product, 'options' | 'variants'>, picked: string[], pos: number, value: string): boolean {
  return p.variants.some((v) => v.options[pos - 1] === value && p.options.every((o) => o.position === pos || v.options[o.position - 1] === picked[o.position - 1]));
}

/**
 * "הוספת כל הלוק לסל": the lines to add — one unit of the chosen variant of every item that can be bought and is in stock.
 * `missing` — items whose choice is not a variant (the shopper must choose); out-of-stock items are skipped, never added.
 */
export function lookLines(items: { product: Pick<Product, 'id' | 'options' | 'variants' | 'can_buy' | 'in_stock'>; picked: string[] }[]):
  { lines: { item: string; variant: string | null }[]; missing: number; skipped: number } {
  const lines: { item: string; variant: string | null }[] = [];
  let missing = 0, skipped = 0;
  for (const { product: p, picked } of items) {
    if (!p.can_buy) { skipped++; continue; }
    if (!p.options.length) { if (p.in_stock) lines.push({ item: p.id, variant: null }); else skipped++; continue; }
    const v = variantFor(p, picked);
    if (!v) { missing++; continue; }
    if (!v.in_stock) { skipped++; continue; }
    lines.push({ item: p.id, variant: v.id });
  }
  return { lines, missing, skipped };
}

/** the sum of a look's chosen variants (agorot-safe: the prices are numbers with 2 decimals, summed in cents) */
export function lookTotal(items: { product: Pick<Product, 'price' | 'options' | 'variants' | 'can_buy' | 'in_stock'>; picked: string[] }[]): number {
  // the same items lookLines puts in the cart: not one that cannot be bought or is out of stock (review 2.145)
  let cents = 0;
  for (const { product: p, picked } of items) {
    if (!p.can_buy) continue;
    const v = variantFor(p, picked);
    if (!p.options.length ? !p.in_stock : v && !v.in_stock) continue;
    cents += Math.round((v ? v.price : p.price) * 100);
  }
  return cents / 100;
}

/** the most looks sf_looks returns (its "limit 60") — a list this long may not be all of them */
export const LOOKS_LIMIT = 60;
/** 2.146: a tab of an audience is shown only when the store has a look for it — never a tab that opens on "no looks". Counted
 *  after cleanLooks (a look the page would drop gives no tab). The tab open now is always shown, and so is every tab when the
 *  list may be cut (LOOKS_LIMIT) or could not be read (undefined): an unknown is never hidden. */
export function lookTab(current: Audience | null, all: unknown): (a: Audience) => boolean {
  if (all === undefined) return () => true;
  const raw = Array.isArray(all) ? all : [];
  const has = new Set(cleanLooks(raw).map((l) => l.audience));
  return (a) => a === current || raw.length >= LOOKS_LIMIT || has.has(a);
}
