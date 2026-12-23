/**
 * 2.154.0 — security hardening, phase 1: the cron secret (one constant-time check), membership that fails closed on a database
 * error, the push allowlist (and an endpoint never moved to another account), the archive's kind, the role gates of the routes
 * that had none, APP_ACCESS_CODE ignored in production, OAuth reasons, and the global security headers. Synthetic data only.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fakeDb } from './fakedb';

const BIZ = 'biz-sec-a';
const tables: Record<string, any[]> = {};
const memberOf: Record<string, string | null> = {};
/** when set, every read of business_members fails with this error (a database that is down, or a missing column) */
let membersError: { code: string; message: string } | null = null;

function reset() {
  for (const k of Object.keys(tables)) delete tables[k];
  Object.assign(tables, {
    businesses: [{ id: BIZ, status: 'active', paid_until: null, grace_days: 0 }],
    profiles: ['owner', 'cashier', 'cal', 'agenda', 'viewer', 'lonely'].map((id) => ({ id, is_super_admin: false })),
    business_members: [
      { business_id: BIZ, user_id: 'owner', role: 'owner', access: 'full' },
      { business_id: BIZ, user_id: 'cashier', role: 'editor', access: 'register' },
      { business_id: BIZ, user_id: 'cal', role: 'editor', access: 'calendar' },
      { business_id: BIZ, user_id: 'agenda', role: 'editor', access: 'agenda' },
      { business_id: BIZ, user_id: 'viewer', role: 'viewer', access: 'full' },
    ],
    social_accounts: [{ id: 'acc-1', business_id: BIZ, provider: 'tiktok', access_token: 'sealed', display_name: 'חשבון לדוגמה' }],
    scheduled_posts: [{ id: 'sp-1', business_id: BIZ, content_id: 'c-1', status: 'scheduled', destinations: [], results: {} }],
    media: [], push_subscriptions: [],
  });
  Object.assign(memberOf, { owner: BIZ, cashier: BIZ, cal: BIZ, agenda: BIZ, viewer: BIZ, lonely: null });
  membersError = null;
}

/** a query of business_members that answers the error, whatever is chained on it */
const failing = (e: { code: string; message: string }): any => {
  const q: any = new Proxy({}, { get: (_t, k) => (k === 'then' ? (res: any) => Promise.resolve({ data: null, error: e }).then(res) : () => q) });
  return q;
};

before(() => {
  reset();
  (globalThis as any).__DP_TEST_ADMIN_DB__ = {
    from: (t: string) => (t === 'business_members' && membersError ? failing(membersError) : fakeDb(tables).from(t)),
    rpc: async (fn: string, a: any) => (fn === 'business_for_user' ? { data: memberOf[a.uid] ?? null, error: null } : { data: null, error: { code: 'PGRST202', message: 'none' } }),
    auth: { getUser: async (t: string) => ({ data: { user: t && t in memberOf ? { id: t } : null }, error: null }) },
    storage: { from: () => ({ remove: async () => ({ data: [], error: null }) }) },
  };
});
beforeEach(reset);

const as = (user: string, url: string, init: RequestInit = {}) =>
  new Request(url, { ...init, headers: { authorization: `Bearer ${user}`, 'content-type': 'application/json', ...(init.headers as Record<string, string> ?? {}) } });

// ---------- the cron secret ----------

