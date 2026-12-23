/**
 * 2.152 — every enquiry that gets a WhatsApp is on the "לידים" screen: a form with no rule, and a known contact that already
 * has a person. Nothing but routed_at / routed_by changes on such a contact, and no extra message goes out.
 * In-memory database (fakedb.ts), fake WhatsApp. Synthetic data only.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { arrivedAt, buildBoard, isFresh, isRealLead, sections, waitingFor } from '../src/features/crm/lead-board';
import { enquiryReason } from '../src/features/crm/lead-routing';
import type { Lead } from '../src/types';

type Row = Record<string, any>;
const BIZ = 'biz-repeat';
const H = 3_600_000, D = 24 * H;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const tables: Record<string, Row[]> = {};
let wa: { to: string; params: string[] }[] = [];

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  const old = { business_id: BIZ, created_at: ago(90 * D), date: ago(90 * D).slice(0, 10), tags: [] as string[], external_source: '', external_id: '', routed_at: null, routed_by: '' };
  Object.assign(tables, {
    business_members: [{ business_id: BIZ, user_id: 'owner', role: 'owner', access: 'full' }],
    lead_staff: [
      { id: 's-a', business_id: BIZ, name: 'אחראית א', phone: '972500000001', active: true, member_user_id: null },
      { id: 's-b', business_id: BIZ, name: 'אחראית ב', phone: '972500000002', active: true, member_user_id: null },
    ],
    lead_departments: [{ id: 'a', business_id: BIZ, name: 'מחלקה א', staff_id: 's-a', position: 0, active: true }],
    lead_department_rules: [{ business_id: BIZ, department_id: 'a', kind: 'form', form_id: '111', form_name: 'טופס ממופה', campaign: '', question: '', answer: '' }],
    lead_routing: [{ business_id: BIZ, default_staff_id: 's-b', site_department_id: null }],
    lead_notifications: [], lead_activities: [], push_subscriptions: [], site_requests: [], stores: [],
    leads: [
      { ...old, id: 'known', name: 'בדיקה ותיקה', phone: '0500000011', status: 'חדש', department_id: null, assigned_staff_id: 's-b' },
      { ...old, id: 'cust', name: 'בדיקה לקוחה', phone: '0500000012', status: 'נסגר', department_id: 'gone', assigned_staff_id: 's-b' },
    ],
  });
}
const unique = (t: string, r: Row, all: Row[]) =>
  t === 'lead_notifications' && all.some((x) => x.business_id === r.business_id && x.dedupe_key === r.dedupe_key)
    ? { code: '23505', message: 'duplicate' } : null;

before(() => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb(tables, { onInsert: unique });
  globalThis.fetch = (async (u: any, init: any = {}) => {
    assert.equal(new URL(String(u)).pathname.replace(/^\/v[\d.]+/, ''), '/PNID/messages');
    const b = JSON.parse(init.body);
    wa.push({ to: b.to, params: b.template.components[0].parameters.map((x: any) => x.text) });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${wa.length}` }] }), { status: 200 });
  }) as any;
});
beforeEach(() => {
  reset(); wa = [];
  process.env.WHATSAPP_TOKEN = 'test-token'; process.env.WHATSAPP_PHONE_NUMBER_ID = 'PNID'; process.env.WHATSAPP_WABA_ID = 'WABA';
});

const meta = (externalId: string, phone: string, name = 'בדיקה טופס') =>
  ({ externalId, name, phone, email: '', answers: [], campaign: '', createdAt: ago(H) }) as any;

/** one sync run: each form is its own batch, as syncPage does; then the queue is sent */
async function run(...batches: [string, any[]][]) {
  const { importLeads } = await import('../src/lib/server/meta-leads');
  const { loadRouting, sendQueued } = await import('../src/lib/server/lead-routing');
  const cfg = await loadRouting(BIZ);
  for (const [form, leads] of batches) await importLeads(BIZ, 'owner', form, leads.map((l) => ({ ...l, formId: form === 'טופס ממופה' ? '111' : '222' })), cfg);
  await sendQueued({ deadline: Date.now() + 30_000, businessId: BIZ });
}
const row = (id: string) => tables.leads.find((l) => l.id === id)!;
const asLead = (r: Row): Lead => ({
  id: r.id, name: r.name, phone: r.phone, source: '', date: r.date ?? '', status: r.status, notes: '', tags: r.tags ?? [], value: 0,
  email: '', departmentId: r.department_id, assignedStaffId: r.assigned_staff_id, routedAt: r.routed_at, routedBy: r.routed_by,
  externalSource: r.external_source, createdAt: r.created_at,
}) as Lead;
const rest = ({ routed_at, routed_by, ...r }: Row) => r;

