/**
 * QA 2.154.0: every role against the nine routes that got a gate; memberAccess on a transient database error (finance, leads,
 * the client file); the clock's rate limit for a whole shift from one address; the push re-subscribe flow. Synthetic data only.
 */
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';

const BIZ = 'aaaaaaaa-0000-4000-8000-000000000001';
const LOCKED_BIZ = 'aaaaaaaa-0000-4000-8000-000000000002';
const LEAD_IN_CALENDAR = 'bbbbbbbb-0000-4000-8000-000000000001';
const LEAD_OTHER = 'bbbbbbbb-0000-4000-8000-000000000002';
const TOKEN = 'tok_QAQAQAQAQAQAQAQAQAQAQAQAQAQAQA12';

const ROLES = ['owner', 'editor', 'viewer', 'register', 'calendar', 'agenda', 'locked'] as const;
type Who = (typeof ROLES)[number];
const WRITERS: Who[] = ['owner', 'editor'];
const READERS: Who[] = ['owner', 'editor', 'viewer'];
const CODE: Record<Who, string> = { owner: '', editor: '', viewer: 'view_only', register: 'register_only', calendar: 'calendar_only', agenda: 'agenda_only', locked: 'business_locked' };

const tables: Record<string, any[]> = {};
/** which reads of business_members fail: none, only the query of `access`, or all of them */
let broken: 'no' | 'access' | 'all' = 'no';
const ERR = { code: '57014', message: 'canceling statement due to statement timeout' };

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  const member = (user_id: string, role: string, access: string, business_id = BIZ) => ({ business_id, user_id, role, access });
  Object.assign(tables, {
    businesses: [{ id: BIZ, status: 'active', paid_until: null, grace_days: 0, modules: ['dream', 'attendance'] },
      { id: LOCKED_BIZ, status: 'active', paid_until: '2020-01-01', grace_days: 0 }],
    profiles: ROLES.map((id) => ({ id, is_super_admin: false })),
    business_members: [member('owner', 'owner', 'full'), member('editor', 'editor', 'full'), member('viewer', 'viewer', 'full'),
      member('register', 'editor', 'register'), member('calendar', 'editor', 'calendar'), member('agenda', 'editor', 'agenda'),
      member('locked', 'owner', 'full', LOCKED_BIZ)],
    social_accounts: [{ id: 'acc-1', business_id: BIZ, provider: 'tiktok', display_name: 'חשבון לדוגמה' }],
    social_posts: [], media: [], push_subscriptions: [],
    scheduled_posts: [{ id: 'sp-1', business_id: BIZ, content_id: 'c-1', status: 'scheduled', destinations: [], results: {} }],
    appointments: [{ business_id: BIZ, lead_id: LEAD_IN_CALENDAR }],
    employees: [{ id: 'emp-1', user_id: 'owner', business_id: BIZ, name: 'עובדת לדוגמה', active: true, token: TOKEN }],
    brands: [], timeclock_settings: [], time_entries: [],
  });
  broken = 'no';
}

/** business_members, failing as asked; everything else chained on a failing query answers the error */
function members(): any {
  const real = fakeDb(tables).from('business_members');
  if (broken === 'no') return real;
  const failing: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (res: any) => Promise.resolve({ data: null, error: ERR }).then(res) : () => failing) });
  if (broken === 'all') return failing;
  return { select: (cols: string) => (cols === 'access' ? failing : real.select()) };
}

const realFetch = globalThis.fetch;
let outgoing = 0;

before(() => {
  reset();
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => (t === 'business_members' ? members() : fakeDb(tables).from(t)),
    rpc: async (fn: string, a: any) => {
      if (fn === 'business_for_user') return { data: a.uid === 'locked' ? LOCKED_BIZ : (ROLES as readonly string[]).includes(a.uid) ? BIZ : null, error: null };
      if (fn === 'client_files_allowed_for') return { data: true, error: null }; // the database said yes
      return { data: null, error: { code: 'PGRST202', message: 'none' } };
    },
    auth: { getUser: async (t: string) => ({ data: { user: (ROLES as readonly string[]).includes(t) ? { id: t } : null }, error: null }) },
    storage: { from: () => ({ remove: async () => ({ data: [], error: null }) }) },
  };
  globalThis.fetch = (async () => { outgoing++; return new Response(JSON.stringify({ results: [], result_count: 0 }), { status: 200 }); }) as any;
});
after(() => { globalThis.fetch = realFetch; });
beforeEach(() => { reset(); outgoing = 0; });

