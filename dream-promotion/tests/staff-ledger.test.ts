/**
 * 2.159.0 — "סגירת יום" (migration 20261227009400): the pure rules (features/staff-ledger/ledger.ts), the caller
 * (lib/server/staff-ledger.ts) and the route /api/staff-ledger with an in-memory database (tests/ledger-model.ts, as the SQL
 * reads) — before 9400 nothing; the business is the server's; the owner all, the practitioner her own only; a cashier, a viewer,
 * another member and another business never; the amounts as typed on a phone; a locked month; the database's text never shown.
 * Synthetic data only.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { clientDeleteRpc, ledgerRpc, LEDGER_FUNCTIONS } from './ledger-model';
import { resetRateLimits } from '../src/lib/server/rate-limit';
import { GENERIC_FAIL } from '../src/lib/server/fail';
import {
  amountProblem, dayLabel, isDay, isMonth, ledgerRefusal, lineProblems, linesOf, methodHe, monthLabel, notHeld, reasonProblem, shiftDay,
  shiftMonth, showLedger, toAgorot, toDay, toMe, toMonth, toShekels, totalsOf, usedMethods, LEDGER_NOT_ALLOWED,
  isReceiver, ownerLabelProblem, receiverName, toLine, OWNER_LABEL_DEFAULT,
} from '../src/features/staff-ledger/ledger';

// ---- the pure rules ---------------------------------------------------------------------------------------------------------
test('ledger: amounts as typed — a dot or a comma, up to 2 digits, whole agorot', () => {
  assert.equal(toAgorot('120'), 12000);
  assert.equal(toAgorot('120.5'), 12050);
  assert.equal(toAgorot('120,5'), 12050, 'a comma is the decimal point');
  assert.equal(toAgorot('0.1'), 10);
  assert.equal(toAgorot(' ₪ 1300 '), 130000);
  for (const bad of ['', 'abc', '1.234', '1,200.50', '-5', '1e3', '12.', '.5']) assert.equal(toAgorot(bad), null, bad);
  assert.equal(toShekels(12050), 120.5);
  assert.equal(toShekels(toAgorot('0.29')!), 0.29, 'never 0.28999');
  assert.equal(amountProblem('100'), null);
  assert.match(amountProblem('0')!, /יותר מ-0/);
  assert.equal(amountProblem('0', { zero: true }), null, 'a day fee may be 0');
  assert.match(amountProblem('')!, /סכום/);
  assert.match(amountProblem('1,200')!, /ספרות/, '"1,200" is 1.200 — refused, not guessed');
  assert.match(amountProblem('1000001')!, /גדול/);
  assert.equal(amountProblem('1000000'), null);
  assert.match(amountProblem('100001', { zero: true, max: 10_000_000 })!, /גדול/);
});

test('ledger: methods, dates, labels, what to show', () => {
  assert.deepEqual(['cash', 'bit', 'paybox', 'credit', 'transfer'].map(methodHe), ['מזומן', 'ביט', 'פייבוקס', 'אשראי', 'העברה']);
  assert.equal(monthLabel('2026-12'), 'דצמבר 2026');
  assert.equal(shiftMonth('2026-12', 1), '2027-01'); assert.equal(shiftMonth('2027-01', -1), '2026-12');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(dayLabel('2026-12-26'), 'יום שבת, 26.12.2026');
  assert.equal(isDay('2026-02-30'), false); assert.equal(isDay('2026-02-28'), true); assert.equal(isMonth('2026-13'), false);
  assert.equal(showLedger(null), false);
  assert.equal(showLedger(toMe({ enabled: true, is_owner: true, day_fee: 350, staff: [] })), false, 'no practitioner to open — no entry');
  assert.equal(showLedger(toMe({ enabled: false, staff: [{ id: 's', name: 'x' }] })), false);
  assert.equal(showLedger(toMe({ enabled: true, staff: [{ id: 's', name: 'x' }] })), true);
  assert.equal(notHeld('cancelled'), true); assert.equal(notHeld('no_show'), true); assert.equal(notHeld('done'), false);
});

test('ledger: totals by method — cancelled lines never count, agorot exact', () => {
  const lines = [
    { amount: 10, method: 'cash', cancelledAt: null }, { amount: 20, method: 'cash', cancelledAt: null },
    { amount: 130000, method: 'credit', cancelledAt: null }, { amount: 500, method: 'bit', cancelledAt: '2026-12-26T10:00:00Z' },
    { amount: 99, method: 'weird', cancelledAt: null },
  ];
  const t = totalsOf(lines);
  assert.equal(t.byMethod.cash, 30); assert.equal(t.byMethod.credit, 130000); assert.equal(t.byMethod.bit, 0);
  assert.equal(t.total, 130030);
  assert.deepEqual(usedMethods(t).map((m) => m.id), ['cash', 'credit']);
});

test('ledger: a new line — the amount, the method, a name when not in the calendar', () => {
  const ok = { appointmentId: 'a1', client: '', amount: '120', method: 'cash', note: '' };
  assert.deepEqual(lineProblems(ok), []);
  assert.match(lineProblems({ ...ok, appointmentId: null })[0], /שם/);
  assert.deepEqual(lineProblems({ ...ok, appointmentId: null, client: 'לקוחה בדיקה' }), []);
  assert.equal(lineProblems({ ...ok, method: 'card' }).length, 1, 'only the five methods');
  assert.equal(lineProblems({ ...ok, amount: '1.234' }).length, 1);
  assert.equal(lineProblems({ ...ok, note: 'א'.repeat(201) }).length, 1);
  assert.equal(reasonProblem('', false), null); assert.match(reasonProblem('', true)!, /סיבה/); assert.match(reasonProblem('א', true)!, /2/);
  assert.equal(reasonProblem('א'.repeat(301), false) !== null, true);
});

test('ledger: the database\'s answers read defensively; its refusals in Hebrew', () => {
  const day = toDay({ locked: false, day: { worked: true, day_fee: 350, note: '', cancelled_at: null },
    appointments: [{ id: 'b', start_at: '2026-12-26T09:00:00Z', status: 'done', client_name: 'ב', card: { package_id: 'p', name: 'לייזר' } },
      { id: 'a', start_at: '2026-12-26T07:00:00Z', status: 'cancelled', client_name: 'א', card: null }],
    lines: [{ id: 'l2', appointment_id: 'b', amount: '120.50', method: 'cash', created_at: '2', cancelled_at: null },
      { id: 'l1', appointment_id: 'b', amount: 200, method: 'bit', created_at: '1', cancelled_at: 'x' }] });
  assert.equal(day.worked, true); assert.equal(day.dayFee, 35000);
  assert.deepEqual(day.appointments.map((a) => a.id), ['a', 'b'], 'by the hour');
  assert.equal(day.appointments[1].card, 'לייזר'); assert.equal(day.appointments[0].card, '');
  assert.equal(day.lines[0].amount, 12050);
  assert.deepEqual(linesOf(day.lines, 'b').map((l) => l.id), ['l2', 'l1'], 'active first');
  assert.equal(toDay({ day: { worked: false, day_fee: null } }).dayFee, null, 'no row: the settings\' fee is shown');
  const m = toMonth({ days: [{ date: '2026-12-02', day_fee: 400 }, { date: '2026-12-01', day_fee: 350 }], lines: [{ id: 'x', day: '2026-12-01', amount: 100, method: 'cash' }],
    punches: [{ date: '2026-12-01', client_name: 'נ', card_name: 'לייזר' }], approval: { locked: true, approved_at: '2026-12-31T20:00:00Z' } });
  assert.equal(m.count, 2); assert.equal(m.fees, 75000); assert.equal(m.days[0].date, '2026-12-01');
  assert.equal(m.totals.total, 10000); assert.equal(m.locked, true); assert.equal(m.punches[0].card, 'לייזר');
  assert.equal(toMonth({ approval: { locked: false, approved_at: 'a', reopened_at: 'b' } }).locked, false, 'reopened');
  assert.equal(toMe([{ enabled: true, is_owner: false, day_fee: '350.00', staff: [{ id: 's', name: 'קרין' }] }]).dayFee, 35000, 'a row as well as an object');

  assert.equal(ledgerRefusal({ code: '42501', message: 'not allowed' }), LEDGER_NOT_ALLOWED);
  assert.match(ledgerRefusal({ code: '55000', message: 'ledger_month_locked: the month was approved' })!, /נעול/);
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_not_approved: the month is not approved' })!, /לא אושר/);
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_reason: a reason is required (2–300 characters)' })!, /סיבה/);
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_day_future: not a day after today' })!, /עוד לא הגיע/);
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_day_not_worked: the day is not marked worked' })!, /עבדתי היום/);
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_appointment: an appointment of this practitioner on this day' })!, /התור/);
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_client_name: the client\'s name (up to 120 characters)' })!, /שם/);
  assert.equal(ledgerRefusal({ code: 'XX000', message: 'relation "staff_ledger_lines" secret' }), null, 'unknown: the generic message');
});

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
let deleteInstalled = true;
let failNext: { code?: string; message: string } | null = null;

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  calls.length = 0; installed = true; deleteInstalled = true; failNext = null;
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
  if (fn === 'client_delete_as') {
    if (!deleteInstalled) return { data: null, error: { code: 'PGRST202', message: 'function not found' } };
    if (failNext) { const e = failNext; failNext = null; return { data: null, error: e }; }
    return clientDeleteRpc(tables, a, installed);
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

test('route: who sees "סגירת יום" — the owner all, Karin her own, nobody else; before 9400 nothing', async () => {
  const own = await get(OWN, 'me=1');
  assert.equal(own.status, 200);
  assert.deepEqual(own.body, { enabled: true, isOwner: true, dayFee: 35000, staff: [{ id: S_KARIN, name: 'קרין בדיקה' }], ownerLabel: OWNER_LABEL_DEFAULT });
  assert.equal(lastArgs('staff_ledger_me_as').p_business, B1, 'the server\'s business');
  const karin = await get(KARIN, 'me=1');
  assert.equal(karin.body.enabled, true); assert.equal(karin.body.isOwner, false); assert.deepEqual(karin.body.staff.map((s: any) => s.id), [S_KARIN]);
  assert.equal((await get(CAL2, 'me=1')).body.enabled, false, 'another calendar member: not in the ledger — nothing');
  assert.equal((await get(OTHER, 'me=1')).body.enabled, false, 'another business: off');
  assert.equal((await get(AGENDA, 'me=1')).body.enabled, false, 'an agenda member who is not the practitioner');
  assert.equal((await get(CASH, 'me=1')).status, 403, 'never a cashier');
  assert.equal((await get(VIEW, 'me=1')).status, 403, 'never a viewer');
  assert.equal((await get(null, 'me=1')).status, 401);
  installed = false;
  const before = await get(OWN, 'me=1');
  assert.equal(before.status, 404); assert.equal(before.body.code, 'not_ready');
});

test('route: the day — her appointments, "סדרה", the lines; another practitioner\'s day refused', async () => {
  const r = await get(KARIN, `staff=${S_KARIN}&day=${TODAY}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.day.appointments.map((a: any) => a.id), [A1], 'only her appointments');
  assert.equal(r.body.day.appointments[0].card, 'לייזר 6', 'punched from a card: "סדרה"');
  assert.equal(r.body.day.appointments[0].client, 'נועה בדיקה');
  const no = await get(KARIN, `staff=${S_DANA}&day=${TODAY}`);
  assert.equal(no.status, 403); assert.equal(no.body.message, LEDGER_NOT_ALLOWED);
  assert.equal((await get(CAL2, `staff=${S_KARIN}&day=${TODAY}`)).status, 403, 'another member never opens Karin\'s');
  assert.equal((await get(OTHER, `staff=${S_KARIN}&day=${TODAY}`)).status, 403, 'another business: its own business is asked — and refused');
  assert.equal(lastArgs('staff_ledger_day_as').p_business, B2, 'never a business sent by the browser');
  assert.equal((await get(OWN, `staff=${S_KARIN}&day=2026-02-30`)).status, 400);
  assert.equal((await get(OWN, `staff=nope&day=${TODAY}`)).status, 400);
  assert.equal((await get(OWN, `staff=${S_KARIN}&month=2026-13`)).status, 400);
});

test('route: a working day, lines (several to one appointment, one not in the calendar), cancel, the fee (owner)', async () => {
  assert.equal((await post(KARIN, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: true })).status, 200);
  assert.equal(tables.staff_ledger_days[0].day_fee, 350, 'the settings\' fee is kept on the day');
  assert.equal((await post(KARIN, { action: 'day.set', staff: S_KARIN, day: '2026-12-27', worked: true })).status, 400, 'not a day after today');
  assert.equal((await post(KARIN, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: 'yes' })).status, 400);

  const add = (who: string, p: Record<string, unknown>) => post(who, { action: 'line.add', staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: 'נועה', method: 'credit', note: '', ...p });
  const r1 = await add(KARIN, { id: L1, amount: '600' });
  assert.equal(r1.status, 200); assert.equal(r1.body.id, L1);
  assert.equal(lastArgs('staff_ledger_line_add_as').p_amount, 600);
  assert.equal((await add(KARIN, { id: L1, amount: '600' })).status, 200, 'a retry is the same line');
  assert.equal(tables.staff_ledger_lines.length, 1);
  assert.equal((await add(KARIN, { id: L2, amount: '160,5', method: 'cash', note: '200 ₪ לשגית' })).status, 200, 'a second line to the same appointment');
  assert.equal(lastArgs('staff_ledger_line_add_as').p_amount, 160.5, 'a comma decimal');
  const walkIn = await post(KARIN, { action: 'line.add', id: L3, staff: S_KARIN, day: TODAY, appointmentId: null, leadId: null, client: 'לקוחה מזדמנת', amount: '120', method: 'paybox', note: '' });
  assert.equal(walkIn.status, 200);
  const noName = await post(KARIN, { action: 'line.add', id: '00000000-0000-4000-8000-0000000000e4', staff: S_KARIN, day: TODAY, appointmentId: null, client: ' ', amount: '120', method: 'cash' });
  assert.equal(noName.status, 400); assert.match(noName.body.message, /שם/);
  for (const bad of [{ amount: '1.234' }, { amount: '0' }, { amount: '1,200' }, { method: 'card' }, { id: 'nope' }, { appointmentId: 'x' }]) {
    assert.equal((await add(KARIN, { id: '00000000-0000-4000-8000-0000000000e5', amount: '10', ...bad })).status, 400, JSON.stringify(bad));
  }
  const dana = await add(KARIN, { id: '00000000-0000-4000-8000-0000000000e6', amount: '10', appointmentId: A2 });
  assert.equal(dana.status, 400); assert.match(dana.body.message, /התור/, 'not her appointment');
  assert.equal((await post(CAL2, { action: 'line.add', id: '00000000-0000-4000-8000-0000000000e7', staff: S_KARIN, day: TODAY, client: 'x', amount: '10', method: 'cash' })).status, 403);

  const day = await get(KARIN, `staff=${S_KARIN}&day=${TODAY}`);
  assert.equal(day.body.day.lines.length, 3);
  assert.equal((await post(KARIN, { action: 'line.cancel', id: L2, reason: 'נרשם פעמיים' })).status, 200);
  assert.equal(tables.staff_ledger_lines.find((l) => l.id === L2).cancel_reason, 'נרשם פעמיים');
  assert.equal((await post(CAL2, { action: 'line.cancel', id: L1 })).status, 403);
  assert.equal((await post(KARIN, { action: 'line.cancel', id: L1, reason: 'א'.repeat(301) })).status, 400);

  // the fee of the day: the owner only
  const karinFee = await post(KARIN, { action: 'day.fee', staff: S_KARIN, day: TODAY, fee: '400' });
  assert.equal(karinFee.status, 403);
  assert.equal((await post(OWN, { action: 'day.fee', staff: S_KARIN, day: TODAY, fee: '400', reason: 'יום לייזר' })).status, 200);
  assert.equal(tables.staff_ledger_days[0].day_fee, 400);
  assert.equal((await post(OWN, { action: 'day.fee', staff: S_KARIN, day: TODAY, fee: '100001' })).status, 400);
  const notWorked = await post(OWN, { action: 'day.fee', staff: S_KARIN, day: '2026-12-20', fee: '400' });
  assert.equal(notWorked.status, 400); assert.match(notWorked.body.message, /עבדתי היום/);
});

test('route: the month — days × fee, totals, punches; approve (owner) locks it, reopen needs a reason', async () => {
  await post(KARIN, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: true });
  await post(KARIN, { action: 'day.set', staff: S_KARIN, day: '2026-12-24', worked: true });
  await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '1300', method: 'credit', note: '' });
  await post(KARIN, { action: 'line.add', id: L2, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '120', method: 'cash', note: '' });
  const m = await get(KARIN, `staff=${S_KARIN}&month=2026-12`);
  assert.equal(m.status, 200);
  assert.equal(lastArgs('staff_ledger_month_as').p_month, '2026-12-01');
  assert.equal(m.body.month.count, 2); assert.equal(m.body.month.fees, 70000);
  assert.equal(m.body.month.totals.byMethod.credit, 130000); assert.equal(m.body.month.totals.total, 142000);
  assert.equal(m.body.month.punches.length, 1); assert.equal(m.body.month.punches[0].card, 'לייזר 6');
  assert.equal(m.body.month.locked, false);

  assert.equal((await post(KARIN, { action: 'month.approve', staff: S_KARIN, month: '2026-12' })).status, 403, 'Karin never approves');
  assert.equal((await post(OWN, { action: 'month.approve', staff: S_KARIN, month: '2027-01' })).status, 400, 'not a month after this one');
  assert.equal((await post(OWN, { action: 'month.approve', staff: S_KARIN, month: '2026-12' })).status, 200);
  assert.equal((await get(KARIN, `staff=${S_KARIN}&month=2026-12`)).body.month.locked, true);
  assert.equal((await get(KARIN, `staff=${S_KARIN}&day=${TODAY}`)).body.day.locked, true);
  const late = await post(KARIN, { action: 'line.add', id: L3, staff: S_KARIN, day: TODAY, appointmentId: null, client: 'x', amount: '10', method: 'cash', note: '' });
  assert.equal(late.status, 400); assert.match(late.body.message, /נעול/, 'after approval: read-only');
  assert.equal((await post(KARIN, { action: 'line.cancel', id: L1 })).status, 400);

  const noWhy = await post(OWN, { action: 'month.reopen', staff: S_KARIN, month: '2026-12', reason: ' ' });
  assert.equal(noWhy.status, 400); assert.match(noWhy.body.message, /סיבה/);
  assert.equal((await post(KARIN, { action: 'month.reopen', staff: S_KARIN, month: '2026-12', reason: 'תיקון' })).status, 403);
  assert.equal((await post(OWN, { action: 'month.reopen', staff: S_KARIN, month: '2026-12', reason: 'תיקון סכום' })).status, 200);
  assert.equal((await get(OWN, `staff=${S_KARIN}&month=2026-12`)).body.month.locked, false);
  const again = await post(OWN, { action: 'month.reopen', staff: S_KARIN, month: '2026-12', reason: 'שוב' });
  assert.equal(again.status, 400); assert.match(again.body.message, /לא אושר/);
});

test('route: the settings (owner only), unknown actions, the database\'s own text never shown', async () => {
  assert.equal((await post(KARIN, { action: 'settings', dayFee: '400', staffIds: [S_KARIN] })).status, 403);
  assert.equal((await post(OWN, { action: 'settings', dayFee: '400', staffIds: [S_KARIN, S_DANA] })).status, 200);
  assert.deepEqual(tables.staff_ledger_settings[0].staff_ids, [S_KARIN, S_DANA].sort()); assert.equal(tables.staff_ledger_settings[0].day_fee, 400);
  assert.equal((await get(CAL2, 'me=1')).body.enabled, true, 'Dana now keeps her own');
  const otherBiz = await post(OWN, { action: 'settings', dayFee: '400', staffIds: [S_B2] });
  assert.equal(otherBiz.status, 400, 'a practitioner of another business never');
  assert.equal((await post(OWN, { action: 'settings', dayFee: 'x', staffIds: [] })).status, 400);
  assert.equal((await post(OWN, { action: 'settings', dayFee: '1', staffIds: ['x'] })).status, 400);
  assert.equal((await post(OWN, { action: 'nope' })).status, 400);
  failNext = { code: 'XX000', message: 'relation "staff_ledger_lines" secret detail' };
  const odd = await get(OWN, `staff=${S_KARIN}&day=${TODAY}`);
  assert.equal(odd.status, 500); assert.equal(odd.body.message, GENERIC_FAIL);
  installed = false;
  assert.equal((await post(OWN, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: true })).body.code, 'not_ready');
  assert.equal((await post(CASH, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: true })).status, 403, 'a cashier: refused before the database');
});

// ---- 2.159.0: who received the money (the practitioner or the owner), the owner's name, "delete from everyone" ---------------
test('ledger: who received — the practitioner unless "owner"; totals split per receiver; the owner\'s name 1–40', () => {
  assert.equal(isReceiver('staff'), true); assert.equal(isReceiver('owner'), true); assert.equal(isReceiver('sagit'), false);
  assert.equal(toLine({ id: 'x', amount: 1, method: 'cash' }).receivedBy, 'staff', 'a line from before the column: the practitioner\'s');
  assert.equal(toLine({ id: 'x', amount: 1, method: 'cash', received_by: 'owner' }).receivedBy, 'owner');
  const t = totalsOf([
    { amount: 20000, method: 'paybox', cancelledAt: null, receivedBy: 'owner' },
    { amount: 80000, method: 'cash', cancelledAt: null, receivedBy: 'staff' },
    { amount: 5000, method: 'cash', cancelledAt: null },
    { amount: 9900, method: 'bit', cancelledAt: '2026-12-26T10:00:00Z', receivedBy: 'owner' },
  ]);
  assert.equal(t.total, 105000); assert.equal(t.count, 3);
  assert.equal(t.byReceiver.owner.total, 20000); assert.equal(t.byReceiver.owner.byMethod.paybox, 20000); assert.equal(t.byReceiver.owner.count, 1);
  assert.equal(t.byReceiver.staff.total, 85000); assert.equal(t.byReceiver.staff.byMethod.cash, 85000);
  assert.equal(t.byReceiver.staff.total + t.byReceiver.owner.total, t.total, 'the two sides make the whole');
  assert.equal(receiverName('owner', 'קרין', ''), OWNER_LABEL_DEFAULT); assert.equal(receiverName('owner', 'קרין', 'שגית'), 'שגית');
  assert.equal(receiverName('staff', 'קרין', 'שגית'), 'קרין');
  assert.equal(ownerLabelProblem('שגית'), null); assert.notEqual(ownerLabelProblem(' '), null); assert.notEqual(ownerLabelProblem('א'.repeat(41)), null);
  assert.equal(toMe({ enabled: true, staff: [] }).ownerLabel, OWNER_LABEL_DEFAULT);
  assert.equal(toDay({ owner_label: 'שגית', lines: [] }).ownerLabel, 'שגית');
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_received_by: staff or owner' })!, /מי קיבל/);
  assert.match(ledgerRefusal({ code: '22023', message: 'ledger_owner_label: 1 to 40 characters' })!, /40/);
});

test('route: a line to the owner — receivedBy staff by default, "owner" when chosen, anything else 400; the split totals', async () => {
  const add = (p: Record<string, unknown>) => post(KARIN, { action: 'line.add', staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', note: '', ...p });
  assert.equal((await add({ id: L1, amount: '800', method: 'cash' })).status, 200);
  assert.equal(lastArgs('staff_ledger_line_add_as').p_received_by, 'staff', 'nothing sent — the practitioner');
  assert.equal((await add({ id: L2, amount: '200', method: 'paybox', receivedBy: 'owner' })).status, 200, 'the same appointment: 200 to Sagit');
  assert.equal(lastArgs('staff_ledger_line_add_as').p_received_by, 'owner');
  for (const bad of ['sagit', '', 1, true]) {
    const r = await add({ id: L3, amount: '10', method: 'cash', receivedBy: bad });
    assert.equal(r.status, 400, String(bad)); assert.match(r.body.message, /מי קיבל/);
  }
  const day = (await get(OWN, `staff=${S_KARIN}&day=${TODAY}`)).body.day;
  assert.deepEqual(day.lines.map((l: any) => l.receivedBy), ['staff', 'owner']);
  assert.equal(day.ownerLabel, OWNER_LABEL_DEFAULT);
  const m = (await get(KARIN, `staff=${S_KARIN}&month=2026-12`)).body.month;
  assert.equal(m.totals.byReceiver.staff.total, 80000); assert.equal(m.totals.byReceiver.owner.total, 20000); assert.equal(m.totals.total, 100000);
  assert.deepEqual(m.lines.map((l: any) => l.receivedBy), ['staff', 'owner']);
});

test('route: the owner\'s name in the settings — trimmed, 1–40, the owner only; shown to Karin', async () => {
  assert.equal((await post(OWN, { action: 'settings', dayFee: '350', staffIds: [S_KARIN], ownerLabel: '  שגית  ' })).status, 200);
  assert.equal(lastArgs('staff_ledger_settings_as').p_owner_label, 'שגית');
  assert.equal((await get(KARIN, 'me=1')).body.ownerLabel, 'שגית');
  assert.equal((await get(KARIN, `staff=${S_KARIN}&day=${TODAY}`)).body.day.ownerLabel, 'שגית');
  assert.equal((await post(OWN, { action: 'settings', dayFee: '350', staffIds: [S_KARIN] })).status, 200);
  assert.equal(lastArgs('staff_ledger_settings_as').p_owner_label, null, 'not sent — kept');
  assert.equal(tables.staff_ledger_settings[0].owner_label, 'שגית');
  for (const bad of [' ', 'א'.repeat(41), 5]) {
    assert.equal((await post(OWN, { action: 'settings', dayFee: '350', staffIds: [S_KARIN], ownerLabel: bad })).status, 400, String(bad));
  }
  assert.equal((await post(KARIN, { action: 'settings', dayFee: '350', staffIds: [S_KARIN], ownerLabel: 'קרין' })).status, 403);
  // the database's own check, if the screen's is passed
  failNext = { code: '22023', message: 'ledger_owner_label: 1 to 40 characters' };
  const db = await post(OWN, { action: 'settings', dayFee: '350', staffIds: [S_KARIN], ownerLabel: 'שגית' });
  assert.equal(db.status, 400); assert.match(db.body.message, /40/);
});

test('route: "delete from everyone" — the owner takes the client\'s name off the lines (also an approved month); nobody else', async () => {
  await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '120', method: 'cash', note: '' });
  await post(KARIN, { action: 'line.add', id: L2, staff: S_KARIN, day: TODAY, appointmentId: null, leadId: null, client: 'מזדמנת', amount: '50', method: 'cash', note: '' });
  await post(OWN, { action: 'month.approve', staff: S_KARIN, month: '2026-12' });
  for (const who of [KARIN, CAL2, AGENDA]) {
    assert.equal((await post(who, { action: 'client.scrub', leadId: NOA })).status, 403, who);
  }
  const other = await post(OTHER, { action: 'client.scrub', leadId: NOA });
  assert.equal(other.body.count, 0, 'another business\'s owner: her own business is asked — nothing of ours changes');
  assert.equal((await post(CASH, { action: 'client.scrub', leadId: NOA })).status, 403, 'a cashier: refused before the database');
  assert.equal((await post(VIEW, { action: 'client.scrub', leadId: NOA })).status, 403);
  assert.equal(tables.staff_ledger_lines.find((l) => l.id === L1).client_name, 'נועה בדיקה', 'nothing changed by a refusal');
  assert.equal((await post(OWN, { action: 'client.scrub', leadId: 'x' })).status, 400);
  const r = await post(OWN, { action: 'client.scrub', leadId: NOA });
  assert.equal(r.status, 200); assert.equal(r.body.count, 3, 'her line and her two appointments');
  assert.ok(tables.appointments.filter((x) => x.lead_id === NOA).every((x) => x.name === 'לקוח/ה שנמחק/ה'), 'the appointments\' name too');
  assert.equal(lastArgs('staff_ledger_client_scrub_as').p_business, B1, 'the server\'s business');
  assert.equal(tables.staff_ledger_lines.find((l) => l.id === L1).client_name, 'לקוח/ה שנמחק/ה', 'also in an approved month');
  assert.equal(tables.staff_ledger_lines.find((l) => l.id === L2).client_name, 'מזדמנת', 'another client untouched');
  assert.equal((await post(OWN, { action: 'client.scrub', leadId: NOA })).body.count, 0, 'again: nothing left');
  installed = false;
  assert.equal((await post(OWN, { action: 'client.scrub', leadId: NOA })).body.code, 'not_ready');
});

test('round 3: a moved appointment\'s line is kept on its day ("תורים שהוזזו"); amounts to the agora; the same fee in a locked month', async () => {
  const { movedLines } = await import('../src/features/staff-ledger/ledger');
  const line = (id: string, appointmentId: string | null, moved = false) => toLine({ id, appointment_id: appointmentId, amount: 1, method: 'cash', moved, created_at: id });
  const m = movedLines([line('1', 'a'), line('2', 'gone'), line('3', null), line('4', 'a', true)], [{ id: 'a' }]);
  assert.deepEqual(m.map((l) => l.id), ['2', '4'], 'not in the day\'s list, or the database says moved; a walk-in is not moved');
  // through the route: the appointment moved to another day after the line was written
  await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '19.99', method: 'cash', note: '' });
  assert.equal(lastArgs('staff_ledger_line_add_as').p_amount, 19.99);
  for (const v of ['0.29', '1.15', '0.57']) {
    assert.equal((await post(KARIN, { action: 'line.add', id: `00000000-0000-4000-8000-0000000001${v.replace('.', '')}`.slice(0, 36), staff: S_KARIN, day: TODAY, appointmentId: null, client: 'x', amount: v, method: 'cash', note: '' })).status, 200, v);
  }
  tables.appointments.find((x) => x.id === A1).start_at = '2027-01-05T08:00:00Z';
  const day = (await get(KARIN, `staff=${S_KARIN}&day=${TODAY}`)).body.day;
  assert.equal(day.appointments.length, 0);
  assert.equal(day.lines.find((l: any) => l.id === L1).moved, true);
  // the same fee again in an approved month: an answer, not a refusal (as the SQL — nothing changes)
  await post(KARIN, { action: 'day.set', staff: S_KARIN, day: TODAY, worked: true });
  await post(OWN, { action: 'month.approve', staff: S_KARIN, month: '2026-12' });
  assert.equal((await post(OWN, { action: 'day.fee', staff: S_KARIN, day: TODAY, fee: '350' })).status, 200);
  const other = await post(OWN, { action: 'day.fee', staff: S_KARIN, day: TODAY, fee: '400' });
  assert.equal(other.status, 400); assert.match(other.body.message, /נעול/);
});

// ---- round 4: the contact's deletion by the server (/api/leads/delete → client_delete_as, migration 9410) --------------------
const del = async (user: string | null, body: unknown) => {
  const { POST } = await import('../src/app/api/leads/delete/route');
  return out(await POST(new Request('http://x/api/leads/delete', { method: 'POST', headers: user ? { authorization: `Bearer ${user}` } : {}, body: JSON.stringify(body) })));
};
const ready = async (user: string) => {
  const { GET } = await import('../src/app/api/leads/delete/route');
  return out(await GET(new Request('http://x/api/leads/delete', { headers: { authorization: `Bearer ${user}` } })));
};

test('route /api/leads/delete: the owner deletes (with "from everyone" — the lines and the calendar), nobody else; in one go', async () => {
  tables.business_members.push({ business_id: B1, user_id: 'user-editor', role: 'editor', access: 'full' });
  current['user-editor'] = B1; tables.profiles.push({ id: 'user-editor', is_super_admin: false });
  try {
    await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '120', method: 'cash', note: '' });
    assert.deepEqual((await ready(OWN)).body, { ready: true });
    assert.equal(lastArgs('client_delete_as').p_user, '00000000-0000-0000-0000-000000000000', 'the probe asks as nobody — refused before anything');
    // an editor with full access: the database refuses (only the owner deletes a client); calendar / cashier / viewer: before it
    const ed = await del('user-editor', { id: NOA, scrubLedger: true });
    assert.equal(ed.status, 403); assert.equal(ed.body.code, 'owner_only');
    for (const who of [KARIN, CASH, VIEW, AGENDA]) assert.equal((await del(who, { id: NOA })).status, 403, who);
    assert.equal((await del(null, { id: NOA })).status, 401);
    assert.ok(tables.leads.some((l) => l.id === NOA), 'nothing deleted by a refusal');
    assert.equal((await del(OWN, { id: 'x' })).status, 404);
    assert.equal((await del(OWN, { id: NOA, scrubLedger: 'yes' })).status, 400);
    // another business's owner: asked in her own business — "not found", nothing of ours moves
    const other = await del(OTHER, { id: NOA, business: B1 });
    assert.equal(other.status, 404); assert.equal(lastArgs('client_delete_as').p_business, B2);
    // a client with records keeps the card: refused, nothing changed (the scrub included)
    tables.client_sessions = [{ id: 's', business_id: B1, lead_id: NOA }];
    const rec = await del(OWN, { id: NOA, scrubLedger: true });
    assert.equal(rec.status, 409); assert.match(rec.body.message, /קודם מוחקים את התיק/);
    assert.equal(tables.staff_ledger_lines[0].client_name, 'נועה בדיקה', 'the scrub was undone with the refusal');
    tables.client_sessions = [];
    // a punch card / a recurring plan — the purge does not remove them: its own message; the hint (table, constraint) never sent
    for (const k of ['client_packages', 'recurring_plans']) {
      tables[k] = [{ id: 'k', business_id: B1, lead_id: NOA }];
      const held = await del(OWN, { id: NOA, scrubLedger: true });
      assert.equal(held.status, 409); assert.equal(held.body.code, 'client_has_records');
      assert.equal(held.body.message, 'יש ללקוח/ה כרטיסייה או חיוב חוזר — אי אפשר למחוק את איש הקשר', k);
      assert.ok(!JSON.stringify(held.body).includes(k) && !('hint' in held.body), 'no table name to the browser');
      tables[k] = [];
    }
    tables.journal_entries = [{ id: 'j', business_id: B1, lead_id: NOA }];
    assert.match((await del(OWN, { id: NOA })).body.message, /פקודות יומן/);
    tables.journal_entries = [];
    // an unknown failure: the general message, never the database's text
    failNext = { code: 'XX000', message: 'relation leads secret' };
    const odd = await del(OWN, { id: NOA, scrubLedger: true });
    assert.equal(odd.status, 500); assert.equal(odd.body.message, GENERIC_FAIL);
    assert.ok(tables.leads.some((l) => l.id === NOA));
    // the owner, ticked: the lines and her appointments lose the name, then the card goes
    const r = await del(OWN, { id: NOA, scrubLedger: true });
    assert.equal(r.status, 200); assert.deepEqual(r.body.result, { deleted: true, scrubbed: 3 });
    assert.deepEqual(lastArgs('client_delete_as'), { p_user: OWN, p_business: B1, p_lead: NOA, p_scrub: true });
    assert.ok(!tables.leads.some((l) => l.id === NOA));
    assert.equal(tables.staff_ledger_lines[0].client_name, 'לקוח/ה שנמחק/ה');
    assert.ok(tables.appointments.filter((x) => x.id === A1 || x.id === A2).every((x) => x.name === 'לקוח/ה שנמחק/ה' && x.lead_id === null));
  } finally { delete current['user-editor']; }
});

test('route /api/leads/delete: not ticked keeps the name; before 9410 "not ready" (the screen deletes as before); ledger_missing — general', async () => {
  await post(KARIN, { action: 'line.add', id: L1, staff: S_KARIN, day: TODAY, appointmentId: A1, leadId: NOA, client: '', amount: '120', method: 'cash', note: '' });
  deleteInstalled = false;
  assert.deepEqual((await ready(OWN)).body, { ready: false });
  const nr = await del(OWN, { id: NOA });
  assert.equal(nr.status, 404); assert.equal(nr.body.code, 'not_ready');
  deleteInstalled = true;
  installed = false;   // 9400 missing: a scrub cannot be done — refused as a whole, nothing deleted
  const lm = await del(OWN, { id: NOA, scrubLedger: true });
  assert.equal(lm.status, 500); assert.equal(lm.body.code, 'ledger_missing'); assert.equal(lm.body.message, GENERIC_FAIL);
  assert.ok(tables.leads.some((l) => l.id === NOA));
  installed = true;
  const r = await del(OWN, { id: NOA });
  assert.equal(r.status, 200); assert.equal(lastArgs('client_delete_as').p_scrub, false);
  assert.equal(tables.staff_ledger_lines[0].client_name, 'נועה בדיקה', 'the staff keep the name');
});

test('the contact sheet and the answer of /api/leads/delete: not found = already deleted; not ready = as before; else stays', async () => {
  const { deleteOutcome } = await import('../src/features/staff-ledger/ScrubChoice');
  assert.equal(deleteOutcome({ ok: true }, true), 'done');
  // a lost answer, then a retry: the card is already gone — off the screen and closed, never an error
  assert.equal(deleteOutcome({ ok: false, code: 'client_not_found', error: 'איש הקשר לא נמצא — רעננו את המסך.' }, true), 'done');
  assert.equal(deleteOutcome({ ok: false, code: 'not_ready', error: 'x' }, false), 'fallback');
  assert.deepEqual(deleteOutcome({ ok: false, code: 'not_ready', error: 'לא הופעל' }, true), { error: 'לא הופעל איש הקשר לא נמחק.' }, 'never a browser deletion that skips the asked scrub');
  assert.deepEqual(deleteOutcome({ ok: false, code: 'client_has_records', error: 'יש ללקוח/ה כרטיסייה או חיוב חוזר — אי אפשר למחוק את איש הקשר' }, false),
    { error: 'יש ללקוח/ה כרטיסייה או חיוב חוזר — אי אפשר למחוק את איש הקשר' });
  assert.deepEqual(deleteOutcome({ ok: false, code: 'error', error: 'הפעולה נכשלה. נסו שוב.' }, true), { error: 'הפעולה נכשלה. נסו שוב. איש הקשר לא נמחק.' });
  // the route: a card that is not (or no longer) in the business → 404 client_not_found (what the sheet takes as done)
  const gone = await del(OWN, { id: '11111111-1111-4111-8111-111111111111' });
  assert.equal(gone.status, 404); assert.equal(gone.body.code, 'client_not_found');
});
