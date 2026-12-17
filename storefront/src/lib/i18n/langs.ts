/**
 * 2.134: the languages a store's site can speak — the store's own (stores.lang) for now; from 2.136 also its other languages
 * (/en, /ar). Pure, no import: the browser's parts may use it too. Hebrew and Arabic read right-to-left.
 */
export const SUPPORTED = ['he', 'en', 'ar'] as const;
export type Lang = (typeof SUPPORTED)[number];
export const DEFAULT_LANG: Lang = 'he';

/** a value from the database (or anywhere) → a language we speak; anything else is Hebrew, as every store was before */
export const isLang = (v: unknown): v is Lang => typeof v === 'string' && (SUPPORTED as readonly string[]).includes(v);
export const langOf = (v: unknown): Lang => (isLang(v) ? v : DEFAULT_LANG);

/** the direction of a page in this language (<html dir>) */
export const dirOf = (lang: Lang): 'rtl' | 'ltr' => (lang === 'en' ? 'ltr' : 'rtl');

/** each language by its own name — what a language switcher shows (never translated) */
export const NATIVE_NAMES: Record<Lang, string> = { he: '\u05e2\u05d1\u05e8\u05d9\u05ea', en: 'English', ar: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629' };

/** BCP 47 — schema.org's inLanguage, hreflang ("he-IL" as the site always wrote it) */
export const BCP47: Record<Lang, string> = { he: 'he-IL', en: 'en', ar: 'ar' };

/** Open Graph's locale (og:locale) */
export const OG_LOCALE: Record<Lang, string> = { he: 'he_IL', en: 'en_US', ar: 'ar_AR' };

/**
 * The locale Intl formats numbers, prices and dates with: Israel's conventions in each language (the shekel, the day before the
 * month). Arabic with Latin digits (-u-nu-latn) — prices, phones and quantities read the same as on the receipt.
 */
export const INTL_LOCALE: Record<Lang, string> = { he: 'he-IL', en: 'en-IL', ar: 'ar-IL-u-nu-latn' };
export const intlLocale = (lang: Lang): string => INTL_LOCALE[lang] ?? INTL_LOCALE.he;

/** 2.136: a run of words in another language than the page's (the store's own, no translation yet) — its lang and dir; nothing
 *  for undefined (so a page in the store's own language is exactly as before) */
export const langAttrs = (lang: Lang | undefined): { lang?: Lang; dir?: 'rtl' | 'ltr' } => (lang ? { lang, dir: dirOf(lang) } : {});
/** 2.136 (review): the language of the store's own words that have no translation yet — product names in the cart, the
 *  checkout and an order: the store's own language on a page in another one; undefined on a page in its own. 2.139: the cart and
 *  the checkout mark only a name that is not translated (lib/i18n/item-names.ts); an order's page marks them all */
export const ownWordsLang = (site: { lang: Lang; defaultLang: Lang }): Lang | undefined => (site.lang === site.defaultLang ? undefined : site.defaultLang);

/** 2.136: each language by a short code of its own — the switcher in a computer's header (עב / EN / ع); its full name is read */
export const SHORT_NAMES: Record<Lang, string> = { he: '\u05e2\u05d1', en: 'EN', ar: '\u0639' };

/** 2.136: the languages of a store's site — its own first (stores.lang), then the others it turned on (stores.languages), each
 *  once; anything unknown is left out. Before migration 7900 (no languages): the store's own only. */
export function storeLanguages(lang: unknown, more: unknown): Lang[] {
  const first = langOf(lang);
  const out: Lang[] = [first];
  for (const l of Array.isArray(more) ? more : []) if (isLang(l) && !out.includes(l)) out.push(l);
  return out;
}
