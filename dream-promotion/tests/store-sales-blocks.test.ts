/**
 * 2.132 — the editor's side of the sales and trust blocks: before / after, the trust bar, testimonials (sections with Hebrew
 * labels, a rating of 1–5), the WhatsApp bar on a phone (chrome.stickyCta + its words) and quick facts in a page (":::facts",
 * "פרטים בקצרה"). What the editor saves comes back from the storefront as it was; a draft that never touched them saves exactly
 * what it saved before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { draftErrors, draftOf, fieldError, SECTION_DEFS, settingsOf } from '../src/features/store/theme-fields';
import { liveClasses, stickyCtaOn, withCtaText, withOverride } from '../src/features/store/StoreVariants';
import { ctaTextOf, STICKY_CTA_MAX, STICKY_CTA_TEXT } from '../src/features/store/variants';
import { FACTS_TEMPLATE, insertBlock, richProblems } from '../src/features/store/rich-text';
import { addSection, ADDABLE, starterSettings } from '../src/features/store/visual-edit';

const STOREFRONT = fileURLToPath(new URL('../../storefront/', import.meta.url));
function inStorefront(code: string, input = ''): any {
  const tsx = `${STOREFRONT}node_modules/.bin/tsx`;
  assert.ok(existsSync(tsx), 'storefront/node_modules is missing — run `npm ci` in storefront/ first');
  const r = spawnSync(tsx, ['-e', code], { cwd: STOREFRONT, input, encoding: 'utf8', timeout: 120_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('three new kinds of section, with Hebrew labels, addable from "+ הוספה" — and they start with no made-up content', () => {
  for (const type of ['beforeAfter', 'trust', 'testimonials'] as const) {
    const def = SECTION_DEFS[type];
    assert.match(def.label, /[א-ת]/, type);
    for (const f of [...def.fields, ...(def.list?.fields ?? [])]) assert.match(f.label, /[א-ת]/, `${type}.${f.key}`);
    assert.ok(ADDABLE.includes(type), type);
    // never a made-up review, number or picture: the items start empty (the owner's preview shows where they will be)
    assert.deepEqual(starterSettings(draftOf('kit', { sections: [{ id: 'hero', type: 'hero', settings: {} }] }), type).items, [], type);
  }
  assert.equal(SECTION_DEFS.beforeAfter.list!.max, 6);
  assert.equal(SECTION_DEFS.trust.list!.max, 6);
  assert.equal(SECTION_DEFS.testimonials.list!.max, 12);
  assert.match(SECTION_DEFS.testimonials.list!.fields.find((f) => f.key === 'quote')!.hint!, /אמיתית/, 'the editor says: a real review only');
});

test('a testimonial\'s stars: 1–5 or none — anything else is an error before publishing', () => {
  const f = SECTION_DEFS.testimonials.list!.fields.find((x) => x.key === 'rating')!;
  for (const ok of [undefined, '', 1, 3, 5]) assert.equal(fieldError(f, ok), null, String(ok));
  for (const bad of [0, 6, 4.5, '5', -1]) assert.match(fieldError(f, bad) ?? '', /מספר שלם מ-1 עד 5/, String(bad));
  const d = draftOf('kit', { sections: [{ id: 't', type: 'testimonials', settings: { title: 'x', items: [{ quote: 'טוב', name: 'נועה', rating: 9 }] } }] });
  assert.equal(draftErrors(d).length, 1);
});

test('the sections round trip: the editor saves them, the storefront reads back the same values', () => {
  const d = addSection(draftOf('kit', { sections: [{ id: 'hero', type: 'hero', settings: {} }] }), 'testimonials', 'hero', 'סטודיו נועה')!.draft;
  const items = [{ quote: 'מקצועית ונעימה', name: 'נועה', detail: 'עיצוב גבות', rating: 5, image: '', alt: '' }];
  const edited = { ...d, sections: d.sections.map((s) => (s.type === 'testimonials' ? { ...s, settings: { ...s.settings, items } } : s)) };
  const back = inStorefront(`import { resolveTheme } from './src/lib/theme.ts'; import { readFileSync } from 'node:fs';
    console.log(JSON.stringify(resolveTheme('kit', JSON.parse(readFileSync(0, 'utf8')))));`, JSON.stringify(settingsOf(edited)));
  const tm = back.sections.find((s: any) => s.type === 'testimonials');
  assert.deepEqual(tm.settings.items, items);
  assert.equal(tm.settings.title, 'מה אומרים עלינו');
});

test('the WhatsApp bar: off by default; on, with its own words — saved only when there are some, read back by the storefront', () => {
  const d = draftOf('kit', {});
  assert.equal(stickyCtaOn(d), false);
  assert.deepEqual(settingsOf(d).chrome, undefined, 'a draft that never touched it saves no chrome at all (as before)');
  const before = liveClasses(d);
  const on = withCtaText(withOverride(d, 'chrome', 'stickyCta', 'whatsapp'), '  לתיאום   ייעוץ ');
  assert.equal(stickyCtaOn(on), true);
  assert.equal(liveClasses(on), before, 'no class: the bar is drawn by the server');
  assert.deepEqual(settingsOf(on).chrome, { stickyCta: 'whatsapp', stickyCtaText: ' לתיאום ייעוץ ' });
  assert.deepEqual(draftOf('kit', settingsOf(on)).overrides.chrome, { stickyCta: 'whatsapp', stickyCtaText: 'לתיאום ייעוץ' }, 'kept, trimmed');
  assert.deepEqual(withCtaText(on, '   ').overrides.chrome, { stickyCta: 'whatsapp' }, 'empty words = the default words, nothing saved');
  assert.equal(withCtaText(on, 'א'.repeat(80)).overrides.chrome.stickyCtaText!.length, STICKY_CTA_MAX);
  assert.equal(ctaTextOf(7), '');
  const back = inStorefront(`import { resolveTheme, STICKY_CTA_MAX, STICKY_CTA_TEXT } from './src/lib/theme.ts'; import { readFileSync } from 'node:fs';
    const t = resolveTheme('kit', JSON.parse(readFileSync(0, 'utf8')));
    console.log(JSON.stringify({ on: t.chrome.stickyCta, text: t.ctaText, max: STICKY_CTA_MAX, def: STICKY_CTA_TEXT }));`, JSON.stringify(settingsOf(on)));
  assert.deepEqual(back, { on: 'whatsapp', text: 'לתיאום ייעוץ', max: STICKY_CTA_MAX, def: STICKY_CTA_TEXT }, 'the same words, length and default in both apps');
  // turned off again: back to the default (nothing saved for the switch)
  assert.equal(withOverride(on, 'chrome', 'stickyCta', undefined).overrides.chrome.stickyCta, undefined);
});

test('"פרטים בקצרה": the template goes in at the cursor on lines of its own, and the editor has nothing to warn about', () => {
  const r = insertBlock('פתיח\nעוד שורה', 4, FACTS_TEMPLATE);
  assert.equal(r.text, `פתיח\n\n${FACTS_TEMPLATE}\n\nעוד שורה`);
  assert.deepEqual(richProblems(r.text, null), []);
  assert.match(richProblems(':::facts\nמחיר החל מ-100\n:::', null)[0].message, /\|/);
});

test('a partly-filled row the storefront would drop is an error in the editor — the same rules as the storefront filters', () => {
  const P = 'https://example.com/a.jpg', Q = 'https://example.com/b.jpg';
  const rows: Record<'beforeAfter' | 'trust' | 'testimonials', Record<string, unknown>[]> = {
    beforeAfter: [
      { before: P, after: Q, caption: 'גבות' }, { before: P, caption: 'גבות' }, { after: Q }, { caption: 'רק כיתוב' }, { before: P, after: Q }, {},
    ],
    trust: [
      { value: '15+', label: 'שנות ניסיון' }, { value: '15+' }, { label: 'מוסמכת' }, { image: P, alt: 'תו תקן' }, { image: P }, { alt: 'רק תיאור' }, {},
    ],
    testimonials: [
      { quote: 'מקצועית', name: 'נועה' }, { name: 'נועה', rating: 5 }, { rating: 4 }, { quote: 'טוב' }, { detail: 'עיצוב גבות', image: P }, {},
    ],
  };
  const shown = inStorefront(`import { beforeAfterItems, trustItems, testimonialItems } from './src/lib/theme.ts'; import { readFileSync } from 'node:fs';
    const r = JSON.parse(readFileSync(0, 'utf8'));
    const one = (f, row) => f([row]).length === 1;
    console.log(JSON.stringify({ beforeAfter: r.beforeAfter.map((x) => one(beforeAfterItems, x)), trust: r.trust.map((x) => one(trustItems, x)),
      testimonials: r.testimonials.map((x) => one(testimonialItems, x)) }));`, JSON.stringify(rows));
  for (const type of ['beforeAfter', 'trust', 'testimonials'] as const) {
    rows[type].forEach((row, i) => {
      const blank = Object.keys(row).length === 0;
      const d = draftOf('kit', { sections: [{ id: 'x', type, settings: { items: [row] } }] });
      const errs = draftErrors(d);
      // shown on the storefront ⇔ no error; a blank row is skipped by both, quietly
      assert.equal(errs.length === 0, shown[type][i] || blank, `${type} row ${i}: ${JSON.stringify(row)} → ${JSON.stringify(errs)}`);
    });
  }
  // the owner is told which row and what is missing, in Hebrew
  const d = draftOf('kit', { sections: [
    { id: 'b', type: 'beforeAfter', settings: { items: [{ before: P, after: Q }, { after: Q, caption: 'גבות' }] } },
    { id: 't', type: 'testimonials', settings: { items: [{ quote: 'א' }, { quote: 'ב' }, { name: 'נועה' }] } },
    { id: 'r', type: 'trust', settings: { items: [{ image: P }] } },
  ] });
  const errs = draftErrors(d);
  assert.ok(errs.some((e) => e.endsWith('השוואה 2: חסרה תמונת לפני')), JSON.stringify(errs));
  assert.ok(errs.some((e) => e.endsWith('המלצה 3: חסר מה הלקוח/ה כתב/ה')), JSON.stringify(errs));
  assert.ok(errs.some((e) => e.endsWith('פריט אמון 1: חסרות מילים או תיאור ללוגו')), JSON.stringify(errs));
  assert.equal(errs.length, 3, JSON.stringify(errs));
});
