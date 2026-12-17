/**
 * 2.137: the translations of the store's content, in the dashboard — the ONE place their rules live. The fields and limits are
 * those of migration 20261216007900 (i18n_ok's specs, the octet_length caps, store_glossary_ok, store_links_tr_ok,
 * store_languages_ok); tests/store-i18n.test.ts reads the migration and fails when they differ. Pure, no import: the catalog,
 * the store's screens and the tests all use it.
 *
 * What a missing translation does on the site (storefront/src/lib/i18n/content.ts): the default language's text is shown (marked
 * with its language), and that page is not indexed in that language. A product / collection counts as translated by its name /
 * title; a page by its title AND body, and only in a language whose "published" is on (and the page itself published).
 */

export const LANGS = ['he', 'en', 'ar'] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as readonly string[]).includes(v);
/** a value from the database → a language; anything else is Hebrew, as every store was before */
export const langOf = (v: unknown): Lang => (isLang(v) ? v : 'he');
/** each language by its own name (never translated) */
export const LANG_LABEL: Record<Lang, string> = { he: 'עברית', en: 'English', ar: 'العربية' };
/** the direction of text in that language */
export const LANG_DIR: Record<Lang, 'rtl' | 'ltr'> = { he: 'rtl', en: 'ltr', ar: 'rtl' };
/** the store's other languages: at most this many (store_languages_ok) */
export const LANGUAGES_MAX = 2;

/** the one sentence the screens say about a missing translation */
export const MISSING_TR_HE = 'מה שלא תורגם מוצג באתר בשפת ברירת המחדל, ובשפה הזו גוגל לא מאנדקס אותו.';

// ---- the fields ------------------------------------------------------------------------------------------------------------
export type TrEntity = 'store' | 'item' | 'collection' | 'page';
/** a field of a translation: its key in the JSON, a Hebrew label, its longest length (in characters, as Postgres' length()),
 *  one line or more, and whether it is what makes the entity "translated" on the site */
export interface TrField { key: string; label: string; max: number; text?: true; main?: true }
export interface TrSpec { fields: readonly TrField[]; bytes: number; bools?: readonly string[] }

export const TR_SPECS: Record<TrEntity, TrSpec> = {
  store: {
    fields: [
      { key: 'name', label: 'שם החנות', max: 80, main: true },
      { key: 'description', label: 'משפט על החנות', max: 320, text: true },
      { key: 'seo_title', label: 'כותרת דף הבית בגוגל', max: 70 },
      { key: 'address', label: 'כתובת', max: 200 },
    ],
    bytes: 60000,
  },
  item: {
    fields: [
      { key: 'name', label: 'שם', max: 80, main: true },
      { key: 'description', label: 'תיאור', max: 5000, text: true },
      { key: 'seo_title', label: 'כותרת לגוגל', max: 120 },
      { key: 'seo_description', label: 'תיאור לגוגל', max: 320, text: true },
    ],
    bytes: 120000,
  },
  collection: {
    fields: [
      { key: 'title', label: 'שם', max: 80, main: true },
      { key: 'description', label: 'תיאור', max: 2000, text: true },
      { key: 'seo_title', label: 'כותרת לגוגל', max: 120 },
      { key: 'seo_description', label: 'תיאור לגוגל', max: 320, text: true },
    ],
    bytes: 20000,
  },
  page: {
    fields: [
      { key: 'title', label: 'כותרת', max: 120, main: true },
      { key: 'body', label: 'טקסט', max: 30000, text: true, main: true },
      { key: 'seo_title', label: 'כותרת לגוגל', max: 120 },
      { key: 'seo_description', label: 'תיאור לגוגל', max: 320, text: true },
    ],
    bytes: 200000,
    bools: ['published'],
  },
};
/** the store's glossary (translations.<lang>.glossary — option names and values): store_glossary_ok */
export const GLOSSARY = { entries: 300, max: 60 } as const;
/** a menu link's words per language (items[i].t): store_links_tr_ok */
export const MENU_TR_MAX = 40;

// ---- the shapes ------------------------------------------------------------------------------------------------------------
/** one language of a translation: its text fields, a page's "published", the store's glossary */
export type TrLang = Record<string, string | boolean | Record<string, string>>;
/** {<lang>: {...}} as the column keeps it */
export type Tr = Partial<Record<Lang, TrLang>>;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** the length Postgres counts (code points, not UTF-16 units) */
export const charLength = (s: string) => [...s].length;
/** a line: spaces collapsed; a text of more lines: \r\n → \n — both trimmed (as the storefront reads them) */
export const cleanText = (v: unknown, text = false): string =>
  typeof v !== 'string' ? '' : text ? v.replace(/\r\n?/g, '\n').trim() : v.replace(/\s+/g, ' ').trim();

