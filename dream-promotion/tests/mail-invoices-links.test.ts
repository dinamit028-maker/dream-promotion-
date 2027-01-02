/**
 * 2.163.0 — "חשבוניות מהמייל": invoices that come as a LINK, end to end on the server (receive → processMessage → linkDownload, the
 * timer's retryLinks, the AI's identity) over the model of migration 9800 (tests/mail-invoices-model.ts) and a fake network for
 * the links (safeFetchPublic's lookup / request). Demo businesses only; every mail, address, number and file here is invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { PDF, message } from './mail-eml-fixture';
import { receive, retryLinks, retryMessages, NOT_READY_MS, LINK_START_MS, runAi } from '../src/lib/server/mail-invoices';
import { ADAPTERS } from '../src/lib/server/mail-links';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const OWNER = 'a0000000-0000-4000-8000-000000000001', OWNER2 = 'a0000000-0000-4000-8000-000000000009', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const EZ_FROM = 'קבוצת דמו בע"מ <noreply@ezcount.co.il>';
const EZ_URL = 'https://files.ezcount.co.il/demo/doc?k=AbC123&t=1';
/** like the real EZcount mail (the structure; every value invented) */
const ezHtml = (url = EZ_URL) => `<html dir="rtl"><body><table><tr><td><img src="https://www.ezcount.co.il/logo.png" alt="EZcount"></td></tr>
<tr><td>שלום, מצורפת חשבונית מס קבלה מספר 100001 מאת קבוצת דמו בע&quot;מ</td></tr>
<tr><td><a href="${url.replace(/&/g, '&amp;')}" target="_blank">להורדת המסמך</a></td></tr>
<tr><td><a href="https://www.ezcount.co.il/">EZcount</a> · <a href="https://www.ezcount.co.il/unsubscribe">הסרה מרשימת התפוצה</a></td></tr></table></body></html>`;
const INVOICE = PDF('demo tax invoice receipt 100001');
const HOUR = 3_600_000;

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => { for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); }; });
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; delete (globalThis as any).__DP_TEST_AI_FETCH__; delete (globalThis as any).__DP_TEST_QUOTA_DB__; mailModel.v9800 = true; });
beforeEach(() => {
  mailModel.v9800 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active' }, { id: OTHER, name: 'עסק דמו 2', status: 'active' }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: VIEWER, role: 'viewer', access: 'full' },
      { business_id: OTHER, user_id: OWNER2, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER }, { id: VIEWER }, { id: OWNER2 }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  logs.length = 0;
});

const open = async (biz = BIZ, user = OWNER) => (await db.rpc('mail_invoice_inbox_open_as', { p_user: user, p_business: biz })).data as string;
type Mail = { from?: string; html?: string; text?: string; atts?: { filename: string; content_type: string; bytes: Uint8Array }[] };
/** a Resend API: each mail's attachments (signed links) and its body (GET /emails/receiving/{id} — html, text) */
function resend(mails: Record<string, Mail>) {
  const files = new Map<string, Uint8Array>();
  const get = async (p: string) => {
    const m = /^\/emails\/receiving\/([^/?]+)(\/attachments)?/.exec(p);
    const mail = m && mails[decodeURIComponent(m[1])];
    if (!mail) return { status: 404, json: null };
    if (!m![2]) return { status: 200, json: { object: 'email', html: mail.html ?? null, text: mail.text ?? null, headers: { 'content-type': 'multipart/alternative' } } };
    return { status: 200, json: { has_more: false, data: (mail.atts ?? []).map((a, i) => {
      const url = `https://files.resend.example/${m![1]}/${i}`; files.set(url, a.bytes);
      return { id: `att_${i}`, filename: a.filename, content_type: a.content_type, size: a.bytes.length, content_disposition: 'attachment', download_url: url };
    }) } };
  };
  const download = async (u: string) => { const b = files.get(u); if (!b) throw new Error('download'); return b; };
  return { get, download };
}
type Answer = { status: number; body?: Uint8Array | string; headers?: Record<string, string>; location?: string };
/** the links' network: host → address; URL → an answer. `asked` — every URL actually requested */
function net(routes: Record<string, Answer | (() => Answer)>, addrs: Record<string, string> = {}) {
  const asked: string[] = [];
  return { asked, deps: {
    lookup: async (host: string) => [{ address: addrs[host] ?? '203.0.113.10', family: 4 }],
    request: async (u: URL) => {
      asked.push(u.toString());
      const r = routes[u.toString()];
      const a = typeof r === 'function' ? r() : r;
      if (!a) return new Response('not here', { status: 404 });
      const body = typeof a.body === 'string' ? new TextEncoder().encode(a.body) : a.body ?? null;
      return new Response(body as any, { status: a.status, headers: { ...(a.headers ?? {}), ...(a.location ? { location: a.location } : {}) } });
    },
  } };
}
const event = (id: string, to: string, from = EZ_FROM, at = '2026-12-01T08:00:00.000Z') => ({ type: 'email.received', created_at: at,
  data: { email_id: id, created_at: at, from, to: [to], received_for: [], subject: 'חשבונית מס קבלה 100001', attachments: [], message_id: `<${id}@example.test>` } });
