/**
 * 2.140: "✨ תרגום כל האתר" and the "✨ תרגום" of a language tab — the AI fills EMPTY translation fields. Pure, no React: the
 * route (/api/ai, task storeTranslate), the dialog (SiteTranslate.tsx), the tab button (TrAiButton.tsx) and the tests use it.
 *
 * One field to translate = a Job: its source text (the default language), its key in the request and the field's limit. The key
 * names the field's kind, so the server knows the limit without trusting the browser:
 *   <entity>.<field>.<n>     a field of TR_SPECS (store / item / collection / page) — e.g. "item.description.12"
 *   menu.<n>                 a menu link's words (MENU_TR_MAX)
 *   theme.<l|t>.<max>.<n>    a text of the design (one line / more lines), its own max (never above THEME_TR_MAX)
 *
 * What comes back is checked field by field (checkTranslation): known keys only, cut to the limit, and refused (left empty, with
 * the reason) when it lost or changed a link or a URL, an email, a {business token}, a ":::" block (and the "a | b" of its lines),
 * a heading, or a [placeholder]. Nothing here saves: the screens save through their own paths (data.ts / catalog data.ts).
 */
import { cleanText, isLang, LANGS, MENU_TR_MAX, TR_SPECS, trValue, type Lang, type Tr, type TrEntity, type TrLang } from './i18n';
import { SECTION_DEFS, type Draft } from './theme-fields';
import { BLOCKS } from './builder-registry';
import {
  blockTrFields, blockTrValue, GLOBAL_TR, globalBase, globalTrKeys, globalTrValue, listTrFields, rowTrValue, sectionTrFields, sectionTrValue,
  setBlockTr, setGlobalTr, setRowTr, setSectionTr, syncI18n, type GlobalTrKey,
} from './theme-i18n';

// ---- the keys ------------------------------------------------------------------------------------------------------------------
const ENTITIES = Object.keys(TR_SPECS) as TrEntity[];
/** the longest text of the design (the storefront cuts there too) — a theme key never asks for more */
export const THEME_TR_MAX = themeMax();
function themeMax(): number {
  const fields = [
    ...Object.values(SECTION_DEFS).flatMap((d) => [...(d?.fields ?? []), ...(d?.list?.fields ?? [])]),
    ...Object.values(BLOCKS).flatMap((b) => b.fields),
  ].filter((f) => f.kind === 'text' || f.kind === 'longtext').map((f) => (f as { max?: number }).max ?? (f.kind === 'longtext' ? 1200 : 120));
  return Math.max(...fields, ...Object.values(GLOBAL_TR).map((f) => f.max));
}

/** a key's field: its limit and whether it has more lines — null when the key is not one of ours */
export function keyField(key: string): { max: number; text: boolean } | null {
  if (typeof key !== 'string' || key.length > 60) return null;
  let m = /^([a-z]+)\.([a-z_]+)\.(\d{1,5})$/.exec(key);
  if (m && (ENTITIES as string[]).includes(m[1])) {
    const f = TR_SPECS[m[1] as TrEntity].fields.find((x) => x.key === m![2]);
    return f ? { max: f.max, text: Boolean(f.text) } : null;
  }
  m = /^menu\.(\d{1,5})$/.exec(key);
  if (m) return { max: MENU_TR_MAX, text: false };
  m = /^theme\.([lt])\.(\d{1,5})\.(\d{1,5})$/.exec(key);
  if (m) { const max = Number(m[2]); return max >= 1 && max <= THEME_TR_MAX ? { max, text: m[1] === 't' } : null; }
  return null;
}