test('a form with no rule + the default recipient: on "לידים", a reason that is not empty, one message', async () => {
  await run(['טופס לא ממופה', [meta('M-1', '0500000021')]]);
  const l = tables.leads.find((x) => x.external_id === 'M-1')!;
  assert.deepEqual([l.department_id, l.assigned_staff_id], [null, 's-b']);
  assert.equal(l.routed_by, 'טופס: טופס לא ממופה · ללא מחלקה');
  assert.ok(isRealLead(asLead(l)));
  assert.deepEqual(wa.map((m) => m.to), ['972500000002']);
});

test('a known contact with a person: "פנייה חוזרת", new in "ממתינים", nothing else on the row changes, never twice', async () => {
  const before = rest({ ...row('known') });
  assert.equal(isRealLead(asLead(row('known'))), false, 'was not on the screen');
  await run(['טופס ממופה', [meta('M-2', '050-0000011')]]);
  const l = row('known');
  assert.deepEqual(rest(l), before, 'department, person, status and everything else untouched');
  assert.equal(l.routed_by, 'פנייה חוזרת · טופס: טופס ממופה');
  const board = buildBoard([asLead(l)], new Set(['a']), 'all', 'waiting', () => true);
  assert.equal(board.stageCounts.waiting, 1);
  assert.deepEqual(sections([asLead(l)], 'waiting').fresh.map((x) => x.id), ['known']);
  assert.deepEqual(wa.map((m) => m.to), ['972500000001'], 'the routed person, once');
  const at = l.routed_at;
  await run(['טופס ממופה', [meta('M-2', '050-0000011')]]);
  assert.equal(wa.length, 1, 'the same Meta lead again: no message');
  assert.equal(l.routed_at, at, 'and it does not become new again');
});

test('2.153 (Aviv): a known customer ("נסגר") that fills a fresh ad form is back on "ממתינים" — only its stage changes, with a note', async () => {
  const before = rest({ ...row('cust') });
  await run(['טופס ממופה', [meta('M-3', '0500000012')]]);
  assert.deepEqual(rest(row('cust')), { ...before, status: 'חדש' }, 'only the stage (and the mark) changed; its removed department stays as it was');
  const l = asLead(row('cust'));
  assert.equal(buildBoard([l], new Set(['a']), 'all', 'waiting', () => true).stageCounts.waiting, 1);
  assert.equal(buildBoard([l], new Set(['a']), 'all', 'customers', () => true).stageCounts.customers, 0);
  const notes = tables.lead_activities.filter((n) => n.lead_id === 'cust' && n.body === '🔁 פנייה חוזרת מטופס — הוחזרה ל"ממתינים"');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].business_id, BIZ);
  assert.equal(wa.length, 1, 'one message, as before');
});

test('2.153: "נקבע תור" and "לא רלוונטי" go back to "חדש"; "דיברנו" / "מעוניין" / "חדש" stay as they are', async () => {
  for (const [st, want] of [['נקבע תור', 'חדש'], ['לא רלוונטי', 'חדש'], ['נוצר קשר', 'נוצר קשר'], ['מעוניין', 'מעוניין'], ['פנייה', 'פנייה']] as const) {
    reset(); wa = [];
    row('cust').status = st;
    await run(['טופס ממופה', [meta(`M-${st}`, '0500000012')]]);
    assert.equal(row('cust').status, want, st);
    assert.equal(tables.lead_activities.filter((n) => n.body.startsWith('🔁')).length, want === st ? 0 : 1, st);
  }
});

test('2.153: an old ad form (more than 24 hours) does not bring a customer back', async () => {
  await run(['טופס ממופה', [{ ...meta('M-OLD', '0500000012'), createdAt: ago(3 * D) }]]);
  assert.equal(row('cust').status, 'נסגר');
  assert.equal(tables.lead_activities.filter((n) => n.body.startsWith('🔁')).length, 0);
});