/** a value of the column (anything) → a translation of only known languages and fields, empty strings dropped (lengths kept as typed) */
export function cleanTr(entity: TrEntity, v: unknown): Tr {
  const spec = TR_SPECS[entity];
  const out: Tr = {};
  for (const lang of LANGS) {
    const src = obj(obj(v)[lang]);
    const one: TrLang = {};
    for (const f of spec.fields) { const t = cleanText(src[f.key], f.text); if (t) one[f.key] = t; }
    if (entity === 'store') { const g = cleanGlossary(src.glossary); if (Object.keys(g).length) one.glossary = g; }
    const texts = Object.keys(one).length;
    for (const b of spec.bools ?? []) if (src[b] === true && texts) one[b] = true;   // "published" of nothing is nothing
    if (texts) out[lang] = one;
  }
  return out;
}

/** a glossary: {term: translation}, both trimmed, a pair with an empty side dropped */
export function cleanGlossary(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(obj(v))) {
    const term = cleanText(k), tr = cleanText(x);
    if (term && tr) out[term] = tr;
  }
  return out;
}

/** one language of a translation replaced by what the screen holds (the other languages as they were), cleaned */
export function mergeTr(entity: TrEntity, base: unknown, lang: Lang, values: TrLang): Tr {
  return cleanTr(entity, { ...obj(base), [lang]: values });
}

/** one language replaced as typed (no cleaning while typing — cleanTr before a save) */
export const withLang = (tr: Tr, lang: Lang, values: TrLang): Tr => ({ ...tr, [lang]: values });

/** one field of one language ('' when none) */
export const trValue = (tr: unknown, lang: Lang, key: string): string => {
  const v = obj(obj(tr)[lang])[key];
  return typeof v === 'string' ? v : '';
};
export const trFlag = (tr: unknown, lang: Lang, key: string): boolean => obj(obj(tr)[lang])[key] === true;

/** the size Postgres measures (octet_length(translations::text)): jsonb's text has a space after every ":" and "," */
export function jsonbBytes(v: unknown): number {
  const text = (x: unknown): string => {
    if (Array.isArray(x)) return `[${x.map(text).join(', ')}]`;
    if (x && typeof x === 'object') return `{${Object.entries(x as Record<string, unknown>).map(([k, y]) => `${JSON.stringify(k)}: ${text(y)}`).join(', ')}}`;
    return JSON.stringify(x ?? null);
  };
  return new TextEncoder().encode(text(v)).length;
}

export const LANG_IN: Record<Lang, string> = { he: 'בעברית', en: 'באנגלית', ar: 'בערבית' };
/** a translation before a save → the first problem in Hebrew, or null (the database checks the same) */
export function trProblem(entity: TrEntity, tr: Tr): string | null {
  const spec = TR_SPECS[entity];
  for (const lang of LANGS) {
    const one = tr[lang];
    if (!one) continue;
    for (const f of spec.fields) {
      const v = one[f.key];
      if (typeof v === 'string' && charLength(v) > f.max) return `${f.label} ${LANG_IN[lang]} ארוך מדי (עד ${f.max.toLocaleString('he-IL')} תווים).`;
    }
    if (entity === 'store') {
      const g = glossaryProblem(obj(one.glossary));
      if (g) return `מילון ${LANG_IN[lang]}: ${g}`;
    }
  }
  if (jsonbBytes(tr) > spec.bytes) return 'התרגומים ארוכים מדי לשמירה אחת. קצרו את הטקסטים ונסו שוב.';
  return null;
}

export function glossaryProblem(g: Record<string, unknown>): string | null {
  const entries = Object.entries(g);
  if (entries.length > GLOSSARY.entries) return `עד ${GLOSSARY.entries} מילים.`;
  for (const [k, v] of entries) {
    if (charLength(k) < 1 || charLength(k) > GLOSSARY.max) return `כל מילה — 1 עד ${GLOSSARY.max} תווים.`;
    if (typeof v !== 'string' || charLength(v) < 1 || charLength(v) > GLOSSARY.max) return `התרגום של "${k}" — 1 עד ${GLOSSARY.max} תווים.`;
  }
  return null;
}

// ---- the store's languages ---------------------------------------------------------------------------------------------------
/** stores.languages as store_languages_ok takes it: up to 2 of he / en / ar, no repeats, not the default language — or the problem */
export function languagesProblem(langs: readonly unknown[], own: Lang): string | null {
  if (!Array.isArray(langs)) return 'רשימת השפות לא תקינה.';
  if (langs.length > LANGUAGES_MAX) return `עד ${LANGUAGES_MAX} שפות נוספות.`;
  if (!langs.every(isLang)) return 'שפה לא מוכרת: אפשר עברית, אנגלית וערבית.';
  if (new Set(langs).size !== langs.length) return 'שפה מופיעה פעמיים.';
  if (langs.includes(own)) return 'שפת ברירת המחדל לא נבחרת גם כשפה נוספת.';
  return null;
}
/** a value of the column → the store's other languages, in the order of LANGS (what is not allowed is left out) */
export const cleanLanguages = (v: unknown, own: Lang): Lang[] =>
  LANGS.filter((l) => l !== own && Array.isArray(v) && v.includes(l)).slice(0, LANGUAGES_MAX);
