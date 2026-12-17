/**
 * 2.140 "✨ תרגום כל האתר" — the pure rules (src/features/store/site-translate.ts): the keys and their limits, the check of every
 * returned translation (links / URLs / emails, {tokens}, ::: blocks and their "a | b", headings, [placeholders], limits, unknown
 * keys), the request's cleaning, the plan (only empty fields), the batches, filling without overwriting (pages published like the
 * default language, policies never), the run (partial failure, quota stop, cancel) and the summary. Fictitious data only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  batchJobs, checkAnswer, checkTranslation, cleanAsk, entityUnit, fillEmpty, fillEntity, fillMenu, fillTheme, keyField, menuUnit, planCounts,
  runBatches, summarize, THEME_TR_MAX, themeTexts, themeUnit, TRANSLATE_BATCH, translateTargets, type AskAnswer, type Job,
} from '../src/features/store/site-translate';
import { MENU_TR_MAX, TR_SPECS } from '../src/features/store/i18n';
import { draftOf } from '../src/features/store/theme-fields';
import { savedSettings, sectionTrValue } from '../src/features/store/theme-i18n';

const line = { max: 120, text: false };
const long = { max: 30000, text: true };

// ---- keys ----------------------------------------------------------------------------------------------------------------------
test('every TR_SPECS field has a key with its own limit; menu and theme keys too; anything else is refused', () => {
  for (const [entity, spec] of Object.entries(TR_SPECS)) {
    for (const f of spec.fields) assert.deepEqual(keyField(`${entity}.${f.key}.7`), { max: f.max, text: Boolean(f.text) }, `${entity}.${f.key}`);
  }
  assert.deepEqual(keyField('menu.3'), { max: MENU_TR_MAX, text: false });
  assert.deepEqual(keyField('theme.t.1200.0'), { max: 1200, text: true });
  assert.deepEqual(keyField('theme.l.30.9'), { max: 30, text: false });
  for (const bad of ['item.glossary.1', 'item.name', 'orders.name.1', 'theme.t.0.1', `theme.t.${THEME_TR_MAX + 1}.1`, 'menu.x', 'page.published.1', '__proto__', 'item.name.1.2'])
    assert.equal(keyField(bad), null, bad);
});

// ---- the check of one translation ----------------------------------------------------------------------------------------------
test('a translation is cleaned as saved (one line — spaces collapsed); longer than its field — refused (too_long), never cut', () => {
  assert.deepEqual(checkTranslation('שם', 'A   name\n here', line), { ok: 'A name here' });
  assert.deepEqual(checkTranslation('שם', 'x'.repeat(81), { max: 80, text: false }), { reason: 'too_long' });
  assert.deepEqual(checkTranslation('שם', 'x'.repeat(80), { max: 80, text: false }), { ok: 'x'.repeat(80) });
  // counted in characters (an emoji is one), after the cleaning (collapsed spaces do not count)
  assert.deepEqual(checkTranslation('שם', `${'😀'.repeat(80)}`, { max: 80, text: false }), { ok: '😀'.repeat(80) });
  assert.deepEqual(checkTranslation('שם', `${'x'.repeat(40)}     ${'y'.repeat(39)}`, { max: 80, text: false }), { ok: `${'x'.repeat(40)} ${'y'.repeat(39)}` });
  assert.deepEqual(checkTranslation('שם', '   ', line), { reason: 'empty' });
  assert.deepEqual(checkTranslation('שם', 42, line), { reason: 'empty' });
  assert.deepEqual(checkTranslation('a\r\nb', 'A\r\nB', long), { ok: 'A\nB' });
});

test('links: the words are translated, the target never; a picture keeps its target, its alt is translated', () => {
  const src = 'לפרטים [צרו קשר](/pages/contact) או [באתר](https://shop.example.test/a?b=1).\n![כוס קפה](https://cdn.example.test/store-media/x-800.webp)';
  assert.ok('ok' in checkTranslation(src, 'Details: [contact us](/pages/contact) or [on the site](https://shop.example.test/a?b=1).\n![A coffee cup](https://cdn.example.test/store-media/x-800.webp)', long));
  assert.deepEqual(checkTranslation(src, 'Details: [contact us](/en/pages/contact) or [on the site](https://shop.example.test/a?b=1).\n![A coffee cup](https://cdn.example.test/store-media/x-800.webp)', long), { reason: 'url' });
  assert.deepEqual(checkTranslation(src, 'Details: contact us or [on the site](https://shop.example.test/a?b=1).\n![A coffee cup](https://cdn.example.test/store-media/x-800.webp)', long), { reason: 'url' });
  assert.deepEqual(checkTranslation(src, 'Details: [contact us](/pages/contact) or [on the site](https://shop.example.test/a?b=1).\n![A coffee cup](https://cdn.example.test/store-media/y-800.webp)', long), { reason: 'url' });
  // an extra link the source never had is a change too
  assert.deepEqual(checkTranslation('טקסט', 'Text [buy](https://evil.example.test)', long), { reason: 'url' });
});

test('bare URLs and emails stay exactly', () => {
  const src = 'כתבו ל-shop@example.test או היכנסו ל-https://example.test/help.';
  assert.ok('ok' in checkTranslation(src, 'Write to shop@example.test or visit https://example.test/help.', long));
  assert.deepEqual(checkTranslation(src, 'Write to us or visit https://example.test/help.', long), { reason: 'url' });
  assert.deepEqual(checkTranslation(src, 'Write to shop@example.test or visit https://example.test/en/help.', long), { reason: 'url' });
});

test('{business tokens} stay exactly — not dropped, not translated, not added', () => {
  const src = 'טלפון: {phone} · מייל: {email}';
  assert.ok('ok' in checkTranslation(src, 'Phone: {phone} · Email: {email}', line));
  assert.deepEqual(checkTranslation(src, 'Phone: {phone} · Email: {mail}', line), { reason: 'token' });
  assert.deepEqual(checkTranslation(src, 'Phone: {phone}', line), { reason: 'token' });
  assert.deepEqual(checkTranslation('בלי', 'Without {address}', line), { reason: 'token' });
});

test('::: blocks keep their lines and "a | b"; :::more / :::form may translate their title', () => {
  const src = '## מה מקבלים\n:::facts\nמחיר | החל מ-₪1,200\nמשך | שעה\n:::\n:::more שאלות נפוצות\n- כמה זמן?\n:::\n:::form פנייה';
  const ok = '## What you get\n:::facts\nPrice | from ₪1,200\nLength | an hour\n:::\n:::more Questions\n- How long?\n:::\n:::form Contact';
  assert.ok('ok' in checkTranslation(src, ok, long));
  assert.deepEqual(checkTranslation(src, ok.replace(':::facts', ':::faits'), long), { reason: 'block' });
  assert.deepEqual(checkTranslation(src, ok.replace('Price | from', 'Price: from'), long), { reason: 'block' });
  assert.deepEqual(checkTranslation(src, ok.replace(':::\n:::more', ':::more'), long), { reason: 'block' });
  assert.deepEqual(checkTranslation(src, ok.replace(':::form Contact', ''), long), { reason: 'block' });
  const cards = ':::cards\n![תמונה](https://cdn.example.test/a-400.webp)\n### כרטיס\nשורה\n[לפרטים](/pages/a)\n:::';
  assert.ok('ok' in checkTranslation(cards, ':::cards\n![Picture](https://cdn.example.test/a-400.webp)\n### Card\nA line\n[Details](/pages/a)\n:::', long));
});

test('headings and [placeholders] are kept', () => {
  assert.deepEqual(checkTranslation('## א\nטקסט\n## ב', '## A\nText\nB', long), { reason: 'heading' });
  assert.deepEqual(checkTranslation('## א\n### ב', '### A\n## B', long), { reason: 'heading' });
  const policy = 'מחזירים תוך [14 יום — לעדכן]. [לבדוק עם עורך דין לפני הפרסום — ואחרי הבדיקה למחוק את השורה הזו.]';
  assert.ok('ok' in checkTranslation(policy, 'Returns within [14 days — to update]. [Check with a lawyer before publishing — then delete this line.]', long));
  assert.deepEqual(checkTranslation(policy, 'Returns within 14 days.', long), { reason: 'placeholder' });
});

test('checkAnswer: only the asked keys, each checked; a key nobody asked for is dropped; a non-object answer fills nothing', () => {
  const asked = { 'item.name.0': 'כוס', 'item.description.1': 'ראו {email}', 'menu.2': 'חנות' };
  const r = checkAnswer(asked, { 'item.name.0': 'Mug', 'item.description.1': 'See us', 'menu.2': 'x'.repeat(90), 'item.name.9': 'Extra', 'store.name.5': 'Hack' });
  assert.deepEqual(r.translations, { 'item.name.0': 'Mug' });
  assert.deepEqual(r.rejected, { 'item.description.1': 'token', 'menu.2': 'too_long' });
  assert.deepEqual(checkAnswer({ 'menu.2': 'חנות' }, { 'menu.2': 'x'.repeat(MENU_TR_MAX) }).translations, { 'menu.2': 'x'.repeat(MENU_TR_MAX) });
  assert.deepEqual(checkAnswer(asked, ['Mug']).translations, {});
  assert.deepEqual(checkAnswer({ 'bad.key.1': 'x' }, { 'bad.key.1': 'y' }), { translations: {}, rejected: { 'bad.key.1': 'unknown' } });
});

// ---- the request -----------------------------------------------------------------------------------------------------------------
test('cleanAsk: en / ar only, a real source language, our keys only, within the sizes; the glossary cleaned', () => {
  const ok = cleanAsk({ lang: 'en', source: 'he', fields: { 'item.name.0': ' כוס ', 'item.seo_title.1': '' }, glossary: { ' צבע ': 'Color', ריק: '', ['x'.repeat(70)]: 'y' } });
  assert.ok(!('error' in ok));
  assert.deepEqual((ok as any).fields, { 'item.name.0': 'כוס' });
  assert.deepEqual((ok as any).glossary, { צבע: 'Color', ['x'.repeat(60)]: 'y' });
  assert.deepEqual(cleanAsk({ lang: 'he', source: 'en', fields: { 'item.name.0': 'x' } }), { error: 'bad_lang' });
  assert.deepEqual(cleanAsk({ lang: 'en', source: 'en', fields: { 'item.name.0': 'x' } }), { error: 'bad_source' });
  assert.deepEqual(cleanAsk({ lang: 'ar', source: 'fr', fields: { 'item.name.0': 'x' } }), { error: 'bad_source' });
  assert.deepEqual(cleanAsk({ lang: 'en', source: 'he', fields: { 'orders.total.0': 'x' } }), { error: 'bad_field' });
  assert.deepEqual(cleanAsk({ lang: 'en', source: 'he', fields: { 'item.name.0': 5 } }), { error: 'bad_field' });
  assert.deepEqual(cleanAsk({ lang: 'en', source: 'he', fields: {} }), { error: 'no_fields' });
  const many = Object.fromEntries(Array.from({ length: TRANSLATE_BATCH.fields + 1 }, (_, i) => [`menu.${i}`, 'חנות']));
  assert.deepEqual(cleanAsk({ lang: 'en', source: 'he', fields: many }), { error: 'too_many' });
  assert.deepEqual(cleanAsk({ lang: 'en', source: 'he', fields: { 'page.body.0': 'א'.repeat(TRANSLATE_BATCH.fieldMax + 1) } }), { error: 'too_long' });
  assert.ok(!('error' in cleanAsk({ lang: 'en', source: 'he', fields: { 'page.body.0': 'א'.repeat(TRANSLATE_BATCH.chars + 10) } })), 'one long field goes alone');
  assert.deepEqual(cleanAsk({ lang: 'en', source: 'he', fields: { 'page.body.0': 'א'.repeat(TRANSLATE_BATCH.chars), 'menu.1': 'חנות' } }), { error: 'too_many' });
});

// ---- the plan ----------------------------------------------------------------------------------------------------------------------
test('a unit asks only for fields with default-language text that are still empty in the language', () => {
  const u = entityUnit('item', 'item', 'item:1', 'כוס', { name: 'כוס', description: 'כוס חרס', seo_title: '', seo_description: 'כוס לקפה' },
    { en: { name: 'Mug', description: '  ' }, ar: { description: 'كوب' } }, 'en');
  assert.deepEqual(u.jobs.map((j) => j.key), ['item.description', 'item.seo_description']);
  assert.equal(u.filled, 1);
  const m = menuUnit('menu:main', 'תפריט', [{ label: 'חנות', t: { en: 'Shop' } }, { label: 'צרו קשר' }, { label: ' ' }], 'en');
  assert.deepEqual(m.jobs.map((j) => [j.path, j.source]), [['1', 'צרו קשר']]);
  assert.equal(m.filled, 1);
  const c = planCounts([u, m, entityUnit('page', 'policy', 'page:2', 'מדיניות', { title: 'החזרות', body: 'טקסט' }, {}, 'en')]);
  assert.deepEqual(c.item, { units: 1, fields: 2, filled: 1 });
  assert.deepEqual(c.policy, { units: 1, fields: 2, filled: 0 });
  assert.deepEqual(c.menu, { units: 1, fields: 1, filled: 1 });
  assert.deepEqual(translateTargets(['ar', 'en']), ['en', 'ar']);
  assert.deepEqual(translateTargets(['he']), []);
});

test('batches: in order, within fields and characters, each job numbered; a field too long is left out', () => {
  const jobs = (n: number, size: number, unit: string): Job[] => Array.from({ length: n }, (_, i) => ({ key: 'item.description', unit, kind: 'item', label: unit, path: `p${i}`, source: 'א'.repeat(size), max: 5000, text: true }));
  const units = [
    { id: 'a', kind: 'item' as const, label: 'a', jobs: jobs(30, 10, 'a'), filled: 0 },
    { id: 'b', kind: 'item' as const, label: 'b', jobs: [...jobs(1, TRANSLATE_BATCH.chars + 1, 'b'), ...jobs(1, TRANSLATE_BATCH.fieldMax + 1, 'b')], filled: 0 },
  ];
  const { batches, tooLong } = batchJobs(units);
  assert.equal(tooLong.length, 1);
  assert.deepEqual(batches.map((b) => b.length), [TRANSLATE_BATCH.fields, 30 - TRANSLATE_BATCH.fields, 1]);
  const keys = batches.flat().map((j) => j.key);
  assert.equal(new Set(keys).size, keys.length, 'unique keys');
  assert.equal(keys[0], 'item.description.0');
  for (const b of batches) assert.ok(b.length === 1 || b.reduce((s, j) => s + j.source.length, 0) <= TRANSLATE_BATCH.chars);
  for (const b of batches) assert.ok(!('error' in cleanAsk({ lang: 'en', source: 'he', fields: Object.fromEntries(b.map((j) => [j.key, j.source])) })), 'every batch is a valid request');
});

// ---- filling -----------------------------------------------------------------------------------------------------------------------
test('fillEntity fills only empty fields — never an existing (manual or earlier) translation', () => {
  const r = fillEntity('item', { en: { name: 'My mug' }, ar: { name: 'كوب' } }, 'en', { name: 'Mug', description: 'A clay mug', seo_title: '' });
  assert.deepEqual(r.filled, ['description']);
  assert.deepEqual(r.tr, { en: { name: 'My mug', description: 'A clay mug' }, ar: { name: 'كوب' } });
  const same = { en: { name: 'x' } };
  assert.equal(fillEntity('item', same, 'en', { name: 'y' }).tr, same, 'nothing filled → the same object');
});

test('a page is published in the language like the default one (only with a title and a body, only when the language was empty); a policy never', () => {
  assert.deepEqual(fillEntity('page', {}, 'en', { title: 'About', body: 'Text' }, true).tr, { en: { title: 'About', body: 'Text', published: true } });
  assert.deepEqual(fillEntity('page', {}, 'en', { title: 'About', body: 'Text' }, false).tr, { en: { title: 'About', body: 'Text' } });
  assert.deepEqual(fillEntity('page', {}, 'en', { title: 'About' }, true).tr, { en: { title: 'About' } }, 'no body — not published');
  // a policy: the caller passes false — and an earlier "published" of the language is kept as it was
  assert.deepEqual(fillEntity('page', { en: { title: 'Returns', body: 'Text', published: true } }, 'en', { seo_title: 'Returns' }, false).tr,
    { en: { title: 'Returns', body: 'Text', published: true, seo_title: 'Returns' } });
  // published already set in the language (by hand, true or false): kept as it is
  assert.deepEqual(fillEntity('page', { en: { published: false } }, 'en', { title: 'About', body: 'Text' }, true).tr,
    { en: { published: false, title: 'About', body: 'Text' } });
});

test('a page\'s publishing is decided in the plan: title and body in different requests still publish; a page started by hand never', () => {
  const base = { title: 'עלינו', body: 'טקסט', seo_title: '', seo_description: '' };
  // empty at plan time: every job of the page carries the flag
  const u = entityUnit('page', 'page', 'page:1', 'עלינו', base, {}, 'en');
  assert.ok(u.jobs.length === 2 && u.jobs.every((j) => j.publishIfEmpty === true));
  // request 1: the title only (not published yet — no body); request 2: the body → published
  const r1 = fillEntity('page', {}, 'en', { title: 'About' }, u.jobs.some((j) => j.publishIfEmpty));
  assert.deepEqual(r1.tr, { en: { title: 'About' } });
  const r2 = fillEntity('page', r1.tr, 'en', { body: 'Text' }, u.jobs.some((j) => j.publishIfEmpty));
  assert.deepEqual(r2.tr, { en: { title: 'About', body: 'Text', published: true } });
  // started by hand before the run (a title typed): no flag → the run fills it but never publishes it
  const typed = { en: { title: 'About us' } };
  const t = entityUnit('page', 'page', 'page:1', 'עלינו', base, typed, 'en');
  assert.ok(t.jobs.length === 1 && t.jobs.every((j) => !j.publishIfEmpty));
  assert.deepEqual(fillEntity('page', typed, 'en', { body: 'Text' }, t.jobs.some((j) => j.publishIfEmpty)).tr, { en: { title: 'About us', body: 'Text' } });
  // another language's text does not matter; a product / collection never gets the flag
  assert.ok(entityUnit('page', 'page', 'page:1', 'עלינו', base, { ar: { title: 'عنا' } }, 'en').jobs.every((j) => j.publishIfEmpty));
  assert.ok(entityUnit('item', 'item', 'item:1', 'x', { name: 'כוס' }, {}, 'en').jobs.every((j) => !j.publishIfEmpty));
});

test('fillMenu / fillEmpty: only links still empty and still with the same words', () => {
  const links = [{ label: 'חנות', href: '/products' }, { label: 'צרו קשר', href: '/contact', t: { en: 'Talk to us' } }, { label: 'בלוג', href: '/pages/blog' }];
  const r = fillMenu(links, 'en', { 0: 'Shop', 1: 'Contact', 2: 'Blog' }, { 0: 'חנות', 1: 'צרו קשר', 2: 'יומן' });
  assert.deepEqual(r.filled, ['0']);
  assert.deepEqual(r.links[0], { label: 'חנות', href: '/products', t: { en: 'Shop' } });
  assert.equal(r.links[1], links[1]);
  assert.equal(r.links[2], links[2], 'the words changed meanwhile — not filled');
  // with the targets of the plan: a link that now leads elsewhere is not filled
  const h = fillMenu(links, 'en', { 0: 'Shop', 2: 'Blog' }, { 0: 'חנות', 2: 'בלוג' }, { 0: '/collections/all', 2: '/pages/blog' });
  assert.deepEqual(h.filled, ['2']);
  assert.equal(h.links[0], links[0]);
  // the menu unit carries each link's target
  assert.deepEqual(menuUnit('menu:main', 'ת', [{ label: 'חנות', href: ' /products ' }], 'en').jobs[0].ref, '/products');
  assert.deepEqual(fillEmpty({ name: 'Typed', description: ' ' }, { name: 'AI', description: 'AI text', seo_title: 'AI seo' }), { name: 'Typed', description: 'AI text', seo_title: 'AI seo' });
});

test('the design: its shown texts, filled into the draft only where empty and unchanged; saved through savedSettings', () => {
  const d0 = draftOf('kit', {});
  const texts = themeTexts(d0, 'en');
  assert.ok(texts.length >= 3);
  const [a, b, c] = texts;
  // one already translated
  const d1 = fillTheme(d0, 'en', { [a.path]: 'Typed by hand' }, { [a.path]: a.source }).draft;
  const u = themeUnit('theme', themeTexts(d1, 'en'));
  assert.equal(u.filled, 1);
  assert.equal(u.jobs.length, texts.length - 1);
  const r = fillTheme(d1, 'en', { [a.path]: 'AI', [b.path]: 'B in English', [c.path]: 'C' }, { [a.path]: a.source, [b.path]: b.source, [c.path]: 'מילים אחרות' });
  assert.deepEqual(r.filled, [b.path]);
  assert.deepEqual(r.stale, [c.path]);
  const [, id, key] = JSON.parse(b.path);
  assert.equal(sectionTrValue(r.draft, 'en', id, key), 'B in English');
  const [, id0, key0] = JSON.parse(a.path);
  assert.equal(sectionTrValue(r.draft, 'en', id0, key0), 'Typed by hand');
  assert.ok(JSON.stringify(savedSettings(r.draft)).includes('B in English'));
  // a hidden section is not on the site — not in the plan
  const hidden = { ...d0, sections: d0.sections.map((s) => (s.id === id ? { ...s, hidden: true } : s)) };
  assert.ok(!themeTexts(hidden, 'en').some((t) => JSON.parse(t.path)[1] === id));
  assert.ok(themeTexts(hidden, 'en', { hidden: true }).some((t) => JSON.parse(t.path)[1] === id));
});

// ---- the run -----------------------------------------------------------------------------------------------------------------------
const job = (n: number, kind: Job['kind'] = 'item'): Job => ({ key: `item.name.${n}`, unit: `${kind}:${n}`, kind, label: `מוצר ${n}`, path: 'name', source: `שם ${n}`, max: 80, text: false });
const okAnswer = (b: readonly Job[]): AskAnswer => ({ ok: true, translations: Object.fromEntries(b.map((j) => [j.key, `Name ${j.key}`])), rejected: {} });
const saveAll = async (_b: readonly Job[], got: Record<string, string>) => ({ saved: got, failed: {} });

test('run: a failed request fails its fields and the rest go on; rejected fields carry their reason', async () => {
  const batches = [[job(0)], [job(1)], [job(2), job(3)]];
  const r = await runBatches(batches, async (b) => (b[0].key === 'item.name.1' ? { ok: false, code: 'ai_error', message: 'x' }
    : b[0].key === 'item.name.2' ? { ok: true, translations: { 'item.name.2': 'Two' }, rejected: { 'item.name.3': 'url' } } : okAnswer(b)), saveAll, { cancelled: () => false });
  assert.equal(r.stopped, null);
  assert.deepEqual(Object.keys(r.saved).sort(), ['item.name.0', 'item.name.2']);
  assert.match(r.failed['item.name.1'], /נכשל/);
  assert.match(r.failed['item.name.3'], /קישור/);
});

test('run: the quota stops it cleanly (nothing more is asked); what was saved stays', async () => {
  const asked: string[] = [];
  const r = await runBatches([[job(0)], [job(1)], [job(2)]], async (b) => { asked.push(b[0].key); return b[0].key === 'item.name.1' ? { ok: false, code: 'quota_exceeded', message: 'm' } : okAnswer(b); },
    saveAll, { cancelled: () => false });
  assert.deepEqual(asked, ['item.name.0', 'item.name.1']);
  assert.equal(r.stopped?.why, 'stop');
  assert.match(r.stopped!.message, /מכסת/);
  assert.deepEqual(Object.keys(r.saved), ['item.name.0']);
});

test('run: cancel stops before the next request; three failures in a row stop it; a save failure is a failure with its reason', async () => {
  let n = 0;
  const r = await runBatches([[job(0)], [job(1)], [job(2)]], async (b) => { n++; return okAnswer(b); }, saveAll, { cancelled: () => n >= 1 });
  assert.equal(n, 1);
  assert.equal(r.stopped?.why, 'cancel');
  const e = await runBatches([[job(0)], [job(1)], [job(2)], [job(3)]], async () => ({ ok: false, code: 'ai_error', message: 'x' }), saveAll, { cancelled: () => false });
  assert.equal(e.stopped?.why, 'errors');
  assert.equal(Object.keys(e.failed).length, 3);
  const s = await runBatches([[job(0)]], async (b) => okAnswer(b), async () => ({ saved: {}, failed: { 'item.name.0': 'לא נשמר — נסו שוב.' } }), { cancelled: () => false });
  assert.deepEqual(s.failed, { 'item.name.0': 'לא נשמר — נסו שוב.' });
  const t = await runBatches([[job(0)]], async () => { throw new Error('network'); }, saveAll, { cancelled: () => false });
  assert.ok(t.failed['item.name.0']);
});

test('run: three batches in a row where nothing could be saved stop it; one save between resets the count', async () => {
  const none = async (b: readonly Job[]) => ({ saved: {}, failed: Object.fromEntries(b.map((j) => [j.key, 'לא נשמר'])) });
  const asked: string[] = [];
  const r = await runBatches([[job(0)], [job(1)], [job(2)], [job(3)]], async (b) => { asked.push(b[0].key); return okAnswer(b); }, none, { cancelled: () => false });
  assert.deepEqual(asked, ['item.name.0', 'item.name.1', 'item.name.2'], 'the fourth is never asked (no quota spent on it)');
  assert.equal(r.stopped?.why, 'errors');
  assert.match(r.stopped!.message, /לשמור/);
  let n = 0;
  const some = async (b: readonly Job[], got: Record<string, string>) => (++n === 3 ? { saved: got, failed: {} } : none(b));
  const k = await runBatches([[job(0)], [job(1)], [job(2)], [job(3)], [job(4)]], async (b) => okAnswer(b), some, { cancelled: () => false });
  assert.equal(k.stopped, null);
  assert.deepEqual(Object.keys(k.saved), ['item.name.2']);
});

test('run: fields skipped as filled / changed / gone meanwhile are not save errors — they never stop the run', async () => {
  const skipAll = async (b: readonly Job[]) => ({ saved: {}, failed: Object.fromEntries(b.map((j) => [j.key, 'השדה מולא בינתיים'])), skipped: b.map((j) => j.key) });
  const asked: string[] = [];
  const r = await runBatches([[job(0)], [job(1)], [job(2)], [job(3)], [job(4)]], async (b) => { asked.push(b[0].key); return okAnswer(b); }, skipAll, { cancelled: () => false });
  assert.equal(r.stopped, null);
  assert.equal(asked.length, 5);
  // skips between real errors neither count nor reset: error, skip, error, skip, error → stopped at the third error
  let n = 0;
  const mixed = async (b: readonly Job[]) => (n++ % 2 ? skipAll(b) : { saved: {}, failed: Object.fromEntries(b.map((j) => [j.key, 'לא נשמר'])) });
  const m = await runBatches([[job(0)], [job(1)], [job(2)], [job(3)], [job(4)], [job(5)]], async (b) => okAnswer(b), mixed, { cancelled: () => false });
  assert.equal(m.stopped?.why, 'errors');
  assert.equal(n, 5);
});

test('run: an answer cut by the output budget fails its fields as too long — the run goes on and it does not count toward the stop', async () => {
  const r = await runBatches([[job(0)], [job(1)], [job(2)], [job(3)]], async (b) => (b[0].key === 'item.name.3' ? okAnswer(b) : { ok: false, code: 'answer_too_long', message: 'x' }),
    saveAll, { cancelled: () => false });
  assert.equal(r.stopped, null);
  assert.match(r.failed['item.name.0'], /ארוך מדי/);
  assert.deepEqual(Object.keys(r.saved), ['item.name.3']);
  assert.equal(TRANSLATE_BATCH.fieldMax, 6000, 'one field fits an 8000-token answer');
});

test('summary: per kind — saved, already filled (skipped), failed with reasons (too long included)', () => {
  const units = [{ id: 'item:0', kind: 'item' as const, label: 'מוצר 0', jobs: [job(0)], filled: 2 }, { id: 'page:1', kind: 'policy' as const, label: 'החזרות', jobs: [job(1, 'policy')], filled: 0 }];
  const long: Job = { ...job(9, 'page'), label: 'עמוד ארוך' };
  const s = summarize(units, [[job(0), job(1, 'policy')]], [long], { saved: { 'item.name.0': 'x' }, failed: { 'item.name.1': 'סיבה' }, stopped: null }, () => 'שם');
  assert.deepEqual(s.map((x) => [x.kind, x.saved, x.skipped, x.failed.length]), [['item', 1, 2, 0], ['page', 0, 0, 1], ['policy', 0, 0, 1]]);
  assert.match(s[1].failed[0].reason, /ידנית/);
  assert.deepEqual(s[2].failed[0], { label: 'מוצר 1 — שם', reason: 'סיבה' });
});
