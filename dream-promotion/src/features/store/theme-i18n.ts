/**
 * 2.138: the theme's texts in the site's other languages — settings.i18n of the draft, as the storefront reads it
 * (storefront/src/lib/i18n/content.ts localizeTheme):
 *   {<lang>: {announcement: {text}, ctaText, business: {area}, sections: {"<sectionId>": {<field>, items: [{…}], blocks: {"<blockId>": {…}}}}}}
 * Only words: the text / longtext fields of a section (SECTION_DEFS — the same as the storefront's SCHEMA), of its list's
 * rows, and of a free section's blocks (BLOCKS) — never a link, a picture, a colour or a choice (a picture's words — alt — yes).
 * Pure, no React: the editors (StoreDesign, StoreVisual) and the summary (StoreLanguages) use it; tests/store-design-tr.test.ts
 * reads the storefront's file and checks that both sides read the same keys and lengths.
 *
 * The rules:
 * - saved (savedSettings → pruneI18n): known languages only; sections, rows and blocks that still exist; a field only while the
 *   default language has words there (a translation of nothing would show words only in that language); trimmed and cut to the
 *   field's length; empty parts dropped. The draft itself keeps what was typed (a field emptied for a moment and typed again
 *   keeps its translation).
 * - the structure (syncI18n, on every change): a section or a block that is gone takes its translations with it at once (a new
 *   one may get the same id). A list's rows have no ids, so their translations follow the rows by these rules: one row edited
 *   (the same count) — by place; a row added at the end — the others as they were; one row removed — the ones after it move up
 *   with their rows; anything else (the list replaced: "חזרה לטקסט של הערכה") — only a row whose content is exactly as it was
 *   keeps its translation, the others lose it (`lost` — the editor tells the owner). A translation never lands on another row.
 */
import { isLang, jsonbBytes, LANGS, type Lang } from './i18n';
import { SECTION_DEFS, SETTINGS_MAX_BYTES, settingsOf, type Draft, type Section, type SectionType } from './theme-fields';
import { BLOCKS, type BlockType } from './builder-registry';
import { STICKY_CTA_MAX } from './variants';
import { AREA_MAX } from './business';

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const isEmpty = (v: unknown) => !Object.keys(obj(v)).length;

/** a field that is translated: its key, label, length and whether it has more lines (longtext) */
export interface ThemeTrField { key: string; label: string; max: number; text: boolean }
/** the kinds the storefront translates (content.ts TEXT_KINDS) */
export const THEME_TEXT_KINDS = ['text', 'longtext'] as const;
const isText = (k: string) => (THEME_TEXT_KINDS as readonly string[]).includes(k);
const trField = (f: { key: string; label: string; kind: string; max?: number }): ThemeTrField =>
  ({ key: f.key, label: f.label, max: f.max ?? (f.kind === 'longtext' ? 1200 : 120), text: f.kind === 'longtext' });

/** a section's own fields that are translated */
export const sectionTrFields = (type: SectionType): ThemeTrField[] => (SECTION_DEFS[type]?.fields ?? []).filter((f) => isText(f.kind)).map(trField);
/** the fields of a row of its list */
export const listTrFields = (type: SectionType): ThemeTrField[] => (SECTION_DEFS[type]?.list?.fields ?? []).filter((f) => isText(f.kind)).map(trField);
/** a block's fields (a free section) */
export const blockTrFields = (type: BlockType): ThemeTrField[] => (BLOCKS[type]?.fields ?? []).filter((f) => isText(f.kind)).map(trField);

/** the texts of the whole site (not of a section): the announcement bar, the WhatsApp bar's words, the business's area */
export type GlobalTrKey = 'announcement' | 'ctaText' | 'area';
export const ANNOUNCEMENT_MAX = 120;
export const GLOBAL_TR: Record<GlobalTrKey, ThemeTrField> = {
  announcement: { key: 'announcement', label: 'הודעה בראש האתר', max: ANNOUNCEMENT_MAX, text: false },
  ctaText: { key: 'ctaText', label: 'המילים על פס הוואטסאפ', max: STICKY_CTA_MAX, text: false },
  area: { key: 'area', label: 'אזור השירות (עסק מקומי)', max: AREA_MAX, text: false },
};
/** a global text in the default language ('' = none — then it has nothing to translate) */
export function globalBase(d: Draft, key: GlobalTrKey): string {
  if (key === 'announcement') return d.announcement.text;
  if (key === 'ctaText') return d.overrides.chrome.stickyCtaText ?? '';
  return d.business?.area ?? '';
}

