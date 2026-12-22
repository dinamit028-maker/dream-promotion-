/**
 * 2.148 — "a shared device" (business_members.shared_desk, migration 9000): the admin action member_shared_desk, what the
 * admin's cards and /api/business/me answer, before and after the migration. The database's rules: tests/sql/shared-desk-booked-by.check.sql.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';

const tables: Record<string, any[]> = {
  businesses: [{ id: 'sg', name: 'SaGabot', slug: 'sagabot', status: 'active', paid_until: null, grace_days: 0, lock_reason: '', created_at: '1' }],
  business_members: [
    { business_id: 'sg', user_id: 'sagit', role: 'owner', access: 'full', shared_desk: false },
    { business_id: 'sg', user_id: 'office', role: 'editor', access: 'agenda', shared_desk: false },
    { business_id: 'sg', user_id: 'karin', role: 'editor', access: 'calendar', shared_desk: false },
    { business_id: 'sg', user_id: 'noa', role: 'editor', access: 'register', shared_desk: false },
  ],
  profiles: ['aviv', 'sagit', 'office', 'karin', 'noa', 'stranger'].map((id) => ({ id, email: `${id}@example.test`, is_super_admin: id === 'aviv', current_business_id: 'sg' })),
  social_accounts: [], scheduled_posts: [], leads: [], ai_generations: [],
};
const emails = Object.fromEntries(tables.profiles.map((p) => [p.id, p.email]));
/** false = the database before migration 9000: no column shared_desk */
let migrated = true;
const noColumn = { code: 'PGRST204', message: "Could not find the 'shared_desk' column of 'business_members' in the schema cache" };

before(() => {
  const db = fakeDb(tables);
  const from = (table: string) => {
    const q = db.from(table);
    if (table !== 'business_members') return q;
    let failed = false;
    const select = q.select, update = q.update, then = q.then;
    q.select = (cols?: string) => { if (!migrated && String(cols).includes('shared_desk')) failed = true; return select.call(q); };
    q.update = (p: any) => { if (!migrated && 'shared_desk' in p) { failed = true; return q; } return update.call(q, p); };
    q.then = (res: any, rej: any) => (failed ? Promise.resolve({ data: null, error: noColumn }).then(res, rej) : then.call(q, res, rej));
    return q;
  };
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    ...db, from,
    rpc: async (_fn: string, a: { uid: string }) => ({ data: tables.profiles.find((p) => p.id === a.uid)?.current_business_id ?? null }),
    auth: {
      getUser: async (t: string) => ({ data: { user: emails[t] ? { id: t, email: emails[t] } : null } }),
      admin: { getUserById: async (id: string) => ({ data: { user: emails[id] ? { id, email: emails[id], email_confirmed_at: '2026-10-01T00:00:00Z' } : null } }) },
    },
  };
});

const call = async (who: string, user: string, on: unknown) => {
  const api = await import('../src/app/api/admin/businesses/route');
  const r = await api.PATCH(new Request('http://x/api/admin/businesses', { method: 'PATCH', headers: { authorization: `Bearer ${who}`, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'sg', action: 'member_shared_desk', email: `${user}@example.test`, on }) }));
  return { status: r.status, message: String((await r.json()).message ?? '') };
};
const row = (u: string) => tables.business_members.find((m) => m.user_id === u);
const me = async (who: string) => {
  const api = await import('../src/app/api/business/me/route');
  return (await api.GET(new Request('http://x/api/business/me', { headers: { authorization: `Bearer ${who}` } }))).json();
};
const card = async () => {
  const api = await import('../src/app/api/admin/businesses/route');
  return (await (await api.GET(new Request('http://x/api/admin/businesses', { headers: { authorization: 'Bearer aviv' } }))).json()).businesses[0];
};

test('member_shared_desk: the super admin only', async () => {
  for (const who of ['sagit', 'office', 'karin']) assert.equal((await call(who, 'office', true)).status, 403, who);
  assert.equal((await call('nobody', 'office', true)).status >= 401, true, 'no session');
  assert.equal(row('office')!.shared_desk, false);
});

test('member_shared_desk: a calendar member only; bad values and strangers refused', async () => {
  for (const u of ['sagit', 'noa']) {
    const r = await call('aviv', u, true);
    assert.equal(r.status, 400, u);
    assert.match(r.message, /רק למשתמש "יומן בלבד"/);
    assert.equal(row(u)!.shared_desk, false);
  }
  assert.equal((await call('aviv', 'office', 'yes')).status, 400, 'not a boolean');
  assert.match((await call('aviv', 'stranger', true)).message, /לא חבר/);
  assert.equal((await call('aviv', 'ghost', true)).status, 400, 'no such user');
  assert.equal(row('office')!.shared_desk, false);
});

test('member_shared_desk: agenda and calendar on and off; the cards and /api/business/me follow', async () => {
  assert.equal((await me('office')).sharedDesk, false);
  for (const u of ['office', 'karin']) {
    assert.equal((await call('aviv', u, true)).status, 200, u);
    assert.equal(row(u)!.shared_desk, true);
    assert.equal((await me(u)).sharedDesk, true);
  }
  assert.equal((await me('sagit')).sharedDesk, false, 'the other members: nothing changes');
  const members = (await card()).members;
  assert.equal(members.find((m: any) => m.email === 'office@example.test').sharedDesk, true);
  assert.equal(members.find((m: any) => m.email === 'sagit@example.test').sharedDesk, false);
  assert.equal((await call('aviv', 'karin', false)).status, 200);
  assert.equal((await me('karin')).sharedDesk, false);
});

test('/api/business/me: a super admin is never a shared device', async () => {
  tables.business_members.push({ business_id: 'sg', user_id: 'aviv', role: 'editor', access: 'agenda', shared_desk: true });
  try { assert.equal((await me('aviv')).sharedDesk, false); } finally { tables.business_members.pop(); }
});

test('before migration 9000: a clear message, the cards without the field, /api/business/me answers false', async () => {
  migrated = false;
  const kept = tables.business_members.map((m) => m.shared_desk);
  for (const m of tables.business_members) delete m.shared_desk;
  try {
    const r = await call('aviv', 'office', true);
    assert.equal(r.status, 400);
    assert.match(r.message, /צריך להריץ את מיגרציה 20261222009000/);
    assert.equal((await me('office')).sharedDesk, false);
    assert.equal((await me('office')).access, 'agenda', 'the rest of the answer as before');
    assert.equal((await card()).members.find((m: any) => m.email === 'office@example.test').sharedDesk, undefined);
  } finally { migrated = true; tables.business_members.forEach((m, i) => { m.shared_desk = kept[i]; }); }
});

test('2.148 after QA: another access turns "a shared device" off (only a calendar member has it)', async () => {
  const api = await import('../src/app/api/admin/businesses/route');
  const add = (access: string) => api.PATCH(new Request('http://x/api/admin/businesses', { method: 'PATCH',
    headers: { authorization: 'Bearer aviv', 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'sg', action: 'add_member', email: 'office@example.test', access }) }));
  assert.equal((await call('aviv', 'office', true)).status, 200);
  assert.equal((await add('calendar')).status, 200);
  assert.equal(row('office')!.shared_desk, true, 'still a calendar member — stays on');
  assert.equal((await add('full')).status, 200);
  assert.equal(row('office')!.access, 'full');
  assert.equal(row('office')!.shared_desk, false, 'an owner is never a shared device');
  assert.equal((await me('office')).sharedDesk, false);
  row('office')!.access = 'agenda'; row('office')!.role = 'editor';
});