// ---- what a translation must keep ------------------------------------------------------------------------------------------------
const LINK = /\]\(([^)\s]*)\)/g;                                        // [words](target) and ![alt](target): the target
const BARE_URL = /\b(?:https?:\/\/|www\.)[^\s<>"'()[\]]+/gi;           // a URL in the text
const EMAIL = /\w[\w.+-]*@[\w-]+(?:\.[\w-]+)+/g;
const TOKEN = /\{[a-z_]+\}/g;                                           // {email} {phone} … (the business's details)
const PLACEHOLDER = /\[[^\]\n]{2,}\](?!\()/g;                           // [to fill] — not the words of a link
const sorted = (a: string[]) => [...a].sort();
const all = (re: RegExp, s: string) => [...s.matchAll(re)].map((m) => m[1] ?? m[0]);
const same = (a: string[], b: string[]) => a.length === b.length && sorted(a).every((x, i) => x === sorted(b)[i]);
/** the URLs and emails of a text (a link's target, a bare URL, an email) — in any order */
function urlsOf(s: string): string[] {
  const noLinks = s.replace(/\]\([^)\s]*\)/g, ']');
  return [...all(LINK, s), ...all(BARE_URL, noLinks).map((u) => u.replace(/[.,;:!?]+$/, '')), ...all(EMAIL, noLinks)];
}
/** the ":::" lines in order (":::cards", ":::form", ":::facts", ":::more", ":::"), and the "|" of each line inside a block */
function blocksOf(s: string): { marks: string[]; pipes: number[] } {
  const marks: string[] = [], pipes: number[] = [];
  let inside = false;
  for (const raw of s.split('\n')) {
    const line = raw.trim();
    const m = /^:::([a-z]*)/.exec(line);
    if (m) {
      marks.push(`:::${m[1]}`);
      // ":::form" is one line; ":::" closes; any other opens
      inside = m[1] !== '' && m[1] !== 'form';
      continue;
    }
    if (inside && line.includes('|')) pipes.push(line.split('|').length - 1);
  }
  return { marks, pipes };
}
const headingsOf = (s: string) => s.split('\n').filter((l) => /^\s*#{2,3}\s/.test(l)).map((l) => /^\s*(#{2,3})/.exec(l)![1]);

/** why a translation was refused (a code — REJECT_HE says it in Hebrew) */
export type RejectCode = 'empty' | 'url' | 'token' | 'block' | 'heading' | 'placeholder' | 'unknown' | 'too_long';
export const REJECT_HE: Record<RejectCode | 'failed', string> = {
  empty: 'לא חזר תרגום',
  url: 'התרגום שינה או השמיט קישור, כתובת או מייל',
  token: 'התרגום שינה סימן של פרטי העסק ({…})',
  block: 'התרגום שינה בלוק ::: או את המבנה "א | ב" שלו',
  heading: 'התרגום שינה את הכותרות (##)',
  placeholder: 'התרגום השמיט סימון בסוגריים [ … ]',
  unknown: 'שדה שלא נשאל',
  failed: 'התרגום נכשל',
  too_long: 'הטקסט ארוך מדי לתרגום אוטומטי — לתרגם ידנית',
};

/**
 * One returned value against its source: cleaned as the field is saved (one line — spaces collapsed; more lines — \r\n → \n),
 * then refused when it is longer than the field's limit (`too_long` — never cut mid-word) or does not keep what the source has.
 * `{ ok }` or `{ reason }`.
 */
export function checkTranslation(source: string, value: unknown, field: { max: number; text: boolean }): { ok: string } | { reason: RejectCode } {
  const v = cleanText(value, field.text).trim();
  if (!v) return { reason: 'empty' };
  if ([...v].length > field.max) return { reason: 'too_long' };
  if (!same(urlsOf(source), urlsOf(v))) return { reason: 'url' };
  if (!same(all(TOKEN, source), all(TOKEN, v))) return { reason: 'token' };
  const a = blocksOf(source), b = blocksOf(v);
  if (a.marks.join('\n') !== b.marks.join('\n') || a.pipes.join(',') !== b.pipes.join(',')) return { reason: 'block' };
  if (headingsOf(source).join() !== headingsOf(v).join()) return { reason: 'heading' };
  if (all(PLACEHOLDER, source).length > all(PLACEHOLDER, v).length) return { reason: 'placeholder' };
  return { ok: v };
}

/** the model's answer for a request: each asked key checked against its source; a key nobody asked for is dropped */
export function checkAnswer(asked: Record<string, string>, answer: unknown): { translations: Record<string, string>; rejected: Record<string, RejectCode> } {
  const got = answer && typeof answer === 'object' && !Array.isArray(answer) ? (answer as Record<string, unknown>) : {};
  const translations: Record<string, string> = {}, rejected: Record<string, RejectCode> = {};
  for (const [key, source] of Object.entries(asked)) {
    const f = keyField(key);
    if (!f) { rejected[key] = 'unknown'; continue; }
    const r = checkTranslation(source, got[key], f);
    if ('ok' in r) translations[key] = r.ok; else rejected[key] = r.reason;
  }
  return { translations, rejected };
}

// ---- the request ---------------------------------------------------------------------------------------------------------------
/**
 * one request: at most this many fields and characters of source (a longer field goes alone, up to .fieldMax — small enough that
 * its translation fits the answer's output budget)
 */
export const TRANSLATE_BATCH = { fields: 24, chars: 5000, fieldMax: 6000, glossary: 300 } as const;
export interface TranslateAsk { lang: Exclude<Lang, 'he'>; source: Lang; glossary: Record<string, string>; fields: Record<string, string> }

/** a request from the browser → what the server sends the model, or the problem (a code) */
export function cleanAsk(p: unknown): TranslateAsk | { error: string } {
  const o = p && typeof p === 'object' ? (p as Record<string, unknown>) : {};
  if (o.lang !== 'en' && o.lang !== 'ar') return { error: 'bad_lang' };
  if (!isLang(o.source) || o.source === o.lang) return { error: 'bad_source' };
  const fields: Record<string, string> = {};
  let chars = 0;
  for (const [k, v] of Object.entries(o.fields && typeof o.fields === 'object' ? (o.fields as Record<string, unknown>) : {})) {
    const f = keyField(k);
    if (!f || typeof v !== 'string') return { error: 'bad_field' };
    const t = cleanText(v, f.text);
    if (!t) continue;
    if (t.length > TRANSLATE_BATCH.fieldMax) return { error: 'too_long' };
    fields[k] = t; chars += t.length;
  }
  const n = Object.keys(fields).length;
  if (!n) return { error: 'no_fields' };
  if (n > TRANSLATE_BATCH.fields || (n > 1 && chars > TRANSLATE_BATCH.chars)) return { error: 'too_many' };
  const glossary: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.glossary && typeof o.glossary === 'object' ? (o.glossary as Record<string, unknown>) : {}).slice(0, TRANSLATE_BATCH.glossary)) {
    const term = cleanText(k).slice(0, 60), tr = cleanText(v).slice(0, 60);
    if (term && tr) glossary[term] = tr;
  }
  return { lang: o.lang, source: o.source, glossary, fields };
}