/** the storefront's cleaning (content.ts line / block): one line — spaces collapsed; more lines — \r\n → \n; trimmed, cut */
export const cleanTrText = (f: Pick<ThemeTrField, 'max' | 'text'>, v: unknown): string =>
  typeof v !== 'string' ? '' : (f.text ? v.replace(/\r\n/g, '\n') : v.replace(/\s+/g, ' ')).trim().slice(0, f.max);
const hasBase = (v: unknown) => typeof v === 'string' && v.trim() !== '';

const rowsOf = (s: Section | undefined): Obj[] => (s && Array.isArray(s.settings.items) ? (s.settings.items as unknown[]).map(obj) : []);
const blocksOf = (s: Section | undefined) => (s?.columns ?? []).flatMap((c) => c.blocks);

// ---- reading and writing the draft's translations ----------------------------------------------------------------------------
const langTr = (d: Draft, lang: Lang): Obj => obj(obj(d.i18n)[lang]);
/** a section's translation in one language ({} = none) */
export const sectionTr = (d: Draft, lang: Lang, id: string): Obj => obj(obj(langTr(d, lang).sections)[id]);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const sectionTrValue = (d: Draft, lang: Lang, id: string, key: string) => str(sectionTr(d, lang, id)[key]);
export const rowTrValue = (d: Draft, lang: Lang, id: string, i: number, key: string) =>
  str(obj((Array.isArray(sectionTr(d, lang, id).items) ? (sectionTr(d, lang, id).items as unknown[]) : [])[i])[key]);
export const blockTrValue = (d: Draft, lang: Lang, id: string, block: string, key: string) => str(obj(obj(sectionTr(d, lang, id).blocks)[block])[key]);
export function globalTrValue(d: Draft, lang: Lang, key: GlobalTrKey): string {
  const t = langTr(d, lang);
  return key === 'announcement' ? str(obj(t.announcement).text) : key === 'ctaText' ? str(t.ctaText) : str(obj(t.business).area);
}

/** the value without its key when empty (so "nothing" is never saved as "") */
const put = (o: Obj, key: string, v: unknown): Obj => {
  const next = { ...o };
  if (v === '' || v === undefined || (typeof v === 'object' && !Array.isArray(v) && isEmpty(v)) || (Array.isArray(v) && !v.length)) delete next[key];
  else next[key] = v;
  return next;
};
const withLangTr = (d: Draft, lang: Lang, t: Obj): Draft => {
  const all = put(obj(d.i18n), lang, t);
  const next: Draft = { ...d, i18n: all };
  if (isEmpty(all)) delete next.i18n;
  return next;
};
const withSectionTr = (d: Draft, lang: Lang, id: string, st: Obj): Draft => {
  const t = langTr(d, lang);
  return withLangTr(d, lang, put(t, 'sections', put(obj(t.sections), id, st)));
};

export const setSectionTr = (d: Draft, lang: Lang, id: string, key: string, v: string): Draft =>
  withSectionTr(d, lang, id, put(sectionTr(d, lang, id), key, v));
export function setRowTr(d: Draft, lang: Lang, id: string, i: number, key: string, v: string): Draft {
  const st = sectionTr(d, lang, id);
  const items = (Array.isArray(st.items) ? (st.items as unknown[]) : []).map(obj);
  while (items.length <= i) items.push({});
  items[i] = put(items[i], key, v);
  while (items.length && isEmpty(items[items.length - 1])) items.pop();
  return withSectionTr(d, lang, id, put(st, 'items', items));
}
export function setBlockTr(d: Draft, lang: Lang, id: string, block: string, key: string, v: string): Draft {
  const st = sectionTr(d, lang, id);
  const blocks = obj(st.blocks);
  return withSectionTr(d, lang, id, put(st, 'blocks', put(blocks, block, put(obj(blocks[block]), key, v))));
}
export function setGlobalTr(d: Draft, lang: Lang, key: GlobalTrKey, v: string): Draft {
  const t = langTr(d, lang);
  if (key === 'ctaText') return withLangTr(d, lang, put(t, 'ctaText', v));
  const [outer, inner] = key === 'announcement' ? ['announcement', 'text'] : ['business', 'area'];
  return withLangTr(d, lang, put(t, outer, put(obj(t[outer]), inner, v)));
}
/** a duplicated section ("שכפול"): its translations too (its blocks keep their ids) */
export function copySectionTr(d: Draft, from: string, to: string): Draft {
  let next = d;
  for (const lang of LANGS) { const st = sectionTr(d, lang, from); if (!isEmpty(st)) next = withSectionTr(next, lang, to, JSON.parse(JSON.stringify(st))); }
  return next;
}

