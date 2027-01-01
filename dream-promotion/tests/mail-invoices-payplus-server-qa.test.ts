/**
 * 2.168.0 — QA: PayPlus behind an Amazon SES tracking link, on the server's path (receive → processMessage → linkDownload, the
 * owner's "link.approve", retryLinks) over the model of the mail functions, and the edges of the unwrapping and of PayPlus's
 * direct address. No network: every address, uid, sender and file here is invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { withLinkApprove } from './mail-link-approve-model';
import { PDF } from './mail-eml-fixture';
import { receive, retryLinks } from '../src/lib/server/mail-invoices';
import { ADAPTERS, findLinks, linksOfMail, resolveLink, unwrapTracking } from '../src/lib/server/mail-links';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OWNER = 'a0000000-0000-4000-8000-000000000001';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const UID = 'QaDemoUid0000aaaaBBBBccccDDDD1111';
const VIEW = `https://inv.payplus.co.il/view/${UID}`;
const DIRECT = `https://restapi.payplus.co.il/api/inv/downloadDoc/${UID}/ORIGINAL?direct=true`;
const tracker = (inner: string) => `https://demoqa000.r.eu-central-1.awstrack.me/L0/${inner}/2/0107-qa-000000/DemoSig=258`;
/** SES writes only the slashes (and the like) encoded — "https:%2F%2F…" */
const ses = (url: string) => tracker(url.replace(/\//g, '%2F'));
const TRACK = ses(VIEW);
const INVOICE = PDF('demo payplus invoice');
const PP = ADAPTERS.find((a) => a.id === 'payplus')!;

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
before(() => { for (const k of ['log', 'error', 'warn', 'info', 'debug'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x) + String(x))).join(' ')); }; });
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
beforeEach(() => {
  mailModel.v9800 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active' }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, current_business_id: BIZ }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  withLinkApprove(fake);
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  logs.length = 0;
});

