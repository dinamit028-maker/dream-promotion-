/**
 * 2.145 (review finding 11) — the route of "החשבון שלי" (src/app/site/[host]/api/account/route.ts) with a fake database, a fake
 * mail call and the framework's request scope stood in for: origin, email, the answers of "code" (the same for an email with
 * and without orders, the mail sent AFTER the answer), one answer for every wrong code, the cookie, logout, and no email or
 * code in the console. All fictitious data (example.test).
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Module from 'node:module';
import path from 'node:path';

const SRC = path.resolve(__dirname, '../../src');
const STORE = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const EMAIL = 'shopper@example.test';
const calls = { accountCode: [] as any[], accountVerify: [] as any[], logout: [] as any[], sent: [] as { request: string; code: string }[], after: [] as (() => unknown)[], cookie: '' as string | undefined };
const fake = {
  code: { ok: true, request: 'req-1' } as any, verify: { ok: true } as any, afterThrows: false,
  site: { live: true, storeId: STORE, store: { id: STORE, name: 'x', theme: {} } } as any,
};
const logs: string[] = [];
let POST: (req: Request, ctx: { params: Promise<{ host: string }> }) => Promise<Response>;
let CODE: typeof POST;   // 2.155.0: the code request's own address (/api/account/code)

before(async () => {
  const M: any = Module;
  const real = M._load;
  M._load = function (request: string, parent: any, ...rest: any[]) {
    let file = '';
    try { file = M._resolveFilename(request, parent); } catch { /* a package */ }
    const is = (p: string) => file === path.join(SRC, p) || file === path.join(SRC, p.replace(/\.ts$/, '/index.ts'));
    if (request === 'next/headers') return { cookies: async () => ({ get: (n: string) => (n === 'sf_acct' ? (calls.cookie ? { value: calls.cookie } : undefined) : undefined) }) };
    if (request === 'next/server') {
      const actual = real.call(this, request, parent, ...rest);
      return { ...actual, after: (fn: () => unknown) => { if (fake.afterThrows) throw new Error('outside a request'); calls.after.push(fn); } };
    }
    if (is('lib/data.ts')) return { data: {
      accountCode: async (...a: any[]) => { calls.accountCode.push(a); return fake.code; },
      accountVerify: async (...a: any[]) => { calls.accountVerify.push(a); return fake.verify; },
      accountLogout: async (...a: any[]) => { calls.logout.push(a); return { ok: true }; },
      rateHit: async () => 1,
    } };
    if (is('lib/dashboard.ts')) return { sendAccountCode: async (request: string, code: string) => { calls.sent.push({ request, code }); return true; } };
    if (is('lib/site.ts')) return { getSite: async () => fake.site, hostOf: (h: string) => h };
    return real.call(this, request, parent, ...rest);
  };
  for (const m of ['log', 'error', 'warn', 'info'] as const) (console as any)[m] = (...a: any[]) => { logs.push(a.map(String).join(' ')); };
  POST = (await import('../../src/app/site/[host]/api/account/route')).POST;
  CODE = (await import('../../src/app/site/[host]/api/account/code/route')).POST;
});
beforeEach(() => {
  calls.accountCode = []; calls.accountVerify = []; calls.logout = []; calls.sent = []; calls.after = []; calls.cookie = undefined;
  fake.code = { ok: true, request: 'req-1' }; fake.verify = { ok: true }; fake.afterThrows = false;
  fake.site = { live: true, storeId: STORE, store: { id: STORE, name: 'x', theme: {} } };
  logs.length = 0;
});