test('cron: one constant-time check — Bearer or x-cron-secret; no secret set = refused', async () => {
  const { cronAllowed, safeEqual } = await import('../src/lib/server/secret-check');
  const r = (h: Record<string, string>) => new Request('http://x/api/cron/commerce', { headers: h });
  const S = 'cron-secret-for-tests';
  assert.equal(cronAllowed(r({ authorization: `Bearer ${S}` }), undefined), false, 'no secret configured');
  assert.equal(cronAllowed(r({}), ''), false);
  assert.equal(cronAllowed(r({ authorization: `Bearer ${S}` }), S), true, 'Vercel Cron');
  assert.equal(cronAllowed(r({ 'x-cron-secret': S }), S), true, 'pg_cron');
  assert.equal(cronAllowed(r({ authorization: `Bearer ${S}x` }), S), false);
  assert.equal(cronAllowed(r({ authorization: S }), S), false, 'without "Bearer"');
  assert.equal(cronAllowed(r({ 'x-cron-secret': 'short' }), S), false);
  assert.equal(cronAllowed(r({}), 'abc'), false, 'a short secret still works as before — only an empty header is refused');
  assert.equal(cronAllowed(r({ 'x-cron-secret': 'abc' }), 'abc'), true, 'no minimum length: an existing short secret keeps working');
  assert.equal(safeEqual('שלום', 'שלום'), true);
  assert.equal(safeEqual('שלום', 'שלוס'), false);
  assert.equal(safeEqual('a', 'aa'), false);
});

