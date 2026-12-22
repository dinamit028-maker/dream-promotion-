import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Lead } from '../src/types';
import {
  LEAD_TAG, NONE, OUTCOMES, buildBoard, formAnswers, isRealLead, outcomeIsCurrent, outcomeKeepsStage, readQuery, sections, showClientFile, stageGroupOf, total, waitingFor, writeQuery,
} from '../src/features/crm/lead-board';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const H = 3_600_000, D = 24 * H;
let n = 0;
const lead = (p: Partial<Lead>): Lead => ({
  id: `l${++n}`, name: `ליד ${n}`, phone: '0501234567', source: 'Meta · טופס', date: '2026-12-22', status: 'חדש',
  externalSource: 'meta_lead_ads', createdAt: new Date(NOW - H).toISOString(), ...p,
});

test('2.150 leads screen: only real leads — Meta forms, the site, and leads added by hand', () => {
  assert.equal(isRealLead({ externalSource: 'meta_lead_ads' }), true);
  assert.equal(isRealLead({ externalSource: 'site' }), true);
  assert.equal(isRealLead({ externalSource: 'meta_social' }), false);
  assert.equal(isRealLead({ externalSource: '' }), false);
  assert.equal(isRealLead({ externalSource: '', tags: [LEAD_TAG] }), true);
  // an existing contact that filled a form: routed by a rule on the server (its person got the WhatsApp)
  assert.equal(isRealLead({ externalSource: '', routedAt: '2026-12-22T10:00:00Z', routedBy: 'טופס: לייזר נשים' }), true);
  assert.equal(isRealLead({ externalSource: 'meta_social', routedAt: '2026-12-22T10:00:00Z', routedBy: 'טופס: לייזר נשים' }), true);
  // moved to someone by the owner only (routed_at, no rule) — still not a lead
  assert.equal(isRealLead({ externalSource: '', routedAt: '2026-12-22T10:00:00Z', routedBy: '' }), false);
});

test('2.150 stages: the statuses map to five stages', () => {
  assert.equal(stageGroupOf('חדש'), 'waiting');
  assert.equal(stageGroupOf('פנייה'), 'waiting');
  assert.equal(stageGroupOf('נוצר קשר'), 'talked');
  assert.equal(stageGroupOf('מעוניין'), 'talked');
  assert.equal(stageGroupOf('נקבע תור'), 'booked');
  assert.equal(stageGroupOf('נסגר'), 'customers');
  assert.equal(stageGroupOf('לא רלוונטי'), 'irrelevant');
});

test('2.150 board: the counts and the lists come from the same rows and always add up', () => {
  const A = 'dep-a', B = 'dep-b', GONE = 'dep-gone';
  const rows = [
    lead({ departmentId: A }), lead({ departmentId: A, status: 'נוצר קשר' }), lead({ departmentId: B }),
    lead({ departmentId: null }), lead({ departmentId: GONE, status: 'נסגר' }),
    lead({ departmentId: A, externalSource: 'meta_social', status: 'פנייה' }), // a comment — not on this screen
    lead({ departmentId: null, externalSource: '', status: 'נקבע תור' }), // a person from the calendar — not here
  ];
  const active = new Set([A, B]);
  const all = buildBoard(rows, active, 'all', 'waiting', () => true);
  assert.equal(all.leads.length, 5);
  // every lead in exactly one department (or "לא משויך"): the sum is the total
  const sum = [...all.byDept.values()].reduce((a, c) => a + total(c), 0);
  assert.equal(sum, all.leads.length);
  assert.equal(total(all.byDept.get(NONE)), 2); // no department + a department that is gone
  assert.equal(all.byDept.get(A)?.waiting, 1);
  assert.equal(all.stageCounts.waiting, 3);
  assert.equal(all.stageCounts.talked, 1);
  assert.equal(all.stageCounts.customers, 1);
  assert.equal([...all.columns.values()].flat().length, all.stageCounts.waiting);

  const onlyA = buildBoard(rows, active, A, 'waiting', () => true);
  assert.deepEqual(onlyA.stageCounts, { waiting: 1, talked: 1, booked: 0, customers: 0, irrelevant: 0 });
  assert.deepEqual([...onlyA.columns.keys()], [A]);
  // the department cards keep the counts of every department, whatever is chosen
  assert.equal(total(onlyA.byDept.get(B)), 1);

  const search = buildBoard(rows, active, 'all', 'waiting', (l) => l.departmentId === B);
  assert.equal(search.leads.length, 1);
  assert.equal(search.stageCounts.waiting, 1);
});