// ---- the jobs ------------------------------------------------------------------------------------------------------------------
export type TrKind = 'store' | 'item' | 'collection' | 'page' | 'policy' | 'menu' | 'theme';
export const TR_KINDS: readonly TrKind[] = ['item', 'page', 'policy', 'collection', 'menu', 'theme', 'store'];
export const TR_KIND_HE: Record<TrKind, string> = {
  item: 'מוצרים', page: 'עמודים', policy: 'מדיניות', collection: 'קולקציות', menu: 'קישורים בתפריטים', theme: 'טקסטים של העיצוב', store: 'פרטי החנות',
};
/** one field to translate: `unit` — the thing it belongs to (one save), `path` — where it goes in that thing */
export interface Job { key: string; unit: string; kind: TrKind; label: string; path: string; source: string; max: number; text: boolean;
  /** a menu link: where it led when the plan was made (it must still lead there when the words are saved) */
  ref?: string;
  /** a page: its translation in the language was empty when the run was planned — it may be published in the language once it
   *  has a title and a body (they may come in different requests) */
  publishIfEmpty?: boolean }
/** a thing (a product, a page, a menu, the design…) in the plan: what is left to translate and what was already filled */
export interface Unit { id: string; kind: TrKind; label: string; jobs: Job[]; filled: number }

/** the empty fields of an entity's translation in one language (a field with no text in the default language is skipped) */
export function entityUnit(entity: TrEntity, kind: TrKind, id: string, label: string, base: Record<string, string>, tr: unknown, lang: Lang, skip: readonly string[] = []): Unit {
  const jobs: Job[] = [];
  let filled = 0;
  const own = tr && typeof tr === 'object' ? (tr as Record<string, unknown>)[lang] : null;
  const empty = entity === 'page' && !(own && typeof own === 'object' && Object.keys(own).length);
  for (const f of TR_SPECS[entity].fields) {
    if (skip.includes(f.key)) continue;
    const source = cleanText(base[f.key], f.text);
    if (!source) continue;
    if (cleanText(trValue(tr, lang, f.key), f.text)) { filled++; continue; }
    jobs.push({ key: `${entity}.${f.key}`, unit: id, kind, label, path: f.key, source, max: f.max, text: Boolean(f.text), ...(empty ? { publishIfEmpty: true } : {}) });
  }
  return { id, kind, label, jobs, filled };
}