const deps = (r: ReturnType<typeof resend>, n?: ReturnType<typeof net>, now?: () => number) => ({ db, env: ENV, ...r, until: (now ?? Date.now)() + 40_000, linkDeps: n?.deps, ...(now ? { now } : {}) });
const msgOf = (id: string) => tables.mail_invoice_messages.find((m) => m.provider_email_id === id);
const linksOf = (m: any) => (tables.mail_invoice_links ?? []).filter((l) => l.message_id === m.id);
const noPrivateInLogs = () => {
  for (const l of logs) for (const x of ['ezcount', 'AbC123', 'example.test/', 'noreply@', 'files.', 'demo/doc']) assert.ok(!l.includes(x), `the log has no url, host or sender: ${l}`);
};

test('EZcount, link only: the button "להורדת המסמך" — downloaded in the webhook, kept as the original (source link), the mail "received"', async () => {
  const code = await open();
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE, headers: { 'content-type': 'application/octet-stream' } } });
  const res = await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  assert.equal(res.status, 200);
  const m = msgOf('em_1');
  assert.deepEqual([m.status, m.reason, m.files_count], ['received', null, 1]);
  const [f] = tables.mail_invoice_files;
  assert.deepEqual([f.source, f.content_type, f.business_id, f.month], ['link', 'application/pdf', BIZ, '2026-12']);
  assert.deepEqual(new Uint8Array(bucket.get(f.storage_path)!.bytes), new Uint8Array(INVOICE), 'the original bytes');
  const [l] = linksOf(m);
  assert.deepEqual([l.status, l.host, l.vendor, l.file_id], ['downloaded', 'files.ezcount.co.il', 'ezcount', f.id]);
  assert.deepEqual(n.asked, [EZ_URL], 'only the button — not the logo, the site or "unsubscribe"');
  noPrivateInLogs();
  // the screen's list of links never carries the url
  const shown = (await db.rpc('mail_invoice_links_as', { p_user: VIEWER, p_business: BIZ })).data;
  assert.equal(shown.length, 1); assert.ok(!('url' in shown[0]));
  // Resend's retry of the same mail: the same link row, the same file — nothing new, nothing fetched again
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  assert.equal(tables.mail_invoice_links.length, 1); assert.equal(tables.mail_invoice_files.length, 1); assert.equal(n.asked.length, 1);
});

test('EZcount, not made yet (404 in the first 30 minutes): the webhook leaves it for the timer; the timer downloads it later; never twice', async () => {
  const code = await open();
  const received = Date.parse('2026-12-01T08:00:00.000Z');
  let clock = received + 60_000, ready = false;
  (fake as any).opts.clock = () => clock;                                  // the database's now() — the test's clock
  const n = net({ [EZ_URL]: () => (ready ? { status: 200, body: INVOICE } : { status: 404, body: 'not found' }) });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n, () => clock));
  const m = msgOf('em_1');
  assert.deepEqual([m.status, m.reason], ['received', 'link'], 'a mail with a link is not "no file"');
  assert.equal(linksOf(m)[0].status, 'pending');
  assert.equal(linksOf(m)[0].next_try_at, new Date(clock + NOT_READY_MS).toISOString(), 'the webhook: back in 5 minutes');
  assert.equal((tables.mail_invoice_files ?? []).length, 0);
  // the timer before that time: not handed out
  clock += 2 * 60_000;
  assert.deepEqual(await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n.deps }), { done: 0, waiting: 0 });
  assert.equal(n.asked.length, 1, 'not asked again before its time');
  // after it, still young: given back "not ready yet" — its try NOT counted
  clock += 4 * 60_000;
  assert.deepEqual(await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n.deps }), { done: 0, waiting: 1 });
  assert.deepEqual([linksOf(m)[0].status, linksOf(m)[0].attempts, linksOf(m)[0].not_ready_count], ['pending', 0, 2]);
  // later, ready: downloaded, kept with the mail
  clock += 40 * 60_000; ready = true;
  await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n.deps });
  const [f] = tables.mail_invoice_files;
  assert.deepEqual([linksOf(m)[0].status, linksOf(m)[0].file_id, f.source, f.message_id], ['downloaded', f.id, 'link', m.id]);
  assert.equal(m.files_count, 1);
  assert.deepEqual(await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n.deps }), { done: 0, waiting: 0 }, 'nothing left');
  noPrivateInLogs();
});

