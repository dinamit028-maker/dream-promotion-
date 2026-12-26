/**
 * 2.158.0 — punch cards ("🎟️ כרטיסיות", migration 20261226009300): the pure rules (cards.ts, and the finance screens' rules
 * for a recorded card) and the server routes /api/client-file/packages[/sessions|/signature] with an in-memory database and
 * storage — the business is the server's, a cashier never, a calendar member never sends a price, an agenda member only a
 * client in the calendar, the tracking rows only for the client file's people, a signature's path never leaves the server.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { fakeDb } from './fakedb';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import { GENERIC_FAIL } from '../src/lib/server/fail';
import {
  appointmentCardLine, autoPunchToday, cardError, cardForService, cardPrice, cardProblems, leftLine, rowParams, signaturePath, toCard,
  toCardRow, type Card,
} from '../src/features/client-file/cards';
import { cancelSuggestion, isRecord, missingDocument, packageOwed, packagesCsv, packagesReport, toClientPackage } from '../src/features/finance/packages';

// ---- the pure rules ---------------------------------------------------------------------------------------------------------
const card = (p: Partial<Card> = {}): Card => ({
  id: 'c1', name: 'לייזר רגליים', kind: 'record', sessionsTotal: 6, used: 2, remaining: 4, validUntil: null, status: 'active', state: 'active',
  serviceIds: ['s-laser'], typeId: null, soldOn: '2026-12-01', createdAt: '2026-12-01T08:00:00Z', ...p,
});

test('cards: the line, the card an appointment punches (as the database chooses), the appointment line', () => {
  assert.equal(leftLine(card()), 'נשארו 4 מתוך 6');
  assert.equal(leftLine(card({ remaining: 1 })), 'נשאר 1 מתוך 6');
  assert.equal(leftLine(card({ remaining: -1 })), 'נשארו 0 מתוך 6');
  const older = card({ id: 'old', soldOn: '2026-11-01', createdAt: '2026-11-01T08:00:00Z' });
  const list = [card(), older, card({ id: 'x', serviceIds: ['other'] })];
  assert.equal(cardForService(list, 's-laser', '2026-12-26')?.id, 'old', 'the oldest sold first');
  assert.equal(cardForService(list, 'nope', '2026-12-26'), null);
  assert.equal(cardForService(list, null, '2026-12-26'), null);
  assert.equal(cardForService([card({ remaining: 0 })], 's-laser', '2026-12-26'), null, 'no treatment left');
  assert.equal(cardForService([card({ status: 'cancelled' })], 's-laser', '2026-12-26'), null);
  assert.equal(cardForService([card({ validUntil: '2026-12-25' })], 's-laser', '2026-12-26'), null, 'expired on the day');
  assert.equal(cardForService([card({ soldOn: '2026-12-27' })], 's-laser', '2026-12-26'), null, 'sold after the day');
  assert.equal(appointmentCardLine(card(), { punched: false, ended: false, cancelled: false }), '🎟️ לייזר רגליים: נשארו 4 מתוך 6 · ינוקב אחרי התור');
  assert.equal(appointmentCardLine(card(), { punched: true, ended: true, cancelled: false }), '🎟️ לייזר רגליים: נשארו 4 מתוך 6 · נוקב');
  assert.equal(appointmentCardLine(card(), { punched: false, ended: true, cancelled: false }), '🎟️ לייזר רגליים: נשארו 4 מתוך 6');
  assert.equal(appointmentCardLine(card(), { punched: false, ended: false, cancelled: true }), '🎟️ לייזר רגליים: נשארו 4 מתוך 6');
  const r = toCard({ id: 'a', name: 'x', kind: 'sale', sessions_total: 6, used: 1, remaining: 5, state: 'weird', booking_service_ids: null });
  assert.equal(r.state, 'active'); assert.deepEqual(r.serviceIds, []); assert.equal(r.kind, 'sale');
});

test('cards: what a new card needs, the price', () => {
  const ok = { name: 'לייזר', sessions: '6', serviceIds: ['s'], validUntil: '', notes: '', price: '' };
  assert.deepEqual(cardProblems(ok, '2026-12-26'), []);
  assert.equal(cardProblems({ ...ok, name: ' ' }, '2026-12-26').length, 1);
  for (const s of ['0', '501', '2.5', '', 'abc']) assert.equal(cardProblems({ ...ok, sessions: s }, '2026-12-26').length, 1, s);
  assert.equal(cardProblems({ ...ok, sessions: '500' }, '2026-12-26').length, 0);
  assert.match(cardProblems({ ...ok, serviceIds: [] }, '2026-12-26')[0], /לפחות שירות אחד/);
  assert.equal(cardProblems({ ...ok, validUntil: '2026-12-25' }, '2026-12-26').length, 1);
  assert.equal(cardProblems({ ...ok, validUntil: '2026-12-26' }, '2026-12-26').length, 0);
  assert.equal(cardProblems({ ...ok, price: '-5' }, '2026-12-26').length, 1);
  assert.equal(cardProblems({ ...ok, price: '1.234' }, '2026-12-26').length, 1);
  assert.equal(cardProblems({ ...ok, price: '1,200' }, '2026-12-26').length, 0);
  assert.equal(cardPrice('1,200.50'), 1200.5);
  assert.equal(cardPrice(''), null);
  assert.equal(cardPrice('x'), null);
});

test('cards: the tracking row — the whitelist of the database, as typed on a phone', () => {
  assert.deepEqual(rowParams({ areas: ' רגליים ', fluence: '12,5', energy: '3.125', hz: '10' }), { ok: true, params: { areas: 'רגליים', fluence: 12.5, energy: 3.125, hz: 10 } });
  assert.deepEqual(rowParams({ areas: '', fluence: '', energy: '', hz: '' }), { ok: true, params: {} });
  for (const bad of [{ fluence: '1000.01' }, { fluence: '1.234' }, { energy: '100001' }, { energy: '1.2345' }, { hz: '101' }, { hz: '-1' }, { hz: '1e2' }, { areas: 'א'.repeat(201) }]) {
    const r = rowParams({ areas: '', fluence: '', energy: '', hz: '', ...bad });
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  assert.equal(rowParams({ areas: '', fluence: '1000', energy: '100000', hz: '100' }).ok, true, 'the top of each range');
  const row = toCardRow({ use_id: 'u', session_id: 's', at: '2026-12-26T08:00:00Z', number: 2, staff_name: 'קרין',
    params: { areas: 'גב', fluence: 10, signature: 'B/L/signatures/x.png', junk: 1 }, notes: null, auto: true });
  assert.deepEqual(row.params, { areas: 'גב', fluence: 10 });
  assert.equal(row.signed, true);
  assert.ok(!JSON.stringify(row).includes('signatures'), 'the path is not in the browser\'s row');
  assert.equal(signaturePath('B', 'L', 'S', 'I'), 'B/L/signatures/S-I.png');
  assert.match(cardError({ message: 'session_params_value: hz out of range', code: '22023' }), /תדירות/);
  assert.match(cardError({ message: 'package_services: a service of this business only' }), /השירותים/);
  assert.match(cardError({ message: 'not allowed', code: '42501' }), /אין הרשאה/);
  assert.match(cardError({ message: 'package_cancelled: a cancelled package does not change' }), /בוטלה/);
  assert.match(cardError({ message: 'anything else' }), /נכשלה/);
});

test('cards: the manual double punch — a recorded card covering an appointment of today', () => {
  const appts = [
    { id: 'a1', serviceId: 's-laser', start: '2026-12-26T08:00:00Z', status: 'booked' },
    { id: 'a2', serviceId: 's-laser', start: '2026-12-26T09:00:00Z', status: 'cancelled' },
    { id: 'a3', serviceId: 's-laser', start: '2026-12-27T09:00:00Z', status: 'booked' },
    { id: 'a4', serviceId: 'other', start: '2026-12-26T10:00:00Z', status: 'done' },
    // 23:30 UTC on the 25th = 01:30 on the 26th in Israel
    { id: 'a5', serviceId: 's-laser', start: '2026-12-25T23:30:00Z', status: 'done' },
  ];
  const rec = { kind: 'record', serviceIds: ['s-laser'], status: 'active' };
  assert.deepEqual(autoPunchToday(rec, appts, '2026-12-26').map((a) => a.id), ['a1', 'a5']);
  assert.deepEqual(autoPunchToday({ ...rec, kind: 'sale', serviceIds: [] }, appts, '2026-12-26'), [], 'no services, no auto punch');
  assert.deepEqual(autoPunchToday({ ...rec, status: 'cancelled' }, appts, '2026-12-26'), []);
  assert.deepEqual(autoPunchToday(null, appts, '2026-12-26'), []);
});

test('finance: a recorded card is not a sale — no document warning, nothing owed, nothing to credit, not in the money', () => {
  const base = { id: 'p', lead_id: 'l', name: 'לייזר', sessions_total: 6, used: 2, remaining: 4, price: 1200, sold_on: '2026-12-01', status: 'active',
    document_id: null, doc_type: null, doc_total: null, paid: 0, credited: 0, created_at: '2026-12-01T00:00:00Z' };
  const rec = toClientPackage({ ...base, kind: 'record', booking_service_ids: ['s1'] });
  const sale = toClientPackage(base);
  assert.equal(isRecord(rec), true); assert.equal(isRecord(sale), false, 'a row from before 9300 is a sale');
  assert.deepEqual(rec.bookingServiceIds, ['s1']);
  assert.equal(missingDocument(rec), false); assert.equal(missingDocument(sale), true);
  assert.equal(packageOwed({ ...rec, docTotal: 1200, docType: 305 }), 0);
  const plan = cancelSuggestion(rec);
  assert.equal(plan.route, 'no_document'); assert.equal(plan.credit + plan.refund + plan.owed + plan.paid + plan.usedValue + plan.unusedValue, 0);
  assert.match(plan.note, /רישום בלבד/);
  const rep = packagesReport([rec], '2026-12-26');
  assert.equal(rep.open, 1); assert.equal(rep.remainingSessions, 4);
  assert.equal(rep.remainingValue + rep.prepaidUnused + rep.owed, 0, 'a recorded card is never money');
  assert.equal(packagesReport([sale], '2026-12-26').remainingValue, 800, 'a sale as before');
  assert.match(packagesCsv([rec], '2026-12-26'), /רישום בלבד/);
});

// ---- the routes -----------------------------------------------------------------------------------------------------------
const OWN = 'user-own', CAL = 'user-cal', AGENDA = 'user-agenda', CASH = 'user-cash', STAFF = 'user-staff', OTHER = 'user-other', VIEW = 'user-view';
const B1 = '00000000-0000-4000-8000-00000000c001', B2 = '00000000-0000-4000-8000-00000000c002';
const NOA = '00000000-0000-4000-8000-0000000000a1', DANA = '00000000-0000-4000-8000-0000000000a2', MICHAL = '00000000-0000-4000-8000-0000000000b1';
const S_LASER = '00000000-0000-4000-8000-0000000000d1', S_B2 = '00000000-0000-4000-8000-0000000000d2';
const PKG = '00000000-0000-4000-8000-0000000000e1', SES = '00000000-0000-4000-8000-0000000000f1', APPT = '00000000-0000-4000-8000-000000000091';
const NEW = '00000000-0000-4000-8000-0000000000e9';
const tables: Record<string, any[]> = {};
const files = new Map<string, Uint8Array>();
const current: Record<string, string> = { [OWN]: B1, [CAL]: B1, [AGENDA]: B1, [CASH]: B1, [STAFF]: B1, [OTHER]: B2, [VIEW]: B1 };
/** client_files_allowed_for: the owner, the calendar members (the staff member is not marked) */
const fileFolks = new Set([`${OWN}:${B1}`, `${CAL}:${B1}`, `${AGENDA}:${B1}`, `${OTHER}:${B2}`, `${VIEW}:${B1}`]);
const calls: { fn: string; args: any }[] = [];
let installed = true;
let failNext: { code?: string; message: string } | null = null;
/** a refusal of one function only (the purge's steps) */
const failOn: Record<string, { code?: string; message: string }> = {};
const missing = { code: 'PGRST202', message: 'function not found' };