/** a new default language: it leaves the other languages (and nothing else changes) */
/**
 * The other languages while the owner picks a default language on the screen (before a save): always from the list the owner
 * chose (`chosen` — the toggles), without the picked one. Picking it back brings that language back (never lost on the way).
 */
export const languagesForPick = (chosen: readonly Lang[], pick: Lang): Lang[] => chosen.filter((l) => l !== pick);
export const languagesWithDefault = (langs: readonly Lang[], own: Lang): Lang[] => langs.filter((l) => l !== own);

// ---- menu links --------------------------------------------------------------------------------------------------------------
/** a link's "t" → only known languages with words (1–40 after trimming); undefined when none */
export function cleanLinkTr(v: unknown): Partial<Record<Lang, string>> | undefined {
  const out: Partial<Record<Lang, string>> = {};
  for (const l of LANGS) { const t = cleanText(obj(v)[l]); if (t) out[l] = t; }
  return Object.keys(out).length ? out : undefined;
}
/** the menu's translated words before a save → the first problem, or null */
export function linkTrProblem(items: { label: string; t?: Partial<Record<Lang, string>> }[]): string | null {
  for (const [i, it] of items.entries()) {
    for (const l of LANGS) {
      const t = it.t?.[l];
      if (t !== undefined && charLength(t) > MENU_TR_MAX) return `השם של קישור ${i + 1} ${LANG_IN[l]} ארוך מדי (עד ${MENU_TR_MAX} תווים).`;
    }
  }
  return null;
}

// ---- how far a translation is ---------------------------------------------------------------------------------------------------
export type TrStatus = 'done' | 'partial' | 'missing';
export const TR_STATUS: Record<TrStatus, { label: string; tone: 'ok' | 'warn' | 'default' }> = {
  done: { label: 'מתורגם', tone: 'ok' }, partial: { label: 'חלקי', tone: 'warn' }, missing: { label: 'חסר', tone: 'default' },
};

/**
 * One entity in one language: "done" — every field that has text in the default language has it here too (and the main
 * fields at least: a page needs its title and body); "missing" — nothing; otherwise "partial". `fields`: what is still to do.
 */
export function trStatus(entity: TrEntity, base: Record<string, string>, tr: unknown, lang: Lang): { status: TrStatus; fields: string[] } {
  const spec = TR_SPECS[entity];
  const want = spec.fields.filter((f) => f.main || cleanText(base[f.key], f.text));
  const has = (f: TrField) => cleanText(trValue(tr, lang, f.key), f.text) !== '';
  const left = want.filter((f) => !has(f));
  const any = spec.fields.some(has);
  return { status: !any ? 'missing' : left.length ? 'partial' : 'done', fields: left.map((f) => f.label) };
}

/** a menu link in one language */
export const linkStatus = (t: unknown, lang: Lang): TrStatus => (cleanText(obj(t)[lang]) ? 'done' : 'missing');

/** is it shown translated on the site (the storefront's own rule): its main field(s); a page also its language's "published" */
export function shownTranslated(entity: TrEntity, tr: unknown, lang: Lang): boolean {
  const main = TR_SPECS[entity].fields.filter((f) => f.main).every((f) => cleanText(trValue(tr, lang, f.key), f.text) !== '');
  return entity === 'page' ? main && trFlag(tr, lang, 'published') : main;
}

/** a count of a list: how many of `total` are shown translated in `lang` */
export interface TrCount { done: number; total: number }
export function countShown<T>(list: readonly T[], entity: TrEntity, trOf: (x: T) => unknown, lang: Lang): TrCount {
  return { done: list.filter((x) => shownTranslated(entity, trOf(x), lang)).length, total: list.length };
}

// ---- the language tabs ---------------------------------------------------------------------------------------------------------
/**
 * The tab a key moves to (the WAI-ARIA tabs pattern, right to left): ← the next, → the previous (both wrap), Home the first,
 * End the last; null — not a key of the tabs.
 */
export function tabKey(languages: readonly Lang[], cur: Lang, key: string): Lang | null {
  const n = languages.length, i = languages.indexOf(cur);
  if (!n || i < 0) return null;
  if (key === 'Home') return languages[0];
  if (key === 'End') return languages[n - 1];
  if (key === 'ArrowLeft') return languages[(i + 1) % n];
  if (key === 'ArrowRight') return languages[(i - 1 + n) % n];
  return null;
}
