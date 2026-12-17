import type { Lang } from './langs';

/**
 * 2.139: the products' names in the page's language — the cart and the checkout (their lines carry the item's id). The names
 * come from sf_item_names (migration 20261216007900: only the names that have a translation). A line with no translated name
 * keeps the store's own name, marked with the store's language (langAttrs) — a translated one is in the page's language.
 * An order's page (sf_order_view) carries no item ids: its names stay the store's own (marked), as in 2.136.
 * Pure (the cart's browser component uses it); the fetch is lib/item-names.ts (the server's).
 */
export type ItemNames = Record<string, string>;

/** the names of one language from sf_item_names' answer: only non-empty strings, trimmed */
export function namesIn(raw: unknown, lang: Lang): ItemNames {
  const out: ItemNames = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, tr] of Object.entries(raw as Record<string, unknown>)) {
    const v = tr && typeof tr === 'object' ? (tr as Record<string, unknown>)[lang] : undefined;
    if (typeof v === 'string' && v.trim()) out[id] = v.trim();
  }
  return out;
}

/** a line's name: the translated one when there is, else the stored one; `own` — the stored one is shown (mark its language) */
export function lineName(names: ItemNames, item: string, stored: string): { name: string; own: boolean } {
  const tr = Object.hasOwn(names, item) ? names[item] : '';
  return tr ? { name: tr, own: false } : { name: stored, own: true };
}