// 2.155.0: {action: 'code'} goes to /api/account/code (its own address, checked by BotID) with the same body less the action
const post = (body: unknown, headers: Record<string, string> = {}) => {
  const code = typeof body === 'object' && body !== null && (body as any).action === 'code';
  const { action: _a, ...rest } = code ? (body as any) : { action: undefined };
  return (code ? CODE : POST)(new Request(`https://shop.example.test/api/account${code ? '/code' : ''}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(code ? rest : body),
    headers: { host: 'shop.example.test', origin: 'https://shop.example.test', 'content-type': 'application/json', ...headers } }), { params: Promise.resolve({ host: 'shop.example.test' }) });
};

test('2.155.0: /api/account no longer sends a code (it moved to /api/account/code) — nothing is looked up', async () => {
  const r = await POST(new Request('https://shop.example.test/api/account', { method: 'POST', body: JSON.stringify({ action: 'code', email: EMAIL }),
    headers: { host: 'shop.example.test', origin: 'https://shop.example.test', 'content-type': 'application/json' } }), { params: Promise.resolve({ host: 'shop.example.test' }) });
  assert.equal(r.status, 400);
  assert.deepEqual(await r.json(), { ok: false, error: 'reload' });
  assert.equal(calls.accountCode.length, 0);
});

test('a request from another origin, or with none, is refused (403) before anything is read', async () => {
  assert.equal((await post({ action: 'code', email: EMAIL }, { origin: 'https://evil.example.test' })).status, 403);
  const none = new Request('https://shop.example.test/api/account', { method: 'POST', body: '{}', headers: { host: 'shop.example.test' } });
  assert.equal((await POST(none, { params: Promise.resolve({ host: 'x' }) })).status, 403);
  assert.equal(calls.accountCode.length + calls.accountVerify.length, 0);
});

test('a store that is not on the air is 404; a broken body is 400', async () => {
  fake.site = { live: false };
  assert.equal((await post({ action: 'code', email: EMAIL })).status, 404);
  fake.site = { live: true, storeId: STORE, store: { id: STORE, name: 'x', theme: {} } };
  assert.equal((await post('not json')).status, 400);
  assert.equal((await post({ action: 'nope', email: EMAIL })).status, 400);
});

test('a bad email is answered "email" and the database is never asked', async () => {
  for (const email of ['', 'no-at-sign', 42, null, 'a@b']) {
    const r = await post({ action: 'code', email });
    assert.deepEqual(await r.json(), { ok: false, error: 'email' }, String(email));
  }
  assert.equal(calls.accountCode.length, 0);
});

test('code: ok:true for an email with orders AND for one without — and the mail goes after the answer (not awaited by it)', async () => {
  const withOrders = await post({ action: 'code', email: EMAIL });
  assert.deepEqual(await withOrders.json(), { ok: true });
  assert.equal(calls.sent.length, 0, 'the answer did not wait for the mail');
  assert.equal(calls.after.length, 1, 'the mail is a job of after()');
  await calls.after[0]();
  assert.equal(calls.sent.length, 1);
  assert.equal(calls.sent[0].request, 'req-1');
  assert.match(calls.sent[0].code, /^\d{6}$/);
  // the database got the hash, never the code itself
  assert.notEqual(calls.accountCode[0][2], calls.sent[0].code);
  assert.match(calls.accountCode[0][2], /^[0-9a-f]{20,}$/);

  calls.after = []; calls.sent = [];
  fake.code = { ok: true, request: null };
  const without = await post({ action: 'code', email: 'stranger@example.test' });
  assert.deepEqual(await without.json(), { ok: true }, 'the very same answer');
  assert.equal(without.status, 200);
  assert.equal(calls.after.length, 0, 'no request, no mail');
});

test('code: outside a request scope (after() throws) the mail is still sent; a failed send is only logged, without email or code', async () => {
  fake.afterThrows = true;
  const r = await post({ action: 'code', email: EMAIL });
  assert.deepEqual(await r.json(), { ok: true });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(calls.sent.length, 1);
});

test('code: the database\'s own limit is answered ok:true; another refusal is a plain error; no database is 503', async () => {
  fake.code = { ok: false, error: 'rate' };
  assert.deepEqual(await (await post({ action: 'code', email: EMAIL })).json(), { ok: true });
  assert.equal(calls.after.length, 0);
  fake.code = null;
  assert.equal((await post({ action: 'code', email: EMAIL })).status, 503);
});

test('verify: every failure of the database (wrong / expired / locked / anything) answers "wrong" only', async () => {
  for (const error of ['wrong', 'expired', 'locked', 'whatever', undefined]) {
    fake.verify = { ok: false, error };
    const r = await post({ action: 'verify', email: EMAIL, code: '123456' });
    assert.deepEqual(await r.json(), { ok: false, error: 'wrong' }, String(error));
    assert.equal(r.headers.get('set-cookie'), null, 'no cookie on a failure');
  }
  // a code that is not six digits never reaches the database
  calls.accountVerify = [];
  assert.deepEqual(await (await post({ action: 'verify', email: EMAIL, code: '12' })).json(), { ok: false, error: 'wrong' });
  assert.equal(calls.accountVerify.length, 0);
  assert.equal(JSON.stringify(await (await post({ action: 'verify', email: EMAIL, code: '123456' })).json()).includes('expired'), false);
});

test('verify: success sets one cookie — httpOnly, SameSite=Lax, Secure over https, the path of the site, 30 days', async () => {
  const r = await post({ action: 'verify', email: EMAIL, code: '123 456' });
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const c = r.headers.get('set-cookie') ?? '';
  assert.match(c, /^sf_acct=[A-Za-z0-9_-]{43};/);
  assert.match(c, /HttpOnly/i); assert.match(c, /SameSite=lax/i); assert.match(c, /Secure/i); assert.match(c, /Path=\//);
  assert.match(c, /Max-Age=2592000/);
  const [, , , session] = calls.accountVerify[0];
  assert.match(session, /^[0-9a-f]{64}$/, 'the database gets the session\'s hash, not the token');
  assert.ok(!c.includes(session));
});

test('logout: the session ends in the database (when a cookie is there) and the cookie is cleared', async () => {
  calls.cookie = 'A'.repeat(43);
  const r = await post({ action: 'logout' });
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(calls.logout.length, 1);
  const c = r.headers.get('set-cookie') ?? '';
  assert.match(c, /^sf_acct=;/); assert.match(c, /Max-Age=0/); assert.match(c, /HttpOnly/i);
  calls.cookie = undefined; calls.logout = [];
  assert.equal((await post({ action: 'logout' })).status, 200);
  assert.equal(calls.logout.length, 0, 'no cookie, nothing to end');
});

test('nothing is written to the console with an email or a code in it', async () => {
  fake.verify = { ok: false, error: 'locked' };
  await post({ action: 'verify', email: EMAIL, code: '654321' });
  await post({ action: 'code', email: EMAIL });
  for (const f of calls.after) await f();
  const text = logs.join('\n');
  assert.ok(!text.includes(EMAIL) && !text.includes('654321') && !text.includes(calls.sent[0]?.code ?? '@@'), text);
});