// ---- what is saved -------------------------------------------------------------------------------------------------------------
/**
 * settings.i18n as it is saved: only what the site shows (see the rules above); undefined — nothing. Languages other than the
 * store's current ones are kept (a language turned off and on again keeps its words; the site reads only its own languages).
 */
export function pruneI18n(d: Draft): Obj | undefined {
  const src = obj(d.i18n);
  const out: Obj = {};
  for (const lang of LANGS) {
    const t = obj(src[lang]);
    if (isEmpty(t)) continue;
    let one: Obj = {};
    for (const key of Object.keys(GLOBAL_TR) as GlobalTrKey[]) {
      const v = cleanTrText(GLOBAL_TR[key], globalTrValue(d, lang, key));
      if (!v || !hasBase(globalBase(d, key))) continue;
      one = key === 'ctaText' ? { ...one, ctaText: v } : { ...one, [key === 'area' ? 'business' : 'announcement']: { [key === 'area' ? 'area' : 'text']: v } };
    }
    const sections: Obj = {};
    for (const s of d.sections) {
      const st = sectionTr(d, lang, s.id);
      if (isEmpty(st)) continue;
      const o: Obj = {};
      for (const f of sectionTrFields(s.type)) { const v = cleanTrText(f, st[f.key]); if (v && hasBase(s.settings[f.key])) o[f.key] = v; }
      const lf = listTrFields(s.type);
      if (lf.length && Array.isArray(st.items)) {
        const trRows = st.items as unknown[];
        const items = rowsOf(s).map((row, i) => {
          const r = obj(trRows[i]); const x: Obj = {};
          for (const f of lf) { const v = cleanTrText(f, r[f.key]); if (v && hasBase(row[f.key])) x[f.key] = v; }
          return x;
        });
        while (items.length && isEmpty(items[items.length - 1])) items.pop();
        if (items.length) o.items = items;
      }
      const bt = obj(st.blocks);
      const blocks: Obj = {};
      for (const b of blocksOf(s)) {
        const src2 = obj(bt[b.id]); const x: Obj = {};
        for (const f of blockTrFields(b.type)) { const v = cleanTrText(f, src2[f.key]); if (v && hasBase(b.settings[f.key])) x[f.key] = v; }
        if (!isEmpty(x)) blocks[b.id] = x;
      }
      if (!isEmpty(blocks)) o.blocks = blocks;
      if (!isEmpty(o)) sections[s.id] = o;
    }
    if (!isEmpty(sections)) one.sections = sections;
    if (!isEmpty(one)) out[lang] = one;
  }
  return isEmpty(out) ? undefined : out;
}

/** what the editors save: settingsOf with the translations pruned (the draft itself is not changed) */
export const savedSettings = (d: Draft) => settingsOf({ ...d, i18n: pruneI18n(d) });
/** the settings' whole size (store_theme_versions.settings ≤ 200000 bytes, as Postgres counts) — else a sentence for the owner */
export const settingsSizeProblem = (settings: unknown): string | null =>
  jsonbBytes(settings) > SETTINGS_MAX_BYTES ? 'העיצוב עם התרגומים ארוך מדי לשמירה. אפשר לקצר טקסטים או תרגומים ולנסות שוב.' : null;