const member = (u: string, b: string) => tables.business_members.find((m) => m.user_id === u && m.business_id === b);
/** package_cards_allowed_for of the migration */
const cardsAllowed = (u: string, b: string, lead: string) => {
  const m = member(u, b);
  if (!m || m.role === 'viewer' || !tables.leads.some((l) => l.id === lead && l.business_id === b)) return false;
  return m.access === 'full' || m.access === 'calendar' || (m.access === 'agenda' && tables.appointments.some((a) => a.lead_id === lead && a.business_id === b));
};
const refuse = { data: null, error: { code: '42501', message: 'not allowed' } };

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  files.clear(); calls.length = 0; installed = true; failNext = null;
  for (const k of Object.keys(failOn)) delete failOn[k];
  resetRateLimits();
  Object.assign(tables, {
    profiles: Object.keys(current).map((id) => ({ id, is_super_admin: false })),
    businesses: [{ id: B1, status: 'active', paid_until: null, grace_days: 0 }, { id: B2, status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [
      { business_id: B1, user_id: OWN, role: 'owner', access: 'full' }, { business_id: B1, user_id: CAL, role: 'editor', access: 'calendar' },
      { business_id: B1, user_id: AGENDA, role: 'editor', access: 'agenda' }, { business_id: B1, user_id: CASH, role: 'editor', access: 'register' },
      { business_id: B1, user_id: STAFF, role: 'editor', access: 'full' }, { business_id: B2, user_id: OTHER, role: 'owner', access: 'full' },
      { business_id: B1, user_id: VIEW, role: 'viewer', access: 'full' }],
    appointments: [{ id: APPT, business_id: B1, lead_id: NOA, status: 'done' }],
    leads: [{ id: NOA, business_id: B1, name: 'נועה' }, { id: DANA, business_id: B1, name: 'דנה' }, { id: MICHAL, business_id: B2, name: 'מיכל' }],
    booking_services: [{ id: S_LASER, business_id: B1, name: 'לייזר רגליים', active: true, sort: 1, price: 300 }, { id: S_B2, business_id: B2, name: 'אחר', active: true, sort: 1 }],
    client_packages: [{ id: PKG, business_id: B1, lead_id: NOA, name: 'לייזר', kind: 'record', sessions_total: 6, price: 1500, status: 'active',
      valid_until: null, booking_service_ids: [S_LASER], sold_on: '2026-12-01', created_at: '2026-12-01T08:00:00Z' }],
    client_package_uses: [{ id: 'u1', business_id: B1, package_id: PKG, lead_id: NOA, session_id: SES, appointment_id: APPT, used_at: '2026-12-20T10:00:00Z', returned_at: null }],
    client_session_edits: [],
    client_sessions: [{ id: SES, business_id: B1, lead_id: NOA, at: '2026-12-20T08:00:00Z', params: { areas: 'רגליים' }, notes: '', appointment_id: APPT, cancelled_at: null }],
    client_file_views: [],
  });
}
const cardRows = (b: string, lead: string) => tables.client_packages.filter((p) => p.business_id === b && p.lead_id === lead).map((p) => {
  const used = tables.client_package_uses.filter((u) => u.package_id === p.id && !u.returned_at).length;
  // the database's columns only — never price, document or payments
  return { id: p.id, name: p.name, kind: p.kind, sessions_total: p.sessions_total, used, remaining: p.sessions_total - used, valid_until: p.valid_until,
    status: p.status, state: p.status !== 'active' ? 'cancelled' : 'active', booking_service_ids: p.booking_service_ids, treatment_type_id: null, sold_on: p.sold_on, created_at: p.created_at };
});
const rpc = async (fn: string, a: any) => {
  calls.push({ fn, args: a });
  if (failOn[fn]) return { data: null, error: failOn[fn] };
  if (fn === 'business_for_user') return { data: current[a.uid] ?? null, error: null };
  if (fn === 'client_files_allowed_for') return { data: fileFolks.has(`${a.p_user}:${a.p_business}`), error: null };
  if (/^client_package|^client_session_details|^client_file_log_lead/.test(fn) && !installed) return { data: null, error: missing };
  if (failNext) { const e = failNext; failNext = null; return { data: null, error: e }; }
  if (fn === 'client_file_owner_for') return { data: member(a.p_user, a.p_business)?.role === 'owner', error: null };
  if (fn === 'client_file_signature_paths') {
    if (member(a.p_user, a.p_business)?.role !== 'owner') return refuse;
    const mine = (p: unknown) => typeof p === 'string' && p.startsWith(`${a.p_business}/${a.p_lead}/`);
    return { data: [...new Set([...tables.client_sessions.filter((x) => x.lead_id === a.p_lead).map((x) => x.params?.signature),
      ...tables.client_session_edits.filter((e) => e.lead_id === a.p_lead).map((e) => e.prev_params?.signature)].filter(mine))], error: null };
  }
  if (fn === 'client_session_edits_scrub') {
    let n = 0;
    for (const e of tables.client_session_edits) if (!e.scrubbed_at && !tables.client_sessions.some((x) => x.id === e.session_id)) { e.prev_params = null; e.prev_notes = null; e.scrubbed_at = 'now'; n++; }
    return { data: n, error: null };
  }
  if (fn === 'client_file_purge') {
    tables.client_sessions = tables.client_sessions.filter((x) => !(x.business_id === a.p_business && x.lead_id === a.p_lead));
    return { data: { paths: [], counts: { photos: 0, declarations: 0, treatments: 0 } }, error: null };
  }
  if (fn === 'client_file_log_lead') {
    if (!fileFolks.has(`${a.p_user}:${a.p_business}`)) return refuse;
    tables.client_file_views.push({ user_id: a.p_user, business_id: a.p_business, lead_id: a.p_lead });
    return { data: 'v', error: null };
  }
  if (fn === 'client_package_cards_as') return cardsAllowed(a.p_user, a.p_business, a.p_lead) ? { data: cardRows(a.p_business, a.p_lead), error: null } : refuse;
  if (fn === 'client_package_record_as') {
    if (!cardsAllowed(a.p_user, a.p_business, a.p_lead)) return refuse;
    if (!tables.client_packages.some((p) => p.id === a.p_id)) {
      tables.client_packages.push({ id: a.p_id, business_id: a.p_business, lead_id: a.p_lead, name: a.p_name, kind: 'record', sessions_total: a.p_sessions,
        price: a.p_price ?? 0, status: 'active', valid_until: a.p_valid_until, booking_service_ids: a.p_service_ids, sold_on: '2026-12-26', created_at: new Date().toISOString() });
    }
    return { data: a.p_id, error: null };
  }
  if (fn === 'client_package_set_services_as') {
    const p = tables.client_packages.find((x) => x.id === a.p_package && x.business_id === a.p_business);
    if (!p || !cardsAllowed(a.p_user, a.p_business, p.lead_id)) return refuse;
    p.booking_service_ids = a.p_service_ids;
    return { data: a.p_service_ids, error: null };
  }
  if (fn === 'client_package_sessions_as') {
    const p = tables.client_packages.find((x) => x.id === a.p_package && x.business_id === a.p_business);
    if (!p || !fileFolks.has(`${a.p_user}:${a.p_business}`)) return refuse;
    tables.client_file_views.push({ user_id: a.p_user, business_id: a.p_business, lead_id: p.lead_id });
    return { data: tables.client_package_uses.filter((u) => u.package_id === p.id).map((u, i) => {
      const s = tables.client_sessions.find((x) => x.id === u.session_id);
      return { use_id: u.id, session_id: u.session_id, appointment_id: s?.appointment_id ?? null, at: s?.at, number: i + 1, staff_name: 'קרין',
        params: s?.params ?? {}, notes: s?.notes ?? '', used_at: u.used_at, returned_at: u.returned_at, return_reason: '', auto: Boolean(s?.appointment_id) };
    }), error: null };
  }
  if (fn === 'appointment_card_as') {
    const ap = tables.appointments.find((x) => x.id === a.p_appointment && x.business_id === a.p_business);
    if (!ap || !cardsAllowed(a.p_user, a.p_business, ap.lead_id)) return refuse;
    return { data: tables.client_package_uses.filter((u) => u.appointment_id === a.p_appointment && u.business_id === a.p_business)
      .sort((x, y) => Number(Boolean(x.returned_at)) - Number(Boolean(y.returned_at))).map((u) => {
        const p = tables.client_packages.find((x) => x.id === u.package_id)!;
        return { package_id: p.id, name: p.name, kind: p.kind, number: u.returned_at ? null : 1, sessions_total: p.sessions_total, remaining: 0, used_at: u.used_at, returned_at: u.returned_at, return_reason: '' };
      }), error: null };
  }
  if (fn === 'client_session_details_as') {
    const s = tables.client_sessions.find((x) => x.id === a.p_session && x.business_id === a.p_business);
    if (!s || !fileFolks.has(`${a.p_user}:${a.p_business}`) || member(a.p_user, a.p_business)?.role === 'viewer') return refuse;
    for (const k of Object.keys(a.p_params ?? {})) {
      if (!['areas', 'fluence', 'energy', 'hz', 'signature'].includes(k)) return { data: null, error: { code: '22023', message: `session_params_key: unknown field ${k}` } };
    }
    if (a.p_params?.signature && !String(a.p_params.signature).startsWith(`${a.p_business}/${s.lead_id}/`)) {
      return { data: null, error: { code: '22023', message: 'session_params_value: signature is a file of this client' } };
    }
    if (a.p_params) {
      // as the database: the whole object replaces the params, and the previous values are kept in the edits
      tables.client_session_edits.push({ business_id: a.p_business, lead_id: s.lead_id, session_id: s.id, prev_params: s.params, prev_notes: s.notes });
      s.params = a.p_params;
    }
    if (a.p_notes != null) s.notes = a.p_notes;
    return { data: s.params, error: null };
  }
  return { data: null, error: null };
};
const storage = {
  from: (bucket: string) => {
    assert.equal(bucket, 'client-files');
    return {
      upload: async (path: string, bytes: Uint8Array) => { files.set(path, new Uint8Array(bytes)); return { data: { path }, error: null }; },
      remove: async (paths: string[]) => { for (const p of paths) files.delete(p); return { data: [], error: null }; },
      // one level, as Storage lists a folder (a sub-folder comes back with id null)
      list: async (folder: string) => ({ data: [...files.keys()].filter((p) => p.startsWith(`${folder}/`) && !p.slice(folder.length + 1).includes('/'))
        .map((p) => ({ name: p.slice(folder.length + 1), id: p })), error: null }),
      createSignedUrl: async (path: string, ttl: number) => ({ data: { signedUrl: `https://sb.test/sign/${path}?ttl=${ttl}` }, error: null }),
    };
  },
};
before(() => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => fakeDb(tables).from(t),
    auth: { getUser: async (t: string) => ({ data: { user: Object.keys(current).includes(t) ? { id: t } : null } }) },
    rpc, storage,
  };
});
beforeEach(reset);