/** a menu's links: the ones with no words in the language */
export function menuUnit(id: string, label: string, links: readonly { label: string; href?: string; t?: Partial<Record<Lang, string>> }[], lang: Lang): Unit {
  const jobs: Job[] = [];
  let filled = 0;
  links.forEach((l, i) => {
    const source = cleanText(l.label);
    if (!source) return;
    if (cleanText(l.t?.[lang])) { filled++; return; }
    jobs.push({ key: 'menu', unit: id, kind: 'menu', label, path: String(i), source, max: MENU_TR_MAX, text: false, ref: (l.href ?? '').trim() });
  });
  return { id, kind: 'menu', label, jobs, filled };
}

/** a theme text to translate (from theme-i18n's readers): where it is (themeTexts' path — JSON), its words, its field */
export interface ThemeText { path: string; source: string; max: number; text: boolean; done: boolean }
export function themeUnit(id: string, texts: readonly ThemeText[]): Unit {
  const jobs: Job[] = [];
  let filled = 0;
  for (const t of texts) {
    const source = cleanText(t.source, t.text);
    if (!source) continue;
    if (t.done) { filled++; continue; }
    jobs.push({ key: `theme.${t.text ? 't' : 'l'}.${t.max}`, unit: id, kind: 'theme', label: TR_KIND_HE.theme, path: t.path, source, max: t.max, text: t.text });
  }
  return { id, kind: 'theme', label: TR_KIND_HE.theme, jobs, filled };
}

/**
 * The jobs of a plan in requests: in order (a thing's fields together where they fit), at most TRANSLATE_BATCH.fields and .chars
 * each; a field longer than .chars goes alone, one longer than .fieldMax is not sent (`tooLong`). Each job gets its key's number.
 */
export function batchJobs(units: readonly Unit[]): { batches: Job[][]; tooLong: Job[] } {
  const batches: Job[][] = [], tooLong: Job[] = [];
  let cur: Job[] = [], chars = 0, n = 0;
  for (const u of units) for (const j0 of u.jobs) {
    if (j0.source.length > TRANSLATE_BATCH.fieldMax) { tooLong.push(j0); continue; }
    const j = { ...j0, key: `${j0.key}.${n++}` };
    if (cur.length && (cur.length >= TRANSLATE_BATCH.fields || chars + j.source.length > TRANSLATE_BATCH.chars)) { batches.push(cur); cur = []; chars = 0; }
    cur.push(j); chars += j.source.length;
  }
  if (cur.length) batches.push(cur);
  return { batches, tooLong };
}

/** the counts the dialog shows before it runs: per kind, how many things and fields are left, and how many are already done */
export function planCounts(units: readonly Unit[]): Record<TrKind, { units: number; fields: number; filled: number }> {
  const out = Object.fromEntries(TR_KINDS.map((k) => [k, { units: 0, fields: 0, filled: 0 }])) as Record<TrKind, { units: number; fields: number; filled: number }>;
  for (const u of units) {
    out[u.kind].filled += u.filled;
    if (u.jobs.length) { out[u.kind].units++; out[u.kind].fields += u.jobs.length; }
  }
  return out;
}

// ---- filling --------------------------------------------------------------------------------------------------------------------
/**
 * New values into an entity's translation in one language — ONLY into fields that are empty in `tr` (read again just before the
 * save: something typed meanwhile is never overwritten). Returns the translation and the fields that were filled.
 * `published` (a page): set to true only when `publishWith` (the caller's decision: the default-language page is published, it
 * is not a policy, and the language had NOTHING when the run was planned — Job.publishIfEmpty), `published` is not set in the
 * language yet, something was filled now and the language now has a title and a body; otherwise as it was.
 */
export function fillEntity(entity: TrEntity, tr: Tr, lang: Lang, values: Record<string, string>, publishWith?: boolean): { tr: Tr; filled: string[] } {
  const one: TrLang = { ...(tr[lang] ?? {}) };
  const filled: string[] = [];
  for (const f of TR_SPECS[entity].fields) {
    const v = values[f.key];
    if (typeof v !== 'string' || !v.trim()) continue;
    if (cleanText(one[f.key], f.text)) continue;
    one[f.key] = v; filled.push(f.key);
  }
  if (entity === 'page' && filled.length && publishWith && one.published === undefined && cleanText(one.title) && cleanText(one.body, true)) one.published = true;
  return { tr: filled.length ? { ...tr, [lang]: one } : tr, filled };
}

