import { DAY_NAMES, type Business } from './business';
import { excerpt, telHref, validTiers, variantLabel } from './format';
import type { Site } from './site';
import { BCP47, langOf, OG_LOCALE, type Lang } from './i18n/langs';
import { translatedIn, withPrefix } from './i18n/paths';
import type { Product, Store, StoreAny, StoreShipping } from './types';

/** schema.org for search engines: who the business is, the site (with its search), a product, the breadcrumbs */
type Live = Site & { store: Store };
const enc = (s: string) => encodeURIComponent(s);

/** 2.133: the hosts whose links in the store's menus are its profiles (sameAs) — only https, only these */
const SOCIAL = /^(www\.|m\.)?(instagram\.com|facebook\.com|tiktok\.com|youtube\.com|linkedin\.com|x\.com|twitter\.com|pinterest\.com|threads\.net)$/i;
export function socialLinks(store: Store): string[] {
  const out: string[] = [];
  for (const l of [...store.menus.main, ...store.menus.footer]) {
    const href = typeof l.href === 'string' ? l.href.trim() : '';
    if (!/^https:\/\/[^\s<>"'\\]+$/.test(href)) continue;
    try { const u = new URL(href); if (u.protocol === 'https:' && SOCIAL.test(u.hostname) && u.pathname.length > 1 && !out.includes(href)) out.push(href); } catch { /* not an address */ }
  }
  return out;
}

/**
 * 2.133: the business as Google's local result reads it — the type the owner chose (settings.business.type) in place of
 * Organization, at the same @id (the WebSite's publisher). Its public name, the site, the logo, the phone, the shop's address
 * (store.contact.address — never the operator's legal address; the free "area" text is never its locality — only areaServed),
 * the opening hours (closes before opens = past midnight, as Google reads it), the area it serves, a price range, a map and its profiles. Only what is filled is written.
 */
export function localBusinessNode(site: Live, b: Business & { type: NonNullable<Business['type']> }) {
  const { store, origin } = site;
  const image = store.og_image_url || store.logo_url;
  const sameAs = socialLinks(store);
  return {
    '@type': b.type, '@id': `${origin}/#org`, name: store.name, url: `${origin}/`,
    ...(store.legal.name && store.legal.name !== store.name ? { legalName: store.legal.name } : {}),
    ...(store.logo_url ? { logo: store.logo_url } : {}),
    ...(image ? { image } : {}),
    // 2.141.1: the phone in international form (+972…) — Google's local result and a caller abroad read it as is
    ...(store.contact.phone ? { telephone: intlPhone(store.contact.phone, store.country) } : {}),
    ...(store.contact.email ? { email: store.contact.email } : {}),
    ...(store.contact.address ? { address: {
      '@type': 'PostalAddress', streetAddress: store.contact.address, ...(store.country ? { addressCountry: store.country } : {}),
    } } : {}),
    ...(b.hours.length ? { openingHoursSpecification: b.hours.map((h) => ({
      '@type': 'OpeningHoursSpecification', dayOfWeek: h.days.map((d) => DAY_NAMES[d]), opens: h.opens, closes: h.closes,
    })) } : {}),
    ...(b.area ? { areaServed: b.area } : {}),
    ...(b.priceRange ? { priceRange: b.priceRange } : {}),
    ...(b.mapUrl ? { hasMap: b.mapUrl } : {}),
    ...(sameAs.length ? { sameAs } : {}),
  };
}

export function orgJsonLd(site: Live) {
  const { store, origin } = site;
  const b = site.theme?.business;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      b?.type ? localBusinessNode(site, { ...b, type: b.type }) : {
        '@type': 'Organization', '@id': `${origin}/#org`, name: store.legal.name || store.name, url: `${origin}/`,
        ...(store.logo_url ? { logo: store.logo_url } : {}),
        ...(store.contact.phone ? { telephone: intlPhone(store.contact.phone, store.country) } : {}),
        ...(store.contact.email ? { email: store.contact.email } : {}),
        ...(store.legal.address ? { address: { '@type': 'PostalAddress', streetAddress: store.legal.address, addressCountry: store.legal.country || store.country } } : {}),
      },
      {
        '@type': 'WebSite', '@id': `${origin}/#website`, url: `${origin}/`, name: store.name, inLanguage: BCP47[langOf(store.lang)],
        publisher: { '@id': `${origin}/#org` },
        potentialAction: {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${origin}${site.prefix}/search?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        },
      },
    ],
  };
}

