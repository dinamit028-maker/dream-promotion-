/**
 * 2.153 — a known contact that fills a fresh Meta form goes back to "חדש": only its stage, a note, never an extra message,
 * never the client file / money / appointments; a site request does not do it. In-memory database, fake WhatsApp.
 * Synthetic data only.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { buildBoard, sections, waitingFor } from '../src/features/crm/lead-board';
import { BACK_TO_NEW, BACK_TO_NEW_NOTE } from '../src/features/crm/lead-routing';
import type { Lead } from '../src/types';

type Row = Record<string, any>;
const BIZ = 'biz-back';
const H = 3_600_000, D = 24 * H;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const tables: Record<string, Row[]> = {};
let wa: string[] = [];
let writes: { table: string; op: string; keys: string[] }[] = [];
/** the stage somebody else writes just before the server's conditional update */
let race: string | null = null;

const CLIENT_TABLES = ['appointments', 'appointment_events', 'client_packages', 'client_package_uses', 'client_sessions', 'client_treatments', 'client_declarations', 'client_photos', 'documents', 'payments', 'sales'];

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  const base = { business_id: BIZ, created_at: ago(90 * D), date: ago(90 * D).slice(0, 10), tags: [], external_source: '', external_id: '', routed_at: null, routed_by: '', value: 450, notes: 'הערה קודמת', next_followup_at: null, last_contact_at: ago(30 * D) };
  Object.assign(tables, {
    business_members: [{ business_id: BIZ, user_id: 'owner', role: 'owner', access: 'full' }],
    lead_staff: [
      { id: 's-a', business_id: BIZ, name: 'אחראית א', phone: '972500000001', active: true, member_user_id: null },
      { id: 's-b', business_id: BIZ, name: 'אחראית ב', phone: '972500000002', active: true, member_user_id: null },
    ],
    lead_departments: [{ id: 'a', business_id: BIZ, name: 'מחלקה א', staff_id: 's-a', position: 0, active: true }],
    lead_department_rules: [{ business_id: BIZ, department_id: 'a', kind: 'form', form_id: '111', form_name: 'טופס', campaign: '', question: '', answer: '' }],
    lead_routing: [{ business_id: BIZ, default_staff_id: null, site_department_id: null }],
    lead_notifications: [], lead_activities: [], push_subscriptions: [], site_requests: [], stores: [],
    ...Object.fromEntries(CLIENT_TABLES.map((t) => [t, [{ id: `${t}-1`, business_id: BIZ, lead_id: 'owned', status: 'x' }]])),
    leads: [
      { ...base, id: 'owned', name: 'בדיקה עם אחראית', phone: '0500000011', status: 'נסגר', department_id: null, assigned_staff_id: 's-b' },
      { ...base, id: 'free', name: 'בדיקה בלי אחראי', phone: '0500000012', status: 'נסגר', department_id: null, assigned_staff_id: null },
    ],
  });
}