/**
 * a menu's links with words filled where the language has none (by index; a link whose words — or, with `hrefs`, whose target —
 * changed meanwhile keeps its own)
 */
export function fillMenu<T extends { label: string; href?: string; t?: Partial<Record<Lang, string>> }>(links: readonly T[], lang: Lang, values: Record<string, string>,
  sources: Record<string, string>, hrefs?: Record<string, string>): { links: T[]; filled: string[] } {
  const filled: string[] = [];
  const next = links.map((l, i) => {
    const v = values[String(i)];
    // the link must still be the one that was translated (same words in the default language) and still empty in the language
    if (!v || cleanText(l.label) !== sources[String(i)] || cleanText(l.t?.[lang])) return l;
    if (hrefs && (l.href ?? '').trim() !== hrefs[String(i)]) return l;
    filled.push(String(i));
    return { ...l, t: { ...(l.t ?? {}), [lang]: v } };
  });
  return { links: next, filled };
}

/** the values of a tab with the AI's words only where they are still empty (something typed meanwhile is kept) */
export function fillEmpty<T extends Record<string, unknown>>(now: T, got: Record<string, string>): T {
  const next: Record<string, unknown> = { ...now };
  for (const [k, v] of Object.entries(got)) if (!(typeof next[k] === 'string' && (next[k] as string).trim())) next[k] = v;
  return next as T;
}

// ---- the design's texts ---------------------------------------------------------------------------------------------------------
type ThemePath = ['s', string, string] | ['r', string, number, string] | ['b', string, string, string] | ['g', GlobalTrKey];
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** the words of the design in the default language at a path ('' — no longer there) */
function themeSource(d: Draft, p: ThemePath): string {
  if (p[0] === 'g') return globalBase(d, p[1]);
  const s = d.sections.find((x) => x.id === p[1]);
  if (!s) return '';
  if (p[0] === 's') return str(s.settings[p[2]]);
  if (p[0] === 'r') return str(((Array.isArray(s.settings.items) ? s.settings.items : [])[p[2]] as Record<string, unknown> | undefined)?.[p[3]]);
  const b = (s.columns ?? []).flatMap((c) => c.blocks).find((x) => x.id === p[2]);
  return str(b?.settings[p[3]]);
}
function themeTr(d: Draft, lang: Lang, p: ThemePath): string {
  if (p[0] === 'g') return globalTrValue(d, lang, p[1]);
  if (p[0] === 's') return sectionTrValue(d, lang, p[1], p[2]);
  if (p[0] === 'r') return rowTrValue(d, lang, p[1], p[2], p[3]);
  return blockTrValue(d, lang, p[1], p[2], p[3]);
}
/**
 * The design's texts that the site shows (sections that are not hidden — their fields, rows and blocks — and the global texts),
 * as theme-i18n reads them: each with its path, its words, its field and whether the language already has it.
 */
export function themeTexts(d: Draft, lang: Lang, o: { hidden?: boolean } = {}): ThemeText[] {
  const out: ThemeText[] = [];
  const add = (p: ThemePath, f: { max: number; text: boolean }) =>
    out.push({ path: JSON.stringify(p), source: themeSource(d, p), max: f.max, text: f.text, done: themeTr(d, lang, p).trim() !== '' });
  for (const s of d.sections) {
    if (s.hidden && !o.hidden) continue;
    for (const f of sectionTrFields(s.type)) add(['s', s.id, f.key], f);
    const rows = Array.isArray(s.settings.items) ? s.settings.items : [];
    rows.forEach((_r, i) => { for (const f of listTrFields(s.type)) add(['r', s.id, i, f.key], f); });
    for (const b of (s.columns ?? []).flatMap((c) => c.blocks)) for (const f of blockTrFields(b.type)) add(['b', s.id, b.id, f.key], f);
  }
  for (const k of globalTrKeys(d)) add(['g', k], GLOBAL_TR[k]);
  return out.filter((t) => t.source.trim() !== '');
}
/**
 * New words into the design's draft — only where the language is still empty AND the default language still has the same words
 * (the draft was read again just before: a text that changed meanwhile is not filled — `stale`). The structure goes through
 * syncI18n, as every editor's change does.
 */
