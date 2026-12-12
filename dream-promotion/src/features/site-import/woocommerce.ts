/**
 * WooCommerce → the importer's shapes. Only the public APIs a WooCommerce site serves to every visitor:
 *  - the Store API v1 (/wp-json/wc/store/v1/products, …/products/categories, …/products/<variation id>) — prices in minor units
 *  - WordPress's REST v2 pages (/wp-json/wp/v2/pages) and media (/wp-json/wp/v2/media/<id> — Flatsome's [ux_image id=N])
 * Pure functions: the server fetches (lib/server/site-import), these read what came back.
 */
import { LIMITS, uniqueClean } from '@/features/catalog/catalog';
import { lowestPrice, minorToPrice } from './money';
import { collectImages, detectForms, escapeTokens, htmlToText, plainLine, shortcodeOnly } from './html';
import { decodeSegment, hashId, uniqueImages, type ProductType, type SrcCollection, type SrcImage, type SrcPage, type SrcProduct, type SrcVariant } from './types';

export const WOO_PER_PAGE = 100;
export const wooUrls = {
  probe: (o: string) => `${o}/wp-json/wc/store/v1/products?per_page=1`,
  products: (o: string, page: number) => `${o}/wp-json/wc/store/v1/products?per_page=${WOO_PER_PAGE}&page=${page}`,
  categories: (o: string, page: number) => `${o}/wp-json/wc/store/v1/products/categories?per_page=${WOO_PER_PAGE}&page=${page}`,
  variation: (o: string, id: string) => `${o}/wp-json/wc/store/v1/products/${encodeURIComponent(id)}`,
  pages: (o: string, page: number) => `${o}/wp-json/wp/v2/pages?per_page=${WOO_PER_PAGE}&page=${page}&_fields=id,slug,link,title,content,parent,menu_order`,
  media: (o: string, id: string) => `${o}/wp-json/wp/v2/media/${encodeURIComponent(id)}?_fields=id,source_url,alt_text`,
};

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {});
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** a Store API "prices" object → decimal strings (string math: the amount in minor units and the currency's minor unit) */
export function wooPrices(p: unknown): { price: string | null; regular: string | null; currency: string } {
  const x = obj(p);
  const unit = Number(x.currency_minor_unit ?? 2);
  const price = minorToPrice(str(x.price), unit);
  const regular = minorToPrice(str(x.regular_price), unit);
  return { price, regular: regular ?? price, currency: str(x.currency_code).toUpperCase().slice(0, 3) };
}

const TYPES: ProductType[] = ['simple', 'variable', 'grouped', 'external'];
const image = (i: unknown): SrcImage | null => {
  const x = obj(i);
  const src = str(x.src);
  if (!/^https?:\/\//i.test(src)) return null;
  return { id: x.id ? `m${str(x.id)}` : `u${hashId(src)}`, src, alt: plainLine(str(x.alt) || str(x.name), LIMITS.alt), variantIds: [] };
};
const stockText = (x: Record<string, any>): string => {
  if (x.is_in_stock === false) return 'אזל במלאי';
  if (typeof x.low_stock_remaining === 'number') return `נשארו ${x.low_stock_remaining}`;
  const t = plainLine(str(obj(x.stock_availability).text), 60);
  return t || (x.is_in_stock ? 'במלאי' : '');
};

/** description = the short one, a blank line, the full one (plain text, up to 5000) */
export function joinDescription(shortHtml: string, fullHtml: string): string {
  const a = htmlToText(shortHtml, LIMITS.description), b = htmlToText(fullHtml, LIMITS.description);
  const both = a && b && a !== b ? `${a}\n\n${b}` : a || b;
  if (both.length <= LIMITS.description) return both;
  const cut = both.slice(0, LIMITS.description);
  const at = cut.lastIndexOf('\n');
  return (at > LIMITS.description * 0.6 ? cut.slice(0, at) : cut).trim();
}

/** one product of /wc/store/v1/products */
export function wooProduct(raw: unknown, origin: string): SrcProduct {
  const x = obj(raw);
  const id = str(x.id);
  const type: ProductType = TYPES.includes(x.type) ? x.type : 'other';
  const prices = wooPrices(x.prices);
  const attrs = arr(x.attributes).map(obj).filter((a) => a.has_variations);
  const options = attrs.map((a) => ({ name: plainLine(str(a.name), LIMITS.option), values: arr(a.terms).map((t) => plainLine(str(obj(t).name), LIMITS.choice)).filter(Boolean) }));
  const valueOf = (a: Record<string, any>, value: string) => {
    if (!value) return '';
    const t = arr(a.terms).map(obj).find((t) => str(t.slug) === value || decodeSegment(str(t.slug)) === decodeSegment(value) || str(t.name) === value);
    return t ? plainLine(str(t.name), LIMITS.choice) : plainLine(decodeSegment(value), LIMITS.choice);
  };
  const variationRefs = type === 'variable' ? arr(x.variations).map(obj).filter((v) => str(v.id)).map((v) => {
    const out: Record<string, string> = {};
    attrs.forEach((a, i) => {
      const hit = arr(v.attributes).map(obj).find((va) => str(va.name).toLowerCase() === str(a.name).toLowerCase() || (a.taxonomy && str(va.name) === str(a.taxonomy)));
      out[options[i].name] = valueOf(a, str(hit?.value));
    });
    return { id: str(v.id), attrs: out };
  }) : [];
  const short = str(x.short_description), full = str(x.description);
  const notes: string[] = [];
  if (type === 'grouped') notes.push('מוצר מקובץ (grouped) — לא מיובא');
  if (type === 'external') notes.push('מוצר חיצוני (external) — לא מיובא');
  return {
    id: `p:${id}`, type, name: plainLine(str(x.name), LIMITS.name), slug: decodeSegment(str(x.slug)), url: str(x.permalink) || `${origin}/product/${str(x.slug)}/`,
    sku: str(x.sku).trim().slice(0, LIMITS.sku), description: joinDescription(short, full), seoDescription: plainLine(short, LIMITS.seoDescription),
    price: prices.price, regular: prices.regular, currency: prices.currency, manufacturer: '',
    tags: uniqueClean(arr(x.tags).map((t) => plainLine(str(obj(t).name), LIMITS.tag)), LIMITS.tag),
    collectionIds: arr(x.categories).map((c) => `c:${str(obj(c).id)}`).filter((c) => c !== 'c:'),
    images: uniqueImages(arr(x.images).map(image).filter((i): i is SrcImage => !!i)),
    options, variants: [], variationRefs, stock: stockText(x), notes,
  };
}

/**
 * One variation (/wc/store/v1/products/<id>) of a variable product → its variants. A value of "any" ("" at the source) stands for
 * every value of that attribute, so the variation becomes one variant per value (the same price; the first keeps the SKU).
 */
export function wooVariation(raw: unknown, parent: Pick<SrcProduct, 'options'>, ref: { id: string; attrs: Record<string, string> }): SrcVariant[] {
  const x = obj(raw);
  const p = wooPrices(x.prices);
  const lists = parent.options.map((o) => (ref.attrs[o.name] ? [ref.attrs[o.name]] : o.values));
  const combos = lists.reduce<string[][]>((acc, l) => acc.flatMap((a) => l.map((v) => [...a, v])), [[]]);
  const img = arr(x.images).map(image).find((i) => i);
  const baseSku = (str(x.sku).trim() || `wc-${ref.id}`).slice(0, LIMITS.sku);
  return combos.map((options, n) => ({
    id: combos.length === 1 ? `v:${ref.id}` : `v:${ref.id}:${n + 1}`,
    options, price: p.price, regular: p.regular,
    sku: n === 0 ? baseSku : `${baseSku.slice(0, LIMITS.sku - String(n + 1).length - 1)}-${n + 1}`,
    imageId: img?.id ?? null, stock: stockText(x),
  }));
}
/** the pictures of a variation (added to its parent's, each once) */
export function wooVariationImages(raw: unknown): SrcImage[] {
  return uniqueImages(arr(obj(raw).images).map(image).filter((i): i is SrcImage => !!i));
}

/** a variable product's price: its lowest variation's */
export const variableItemPrice = (p: Pick<SrcProduct, 'price' | 'variants'>) => lowestPrice(p.variants.map((v) => v.price)) ?? p.price;

/** one category of /wc/store/v1/products/categories */
export function wooCategory(raw: unknown): SrcCollection {
  const x = obj(raw);
  const img = obj(x.image);
  return {
    id: `c:${str(x.id)}`, title: plainLine(str(x.name), 80), slug: decodeSegment(str(x.slug)), description: htmlToText(str(x.description), 2000),
    parentId: Number(x.parent) > 0 ? `c:${str(x.parent)}` : null, count: Number.isFinite(Number(x.count)) ? Number(x.count) : null,
    url: str(x.permalink), imageUrl: /^https?:\/\//.test(str(img.src)) ? str(img.src) : '',
  };
}
/** a collection that is not worth a Dream collection: WooCommerce's default "uncategorized" with nothing in it */
export const skipCategory = (c: SrcCollection) => (c.slug === 'uncategorized' || c.slug === 'ללא-קטגוריה') && !c.count;

/** WooCommerce's own pages (the cart, the checkout, the account, the shop's list, WordPress's sample) — Dream has its own */
export const SYSTEM_PAGES = ['cart', 'checkout', 'my-account', 'sample-page', 'shop', 'סל-קניות', 'עגלה', 'קופה', 'החשבון-שלי', 'חנות'];
const POLICY = /privacy|פרטיות|return|refund|החזר|החלפ|ביטול[- ]עסקה|terms|תקנון|תנאי[- ]שימוש|accessib|נגישות|shipping|משלוח|cookie|עוגיות/i;
/** a page that reads like a policy: imported as an ordinary unpublished page, flagged — never written as a policy */
export const policyLike = (title: string, slug: string) => POLICY.test(title) || POLICY.test(slug);

/** why a page is not imported (null: it is) */
export function pageProblem(slug: string, html: string, opts: { protectedPage?: boolean } = {}): string | null {
  if (SYSTEM_PAGES.includes(decodeSegment(slug))) return 'עמוד מערכת של החנות (סל / קופה / חשבון) — ל-Dream יש משלה';
  if (opts.protectedPage) return 'עמוד מוגן בסיסמה';
  if (/\[woocommerce_(cart|checkout|my_account)\b|wp:woocommerce\/(cart|checkout)|woocommerce-(cart|checkout)\b/i.test(html)) return 'עמוד מערכת של החנות (סל / קופה / חשבון) — ל-Dream יש משלה';
  if (shortcodeOnly(html)) return 'רק קוד של תוסף (shortcode), בלי טקסט להעביר';
  if (!htmlToText(html).replace(/​/g, '').trim()) return 'עמוד ריק';
  return null;
}

/** one page of /wp/v2/pages */
export function wooPage(raw: unknown, origin: string): SrcPage {
  const x = obj(raw);
  const html = str(obj(x.content).rendered);
  const slug = decodeSegment(str(x.slug));
  const title = plainLine(str(obj(x.title).rendered), 120) || escapeTokens(slug);
  const link = str(x.link) || `${origin}/${str(x.slug)}/`;
  const imgs = collectImages(html, link);
  return {
    id: `pg:${str(x.id)}`, slug, title, url: link, body: htmlToText(html, 30_000),
    images: [...imgs.urls, ...imgs.mediaIds.map((m) => `wp-media:${m}`)], forms: detectForms(html),
    skip: pageProblem(slug, html, { protectedPage: obj(x.content).protected === true }), policyLike: policyLike(title, slug),
    parentId: Number(x.parent) > 0 ? `pg:${str(x.parent)}` : null, order: Number(x.menu_order) || 0,
  };
}
