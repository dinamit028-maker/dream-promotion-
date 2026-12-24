/**
 * 2.156.0 — /api/client-file/sessions: the card's "טיפולים שבוצעו" on the server (migration 20261224009100 takes the
 * browser's access to client_treatments / client_sessions away). The real route code, an in-memory database that stands
 * in for the three new functions (client_file_log_lead, client_session_add_as, client_session_cancel_as) — and, before
 * the migration, for their absence (the view logged by the route itself; writes answer 'legacy').
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { resetRateLimits } from '../src/lib/server/rate-limit';

const OWN = 'user-own', PRAC = 'user-prac', STAFF = 'user-staff', CASH = 'user-cash', VIEW = 'user-view', OTHER = 'user-other', AGENDA = 'user-agenda';
const B1 = '00000000-0000-4000-8000-00000000c001', B2 = '00000000-0000-4000-8000-00000000c002';
const NOA = '00000000-0000-4000-8000-0000000000a1', DANA = '00000000-0000-4000-8000-0000000000a2', MICHAL = '00000000-0000-4000-8000-0000000000b1';
const T_NOA = '00000000-0000-4000-8000-0000000000e1', T_MICHAL = '00000000-0000-4000-8000-0000000000e3';
const S_NOA = '00000000-0000-4000-8000-0000000000d1', S_MICHAL = '00000000-0000-4000-8000-0000000000d3';
const PKG = '00000000-0000-4000-8000-0000000000p1'.replace('p', '0');
const NEW_ID = '00000000-0000-4000-8000-0000000000aa';
const tables: Record<string, any[]> = {};
const current: Record<string, string> = { [OWN]: B1, [PRAC]: B1, [STAFF]: B1, [CASH]: B1, [VIEW]: B1, [OTHER]: B2, [AGENDA]: B1 };
/** client_files_allowed_for: the owner or a marked practitioner, full access */
const allowed = new Set([`${OWN}:${B1}`, `${PRAC}:${B1}`, `${VIEW}:${B1}`, `${OTHER}:${B2}`, `${AGENDA}:${B1}`]);
let migrated = true;
const events: string[] = [];
const calls: { fn: string; args: any }[] = [];

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  events.length = 0; calls.length = 0; migrated = true;
  resetRateLimits();
  Object.assign(tables, {
    profiles: Object.keys(current).map((id) => ({ id, is_super_admin: false })),
    businesses: [{ id: B1, status: 'active', paid_until: null, grace_days: 0 }, { id: B2, status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [
      { business_id: B1, user_id: OWN, role: 'owner', access: 'full' }, { business_id: B1, user_id: PRAC, role: 'editor', access: 'full' },
      { business_id: B1, user_id: STAFF, role: 'editor', access: 'full' }, { business_id: B1, user_id: CASH, role: 'editor', access: 'register' },
      { business_id: B1, user_id: VIEW, role: 'viewer', access: 'full' }, { business_id: B2, user_id: OTHER, role: 'owner', access: 'full' },
      { business_id: B1, user_id: AGENDA, role: 'editor', access: 'agenda' }],
    appointments: [{ id: 'ap-1', business_id: B1, lead_id: NOA, status: 'booked' }],   // Noa is in the calendar, Dana is not
    leads: [{ id: NOA, business_id: B1, name: 'נועה' }, { id: DANA, business_id: B1, name: 'דנה' }, { id: MICHAL, business_id: B2, name: 'מיכל' }],
    client_treatments: [
      { id: T_NOA, business_id: B1, lead_id: NOA, title: 'לייזר', area: 'רגליים', started_at: '2026-10-01', status: 'active', treatment_type_id: null },
      { id: T_MICHAL, business_id: B2, lead_id: MICHAL, title: 'מיצוק', area: '', started_at: '2026-10-02', status: 'active', treatment_type_id: null }],
    client_sessions: [
      { id: S_NOA, business_id: B1, treatment_id: T_NOA, lead_id: NOA, at: '2026-11-01T10:00:00Z', notes: 'טוב', by_user: OWN, cancelled_at: null, cancel_reason: '' },
      { id: S_MICHAL, business_id: B2, treatment_id: T_MICHAL, lead_id: MICHAL, at: '2026-11-02T10:00:00Z', notes: '', by_user: OTHER, cancelled_at: null, cancel_reason: '' }],
    client_package_uses: [], client_file_views: [],
  });
}
const missing = { code: 'PGRST202', message: 'Could not find the function' };
const notAllowed = { code: '42501', message: 'not allowed' };
before(() => {
  const db = () => fakeDb(tables);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => {
      const q = db().from(t);
      if (t === 'client_file_views') { const ins = q.insert.bind(q); q.insert = (row: any) => { events.push('log:direct'); return ins(row); }; }
      if (t === 'client_treatments' || t === 'client_sessions') events.push(`read:${t}`);
      return q;
    },
    auth: { getUser: async (t: string) => ({ data: { user: Object.keys(current).includes(t) ? { id: t } : null } }) },
    rpc: async (fn: string, a: any) => {
      calls.push({ fn, args: a });
      if (fn === 'business_for_user') return { data: current[a.uid] ?? null, error: null };
      if (fn === 'client_files_allowed_for') return { data: allowed.has(`${a.p_user}:${a.p_business}`), error: null };
      if (!migrated && /^client_(file_log_lead|session_add_as|session_cancel_as)$/.test(fn)) return { data: null, error: missing };
      const member = tables.business_members.find((m) => m.business_id === a.p_business && m.user_id === a.p_user);
      const inCal = (lead: string) => tables.appointments.some((x) => x.lead_id === lead && x.business_id === a.p_business);
      const fileOk = allowed.has(`${a.p_user}:${a.p_business}`);
      if (fn === 'client_file_log_lead') {
        const lead = tables.leads.find((l) => l.id === a.p_lead && l.business_id === a.p_business);
        if (!fileOk || !lead || (member?.access === 'agenda' && !inCal(a.p_lead))) return { data: null, error: notAllowed };
        tables.client_file_views.push({ business_id: a.p_business, user_id: a.p_user, lead_id: a.p_lead, object: 'client_file', object_id: a.p_lead, action: 'view' });
        events.push('log:rpc');
        return { data: 'v1', error: null };
      }
      const writer = (lead: string) => fileOk && member && member.role !== 'viewer' && (member.access !== 'agenda' || inCal(lead));
      if (fn === 'client_session_add_as') {
        if (!writer(a.p_lead)) return { data: null, error: notAllowed };
        if (a.p_package === PKG && tables.client_package_uses.length >= 1) return { data: null, error: { code: 'P0001', message: 'package_used_up' } };
        if (a.p_id && tables.client_sessions.some((s) => s.id === a.p_id)) return { data: a.p_id, error: null };
        const id = a.p_id ?? 'generated';
        tables.client_sessions.push({ id, business_id: a.p_business, treatment_id: a.p_treatment, lead_id: a.p_lead, at: a.p_at, notes: a.p_notes, by_user: a.p_user, cancelled_at: null, cancel_reason: '' });
        if (a.p_package) tables.client_package_uses.push({ business_id: a.p_business, package_id: a.p_package, session_id: id, returned_at: null });
        return { data: id, error: null };
      }
      if (fn === 'client_session_cancel_as') {
        const s = tables.client_sessions.find((x) => x.id === a.p_session && x.business_id === a.p_business);
        if (!s) return { data: false, error: null };
        if (!writer(s.lead_id)) return { data: null, error: notAllowed };
        if (s.cancelled_at) return { data: false, error: null };
        s.cancelled_at = 'now'; s.cancel_reason = a.p_reason;
        return { data: true, error: null };
      }
      return { data: null, error: null };
    },
  };
});
beforeEach(reset);

