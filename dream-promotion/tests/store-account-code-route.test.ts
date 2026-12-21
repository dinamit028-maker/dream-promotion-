/**
 * 2.145 (review finding 11) — /api/store/account-code, the dashboard's side of "החשבון שלי": only the storefront's server (the
 * shared secret) may call it; the database decides whether the code is the one it recorded and not yet mailed (account_code_mail);
 * the mail goes only to the address the database gave; nothing with an email or a code is logged. In-memory database and a stand-in
 * for Resend. All fictitious data (example.test).
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';

const SECRET = 'e2e-commerce-secret-0123456789';
const REQ = 'aaaaaaaa-0000-4000-8000-0000000000e1';
const STORE = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const EMAIL = 'shopper@example.test';
const CODE = '482916';
const tables: Record<string, any[]> = {
  stores: [{ id: STORE, name: 'חנות לדוגמה', lang: 'he', email: 'owner@example.test' }],
  store_email_domains: [],
};
const rpcArgs: any[] = [];
let rpcAnswer: any = { store_id: STORE, email: EMAIL };
let rpcError: any = null;
const sent: any[] = [];
const logs: string[] = [];
const realFetch = globalThis.fetch; const realLog = { ...console };
const env = { ...process.env };

before(() => {
  const db: any = fakeDb(tables, { rpc: { account_code_mail: (a: any) => { rpcArgs.push(a); return rpcAnswer; } } });
  const rpc = db.rpc;
  db.rpc = async (fn: string, args: any) => (rpcError ? { data: null, error: rpcError } : rpc(fn, args));
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  globalThis.fetch = (async (url: any, init: any) => {
    if (String(url).startsWith('https://api.resend.com/emails')) { sent.push({ headers: init.headers, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ id: 'mail-1' }), { status: 200 }); }
    return realFetch(url, init);
  }) as typeof fetch;
  for (const m of ['log', 'error', 'warn', 'info'] as const) (console as any)[m] = (...a: any[]) => { logs.push(a.map(String).join(' ')); };
});
after(() => { globalThis.fetch = realFetch; Object.assign(console, realLog); delete (globalThis as any).__DP_TEST_ADMIN_DB__; process.env = env; });
beforeEach(() => {
  process.env.COMMERCE_SECRET = SECRET; process.env.RESEND_API_KEY = 're_test_key'; process.env.RESEND_FALLBACK_FROM = 'shop@example.test';
  rpcArgs.length = 0; sent.length = 0; logs.length = 0; rpcAnswer = { store_id: STORE, email: EMAIL }; rpcError = null;
});

const call = async (body: unknown, secret: string | null = SECRET) => {
  const { POST } = await import('../src/app/api/store/account-code/route');
  return POST(new Request('http://x/api/store/account-code', { method: 'POST', headers: { 'content-type': 'application/json', ...(secret === null ? {} : { 'x-commerce-secret': secret }) }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
};

test('a missing, wrong, or short secret is 403 and the database is never asked', async () => {
  for (const s of [null, '', 'wrong-secret-0123456789-xxxxx', SECRET.slice(0, 10), SECRET + 'x']) {
    assert.equal((await call({ requestId: REQ, code: CODE }, s)).status, 403, String(s));
  }
  process.env.COMMERCE_SECRET = 'short';       // a server with no (or a weak) secret accepts nobody
  assert.equal((await call({ requestId: REQ, code: CODE }, 'short')).status, 403);
  assert.equal(rpcArgs.length, 0);
  assert.equal(sent.length, 0);
});

test('a bad request id or a code that is not six digits is 400, nothing mailed', async () => {
  for (const b of [{}, { requestId: 'x', code: CODE }, { requestId: REQ, code: '12' }, { requestId: REQ, code: 'abcdef' }, 'not json']) {
    assert.equal((await call(b)).status, 400, JSON.stringify(b));
  }
  assert.equal(rpcArgs.length, 0); assert.equal(sent.length, 0);
});

test('a code the database does not know, or one already mailed: 404 and no mail', async () => {
  rpcAnswer = null;
  assert.equal((await call({ requestId: REQ, code: CODE })).status, 404);
  rpcAnswer = {};
  assert.equal((await call({ requestId: REQ, code: CODE })).status, 404);
  assert.equal(sent.length, 0);
  assert.deepEqual(rpcArgs[0], { p_request: REQ, p_code: CODE });
});

test('the right code: one mail, to the address the database gave (never one from the request), the code inside, once per request', async () => {
  const r = await call({ requestId: REQ, code: CODE, to: 'attacker@example.test', email: 'attacker@example.test' });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.to, [EMAIL]);
  assert.ok(sent[0].body.text.includes(CODE) && sent[0].body.html.includes(CODE));
  assert.equal(sent[0].headers['Idempotency-Key'], `dp-acct-${REQ}`);
  assert.equal(JSON.stringify(sent[0].body).includes('attacker'), false);
});

test('a database error is 500, no sender is 503, a refused mail is 502 — none of them logs the email or the code', async () => {
  rpcError = { code: 'XX000', message: `failed for ${EMAIL} ${CODE}` };
  assert.equal((await call({ requestId: REQ, code: CODE })).status, 500);
  rpcError = null;
  delete process.env.RESEND_FALLBACK_FROM;
  assert.equal((await call({ requestId: REQ, code: CODE })).status, 503);
  process.env.RESEND_FALLBACK_FROM = 'shop@example.test';
  const f = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ message: `bad ${EMAIL} ${CODE}` }), { status: 422 })) as typeof fetch;
  try { assert.equal((await call({ requestId: REQ, code: CODE })).status, 502); } finally { globalThis.fetch = f; }
  const text = logs.join('\n');
  assert.ok(!text.includes(EMAIL) && !text.includes(CODE), `the log has PII: ${text}`);
});

test('mail not configured: 503, the database is not asked', async () => {
  delete process.env.RESEND_API_KEY;
  assert.equal((await call({ requestId: REQ, code: CODE })).status, 503);
  assert.equal(rpcArgs.length, 0);
});
