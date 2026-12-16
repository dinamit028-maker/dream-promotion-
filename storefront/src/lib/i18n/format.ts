/**
 * 2.134: numbers, prices, dates and weekdays in the store's language — Israel's time (Asia/Jerusalem) and Israel's conventions
 * in each language (lib/i18n/langs.ts, intlLocale). Hebrew exactly as the site always wrote it (he-IL); Arabic with Latin
 * digits. Pure (tests/unit/i18n.test.ts).
 */
import { intlLocale, type Lang } from './langs';

export const TIME_ZONE = 'Asia/Jerusalem';
/** the currency shoppers read as "ours" with its sign alone; any other carries its ISO code too ("$5.50 USD") */
export const LOCAL_CURRENCY = 'ILS';

/**
 * ₪ — whole shekels without ".00", agorot when there are any; any other currency with its code after it ("5.50 $ USD"): "$"
 * alone is also the Canadian or Australian dollar, and a shopper should never guess whether a price is in shekels.
 */
export function formatMoney(n: number | null | undefined, currency = LOCAL_CURRENCY, lang: Lang = 'he'): string {
  if (n == null || !Number.isFinite(n)) return '';
  const whole = Math.round(n * 100) % 100 === 0;
  const code = (currency || LOCAL_CURRENCY).toUpperCase();
  const text = new Intl.NumberFormat(intlLocale(lang), {
    style: 'currency', currency: code, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2,
    // Hebrew as it always was; English "$5.50 USD"; Arabic "5.50 USD" (its own signs say "US$" — the code alone is clearer)
    ...(lang === 'en' ? { currencyDisplay: 'narrowSymbol' as const } : lang === 'ar' && code !== LOCAL_CURRENCY ? { currencyDisplay: 'code' as const } : {}),
  }).format(n);
  return code === LOCAL_CURRENCY || text.includes(code) ? text : `${text} ${code}`;
}

/** a whole number or a quantity: "1,000" */
export const formatNumber = (n: number, lang: Lang = 'he'): string => n.toLocaleString(intlLocale(lang));

/** a date as the site shows it ("16.12.2026" in Hebrew), in Israel's time; '' for something that is not a date */
export function formatDate(iso: string | Date, lang: Lang = 'he'): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(intlLocale(lang), { timeZone: TIME_ZONE });
}

/** schema.org's day codes (lib/business.ts) → a date of that weekday (4.1.2026 was a Sunday) */
const SUNDAY = Date.UTC(2026, 0, 4, 12);
const DAY_INDEX = { Su: 0, Mo: 1, Tu: 2, We: 3, Th: 4, Fr: 5, Sa: 6 } as const;
export type DayCode = keyof typeof DAY_INDEX;

/**
 * a weekday's name in the language (Intl) — the short form a list of opening hours uses: in Hebrew "ראשון" (Intl's "יום ראשון"
 * without "יום", as the site always wrote it), in English "Sunday", in Arabic "الأحد"
 */
const weekdays = new Map<Lang, Intl.DateTimeFormat>();
export function weekdayName(day: DayCode, lang: Lang = 'he'): string {
  let f = weekdays.get(lang);
  if (!f) { f = new Intl.DateTimeFormat(intlLocale(lang), { weekday: 'long', timeZone: 'UTC' }); weekdays.set(lang, f); }
  const name = f.format(new Date(SUNDAY + DAY_INDEX[day] * 86_400_000));
  return lang === 'he' ? name.replace(/^\u05d9\u05d5\u05dd\s+/, '') : name;
}

/** the plural forms of a language (Intl.PluralRules): Arabic has zero, one, two, few, many and other; English one and other */
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
const rules = new Map<Lang, Intl.PluralRules>();
/** the form of a count in the language — its own form when the dictionary gives one, else "other" */
export function plural(lang: Lang, n: number, forms: PluralForms): string {
  let r = rules.get(lang);
  if (!r) { r = new Intl.PluralRules(intlLocale(lang)); rules.set(lang, r); }
  return forms[r.select(n)] ?? forms.other;
}