test('cron: every /api/cron/* route uses the shared check, none compares the secret itself', () => {
  const dirs = readdirSync('src/app/api/cron');
  assert.ok(dirs.length >= 8);
  for (const d of dirs) {
    const src = readFileSync(`src/app/api/cron/${d}/route.ts`, 'utf8');
    assert.match(src, /cronAllowed\(req\)/, d);
    assert.doesNotMatch(src, /===\s*`Bearer|x-cron-secret'\)\s*===/, `${d}: no plain === compare`);
  }
});

// ---------- membership fails closed ----------

test('memberAccess / memberRole: a database error fails closed; only a missing column (42703) is the legacy "full" / "owner"', async () => {
  const { memberAccess, memberRole, blockedFor, readBlockedFor, registerOnly } = await import('../src/lib/server/business');
  assert.equal(await memberAccess('owner', BIZ), 'full');
  assert.equal(await memberRole('owner', BIZ), 'owner');
  membersError = { code: 'XX000', message: 'connection reset' };
  assert.equal(await memberAccess('owner', BIZ), 'register', 'an error is never "full"');
  assert.equal(await memberRole('owner', BIZ), 'viewer', 'an error is never "owner"');
  assert.equal(await registerOnly('owner'), true);
  assert.equal((await blockedFor('owner'))?.code, 'register_only');
  assert.equal((await readBlockedFor('owner'))?.code, 'register_only');
  membersError = { code: '42703', message: 'column business_members.access does not exist' };
  assert.equal(await memberAccess('owner', BIZ), 'full', 'before the migration: nobody is limited yet');
  assert.equal(await memberRole('owner', BIZ), 'owner');
  assert.equal(await blockedFor('owner'), null);
});

test('readBlockedFor: locked / cashier / calendar / agenda refused, a viewer reads; blockedFor refuses the viewer too', async () => {
  const { blockedFor, readBlockedFor } = await import('../src/lib/server/business');
  assert.equal(await readBlockedFor('owner'), null);
  assert.equal(await readBlockedFor('viewer'), null, 'a viewer may read');
  assert.equal((await blockedFor('viewer'))?.code, 'view_only');
  assert.equal((await readBlockedFor('cashier'))?.code, 'register_only');
  assert.equal((await readBlockedFor('cal'))?.code, 'calendar_only');
  assert.equal((await readBlockedFor('agenda'))?.code, 'agenda_only');
  assert.equal((await readBlockedFor('lonely'))?.code, 'business_locked', 'no business = nothing to read');
  tables.businesses[0].paid_until = '2020-01-01';
  assert.equal((await readBlockedFor('owner'))?.code, 'business_locked');
});

// ---------- the routes that had no gate (a sample) ----------

test('social/accounts DELETE: a cashier, a calendar member and a viewer cannot disconnect an account', async () => {
  const { DELETE } = await import('../src/app/api/social/accounts/route');
  for (const [u, code] of [['cashier', 'register_only'], ['cal', 'calendar_only'], ['viewer', 'view_only']] as const) {
    const r = await DELETE(as(u, 'http://x/api/social/accounts?id=acc-1', { method: 'DELETE' }));
    assert.equal(r.status, 403, u);
    assert.equal((await r.json()).code, code, u);
  }
  assert.equal(tables.social_accounts.length, 1, 'still connected');
});

test('schedule: GET refuses a cashier and a calendar member (a viewer reads); DELETE refuses a viewer', async () => {
  const { GET, DELETE } = await import('../src/app/api/schedule/route');
  assert.equal((await GET(as('cashier', 'http://x/api/schedule?contentId=c-1'))).status, 403);
  assert.equal((await GET(as('cal', 'http://x/api/schedule?contentId=c-1'))).status, 403);
  const v = await GET(as('viewer', 'http://x/api/schedule?contentId=c-1'));
  assert.equal(v.status, 200);
  assert.equal((await v.json()).schedule?.id, 'sp-1');
  const d = await DELETE(as('viewer', 'http://x/api/schedule?id=sp-1', { method: 'DELETE' }));
  assert.equal(d.status, 403);
  assert.equal(tables.scheduled_posts[0].status, 'scheduled', 'not cancelled');
  const ok = await DELETE(as('owner', 'http://x/api/schedule?id=sp-1', { method: 'DELETE' }));
  assert.equal(ok.status, 200);
  assert.equal(tables.scheduled_posts[0].status, 'cancelled');
});

test('media/imported DELETE: a viewer and an agenda member delete nothing', async () => {
  const { DELETE } = await import('../src/app/api/media/imported/route');
  tables.media.push({ id: 'm-1', user_id: 'viewer', business_id: BIZ, source: 'instagram_post', storage_path: 'viewer/x.jpg' });
  for (const u of ['viewer', 'agenda']) {
    const r = await DELETE(as(u, 'http://x/api/media/imported', { method: 'DELETE', body: JSON.stringify({ source: 'instagram_post' }) }));
    assert.equal(r.status, 403, u);
  }
  assert.equal(tables.media.length, 1);
});

test('music/search: a member with full access of a business only — never an open proxy', async () => {
  const { GET } = await import('../src/app/api/music/search/route');
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = (async () => { asked++; return new Response(JSON.stringify({ results: [], result_count: 0 }), { status: 200 }); }) as any;
  try {
    assert.equal((await GET(as('lonely', 'http://x/api/music/search?q=x'))).status, 403, 'no business');
    assert.equal((await GET(as('cashier', 'http://x/api/music/search?q=x'))).status, 403);
    assert.equal(asked, 0, 'nothing was asked of Openverse');
    assert.equal((await GET(as('owner', 'http://x/api/music/search?q=x'))).status, 200);
    assert.equal(asked, 1);
  } finally { globalThis.fetch = real; }
});

test('doc/sign-status: refused to a calendar member, a viewer reads it', async () => {
  const { GET } = await import('../src/app/api/doc/sign-status/route');
  assert.equal((await GET(as('cal', 'http://x/api/doc/sign-status'))).status, 403);
  assert.equal((await GET(as('viewer', 'http://x/api/doc/sign-status'))).status, 200);
  assert.equal((await GET(new Request('http://x/api/doc/sign-status'))).status, 401);
});

test('every route of the list has its gate (source check)', () => {
  const gates: [string, RegExp][] = [
    ['social/accounts', /export async function DELETE[\s\S]*blockedFor\(userId\)/],
    ['schedule', /export async function GET[\s\S]*readBlockedFor\(userId\)[\s\S]*export async function DELETE[\s\S]*blockedFor\(userId\)/],
    ['meta/publish/status', /blockedFor\(userId\)/], ['tiktok/status', /blockedFor\(userId\)/],
    ['social/check', /readBlockedFor\(userId\)/], ['insights/best-times', /readBlockedFor\(userId\)/],
    ['media/imported', /blockedFor\(userId\)/], ['music/search', /readBlockedFor\(userId\)[\s\S]*businessOf\(userId\)/],
    ['doc/sign-status', /readBlockedFor\(userId\)/],
  ];
  for (const [r, re] of gates) assert.match(readFileSync(`src/app/api/${r}/route.ts`, 'utf8'), re, r);
});

// ---------- push ----------

test('push: only the browsers\' push services', async () => {
  const { pushEndpointAllowed } = await import('../src/lib/server/push-endpoint');
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc123def456', 'https://web.push.apple.com/QGx0abc123', 'https://updates.push.services.mozilla.com/wpush/v2/abc123',
    'https://wns2-par02p.notify.windows.com/w/?token=abc123']) assert.equal(pushEndpointAllowed(ok), true, ok);
  for (const bad of ['https://attacker.example.com/collect/abcdef', 'http://fcm.googleapis.com/fcm/send/abc123def456', 'https://push.apple.com/abc123456789',
    'https://fcm.googleapis.com.attacker.example.com/abc123', 'https://evilpush.apple.com.example.com/abc', 'https://notify.windows.com/abcdef1234',
    'https://user:pw@fcm.googleapis.com/fcm/send/abc123', 'https://fcm.googleapis.com:8443/fcm/send/abc123', 'not a url', ''])
    assert.equal(pushEndpointAllowed(bad), false, bad);
});

test('push/subscribe: another host is refused; an endpoint of another account is never moved', async () => {
  const { POST } = await import('../src/app/api/push/subscribe/route');
  const keys = { p256dh: 'p'.repeat(40), auth: 'a'.repeat(16) };
  const send = (u: string, endpoint: string) => POST(as(u, 'http://x/api/push/subscribe', { method: 'POST', body: JSON.stringify({ endpoint, keys, label: 'Android' }) }));
  assert.equal((await send('owner', 'https://attacker.example.com/collect/abcdef')).status, 400);
  const ep = 'https://fcm.googleapis.com/fcm/send/device-one-123';
  assert.equal((await send('owner', ep)).status, 200);
  assert.equal((await send('owner', ep)).status, 200, 'the same account again: fine');
  const taken = await send('cal', ep);
  assert.equal(taken.status, 409);
  assert.equal((await taken.json()).code, 'endpoint_taken');
  assert.deepEqual(tables.push_subscriptions.map((r) => r.user_id), ['owner'], 'still the owner\'s');
});

// ---------- the archive's kind ----------

test('archive: the kind is one of video / image / audio, never free text', async () => {
  const { archiveKind } = await import('../src/lib/server/media-kind');
  for (const k of ['video', 'image', 'audio']) assert.equal(archiveKind(k), k);
  for (const k of ['../owner', 'video/../../x', 'Video', '', null, undefined, 3, {}]) assert.equal(archiveKind(k), null, String(k));
  assert.match(readFileSync('src/app/api/archive/route.ts', 'utf8'), /const kind = archiveKind\(rawKind\);\s*\n\s*if \(!kind\)/);
});

// ---------- APP_ACCESS_CODE ----------

test('APP_ACCESS_CODE: ignored completely in production; elsewhere compared in constant time', async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://sb.test'; process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}', { status: 401 })) as any;   // no valid session
  const saved = { env: process.env.VERCEL_ENV, code: process.env.APP_ACCESS_CODE };
  try {
    const { accessCodeOf, accessDenied } = await import('../src/lib/server/access');
    assert.equal(accessCodeOf({ VERCEL_ENV: 'production', APP_ACCESS_CODE: 'test-code-1234' }), undefined);
    assert.equal(accessCodeOf({ VERCEL_ENV: 'preview', APP_ACCESS_CODE: 'test-code-1234' }), 'test-code-1234');
    assert.equal(accessCodeOf({ APP_ACCESS_CODE: '' }), undefined);
    const withCode = (c: string) => new Request('http://x/api/ai', { headers: { 'x-access-code': c } });
    process.env.APP_ACCESS_CODE = 'test-code-1234';
    process.env.VERCEL_ENV = 'production';
    assert.equal((await accessDenied(withCode('test-code-1234')))?.status, 401, 'production: the code opens nothing');
    process.env.VERCEL_ENV = 'preview';
    assert.equal(await accessDenied(withCode('test-code-1234')), null, 'a test copy: the code works');
    assert.equal((await accessDenied(withCode('test-code-123')))?.status, 401);
    assert.equal((await accessDenied(withCode('')))?.status, 401);
  } finally {
    globalThis.fetch = real;
    if (saved.env === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = saved.env;
    if (saved.code === undefined) delete process.env.APP_ACCESS_CODE; else process.env.APP_ACCESS_CODE = saved.code;
  }
});

// ---------- OAuth reasons ----------

test('OAuth callbacks: only a known reason code reaches the screen', async () => {
  const { oauthReason } = await import('../src/lib/server/oauth-reason');
  assert.equal(oauthReason('access_denied'), 'access_denied');
  assert.equal(oauthReason('USER_DENIED'), 'user_denied');
  assert.equal(oauthReason('הודעה מזויפת: התקשרו ל-050'), 'failed');
  assert.equal(oauthReason(null), 'failed');
  for (const f of ['src/app/api/tiktok/callback/route.ts', 'src/app/api/meta/callback/route.ts'])
    assert.doesNotMatch(readFileSync(f, 'utf8'), /error_description|encodeURIComponent\(String\(e|encodeURIComponent\(m\./, f);
});

// ---------- headers ----------

test('next.config: the global security headers come first, so /pay, /h, /hc keep their own (the later block wins)', async () => {
  const cfg = (await import(new URL('../next.config.mjs', import.meta.url).href)).default as any;
  assert.equal(cfg.poweredByHeader, false);
  const blocks: { source: string; headers: { key: string; value: string }[] }[] = await cfg.headers();
  const at = (s: string) => blocks.findIndex((b) => b.source === s);
  const global = blocks[at('/:path*')];
  const val = (b: typeof global, k: string) => b.headers.find((h) => h.key === k)?.value;
  assert.equal(val(global, 'X-Frame-Options'), 'SAMEORIGIN');
  assert.equal(val(global, 'Content-Security-Policy'), "frame-ancestors 'self'");
  assert.equal(val(global, 'X-Content-Type-Options'), 'nosniff');
  assert.equal(val(global, 'Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.equal(val(global, 'Permissions-Policy'), 'camera=(self), microphone=(self), geolocation=(self), payment=()');
  assert.equal(val(global, 'Strict-Transport-Security'), 'max-age=63072000', 'no includeSubDomains');
  for (const s of ['/pay/:path*', '/:dir(h|hc)/:path*']) {
    assert.ok(at(s) > at('/:path*'), `${s} after the global block`);
    assert.equal(val(blocks[at(s)], 'X-Frame-Options'), 'DENY');
    assert.match(val(blocks[at(s)], 'Content-Security-Policy') ?? '', /frame-ancestors 'none'/);
  }
  const links = blocks[at('/:dir(d|q|f|join|clock|c)/:path*')];
  assert.ok(at('/:dir(d|q|f|join|clock|c)/:path*') > at('/:path*'));
  assert.equal(val(links, 'X-Robots-Tag'), 'noindex, nofollow');
  assert.equal(val(links, 'Referrer-Policy'), 'no-referrer');
  const book = blocks[at('/book/:path*')];
  assert.equal(val(book, 'Referrer-Policy'), 'no-referrer');
  assert.equal(val(book, 'X-Robots-Tag'), undefined, 'the booking page stays indexable');
  assert.equal(val(blocks[at('/api/:dir(doc|quote)/:path*')], 'X-Robots-Tag'), 'noindex');
});

// ---------- admin ----------

test('admin/costs and admin/benchmark: the platform owner only (an ADMIN_EMAILS admin is refused)', () => {
  for (const r of ['costs', 'benchmark']) {
    const src = readFileSync(`src/app/api/admin/${r}/route.ts`, 'utf8');
    assert.match(src, /superAdminOnly\(req\)/, r);
    assert.doesNotMatch(src, /requireAdmin\(req\)/, r);
  }
  assert.match(readFileSync('src/app/api/admin/benchmark/route.ts', 'utf8'), /rateLimited\(req, 'admin-benchmark'/);
});
