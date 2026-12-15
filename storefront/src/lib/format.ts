import type { Card, LegalNumberKind, Product, Quote, QuoteTier, Variant } from './types';

/** the currency shoppers read as "ours" with its sign alone; any other carries its ISO code too ("$5.50 USD") — "$" alone is
 *  also the Canadian or Australian dollar, and a Hebrew site's shopper should never guess whether a price is in shekels */
export const LOCAL_CURRENCY = 'ILS';

/** ₪ — whole shekels without ".00", agorot when there are any; any other currency with its code after it ("5.50 $ USD") */
export function money(n: number | null | undefined, currency = 'ILS', lang = 'he'): string {
  if (n == null || !Number.isFinite(n)) return '';
  const whole = Math.round(n * 100) % 100 === 0;
  const code = (currency || LOCAL_CURRENCY).toUpperCase();
  const text = new Intl.NumberFormat(lang === 'he' ? 'he-IL' : 'en-US', {
    style: 'currency', currency: code, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2,
  }).format(n);
  return code === LOCAL_CURRENCY || text.includes(code) ? text : `${text} ${code}`;
}

/** "₪12" or "החל מ-₪12" (variants at different prices) */
export function priceLabel(p: Pick<Card, 'price' | 'price_max'>, currency = 'ILS'): { from: boolean; text: string } {
  return { from: p.price_max != null && p.price_max > p.price, text: money(p.price, currency) };
}

/** a product sold by a quote: its "from" price in its own currency (else the store's) — '' when the business gave none */
export const quotePrice = (q: Pick<Quote, 'from' | 'currency'>, storeCurrency = 'ILS') => (q.from != null ? money(q.from, q.currency || storeCurrency) : '');

/**
 * a quote's price tiers (2.126, migration 7400) as the shopper reads them: "100+" → the price of one unit, in the quote's own
 * currency (else the store's) — only well-formed rows (a whole quantity from 1, a price of 0 or more), by quantity, once each
 */
export function quoteTierRows(q: Pick<Quote, 'tiers' | 'currency'>, storeCurrency = 'ILS'): { min: number; qty: string; price: string }[] {
  return validTiers(q.tiers).map((t) => ({ min: t.min, qty: `${t.min.toLocaleString('he-IL')}+`, price: money(t.price, q.currency || storeCurrency) }));
}

/** the tiers a page shows (and the JSON-LD counts): well-formed, by quantity, the first of a quantity only, up to 10 */
export function validTiers(tiers: Quote['tiers']): QuoteTier[] {
  const seen = new Set<number>();
  return (Array.isArray(tiers) ? tiers : [])
    .filter((t) => t && Number.isInteger(t.min) && t.min >= 1 && typeof t.price === 'number' && Number.isFinite(t.price) && t.price >= 0)
    .sort((a, b) => a.min - b.min)
    .filter((t) => (seen.has(t.min) ? false : (seen.add(t.min), true)))
    .slice(0, 10);
}

/** what the shopper reads about availability; a count only when the store chose to show it */
export function stockLabel(inStock: boolean, stock: number | null): string {
  if (!inStock) return 'אזל המלאי';
  if (stock != null && stock > 0 && stock <= 10) return `נשארו ${stock} במלאי`;
  return 'במלאי';
}

/** the variant's options as a label: "M / שחור" */
export const variantLabel = (v: Pick<Variant, 'options'>) => v.options.filter(Boolean).join(' / ');

/** the label of the number of the company that runs the site (the line at the bottom of every page) */
export const legalNumberLabel = (kind: LegalNumberKind): string => (kind === 'company' ? 'ח.פ.' : kind === 'ein' ? 'EIN' : 'ע.מ.');

/** a WhatsApp number and the country of the store it belongs to (a local number gets the country's code — Israel only) */
export interface WhatsappTo { number: string; country: string }
/** the store's WhatsApp, for whatsappHref */
export const storeWhatsapp = (store: { contact: { whatsapp: string }; country: string }): WhatsappTo => ({ number: store.contact.whatsapp, country: store.country });

/** a WhatsApp link with a first message (digits only: 9725…) */
export function whatsappHref({ number, country }: WhatsappTo, text: string): string | null {
  let digits = number.replace(/\D/g, '');
  // an Israeli local number (05x…, 0x…) in a store of Israel (or with no country set) — WhatsApp needs the country code:
  // 0501234567 → 972501234567. A store of another country: its numbers are never guessed to be Israeli
  const il = ['', 'IL'].includes((country ?? '').trim().toUpperCase());
  if (il && /^0[2-9]\d{7,8}$/.test(digits)) digits = `972${digits.slice(1)}`;
  if (!/^\d{9,15}$/.test(digits)) return null;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

/**
 * 2.132: what the WhatsApp bar names — the page the shopper is on: on the home page the store; else the page's own heading
 * (h1 — what the shopper sees), else the tab's title without " | <store>", else the store. One line, at most 80 characters.
 */
export function pageName({ home, heading, title, store }: { home: boolean; heading?: string | null; title?: string | null; store: string }): string {
  const one = (v: string | null | undefined) => (v ?? '').replace(/\s+/g, ' ').trim();
  if (home) return one(store);
  const h = one(heading);
  const t = one(title);
  const bare = t.endsWith(` | ${one(store)}`) ? t.slice(0, -(` | ${one(store)}`).length).trim() : t;
  return (h || bare || one(store)).slice(0, 80);
}
/**
 * 2.132: what the WhatsApp bar names on a page — the store, never the page's heading, on the home page, the search (its heading
 * is the shopper's query, from the address), the cancel page and a page that was not found; elsewhere pageName
 */
export const storeNamedPath = (path: string) => path === '' || path === '/' || /^\/(search|cancel)(\/|$)/.test(path);
export function ctaPageName({ path, notFound, heading, title, store }: { path: string; notFound: boolean; heading?: string | null; title?: string | null; store: string }): string {
  return pageName({ home: notFound || storeNamedPath(path), heading, title, store });
}
/** 2.132: the WhatsApp bar's message */
export const pageMessage = (name: string) => `היי, אשמח לפרטים על ${name}`;

/** the message a product's "ask on WhatsApp" opens with */
export const productMessage = (p: Pick<Product, 'name'>, v?: Pick<Variant, 'options'> | null, url?: string) =>
  [`היי, אשמח לפרטים על ${p.name}${v && variantLabel(v) ? ` (${variantLabel(v)})` : ''}`, url].filter(Boolean).join('\n');

/** a description for search engines: the first sentence-ish 160 characters of a text (bidi isolate marks dropped — meta text is plain) */
export function excerpt(text: string, max = 160): string {
  const flat = text.replace(/[\u2066-\u2069]/g, '').replace(/^:::more\s+/gm, '').replace(/^:::.*$/gm, '').replace(/^#+\s*/gm, '').replace(/^[-*]\s+/gm, '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 30))}…`;
}