// ---- the structure changed -----------------------------------------------------------------------------------------------------
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** a list's row translations after its rows changed from `was` to `now` (see the rules at the top); `lost` — some were dropped */
export function remapRowsTr(was: readonly Obj[], now: readonly Obj[], tr: readonly unknown[]): { items: unknown[]; lost: boolean } {
  const n = now.length, o = was.length;
  if (n === o && now.filter((r, i) => !same(r, was[i])).length <= 1) return { items: tr.slice(), lost: false };
  if (n === o + 1 && was.every((r, i) => same(r, now[i]))) return { items: tr.slice(), lost: false };
  if (n === o - 1) {
    let i = 0; while (i < n && same(was[i], now[i])) i++;
    if (now.every((r, j) => same(r, was[j < i ? j : j + 1]))) return { items: [...tr.slice(0, i), ...tr.slice(i + 1)], lost: false };
  }
  const used = new Set<number>();
  const items = now.map((r) => {
    const j = was.findIndex((x, k) => !used.has(k) && same(x, r));
    if (j < 0) return {};
    used.add(j); return tr[j] ?? {};
  });
  const lost = tr.some((x, k) => !isEmpty(x) && !used.has(k) && k < o);
  while (items.length && isEmpty(items[items.length - 1])) items.pop();
  return { items, lost };
}

/**
 * The draft after a change, with its translations following the structure: a section or a block that is gone (or a section
 * whose type changed) loses its translations; a list's rows — remapRowsTr. The same draft (===) when nothing had to change.
 */
export function syncI18n(prev: Draft, next: Draft): { draft: Draft; lost: boolean } {
  const src = obj(next.i18n);
  if (isEmpty(src) || prev.sections === next.sections) return { draft: next, lost: false };
  let changed = false, lost = false;
  const out: Obj = {};
  for (const [lang, tv] of Object.entries(src)) {
    const t = obj(tv), secs = obj(t.sections);
    if (!isLang(lang) || isEmpty(secs)) { out[lang] = tv; continue; }
    const ns: Obj = {};
    for (const [id, stv] of Object.entries(secs)) {
      const was = prev.sections.find((s) => s.id === id), now = next.sections.find((s) => s.id === id);
      if (!now || (was && was.type !== now.type)) { changed = true; continue; }
      let st = obj(stv);
      if (was && !isEmpty(st.blocks)) {
        const ids = new Set(blocksOf(now).map((b) => b.id));
        const kept = Object.fromEntries(Object.entries(obj(st.blocks)).filter(([b]) => ids.has(b)));
        if (Object.keys(kept).length !== Object.keys(obj(st.blocks)).length) { changed = true; st = put(st, 'blocks', kept); }
      }
      if (was && Array.isArray(st.items) && was.settings.items !== now.settings.items) {
        const r = remapRowsTr(rowsOf(was), rowsOf(now), st.items as unknown[]);
        if (!same(r.items, st.items)) { changed = true; lost ||= r.lost; st = put(st, 'items', r.items); }
      }
      if (!isEmpty(st)) ns[id] = st;
    }
    out[lang] = put(t, 'sections', ns);
  }
  if (!changed) return { draft: next, lost: false };
  const draft: Draft = { ...next, i18n: out };
  return { draft, lost };
}
export const TR_LOST = 'התרגום של טקסטים ושורות שהשתנו בעברית נמחק, כדי שתרגום לא יוצג על טקסט אחר. אפשר לתרגם אותם שוב.';

/**
 * "חזרה לטקסט של הערכה" (2.138 review): a section's settings replaced at once — every field of its own whose default-language
 * words changed loses its translations (in every language), so an old translation never shows over new words. The rows: syncI18n.
 */
export function dropChangedFieldsTr(prev: Draft, next: Draft, id: string): { draft: Draft; lost: boolean } {
  const was = prev.sections.find((s) => s.id === id), now = next.sections.find((s) => s.id === id);
  if (!was || !now) return { draft: next, lost: false };
  let draft = next, lost = false;
  for (const f of sectionTrFields(now.type)) {
    if (str(was.settings[f.key]).trim() === str(now.settings[f.key]).trim()) continue;
    for (const lang of LANGS) {
      if (!sectionTrValue(draft, lang, id, f.key)) continue;
      draft = setSectionTr(draft, lang, id, f.key, ''); lost = true;
    }
  }
  return { draft, lost };
}

// ---- the visual editor: a text typed on the page in another language ----------------------------------------------------------
/**
 * A text typed in place on the page in `lang` (not the store's own): the section field's translation. null — not a text
 * field of a section, or longer than the field; 'same' — nothing to change (the same words; or the default language's own
 * words, shown because there is no translation yet — never saved as one).
 */
