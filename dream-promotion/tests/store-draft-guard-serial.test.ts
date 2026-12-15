/**
 * 2.133.0 review fix — the design screens' own saves are never a "conflict":
 *  - saves go one at a time (serialQueue): an autosave that starts while the previous save is still in flight waits for it,
 *    then reads the base it left — before, it read the old base, met its own earlier save in the draft and locked the owner out;
 *  - the base only moves forward, whatever order the answers come back in;
 *  - a draft that is exactly what the screen last wrote or is writing (a save whose answer was lost) is not a conflict
 *    (draftConflict with `own`), and that row becomes the base; anything else written elsewhere still is.
 * Pure: an in-memory draft table with a delay per request stands in for the database; the guard is the one of data.ts
 * (read the base, draftConflict, write, afterSave).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { afterSave, baseOf, draftConflict, draftPrint, serialQueue, type DraftBase, type VersionLike } from '../src/features/store/draft-guard';

const tick = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

/** a draft table: reads and writes each take `delay(kind)` ms */
function db(rows: VersionLike[], delay: (kind: 'read' | 'write', n: number) => number = () => 1) {
  let n = 0;
  return {
    rows,
    async read(): Promise<DraftBase> { await tick(delay('read', n++)); return baseOf(rows); },
    async write(id: string | null, settings: Record<string, unknown>): Promise<VersionLike> {
      const k = n++;
      // the row is written at once; the answer comes back after the delay (answers may come back in another order)
      let row = id ? rows.find((r) => r.id === id)! : null;
      if (row) row.settings = settings;
      else { row = { id: `d${rows.length + 1}`, status: 'draft', template: 'kit', settings }; rows.push(row); }
      const copy = { ...row };
      await tick(delay('write', k));
      return copy;
    },
  };
}
type DB = ReturnType<typeof db>;

/** the guarded save of data.ts (saveDraftGuarded) */
async function guardedSave(t: DB, settings: Record<string, unknown>, base: DraftBase, own: readonly string[] = []) {
  const now = await t.read();
  const c = draftConflict(base, now, own);
  if (c.conflict) return { ok: false as const };
  const saved = await t.write(c.base.draftId, settings);
  return { ok: true as const, base: afterSave(c.base, saved) };
}

/** the screen: as StoreVisual does it now (queue + the content of saves with no answer yet) */
function screen(t: DB, serial: boolean) {
  const run = serial ? serialQueue() : <T>(job: () => Promise<T>) => job();
  let base = baseOf(t.rows);
  let unanswered: string[] = [];
  return {
    get base() { return base; },
    save: (settings: Record<string, unknown>) => run(async () => {
      const print = draftPrint({ template: 'kit', settings });
      const own = serial ? unanswered : [];
      if (serial) unanswered = [...own.filter((x) => x !== print), print].slice(-5);
      const r = await guardedSave(t, settings, base, own);
      if (r.ok) { base = r.base; unanswered = []; }
      return r.ok;
    }),
  };
}

const start = (): VersionLike[] => [{ id: 'p', status: 'published', template: 'kit', settings: { a: 0 } }, { id: 'd1', status: 'draft', template: 'kit', settings: { a: 1 } }];

test('the bug, without the queue: a second save while the first is in flight meets the first as "a conflict"', async () => {
  const t = db(start(), (kind) => (kind === 'write' ? 30 : 1));
  const s = screen(t, false);
  const [one, two] = await Promise.all([s.save({ a: 2 }), (async () => { await tick(10); return s.save({ a: 3 }); })()]);
  assert.equal(one, true);
  assert.equal(two, false, 'the old behaviour: locked out by its own autosave');
});

test('two overlapping saves through the queue: both go through, in order, and the base ends at the second', async () => {
  const t = db(start(), (kind) => (kind === 'write' ? 30 : 1));
  const s = screen(t, true);
  const [one, two] = await Promise.all([s.save({ a: 2 }), (async () => { await tick(10); return s.save({ a: 3 }); })()]);
  assert.deepEqual([one, two], [true, true]);
  assert.deepEqual(t.rows.find((r) => r.id === 'd1')!.settings, { a: 3 });
  assert.equal(s.base.draft, draftPrint({ template: 'kit', settings: { a: 3 } }));
  assert.equal(t.rows.filter((r) => r.status === 'draft').length, 1, 'no second draft');
});

test('answers that would come back in the other order: the queue keeps the base moving forward only', async () => {
  // the first write answers slowly, the second quickly — without the queue the first answer would land last
  const t = db(start(), (kind, n) => (kind === 'write' ? (n < 2 ? 40 : 2) : 1));
  const s = screen(t, true);
  const results = await Promise.all([s.save({ a: 2 }), s.save({ a: 3 }), s.save({ a: 4 })]);
  assert.deepEqual(results, [true, true, true]);
  assert.equal(s.base.draft, draftPrint({ template: 'kit', settings: { a: 4 } }));
  assert.equal(await s.save({ a: 5 }), true, 'and the next autosave is no conflict either');
});

test('no draft yet: overlapping first saves create one draft, not a conflict or a second one', async () => {
  const t = db([{ id: 'p', status: 'published', template: 'kit', settings: {} }], (kind) => (kind === 'write' ? 20 : 1));
  const s = screen(t, true);
  assert.deepEqual(await Promise.all([s.save({ a: 1 }), s.save({ a: 2 })]), [true, true]);
  assert.equal(t.rows.filter((r) => r.status === 'draft').length, 1);
  assert.equal(s.base.draftId, 'd2');
});

test('draftConflict: the draft is exactly what this screen wrote (answer lost) → not a conflict, that row is the base', () => {
  const base = baseOf(start());
  const mine = draftPrint({ template: 'kit', settings: { a: 9 } });
  const now = baseOf([start()[0], { id: 'd1', status: 'draft', template: 'kit', settings: { a: 9 } }]);
  assert.deepEqual(draftConflict(base, now, [mine]), { conflict: false, base: now });
  // a first draft this screen created, whose answer was lost
  const noDraft = baseOf([start()[0]]);
  const created = baseOf([start()[0], { id: 'dx', status: 'draft', template: 'kit', settings: { a: 9 } }]);
  assert.deepEqual(draftConflict(noDraft, created, [mine]), { conflict: false, base: created });
});

test('draftConflict: anything else is still a conflict — other content, a draft that went away, nothing of ours', () => {
  const base = baseOf(start());
  const mine = draftPrint({ template: 'kit', settings: { a: 9 } });
  const other = baseOf([start()[0], { id: 'd1', status: 'draft', template: 'kit', settings: { a: 7 } }]);
  assert.equal(draftConflict(base, other, [mine]).conflict, true);
  assert.equal(draftConflict(base, other).conflict, true);
  assert.equal(draftConflict(base, baseOf([start()[0]]), [mine]).conflict, true, 'the draft was published / removed elsewhere');
  assert.deepEqual(draftConflict(base, baseOf(start()), []), { conflict: false, base });
});

test('serialQueue: a job that fails does not stop the next one', async () => {
  const run = serialQueue();
  const order: string[] = [];
  const a = run(async () => { await tick(10); order.push('a'); throw new Error('x'); });
  const b = run(async () => { order.push('b'); return 2; });
  await assert.rejects(a);
  assert.equal(await b, 2);
  assert.deepEqual(order, ['a', 'b']);
});
