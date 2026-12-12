/**
 * Shopify → the importer's shapes. Only the public JSON every Shopify store serves to every visitor: /products.json,
 * /collections.json, /collections/<handle>/products.json (which products are in a collection), /pages.json (not on every store —
 * 404 / 401 is reported) and /meta.json (the store's currency). Prices are decimal strings already ("129.90").
 */
import { LIMITS, MAX_OPTIONS, uniqueClean } from '@/features/catalog/catalog';
import { decimalToPrice, isSale, lowestPrice, priceCents } from './money';
import { collectImages, detectForms, escapeTokens, htmlToText, plainLine } from './html';
import { policyLike } from './woocommerce';
import { decodeSegment, hashId, uniqueImages, type SrcCollection, type SrcImage, type SrcPage, type SrcProduct, type SrcVariant } from './types';

export const SHOPIFY_LIMIT = 250;
export const shopifyUrls = {
  meta: (o: string) => `${o}/meta.json`,
  probe: (o: string) => `${o}/products.json?limit=1`,
  products: (o: string, page: number) => `${o}/products.json?limit=${SHOPIFY_LIMIT}&page=${page}`,
  productsSince: (o: string, since: string) => `${o}/products.json?limit=${SHOPIFY_LIMIT}&since_id=${encodeURIComponent(since)}`,
  collections: (o: string, page: number) => `${o}/collections.json?limit=${SHOPIFY_LIMIT}&page=${page}`,
  members: (o: string, handle: string, page: number) => `${o}/collections/${encodeURIComponent(handle)}/products.json?limit=${SHOPIFY_LIMIT}&page=${page}`,
  pages: (o: string, page: number) => `${o}/pages.json?limit=${SHOPIFY_LIMIT}&page=${page}`,
};

const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const obj = (v: unknown): Record<string, any> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {});
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/** the store's currency (meta.json), upper case, or '' */
export const shopifyCurrency = (meta: unknown) => (/^[A-Za-z]{3}$/.test(str(obj(meta).currency)) ? str(obj(meta).currency).toUpperCase() : '');

/** a product with one variant called "Default Title" has no variants in Dream */
export const isDefaultOnly = (x: Record<string, any>) => {
  const v = arr(x.variants);
  return v.length <= 1 && (!v.length || /^default title$/i.test(str(obj(v[0]).title)) || /^default title$/i.test(str(obj(v[0]).option1)) || arr(x.options).length <= 1 && arr(obj(arr(x.options)[0]).values).length <= 1);
};

const tagsOf = (x: Record<string, any>) => {
  const raw = Array.isArray(x.tags) ? x.tags.map(str) : str(x.tags).split(',');
  const type = str(x.product_type);
  return uniqueClean([type, ...raw].map((t) => plainLine(t, LIMITS.tag)), LIMITS.tag);
};

/** one product of /products.json */
export function shopifyProduct(raw: unknown, origin: string, currency: string): SrcProduct {
  const x = obj(raw);
  const handle = decodeSegment(str(x.handle));
  const images: SrcImage[] = uniqueImages(arr(x.images).map(obj).filter((i) => /^https?:\/\//i.test(str(i.src))).map((i) => ({
    id: i.id ? `i${str(i.id)}` : `u${hashId(str(i.src))}`, src: str(i.src), alt: plainLine(str(i.alt), LIMITS.alt),
    variantIds: arr(i.variant_ids).map((v) => `sv:${str(v)}`),
  })));
  const single = isDefaultOnly(x);
  const options = single ? [] : arr(x.options).map(obj).slice(0, MAX_OPTIONS + 1)
    .map((o) => ({ name: plainLine(str(o.name), LIMITS.option), values: arr(o.values).map((v) => plainLine(str(v), LIMITS.choice)).filter(Boolean) }));
  const variants: SrcVariant[] = arr(x.variants).map(obj).map((v) => {
    const price = decimalToPrice(str(v.price));
    const cmp = decimalToPrice(str(v.compare_at_price));
    const img = obj(v.featured_image).id ? `i${str(obj(v.featured_image).id)}` : images.find((i) => i.variantIds.includes(`sv:${str(v.id)}`))?.id ?? null;
    return {
      id: `sv:${str(v.id)}`, options: [v.option1, v.option2, v.option3].slice(0, Math.max(options.length, 1)).map((o) => plainLine(str(o), LIMITS.choice)),
      price, regular: cmp && price && isSale(price, cmp) ? cmp : price,
      sku: (str(v.sku).trim() || `sh-${str(v.id)}`).slice(0, LIMITS.sku), imageId: img,
      stock: v.available === false ? 'אזל במלאי' : v.available === true ? 'במלאי' : '',
    };
  });
  const first = variants[0];
  const price = single ? first?.price ?? null : lowestPrice(variants.map((v) => v.price));
  const cheapest = variants.find((v) => v.price !== null && price !== null && priceCents(v.price) === priceCents(price));
  const body = str(x.body_html);
  return {
    id: `p:${str(x.id)}`, type: single ? 'simple' : 'variable', name: plainLine(str(x.title), LIMITS.name), slug: handle,
    url: `${origin}/products/${str(x.handle)}`, sku: single ? first?.sku ?? `sh-${str(x.id)}` : '',
    description: htmlToText(body, LIMITS.description), seoDescription: plainLine(body, LIMITS.seoDescription),
    price, regular: (single ? first?.regular : cheapest?.regular) ?? price, currency,
    manufacturer: plainLine(str(x.vendor), LIMITS.manufacturer), tags: tagsOf(x), collectionIds: [], images,
    options, variants: single ? [] : variants, variationRefs: [],
    stock: single ? first?.stock ?? '' : `${variants.filter((v) => v.stock === 'במלאי').length} מתוך ${variants.length} וריאנטים במלאי`, notes: [],
  };
}

/** one collection of /collections.json */
export function shopifyCollection(raw: unknown, origin: string): SrcCollection {
  const x = obj(raw);
  const img = obj(x.image);
  return {
    id: `c:${str(x.id)}`, title: plainLine(str(x.title), 80), slug: decodeSegment(str(x.handle)), description: htmlToText(str(x.description ?? x.body_html), 2000),
    parentId: null, count: Number.isFinite(Number(x.products_count)) ? Number(x.products_count) : null,
    url: `${origin}/collections/${str(x.handle)}`, imageUrl: /^https?:\/\//.test(str(img.src)) ? str(img.src) : '',
  };
}

/** one page of /pages.json */
export function shopifyPage(raw: unknown, origin: string): SrcPage {
  const x = obj(raw);
  const html = str(x.body_html);
  const slug = decodeSegment(str(x.handle));
  const title = plainLine(str(x.title), 120) || escapeTokens(slug);
  const url = `${origin}/pages/${str(x.handle)}`;
  const body = htmlToText(html, 30_000);
  return {
    id: `pg:${str(x.id)}`, slug, title, url, body, images: collectImages(html, url).urls, forms: detectForms(html),
    skip: body.replace(/​/g, '').trim() ? null : 'עמוד ריק', policyLike: policyLike(title, slug), parentId: null, order: 0,
  };
}

/** the product ids of a page of /collections/<handle>/products.json */
export const memberIds = (raw: unknown) => arr(obj(raw).products).map((p) => `p:${str(obj(p).id)}`).filter((p) => p !== 'p:');
