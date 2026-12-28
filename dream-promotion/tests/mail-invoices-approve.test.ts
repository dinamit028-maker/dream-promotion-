/**
 * 2.165.0 — "חשבוניות מהמייל": the owner approves a link held for 'sender' (a Gmail "Forward" by hand: the From is the business's
 * own Gmail). The webhook, the screen's route and the timer's retryLinks over the model of migration 9800 + the stand-in of 10000
 * (tests/mail-link-approve-model.ts) and a fake network. Every address, business, number and file here is invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { withLinkApprove } from './mail-link-approve-model';
import { PDF, message } from './mail-eml-fixture';
import { receive, retryLinks } from '../src/lib/server/mail-invoices';
import { linkCanApprove, linkCanRetry } from '../src/features/mail-invoices/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const OWNER = 'a0000000-0000-4000-8000-000000000001', OWNER2 = 'a0000000-0000-4000-8000-000000000009';
const EDITOR = 'a0000000-0000-4000-8000-000000000002', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const GMAIL = 'בעלת העסק <owner.demo@gmail.com>';
const EZ_URL = 'https://files.ezcount.co.il/demo/doc?k=ApproveDemo1&t=1';
const ezHtml = (url = EZ_URL) => `<p>---------- Forwarded message ---------</p><p>מצורפת חשבונית מס קבלה מאת קבוצת דמו בע"מ</p><p><a href="${url.replace(/&/g, '&amp;')}">להורדת המסמך</a></p>`;
const INVOICE = PDF('demo approve receipt');

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any, m10000: ReturnType<typeof withLinkApprove>;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => { for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); }; });
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
beforeEach(() => {
  mailModel.v9800 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active' }, { id: OTHER, name: 'עסק דמו 2', status: 'active' }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: EDITOR, role: 'editor', access: 'full' },
      { business_id: BIZ, user_id: VIEWER, role: 'viewer', access: 'full' }, { business_id: OTHER, user_id: OWNER2, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, current_business_id: BIZ }, { id: EDITOR, current_business_id: BIZ }, { id: VIEWER, current_business_id: BIZ }, { id: OWNER2, current_business_id: OTHER }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  m10000 = withLinkApprove(fake);
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  logs.length = 0;
});

const open = async (biz = BIZ, user = OWNER) => (await db.rpc('mail_invoice_inbox_open_as', { p_user: user, p_business: biz })).data as string;
function resend(mails: Record<string, { html?: string; atts?: { filename: string; content_type: string; bytes: Uint8Array }[] }>) {
  const files = new Map<string, Uint8Array>();
  const get = async (p: string) => {
    const m = /^\/emails\/receiving\/([^/?]+)(\/attachments)?/.exec(p);
    const mail = m && mails[decodeURIComponent(m[1])];
    if (!mail) return { status: 404, json: null };
    if (!m![2]) return { status: 200, json: { html: mail.html ?? null, text: null, headers: { 'content-type': 'multipart/alternative' } } };
    return { status: 200, json: { has_more: false, data: (mail.atts ?? []).map((a, i) => { const url = `https://files.resend.example/${m![1]}/${i}`; files.set(url, a.bytes);
      return { id: `att_${i}`, filename: a.filename, content_type: a.content_type, size: a.bytes.length, content_disposition: 'attachment', download_url: url }; }) } };
  };
  return { get, download: async (u: string) => files.get(u)! };
}
function net(routes: Record<string, { status: number; body?: Uint8Array; location?: string }>, addr = '203.0.113.10') {
  const asked: string[] = [];
  return { asked, deps: { lookup: async () => [{ address: addr, family: 4 }], request: async (u: URL) => {
    asked.push(u.toString());
    const a = routes[u.toString()];
    return new Response((a?.body ?? null) as any, { status: a?.status ?? 404, headers: a?.location ? { location: a.location } : {} });
  } } };
}
/** a mail that arrives: by default a manual Gmail "Forward" (the From is the business's own Gmail) */
async function arrive(code: string, id: string, n: ReturnType<typeof net>, o: { from?: string; html?: string; atts?: any[] } = {}) {
  const event = { type: 'email.received', created_at: '2026-12-01T08:00:00.000Z', data: { email_id: id, created_at: '2026-12-01T08:00:00.000Z',
    from: o.from ?? GMAIL, to: [`${code}@${DOMAIN}`], received_for: [], subject: 'Fwd: חשבונית', attachments: [], message_id: `<${id}@example.test>` } };
  const r = resend({ [id]: o.atts ? { atts: o.atts } : { html: o.html ?? ezHtml() } });
  const res = await receive(event as any, { db, env: ENV, ...r, until: Date.now() + 40_000, linkDeps: n.deps });
  assert.equal(res.status, 200);
}
const token = (sub: string) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
const asUser = (user: string, body?: unknown, url = 'http://localhost/api/mail-invoices') => {
  (fake as any).opts.userId = user; (fake as any).opts.businessId = user === OWNER2 ? OTHER : BIZ;
  return new Request(url, { method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${user.slice(-1)}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
};
const route = () => import('../src/app/api/mail-invoices/route');
const post = async (user: string, body: unknown) => { const res = await (await route()).POST(asUser(user, body)); return { status: res.status, body: await res.json() as any }; };
const approve = (user: string, id: string) => post(user, { action: 'link.approve', id });
const run = (n: ReturnType<typeof net>) => retryLinks(db, { until: Date.now() + 40_000, linkDeps: n.deps });
const link = () => tables.mail_invoice_links[0];
const ok200 = () => net({ [EZ_URL]: { status: 200, body: INVOICE } });
const held = async (n = ok200()) => { const code = await open(); await arrive(code, 'em_1', n); assert.deepEqual([link().status, link().reason], ['needs_review', 'sender']); return n; };

test('a manual Gmail forward: held "sender"; the owner approves (200, pending, vendor ezcount, who and when); the timer downloads it', async () => {
  const n = await held();
  assert.deepEqual(n.asked, [], 'nothing fetched before a person approves');
  const shown = await (await (await route()).GET(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices?month=2026-12'))).json() as any;
  assert.deepEqual([shown.links[0].reason, shown.links[0].confirmedHost], ['sender', true]);
  assert.ok(!JSON.stringify(shown).includes('ApproveDemo1'), 'the address never reaches the browser');
  const r = await approve(OWNER, link().id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.link.status, 'pending');
  assert.ok(!JSON.stringify(r.body).includes('ApproveDemo1'));
  assert.deepEqual([link().status, link().reason, link().vendor, link().attempts, link().approved_by], ['pending', null, 'ezcount', 0, OWNER]);
  assert.ok(link().approved_at);
  assert.deepEqual(n.asked, [], 'the route itself fetches nothing');
  await run(n);
  assert.deepEqual(n.asked, [EZ_URL]);
  const [f] = tables.mail_invoice_files;
  assert.deepEqual([link().status, link().file_id, f.source, f.business_id, f.content_type], ['downloaded', f.id, 'link', BIZ, 'application/pdf']);
  assert.deepEqual(new Uint8Array(bucket.get(f.storage_path)!.bytes), new Uint8Array(INVOICE));
  for (const l of logs) assert.ok(!l.includes('ApproveDemo1') && !l.includes('ezcount.co.il'), `no address in the log: ${l}`);
});

test('without an approval the timer keeps it needs_review / sender — also after it was sent back with "retry"', async () => {
  const n = await held();
  assert.equal((await db.rpc('mail_invoice_link_retry_as', { p_user: OWNER, p_business: BIZ, p_link: link().id })).data.status, 'pending');
  await run(n);
  assert.deepEqual([link().status, link().reason], ['needs_review', 'sender']);
  assert.deepEqual(n.asked, []);
  assert.equal((tables.mail_invoice_files ?? []).length, 0);
});

test('not the owner — write / read get 403, nothing changes and the database is not asked', async () => {
  await held();
  for (const user of [EDITOR, VIEWER]) assert.equal((await approve(user, link().id)).status, 403);
  assert.equal((await approve(EDITOR, link().id)).body.code, 'not_owner');
  assert.deepEqual([link().status, link().reason, link().approved_by], ['needs_review', 'sender', undefined]);
  assert.equal(m10000.calls.length, 0);
});

test('another business\'s link — 404; no such link — 404; not an id — 400', async () => {
  await held();
  await open(OTHER, OWNER2);
  assert.equal((await approve(OWNER2, link().id)).status, 404);
  assert.equal((await approve(OWNER, '00000000-0000-4000-8000-00000000dead')).status, 404);
  assert.equal((await approve(OWNER, 'not-a-uuid')).status, 400);
  assert.equal(link().status, 'needs_review');
  assert.equal(m10000.calls.length, 0);
});

test('a host that is not a confirmed one (greeninvoice, another site) — 409 even with reason "sender"', async () => {
  await held();
  for (const host of ['app.greeninvoice.co.il', 'docs.supplier.example.test', 'files.ezcount.co.il.example.test']) {
    Object.assign(link(), { host });
    const r = await approve(OWNER, link().id);
    assert.deepEqual([r.status, r.body.code], [409, 'not_now'], host);
  }
  const shown = await (await (await route()).GET(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices?month=2026-12'))).json() as any;
  assert.equal(shown.links[0].confirmedHost, false, 'the screen does not offer it');
  assert.equal(m10000.calls.length, 0);
});

test('a reason other than "sender", or a status other than needs_review — 409', async () => {
  await held();
  const cases: [string, string | null][] = [['needs_review', 'unverified'], ['needs_review', 'redirect'], ['needs_review', 'host'], ['needs_review', null],
    ['blocked', 'sender'], ['failed', 'sender'], ['pending', null], ['downloaded', null], ['expired', null]];
  for (const [status, reason] of cases) {
    Object.assign(link(), { status, reason });
    assert.equal((await approve(OWNER, link().id)).status, 409, `${status}/${reason}`);
    assert.deepEqual([link().status, link().reason], [status, reason]);
  }
  assert.equal(m10000.calls.length, 0);
});

test('approved twice — 409 while pending; held again for "sender" — approved again (200), the first approval kept', async () => {
  await held();
  assert.equal((await approve(OWNER, link().id)).status, 200);
  const at = link().approved_at;
  assert.equal((await approve(OWNER, link().id)).status, 409, 'pending already');
  Object.assign(link(), { status: 'needs_review', reason: 'sender' });
  assert.equal((await approve(OWNER, link().id)).status, 200, 'held again — never stuck');
  assert.deepEqual([link().approved_by, link().approved_at, link().status], [OWNER, at, 'pending']);
});

test('the approval can not be read in a run (an error): given back for later, never "sender"; the next run downloads it', async () => {
  const n = await held();
  assert.equal((await approve(OWNER, link().id)).status, 200);
  const from = db.from.bind(db);
  let failing = true;
  db.from = (t: string) => {
    const q = from(t);
    if (t !== 'mail_invoice_links' || !failing) return q;
    const sel = q.select.bind(q);
    q.select = (cols: string) => (cols.includes('approved_at') ? { eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }) }) } : sel(cols));
    return q;
  };
  await run(n);
  assert.deepEqual([link().status, link().reason], ['pending', null], 'given back — not "sender"');
  assert.ok(link().next_try_at, 'for a later run');
  assert.deepEqual(n.asked, []);
  failing = false; db.from = from;
  link().next_try_at = null;
  await run(n);
  assert.equal(link().status, 'downloaded');
});

test('before migration 20261228010000 — 404 that names the migration; nothing changes', async () => {
  await held();
  m10000.ready = false;
  const r = await approve(OWNER, link().id);
  assert.deepEqual([r.status, r.body.code], [404, 'not_ready']);
  assert.match(r.body.message, /20261228010000/);
  assert.equal(link().status, 'needs_review');
});

test('an approved link whose vendor was down: "failed", then "retry" — the approval still stands and it downloads', async () => {
  const n = await held(net({ [EZ_URL]: { status: 503 } }));
  assert.equal((await approve(OWNER, link().id)).status, 200);
  for (let k = 0; k < 4 && link().status === 'pending'; k++) { link().next_try_at = null; await run(n); }
  assert.ok(['failed', 'expired'].includes(link().status), link().status);
  assert.equal(linkCanRetry(link()), true);
  assert.equal((await post(OWNER, { action: 'link.retry', id: link().id })).status, 200);
  const back = ok200();
  await run(back);
  assert.deepEqual([link().status, back.asked.length], ['downloaded', 1]);
});

test('an approval skips only the sender: a redirect off the vendor\'s hosts is not followed, a private address is never asked', async () => {
  await held();
  assert.equal((await approve(OWNER, link().id)).status, 200);
  const away = net({ [EZ_URL]: { status: 302, location: 'https://elsewhere.example.test/x.pdf' } });
  await run(away);
  assert.deepEqual([link().status, link().reason, away.asked], ['needs_review', 'redirect', [EZ_URL]]);
  Object.assign(link(), { status: 'pending', reason: null, attempts: 0 });
  const inside = net({ [EZ_URL]: { status: 200, body: INVOICE } }, '10.0.0.5');
  await run(inside);
  assert.deepEqual([link().status, link().reason, inside.asked], ['blocked', 'private', []]);
  assert.equal((tables.mail_invoice_files ?? []).length, 0);
});

test('a forwarded .eml whose own sender is not the vendor: held "sender", approved — downloaded', async () => {
  const code = await open();
  const n = ok200();
  const eml = message('חשבונית', [{ type: 'text/html; charset=utf-8', text: ezHtml() }]);
  await arrive(code, 'em_eml', n, { atts: [{ filename: 'fwd.eml', content_type: 'message/rfc822', bytes: Buffer.from(eml) }] });
  assert.deepEqual([link().status, link().reason], ['needs_review', 'sender']);
  assert.equal((await approve(OWNER, link().id)).status, 200);
  await run(n);
  assert.equal(link().status, 'downloaded');
});

test('linkCanApprove: only needs_review + sender, and never a host said not confirmed', () => {
  assert.equal(linkCanApprove({ status: 'needs_review', reason: 'sender', confirmedHost: true }), true);
  assert.equal(linkCanApprove({ status: 'needs_review', reason: 'sender', confirmedHost: false }), false);
  assert.equal(linkCanApprove({ status: 'needs_review', reason: 'unverified', confirmedHost: true }), false);
  assert.equal(linkCanApprove({ status: 'failed', reason: 'sender', confirmedHost: true }), false);
});