test('the same phone twice in one form\'s batch: routed once, one message', async () => {
  await run(['טופס ממופה', [meta('M-4', '0500000011'), meta('M-5', '0500000011')]]);
  assert.equal(wa.length, 1);
  assert.equal(tables.lead_notifications.length, 1);
});

test('the same new phone in two forms in one run: one contact, the person stays, one message for each Meta lead (as before 2.152)', async () => {
  await run(['טופס ממופה', [meta('M-6', '0500000031')]], ['טופס אחר', [meta('M-7', '0500000031')]]);
  const all = tables.leads.filter((x) => x.phone === '0500000031');
  assert.equal(all.length, 1);
  assert.deepEqual([all[0].department_id, all[0].assigned_staff_id], ['a', 's-a']);
  assert.deepEqual(tables.lead_notifications.map((n) => n.dedupe_key), ['lead:M-6:s-a', 'lead:M-7:s-b']);
  assert.equal(wa.length, 2);
  assert.ok(isRealLead(asLead(all[0])));
});

test('a site request of a known contact with a person: on "לידים", nothing reassigned, one message however often it is called', async () => {
  tables.site_requests.push({ id: 'req1', business_id: BIZ, kind: 'contact', item_id: null, model: '', item_name: '', lead_id: 'known', new_contact: false,
    name: 'בדיקה ותיקה', phone: '0500000011', email: '', qty: null, topic: '', notes: '', page: '/contact', preview: false, routed_at: null, created_at: ago(60_000) });
  const before = rest({ ...row('known') });
  const { routeSiteRequest, siteRequestsCron } = await import('../src/lib/server/site-leads');
  await Promise.all([routeSiteRequest('req1'), routeSiteRequest('req1')]);
  await siteRequestsCron(Date.now() + 30_000);
  assert.deepEqual(rest(row('known')), before);
  assert.equal(row('known').routed_by, 'פנייה חוזרת · פנייה מהאתר');
  assert.ok(isRealLead(asLead(row('known'))));
  assert.equal(wa.length, 1);
  assert.equal(tables.lead_notifications.length, 1);
});

test('arrivedAt / isFresh / waitingFor / sections with routedAt later, earlier and missing', () => {
  const now = Date.parse('2026-06-20T12:00:00Z');
  const base = { createdAt: '2026-06-01T12:00:00Z', date: '2026-06-01' };
  const later = { ...base, routedAt: '2026-06-20T10:00:00Z', routedBy: 'פנייה חוזרת · טופס: א' };
  const earlier = { ...base, routedAt: '2026-05-01T00:00:00Z', routedBy: 'טופס: א' };
  // a move by hand writes routed_at without a reason — not an arrival (the lead does not jump to "חדשים")
  assert.equal(arrivedAt({ ...base, routedAt: '2026-06-20T10:00:00Z', routedBy: '' }), Date.parse(base.createdAt));
  assert.equal(isFresh({ ...base, routedAt: '2026-06-20T10:00:00Z', routedBy: '' }, now), false);
  assert.equal(arrivedAt(later), Date.parse(later.routedAt));
  assert.equal(arrivedAt(earlier), Date.parse(base.createdAt));
  for (const v of [undefined, null, '', 'not a date']) assert.equal(arrivedAt({ ...base, routedAt: v as any }), Date.parse(base.createdAt), String(v));
  assert.equal(arrivedAt({ createdAt: '', date: '', routedAt: null }), 0);
  assert.equal(isFresh(later, now), true);
  assert.equal(isFresh(earlier, now), false);
  assert.equal(waitingFor(later, now), 'שעתיים');
  assert.equal(waitingFor(earlier, now), '19 ימים');
  const l = (id: string, routedAt: string | null, createdAt = base.createdAt) => ({ id, createdAt, date: '', routedAt, routedBy: routedAt ? 'טופס: א' : '', status: 'חדש' }) as unknown as Lead;
  const s = sections([l('no-routed', null), l('again', later.routedAt!), l('new', null, '2026-06-20T11:00:00Z'), l('old', earlier.routedAt!, '2026-05-10T00:00:00Z')], 'waiting', now);
  assert.deepEqual(s.fresh.map((x) => x.id), ['new', 'again']);
  assert.deepEqual(s.older.map((x) => x.id), ['old', 'no-routed']);
});

