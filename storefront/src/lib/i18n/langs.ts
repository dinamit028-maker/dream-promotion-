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
