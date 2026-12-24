/**
 * 2.155.0 QA — the real booking route, new contact vs existing contact, across the ways a phone is written (stored × typed),
 * the caps (nothing written at all), and the database's counter answering with an error. Synthetic data only.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { israelParts } from '../src/lib/il-time';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import * as route from '../src/app/api/book/[slug]/route';
import * as slotsRoute from '../src/app/api/book/[slug]/slots/route';

const OWNER = 'owner-qa', BIZ = 'biz-qa';
const hours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [['09:00', '19:00']]]));
const day = israelParts(Date.now() + 2 * 864e5).date;
const ctx = { params: Promise.resolve({ slug: 'synthetic-qa' }) };
const g = globalThis as any;
beforeEach(() => resetRateLimits());

const FORMATS = ['0500000042', '050-0000042', '050 000 0042', '(050) 000-0042', '+972500000042', '+972-50-000-0042', '972500000042', '00972500000042'];

function world(stored: string | null, rpc: Record<string, (a: any) => any> = {}) {
  const tables: Record<string, any[]> = {
    booking_settings: [{ user_id: OWNER, business_id: BIZ, slug: 'synthetic-qa', enabled: true, title: 'עסק לדוגמה', address: '', phone: '', message: '',
      slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30, closed_dates: [], hours }],
    booking_services: [{ id: 'svc', user_id: OWNER, business_id: BIZ, name: 'טיפול לדוגמה', minutes: 30, price: 100, active: true, sort: 0 }],
    businesses: [{ id: BIZ, status: 'active' }],
    appointments: [],
    leads: stored ? [{ id: 'lead-old', user_id: OWNER, business_id: BIZ, name: 'קיימת', phone: stored, status: 'מעוניין', created_at: '2026-01-01T00:00:00Z' }] : [],
    lead_activities: [],
  };
  g.__DP_TEST_ADMIN_DB__ = fakeDb(tables, { rpc });
  return tables;
}
async function book(phone: string, k = 0) {
  const slots = ((await (await slotsRoute.GET(new Request(`http://x/s?service=svc&date=${day}`), ctx)).json()).slots as any[]);
  return route.POST(new Request('http://x/api/book/synthetic-qa', { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.55' },
    body: JSON.stringify({ serviceId: 'svc', start: slots[k].start, name: 'שם מוקלד', phone, note: 'הערה מוקלדת' }) }), ctx);
}

test('every stored format × every typed format: linked to the existing contact, which is not edited', async () => {
  for (const stored of FORMATS) for (const typed of FORMATS) {
    resetRateLimits();
    const t = world(stored);
    const before = JSON.stringify(t.leads);
    const r = await book(typed);
    assert.equal(r.status, 200, `${stored} <- ${typed}`);
    assert.equal(t.leads.length, 1, `no duplicate contact: ${stored} <- ${typed}`);
    assert.equal(JSON.stringify(t.leads), before, `unchanged: ${stored} <- ${typed}`);
    assert.equal(t.appointments[0].lead_id, 'lead-old');
    assert.deepEqual(t.lead_activities.map((a) => a.body), ['📅 נקבע תור אונליין · טיפול לדוגמה']);
  }
});

test('every typed format with no contact: exactly one new contact, with the summary', async () => {
  for (const typed of FORMATS) {
    resetRateLimits();
    const t = world(null);
    assert.equal((await book(typed)).status, 200, typed);
    assert.equal(t.leads.length, 1, typed);
    assert.equal(t.leads[0].status, 'נקבע תור');
    assert.equal(t.appointments[0].lead_id, t.leads[0].id);
    assert.match(t.lead_activities[0].body, /הערה מוקלדת/);
  }
});

test('the limit of 3 upcoming bookings holds across formats', async () => {
  const t = world(null);
  for (const [k, p] of ['0500000042', '+972-50-000-0042', '00972500000042'].entries()) assert.equal((await book(p, k * 2)).status, 200);
  const r = await book('050 000 0042', 8);
  assert.equal(r.status, 429);
  assert.equal(t.appointments.length, 3);
  assert.equal(t.leads.length, 1);
});

test('over each cap: no contact, no timeline line, no appointment, and the slot stays free', async () => {
  for (const prefix of ['book-post|', 'book-biz:', 'book-phone:']) {
    resetRateLimits();
    const t = world(null, { sf_rate_hit: (a: any) => !a.p_key.startsWith(prefix) });
    const r = await book('0500000043');
    assert.equal(r.status, 429, prefix);
    assert.equal(t.leads.length + t.lead_activities.length + t.appointments.length, 0, prefix);
  }
});

test('the database\'s counter answers with an error: booking works, and the address limit is still held in memory', async () => {
  const t = world(null);
  g.__DP_TEST_ADMIN_DB__.rpc = async () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
  assert.equal((await book('0500000044')).status, 200);
  assert.equal(t.appointments.length, 1);
  const statuses: number[] = [];
  for (let i = 0; i < 30; i++) statuses.push((await route.POST(new Request('http://x', { method: 'POST', headers: { 'x-forwarded-for': '192.0.2.77' }, body: '{}' }), ctx)).status);
  assert.ok(statuses.includes(429), `never unlimited: ${statuses.join(',')}`);
});