test('a link that never comes (3 tries while the vendor still makes it): "failed" — "נסה שוב" (owner / write) puts the same row back, no new one', async () => {
  const code = await open();
  const received = Date.parse('2026-12-01T08:00:00.000Z');
  let clock = received + 60_000;
  (fake as any).opts.clock = () => clock;
  const n = net({ [EZ_URL]: { status: 503 } });                            // the vendor's server down: each try counted
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n, () => clock));
  const m = msgOf('em_1');
  for (let k = 0; k < 3; k++) { clock += 2 * 60_000; await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n.deps }); }
  const [l] = linksOf(m);
  assert.deepEqual([l.status, l.reason, l.attempts], ['failed', 'not_ready', 3], 'three counted tries while young: failed');
  assert.equal((await db.rpc('mail_invoice_link_retry_as', { p_user: VIEWER, p_business: BIZ, p_link: l.id })).error?.code, '42501', 'a viewer reads only');
  assert.equal((await db.rpc('mail_invoice_link_retry_as', { p_user: OWNER2, p_business: OTHER, p_link: l.id })).error?.code, '42501', 'another business — never');
  const back = (await db.rpc('mail_invoice_link_retry_as', { p_user: OWNER, p_business: BIZ, p_link: l.id })).data;
  assert.deepEqual([back.status, back.attempts, back.changed], ['pending', 0, true]);
  assert.equal(tables.mail_invoice_links.length, 1, 'the same row');
});

test('the same invoice as an attachment and as a link: one file (counted once) — in the same mail, and in another mail ("כפילות")', async () => {
  const code = await open();
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml(), atts: [{ filename: 'invoice.pdf', content_type: 'application/pdf', bytes: INVOICE }] } }), n));
  const m1 = msgOf('em_1');
  assert.equal(tables.mail_invoice_files.length, 1, 'the same bytes — one file');
  assert.equal(tables.mail_invoice_files[0].source, 'attachment', 'the first way it came');
  assert.deepEqual([linksOf(m1)[0].status, linksOf(m1)[0].file_id], ['downloaded', tables.mail_invoice_files[0].id]);
  // the link again in another mail (the supplier sent it twice)
  await receive(event('em_2', `${code}@${DOMAIN}`), deps(resend({ em_2: { html: ezHtml() } }), n));
  const m2 = msgOf('em_2');
  assert.equal(tables.mail_invoice_files.length, 1, 'still one file');
  assert.deepEqual([m2.status, m2.reason, linksOf(m2)[0].status, linksOf(m2)[0].file_id], ['received', 'duplicate', 'duplicate', tables.mail_invoice_files[0].id]);
  assert.equal(bucket.size, 1, 'never uploaded twice');
  const sum = (await db.rpc('mail_invoice_summary_as', { p_user: OWNER, p_business: BIZ })).data;
  assert.equal(sum.reduce((s: number, r: any) => s + r.files, 0), 1, 'the summary counts it once');
});

test('a mail without an invoice (a newsletter with links): "no file", no link kept; an invoice only in the words: a person checks', async () => {
  const code = await open();
  const n = net({});
  const news = '<p>חדש באתר! <a href="https://news.example.test/sale">למבצעים</a> <a href="https://news.example.test/blog">לבלוג</a> <a href="https://accounts.google.com/x">התחברות</a></p>';
  await receive(event('em_1', `${code}@${DOMAIN}`, 'News <news@news.example.test>'), deps(resend({ em_1: { html: news } }), n));
  assert.deepEqual([msgOf('em_1').status, msgOf('em_1').reason], ['no_file', null]);
  assert.equal((tables.mail_invoice_links ?? []).length, 0); assert.deepEqual(n.asked, []);
  // the invoice written in the mail itself (no file, no link)
  await receive(event('em_2', `${code}@${DOMAIN}`, 'מכולת דמו <shop@shop.example.test>'),
    deps(resend({ em_2: { text: 'חשבונית מס 55\nלחם 12.00\nסה"כ לתשלום 112.00 ₪' } }), n));
  // 2.169.0 (10300): the body kept as a PDF — the mail's file, "מתוך גוף המייל"; nothing invented (its amount — the AI's reading)
  assert.deepEqual([msgOf('em_2').status, msgOf('em_2').reason], ['received', null]);
  const f = tables.mail_invoice_files.find((x: any) => x.message_id === msgOf('em_2').id);
  assert.deepEqual([f.source, f.content_type, f.total_agorot ?? null], ['body', 'application/pdf', null]);
  assert.equal(Buffer.from(bucket.get(f.storage_path)!.bytes.slice(0, 5)).toString(), '%PDF-');
  assert.deepEqual(n.asked, [], 'no link followed');
  // the same mail again (the timer's retry): the same file, never a second
  await receive(event('em_2', `${code}@${DOMAIN}`, 'מכולת דמו <shop@shop.example.test>'),
    deps(resend({ em_2: { text: 'חשבונית מס 55\nלחם 12.00\nסה"כ לתשלום 112.00 ₪' } }), n));
  assert.equal(tables.mail_invoice_files.filter((x: any) => x.message_id === msgOf('em_2').id).length, 1);
  // a database before 10300: as before — "a person checks", no file
  mailModel.v10300 = false;
  try {
    await receive(event('em_3', `${code}@${DOMAIN}`, 'מכולת דמו <shop@shop.example.test>'),
      deps(resend({ em_3: { text: 'חשבונית מס 56\nחלב 7.00\nסה"כ לתשלום 107.00 ₪' } }), n));
  } finally { mailModel.v10300 = true; }
  assert.deepEqual([msgOf('em_3').status, msgOf('em_3').reason], ['no_file', 'body_invoice']);
  assert.equal(tables.mail_invoice_files.filter((x: any) => x.message_id === msgOf('em_3').id).length, 0);
  assert.equal(bucket.size, 1, 'the refused upload removed');
});

