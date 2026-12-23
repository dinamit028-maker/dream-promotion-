/**
 * 2.152 review — a move by hand (POST /api/leads/assignment) never changes routed_at once it is set: the time a form marked
 * the lead stays (the "לידים" screen dates an enquiry by it). A lead with none gets one, as before. Synthetic data only.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';

const BIZ = 'biz-studio', OTHER = 'biz-other';
const member = (business_id: string, user_id: string, role: string, access = 'full') => ({ business_id, user_id, role, access, created_at: '1' });
let tables: Record<string, any[]>;
let inserted: string[] = [];
let outside: string[] = [];

function seed() {
  return {
    businesses: [{ id: BIZ, status: 'active', paid_until: null, grace_days: 0 }, { id: OTHER, status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [
      member(BIZ, 'owner', 'owner'), member(BIZ, 'editor', 'editor'), member(BIZ, 'viewer', 'viewer'), member(BIZ, 'cashier', 'editor', 'register'),
      member(BIZ, 'calendar', 'editor', 'calendar'), member(BIZ, 'agenda', 'editor', 'agenda'), member(OTHER, 'stranger', 'owner'),
    ],
    lead_staff: [
      { id: 'dana', business_id: BIZ, name: 'דנה', phone: '972500000001', active: true },
      { id: 'michal', business_id: BIZ, name: 'מיכל', phone: '972500000002', active: true },
      { id: 'gone', business_id: BIZ, name: 'עזבה', phone: '972500000003', active: false },
      { id: 'foreign', business_id: OTHER, name: 'זרה', phone: '972500000004', active: true },
    ],
    lead_departments: [
      { id: 'laser', business_id: BIZ, name: 'לייזר', staff_id: 'dana', active: true },
      { id: 'brows', business_id: BIZ, name: 'גבות', staff_id: 'michal', active: true },
      { id: 'empty', business_id: BIZ, name: 'בלי אחראי', staff_id: null, active: true },
      { id: 'left', business_id: BIZ, name: 'אחראית שעזבה', staff_id: 'gone', active: true },
      { id: 'crossed', business_id: BIZ, name: 'אחראית מעסק אחר', staff_id: 'foreign', active: true },
      { id: 'off', business_id: BIZ, name: 'כבויה', staff_id: 'dana', active: false },
      { id: 'theirs', business_id: OTHER, name: 'של אחרים', staff_id: 'foreign', active: true },
    ],
    leads: [
      { id: 'lead-1', business_id: BIZ, name: 'בדיקה', phone: '0500000011', department_id: 'laser', assigned_staff_id: 'dana', routed_at: '2026-12-01T00:00:00.000Z', routed_by: 'טופס: בדיקה' },
      { id: 'lead-new', business_id: BIZ, name: 'בדיקה ב', phone: '0500000012', department_id: null, assigned_staff_id: null, routed_at: null, routed_by: '' },
    ],
    lead_activities: [] as any[], lead_notifications: [] as any[],
  };
}

let POST: (req: Request) => Promise<Response>;
before(async () => {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => {
      const q = fakeDb(tables).from(t);
      for (const op of ['insert', 'upsert']) { const f = q[op]; q[op] = (...a: any[]) => { inserted.push(t); return f(...a); }; }
      // a real database answers with a copy — the fake hands out the row itself, which a later update would change
      const then = q.then;
      q.then = (ok: any, no: any) => then((r: any) => ok(structuredClone(r)), no);
      return q;
    },
    auth: { getUser: async (token: string) => ({ data: { user: tables.business_members.some((m) => m.user_id === token) ? { id: token } : null } }) },
    rpc: async (fn: string, a: any) => (fn === 'business_for_user' ? { data: tables.business_members.find((m) => m.user_id === a.uid)?.business_id ?? null, error: null } : { data: null, error: null }),
  };
  // any call out of the server (WhatsApp is Meta's Graph) is recorded — none is expected
  globalThis.fetch = (async (u: any) => { outside.push(String(u)); return new Response('{}', { status: 200 }); }) as any;
  // WhatsApp IS connected here, so "no message" is the route's choice and not a missing token
  process.env.WHATSAPP_TOKEN = 'test-token'; process.env.WHATSAPP_PHONE_NUMBER_ID = 'PNID';
  POST = (await import('../src/app/api/leads/assignment/route')).POST;
});
beforeEach(() => { tables = seed() as any; inserted = []; outside = []; });

async function call(body: Record<string, unknown>) {
  const res = await POST(new Request('http://x.test/api/leads/assignment', {
    method: 'POST', headers: { authorization: 'Bearer owner' }, body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() as any };
}
const lead = (id: string) => tables.leads.find((l) => l.id === id);

test('another person: routed_at stays when it is set, and is set when it was empty', async () => {
  const r = await call({ action: 'assign', leadId: 'lead-1', staffId: 'michal', send: false });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(lead('lead-1').assigned_staff_id, 'michal');
  assert.equal(lead('lead-1').routed_at, '2026-12-01T00:00:00.000Z');
  const n = await call({ action: 'assign', leadId: 'lead-new', staffId: 'dana', send: false });
  assert.equal(n.status, 200, JSON.stringify(n.body));
  assert.ok(lead('lead-new').routed_at && Date.now() - Date.parse(lead('lead-new').routed_at) < 60_000);
  assert.equal(lead('lead-new').routed_by, '', 'a move by hand writes no reason');
});

test('another department: routed_at stays when it is set, and is set when it was empty', async () => {
  const r = await call({ action: 'department', leadId: 'lead-1', departmentId: 'brows' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(lead('lead-1').department_id, 'brows');
  assert.equal(lead('lead-1').routed_at, '2026-12-01T00:00:00.000Z');
  const n = await call({ action: 'department', leadId: 'lead-new', departmentId: 'laser' });
  assert.equal(n.status, 200, JSON.stringify(n.body));
  assert.ok(lead('lead-new').routed_at && Date.now() - Date.parse(lead('lead-new').routed_at) < 60_000);
});