export function fillTheme(d: Draft, lang: Lang, values: Record<string, string>, sources: Record<string, string>): { draft: Draft; filled: string[]; stale: string[] } {
  let next = d;
  const filled: string[] = [], stale: string[] = [];
  for (const [path, v] of Object.entries(values)) {
    let p: ThemePath;
    try { p = JSON.parse(path) as ThemePath; } catch { stale.push(path); continue; }
    if (cleanText(themeSource(next, p), true) !== cleanText(sources[path], true)) { stale.push(path); continue; }
    if (themeTr(next, lang, p).trim()) continue;
    next = p[0] === 'g' ? setGlobalTr(next, lang, p[1], v) : p[0] === 's' ? setSectionTr(next, lang, p[1], p[2], v)
      : p[0] === 'r' ? setRowTr(next, lang, p[1], p[2], p[3], v) : setBlockTr(next, lang, p[1], p[2], p[3], v);
    filled.push(path);
  }
  return { draft: syncI18n(d, next).draft, filled, stale };
}

// ---- the run --------------------------------------------------------------------------------------------------------------------
export type AskAnswer = { ok: true; translations: Record<string, string>; rejected: Record<string, string> } | { ok: false; code: string; message: string };
/** an answer that stops the whole run (the rest would fail the same way) — the quota first */
export const STOP_CODES = ['business_cap', 'platform_cap', 'quota_exceeded', 'quota_unavailable', 'too_many_running', 'rate_limited', 'no_api_key', 'access_denied', 'unauthorized', 'ai_key_invalid', 'ai_no_credit', 'ai_model_missing'] as const;
export const STOP_HE: Record<string, string> = {
  business_cap: 'נגמרה מכסת ה-AI של העסק לחודש הזה. מה שתורגם עד עכשיו נשמר — אפשר להמשיך בחודש הבא או אחרי הגדלת המכסה.',
  platform_cap: 'שירות ה-AI עמוס כרגע, נסו שוב מאוחר יותר. מה שתורגם נשמר — התרגום ימשיך מאיפה שעצר.',
  quota_exceeded: 'מכסת ה-AI החודשית של העסק נגמרה. מה שתורגם עד עכשיו נשמר — אפשר להמשיך בחודש הבא או אחרי הגדלת המכסה.',
  quota_unavailable: 'לא ניתן לבדוק את מכסת ה-AI כרגע. מה שתורגם נשמר — נסו שוב בעוד רגע, והתרגום ימשיך מאיפה שעצר.',
  too_many_running: 'יותר מדי יצירות AI רצות עכשיו. מה שתורגם נשמר — נסו שוב בעוד רגע, והתרגום ימשיך מאיפה שעצר.',
  rate_limited: 'יותר מדי בקשות בדקה האחרונה. מה שתורגם נשמר — נסו שוב בעוד רגע, והתרגום ימשיך מאיפה שעצר.',
  no_api_key: 'מנוע ה-AI לא מוגדר.',
  ai_key_invalid: 'מפתח ה-AI של המערכת לא תקין. מה שתורגם נשמר — פנו למנהל המערכת.',
  ai_no_credit: 'נגמרה היתרה בחשבון ה-AI של המערכת. מה שתורגם נשמר — פנו למנהל המערכת.',
  ai_model_missing: 'מודל ה-AI של המערכת לא זמין. מה שתורגם נשמר — פנו למנהל המערכת.',
};
const stopHe = (code: string, message: string) => STOP_HE[code] ?? (message || 'התרגום נעצר.');

export interface RunResult {
  /** key → reason (Hebrew), per job that did not end up saved */
  failed: Record<string, string>;
  /** key → the saved text */
  saved: Record<string, string>;
  /** why it stopped before the end: cancel, a stop code's Hebrew sentence, or too many failures in a row */
  stopped: null | { why: 'cancel' | 'stop' | 'errors'; message: string };
}

/**
 * The batches one after the other: ask → save (`save` gets the batch and what came back, and returns the keys it saved and the
 * ones it could not, with the reason). A failed request fails its fields and the run goes on; a STOP_CODES answer, three failed
 * requests in a row, three batches in a row where nothing could be saved, or `cancelled()` stop it (what was saved stays saved —
 * a second run skips it).
 */
