/**
 * 2.145: the wishlist — only in the shopper's browser (localStorage, one key per store), never sent and no cookie. What is
 * kept is enough to show a card and lead back to the product: its address, name and one picture. The price and stock are
 * never kept (they change): the product page shows them live. Pure — the components call these with the stored text.
 */
export interface WishItem { slug: string; name: string; image: string }

export const WISH_MAX = 60;
export const WISH_EVENT = 'sf-wishlist';
export const wishKey = (store: string) => `sf_wish_${store}`;

const SLUG = /^[^\s/?#<>"'\\]{1,200}$/;
const okImage = (u: unknown): string => (typeof u === 'string' && /^https:\/\/[^\s<>"'\\]+$/.test(u) && u.length <= 1000 ? u : '');

/** the stored text → the list: anything malformed is left out, a slug only once, at most WISH_MAX */
export function readWish(raw: string | null): WishItem[] {
  let v: unknown;
  try { v = JSON.parse(raw ?? '[]'); } catch { return []; }
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: WishItem[] = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    if (typeof o.slug !== 'string' || !SLUG.test(o.slug) || seen.has(o.slug)) continue;
    const name = typeof o.name === 'string' ? o.name.trim().slice(0, 200) : '';
    if (!name) continue;
    seen.add(o.slug);
    out.push({ slug: o.slug, name, image: okImage(o.image) });
    if (out.length >= WISH_MAX) break;
  }
  return out;
}

export const hasWish = (list: WishItem[], slug: string) => list.some((i) => i.slug === slug);

/** add (to the top) or remove one product; the newest stays when the list is full */
export function toggleWish(list: WishItem[], item: WishItem): WishItem[] {
  if (hasWish(list, item.slug)) return list.filter((i) => i.slug !== item.slug);
  return readWish(JSON.stringify([item, ...list]));
}

export const removeWish = (list: WishItem[], slug: string) => list.filter((i) => i.slug !== slug);