test('enquiryReason is never empty and fits the column (300)', () => {
  assert.equal(enquiryReason({ by: '' }, ''), 'פנייה · ללא מחלקה');
  assert.equal(enquiryReason({ by: 'כלל' }, 'טופס'), 'כלל');
  for (const kept of [true, false]) assert.ok(enquiryReason({ by: '' }, `טופס: ${'ש'.repeat(600)}`, kept).length <= 300);
});

test('2.152: enquiryAt — the form\'s own time when it is in the past, otherwise now', async () => {
  const { enquiryAt } = await import('../src/features/crm/lead-routing');
  const now = new Date('2026-06-20T12:00:00Z');
  assert.equal(enquiryAt('2026-06-01T08:00:00Z', now), '2026-06-01T08:00:00.000Z');
  for (const v of [null, undefined, '', 'not a date', '2026-07-01T00:00:00Z']) assert.equal(enquiryAt(v as any, now), now.toISOString(), String(v));
});

test('2.152 review: a known contact\'s mark never moves back — an older form read after a newer one changes nothing', async () => {
  const newer = { ...meta('M-N', '0500000011'), createdAt: ago(H) };
  const older = { ...meta('M-O', '0500000011'), createdAt: ago(20 * D) };
  await run(['טופס ממופה', [newer]], ['טופס לא ממופה', [older]]);
  assert.equal(row('known').routed_at, new Date(Date.parse(newer.createdAt)).toISOString());
  assert.equal(row('known').routed_by, 'פנייה חוזרת · טופס: טופס ממופה');
  assert.equal(row('known').assigned_staff_id, 's-b');
});


test('2.152 review: a later move by hand (routed_at, no reason) does not stop the form from marking the contact', async () => {
  Object.assign(row('known'), { routed_at: ago(5 * 60_000), routed_by: '' });
  const m = { ...meta('M-H', '0500000011'), createdAt: ago(10 * 60_000) };
  await run(['טופס ממופה', [m]]);
  assert.equal(row('known').routed_by, 'פנייה חוזרת · טופס: טופס ממופה');
  assert.equal(row('known').routed_at, new Date(Date.parse(m.createdAt)).toISOString());
  assert.ok(isRealLead(asLead(row('known'))));
});

test('2.153 (Aviv): a contact with an appointment ahead (booked / confirmed) keeps its stage; a past or cancelled one does not', async () => {
  const appt = (status: string, inMs: number, lenMs = H) => ({ id: `ap-${status}-${inMs}`, business_id: BIZ, lead_id: 'cust', status, start_at: new Date(Date.now() + inMs).toISOString(), end_at: new Date(Date.now() + inMs + lenMs).toISOString() });
  for (const [list, want] of [
    [[appt('booked', 2 * D)], 'נקבע תור'], [[appt('confirmed', H)], 'נקבע תור'], [[appt('booked', -20 * 60_000)], 'נקבע תור'],
    [[appt('cancelled', 2 * D), appt('done', -2 * D), appt('booked', -D)], 'חדש'], [[], 'חדש'],
  ] as const) {
    reset(); wa = [];
    row('cust').status = 'נקבע תור';
    tables.appointments = [...list];
    await run(['טופס ממופה', [meta(`M-A${list.length}${want}`, '0500000012')]]);
    assert.equal(row('cust').status, want, JSON.stringify(list.map((a) => a.status)));
    assert.equal(wa.length, 1, 'the message goes either way');
  }
  // another business's appointment for the same lead id does not count
  reset(); row('cust').status = 'נסגר';
  tables.appointments = [{ id: 'ap-x', business_id: 'biz-other', lead_id: 'cust', status: 'booked', start_at: new Date(Date.now() + D).toISOString(), end_at: new Date(Date.now() + D + H).toISOString() }];
  await run(['טופס ממופה', [meta('M-AX', '0500000012')]]);
  assert.equal(row('cust').status, 'חדש');
});

test('2.153: the client file stays open on the card of one that came back (showClientFile)', async () => {
  const { showClientFile } = await import('../src/features/crm/lead-board');
  assert.equal(showClientFile({ status: 'חדש', value: 0 } as any), false);
  assert.equal(showClientFile({ status: 'חדש', value: 0 } as any, true), true);
  assert.equal(showClientFile({ status: 'נסגר', value: 0 } as any), true);
});
