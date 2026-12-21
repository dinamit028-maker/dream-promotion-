/**
 * 2.145: Shop the Look — the dashboard's rules of a look (migration 20261221008500: store_looks, store_look_items). A look is a
 * picture of a model (the owner's own photo) and the products in it — only products of the catalog, never a variant the look
 * makes up: the site shows each product's own price, colors, sizes and stock (sf_product). The lengths are the database's
 * checks; tests/store-looks.test.ts reads the migration and compares.
 */
import type { CatalogItem } from '@/features/catalog/catalog';

export const LOOK_AUDIENCES = [
  { id: 'women', label: 'נשים' },
  { id: 'men', label: 'גברים' },
  { id: 'mixed', label: 'קמפיין משולב' },
] as const;
export type LookAudience = (typeof LOOK_AUDIENCES)[number]['id'];
export const isLookAudience = (v: unknown): v is LookAudience => LOOK_AUDIENCES.some((a) => a.id === v);
export const audienceLabel = (a: LookAudience) => LOOK_AUDIENCES.find((x) => x.id === a)?.label ?? a;

/** the database's limits (store_looks_*_check, store_look_items trigger) */
export const LOOK_LIMITS = { title: 80, caption: 300, alt: 200, items: 8 } as const;
/** how many looks a collection shows best in the carousel (a suggestion on the screen, not a rule) */
export const LOOKS_PER_AUDIENCE = 5;

export interface LookItemRow { itemId: string; variantId: string | null; position: number }
export interface LookRow {
  id: string; audience: LookAudience; title: string; caption: string; alt: string; image: string; sizes: Record<string, string>;
  position: number; published: boolean; items: LookItemRow[]; translations: Record<string, Record<string, string>>;
}

export function toLook(r: any, items: any[]): LookRow {
  return {
    id: String(r.id), audience: isLookAudience(r.audience) ? r.audience : 'mixed', title: String(r.title ?? ''), caption: String(r.caption ?? ''),
    alt: String(r.alt ?? ''), image: String(r.image ?? ''), sizes: r.sizes && typeof r.sizes === 'object' ? r.sizes : {},
    position: Number(r.position) || 0, published: Boolean(r.published),
    translations: r.translations && typeof r.translations === 'object' ? r.translations : {},
    items: items.filter((i) => i.look_id === r.id)
      .map((i) => ({ itemId: String(i.item_id), variantId: i.variant_id ? String(i.variant_id) : null, position: Number(i.position) || 0 }))
      .sort((a, b) => a.position - b.position),
  };
}

export interface LookDraft {
  id: string | null; audience: LookAudience; title: string; caption: string; alt: string; image: string; sizes: Record<string, string>;
  published: boolean; items: { itemId: string; variantId: string | null }[];
}
export const emptyLook = (audience: LookAudience = 'women'): LookDraft =>
  ({ id: null, audience, title: '', caption: '', alt: '', image: '', sizes: {}, published: false, items: [] });
export const draftOfLook = (l: LookRow): LookDraft => ({
  id: l.id, audience: l.audience, title: l.title, caption: l.caption, alt: l.alt, image: l.image, sizes: l.sizes, published: l.published,
  items: l.items.map((i) => ({ itemId: i.itemId, variantId: i.variantId })),
});

/** a product that can be in a look: of the catalog, not a package (the database refuses a package) */
export const lookable = (it: Pick<CatalogItem, 'kind'>) => it.kind !== 'package';

/**
 * what stops saving, in words for the owner ('' = can save). Publishing needs a picture, its words for a screen reader (or a
 * title) and a product that is on the site — a look with nothing to buy is not shown to shoppers.
 */
export function lookProblem(d: LookDraft, catalog: Pick<CatalogItem, 'id' | 'kind' | 'publishOnline' | 'active'>[] | null): string {
  if (!isLookAudience(d.audience)) return 'בחרו למי הלוק: נשים, גברים או קמפיין משולב.';
  if (d.title.trim().length > LOOK_LIMITS.title) return `שם הלוק — עד ${LOOK_LIMITS.title} תווים.`;
  if (d.caption.trim().length > LOOK_LIMITS.caption) return `התיאור — עד ${LOOK_LIMITS.caption} תווים.`;
  if (d.alt.trim().length > LOOK_LIMITS.alt) return `תיאור התמונה — עד ${LOOK_LIMITS.alt} תווים.`;
  if (!/^https:\/\//.test(d.image)) return 'העלו תמונה של הלוק.';
  if (d.items.length > LOOK_LIMITS.items) return `עד ${LOOK_LIMITS.items} מוצרים בלוק.`;
  if (new Set(d.items.map((i) => i.itemId)).size !== d.items.length) return 'אותו מוצר מופיע פעמיים בלוק.';
  if (catalog) {
    const byId = new Map(catalog.map((c) => [c.id, c]));
    if (d.items.some((i) => !byId.has(i.itemId))) return 'אחד המוצרים כבר לא בקטלוג. הסירו אותו מהלוק.';
    if (d.items.some((i) => !lookable(byId.get(i.itemId)!))) return 'חבילה לא יכולה להיות חלק מלוק.';
    if (d.published) {
      if (!d.items.length) return 'כדי לפרסם, הוסיפו ללוק לפחות מוצר אחד.';
      if (!d.items.some((i) => { const c = byId.get(i.itemId)!; return c.publishOnline && c.active; })) return 'כדי לפרסם, לפחות אחד המוצרים בלוק צריך להיות מוצג באתר.';
    }
  }
  if (d.published && !d.alt.trim() && !d.title.trim()) return 'כדי לפרסם, כתבו שם ללוק או תיאור קצר של התמונה (לקוראי מסך).';
  return '';
}

/** the row written to store_looks (the business and the creator are the database's) */
export function lookColumns(d: LookDraft, storeId: string) {
  return {
    store_id: storeId, audience: d.audience, title: d.title.trim(), caption: d.caption.trim(), alt: d.alt.trim(),
    image: d.image, sizes: d.sizes, published: d.published,
  };
}

/** a product moved within the look (by ±1) — a new list, the positions are the order */
export function moveItem<T>(list: T[], i: number, by: number): T[] {
  const j = i + by;
  if (j < 0 || j >= list.length) return list;
  const next = list.slice(); [next[i], next[j]] = [next[j], next[i]];
  return next;
}