before(() => {
  const base = fakeDb(tables, {
    onInsert: (t: string, r: Row, all: Row[]) => (t === 'lead_notifications' && all.some((x) => x.dedupe_key === r.dedupe_key) ? { code: '23505', message: 'duplicate' } : null),
  }) as any;
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    ...base,
    from: (t: string) => {
      const q = base.from(t);
      for (const op of ['insert', 'update', 'upsert', 'delete']) {
        const f = q[op];
        if (!f) continue;
        q[op] = (...a: any[]) => {
          writes.push({ table: t, op, keys: Object.keys(a[0] ?? {}).sort() });
          if (race && t === 'leads' && op === 'update' && a[0]?.status) for (const l of tables.leads) l.status = race;
          return f(...a);
        };
      }
      return q;
    },
  };
  globalThis.fetch = (async (_u: any, init: any = {}) => {
    wa.push(JSON.parse(init.body).to);
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${wa.length}` }] }), { status: 200 });
  }) as any;
});
beforeEach(() => {
  reset(); wa = []; writes = []; race = null;
  process.env.WHATSAPP_TOKEN = 'test-token'; process.env.WHATSAPP_PHONE_NUMBER_ID = 'PNID'; process.env.WHATSAPP_WABA_ID = 'WABA';
});

const meta = (externalId: string, phone: string) => ({ externalId, name: 'בדיקה טופס', phone, email: '', answers: [], campaign: '', formId: '111', createdAt: ago(H) }) as any;
async function run(...leads: any[]) {
  const { importLeads } = await import('../src/lib/server/meta-leads');
  const { loadRouting, sendQueued } = await import('../src/lib/server/lead-routing');
  await importLeads(BIZ, 'owner', 'טופס', leads, await loadRouting(BIZ));
  await sendQueued({ deadline: Date.now() + 30_000, businessId: BIZ });
}
const row = (id: string) => tables.leads.find((l) => l.id === id)!;
const backNotes = () => tables.lead_activities.filter((n) => n.body === BACK_TO_NEW_NOTE);
const asLead = (r: Row): Lead => ({
  id: r.id, name: r.name, phone: r.phone, status: r.status, date: r.date, createdAt: r.created_at, routedAt: r.routed_at, routedBy: r.routed_by,
  departmentId: r.department_id, assignedStaffId: r.assigned_staff_id, tags: r.tags, value: r.value, externalSource: r.external_source,
}) as unknown as Lead;

test('with a person and without one: back to "חדש", the note by the owner, one message each, nothing of the client touched', async () => {
  const clientBefore = structuredClone(CLIENT_TABLES.map((t) => tables[t]));
  const owned = structuredClone(row('owned')), free = structuredClone(row('free'));
  await run(meta('B-1', '0500000011'), meta('B-2', '0500000012'));
  const skip = ({ status, routed_at, routed_by, ...r }: Row) => r;
  assert.deepEqual(skip(row('owned')), skip(owned), 'value, notes, last contact, department and person as they were');
  assert.deepEqual(skip(row('free')), skip({ ...free, department_id: 'a', assigned_staff_id: 's-a' }), 'no person yet: assigned as before 2.153');
  assert.deepEqual([row('owned').status, row('free').status], ['חדש', 'חדש']);
  assert.deepEqual(backNotes().map((n) => [n.lead_id, n.user_id, n.business_id, n.kind]).sort(), [['free', 'owner', BIZ, 'note'], ['owned', 'owner', BIZ, 'note']]);
  assert.equal(wa.length, 2);
  assert.equal(tables.lead_notifications.length, 2);
  assert.deepEqual(CLIENT_TABLES.map((t) => tables[t]), clientBefore);
  assert.deepEqual([...new Set(writes.map((w) => w.table))].sort(), ['lead_activities', 'lead_notifications', 'leads']);
  assert.ok(writes.filter((w) => w.table === 'leads').every((w) => w.op === 'update' && w.keys.every((k) => ['status', 'routed_at', 'routed_by', 'department_id', 'assigned_staff_id'].includes(k))), JSON.stringify(writes));
});

test('the same Meta lead read again after the owner closed the contact: it stays closed, no second note or message', async () => {
  await run(meta('B-1', '0500000011'));
  row('owned').status = 'נסגר';
  await run(meta('B-1', '0500000011'));
  assert.equal(row('owned').status, 'נסגר');
  assert.equal(backNotes().length, 1);
  assert.equal(wa.length, 1);
});

test('the stage changed between the read and the update: it wins — no change, no note; the message still goes', async () => {
  race = 'מעוניין';
  await run(meta('B-1', '0500000011'));
  assert.equal(row('owned').status, 'מעוניין');
  assert.equal(backNotes().length, 0);
  assert.equal(wa.length, 1);
  assert.ok(row('owned').routed_by.startsWith('פנייה חוזרת · '), 'still marked as a new enquiry');
});

test('no owner given: the stage changes, no note, the message is queued as usual', async () => {
  const { loadRouting, routeMetaLead } = await import('../src/lib/server/lead-routing');
  const id = await routeMetaLead((await loadRouting(BIZ))!, { businessId: BIZ, leadId: 'owned', formName: 'טופס', lead: meta('B-9', '0500000011'), existing: true });
  assert.ok(id);
  assert.equal(row('owned').status, 'חדש');
  assert.equal(tables.lead_activities.length, 0);
});

test('a site request never changes the stage — with a person or without one', async () => {
  const { routeSiteRequest } = await import('../src/lib/server/site-leads');
  let n = 0;
  for (const st of BACK_TO_NEW) {
    for (const leadId of ['owned', 'free']) {
      reset(); wa = [];
      row(leadId).status = st;
      tables.site_requests.push({ id: `req-${++n}`, business_id: BIZ, kind: 'contact', item_id: null, model: '', item_name: '', lead_id: leadId, new_contact: false,
        name: 'בדיקה', phone: row(leadId).phone, email: '', qty: null, topic: '', notes: '', page: '/contact', preview: false, routed_at: null, created_at: ago(60_000) });
      assert.equal((await routeSiteRequest(`req-${n}`)).status, 'routed');
      assert.equal(row(leadId).status, st, `${leadId} ${st}`);
      assert.equal(tables.lead_activities.length, 0);
    }
  }
});

test('on the board: in "ממתינים" under the new ones, waiting since the form, in its department; gone from "לקוחות"', async () => {
  await run(meta('B-2', '0500000012'));
  const l = asLead(row('free'));
  const ids = new Set(['a']);
  const waiting = buildBoard([l], ids, 'all', 'waiting', () => true);
  assert.deepEqual(waiting.columns.get('a')?.map((x) => x.id), ['free']);
  assert.equal(buildBoard([l], ids, 'all', 'customers', () => true).stageCounts.customers, 0);
  assert.deepEqual(sections([l], 'waiting').fresh.map((x) => x.id), ['free']);
  assert.equal(waitingFor(l), 'שעה');
});