const get = async (user: string | null, lead: string) => {
  const { GET } = await import('../src/app/api/client-file/sessions/route');
  const r = await GET(new Request(`http://x/api/client-file/sessions?lead=${lead}`, { headers: user ? { authorization: `Bearer ${user}` } : {} }));
  return { status: r.status, body: await r.json() };
};
const post = async (user: string | null, body: unknown) => {
  const { POST } = await import('../src/app/api/client-file/sessions/route');
  const r = await POST(new Request('http://x/api/client-file/sessions', { method: 'POST', headers: user ? { authorization: `Bearer ${user}` } : {}, body: JSON.stringify(body) }));
  return { status: r.status, body: await r.json() };
};

test('read: the owner gets the treatments and sessions of the client — the view is logged FIRST, for this user, business and lead', async () => {
  const r = await get(OWN, NOA);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.treatments.map((t: any) => t.id), [T_NOA]);
  assert.deepEqual(r.body.sessions.map((s: any) => s.id), [S_NOA]);
  assert.equal(events[0], 'log:rpc', 'logged before any read');
  assert.ok(events.indexOf('read:client_treatments') > 0 && events.indexOf('read:client_sessions') > 0);
  const log = calls.find((c) => c.fn === 'client_file_log_lead')!;
  assert.deepEqual(log.args, { p_user: OWN, p_business: B1, p_lead: NOA });
  assert.equal(tables.client_file_views.length, 1);
});

test('read before migration 9100: the route writes the same log row itself', async () => {
  migrated = false;
  const r = await get(PRAC, NOA);
  assert.equal(r.status, 200);
  assert.equal(events[0], 'log:direct');
  assert.deepEqual(tables.client_file_views.map(({ id: _i, created_at: _c, ...r }) => r), [{ business_id: B1, user_id: PRAC, lead_id: NOA, object: 'client_file', object_id: NOA, action: 'view' }]);
});