export function applyTextTr(d: Draft, lang: Lang, m: { section: string; field: string; value: string }): Draft | 'same' | null {
  const s = d.sections.find((x) => x.id === m.section);
  const f = s && sectionTrFields(s.type).find((x) => x.key === m.field);
  if (!s || !f) return null;
  const value = m.value.replace(/\s+/g, ' ').trim();
  if (value.length > f.max) return null;
  const cur = sectionTrValue(d, lang, s.id, f.key);
  if (cur === value) return 'same';
  if (!cur && value === cleanTrText({ max: f.max, text: false }, s.settings[f.key])) return 'same';
  return setSectionTr(d, lang, s.id, f.key, value);
}

/** the frame's language by its path: /en/… → en (a language other than the store's own); anything else — the store's own */
/**
 * 2.138 review: a frame on a language the store has turned off (/ar while only en is on) — nothing typed there is saved
 * ('off'); else the language as langOfPath.
 */
export function frameLangOf(path: string, own: Lang, languages: readonly Lang[]): Lang | 'off' {
  const l = langOfPath(path, own);
  return l === own || languages.includes(l) ? l : 'off';
}
export const LANG_OFF_HE = 'השפה הזו כבויה בחנות — העריכה לא נשמרה';
export function langOfPath(path: string, own: Lang): Lang {
  const m = /^\/(he|en|ar)(?=[/?#]|$)/.exec(path);
  return m && m[1] !== own ? (m[1] as Lang) : own;
}
/** the same page in another language: the language's prefix (none for the store's own) */
export function pathInLang(path: string, lang: Lang, own: Lang): string {
  const cur = langOfPath(path, own);
  let bare = cur === own ? path : path.slice(cur.length + 1) || '/';
  if (!bare.startsWith('/')) bare = `/${bare}`;
  if (lang === own) return bare;
  if (bare === '/') return `/${lang}`;
  return bare.startsWith('/?') || bare.startsWith('/#') ? `/${lang}${bare.slice(1)}` : `/${lang}${bare}`;
}

// ---- how far it is -------------------------------------------------------------------------------------------------------------
export type ThemeTrStatus = 'done' | 'partial' | 'missing';
/** a section in one language: how many of its words (fields with text in the default language) are translated */
export function themeSectionCount(d: Draft, s: Section, lang: Lang): { done: number; total: number } {
  let done = 0, total = 0;
  const count = (base: unknown, tr: string) => { if (!hasBase(base)) return; total++; if (tr.trim()) done++; };
  for (const f of sectionTrFields(s.type)) count(s.settings[f.key], sectionTrValue(d, lang, s.id, f.key));
  const lf = listTrFields(s.type);
  rowsOf(s).forEach((row, i) => { for (const f of lf) count(row[f.key], rowTrValue(d, lang, s.id, i, f.key)); });
  for (const b of blocksOf(s)) for (const f of blockTrFields(b.type)) count(b.settings[f.key], blockTrValue(d, lang, s.id, b.id, f.key));
  return { done, total };
}
export const statusOf = (c: { done: number; total: number }): ThemeTrStatus => (!c.done ? 'missing' : c.done >= c.total ? 'done' : 'partial');
/** the global texts that have words in the default language (and are shown: the announcement only while it is on) */
export const globalTrKeys = (d: Draft): GlobalTrKey[] =>
  (Object.keys(GLOBAL_TR) as GlobalTrKey[]).filter((k) => hasBase(globalBase(d, k)) && (k !== 'announcement' || d.announcement.enabled));
/** the sections a summary counts: shown on the site, with words of their own */
export const countedSections = (d: Draft): Section[] => d.sections.filter((s) => !s.hidden && themeSectionCount(d, s, 'he').total > 0);
/** the design's texts in one language: how many of the shown sections (and the global texts) are fully translated */
export function themeTrCount(d: Draft, lang: Lang): { done: number; total: number } {
  const secs = countedSections(d);
  const keys = globalTrKeys(d);
  const done = secs.filter((s) => statusOf(themeSectionCount(d, s, lang)) === 'done').length
    + keys.filter((k) => globalTrValue(d, lang, k).trim()).length;
  return { done, total: secs.length + keys.length };
}