test('links not trusted: another host, another sender, a phishing text, a redirect to a private address — never downloaded (or stopped), a person checks', async () => {
  const code = await open();
  const n = net({ 'https://files.ezcount.co.il/demo/redir': { status: 302, location: 'https://internal.example.test/doc.pdf' } }, { 'internal.example.test': '10.0.0.5' });
  const cases: [string, string, string][] = [
    ['em_host', 'ספק דמו <billing@supplier.example.test>', '<a href="https://docs.supplier.example.test/inv/1">להורדת החשבונית</a>'],
    ['em_sender', 'ספק דמו <billing@supplier.example.test>', `<a href="${EZ_URL}">להורדת המסמך</a>`],
    ['em_phish', EZ_FROM, '<a href="https://ezcount-files.example.test/d">files.ezcount.co.il/doc</a>'],
    ['em_morning', 'דמו <noreply@greeninvoice.co.il>', '<a href="https://app.greeninvoice.co.il/doc/xyz">לצפייה במסמך</a>'],
    ['em_redirect', EZ_FROM, '<a href="https://files.ezcount.co.il/demo/redir">להורדת המסמך</a>'],
  ];
  for (const [id, from, html] of cases) await receive(event(id, `${code}@${DOMAIN}`, from), deps(resend({ [id]: { html } }), n));
  // the vendor's own host answering from a private address (DNS rebinding): never connected
  const inside = net({ [EZ_URL]: { status: 200, body: INVOICE } }, { 'files.ezcount.co.il': '10.0.0.5' });
  await receive(event('em_private', `${code}@${DOMAIN}`), deps(resend({ em_private: { html: ezHtml() } }), inside));
  assert.deepEqual(inside.asked, [], 'a private address is never asked');
  const st = (id: string) => linksOf(msgOf(id)).map((l) => [l.status, l.host]);
  assert.deepEqual(st('em_host'), [['needs_review', 'docs.supplier.example.test']]);
  assert.deepEqual(st('em_sender'), [['needs_review', 'files.ezcount.co.il']], 'a vendor\'s link in a mail not from the vendor');
  assert.deepEqual(st('em_phish'), [['blocked', 'ezcount-files.example.test']]);
  assert.deepEqual(st('em_morning'), [['needs_review', 'app.greeninvoice.co.il']], 'a vendor whose host is not confirmed yet');
  assert.deepEqual(linksOf(msgOf('em_redirect')).map((l) => [l.status, l.reason]), [['needs_review', 'redirect']], 'a redirect off the vendor\'s hosts');
  assert.deepEqual(linksOf(msgOf('em_private')).map((l) => [l.status, l.reason]), [['blocked', 'private']]);
  assert.deepEqual(n.asked, ['https://files.ezcount.co.il/demo/redir'], 'only the confirmed host was asked — the hop off the list never');
  for (const [id] of [...cases, ['em_private']]) assert.deepEqual([msgOf(id).status, msgOf(id).reason], ['received', 'link'], `${id}: not "no file" — a person checks`);
  assert.equal((tables.mail_invoice_files ?? []).length, 0);
  const sum = (await db.rpc('mail_invoice_summary_as', { p_user: OWNER, p_business: BIZ })).data;
  assert.equal(sum.find((r: any) => r.month === '2026-12').review_files, 6, 'the summary counts them for a person');
  // "נסה שוב" on the other sender's link: the timer judges it again — still never downloaded
  const l = linksOf(msgOf('em_sender'))[0];
  await db.rpc('mail_invoice_link_retry_as', { p_user: OWNER, p_business: BIZ, p_link: l.id });
  await retryLinks(db, { until: Date.now() + 40_000, linkDeps: n.deps });
  assert.deepEqual([l.status, l.reason], ['needs_review', 'sender']);
  assert.equal(n.asked.length, 1, 'still never fetched');
  noPrivateInLogs();
});