const eml = (from: string, url: string) => Buffer.from([`From: ${from}`, 'To: owner@example.test', 'Subject: demo invoice', 'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8', '', `<p>חשבונית מס קבלה</p><p><a href="${url}">לצפייה במסמך</a></p>`, ''].join('\r\n'));
function net(routes: Record<string, { status: number; body?: Uint8Array; type?: string }>) {
  const asked: string[] = [];
  return { asked, deps: { lookup: async () => [{ address: '203.0.113.10', family: 4 }], request: async (u: URL) => {
    asked.push(u.href);
    const a = routes[u.href];
    return new Response((a?.body ?? null) as any, { status: a?.status ?? 404, headers: a?.type ? { 'content-type': a.type } : {} });
  } } };
}
const pdfNet = () => net({ [DIRECT]: { status: 200, body: INVOICE, type: 'application/pdf' } });
/** the owner forwards a mail as an attachment (.eml) from the business's own Gmail */
async function forwarded(inner: Buffer, n: ReturnType<typeof net>) {
  const code = (await db.rpc('mail_invoice_inbox_open_as', { p_user: OWNER, p_business: BIZ })).data as string;
  const get = async (p: string) => (p.includes('/attachments')
    ? { status: 200, json: { has_more: false, data: [{ id: 'att_0', filename: 'm.eml', content_type: 'message/rfc822', size: inner.length, content_disposition: 'attachment', download_url: 'https://files.resend.example/e/0' }] } }
    : { status: 200, json: { html: null, text: 'forwarded', headers: { 'content-type': 'multipart/mixed' } } });
  const at = '2026-12-01T08:00:00.000Z';
  const res = await receive({ type: 'email.received', created_at: at, data: { email_id: 'em_pp', created_at: at, from: 'owner.demo@gmail.com', to: [`${code}@${DOMAIN}`], subject: 'Fwd' } },
    { db, env: ENV, get, download: async () => inner, until: Date.now() + 40_000, linkDeps: n.deps });
  assert.equal(res.status, 200);
}
const link = () => tables.mail_invoice_links[0];
const run = (n: ReturnType<typeof net>) => retryLinks(db, { until: Date.now() + 40_000, linkDeps: n.deps });
const request = (body?: unknown) => {
  const token = `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url')}.sig`;
  return new Request(`http://localhost/api/mail-invoices${body ? '' : '?month=2026-12'}`, { method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' }, ...(body ? { body: JSON.stringify(body) } : {}) });
};
const cleanLogs = () => { for (const l of logs) for (const x of [UID, 'payplus', 'awstrack', 'downloadDoc']) assert.ok(!l.includes(x), `address / uid in a log: ${l}`); };

test('forwarded .eml from noreply@payplus.co.il with a tracked button: downloaded by itself from the direct address; the stored url is PayPlus\'s, never the tracker', async () => {
  const n = pdfNet();
  await forwarded(eml('PayPlus Demo <noreply@payplus.co.il>', TRACK), n);
  assert.deepEqual(n.asked, [DIRECT], 'neither the tracker nor the viewer page is opened');
  assert.equal(tables.mail_invoice_links.length, 1);
  const [f] = tables.mail_invoice_files;
  assert.deepEqual([link().status, link().url, link().host, link().vendor, link().file_id], ['downloaded', VIEW, 'inv.payplus.co.il', 'payplus', f.id]);
  assert.deepEqual(new Uint8Array(bucket.get(f.storage_path)!.bytes), new Uint8Array(INVOICE));
  assert.ok(!JSON.stringify(tables).includes('awstrack'), 'the tracker is kept nowhere');
  const { GET } = await import('../src/app/api/mail-invoices/route');
  const shown = JSON.stringify(await (await GET(request())).json());
  assert.ok(!shown.includes(UID) && !shown.includes('awstrack'), 'the address never reaches the browser');
  cleanLogs();
});

test('forwarded .eml from the supplier\'s own domain: held "sender", nothing fetched; the owner approves and the timer downloads it', async () => {
  const n = pdfNet();
  await forwarded(eml('Demo Supplier <billing@supplier.example.test>', TRACK), n);
  assert.deepEqual([link().status, link().reason, link().url, link().vendor], ['needs_review', 'sender', VIEW, 'generic']);
  await run(n);
  assert.deepEqual(n.asked, [], 'nothing before a person approves');
  const { POST } = await import('../src/app/api/mail-invoices/route');
  const res = await POST(request({ action: 'link.approve', id: link().id }));
  assert.equal(res.status, 200);
  assert.ok(!JSON.stringify(await res.json()).includes(UID));
  await run(n);
  assert.deepEqual(n.asked, [DIRECT]);
  assert.deepEqual([link().status, link().url, tables.mail_invoice_files.length], ['downloaded', VIEW, 1]);
  assert.ok(!JSON.stringify(tables).includes('awstrack'));
  cleanLogs();
});

test('forwarded .eml, a document that asks a code (403 JSON) — needs_review, nothing kept, nothing in a log', async () => {
  const n = net({ [DIRECT]: { status: 403, body: new TextEncoder().encode('{"results":{"error_code":631}}'), type: 'application/json' } });
  await forwarded(eml('noreply@payplus.co.il', TRACK), n);
  assert.deepEqual([link().status, link().reason, (tables.mail_invoice_files ?? []).length], ['needs_review', 'forbidden', 0]);
  cleanLogs();
});

test('unwrapTracking edges: double-encoded, nested, very long, http inside — nothing unwrapped twice, nothing fetched by mistake', () => {
  assert.equal(unwrapTracking(TRACK), VIEW);
  assert.equal(unwrapTracking(tracker(encodeURIComponent(encodeURIComponent(VIEW)))), null, 'double-encoded');
  assert.equal(unwrapTracking(tracker(encodeURIComponent(TRACK))), TRACK, 'one level only');
  const nested = linksOfMail(`<a href="${tracker(encodeURIComponent(TRACK))}">לצפייה במסמך</a>`, '', 'noreply@payplus.co.il');
  assert.deepEqual(nested.map((v) => v.status), ['review'], 'a tracker inside a tracker goes to a person');
  assert.equal(unwrapTracking(tracker('x'.repeat(2001))), null);
  assert.equal(unwrapTracking(tracker('%E0%A4%A')), null, 'broken encoding');
  assert.deepEqual(findLinks(`<a href="${ses(`${VIEW}?p=${'a'.repeat(3000)}`)}">PDF</a>`, ''), [], 'too long — dropped, not cut');
  const http = linksOfMail(`<a href="${ses(VIEW.replace('https:', 'http:'))}">לצפייה במסמך</a>`, '', 'noreply@payplus.co.il');
  assert.ok(http.every((v) => v.status !== 'fetch'), 'http inside a tracker is never fetched');
});

test('a tracker wrapping a login site is dropped; wrapping an unknown or private address — a person, never fetched; the visible text is judged by the inner site', () => {
  assert.deepEqual(linksOfMail(`<a href="${ses('https://accounts.google.com/x')}">Download invoice PDF</a>`, '', 'noreply@payplus.co.il'), []);
  for (const inner of ['https://127.0.0.1/a.pdf', 'https://inv.payplus.co.il.evil.example/view/x']) {
    const v = linksOfMail(`<a href="${ses(inner)}">PDF</a>`, '', 'noreply@payplus.co.il');
    assert.ok(v.every((x) => x.status !== 'fetch'), inner);
  }
  const phish = linksOfMail(`<a href="${ses('https://evil.example/view/x')}">inv.payplus.co.il</a>`, '', 'noreply@payplus.co.il');
  assert.equal(phish[0].status, 'blocked');
  // the same link in the HTML and in the text part — one
  assert.equal(findLinks(`<a href="${TRACK}">x</a>`, `see ${TRACK} or ${VIEW}`).length, 1);
});

test('PayPlus direct address: only /view/<uid> — traversal, encoded slashes, extra segments and look-alike hosts are not rewritten; query and trailing slash are dropped', async () => {
  const d = (u: string) => PP.direct!(new URL(u));
  assert.equal(d(`${VIEW}/`), DIRECT);
  assert.equal(d(`${VIEW}?direct=false&x=%2F..#frag`), DIRECT, 'nothing of the query reaches the API');
  for (const p of ['/view/%2e%2e/%2e%2e/api', `/view/${UID}%2F..%2Fx`, `/view/${UID}/extra`, `/view/${UID}//`, `/VIEW/${UID}`, `/view/${UID}%3Fa`, `/view/${'a'.repeat(201)}`, '/view/']) {
    assert.equal(d(`https://inv.payplus.co.il${p}`), null, p);
  }
  assert.equal(d(`https://inv.payplus.co.il.evil.example/view/${UID}`), null);
  assert.equal(d(`https://restapi.payplus.co.il/view/${UID}`), null);
  // a viewer link that is not rewritten is fetched as it is: PayPlus's script page — a person checks it
  const other = `https://inv.payplus.co.il/view/${UID}/extra`;
  const n = net({ [other]: { status: 200, body: new TextEncoder().encode('<html><div id="root"></div></html>'), type: 'text/html' } });
  assert.deepEqual(await resolveLink({ url: other, adapter: PP }, { deps: n.deps }), { kind: 'review', reason: 'no_document' });
  assert.deepEqual(n.asked, [other]);
});