const as = (user: string, path: string, init: RequestInit = {}) =>
  new Request(`http://x${path}`, { ...init, headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json' } });
const post = (body: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body) });

type Route = { name: string; kind: 'read' | 'write'; call: (u: Who) => Promise<Response> };
const ROUTES: Route[] = [
  { name: 'social/accounts DELETE', kind: 'write', call: async (u) => (await import('../src/app/api/social/accounts/route')).DELETE(as(u, '/api/social/accounts?id=acc-1', { method: 'DELETE' })) },
  { name: 'schedule DELETE', kind: 'write', call: async (u) => (await import('../src/app/api/schedule/route')).DELETE(as(u, '/api/schedule?id=sp-1', { method: 'DELETE' })) },
  { name: 'meta/publish/status POST', kind: 'write', call: async (u) => (await import('../src/app/api/meta/publish/status/route')).POST(as(u, '/x', post({ accountId: 'none', containerId: '1' }))) },
  { name: 'tiktok/status POST', kind: 'write', call: async (u) => (await import('../src/app/api/tiktok/status/route')).POST(as(u, '/x', post({ accountId: 'none', publishId: '1' }))) },
  { name: 'media/imported DELETE', kind: 'write', call: async (u) => (await import('../src/app/api/media/imported/route')).DELETE(as(u, '/x', { method: 'DELETE', body: JSON.stringify({ source: 'instagram_post' }) })) },
  { name: 'schedule GET', kind: 'read', call: async (u) => (await import('../src/app/api/schedule/route')).GET(as(u, '/api/schedule?contentId=c-1')) },
  { name: 'social/check GET', kind: 'read', call: async (u) => (await import('../src/app/api/social/check/route')).GET(as(u, '/x')) },
  { name: 'insights/best-times GET', kind: 'read', call: async (u) => (await import('../src/app/api/insights/best-times/route')).GET(as(u, '/x')) },
  { name: 'music/search GET', kind: 'read', call: async (u) => (await import('../src/app/api/music/search/route')).GET(as(u, '/x?q=a')) },
  { name: 'doc/sign-status GET', kind: 'read', call: async (u) => (await import('../src/app/api/doc/sign-status/route')).GET(as(u, '/x')) },
];

for (const route of ROUTES) {
  test(`roles × ${route.name}`, async () => {
    const allowed = route.kind === 'write' ? WRITERS : READERS;
    for (const u of ROLES) {
      reset(); outgoing = 0;
      const before = JSON.stringify([tables.social_accounts, tables.scheduled_posts, tables.media]);
      const r = await route.call(u);
      if (allowed.includes(u)) {
        assert.notEqual(r.status, 401, u);
        assert.notEqual(r.status, 403, `${u} is allowed`);
      } else {
        assert.equal(r.status, 403, `${u} is refused`);
        assert.equal((await r.json()).code, CODE[u], u);
        assert.equal(outgoing, 0, `${u}: nothing asked of an outside service`);
        assert.equal(JSON.stringify([tables.social_accounts, tables.scheduled_posts, tables.media]), before, `${u}: nothing changed`);
      }
    }
  });
}

test('memberAccess fails on a transient error: finance and leads stay closed (only the access query, or all of them)', async () => {
  const { financeCaller } = await import('../src/lib/server/finance');
  const { leadsCaller } = await import('../src/lib/server/lead-departments');
  assert.equal((await financeCaller(as('owner', '/x'))).ok, true, 'healthy database: the owner');
  for (const mode of ['access', 'all'] as const) {
    for (const u of ['owner', 'register', 'calendar', 'agenda'] as const) {
      broken = mode;
      const f = await financeCaller(as(u, '/x'), { write: true });
      assert.equal(f.ok, false, `finance, ${mode}, ${u}`);
      assert.equal(!f.ok && f.status, 403);
      const l = await leadsCaller(as(u, '/x'), false);
      assert.ok('res' in l, `leads, ${mode}, ${u}`);
      assert.equal(l.res.status, 403);
    }
  }
});

