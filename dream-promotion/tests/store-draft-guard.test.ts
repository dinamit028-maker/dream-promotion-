/**
 * 2.133.0 — a design screen does not overwrite a theme draft that changed somewhere else (another tab, a SQL script):
 * the screen's base (draft id + content, or the site's version when there is no draft), the check before every write,
 * and the base after the screen's own save / publish, so the usual autosaves keep going.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { afterPublish, afterSave, baseOf, canonical, draftChanged, draftPrint, DRAFT_CONFLICT_HE } from '../src/features/store/draft-guard';
import { canonical as kitsCanonical } from '../src/features/store/kits';

const pub = { id: 'p1', status: 'published', template: 'kit', settings: { colors: { primary: '#111' } } };
const old = { id: 'a0', status: 'archived', template: 'kit', settings: {} };
const draft = { id: 'd1', status: 'draft', template: 'kit', settings: { colors: { primary: '#222', accent: '#333' }, sections: [{ id: 'hero' }] } };

test('canonical: the same content in another key order is the same text; arrays keep their order', () => {
  assert.equal(canonical({ b: 1, a: { d: [1, 2], c: null } }), canonical({ a: { c: null, d: [1, 2] }, b: 1 }));
  assert.notEqual(canonical([1, 2]), canonical([2, 1]));
  assert.equal(canonical(undefined), 'null');
  assert.equal(kitsCanonical, canonical, 'kits.ts uses the same function');
});

test('baseOf: the draft (id + content) and the site version; no draft → null', () => {
  const b = baseOf([draft, pub, old]);
  assert.deepEqual(b, { draftId: 'd1', draft: draftPrint(draft), publishedId: 'p1' });
  assert.deepEqual(baseOf([pub, old]), { draftId: null, draft: null, publishedId: 'p1' });
  assert.deepEqual(baseOf([]), { draftId: null, draft: null, publishedId: null });
});

test('draftChanged: nothing changed (jsonb may come back in another key order) → no conflict', () => {
  const reordered = { ...draft, settings: { sections: [{ id: 'hero' }], colors: { accent: '#333', primary: '#222' } } };
  assert.equal(draftChanged(baseOf([draft, pub]), baseOf([reordered, pub])), false);
  assert.equal(draftChanged(baseOf([pub]), baseOf([pub, old])), false);
});

test('draftChanged: the draft content changed somewhere else → conflict', () => {
  const changed = { ...draft, settings: { ...draft.settings, colors: { primary: '#999', accent: '#333' } } };
  assert.equal(draftChanged(baseOf([draft, pub]), baseOf([changed, pub])), true);
  // the template alone (a kit applied in another tab)
  assert.equal(draftChanged(baseOf([draft, pub]), baseOf([{ ...draft, template: 'bags' }, pub])), true);
});

test('draftChanged: another draft row, a draft that went away, a draft that appeared → conflict', () => {
  assert.equal(draftChanged(baseOf([draft, pub]), baseOf([{ ...draft, id: 'd2' }, pub])), true);
  assert.equal(draftChanged(baseOf([draft, pub]), baseOf([{ ...draft, status: 'published' }])), true);
  // the screen started from the site's version; a script created a draft meanwhile
  assert.equal(draftChanged(baseOf([pub]), baseOf([draft, pub])), true);
  assert.equal(draftChanged(baseOf([]), baseOf([draft])), true);
});

test('draftChanged: no draft, but another version went on the site meanwhile → conflict; with a draft, only the draft counts', () => {
  assert.equal(draftChanged(baseOf([pub]), baseOf([{ ...old, status: 'published' }, { ...pub, status: 'archived' }])), true);
  assert.equal(draftChanged(baseOf([draft, pub]), baseOf([draft, { ...old, status: 'published' }])), false);
});

test('afterSave: the screen\'s own saves are the new base — repeated autosaves are not a conflict', () => {
  let base = baseOf([pub]);
  // first save inserts the draft
  const saved1 = { ...draft, settings: { colors: { primary: '#444' } } };
  base = afterSave(base, saved1);
  assert.equal(draftChanged(base, baseOf([saved1, pub])), false);
  // second autosave updates it
  const saved2 = { ...saved1, settings: { colors: { primary: '#555' } } };
  base = afterSave(base, saved2);
  assert.equal(draftChanged(base, baseOf([saved2, pub])), false);
  // and a change from somewhere else after it is still caught
  assert.equal(draftChanged(base, baseOf([{ ...saved2, settings: { colors: { primary: '#000' } } }, pub])), true);
});

test('afterPublish: publishing the draft leaves no draft; an older version keeps the draft', () => {
  const base = baseOf([draft, pub]);
  const published = afterPublish(base, 'd1');
  assert.deepEqual(published, { draftId: null, draft: null, publishedId: 'd1' });
  assert.equal(draftChanged(published, baseOf([{ ...draft, status: 'published' }, { ...pub, status: 'archived' }])), false);
  const back = afterPublish(base, 'a0');
  assert.deepEqual(back, { ...base, publishedId: 'a0' });
  assert.equal(draftChanged(back, baseOf([draft, { ...old, status: 'published' }])), false);
});

test('the message, and every theme write of the design screens goes through the guarded writers', () => {
  assert.equal(DRAFT_CONFLICT_HE, 'העיצוב השתנה ממקום אחר מאז שהדף נפתח. רעננו את הדף כדי לא לדרוס את השינויים.');
  for (const f of ['StoreDesign.tsx', 'StoreVisual.tsx']) {
    const src = readFileSync(new URL(`../src/features/store/${f}`, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\b(saveDraft|publishVersion)\(/, `${f}: no unguarded write`);
    assert.match(src, /saveDraftGuarded\(/);
    assert.match(src, /publishGuarded\(/);
    assert.match(src, /DraftConflict/);
  }
  const kits = readFileSync(new URL('../src/features/store/StoreKits.tsx', import.meta.url), 'utf8');
  assert.match(kits, /applyKitGuarded\(bundle\.store!\.id/);
});
