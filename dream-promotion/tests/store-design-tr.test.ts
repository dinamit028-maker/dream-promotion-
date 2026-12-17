/**
 * Translating the design's texts (2.138.0) — settings.i18n of the theme. Which fields are translated is derived from the same
 * definitions the storefront reads (its file is read here as text, so the two cannot drift); a save keeps only what the site
 * shows; a list's translations never land on another row; a section or a block that is gone takes its words with it; a text
 * typed on the page in another language is that language's translation (and the default language's words shown in its place
 * are never saved as one); the frame's language follows its path; the summary counts what is fully translated.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import {
  ANNOUNCEMENT_MAX, applyTextTr, dropChangedFieldsTr, frameLangOf, LANG_OFF_HE, blockTrFields, copySectionTr, GLOBAL_TR, langOfPath, listTrFields, pathInLang, pruneI18n, remapRowsTr, rowTrValue,
  savedSettings, sectionTrFields, sectionTrValue, setBlockTr, setGlobalTr, setRowTr, setSectionTr, settingsSizeProblem, statusOf, syncI18n,
  THEME_TEXT_KINDS, themeSectionCount, themeTrCount,
} from '../src/features/store/theme-i18n';
import { draftOf, SECTION_DEFS, type Draft, type SectionType } from '../src/features/store/theme-fields';
import { BLOCKS, type BlockType } from '../src/features/store/builder-registry';
import { STICKY_CTA_MAX } from '../src/features/store/variants';
import { AREA_MAX } from '../src/features/store/business';
import { removeSection } from '../src/features/store/visual-edit';
import { GlobalTr, SectionTr } from '../src/features/store/ThemeTr';

const root = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const CONTENT = readFileSync(root('../storefront/src/lib/i18n/content.ts'), 'utf8');
const THEME_TS = readFileSync(root('../storefront/src/lib/theme.ts'), 'utf8');

const base = (): Draft => draftOf('kit', {
  sections: [
    { id: 'hero', type: 'hero', settings: { title: 'שלום', subtitle: 'טקסט', primaryHref: '/collections/all', eyebrow: '' } },
    { id: 'steps', type: 'steps', settings: { title: 'איך', items: [{ title: 'א', text: 'אחת' }, { title: 'ב', text: 'שתיים' }, { title: 'ג', text: 'שלוש' }] } },
    { id: 'custom-2', type: 'custom', columns: [{ id: 'c1', span: 12, blocks: [{ id: 'b1', type: 'heading', settings: { text: 'כותרת', size: 'l' } },
      { id: 'b2', type: 'button', settings: { label: 'קנו', href: '/x', style: 'primary' } }] }] },
  ],
  announcement: { enabled: true, text: 'הודעה', href: '' },
});

// ---- the same fields as the storefront -----------------------------------------------------------------------------------------
test('drift: the translated fields are the storefront\'s — the kinds, the keys, the fixed lengths', () => {
  // the kinds it translates
  const kinds = /const TEXT_KINDS = new Set\(\[([^\]]*)\]\)/.exec(CONTENT);
  assert.ok(kinds, 'content.ts TEXT_KINDS');
  assert.deepEqual(kinds![1].split(',').map((s) => s.trim().replace(/'/g, '')).sort(), [...THEME_TEXT_KINDS].sort());
  // the keys it reads (settings.i18n[lang]): sections / blocks / announcement.text / ctaText / business.area
  for (const re of [/obj\(tr\.sections\)/, /obj\(st\.blocks\)/, /line\(obj\(tr\.announcement\)\.text, (\d+)\)/, /line\(tr\.ctaText, STICKY_CTA_MAX\)/, /line\(obj\(tr\.business\)\.area, AREA_MAX\)/]) {
    assert.match(CONTENT, re, String(re));
  }
  assert.equal(Number(/line\(obj\(tr\.announcement\)\.text, (\d+)\)/.exec(CONTENT)![1]), ANNOUNCEMENT_MAX);
  assert.equal(GLOBAL_TR.ctaText.max, STICKY_CTA_MAX);
  assert.equal(GLOBAL_TR.area.max, AREA_MAX);
  // its constants are the dashboard's (the storefront's own copies)
  assert.equal(Number(/export const STICKY_CTA_MAX = (\d+)/.exec(THEME_TS)?.[1]), STICKY_CTA_MAX);
  const business = readFileSync(root('../storefront/src/lib/business.ts'), 'utf8');
  assert.equal(Number(/export const AREA_MAX = (\d+)/.exec(business)?.[1]), AREA_MAX);
  // a list's rows by their place, blocks by their id
  assert.match(CONTENT, /const r = obj\(rows\[i\]\)/);
  assert.match(CONTENT, /obj\(blocksTr\[b\.id\]\)/);
});

test('only words: text / longtext of sections, rows and blocks — never a link, a picture, a colour or a choice', () => {
  for (const type of Object.keys(SECTION_DEFS) as SectionType[]) {
    const want = SECTION_DEFS[type].fields.filter((f) => f.kind === 'text' || f.kind === 'longtext').map((f) => f.key);
    assert.deepEqual(sectionTrFields(type).map((f) => f.key), want, type);
    for (const f of sectionTrFields(type)) assert.equal(f.max, SECTION_DEFS[type].fields.find((x) => x.key === f.key)!.max, `${type}.${f.key}`);
    const lw = (SECTION_DEFS[type].list?.fields ?? []).filter((f) => f.kind === 'text' || f.kind === 'longtext').map((f) => f.key);
    assert.deepEqual(listTrFields(type).map((f) => f.key), lw, `${type} list`);
  }
  assert.deepEqual(sectionTrFields('hero').map((f) => f.key), ['eyebrow', 'title', 'subtitle', 'primaryLabel', 'secondaryLabel', 'alt', 'layerAlt']);
  assert.deepEqual(listTrFields('gallery').map((f) => f.key), ['caption', 'alt']);
  for (const t of Object.keys(BLOCKS) as BlockType[]) {
    assert.deepEqual(blockTrFields(t).map((f) => f.key), BLOCKS[t].fields.filter((f) => f.kind === 'text' || f.kind === 'longtext').map((f) => f.key), t);
  }
  assert.deepEqual(blockTrFields('button').map((f) => f.key), ['label']);
  assert.deepEqual(blockTrFields('image').map((f) => f.key), ['alt']);
  assert.deepEqual(blockTrFields('spacer'), []);
});

// ---- what is saved -------------------------------------------------------------------------------------------------------------
test('pruneI18n: only existing sections / rows / blocks, known fields with words in the default language, known languages, cleaned', () => {
  let d = base();
  d = { ...d, i18n: {
    en: {
      announcement: { text: '  News  ' }, ctaText: 'Chat', business: { area: 'Tel Aviv' },
      sections: {
        hero: { title: ' Hello   world ', subtitle: 'line\r\nnext', eyebrow: 'no base', primaryHref: '/evil', unknown: 'x' },
        steps: { title: 'How', items: [{ title: 'A', text: 'One', extra: 'x' }, {}, { title: 'C' }, { title: 'D' }] },
        'custom-2': { blocks: { b1: { text: 'Title', size: 'xl' }, b2: { label: 'Buy', href: '/x' }, gone: { text: 'x' } } },
        deleted: { title: 'x' },
      },
    },
    fr: { sections: { hero: { title: 'Bonjour' } } },
    ar: { sections: { hero: { title: '   ' } } },
  } };
  const p = pruneI18n(d)!;
  assert.deepEqual(Object.keys(p), ['en'], 'an unknown language and one with nothing are dropped');
  const en = p.en as any;
  assert.deepEqual(en.announcement, { text: 'News' });
  assert.equal(en.ctaText, undefined, 'no words of its own in the default language (the bar\'s default words) — nothing to translate');
  assert.equal(en.business, undefined, 'no area in the default language');
  assert.deepEqual(en.sections.hero, { title: 'Hello world', subtitle: 'line\nnext' }, 'a link, an unknown key and a field with no base words are dropped');
  assert.deepEqual(en.sections.steps, { title: 'How', items: [{ title: 'A', text: 'One' }, {}, { title: 'C' }] }, 'rows kept in place; a row that is gone — dropped');
  assert.deepEqual(en.sections['custom-2'], { blocks: { b1: { text: 'Title' }, b2: { label: 'Buy' } } });
  assert.equal(en.sections.deleted, undefined);
  // nothing → undefined, and the settings have no i18n at all
  assert.equal(pruneI18n(base()), undefined);
  assert.equal('i18n' in savedSettings(base()), false);
  assert.ok('i18n' in savedSettings(d));
  // the draft itself is not changed
  assert.equal((d.i18n as any).en.sections.hero.eyebrow, 'no base');
});

test('pruneI18n: lengths cut like the storefront, a field emptied for a moment keeps its translation in the draft', () => {
  let d = setSectionTr(base(), 'en', 'hero', 'title', 'x'.repeat(200));
  assert.equal(((pruneI18n(d) as any).en.sections.hero.title as string).length, SECTION_DEFS.hero.fields.find((f) => f.key === 'title')!.max);
  d = { ...d, sections: d.sections.map((s) => (s.id === 'hero' ? { ...s, settings: { ...s.settings, title: '' } } : s)) };
  assert.equal(pruneI18n(d), undefined, 'not saved while the default language has no words there');
  assert.equal(sectionTrValue(d, 'en', 'hero', 'title').length, 200, 'but kept in the draft');
});

test('the global texts: the bar\'s words and the area once they have words in the default language', () => {
  let d = base();
  d = { ...d, overrides: { ...d.overrides, chrome: { ...d.overrides.chrome, stickyCtaText: 'דברו איתנו' } }, business: { type: '', hours: [], area: 'מרכז', mapUrl: '', priceRange: '' } };
  d = setGlobalTr(setGlobalTr(setGlobalTr(d, 'ar', 'ctaText', 'تحدث'), 'ar', 'area', 'المركز'), 'ar', 'announcement', 'خبر');
  assert.deepEqual(pruneI18n(d), { ar: { announcement: { text: 'خبر' }, ctaText: 'تحدث', business: { area: 'المركز' } } });
  d = setGlobalTr(d, 'ar', 'announcement', '');
  assert.equal((d.i18n as any).ar.announcement, undefined, 'an emptied field leaves no empty object');
  assert.ok(settingsSizeProblem(savedSettings(d)) === null);
  assert.match(settingsSizeProblem({ x: 'y'.repeat(200_001) })!, /ארוך מדי/);
});

// ---- the rows of a list --------------------------------------------------------------------------------------------------------
test('remapRowsTr: edit in place / add at the end / remove one — by the rule; a list replaced — only identical rows keep theirs', () => {
  const r = (t: string) => ({ title: t });
  const tr = [{ title: 'A' }, { title: 'B' }, { title: 'C' }];
  const was = [r('א'), r('ב'), r('ג')];
  assert.deepEqual(remapRowsTr(was, [r('א'), r('בב'), r('ג')], tr), { items: tr, lost: false }, 'one row edited — by place');
  assert.deepEqual(remapRowsTr(was, [...was, r('')], tr), { items: tr, lost: false }, 'a row added at the end');
  assert.deepEqual(remapRowsTr(was, [r('א'), r('ג')], tr), { items: [{ title: 'A' }, { title: 'C' }], lost: false }, 'the middle row removed — C follows its row');
  assert.deepEqual(remapRowsTr(was, [r('ב'), r('ג')], tr).items, [{ title: 'B' }, { title: 'C' }]);
  // reordered: each translation stays with its row
  assert.deepEqual(remapRowsTr(was, [r('ג'), r('א'), r('ב')], tr), { items: [{ title: 'C' }, { title: 'A' }, { title: 'B' }], lost: false });
  // replaced: only the identical row keeps it, and the owner is told
  assert.deepEqual(remapRowsTr(was, [r('x'), r('ב'), r('y'), r('z')], tr), { items: [{}, { title: 'B' }], lost: true });
  // never on another row: any outcome gives each translation to a row with the same content as its own
  const res = remapRowsTr(was, [r('ג'), r('x'), r('א')], tr).items;
  assert.deepEqual(res, [{ title: 'C' }, {}, { title: 'A' }]);
});

test('syncI18n: a section or block that is gone takes its words; a row removed moves the rest up; the same draft when nothing changes', () => {
  let d = base();
  d = setSectionTr(d, 'en', 'hero', 'title', 'Hello');
  d = setRowTr(setRowTr(setRowTr(d, 'en', 'steps', 0, 'title', 'A'), 'en', 'steps', 1, 'title', 'B'), 'en', 'steps', 2, 'title', 'C');
  d = setBlockTr(setBlockTr(d, 'en', 'custom-2', 'b1', 'text', 'Title'), 'en', 'custom-2', 'b2', 'label', 'Buy');
  // a change elsewhere: the same draft back (===)
  const colours = { ...d, colors: { ...d.colors, primary: '#000000' } };
  assert.equal(syncI18n(d, colours).draft, colours);
  // a section removed (visual editor) — its translation goes at once, so a new section with the same id starts clean
  const gone = syncI18n(d, removeSection(d, 'hero')).draft;
  assert.equal(sectionTrValue(gone, 'en', 'hero', 'title'), '');
  // a block removed
  const s = d.sections.find((x) => x.id === 'custom-2')!;
  const noB2 = { ...d, sections: d.sections.map((x) => (x === s ? { ...s, columns: [{ ...s.columns![0], blocks: s.columns![0].blocks.slice(0, 1) }] } : x)) };
  const nb = syncI18n(d, noB2).draft;
  assert.deepEqual(Object.keys((nb.i18n as any).en.sections['custom-2'].blocks), ['b1']);
  // a row removed (ListInput "הסרה")
  const st = d.sections.find((x) => x.id === 'steps')!;
  const rows = st.settings.items as any[];
  const less = { ...d, sections: d.sections.map((x) => (x === st ? { ...st, settings: { ...st.settings, items: [rows[0], rows[2]] } } : x)) };
  const r = syncI18n(d, less);
  assert.equal(r.lost, false);
  assert.equal(rowTrValue(r.draft, 'en', 'steps', 1, 'title'), 'C');
  // the list replaced: lost — the editor says so
  const other = { ...d, sections: d.sections.map((x) => (x === st ? { ...st, settings: { ...st.settings, items: [{ title: 'ז', text: '' }, { title: 'ח', text: '' }] } } : x)) };
  const o = syncI18n(d, other);
  assert.equal(o.lost, true);
  assert.equal((o.draft.i18n as any).en.sections.steps?.items, undefined);
  assert.equal(sectionTrValue(o.draft, 'en', 'hero', 'title'), 'Hello', 'other sections untouched');
});

test('copySectionTr: a duplicated section takes its translations (its blocks keep their ids)', () => {
  const d = setBlockTr(base(), 'ar', 'custom-2', 'b1', 'text', 'عنوان');
  const c = copySectionTr(d, 'custom-2', 'custom-3');
  assert.deepEqual((c.i18n as any).ar.sections['custom-3'], { blocks: { b1: { text: 'عنوان' } } });
  assert.equal(copySectionTr(base(), 'hero', 'hero-2').i18n, undefined, 'nothing to copy — nothing added');
});

// ---- the visual editor ---------------------------------------------------------------------------------------------------------
test('applyTextTr: a text typed on the page in another language is its translation, within the field; the default\'s words are never saved as one', () => {
  const d = base();
  const t = applyTextTr(d, 'en', { section: 'hero', field: 'title', value: '  Hello  there ' });
  assert.ok(t && t !== 'same');
  assert.equal(sectionTrValue(t as Draft, 'en', 'hero', 'title'), 'Hello there');
  assert.equal(t.sections, d.sections, 'the default language is untouched');
  // the page shows the default language's words where there is no translation: finishing an edit there unchanged is nothing
  assert.equal(applyTextTr(d, 'en', { section: 'hero', field: 'title', value: 'שלום' }), 'same');
  assert.equal(applyTextTr(t as Draft, 'en', { section: 'hero', field: 'title', value: 'Hello there' }), 'same');
  // too long, a link, an unknown section → null
  assert.equal(applyTextTr(d, 'en', { section: 'hero', field: 'title', value: 'x'.repeat(91) }), null);
  assert.equal(applyTextTr(d, 'en', { section: 'hero', field: 'primaryHref', value: '/x' }), null);
  assert.equal(applyTextTr(d, 'en', { section: 'nope', field: 'title', value: 'x' }), null);
  // emptied on the page — the translation is removed (the default language's words show again)
  const e = applyTextTr(t as Draft, 'en', { section: 'hero', field: 'title', value: '' }) as Draft;
  assert.equal(e.i18n, undefined);
});

test('the frame\'s language by its path, and the same page in another language', () => {
  assert.equal(langOfPath('/', 'he'), 'he');
  assert.equal(langOfPath('/en', 'he'), 'en');
  assert.equal(langOfPath('/ar/products/x', 'he'), 'ar');
  assert.equal(langOfPath('/english', 'he'), 'he');
  assert.equal(langOfPath('/he', 'he'), 'he');
  assert.equal(langOfPath('/he/cart', 'en'), 'he');
  assert.equal(pathInLang('/', 'en', 'he'), '/en');
  assert.equal(pathInLang('/collections/all', 'ar', 'he'), '/ar/collections/all');
  assert.equal(pathInLang('/en/collections/all', 'ar', 'he'), '/ar/collections/all');
  assert.equal(pathInLang('/en/collections/all', 'he', 'he'), '/collections/all');
  assert.equal(pathInLang('/en', 'he', 'he'), '/');
  assert.equal(pathInLang('/?q=1', 'en', 'he'), '/en?q=1');
  assert.equal(pathInLang('/he/x', 'en', 'en'), '/x');
});

// ---- how far it is -------------------------------------------------------------------------------------------------------------
test('status and the summary: fields with words in the default language; done only when all are translated', () => {
  let d = base();
  const hero = d.sections.find((s) => s.id === 'hero')!;
  assert.deepEqual(themeSectionCount(d, hero, 'en'), { done: 0, total: 4 + 0 });
  assert.equal(statusOf(themeSectionCount(d, hero, 'en')), 'missing');
  d = setSectionTr(d, 'en', 'hero', 'title', 'Hello');
  assert.equal(statusOf(themeSectionCount(d, hero, 'en')), 'partial');
  for (const k of ['subtitle', 'primaryLabel', 'secondaryLabel']) d = setSectionTr(d, 'en', 'hero', k, 'x');
  assert.equal(statusOf(themeSectionCount(d, d.sections.find((s) => s.id === 'hero')!, 'en')), 'done');
  const c = themeTrCount(d, 'en');
  assert.equal(c.done, 1);
  assert.ok(c.total >= 4, 'hero, steps, the free section and the announcement');
  assert.deepEqual(themeTrCount(d, 'ar').done, 0);
});

// ---- a store without other languages sees nothing new --------------------------------------------------------------------------
test('no other languages: no translation tabs at all (null), with them — tabs with the language\'s lang / dir', () => {
  const d = base();
  const hero = d.sections.find((s) => s.id === 'hero')!;
  const none = { d, section: hero, languages: [], own: 'he' as const, onChange: () => {} };
  assert.equal(renderToStaticMarkup(createElement(SectionTr, none)), '');
  assert.equal(renderToStaticMarkup(createElement(GlobalTr, { d, keys: ['announcement'], languages: [], own: 'he', onChange: () => {} })), '');
  const html = renderToStaticMarkup(createElement(SectionTr, { ...none, languages: ['en', 'ar'] }));
  assert.match(html, /role="tablist"/);
  assert.match(html, /lang="en" dir="ltr"/);
  assert.match(html, /תרגום: פתיח/);
  assert.doesNotMatch(html, /primaryHref|לאן הכפתור/, 'never a link');
  // the editors draw them only through these components, and save through savedSettings (never settingsOf)
  for (const f of ['StoreDesign.tsx', 'StoreVisual.tsx']) {
    const src = readFileSync(root(`src/features/store/${f}`), 'utf8');
    assert.match(src, /savedSettings\(/, f);
    assert.doesNotMatch(src, /settingsOf\(/, f);
    assert.match(src, /syncI18n\(/, f);
    assert.match(src, /<SectionTr /, f);
  }
  const visual = readFileSync(root('src/features/store/StoreVisual.tsx'), 'utf8');
  assert.match(visual, /languages\.length > 0 && \(/, 'the language picker only with other languages');
});

test('review: "חזרה לטקסט של הערכה" — a field whose Hebrew changed loses its translations (every language); unchanged ones keep them', () => {
  let d = base();
  d = setSectionTr(setSectionTr(setSectionTr(d, 'en', 'hero', 'title', 'Hello'), 'ar', 'hero', 'title', 'مرحبا'), 'en', 'hero', 'subtitle', 'Text');
  const next = { ...d, sections: d.sections.map((s) => (s.id === 'hero' ? { ...s, settings: { ...s.settings, title: 'כותרת של הערכה' } } : s)) };
  const r = dropChangedFieldsTr(d, next, 'hero');
  assert.equal(r.lost, true);
  assert.equal(sectionTrValue(r.draft, 'en', 'hero', 'title'), '');
  assert.equal(sectionTrValue(r.draft, 'ar', 'hero', 'title'), '');
  assert.equal(sectionTrValue(r.draft, 'en', 'hero', 'subtitle'), 'Text', 'the same Hebrew — kept');
  const same = dropChangedFieldsTr(d, d, 'hero');
  assert.deepEqual(same, { draft: d, lost: false });
  // the editor uses it, and says so
  const src = readFileSync(root('src/features/store/StoreDesign.tsx'), 'utf8');
  assert.match(src, /dropChangedFieldsTr\(d, next, s\.id\)/);
});

test('review: a frame on a language turned off in the store — nothing is saved, a Hebrew notice', () => {
  assert.equal(frameLangOf('/ar', 'he', ['en']), 'off');
  assert.equal(frameLangOf('/ar/x', 'he', []), 'off');
  assert.equal(frameLangOf('/en', 'he', ['en']), 'en');
  assert.equal(frameLangOf('/', 'he', []), 'he');
  assert.equal(LANG_OFF_HE, 'השפה הזו כבויה בחנות — העריכה לא נשמרה');
  const src = readFileSync(root('src/features/store/StoreVisual.tsx'), 'utf8');
  assert.match(src, /if \(lang === 'off'\) \{ setMsg\(\{ tone: 'warn', text: LANG_OFF_HE \}\); refreshFrame\(\); return; \}/);
  // the history: one step per language and field
  assert.match(src, /`tr:\$\{key\}`/);
  assert.match(readFileSync(root('src/features/store/ThemeTr.tsx'), 'utf8'), /`\$\{lang\}:\$\{section\.id\}:\$\{f\.key\}`/);
});