test('2.150 waiting: due reminders first, the new ones newest first, then the longest wait first', () => {
  const fresh1 = lead({ createdAt: new Date(NOW - 2 * H).toISOString() });
  const fresh2 = lead({ createdAt: new Date(NOW - 30 * H).toISOString() });
  const old1 = lead({ createdAt: new Date(NOW - 10 * D).toISOString() });
  const old2 = lead({ createdAt: new Date(NOW - 4 * D).toISOString() });
  const dueOne = lead({ createdAt: new Date(NOW - 6 * D).toISOString(), nextFollowup: new Date(NOW - H).toISOString() });
  const s = sections([old2, fresh2, dueOne, old1, fresh1], 'waiting', NOW);
  assert.deepEqual(s.due.map((l) => l.id), [dueOne.id]);
  assert.deepEqual(s.fresh.map((l) => l.id), [fresh1.id, fresh2.id]);
  assert.deepEqual(s.older.map((l) => l.id), [old1.id, old2.id]);
  // another stage: due first, then the newest
  const t = sections([old1, fresh1, dueOne], 'talked', NOW);
  assert.deepEqual(t.due.map((l) => l.id), [dueOne.id]);
  assert.deepEqual(t.rest.map((l) => l.id), [fresh1.id, old1.id]);
});

test('2.150 how long a lead has waited — in words', () => {
  assert.equal(waitingFor({ createdAt: new Date(NOW - 30_000).toISOString(), date: '' }, NOW), 'עכשיו');
  assert.equal(waitingFor({ createdAt: new Date(NOW - 25 * 60_000).toISOString(), date: '' }, NOW), '25 דק׳');
  assert.equal(waitingFor({ createdAt: new Date(NOW - 2 * H).toISOString(), date: '' }, NOW), 'שעתיים');
  assert.equal(waitingFor({ createdAt: new Date(NOW - 5 * H).toISOString(), date: '' }, NOW), '5 שעות');
  assert.equal(waitingFor({ createdAt: new Date(NOW - 26 * H).toISOString(), date: '' }, NOW), 'יום');
  assert.equal(waitingFor({ createdAt: new Date(NOW - 9 * D).toISOString(), date: '' }, NOW), '9 ימים');
  assert.equal(waitingFor({ createdAt: '', date: '' }, NOW), '');
});

test('2.150 the form answers on the card: "question: answer" lines, short', () => {
  const notes = 'איזה_אזור_מעניין_אותך?: גב\nלא שורה\nמתי נוח: ערב\nעוד: שלישי';
  assert.deepEqual(formAnswers(notes, 2), [{ q: 'איזה אזור מעניין אותך?', a: 'גב' }, { q: 'מתי נוח', a: 'ערב' }]);
  assert.deepEqual(formAnswers(''), []);
  assert.equal(formAnswers(`ש: ${'א'.repeat(200)}`)[0].a.length, 80);
});

test('2.150 the choice lives in the address — a refresh keeps it, a bad value falls back', () => {
  assert.deepEqual(readQuery(''), { dept: 'all', stage: 'waiting', q: '' });
  assert.deepEqual(readQuery('?dept=abc&stage=booked&q=%D7%93%D7%A0%D7%94'), { dept: 'abc', stage: 'booked', q: 'דנה' });
  assert.equal(readQuery('?stage=nope').stage, 'waiting');
  const v = { dept: 'abc', stage: 'talked' as const, q: 'דנה' };
  assert.deepEqual(readQuery(writeQuery(v)), v);
  assert.equal(writeQuery({ dept: 'all', stage: 'waiting', q: '' }), '');
});

test('2.151: "מה קרה בשיחה" — where each answer moves the lead; "לא ענתה" stays in ממתינים', () => {
  const by = Object.fromEntries(OUTCOMES.map((o) => [o.id, o]));
  assert.deepEqual(OUTCOMES.map((o) => o.id), ['talked', 'no_answer', 'booked', 'irrelevant']);
  assert.equal(stageGroupOf(by.talked.status!), 'talked');
  assert.equal(stageGroupOf(by.booked.status!), 'booked');
  assert.equal(stageGroupOf(by.irrelevant.status!), 'irrelevant');
  assert.equal(by.no_answer.status, null);
  assert.equal(by.no_answer.kind, 'note');
  // a lead with an appointment: only "נקבע תור" is shown as chosen; "דיברנו" is logged and keeps the stage
  assert.deepEqual(OUTCOMES.filter((o) => outcomeIsCurrent(o, 'נקבע תור')).map((o) => o.id), ['booked']);
  assert.equal(outcomeKeepsStage(by.talked, 'נקבע תור'), true);
  assert.equal(outcomeKeepsStage(by.talked, 'חדש'), false);
  assert.equal(outcomeIsCurrent(by.booked, 'נוצר קשר'), false);
  for (const s of ['חדש', 'פנייה'] as const) assert.equal(outcomeIsCurrent(by.no_answer, s), false);
  assert.equal(outcomeIsCurrent(by.talked, 'נוצר קשר'), true);
  assert.equal(outcomeIsCurrent(by.talked, 'חדש'), false);
});

test('2.151: money, treatments and photos — a customer, or a value already there', () => {
  assert.equal(showClientFile({ status: 'חדש', value: 0 }), false);
  assert.equal(showClientFile({ status: 'נקבע תור', value: undefined as unknown as number }), false);
  assert.equal(showClientFile({ status: 'נסגר', value: 0 }), true);
  assert.equal(showClientFile({ status: 'חדש', value: 350 }), true);
});
