/**
 * 2.160.0 — "סידור השירותים" (the owner's decisions, 26.12.2026; migration 20261227009500):
 *   a service may have no length ("ללא משך") — the length field, how it is shown, and the public booking page that never
 *   offers or books it; "כבר יש שירות דומה" — the names compared (similarService); a delete that removed nothing is said.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { israelParts } from '../src/lib/il-time';
import { normName, similarService } from '../src/features/booking/service-names';
import { BAD_LENGTH, NO_LENGTH, lengthFieldValue, lengthInput, serviceLength, shownLength } from '../src/features/booking/appt-times';
import { hasLength } from '../src/lib/server/booking';
import { bookingError } from '../src/features/booking/booking.service';

const svc = (id: string, name: string, active = true) => ({ id, name, active });

test('normName: trim, one space, case, niqqud and punctuation ignored', () => {
  assert.equal(normName('  לייזר   —  גב  '), 'לייזר גב');
  assert.equal(normName('לֵייזֶר גַּב'), 'לייזר גב', 'niqqud and dagesh');
  assert.equal(normName('Laser-Face!'), 'laser face');
  assert.equal(normName('ת"ז / בדיקה (מלאה).'), 'ת ז בדיקה מלאה');
  assert.equal(normName('מיקרו״בליידינג'), 'מיקרו בליידינג', 'gershayim');
  assert.equal(normName(''), '');
  assert.equal(normName('  — . '), '');
});

test('similarService: the same name, normalized', () => {
  const list = [svc('a', 'לייזר — גב'), svc('b', 'מיקרובליידינג')];
  assert.equal(similarService('לייזר גב', list)?.id, 'a');
  assert.equal(similarService('  לייזר-גב ', list)?.id, 'a', 'a hyphen, spaces');
  assert.equal(similarService('לייזרגב', list)?.id, 'a', 'without the space');
  assert.equal(similarService('לֵייזֶר גַּב', list)?.id, 'a', 'with niqqud');
  assert.equal(similarService('MICRO', [svc('m', 'micro')])?.id, 'm', 'case');
});

test('similarService: one contains the other', () => {
  const list = [svc('a', 'לייזר גב'), svc('b', 'טיפול פנים')];
  assert.equal(similarService('לייזר גב מלא', list)?.id, 'a', 'the new one contains an existing one');
  assert.equal(similarService('פנים', list)?.id, 'b', 'an existing one contains the new one');
  assert.equal(similarService('גב', list), null, 'too short to be "contained" (under 3 letters)');
  assert.equal(similarService('גב', [svc('g', 'גב')])?.id, 'g', 'but the very same short name is');
});

test('similarService: nothing similar, empty, the service itself, the best match', () => {
  const list = [svc('a', 'לייזר — ידיים'), svc('b', 'לייזר — פנים'), svc('c', 'מיצוק', false)];
  assert.equal(similarService('לייזר — גב', list), null, 'another laser is not "similar"');
  assert.equal(similarService('', list), null);
  assert.equal(similarService('  ', list), null);
  assert.equal(similarService('לייזר פנים', list, 'b'), null, 'renaming a service — never itself');
  assert.equal(similarService('מיצוק', list)?.id, 'c', 'a hidden one counts too');
  // the same name before a containing one, a shown one before a hidden one
  const two = [svc('x', 'לייזר גב מלא'), svc('y', 'לייזר גב')];
  assert.equal(similarService('לייזר גב', two)?.id, 'y', 'the same name wins');
  const hidden = [svc('h', 'קרבון', false), svc('s', 'קרבון')];
  assert.equal(similarService('קרבון', hidden)?.id, 's', 'the shown one wins');
});

test('the length field: empty = no length; else 5..480', () => {
  assert.deepEqual(lengthInput(''), { minutes: null, problem: null });
  assert.deepEqual(lengthInput('   '), { minutes: null, problem: null });
  assert.deepEqual(lengthInput('45'), { minutes: 45, problem: null });
  assert.equal(lengthInput('3').problem, 'משך של 5 עד 480 דקות.');
  assert.equal(lengthInput('500').problem, 'משך של 5 עד 480 דקות.');
  assert.equal(lengthInput('7.5').problem, 'משך של 5 עד 480 דקות.');
  assert.equal(lengthInput('abc').problem, 'משך של 5 עד 480 דקות.');
  // a number field with text it cannot read ("45 דק" — validity.badInput, its value '') is never "ללא משך"
  assert.equal(lengthFieldValue({ value: '', validity: { badInput: true } }), BAD_LENGTH);
  assert.equal(lengthFieldValue({ value: '', validity: { badInput: false } }), '', 'really empty — no length');
  assert.equal(lengthFieldValue({ value: '45' }), '45');
  assert.equal(lengthInput(BAD_LENGTH).problem, 'משך של 5 עד 480 דקות.');
  assert.equal(shownLength(BAD_LENGTH), '', 'shown as the browser has it');
  assert.equal(shownLength('45'), '45');
  assert.equal(serviceLength(null), NO_LENGTH);
  assert.equal(serviceLength(undefined), 'ללא משך');
  assert.equal(serviceLength(45), '45 דק׳');
});

test('hasLength: what the public page may book', () => {
  for (const m of [5, 30, 480, '45']) assert.equal(hasLength(m), true, String(m));
  for (const m of [null, undefined, '', 0, 4, 481, 7.5, 'x']) assert.equal(hasLength(m), false, String(m));
});

test('the messages: a delete that removed nothing, a length before migration 9500', () => {
  assert.equal(bookingError(new Error('service_not_deleted')), 'השירות לא נמחק — רק בעלי העסק יכולים למחוק שירות. אפשר להסתיר אותו.');
  assert.match(bookingError({ code: '23502', message: 'null value in column "minutes" of relation "booking_services" violates not-null constraint' }), /20261227009500/);
  assert.match(bookingError({ code: '22023', message: 'service_no_length' }), /אין משך/);
  assert.equal(bookingError({ message: 'something else' }), 'משהו השתבש. נסו שוב.');
});

// ---- the public booking page: a service with no length is never offered, and never booked ---------------------------------------
const OWNER = 'owner-1';
const tables: Record<string, any[]> = {
  booking_settings: [{ user_id: OWNER, slug: 'sagaboot', enabled: true, title: 'SaGabot', address: '', phone: '', message: '',
    slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30, closed_dates: [],
    hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [['09:00', '19:00']]])) }],
  booking_services: [
    { id: 'svc-len', user_id: OWNER, name: 'לייזר פנים', minutes: 45, price: 250, active: true, sort: 0 },
    { id: 'svc-free', user_id: OWNER, name: 'ייעוץ', minutes: null, price: null, active: true, sort: 1 },
    // its length is cleared by the owner between the page's read and the insert — the database refuses (9500, 22023)
    { id: 'svc-race', user_id: OWNER, name: 'מדידה', minutes: 30, price: null, active: true, sort: 2 },
    // taken by another booking a moment before the insert (23P01 — the exclusion constraint)
    { id: 'svc-clash', user_id: OWNER, name: 'שיחה', minutes: 30, price: null, active: true, sort: 3 },
  ],
  appointments: [], leads: [], lead_activities: [],
};
const raced = (t: string, r: any) => t !== 'appointments' ? null
  : r.service_id === 'svc-race' && r.source === 'public' ? { code: '22023', message: 'service_no_length' }
  : r.service_id === 'svc-clash' ? { code: '23P01', message: 'conflicting key value violates exclusion constraint "appointments_no_overlap"' } : null;
before(() => { (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb(tables, { onInsert: raced }); });
const ctx = { params: Promise.resolve({ slug: 'sagaboot' }) };
const day = israelParts(Date.now() + 2 * 864e5).date;

test('the public page: a service with no length is not offered, its times and its booking are refused', async () => {
  const card = await import('../src/app/api/book/[slug]/route');
  const slotsR = await import('../src/app/api/book/[slug]/slots/route');
  const g = await (await card.GET(new Request('http://x'), ctx)).json();
  assert.deepEqual(g.services.map((s: any) => s.id), ['svc-len', 'svc-race', 'svc-clash'], 'only the services with a length');
  assert.ok(g.services.every((s: any) => typeof s.minutes === 'number' && s.minutes >= 5));

  const none = await slotsR.GET(new Request(`http://x/s?service=svc-free&date=${day}`), ctx);
  assert.equal(none.status, 400, 'no free times for it');
  const ok = await (await slotsR.GET(new Request(`http://x/s?service=svc-len&date=${day}`), ctx)).json();
  assert.ok(ok.slots.length > 0, 'the other one has times');

  const start = ok.slots[0].start;
  const refused = await card.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ serviceId: 'svc-free', start, name: 'דנה', phone: '052-1112233' }) }), ctx);
  assert.equal(refused.status, 400, 'not booked');
  assert.equal((await refused.json()).code, 'no_length', 'said so — not "not found"');
  assert.equal(tables.appointments.length, 0, 'nothing written');
  assert.equal(tables.leads.length, 0, 'no contact created');
  assert.equal(tables.lead_activities.length, 0, 'no line on a card');
});

test('the public page: a length cleared a moment before the insert — 409 no_length; the contact stays, its note is taken back', async () => {
  const card = await import('../src/app/api/book/[slug]/route');
  const slotsR = await import('../src/app/api/book/[slug]/slots/route');
  const ok = await (await slotsR.GET(new Request(`http://x/s?service=svc-race&date=${day}`), ctx)).json();
  const post = (phone: string) => card.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ serviceId: 'svc-race', start: ok.slots[0].start, name: 'רותם', phone }) }), ctx);
  const r = await post('052-7778899');
  assert.equal(r.status, 409);
  const j = await r.json();
  assert.equal(j.code, 'no_length');
  assert.match(j.message, /בחרו שירות אחר/);
  assert.equal(tables.appointments.length, 0, 'no appointment');
  // a contact is never removed — even one created for this booking (another booking may be linked to it already)
  assert.deepEqual(tables.leads.map((l) => l.phone), ['052-7778899'], 'the contact created for it stays');
  assert.equal(tables.lead_activities.length, 0, 'without a "נקבע תור אונליין" note');
  // again, the same phone — the existing contact: linked, untouched, still no note
  const again = await post('052-7778899');
  assert.equal(again.status, 409);
  assert.equal(tables.leads.length, 1, 'no second contact');
  assert.equal(tables.lead_activities.length, 0, 'no note left on its card');
  tables.leads.length = 0;
});

test('the public page: taken a moment ago (23P01 at the insert) — as before 2.160.0, nothing undone', async () => {
  const card = await import('../src/app/api/book/[slug]/route');
  const slotsR = await import('../src/app/api/book/[slug]/slots/route');
  const ok = await (await slotsR.GET(new Request(`http://x/s?service=svc-clash&date=${day}`), ctx)).json();
  const r = await card.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ serviceId: 'svc-clash', start: ok.slots[0].start, name: 'שני', phone: '053-1112233' }) }), ctx);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).code, 'slot_taken');
  assert.equal(tables.appointments.length, 0);
  assert.deepEqual(tables.leads.map((l) => l.phone), ['053-1112233'], 'the contact stays');
  assert.equal(tables.lead_activities.length, 1, 'and its note — unchanged behaviour');
});
