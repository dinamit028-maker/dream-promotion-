/**
 * 2.151 — POST /api/leads/assignment { action: 'department' }: the owner moves a lead to another department. In-memory
 * database; synthetic data only. Never a WhatsApp message and never a lead_notifications row, even with WhatsApp connected.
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

async function move(user: string | null, leadId: string, departmentId: string | null, extra: Record<string, unknown> = {}) {
  const res = await POST(new Request('http://x.test/api/leads/assignment', {
    method: 'POST', headers: user ? { authorization: `Bearer ${user}` } : {}, body: JSON.stringify({ action: 'department', leadId, departmentId, ...extra }),
  }));
  return { status: res.status, body: await res.json() as any };
}
const lead = (id = 'lead-1') => tables.leads.find((l) => l.id === id);
const untouched = () => {
  assert.deepEqual(tables.leads, seed().leads, 'no lead changed');
  assert.deepEqual(tables.lead_activities, []);
};
const noMessage = () => {
  assert.deepEqual(tables.lead_notifications, []);
  assert.ok(!inserted.includes('lead_notifications'), `inserts: ${inserted}`);
  assert.deepEqual(outside, [], 'nothing was called outside');
};

test('the owner moves a lead: the department, its person, one note — and no WhatsApp even with send: true', async () => {
  const r = await move('owner', 'lead-1', 'brows', { send: true });
  assert.equal(r.status, 200);
  assert.equal(r.body.sent, null);
  assert.deepEqual([r.body.lead.departmentId, r.body.lead.assignedStaffId], ['brows', 'michal']);
  assert.deepEqual([lead().department_id, lead().assigned_staff_id, lead().routed_at, lead().routed_by], ['brows', 'michal', '2026-12-01T00:00:00.000Z', 'טופס: בדיקה']);
  assert.deepEqual(tables.lead_activities.map((a) => [a.business_id, a.user_id, a.lead_id, a.kind, a.body]),
    [[BIZ, 'owner', 'lead-1', 'note', '🏷️ הליד הועבר למחלקה אחרת']]);
  noMessage();
});

test('a lead never routed gets routed_at', async () => {
  assert.equal((await move('owner', 'lead-new', 'laser')).status, 200);
  assert.ok(lead('lead-new').routed_at);
  assert.deepEqual([lead('lead-new').department_id, lead('lead-new').assigned_staff_id], ['laser', 'dana']);
  assert.equal(tables.lead_activities[0].body, '🏷️ הליד הועבר למחלקה אחרת');
  noMessage();
});

test('a department with no person, a person who left, or a person of another business: the person stays', async () => {
  for (const d of ['empty', 'left', 'crossed']) {
    assert.equal((await move('owner', 'lead-1', d)).status, 200, d);
    assert.deepEqual([lead().department_id, lead().assigned_staff_id], [d, 'dana'], d);
  }
  noMessage();
});

test('the same department again: nothing is written', async () => {
  assert.equal((await move('owner', 'lead-1', 'laser')).status, 200);
  untouched();
});

test('only the owner: an editor, a viewer, a cashier, a calendar or agenda member get 403; no session 401', async () => {
  for (const u of ['editor', 'viewer', 'cashier', 'calendar', 'agenda']) {
    assert.equal((await move(u, 'lead-1', 'brows')).status, 403, u);
  }
  assert.equal((await move(null, 'lead-1', 'brows')).status, 401);
  untouched(); noMessage();
});

test('a department that is off, of another business, or unknown: 400', async () => {
  for (const d of ['off', 'theirs', 'nope']) {
    const r = await move('owner', 'lead-1', d);
    assert.equal(r.status, 400, d);
    assert.match(r.body.message, /מחלקה פעילה/);
  }
  untouched(); noMessage();
});

test('the owner of another business does not touch the lead: 404', async () => {
  assert.equal((await move('stranger', 'lead-1', 'theirs')).status, 404);
  untouched(); noMessage();
});

test('no department (empty / null) is refused — the route never takes a lead out of its department', async () => {
  for (const d of [null, '']) assert.equal((await move('owner', 'lead-1', d)).status, 400);
  untouched(); noMessage();
});

test('routed by someone else in the meantime: 409, nothing written', async () => {
  // the Meta import moves the lead after the owner's card read it — the owner's move does not overwrite it
  const realFrom = (globalThis as any).__DP_TEST_ADMIN_DB__.from;
  let reads = 0;
  (globalThis as any).__DP_TEST_ADMIN_DB__.from = (t: string) => {
    const q = realFrom(t);
    if (t === 'leads') {
      const then = q.then;
      // right after the route's first read of the lead answers (its copy is the old one), the row changes in the "database"
      q.then = (ok: any, no: any) => then((r: any) => { if (++reads === 1) { lead().department_id = 'empty'; lead().assigned_staff_id = null; } return ok(r); }, no);
    }
    return q;
  };
  try {
    const r = await move('owner', 'lead-1', 'brows');
    assert.equal(r.status, 409);
    assert.equal(lead().department_id, 'empty');
    assert.deepEqual(tables.lead_activities, []);
    noMessage();
  } finally { (globalThis as any).__DP_TEST_ADMIN_DB__.from = realFrom; }
});