test('an expired link (410): "קישור פג תוקף"; a Stripe link (not confirmed yet) — a person, never fetched', async () => {
  const code = await open();
  const STRIPE_URL = 'https://invoice.stripe.com/i/acct_demo/test_demo';
  const n = net({ [EZ_URL]: { status: 410 }, [STRIPE_URL]: { status: 400 } });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  await receive(event('em_2', `${code}@${DOMAIN}`, 'Demo <invoice+statements@stripe.com>'), deps(resend({ em_2: { html: `<a href="${STRIPE_URL}">View invoice</a>` } }), n));
  assert.deepEqual(linksOf(msgOf('em_1')).map((l) => l.status), ['expired']);
  assert.deepEqual(linksOf(msgOf('em_2')).map((l) => [l.status, l.reason, l.vendor]), [['needs_review', 'unverified', 'stripe']]);
  assert.ok(!n.asked.includes(STRIPE_URL), 'Stripe is never fetched');
});

test('a bulk of forwarded mails (.eml): a link-only EZcount invoice and an attached PDF — both kept, each by its own way', async () => {
  const code = await open();
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  const ez = message('חשבונית מס קבלה 100001', [{ type: 'text/html; charset=utf-8', text: ezHtml() }]).replace('<billing@supplier.example>', '<noreply@ezcount.co.il>');
  const pdf = message('חשבונית חשמל', [{ type: 'text/plain', text: 'מצורפת' }, { type: 'application/pdf', disposition: 'attachment; filename="power.pdf"', bytes: PDF('power demo') }]);
  const r = resend({ em_bulk: { text: '', atts: [{ filename: 'ez.eml', content_type: 'message/rfc822', bytes: Buffer.from(ez) }, { filename: 'power.eml', content_type: 'message/rfc822', bytes: Buffer.from(pdf) }] } });
  await receive(event('em_bulk', `${code}@${DOMAIN}`, 'Owner <owner@example.test>'), deps(r, n));
  const m = msgOf('em_bulk');
  assert.deepEqual([m.status, m.bulk_done], ['received', 2]);
  assert.deepEqual(tables.mail_invoice_files.map((f) => f.source).sort(), ['eml', 'link']);
  assert.deepEqual(linksOf(m).map((l) => [l.status, l.vendor]), [['downloaded', 'ezcount']], 'the forwarded mail\'s own sender decides — not the one who forwarded');
  assert.equal(m.bulk_files, 2);
});

test('2.169.0: a forwarded mail (.eml) whose receipt is only in its body — kept as a PDF of that body, once', async () => {
  const code = await open();
  const n = net({});
  const rc = message('הקבלה שלך', [{ type: 'text/plain; charset=utf-8', text: 'קבלה על תשלום\r\nסה"כ שולם 3,058.00 ₪\r\nמזהה: DEMO123' }]);
  const mk = () => resend({ em_fw: { text: '', atts: [{ filename: 'r.eml', content_type: 'message/rfc822', bytes: Buffer.from(rc) }] } });
  await receive(event('em_fw', `${code}@${DOMAIN}`, 'Owner <owner@example.test>'), deps(mk(), n));
  const m = msgOf('em_fw');
  assert.deepEqual([m.status, m.reason], ['received', null]);
  const files = tables.mail_invoice_files.filter((f: any) => f.message_id === m.id);
  assert.deepEqual(files.map((f: any) => [f.source, f.content_type]), [['body', 'application/pdf']]);
  assert.deepEqual(n.asked, []);
  noPrivateInLogs();
});