export function breadcrumbsJsonLd(origin: string, items: { name: string; path: string }[]) {
  return {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: `${origin}${it.path}` })),
  };
}

const gtin = (code: string) => (/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code) ? code : undefined);
const availability = (ok: boolean) => (ok ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock');

/**
 * a product sold by a quote: "from <price>" as an AggregateOffer — lowPrice the lowest of its "from" price and its tiers'
 * prices, highPrice the highest (only when they differ); none without a price above 0
 */
export function quoteOffer(q: NonNullable<Product['quote']>, storeCurrency: string, url: string) {
  // the tiers the page shows (format.ts quoteTierRows — the same rows), never a malformed one
  const prices = [q.from, ...validTiers(q.tiers).map((t) => t.price)].filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
  if (!prices.length) return undefined;
  const low = Math.min(...prices), high = Math.max(...prices);
  return {
    '@type': 'AggregateOffer', url, lowPrice: low, ...(high > low ? { highPrice: high } : {}), priceCurrency: q.currency || storeCurrency,
    availability: 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition',
  };
}

/**
 * 2.141.3: an offer's delivery for Google (OfferShippingDetails) — only the store's real terms (sf_store_shipping, the same
 * numbers the cart charges): the delivery price, 0 when one unit at this price already passes "free over"; to the store's
 * country. No delivery, no country, another currency or a number that is not a price — nothing (never a guess). No delivery
 * time and no return policy: the store has no such data (returns differ by product — written in its policy page).
 */
export function shippingDetails(sh: StoreShipping | null | undefined, price: number, currency: string) {
  const d = sh?.delivery;
  if (!d || !sh?.country || sh.currency !== currency || !Number.isFinite(price)) return undefined;
  const rate = d.price == null ? NaN : Number(d.price), over = d.free_over == null ? NaN : Number(d.free_over);
  if (!Number.isFinite(rate) || rate < 0) return undefined;
  const free = Number.isFinite(over) && price >= over; // the cart's rule (sf_delivery_price): free from "free over" up, 0 included
  return {
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', value: free ? 0 : rate, currency },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: sh.country },
  };
}

export function productJsonLd(site: Live, p: Product, inLang?: Lang, shipping?: StoreShipping | null) {
  // 2.136: the same @id in every language (one product); its url and its language — the page's (a site in more than one)
  const id = `${site.origin}/products/${enc(p.slug)}#product`;
  const url = `${site.origin}${inLang && inLang !== site.defaultLang ? `/${inLang}` : ''}/products/${enc(p.slug)}`;
  const images = p.images.map((i) => i.sizes?.['1600'] || i.sizes?.['800'] || i.url).filter(Boolean);
  const currency = site.store.currency;
  // a product sold by a quote: no price to pay, but its "from" price of one unit (in its own currency) is an AggregateOffer's
  // lowPrice — the same number the page shows; no "from" price, no offer
  const offers = p.quote ? quoteOffer(p.quote, currency, url) : p.variants.length
    ? p.variants.map((v) => ({
        '@type': 'Offer', url: `${url}?variant=${v.id}`, name: variantLabel(v) || undefined, sku: v.sku || undefined, gtin: gtin(v.barcode),
        price: v.price, priceCurrency: currency, availability: availability(v.in_stock), itemCondition: 'https://schema.org/NewCondition',
        shippingDetails: shippingDetails(shipping, Number(v.price), currency),
      }))
    : { '@type': 'Offer', url, price: p.price, priceCurrency: currency, availability: availability(p.in_stock), itemCondition: 'https://schema.org/NewCondition',
        shippingDetails: shippingDetails(shipping, Number(p.price), currency) };
  return {
    '@context': 'https://schema.org', '@type': 'Product', '@id': id, name: p.name, url, ...(inLang && site.languages.length > 1 ? { inLanguage: BCP47[inLang] } : {}),
    description: excerpt(p.seo_description || p.description, 500) || undefined,
    image: images.length ? images : undefined,
    sku: p.sku || undefined, gtin: gtin(p.barcode),
    brand: p.manufacturer ? { '@type': 'Brand', name: p.manufacturer } : undefined,
    countryOfOrigin: p.country_of_origin || undefined,
    offers,
  };
}

const https = (v: unknown): string | null =>
  typeof v === 'string' && /^https:\/\/[^\s<>"'\\]+$/.test(v.trim()) && v.trim().length <= 500 ? v.trim() : null;

/**
 * The picture a shared link shows when the page has none of its own (a page, a policy, the catalog…): the store's own share
 * picture (stores.og_image_url, 1200×630 — migration 7400), else its logo.
 */
export function defaultOgImage(store: StoreAny): string | null {
  return https((store as { og_image_url?: string }).og_image_url) ?? https(store.logo_url);
}

/** the tab's icon: the store's own (stores.favicon_url — migration 7400), else its logo; null = none */
export function storeIcon(store: StoreAny): string | null {
  return https(store.favicon_url) ?? https(store.logo_url);
}

/** the home page's <title>: the store's SEO title when it wrote one, else its name (never the template: it is absolute) */
export const homeTitle = (store: StoreAny) => ((store as { seo_title?: string }).seo_title ?? '').replace(/\s+/g, ' ').trim() || store.name;

/** Open Graph of a page: a page's own object replaces the layout's (Next merges metadata one key deep), so every page
 *  builds it here, with the store's name — and the store's default picture when the page has none (a product: its first) */
export function og(site: Site, o: { url: string; title?: string; description?: string; image?: string | null; type?: 'website' | 'article'; langs?: readonly Lang[] }) {
  const image = https(o.image) ?? defaultOgImage(site.store);
  // 2.136: a site in more than one language — the page's address in its language and the other languages it has
  // (og:locale:alternate); a page with no translation here shares the store's own language's address. One language: as before.
  const own = translatedIn(site, o.langs);
  const alternateLocale = own && (site.languages?.length ?? 0) > 1
    ? site.languages.filter((l) => l !== site.lang && (l === site.defaultLang || !o.langs || o.langs.includes(l))).map((l) => OG_LOCALE[l]) : [];
  return {
    siteName: site.store.name, locale: OG_LOCALE[own ? langOf(site.store.lang) : site.defaultLang], ...(alternateLocale.length ? { alternateLocale } : {}), type: o.type ?? 'website',
    url: own ? withPrefix(site.prefix, o.url) : o.url, title: o.title, description: o.description || undefined, images: image ? [image] : undefined,
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A page's own title, without the store's name at its end: the layout's template adds " | <store>" itself, so a SEO title the
 * business wrote as "איך מזמינים | Follow Me" (or " - Follow Me", " – follow  me", "— FollowMe") would say the name twice.
 * Case and spaces do not matter; only after a separator (| - – — · : •), so a title that merely ends with the same word stays.
 * A title that is only the store's name is the store's name, once (absolute: the template is not applied to it).
 */
/** 2.141.1: the phone for search engines in +972… form when it is a plain number; else (a *star number, an extension, abroad) as written */
export function intlPhone(phone: string, country: string | null | undefined): string {
  const t = phone.trim();
  if (/[^\d\s()+\-.]/.test(t)) return t;
  const tel = telHref(t, country).slice(4);
  return tel.startsWith('+') ? tel : t;
}

export function pageTitle(title: string, storeName: string): string | { absolute: string } {
  const t = (title ?? '').replace(/\s+/g, ' ').trim();
  const name = (storeName ?? '').replace(/\s+/g, '').normalize('NFC');
  if (!name) return t;
  // the name with any spaces (or none) between its letters
  const pattern = [...name].map(escapeRe).join('\\s*');
  if (new RegExp(`^${pattern}$`, 'iu').test(t.normalize('NFC'))) return { absolute: storeName.trim() };
  const tail = new RegExp(`^(.*?)\\s*[|\\-–—·:•]+\\s*${pattern}\\s*$`, 'iu');
  let out = t.normalize('NFC');
  for (let m = out.match(tail); m; m = out.match(tail)) out = m[1].trim();
  return out || { absolute: storeName.trim() };
}