const req = (user: string | null, method: string, url: string, body?: unknown) =>
  new Request(`http://x${url}`, { method, headers: user ? { authorization: `Bearer ${user}` } : {}, ...(body ? { body: JSON.stringify(body) } : {}) });
const out = async (r: Response) => ({ status: r.status, body: await r.json() as any });
const cards = async (user: string | null, url: string, method = 'GET', body?: unknown) => {
  const m = await import('../src/app/api/client-file/packages/route');
  const f = (m as any)[method] as (r: Request) => Promise<Response>;
  return out(await f(req(user, method, url, body)));
};
const rows = async (user: string, url: string, method = 'GET', body?: unknown) => {
  const m = await import('../src/app/api/client-file/packages/sessions/route');
  const f = (m as any)[method] as (r: Request) => Promise<Response>;
  return out(await f(req(user, method, url, body)));
};
const sig = async (user: string, body: unknown) => {
  const { POST } = await import('../src/app/api/client-file/packages/signature/route');
  return out(await POST(req(user, 'POST', '/api/client-file/packages/signature', body)));
};
/** a finger signature: a 300×100 PNG with a black stroke */
const stroke = async () => {
  const w = 300, h = 100, px = new Uint8Array(w * h * 4).fill(255);
  for (let y = 48; y < 52; y++) for (let x = 40; x < 260; x++) { const i = (y * w + x) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
  return `data:image/png;base64,${(await sharp(px, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer()).toString('base64')}`;
};
const newCard = { id: NEW, leadId: NOA, name: 'לייזר בית שחי', sessions: '6', serviceIds: [S_LASER], validUntil: '', notes: '', price: '900' };

test('cards route: who sees the cards — counts only, the business of the server', async () => {
  const own = await cards(OWN, `/api/client-file/packages?lead=${NOA}&appointment=${APPT}`);
  assert.equal(own.status, 200);
  assert.equal(own.body.cards[0].remaining, 5);
  assert.equal(own.body.money, true);
  assert.equal(own.body.punched, true, 'the appointment has its punch');
  assert.equal(own.body.punchedPackage, PKG, 'and the card it was taken from');
  assert.deepEqual(own.body.services.map((s: any) => s.id), [S_LASER], 'the services of this business only');
  assert.ok(!JSON.stringify(own.body).includes('1500') && !('price' in own.body.services[0]), 'no price of the card or the service');
  const cal = await cards(CAL, `/api/client-file/packages?lead=${NOA}`);
  assert.equal(cal.status, 200); assert.equal(cal.body.money, false);
  assert.equal((await cards(STAFF, `/api/client-file/packages?lead=${NOA}`)).status, 200, 'a full member who writes (not of the client file)');
  assert.equal((await cards(CASH, `/api/client-file/packages?lead=${NOA}`)).status, 403, 'never a cashier');
  assert.equal((await cards(null, `/api/client-file/packages?lead=${NOA}`)).status, 401);
  assert.equal((await cards(AGENDA, `/api/client-file/packages?lead=${NOA}`)).status, 200, 'an agenda member: a client in the calendar');
  assert.equal((await cards(AGENDA, `/api/client-file/packages?lead=${DANA}`)).status, 404, 'not one outside the calendar');
  assert.equal((await cards(OTHER, `/api/client-file/packages?lead=${NOA}`)).status, 404, 'another business\'s client');
  assert.equal((await cards(OWN, `/api/client-file/packages?lead=${MICHAL}`)).status, 404);
  assert.equal((await cards(VIEW, `/api/client-file/packages?lead=${NOA}`)).status, 403, 'the database refuses a viewer');
  installed = false;
  const before = await cards(OWN, `/api/client-file/packages?lead=${NOA}`);
  assert.equal(before.status, 404); assert.equal(before.body.code, 'not_ready', 'before 9300: nothing to show');
});

test('cards route: recording a card — the id of the device, the price only from a member with money access', async () => {
  const r = await cards(OWN, '/api/client-file/packages', 'POST', newCard);
  assert.equal(r.status, 200); assert.equal(r.body.id, NEW);
  assert.equal(calls.filter((c) => c.fn === 'client_package_record_as').at(-1)!.args.p_price, 900);
  assert.equal(calls.filter((c) => c.fn === 'client_package_record_as').at(-1)!.args.p_business, B1, 'the server\'s business');
  assert.equal((await cards(OWN, '/api/client-file/packages', 'POST', newCard)).status, 200, 'a retry is the same card');
  assert.equal(tables.client_packages.filter((p) => p.id === NEW).length, 1);

  const cal = await cards(CAL, '/api/client-file/packages', 'POST', { ...newCard, id: '00000000-0000-4000-8000-0000000000e8' });
  assert.equal(cal.status, 200);
  assert.equal(calls.filter((c) => c.fn === 'client_package_record_as').at(-1)!.args.p_price, null, 'a calendar member never sends a price');
  assert.equal((await cards(CASH, '/api/client-file/packages', 'POST', newCard)).status, 403);
  assert.equal((await cards(VIEW, '/api/client-file/packages', 'POST', newCard)).status, 403, 'a viewer never writes');
  const none = await cards(OWN, '/api/client-file/packages', 'POST', { ...newCard, id: '00000000-0000-4000-8000-0000000000e7', serviceIds: [] });
  assert.equal(none.status, 400); assert.match(none.body.message, /לפחות שירות אחד/);
  assert.equal((await cards(OWN, '/api/client-file/packages', 'POST', { ...newCard, id: 'nope' })).status, 400);
  assert.equal((await cards(OWN, '/api/client-file/packages', 'POST', { ...newCard, serviceIds: ['x'] })).status, 400);
  failNext = { code: '23503', message: 'package_services: a service of this business only' };
  const other = await cards(OWN, '/api/client-file/packages', 'POST', { ...newCard, id: '00000000-0000-4000-8000-0000000000e6', serviceIds: [S_B2] });
  assert.equal(other.status, 400); assert.match(other.body.message, /השירותים/);
  failNext = { code: 'XX000', message: 'relation "client_packages" secret detail' };
  const odd = await cards(OWN, '/api/client-file/packages', 'POST', { ...newCard, id: '00000000-0000-4000-8000-0000000000e5' });
  assert.equal(odd.status, 500); assert.equal(odd.body.message, GENERIC_FAIL, 'the database\'s own text never reaches the browser');
});

test('cards route: the services of a card', async () => {
  const r = await cards(CAL, '/api/client-file/packages', 'PATCH', { packageId: PKG, serviceIds: [S_LASER] });
  assert.equal(r.status, 200); assert.deepEqual(r.body.serviceIds, [S_LASER]);
  assert.equal((await cards(CAL, '/api/client-file/packages', 'PATCH', { packageId: PKG, serviceIds: [] })).status, 400);
  assert.equal((await cards(OTHER, '/api/client-file/packages', 'PATCH', { packageId: PKG, serviceIds: [S_B2] })).status, 404, 'another business\'s card');
  failNext = { code: '23514', message: 'package_cancelled: a cancelled package does not change' };
  const c = await cards(OWN, '/api/client-file/packages', 'PATCH', { packageId: PKG, serviceIds: [S_LASER] });
  assert.equal(c.status, 400); assert.match(c.body.message, /בוטלה/);
});

test('tracking rows: the client file\'s people, the opening logged, the signature kept apart', async () => {
  const r = await rows(OWN, `/api/client-file/packages/sessions?package=${PKG}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.rows.length, 1); assert.equal(r.body.rows[0].auto, true);
  assert.equal(tables.client_file_views.length, 1, 'the opening is in the log');
  assert.equal((await rows(STAFF, `/api/client-file/packages/sessions?package=${PKG}`)).status, 403, 'a member the owner did not mark');
  assert.equal((await rows(OTHER, `/api/client-file/packages/sessions?package=${PKG}`)).status, 404);

  // the four fields; a signature sent by the browser is never taken
  const save = await rows(CAL, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: { areas: 'גב', fluence: 12.5, signature: `${B1}/${NOA}/x.webp`, junk: 1 }, notes: 'בסדר' });
  assert.equal(save.status, 200);
  assert.deepEqual(tables.client_sessions[0].params, { areas: 'גב', fluence: 12.5 });
  assert.equal(tables.client_sessions[0].notes, 'בסדר');
  failNext = { code: '22023', message: 'session_params_value: hz out of range' };
  const bad = await rows(CAL, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: { hz: 500 }, notes: '' });
  assert.equal(bad.status, 400); assert.match(bad.body.message, /תדירות/);
  assert.equal((await rows(VIEW, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: {}, notes: '' })).status, 403);

  // a signature: kept in the client's folder, never shown as a path; the details keep it
  const png = await stroke();
  const s = await sig(OWN, { action: 'save', sessionId: SES, png });
  assert.equal(s.status, 200); assert.equal(s.body.signed, true);
  const path = String(tables.client_sessions[0].params.signature);
  assert.ok(path.startsWith(`${B1}/${NOA}/signatures/${SES}-`) && files.has(path));
  const again = await rows(OWN, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: { areas: 'גב' }, notes: '' });
  assert.equal(again.status, 200); assert.equal(again.body.signed, true);
  assert.equal(tables.client_sessions[0].params.signature, path, 'saving the fields keeps the signature');
  const list = await rows(OWN, `/api/client-file/packages/sessions?package=${PKG}`);
  assert.equal(list.body.rows[0].signed, true); assert.ok(!JSON.stringify(list.body).includes('signatures/'), 'the path stays on the server');
  const views = tables.client_file_views.length;
  const open = await sig(CAL, { action: 'open', sessionId: SES });
  assert.equal(open.status, 200); assert.match(open.body.url, /ttl=300/);
  assert.equal(tables.client_file_views.length, views + 1, 'the log first');
  // a new signature replaces the old file; a dot is not a signature
  const tap = `data:image/png;base64,${(await sharp({ create: { width: 20, height: 20, channels: 4, background: '#ffffff' } }).png().toBuffer()).toString('base64')}`;
  assert.equal((await sig(OWN, { action: 'save', sessionId: SES, png: tap })).status, 400);
  assert.equal((await sig(OWN, { action: 'save', sessionId: SES, png })).status, 200);
  assert.ok(files.has(path), 'the replaced signature is only unlinked — the purge removes the folder');
  assert.equal(files.size, 2);
  assert.notEqual(tables.client_sessions[0].params.signature, path);
  const cleared = await sig(OWN, { action: 'clear', sessionId: SES });
  assert.equal(cleared.status, 200); assert.equal(files.size, 2, 'clearing removes no file');
  assert.equal(tables.client_sessions[0].params.signature, undefined);
  assert.equal((await sig(STAFF, { action: 'save', sessionId: SES, png })).status, 403, 'not the client file\'s');
  assert.equal((await sig(OTHER, { action: 'open', sessionId: SES })).status, 404);
  tables.client_sessions[0].cancelled_at = '2026-12-21T00:00:00Z';
  assert.equal((await sig(OWN, { action: 'save', sessionId: SES, png })).status, 400, 'a returned punch does not change');
});

test('deleting the client file removes the tracking rows\u2019 signatures too (also the replaced ones, kept until then)', async () => {
  reset();
  const png = await stroke();
  assert.equal((await sig(OWN, { action: 'save', sessionId: SES, png })).status, 200);
  assert.equal((await sig(OWN, { action: 'save', sessionId: SES, png })).status, 200, 'a second signature: the first one is only unlinked');
  files.set(`${B2}/${MICHAL}/signatures/x.png`, new Uint8Array([1]));
  assert.equal([...files.keys()].filter((p) => p.startsWith(`${B1}/${NOA}/signatures/`)).length, 2);
  // a previous signature kept only in an edit (its file moved elsewhere in the client's folder): asked by name before the purge
  const old = `${B1}/${NOA}/archive/old-signature.png`; // a folder the purge does not list
  files.set(old, new Uint8Array([1]));
  tables.client_session_edits.push({ business_id: B1, lead_id: NOA, session_id: SES, prev_params: { signature: old, hz: 3 }, prev_notes: 'x' });
  const { POST } = await import('../src/app/api/client-file/purge/route');
  const purge = () => POST(new Request('http://x/api/client-file/purge', { method: 'POST', headers: { authorization: `Bearer ${OWN}` },
    body: JSON.stringify({ leadId: NOA, confirmName: 'נועה' }) }));
  // the signatures cannot be asked: nothing is deleted, the purge is refused as a whole
  failOn.client_file_signature_paths = { code: 'XX000', message: 'boom' };
  const refused = await purge();
  assert.equal(refused.status, 500); assert.equal((await refused.json()).code, 'purge_failed');
  assert.ok(!calls.some((c) => c.fn === 'client_file_purge'), 'the purge did not run');
  assert.equal(tables.client_sessions.length, 1); assert.ok(files.has(old));
  delete failOn.client_file_signature_paths;
  const order = calls.length;
  const r = await purge();
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const fns = calls.slice(order).map((c) => c.fn).filter((f) => /signature_paths|client_file_purge|edits_scrub/.test(f));
  assert.deepEqual(fns, ['client_file_signature_paths', 'client_file_purge', 'client_session_edits_scrub'], 'asked before, scrubbed right after');
  assert.deepEqual([...files.keys()].filter((p) => p.startsWith(`${B1}/${NOA}/`)), [], 'the signatures folder is empty, the edit\u2019s signature gone too');
  assert.deepEqual([tables.client_session_edits[0].prev_params, tables.client_session_edits[0].prev_notes], [null, null], 'the previous values emptied');
  assert.ok(files.has(`${B2}/${MICHAL}/signatures/x.png`), 'another business\u2019s client untouched');
});

test('the scrub failing after the purge: the purge is still done and answered as done (the automatic punch scrubs again)', async () => {
  reset();
  failOn.client_session_edits_scrub = { code: 'XX000', message: 'boom' };
  const { POST } = await import('../src/app/api/client-file/purge/route');
  const r = await POST(new Request('http://x/api/client-file/purge', { method: 'POST', headers: { authorization: `Bearer ${OWN}` },
    body: JSON.stringify({ leadId: NOA, confirmName: 'נועה' }) }));
  assert.equal(r.status, 200);
  assert.equal(tables.client_sessions.length, 0);
});

test('2.159.0 purge + "למחוק את השם גם מהרישומים": the ledger lines only, after the name check, before the purge; its failure stops it', async () => {
  reset();
  const { POST } = await import('../src/app/api/client-file/purge/route');
  const purge = (confirmName: string, scrubLedger?: boolean) => POST(new Request('http://x/api/client-file/purge', { method: 'POST', headers: { authorization: `Bearer ${OWN}` },
    body: JSON.stringify({ leadId: NOA, confirmName, ...(scrubLedger === undefined ? {} : { scrubLedger }) }) }));
  const asked = () => calls.filter((c) => c.fn === 'staff_ledger_client_scrub_lines_as');
  const full = () => calls.filter((c) => c.fn === 'staff_ledger_client_scrub_as');
  // a wrong name: refused before anything — the ledger is never touched
  const wrong = await purge('שם שגוי', true);
  assert.equal(wrong.status, 400); assert.equal((await wrong.json()).code, 'confirm');
  assert.equal(asked().length, 0, 'no scrub for a refused purge');
  // the scrub fails: nothing is purged
  failOn.staff_ledger_client_scrub_lines_as = { code: 'XX000', message: 'boom' };
  const failed = await purge('נועה', true);
  assert.equal(failed.status, 500); const fb = await failed.json();
  assert.equal(fb.code, 'ledger_scrub_failed'); assert.match(fb.message, /לא נמחק/); assert.doesNotMatch(fb.message, /boom/);
  assert.ok(!calls.some((c) => c.fn === 'client_file_purge'), 'the purge did not run');
  assert.equal(tables.client_sessions.length, 1);
  delete failOn.staff_ledger_client_scrub_lines_as;
  // not ticked: no scrub; ticked: the scrub (the session's user and the work business) right before the purge
  const order = calls.length;
  assert.equal((await purge('נועה', true)).status, 200);
  const fns = calls.slice(order).map((c) => c.fn).filter((f) => /staff_ledger_client_scrub|client_file_purge/.test(f));
  assert.deepEqual(fns, ['staff_ledger_client_scrub_lines_as', 'client_file_purge'], 'the lines only — the card and the calendar stay');
  assert.equal(full().length, 0, 'never the full scrub (appointments) for a purge');
  assert.deepEqual(asked().at(-1)!.args, { p_user: OWN, p_business: B1, p_lead: NOA });
  reset();
  const before = calls.length;
  assert.equal((await purge('נועה')).status, 200);
  assert.ok(!calls.slice(before).some((c) => /staff_ledger_client_scrub/.test(c.fn)), 'not ticked: the staff keep the name');
  // the lines scrubbed, then the purge fails: the message says so
  reset();
  failOn.client_file_purge = { code: 'XX000', message: 'boom' };
  const half = await purge('נועה', true);
  assert.equal(half.status, 500); assert.equal((await half.json()).message, 'השם הוסר מהרישומים, אבל מחיקת התיק לא הצליחה — נסו שוב');
  delete failOn.client_file_purge;
});

test('saving a tracking row: the database replaces the params, so the route sends the whole row', async () => {
  reset();
  const png = await stroke();
  assert.equal((await sig(OWN, { action: 'save', sessionId: SES, png })).status, 200);
  const path = tables.client_sessions[0].params.signature;
  assert.equal((await rows(OWN, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: { areas: 'רגליים', fluence: 12.5, energy: 8, hz: 3 }, notes: '' })).status, 200);
  // notes only (no params): nothing of the row erased
  const n = await rows(OWN, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, notes: 'עור אדום' });
  assert.equal(n.status, 200); assert.equal(n.body.signed, true);
  assert.deepEqual(tables.client_sessions[0].params, { areas: 'רגליים', fluence: 12.5, energy: 8, hz: 3, signature: path });
  assert.equal(tables.client_sessions[0].notes, 'עור אדום');
  // one field sent: the others (and the signature) are kept; a field sent empty is cleared
  await rows(OWN, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: { hz: 2 }, notes: null });
  assert.deepEqual(tables.client_sessions[0].params, { areas: 'רגליים', fluence: 12.5, energy: 8, hz: 2, signature: path });
  await rows(OWN, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: { areas: 'רגליים', fluence: null, energy: 8, hz: 2 }, notes: null });
  assert.deepEqual(tables.client_sessions[0].params, { areas: 'רגליים', energy: 8, hz: 2, signature: path });
  // a signature path from the browser is never taken
  await rows(OWN, '/api/client-file/packages/sessions', 'POST', { sessionId: SES, params: { signature: `${B1}/${NOA}/x.png` }, notes: null });
  assert.equal(tables.client_sessions[0].params.signature, path);
});

test('a sold package has no services: the refusal in Hebrew', () => {
  assert.match(cardError({ code: '23514', message: 'package_services_sale: services punch a recorded card only' }), /חבילה שנמכרה/);
});