test('memberAccess fails on a transient error: the client file is the narrowest view — a calendar client only, never the rest', async () => {
  const { clientFileCaller, leadOpenTo } = await import('../src/lib/server/client-file');
  const healthy = await clientFileCaller(as('owner', '/x'));
  assert.ok(healthy.ok && !healthy.agenda);
  broken = 'access';
  const c = await clientFileCaller(as('owner', '/x'));
  // the database's rule (client_files_allowed_for) said yes; the server narrows to the agenda view
  assert.ok(c.ok && c.agenda);
  assert.equal(c.ok && (await leadOpenTo(c, LEAD_OTHER)), false, 'a client with no appointment stays closed');
  assert.equal(c.ok && (await leadOpenTo(c, LEAD_IN_CALENDAR)), true);
});

// ---------- the clock ----------

const clockReq = (ip: string, init: RequestInit = {}) => new Request(`http://x/api/clock/${TOKEN}`, { ...init, headers: { 'x-forwarded-for': ip, 'content-type': 'application/json' } });
const ctx = { params: Promise.resolve({ token: TOKEN }) };

test('clock: the limit is per employee link — 10 punches and 60 reads a minute pass, the next is 429 in Hebrew; another link on the same Wi-Fi is not limited', async () => {
  const route = await import('../src/app/api/clock/[token]/route');
  const { resetRateLimits } = await import('../src/lib/server/rate-limit');
  resetRateLimits();
  for (let i = 0; i < 10; i++) {
    tables.time_entries.length = 0;
    const r = await route.POST(clockReq('192.0.2.10', post({ action: 'in' })), ctx);
    assert.equal(r.status, 200, `punch ${i + 1}`);
  }
  const over = await route.POST(clockReq('192.0.2.10', post({ action: 'in' })), ctx);
  assert.equal(over.status, 429);
  assert.ok(Number(over.headers.get('retry-after')) > 0);
  assert.match((await over.json()).message, /[א-ת]/);
  tables.time_entries.length = 0;
  assert.equal((await route.POST(clockReq('192.0.2.11', post({ action: 'in' })), ctx)).status, 200, 'another address is not limited');
  const { rateLimited } = await import('../src/lib/server/rate-limit');
  assert.equal(rateLimited(clockReq('192.0.2.10'), 'clock-punch:another-employee-link', 10, 60_000), null, 'another employee on the same Wi-Fi is not limited');
  for (let i = 0; i < 60; i++) assert.equal((await route.GET(clockReq('192.0.2.10'), ctx)).status, 200, `read ${i + 1}`);
  assert.equal((await route.GET(clockReq('192.0.2.10'), ctx)).status, 429);
  resetRateLimits();
});

// ---------- push re-subscribe ----------

test('push: a browser whose address belongs to another account gets a new one, once; other failures do not unsubscribe', async () => {
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = 'BElk'; // any base64url
  const set = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  const names = ['window', 'navigator', 'Notification'] as const;
  const saved = names.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  let made = 0, unsubscribed = 0;
  const sub = (n: number) => ({ toJSON: () => ({ endpoint: `https://fcm.googleapis.com/fcm/send/qa-device-${n}`, keys: { p256dh: 'p', auth: 'a' } }), unsubscribe: async () => { unsubscribed++; return true; } });
  const reg = { pushManager: { getSubscription: async () => sub(0), subscribe: async () => sub(++made) } };
  const Notification = { requestPermission: async () => 'granted' };
  set('window', { PushManager: {}, Notification, matchMedia: () => ({ matches: false }) });
  set('navigator', { userAgent: 'Android', serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } });
  set('Notification', Notification);
  const sent: string[] = [];
  let answers: number[] = [];
  const stubbed = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body)).endpoint); const s = answers.shift()!; return new Response(JSON.stringify(s === 200 ? { ok: true } : { message: `status ${s}` }), { status: s }); }) as any;
  try {
    const { enablePush } = await import('../src/features/register/notifications');
    answers = [409, 200];
    assert.equal((await enablePush('u')).ok, true);
    assert.deepEqual(sent.map((e) => e.slice(-1)), ['0', '1']);
    assert.equal(unsubscribed, 1);

    sent.length = 0; unsubscribed = 0; answers = [409, 409];
    assert.deepEqual(await enablePush('u'), { ok: false, message: 'status 409' });
    assert.equal(sent.length, 2, 'one retry only');

    for (const s of [400, 500, 403]) {
      sent.length = 0; unsubscribed = 0; answers = [s];
      assert.equal((await enablePush('u')).ok, false);
      assert.equal(unsubscribed, 0, `${s}: the subscription stays`);
    }
  } finally {
    globalThis.fetch = stubbed;
    for (const [k, d] of saved) if (d) Object.defineProperty(globalThis, k, d); else delete (globalThis as any)[k];
  }
});