test('the AI: the document\'s identity and the invoice\'s month (an old invoice goes to its month); the same invoice read twice — counted once', async () => {
  const code = await open();
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  // the same invoice, other bytes (a scan of it, attached to a later mail)
  await receive(event('em_2', `${code}@${DOMAIN}`, 'ספק דמו <billing@supplier.example.test>', '2026-12-05T08:00:00.000Z'),
    deps(resend({ em_2: { atts: [{ filename: 'scan.pdf', content_type: 'application/pdf', bytes: PDF('a scan of 100001') }] } }), n));
  (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'msg_t', type: 'message', role: 'assistant', model: 'claude-test',
    content: [{ type: 'text', text: JSON.stringify({ supplierName: 'קבוצת דמו בע"מ', supplierDealer: '000000018', supplierDocType: 'tax_invoice_receipt', supplierDocNumber: '100001',
      docDate: '2026-10-15', total: 117, amountBeforeVat: 100, vatAmount: 17, currency: 'ILS', mailCategory: 'business' }) }], stop_reason: 'end_turn',
    usage: { input_tokens: 100, output_tokens: 40 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const r = await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  assert.deepEqual(r.runs.map((x) => x.result), ['done', 'done']);
  const [a, b] = tables.mail_invoice_files;
  assert.deepEqual([a.month, a.supplier_tax_id, a.invoice_number, a.doc_type, a.amount_before_vat_agorot, a.vat_agorot, a.total_agorot],
    ['2026-10', '000000018', '100001', 'tax_invoice_receipt', 10000, 1700, 11700], 'October — the invoice\'s date, not December when it came');
  assert.deepEqual([a.duplicate_of, b.duplicate_of], [null, a.id], 'the later one is the duplicate');
  const oct = (await db.rpc('mail_invoice_summary_as', { p_user: OWNER, p_business: BIZ })).data.filter((x: any) => x.month === '2026-10');
  assert.equal(oct.reduce((s: number, x: any) => s + x.files, 0), 1); assert.equal(oct.reduce((s: number, x: any) => s + Number(x.total_agorot), 0), 11700);
  assert.equal(oct[0].duplicate_files, 1);
});

test('business isolation: a link of one business is never another\'s — its row, its file, its list, its "נסה שוב"', async () => {
  const c1 = await open(BIZ, OWNER), c2 = await open(OTHER, OWNER2);
  const URL2 = 'https://files.ezcount.co.il/demo/doc?k=Other9&t=1';
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE }, [URL2]: { status: 200, body: INVOICE } });
  await receive(event('em_1', `${c1}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  await receive(event('em_2', `${c2}@${DOMAIN}`), deps(resend({ em_2: { html: ezHtml(URL2) } }), n));
  assert.equal(tables.mail_invoice_files.length, 2, 'the same bytes in two businesses — a file of each (never "a duplicate" across them)');
  for (const [biz, user] of [[BIZ, OWNER], [OTHER, OWNER2]]) {
    const mine = (await db.rpc('mail_invoice_links_as', { p_user: user, p_business: biz })).data;
    assert.equal(mine.length, 1);
    const l = tables.mail_invoice_links.find((x) => x.id === mine[0].id);
    assert.equal(l.business_id, biz);
    assert.equal(tables.mail_invoice_files.find((f) => f.id === l.file_id).business_id, biz);
  }
  assert.equal((await db.rpc('mail_invoice_links_as', { p_user: OWNER, p_business: OTHER })).error?.code, '42501');
});

test('before migration 9800: a mail with only a link is as before ("no file" — nothing breaks); the AI answer goes in with the eight of 9600', async () => {
  mailModel.v9800 = false;
  const code = await open();
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  assert.deepEqual([msgOf('em_1').status, msgOf('em_1').reason], ['no_file', null]);
  assert.deepEqual(n.asked, [], 'nothing fetched without the table of links');
  await receive(event('em_2', `${code}@${DOMAIN}`), deps(resend({ em_2: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: INVOICE }] } }), n));
  assert.equal(tables.mail_invoice_files.length, 1, 'an attachment as before (without p_source)');
  (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test',
    content: [{ type: 'text', text: JSON.stringify({ supplierName: 'דמו', supplierDocNumber: '7', docDate: '2026-11-02', total: 10 }) }], stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  assert.deepEqual((await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 })).runs.map((x) => x.result), ['done']);
  assert.deepEqual([tables.mail_invoice_files[0].supplier, tables.mail_invoice_files[0].month, tables.mail_invoice_files[0].total_agorot], ['דמו', '2026-11', 1000]);
  assert.deepEqual(await retryLinks(db, { until: Date.now() + 40_000 }), { skipped: 'migration', done: 0, waiting: 0 });
});

const token = (sub: string) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
const asUser = (user: string, body?: unknown, url = 'http://localhost/api/mail-invoices') => new Request(url, { method: body === undefined ? 'GET' : 'POST',
  headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${user.slice(-1)}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test('the screen\'s route: a month shows its links by host (never the address); "נסה שוב" — owner / write only, the same row; "לא כפילות"', async () => {
  const { GET, POST } = await import('../src/app/api/mail-invoices/route');
  const code = await open();
  const n = net({ [EZ_URL]: { status: 410 } });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  const j = await (await GET(asUser(VIEWER, undefined, 'http://localhost/api/mail-invoices?month=2026-12'))).json() as any;
  assert.equal(j.links.length, 1);
  assert.deepEqual([j.links[0].host, j.links[0].status], ['files.ezcount.co.il', 'expired']);
  assert.ok(!JSON.stringify(j).includes('AbC123'), 'the address (its token) never reaches the browser');
  assert.ok(j.messages.some((m: any) => m.reason === 'link'), 'the mail is listed — its invoice is a link');
  assert.equal((await POST(asUser(VIEWER, { action: 'link.retry', id: j.links[0].id }))).status, 403, 'a viewer reads only');
  const ok = await POST(asUser(OWNER, { action: 'link.retry', id: j.links[0].id }));
  assert.equal(ok.status, 200);
  assert.equal((await ok.json() as any).link.status, 'pending');
  assert.equal((await POST(asUser(OWNER, { action: 'link.retry', id: j.links[0].id }))).status, 409, 'pending already — nothing to retry');
  assert.equal(tables.mail_invoice_links.length, 1, 'never a new row');
  // a duplicate (marked by the database) — the person says it is another document
  const a = tables.mail_invoice_links[0];
  Object.assign(a, { status: 'downloaded' });
  await receive(event('em_2', `${code}@${DOMAIN}`, 'x <x@supplier.example.test>'), deps(resend({ em_2: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF('a') }] } }), n));
  await receive(event('em_3', `${code}@${DOMAIN}`, 'x <x@supplier.example.test>'), deps(resend({ em_3: { atts: [{ filename: 'b.pdf', content_type: 'application/pdf', bytes: PDF('b') }] } }), n));
  const [f1, f2] = tables.mail_invoice_files;
  f2.duplicate_of = f1.id;
  const month = await (await GET(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices?month=2026-12'))).json() as any;
  assert.equal(month.files.find((f: any) => f.id === f2.id).duplicateOf, f1.id);
  assert.equal((await POST(asUser(VIEWER, { action: 'file.notDuplicate', id: f2.id }))).status, 403);
  const nd = await POST(asUser(OWNER, { action: 'file.notDuplicate', id: f2.id }));
  assert.equal(nd.status, 200);
  assert.deepEqual([f2.duplicate_of, f2.edited_fields.includes('duplicate_of')], [null, true], 'never marked again by the AI');
});

test('the business\'s own document (its own tax id read): out of the sums and the ZIP, "לבדיקה"; "נבדק" (owner / write) puts it back', async () => {
  const { POST } = await import('../src/app/api/mail-invoices/route');
  tables.register_settings = [{ business_id: BIZ, dealer_number: '000000026', company_number: '' }, { business_id: OTHER, dealer_number: '000000018' }];
  const code = await open();
  const n = net({});
  await receive(event('em_1', `${code}@${DOMAIN}`, 'x <x@supplier.example.test>'), deps(resend({ em_1: { atts: [{ filename: 'mine.pdf', content_type: 'application/pdf', bytes: PDF('mine') }] } }), n));
  (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test',
    content: [{ type: 'text', text: JSON.stringify({ supplierName: 'עסק דמו', supplierDealer: '000000026', supplierDocType: 'tax_invoice', supplierDocNumber: '9', docDate: '2026-11-20', total: 50, mailCategory: 'business' }) }],
    stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  const [f] = tables.mail_invoice_files;
  assert.equal(f.review_reason, 'own_document', 'the business\'s own tax id (another business\'s is just a supplier)');
  let nov = (await db.rpc('mail_invoice_summary_as', { p_user: OWNER, p_business: BIZ })).data.filter((x: any) => x.month === '2026-11');
  assert.deepEqual([nov.reduce((s: number, x: any) => s + x.files, 0), nov[0].review_files], [0, 1], 'not in the sums — for a person');
  const { zipMonth } = await import('../src/lib/server/mail-invoices');
  assert.deepEqual(await zipMonth(db, BIZ, '2026-11', null), { problem: 'empty' }, 'not in the ZIP');
  assert.equal((await POST(asUser(VIEWER, { action: 'file.reviewed', id: f.id }))).status, 403);
  assert.equal((await POST(asUser(OWNER, { action: 'file.reviewed', id: f.id }))).status, 200);
  assert.equal(f.review_reason, null);
  nov = (await db.rpc('mail_invoice_summary_as', { p_user: OWNER, p_business: BIZ })).data.filter((x: any) => x.month === '2026-11');
  assert.equal(nov.reduce((s: number, x: any) => s + x.files, 0), 1, 'checked — in the sums');
});

test('a pending link never stays stuck: "not ready" returns are not counted for 24 hours (12 at most), then counted — failed; a link handed back for lack of time keeps its attempt', async () => {
  const code = await open();
  const received = Date.parse('2026-12-01T08:00:00.000Z');
  let clock = received + 60_000;
  (fake as any).opts.clock = () => clock;
  const n = net({ [EZ_URL]: { status: 404 } });
  // lateMs made long for this test only: EZcount "not ready" all day
  const ez = ADAPTERS.find((a) => a.id === 'ezcount')!, late = ez.lateMs;
  ez.lateMs = 48 * 3_600_000;
  try {
    await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n, () => clock));
    const m = msgOf('em_1');
    let runs = 0;
    while (linksOf(m)[0].status === 'pending' && runs < 200) {
      const l = linksOf(m)[0];
      clock = Math.max(clock + 2 * 60_000, l.next_try_at ? Date.parse(l.next_try_at) : 0);
      await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n.deps });
      runs++;
    }
    const [l] = linksOf(m);
    assert.deepEqual([l.status, l.reason, l.attempts], ['failed', 'attempts', 3], 'it ends — failed, "נסה שוב" on the screen');
    assert.equal(l.not_ready_count, 12, 'at most 12 uncounted returns');
    assert.ok(runs < 30, `a bounded number of runs (${runs})`);
  } finally { ez.lateMs = late; }
  // no time to start a claimed link: given back with p_retry_at — its attempt not counted, the next run takes it
  const code2 = await open(OTHER, OWNER2);
  const n2 = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  clock += 3_600_000;
  await receive(event('em_9', `${code2}@${DOMAIN}`), deps(resend({ em_9: { html: ezHtml() } }), net({ [EZ_URL]: { status: 503 } }), () => clock));
  const m2 = msgOf('em_9');
  assert.equal(linksOf(m2)[0].status, 'pending');
  let t = clock;
  const tick = () => { t += LINK_START_MS; return t; };                     // each look at the clock: time goes by
  await retryLinks(db, { until: clock + 18_000, now: tick, linkDeps: n2.deps });
  assert.deepEqual([linksOf(m2)[0].status, linksOf(m2)[0].attempts], ['pending', 0], 'handed back — not a try');
  await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n2.deps });
  assert.equal(linksOf(m2)[0].status, 'downloaded');
});

test('the timer claims only as many links as its time can start', async () => {
  const calls: any[] = [];
  const spy = { rpc: async (fn: string, a: any) => { calls.push([fn, a]); return { data: [], error: null }; }, from: () => { throw new Error('no'); } } as any;
  const t0 = Date.parse('2026-12-01T08:00:00.000Z');
  await retryLinks(spy, { until: t0 + 20_000, now: () => t0, limit: 20 });
  assert.deepEqual(calls, [['mail_invoice_links_claim', { p_limit: Math.floor(20_000 / LINK_START_MS) }]]);
  calls.length = 0;
  await retryLinks(spy, { until: t0 + 10_000, now: () => t0, limit: 20 });
  assert.deepEqual(calls, [], 'too little time — nothing claimed');
});

test('a link the database refuses is never silently gone: the mail goes to a person ("דרושה בדיקה ידנית"), the log has a code only', async () => {
  const code = await open();
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  const rpc = db.rpc.bind(db);
  (db as any).rpc = (fn: string, a: any) => (fn === 'mail_invoice_link_register' ? Promise.resolve({ data: null, error: { code: '22023', message: 'mail_link: url' } }) : rpc(fn, a));
  try {
    await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml() } }), n));
  } finally { (db as any).rpc = rpc; }
  const m = msgOf('em_1');
  assert.deepEqual([m.status, m.reason], ['no_file', 'body_invoice']);
  assert.ok(logs.some((l) => /link register failed 22023/.test(l)) && logs.some((l) => /1 refused/.test(l)));
  noPrivateInLogs();
});

test('the body does not load: never "received" with no links — the timer tries the mail again; after its last try "לא הצלחנו לקרוא את גוף המייל"; when it loads — the link is read', async () => {
  const code = await open();
  let down = true;
  const r = resend({ em_1: { html: ezHtml() }, em_2: { html: ezHtml() } });
  const get = async (p: string) => (down && !p.includes('/attachments') ? { status: 500, json: null } : r.get(p));
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps({ ...r, get }, n));
  assert.deepEqual([msgOf('em_1').status, msgOf('em_1').reason], ['failed', 'provider'], 'a passing failure');
  // the timer, still down: after its 3 tries — for a person, not tried again
  for (let k = 0; k < 4; k++) await retryMessages(db, { env: ENV, get, download: r.download, until: Date.now() + 32_000 });
  assert.deepEqual([msgOf('em_1').status, msgOf('em_1').reason], ['failed', 'body_unread']);
  assert.equal(linksOf(msgOf('em_1')).length, 0);
  // another mail: the body comes back on the timer's try — its link read and downloaded
  await receive(event('em_2', `${code}@${DOMAIN}`), deps({ ...r, get }, n));
  down = false;
  await retryMessages(db, { env: ENV, get, download: r.download, until: Date.now() + 32_000, linkDeps: n.deps });
  assert.deepEqual([msgOf('em_2').status, linksOf(msgOf('em_2'))[0]?.status], ['received', 'downloaded']);
  noPrivateInLogs();
});