test('read: refused — no session, another business\'s client, a member the owner did not mark, a cashier; nothing logged', async () => {
  assert.equal((await get(null, NOA)).status, 401);
  const cross = await get(OWN, MICHAL);
  assert.equal(cross.status, 404, 'a client of another business is "not found" — nothing told about it');
  assert.equal((await get(OTHER, NOA)).status, 404, 'the other business\'s owner cannot open our client');
  assert.equal((await get(STAFF, NOA)).status, 403);
  assert.equal((await get(CASH, NOA)).status, 403);
  assert.equal((await get(OWN, 'not-a-uuid')).status, 404);
  assert.equal(tables.client_file_views.length, 0);
  assert.ok(!events.some((e) => e.startsWith('read:')), 'nothing read');
});

test('read: "יומן בלבד" — a client in the calendar only; a viewer reads', async () => {
  assert.equal((await get(AGENDA, NOA)).status, 200);
  assert.equal((await get(AGENDA, DANA)).status, 404);
  assert.equal((await get(VIEW, NOA)).status, 200);
});

test('add: through client_session_add_as with the server\'s user and business (never the browser\'s), the device\'s id', async () => {
  const r = await post(OWN, { action: 'add', leadId: NOA, treatmentId: T_NOA, at: '2026-12-01T10:00:00Z', notes: '  הערה ', packageId: PKG, id: NEW_ID, business: B2, user: OTHER });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { id: NEW_ID, packageId: PKG });
  const c = calls.find((x) => x.fn === 'client_session_add_as')!;
  assert.equal(c.args.p_user, OWN); assert.equal(c.args.p_business, B1); assert.equal(c.args.p_id, NEW_ID); assert.equal(c.args.p_notes, 'הערה');
  // a retry of the same press: the same session, not a second one
  const again = await post(OWN, { action: 'add', leadId: NOA, treatmentId: T_NOA, at: '2026-12-01T10:00:00Z', packageId: null, id: NEW_ID });
  assert.equal(again.status, 200);
  assert.equal(tables.client_sessions.filter((s) => s.id === NEW_ID).length, 1);
  assert.equal(again.body.packageId, PKG, 'what was saved, not what was asked');
});

test('add: refused — another business\'s client, a viewer, an agenda member\'s client outside the calendar; a package refusal in Hebrew', async () => {
  assert.equal((await post(OWN, { action: 'add', leadId: MICHAL, treatmentId: T_MICHAL, id: NEW_ID })).status, 404);
  const v = await post(VIEW, { action: 'add', leadId: NOA, treatmentId: T_NOA, id: NEW_ID });
  assert.equal(v.status, 403); assert.equal(v.body.code, 'view_only');
  assert.equal((await post(AGENDA, { action: 'add', leadId: DANA, treatmentId: T_NOA, id: NEW_ID })).status, 404);
  assert.equal((await post(AGENDA, { action: 'add', leadId: NOA, treatmentId: T_NOA, id: NEW_ID })).status, 200, 'a calendar client — yes');
  tables.client_package_uses.push({ business_id: B1, package_id: PKG, session_id: 'x', returned_at: null });
  const used = await post(OWN, { action: 'add', leadId: NOA, treatmentId: T_NOA, packageId: PKG, id: '00000000-0000-4000-8000-0000000000ab' });
  assert.equal(used.status, 400); assert.equal(used.body.message, 'לא נשארו טיפולים בחבילה הזו.');
  assert.ok(!/package_used_up/.test(JSON.stringify(used.body)), 'never the database\'s words');
});

test('add / cancel before migration 9100: 409 legacy (the card writes as before)', async () => {
  migrated = false;
  const a = await post(OWN, { action: 'add', leadId: NOA, treatmentId: T_NOA, id: NEW_ID });
  assert.equal(a.status, 409); assert.equal(a.body.code, 'legacy');
  const c = await post(OWN, { action: 'cancel', sessionId: S_NOA, reason: 'x' });
  assert.equal(c.status, 409); assert.equal(c.body.code, 'legacy');
  assert.equal(tables.client_sessions.find((s) => s.id === S_NOA)!.cancelled_at, null);
});

test('cancel: once; another business\'s session is not found; a viewer never', async () => {
  assert.equal((await post(OWN, { action: 'cancel', sessionId: S_MICHAL, reason: 'x' })).status, 404);
  assert.equal(tables.client_sessions.find((s) => s.id === S_MICHAL)!.cancelled_at, null);
  assert.equal((await post(VIEW, { action: 'cancel', sessionId: S_NOA })).status, 403);
  const ok = await post(PRAC, { action: 'cancel', sessionId: S_NOA, reason: ' לא הגיעה ' });
  assert.equal(ok.status, 200);
  const c = calls.find((x) => x.fn === 'client_session_cancel_as')!;
  assert.deepEqual(c.args, { p_user: PRAC, p_business: B1, p_session: S_NOA, p_reason: 'לא הגיעה' });
  const twice = await post(PRAC, { action: 'cancel', sessionId: S_NOA });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.message, 'הטיפול כבר בוטל, או שאין הרשאה.');
  assert.equal((await post(OWN, { action: 'nope' })).status, 400);
});
