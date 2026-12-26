/**
 * 2.159.0 QA — gaps of tests/staff-ledger.test.ts: every action of /api/staff-ledger refused for a cashier (also one linked to a
 * practitioner), a viewer (also linked) and Karin with another practitioner's id; amounts as typed, through the route; writes in
 * a locked month; a retry with a changed payload; received_by spoofed; by_receiver adds up to the total; client.scrub ("delete from everyone")
 * refused to everyone but the owner of that business, and changing nothing but the name. Synthetic data only.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { ledgerRpc, LEDGER_FUNCTIONS } from './ledger-model';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import { toAgorot } from '../src/features/staff-ledger/ledger';

// ---- the routes -----------------------------------------------------------------------------------------------------------
const OWN = 'user-own', KARIN = 'user-karin', CAL2 = 'user-cal2', CASH = 'user-cash', VIEW = 'user-view', OTHER = 'user-other', AGENDA = 'user-agenda';
const B1 = '00000000-0000-4000-8000-00000000d001', B2 = '00000000-0000-4000-8000-00000000d002';
const S_KARIN = '00000000-0000-4000-8000-0000000000a1', S_DANA = '00000000-0000-4000-8000-0000000000a2', S_B2 = '00000000-0000-4000-8000-0000000000a3';
const NOA = '00000000-0000-4000-8000-0000000000b1', MICHAL = '00000000-0000-4000-8000-0000000000b2';
const A1 = '00000000-0000-4000-8000-0000000000c1', A2 = '00000000-0000-4000-8000-0000000000c2';
const L1 = '00000000-0000-4000-8000-0000000000e1', L2 = '00000000-0000-4000-8000-0000000000e2', L3 = '00000000-0000-4000-8000-0000000000e3';
const TODAY = '2026-12-26';
const tables: Record<string, any[]> = {};
const current: Record<string, string> = { [OWN]: B1, [KARIN]: B1, [CAL2]: B1, [CASH]: B1, [VIEW]: B1, [OTHER]: B2, [AGENDA]: B1 };
const calls: { fn: string; args: any }[] = [];
let installed = true;
let failNext: { code?: string; message: string } | null = null;

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  calls.length = 0; installed = true; failNext = null;
  resetRateLimits();
  Object.assign(tables, {
    profiles: Object.keys(current).map((id) => ({ id, is_super_admin: false })),
    businesses: [{ id: B1, status: 'active', paid_until: null, grace_days: 0 }, { id: B2, status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [
      { business_id: B1, user_id: OWN, role: 'owner', access: 'full' }, { business_id: B1, user_id: KARIN, role: 'editor', access: 'calendar' },
      { business_id: B1, user_id: CAL2, role: 'editor', access: 'calendar' }, { business_id: B1, user_id: CASH, role: 'editor', access: 'register' },
      { business_id: B1, user_id: VIEW, role: 'viewer', access: 'full' }, { business_id: B2, user_id: OTHER, role: 'owner', access: 'full' },
      { business_id: B1, user_id: AGENDA, role: 'editor', access: 'agenda' }],
    lead_staff: [
      { id: S_KARIN, business_id: B1, name: 'קרין בדיקה', active: true, practitioner: true, member_user_id: KARIN },
      { id: S_DANA, business_id: B1, name: 'דנה בדיקה', active: true, practitioner: true, member_user_id: CAL2 },
      { id: S_B2, business_id: B2, name: 'אחרת', active: true, practitioner: true, member_user_id: null }],
    staff_ledger_settings: [{ business_id: B1, enabled: true, day_fee: 350, staff_ids: [S_KARIN] }],
    staff_ledger_days: [], staff_ledger_lines: [], staff_ledger_months: [],
    leads: [{ id: NOA, business_id: B1, name: 'נועה בדיקה' }, { id: MICHAL, business_id: B2, name: 'מיכל' }],
    booking_services: [],
    appointments: [
      { id: A1, business_id: B1, staff_id: S_KARIN, lead_id: NOA, name: 'נועה', service_name: 'לייזר רגליים', status: 'done', start_at: '2026-12-26T08:00:00Z', end_at: '2026-12-26T09:00:00Z' },
      { id: A2, business_id: B1, staff_id: S_DANA, lead_id: NOA, name: 'נועה', service_name: 'פנים', status: 'done', start_at: '2026-12-26T10:00:00Z', end_at: '2026-12-26T11:00:00Z' }],
    client_packages: [{ id: 'pkg', business_id: B1, name: 'לייזר 6' }],
    client_package_uses: [{ id: 'u', business_id: B1, package_id: 'pkg', appointment_id: A1, returned_at: null }],
  });
}
const rpc = async (fn: string, a: any) => {
  calls.push({ fn, args: a });
  if (fn === 'business_for_user') return { data: current[a.uid] ?? null, error: null };
  if (LEDGER_FUNCTIONS.test(fn)) {
    if (!installed) return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
    if (failNext) { const e = failNext; failNext = null; return { data: null, error: e }; }
    return ledgerRpc(tables, fn, a, TODAY);
  }
  return { data: null, error: null };
};
before(() => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => fakeDb(tables).from(t),
    auth: { getUser: async (t: string) => ({ data: { user: Object.keys(current).includes(t) ? { id: t } : null } }) },
    rpc,
  };
});
beforeEach(reset);

const out = async (r: Response) => ({ status: r.status, body: await r.json() as any });
const get = async (user: string | null, q: string) => {
  const { GET } = await import('../src/app/api/staff-ledger/route');
  return out(await GET(new Request(`http://x/api/staff-ledger?${q}`, { headers: user ? { authorization: `Bearer ${user}` } : {} })));
};
const post = async (user: string | null, body: unknown) => {
  const { POST } = await import('../src/app/api/staff-ledger/route');
  return out(await POST(new Request('http://x/api/staff-ledger', { method: 'POST', headers: user ? { authorization: `Bearer ${user}` } : {}, body: JSON.stringify(body) })));
};
const lastArgs = (fn: string) => calls.filter((c) => c.fn === fn).at(-1)!.args;

const ID = (n: number) => `00000000-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`;
const writes = () => calls.filter((c) => LEDGER_FUNCTIONS.test(c.fn));
const actions = (staff: string) => [
  { action: 'day.set', staff, day: TODAY, worked: true },
  { action: 'day.fee', staff, day: TODAY, fee: '400' },
  { action: 'line.add', id: ID(1), staff, day: TODAY, client: 'x', amount: '10', method: 'cash' },
  { action: 'line.cancel', id: L1 },
  { action: 'month.approve', staff, month: '2026-12' },
  { action: 'month.reopen', staff, month: '2026-12', reason: 'בדיקה' },
  { action: 'settings', dayFee: '1', staffIds: [staff] },
  { action: 'client.scrub', leadId: NOA },
];
const snapshot = () => JSON.stringify([tables.staff_ledger_days, tables.staff_ledger_lines, tables.staff_ledger_months, tables.staff_ledger_settings]);
const seedLine = () => post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, client: 'x', amount: '50', method: 'cash' });

test('qa: a cashier and a viewer linked to the practitioner — every read and write 403, before the ledger functions', async () => {
  assert.equal((await seedLine()).status, 200);
  for (const who of [CASH, VIEW]) {
    tables.lead_staff[0].member_user_id = who;
    const before = snapshot(), n = writes().length;
    for (const q of ['me=1', `staff=${S_KARIN}&day=${TODAY}`, `staff=${S_KARIN}&month=2026-12`]) assert.equal((await get(who, q)).status, 403, `${who} ${q}`);
    for (const b of actions(S_KARIN)) assert.equal((await post(who, b)).status, 403, `${who} ${b.action}`);
    assert.equal(writes().length, n, 'no ledger function was called');
    assert.equal(snapshot(), before);
  }
});

test('qa: Karin with another practitioner\'s id (in the ledger) — every action refused, nothing written', async () => {
  tables.staff_ledger_settings[0].staff_ids = [S_KARIN, S_DANA];
  assert.equal((await post(CAL2, { action: 'line.add', id: L1, staff: S_DANA, day: TODAY, client: 'x', amount: '50', method: 'cash' })).status, 200);
  const before = snapshot();
  for (const b of actions(S_DANA).filter((x) => x.action !== 'client.scrub')) assert.equal((await post(KARIN, b)).status, 403, b.action);
  assert.equal((await get(KARIN, `staff=${S_DANA}&month=2026-12`)).status, 403);
  // her own staff id with the id of the other's line: refused too
  assert.equal((await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, client: 'x', amount: '50', method: 'cash' })).status, 403);
  assert.equal(snapshot(), before);
});

test('qa: amounts through the route — thousands separator, 3 decimals, zero, negative refused; comma / ₪ accepted', async () => {
  const add = (n: number, amount: string) => post(KARIN, { action: 'line.add', id: ID(n), staff: S_KARIN, day: TODAY, client: 'x', amount, method: 'cash' });
  let n = 10;
  for (const a of ['1,200', '1.200', '12.345', '0', '0.00', '-5', '1000000.01', '1e3', 'abc', '']) assert.equal((await add(n++, a)).status, 400, `"${a}"`);
  assert.equal(tables.staff_ledger_lines.length, 0);
  for (const [a, want] of [['1200', 1200], ['12,5', 12.5], [' ₪ 80 ', 80], ['1000000', 1000000]] as const) {
    assert.equal((await add(n++, a)).status, 200, a);
    assert.equal(tables.staff_ledger_lines.at(-1).amount, want);
  }
  assert.equal(toAgorot('0.01'), 1);
});

test('qa: a locked month — every write through the route refused, and a retry of a written line still answers its id', async () => {
  await post(KARIN, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: true });
  await seedLine();
  assert.equal((await post(OWN, { action: 'month.approve', staff: S_KARIN, month: '2026-12' })).status, 200);
  const before = snapshot();
  for (const [who, b] of [
    [KARIN, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: false }],
    [OWN, { action: 'day.set', staff: S_KARIN, day: '2026-12-01', worked: true }],
    [OWN, { action: 'day.fee', staff: S_KARIN, day: TODAY, fee: '1' }],
    [OWN, { action: 'line.add', id: ID(2), staff: S_KARIN, day: '2026-12-01', client: 'x', amount: '10', method: 'cash' }],
    [OWN, { action: 'line.cancel', id: L1 }],
  ] as const) {
    const r = await post(who, b);
    assert.equal(r.status, 400, b.action); assert.match(r.body.message, /נעול/);
  }
  const retry = await seedLine();
  assert.equal(retry.status, 200); assert.equal(retry.body.id, L1);
  assert.equal(snapshot(), before);
});

test('qa: the same line id again with other values — one line, as first written', async () => {
  await seedLine();
  const r = await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, client: 'y', amount: '999', method: 'bit' });
  assert.equal(r.status, 200);
  assert.equal(tables.staff_ledger_lines.length, 1); assert.equal(tables.staff_ledger_lines[0].amount, 50);
});

test('qa: received_by spoofed or invalid — 400, nothing written; other spellings of the field are ignored', async () => {
  let n = 40;
  const add = (extra: Record<string, unknown>) => post(KARIN, { action: 'line.add', id: ID(n++), staff: S_KARIN, day: TODAY, client: 'x', amount: '10', method: 'cash', ...extra });
  for (const receivedBy of ['OWNER', 'Staff', '', ' owner', 'בעלת העסק', OWN, 1, 0, true, false, ['owner'], { who: 'owner' }]) {
    assert.equal((await add({ receivedBy })).status, 400, JSON.stringify(receivedBy));
  }
  assert.equal(tables.staff_ledger_lines.length, 0);
  assert.equal((await add({ received_by: 'owner', p_received_by: 'owner' })).status, 200);
  assert.equal(tables.staff_ledger_lines.at(-1).received_by, 'staff', 'only receivedBy counts');
  assert.equal((await add({ receivedBy: null })).status, 200);
  assert.equal(tables.staff_ledger_lines.at(-1).received_by, 'staff');
});

test('qa: by_receiver adds up to the total (day and month, per method, in agorot); cancelled lines in neither', async () => {
  const methods = ['cash', 'bit', 'paybox', 'credit', 'transfer'];
  for (let i = 0; i < 20; i++) {
    const r = await post(KARIN, { action: 'line.add', id: ID(50 + i), staff: S_KARIN, day: TODAY, client: 'x', amount: `${10 + i}.5`, method: methods[i % 5], receivedBy: i % 3 ? 'staff' : 'owner' });
    assert.equal(r.status, 200);
  }
  await post(KARIN, { action: 'line.cancel', id: ID(50) });
  await post(KARIN, { action: 'line.cancel', id: ID(51) });
  for (const t of [(await get(OWN, `staff=${S_KARIN}&day=${TODAY}`)).body.day.lines, (await get(OWN, `staff=${S_KARIN}&month=2026-12`)).body.month.lines]) assert.equal(t.length, 20);
  const totals = (await get(OWN, `staff=${S_KARIN}&month=2026-12`)).body.month.totals;
  const { staff, owner } = totals.byReceiver;
  assert.equal(totals.count, 18); assert.equal(staff.count + owner.count, 18);
  assert.equal(staff.total + owner.total, totals.total);
  for (const m of methods) assert.equal(staff.byMethod[m] + owner.byMethod[m], totals.byMethod[m], m);
  assert.equal(totals.total, Array.from({ length: 18 }, (_, i) => (12 + i) * 100 + 50).reduce((a, b) => a + b, 0));
});

test('qa: client.scrub — the practitioner, other members and another business never; the owner changes the name and client card only', async () => {
  await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '800', method: 'cash', note: 'n' });
  await post(KARIN, { action: 'line.add', id: L2, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '200', method: 'paybox', receivedBy: 'owner' });
  await post(KARIN, { action: 'line.cancel', id: L2, reason: 'r' });
  await post(OWN, { action: 'month.approve', staff: S_KARIN, month: '2026-12' });
  const before = snapshot();
  for (const who of [KARIN, CAL2, AGENDA, CASH, VIEW]) assert.equal((await post(who, { action: 'client.scrub', leadId: NOA })).status, 403, who);
  assert.equal((await post(null, { action: 'client.scrub', leadId: NOA })).status, 401);
  // another business's owner: asked in her own business (a businessId sent by the browser is ignored) — nothing of B1 moves
  const other = await post(OTHER, { action: 'client.scrub', leadId: NOA, business: B1, p_business: B1 });
  assert.equal(other.body.count, 0); assert.equal(lastArgs('staff_ledger_client_scrub_as').p_business, B2);
  assert.equal((await post(OWN, { action: 'client.scrub', leadId: 'nope' })).status, 400);
  assert.equal(snapshot(), before);
  assert.ok(tables.appointments.every((x) => x.name === 'נועה'), 'a refused scrub leaves the appointments as they were');
  const rest = () => JSON.stringify(tables.staff_ledger_lines.map(({ client_name, lead_id, ...l }) => l));
  const unchanged = rest();
  const r = await post(OWN, { action: 'client.scrub', leadId: NOA });
  // the SQL (round 3) counts the rows it changed: her 2 lines and her 2 appointments (whose name / phone / email go too)
  assert.equal(r.status, 200); assert.equal(r.body.count, 2 + tables.appointments.filter((x) => x.lead_id === NOA).length);
  assert.ok(tables.appointments.filter((x) => x.lead_id === NOA).every((x) => x.name === 'לקוח/ה שנמחק/ה' && x.phone === '' && x.email === ''));
  assert.equal(rest(), unchanged, 'amounts, methods, receivers, notes, cancellations: as before');
  assert.ok(tables.staff_ledger_lines.every((l) => l.client_name === 'לקוח/ה שנמחק/ה' && l.lead_id === null));
});