export async function runBatches(batches: readonly Job[][], ask: (b: readonly Job[]) => Promise<AskAnswer>,
  save: (b: readonly Job[], got: Record<string, string>) => Promise<{ saved: Record<string, string>; failed: Record<string, string>; skipped?: readonly string[] }>,
  o: { cancelled: () => boolean; progress?: (done: number) => void } ): Promise<RunResult> {
  const out: RunResult = { failed: {}, saved: {}, stopped: null };
  let errorsInRow = 0, savesFailedInRow = 0;
  for (let i = 0; i < batches.length; i++) {
    if (o.cancelled()) { out.stopped = { why: 'cancel', message: 'התרגום הופסק. מה שתורגם נשמר — הפעלה נוספת תמשיך מאיפה שעצר.' }; break; }
    const b = batches[i];
    let a: AskAnswer;
    try { a = await ask(b); } catch (e: any) { a = { ok: false, code: 'ai_error', message: String(e?.message ?? e) }; }
    if (!a.ok) {
      if ((STOP_CODES as readonly string[]).includes(a.code)) { out.stopped = { why: 'stop', message: stopHe(a.code, a.message) }; break; }
      // the answer did not fit (the model stopped at its output budget): these texts are too long to translate automatically —
      // not a failure of the service, so it does not count toward the stop
      if (a.code === 'answer_too_long') { for (const j of b) out.failed[j.key] = REJECT_HE.too_long; o.progress?.(i + 1); continue; }
      for (const j of b) out.failed[j.key] = REJECT_HE.failed;
      if (++errorsInRow >= 3) { out.stopped = { why: 'errors', message: 'שלוש בקשות תרגום נכשלו ברצף, ולכן התרגום נעצר. מה שתורגם נשמר — נסו שוב מאוחר יותר.' }; o.progress?.(i + 1); break; }
      o.progress?.(i + 1);
      continue;
    }
    errorsInRow = 0;
    for (const j of b) if (!(j.key in a.translations)) out.failed[j.key] = REJECT_HE[(a.rejected[j.key] as RejectCode)] ?? REJECT_HE.empty;
    const got = Object.fromEntries(b.filter((j) => j.key in a.translations).map((j) => [j.key, a.translations[j.key]]));
    if (Object.keys(got).length) {
      let r: { saved: Record<string, string>; failed: Record<string, string>; skipped?: readonly string[] };
      try { r = await save(b, got); } catch (e: any) { r = { saved: {}, failed: Object.fromEntries(Object.keys(got).map((k) => [k, String(e?.message ?? e) || 'לא נשמר'])) }; }
      Object.assign(out.saved, r.saved); Object.assign(out.failed, r.failed);
      // only real save errors count (not a field filled / changed / gone meanwhile — `skipped`)
      const skipped = new Set(r.skipped ?? []);
      const errors = Object.keys(r.failed).filter((k) => !skipped.has(k)).length;
      if (Object.keys(r.saved).length) savesFailedInRow = 0;
      else if (errors && ++savesFailedInRow >= 3) {
        out.stopped = { why: 'errors', message: 'שלוש פעמים ברצף לא הצלחנו לשמור את התרגום, ולכן התרגום נעצר. מה שנשמר עד עכשיו נשאר — בדקו את החיבור ונסו שוב.' };
        o.progress?.(i + 1); break;
      }
    }
    o.progress?.(i + 1);
  }
  return out;
}

/** the summary after a run, per kind: fields saved, fields that were already filled (skipped), and the failures with reasons */
export interface RunSummary { kind: TrKind; saved: number; skipped: number; failed: { label: string; reason: string }[] }
export function summarize(units: readonly Unit[], batches: readonly Job[][], tooLong: readonly Job[], r: RunResult, fieldLabel: (j: Job) => string): RunSummary[] {
  const jobs = batches.flat();
  return TR_KINDS.map((kind) => {
    const mine = jobs.filter((j) => j.kind === kind);
    const failed = [
      ...mine.filter((j) => j.key in r.failed).map((j) => ({ label: `${j.label} — ${fieldLabel(j)}`, reason: r.failed[j.key] })),
      ...tooLong.filter((j) => j.kind === kind).map((j) => ({ label: `${j.label} — ${fieldLabel(j)}`, reason: REJECT_HE.too_long })),
    ];
    return { kind, saved: mine.filter((j) => j.key in r.saved).length, skipped: units.filter((u) => u.kind === kind).reduce((s, u) => s + u.filled, 0), failed };
  }).filter((s) => s.saved || s.skipped || s.failed.length);
}

/** every language but the default one may be translated into (en / ar only: Hebrew is never a target) */
export const translateTargets = (languages: readonly Lang[]): Exclude<Lang, 'he'>[] =>
  LANGS.filter((l): l is Exclude<Lang, 'he'> => l !== 'he' && languages.includes(l));
