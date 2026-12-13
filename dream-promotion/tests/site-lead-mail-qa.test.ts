/**
 * QA 2.129 — the lead email, around what site-lead-mail.test.ts already checks: the HTML that is really SENT has every customer
 * value escaped; reply-to is the customer (and absent without one); a retry uses the same Resend idempotency keys; mailOwners
 * never throws (Resend down, a network error, the database or the auth lookup failing); a store email that is not an address
 * falls back to the owners. Fictitious data only (050-00000NN, @example.test).
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';

type Row = Record<string, any>;
const BIZ = '11111111-2222-4333-8444-555555555556';
let tables: Record<string, Row[]>;
let sent: { key: string; body: any }[];
let mode: 'ok' | 'http500' | 'throw' = 'ok';
const users: Record<string, string> = { 'u-owner': 'owner@example.test' };
const HOSTILE = '<script>alert(1)</script> "q" \'s\' & <img src=x onerror=alert(2)>';
const request = (p: Row = {}): any => ({
  id: 'rq1', business_id: BIZ, kind: 'contact', item_id: null, model: '', item_name: '', lead_id: 'lead-1', new_contact: true,
  name: HOSTILE, phone: '050-0000002', email: 'dana@example.test', qty: null, topic: HOSTILE, notes: `${HOSTILE}\n<b>x</b>`,
  page: `/pages/${HOSTILE}`, preview: false, created_at: new Date().toISOString(), routed_at: null, ...p,
});
function reset(store: Row | null, opts: { authThrows?: boolean; fromThrows?: boolean } = {}) {
  tables = {
    stores: store ? [{ id: 'store-1', business_id: BIZ, name: 'קליניקה <דמו>', email: '', created_at: '2026-01-01', ...store }] : [],
    store_email_domains: [], leads: [],
    business_members: [{ business_id: BIZ, user_id: 'u-owner', role: 'owner' }],
  };
  const db: any = fakeDb(tables);
  db.auth = { admin: { getUserById: async (id: string) => { if (opts.authThrows) throw new Error('auth down'); return { data: { user: { id, email: users[id] } }, error: null }; } } };
  if (opts.fromThrows) { const f = db.from; db.from = (t: string) => { if (t === 'stores') throw new Error('db down'); return f(t); }; }
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
}
before(() => {
  globalThis.fetch = (async (u: any, init: any = {}) => {
    assert.equal(String(u), 'https://api.resend.com/emails');
    if (mode === 'throw') throw new Error('network down');
    sent.push({ key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) });
    return mode === 'http500' ? new Response('{"message":"boom"}', { status: 500 }) : new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
  }) as any;
});
beforeEach(() => {
  sent = []; mode = 'ok';
  process.env.RESEND_API_KEY = 're_test_key'; process.env.RESEND_FALLBACK_FROM = 'noreply@example.test'; process.env.APP_URL = 'https://app.example.test';
});

test('the sent HTML: every customer value escaped (name, topic, notes, page); the subject one line; text part is plain', async () => {
  reset({ email: 'clinic@example.test' });
  const { mailOwners } = await import('../src/lib/server/site-leads');
  assert.equal(await mailOwners(request()), 1);
  const b = sent[0].body;
  assert.doesNotMatch(b.html, /<script|<img|<b>x|onerror=alert\(2\)>/i, b.html);
  assert.match(b.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(b.html, /&quot;q&quot;|&#34;q&#34;/);
  assert.match(b.html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(b.subject, /[\r\n]/);
  assert.equal(typeof b.text, 'string');
});

test('reply-to is the customer; without a customer email there is no reply-to (the owner is never the one answered)', async () => {
  reset({ email: 'clinic@example.test' });
  const { mailOwners } = await import('../src/lib/server/site-leads');
  await mailOwners(request());
  assert.equal(sent[0].body.reply_to, 'dana@example.test');
  sent = [];
  await mailOwners(request({ email: '' }));
  assert.ok(!sent[0].body.reply_to, `reply_to: ${sent[0].body.reply_to}`);
});

test('a retry sends the same Resend idempotency keys (Resend holds the duplicate); a store email that is not an address falls back to the owners', async () => {
  reset({ email: 'not an email' });
  const { mailOwners } = await import('../src/lib/server/site-leads');
  await mailOwners(request()); await mailOwners(request());
  assert.deepEqual(sent.map((s) => [s.key, s.body.to[0]]), [['dp-site-lead-rq1-0', 'owner@example.test'], ['dp-site-lead-rq1-0', 'owner@example.test']]);
});

test('never throws: Resend 500, the network down, the store lookup failing, the auth lookup failing, no owners — a number comes back', async () => {
  const { mailOwners } = await import('../src/lib/server/site-leads');
  reset({ email: 'clinic@example.test' }); mode = 'http500';
  assert.equal(await mailOwners(request()), 0);
  mode = 'throw';
  assert.equal(await mailOwners(request()), 0);
  mode = 'ok';
  reset({ email: 'clinic@example.test' }, { fromThrows: true });
  assert.equal(await mailOwners(request()), 0);
  reset({ email: '' }, { authThrows: true });
  assert.equal(await mailOwners(request()), 0);
  reset({ email: '' }); tables.business_members = [];
  assert.equal(await mailOwners(request()), 0);
});

test('routeSiteRequest still answers "routed" when the email fails (the request is on the card either way)', async () => {
  reset({ email: 'clinic@example.test' });
  tables.site_requests = [request({ name: 'דנה', notes: '', topic: 'לייזר', page: '/pages/laser' })];
  (globalThis as any).__DP_TEST_ADMIN_DB__ = Object.assign(fakeDb(tables), { auth: { admin: { getUserById: async () => ({ data: null }) } } });
  mode = 'throw';
  const { routeSiteRequest } = await import('../src/lib/server/site-leads');
  const r = await routeSiteRequest('rq1');
  assert.equal(r.status, 'routed');
});
