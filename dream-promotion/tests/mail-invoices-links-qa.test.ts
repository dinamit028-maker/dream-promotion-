/**
 * 2.163.0 QA — hostile links, limits and paths the builder's tests do not cover. The same harness as mail-invoices-links.test.ts
 * (the model of migration 9800, a fake network). Every address, mail, number and file here is invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { PDF, message } from './mail-eml-fixture';
import { receive, retryLinks } from '../src/lib/server/mail-invoices';
import { ADAPTERS, linksOfMail, resolveLink, findLinks, looksLikeBodyInvoice, LINK_MAX_BYTES } from '../src/lib/server/mail-links';
import { DownloadError } from '../src/lib/server/mail-download';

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
const EZ = ADAPTERS.find((a) => a.id === 'ezcount')!;
const v = { url: EZ_URL, adapter: EZ };
const verdicts = (html: string, from = EZ_FROM) => linksOfMail(html, '', from).map((l) => [l.status, (l as any).reason ?? null, l.host]);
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

const token = (sub: string) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
const asUser = (user: string, body?: unknown, url = 'http://localhost/api/mail-invoices') => new Request(url, { method: body === undefined ? 'GET' : 'POST',
  headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${user.slice(-1)}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

test('hostile hosts and addresses: look-alikes, punycode / IDN, IP literals, ports, http, userinfo — never "fetch"', () => {
  const bad = [
    'https://files.ezcount.co.il.evil.example/d', 'https://filesezcount.co.il/d', 'https://files.ezcount.co.il-evil.example/d',
    'https://f\u0456les.ezcount.co.il/d', 'https://files.ezc\u043Eunt.co.il/d', 'https://xn--fles-4cd.ezcount.co.il/d',
    'https://203.0.113.5/d.pdf', 'https://[::1]/d.pdf', 'https://2130706433/d.pdf', 'https://127.1/d.pdf', 'https://localhost/d.pdf',
    'http://files.ezcount.co.il/d', 'https://files.ezcount.co.il:8443/d', 'https://files.ezcount.co.il@evil.example/d',
    'https://evil.example\\@files.ezcount.co.il.evil.example/d', 'https://evil.example/?u=https://files.ezcount.co.il/d',
  ];
  for (const url of bad) {
    const got = verdicts(`<a href="${url}">להורדת המסמך</a>`);
    assert.ok(got.every((g) => g[0] !== 'fetch'), `${url} → ${JSON.stringify(got)}`);
  }
  // the sender spoof: the vendor's host, a From of another domain (also a look-alike one, also a display name that says EZcount)
  for (const from of ['EZcount noreply@ezcount.co.il <x@evil.example>', 'x@ezcount.co.il.evil.example', 'x@ez-count.co.il', 'x@stripe.com', ''])
    assert.deepEqual(verdicts(`<a href="${EZ_URL}">להורדת המסמך</a>`, from).map((g) => g[0]), ['review'], from);
});

test('redirects from the vendor to an IP literal, http, userinfo, a look-alike, a metadata address: that hop is never requested', async () => {
  for (const to of ['https://169.254.169.254/latest', 'https://10.0.0.1/x', 'https://[::ffff:127.0.0.1]/x', 'http://files.ezcount.co.il/x',
    'https://u:p@files.ezcount.co.il/x', 'https://files.ezcount.co.il.evil.example/x', '//evil.example/x', 'file:///etc/passwd', 'https://files.ezcount.co.il:22/x']) {
    const n = net({ [EZ_URL]: { status: 302, location: to } });
    const r = await resolveLink(v, { deps: n.deps });
    assert.ok(r.kind === 'blocked' || r.kind === 'review', `${to} → ${r.kind}`);
    assert.deepEqual(n.asked, [EZ_URL], `${to} was requested`);
  }
});

test('the bytes decide: HTML served as application/pdf is not kept; an exe / zip served as PDF is not kept', async () => {
  for (const body of ['<html><body>hello</body></html>', 'MZ\u0090\u0000 exe', 'PK\u0003\u0004 zip', '']) {
    const r = await resolveLink(v, { deps: net({ [EZ_URL]: { status: 200, body, headers: { 'content-type': 'application/pdf' } } }).deps });
    assert.equal(r.kind, 'review', JSON.stringify(body));
  }
});

test('over 15MB: refused by content-length and by the counted bytes (no content-length); slow answers are cut', async () => {
  const big = new Uint8Array(LINK_MAX_BYTES + 1); big.set(new TextEncoder().encode('%PDF-1.4'));
  assert.deepEqual(await resolveLink(v, { deps: net({ [EZ_URL]: { status: 200, body: big } }).deps }), { kind: 'review', reason: 'too_large' });
  assert.deepEqual(await resolveLink(v, { deps: net({ [EZ_URL]: { status: 200, body: PDF('x'), headers: { 'content-length': String(LINK_MAX_BYTES + 1) } } }).deps }), { kind: 'review', reason: 'too_large' });
  const lookup = async () => [{ address: '203.0.113.10', family: 4 }];
  const drip = { lookup, request: async () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('%PDF-1.4')); } }), { status: 200 }) };
  const t = Date.now();
  await assert.rejects(resolveLink(v, { deps: drip, timeoutMs: 200 }), (e: unknown) => e instanceof DownloadError && e.passing);
  const never = { lookup, request: (_u: URL, init: { signal: AbortSignal }) => new Promise<Response>((_, no) => init.signal.addEventListener('abort', () => no(new Error('aborted')))) };
  await assert.rejects(resolveLink(v, { deps: never, timeoutMs: 200 }), (e: unknown) => e instanceof DownloadError && e.passing);
  assert.ok(Date.now() - t < 3000);
});

test('a viewer page that links to another viewer page: one hop only — exactly two requests', async () => {
  const a = 'https://files.ezcount.co.il/a.pdf', b = 'https://files.ezcount.co.il/b.pdf';
  const page = (to: string) => ({ status: 200, body: `<html><a href="${to}">Download</a></html>`, headers: { 'content-type': 'text/html' } });
  const n = net({ [EZ_URL]: page(a), [a]: page(b), [b]: { status: 200, body: INVOICE } });
  assert.deepEqual(await resolveLink(v, { deps: n.deps }), { kind: 'review', reason: 'no_document' });
  assert.deepEqual(n.asked, [EZ_URL, a]);
});

const timed = (what: string, limit: number, fn: () => unknown) => { const t = performance.now(); fn(); const ms = performance.now() - t; assert.ok(ms < limit, `${what}: ${Math.round(ms)}ms`); };

test('huge hostile HTML: anchors without "</a>" or ">" — linear time', () => {
  timed('anchors without </a>', 1500, () => findLinks('<a href=x>'.repeat(40_000), ''));
  timed('"<a " without ">"', 1500, () => findLinks('<a '.repeat(133_000), ''));
});

test('huge hostile body: a long run of digits (the "invoice only in the body" check) — linear time', () => {
  timed('invoice + 60,000 digits', 1500, () => looksLikeBodyInvoice(`invoice ${'1'.repeat(60_000)}`));
});

test('the button comes after 50 other links (tracking, menu) — still found and downloaded', () => {
  const nav = Array.from({ length: 50 }, (_, i) => `<a href="https://track.news.example/${i}">קישור ${i}</a>`).join('');
  assert.deepEqual(verdicts(`${nav}<a href="${EZ_URL}">להורדת המסמך</a>`).map((g) => g[0]), ['fetch']);
});

test('50+ download links in one mail: at most 5 fetched, the mail ends, nothing hangs', async () => {
  const code = await open();
  const urls = Array.from({ length: 60 }, (_, i) => `https://files.ezcount.co.il/demo/n${i}`);
  const n = net(Object.fromEntries(urls.map((u, i) => [u, { status: 200, body: PDF(`n${i}`) }])));
  const html = urls.map((u) => `<a href="${u}">להורדת המסמך</a>`).join('');
  assert.equal((await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html } }), n))).status, 200);
  assert.equal(n.asked.length, 5);
  assert.equal(msgOf('em_1').status, 'received');
});

/** an outer mail from the owner's own mailbox, with one forwarded mail (.eml) from EZcount that has only the button */
const forwarded = () => {
  const inner = message('חשבונית', [{ type: 'text/html; charset=utf-8', enc: 'base64', bytes: Buffer.from(ezHtml()) }]).replace('billing@supplier.example', 'noreply@ezcount.co.il');
  return { from: 'בעלת העסק <owner@example.test>', atts: [{ filename: 'mail.eml', content_type: 'message/rfc822', bytes: Buffer.from(inner) }] };
};

test('a forwarded mail (.eml) whose link waited for the timer ("not made yet"): the timer downloads it — judged by the forwarded mail\'s sender', async () => {
  const code = await open();
  const received = Date.parse('2026-12-01T08:00:00.000Z');
  let clock = received + 60_000, ready = false;
  const n = net({ [EZ_URL]: () => (ready ? { status: 200, body: INVOICE } : { status: 404 }) });
  const f = forwarded();
  await receive(event('em_1', `${code}@${DOMAIN}`, f.from), deps(resend({ em_1: f }), n, () => clock));
  const m = msgOf('em_1');
  assert.equal(linksOf(m)[0]?.status, 'pending');
  clock += 40 * 60_000; ready = true;
  await retryLinks(db, { until: clock + 40_000, now: () => clock, linkDeps: n.deps });
  assert.deepEqual([linksOf(m)[0].status, linksOf(m)[0].reason], ['downloaded', null]);
});

test('a forwarded mail (.eml) with an expired link, "נסה שוב": the timer tries the address again (not refused as another sender)', async () => {
  const code = await open();
  let gone = true;
  const n = net({ [EZ_URL]: () => (gone ? { status: 410 } : { status: 200, body: INVOICE }) });
  const f = forwarded();
  await receive(event('em_1', `${code}@${DOMAIN}`, f.from), deps(resend({ em_1: f }), n));
  const [l] = linksOf(msgOf('em_1'));
  assert.equal(l.status, 'expired');
  gone = false;
  await db.rpc('mail_invoice_link_retry_as', { p_user: OWNER, p_business: BIZ, p_link: l.id });
  await retryLinks(db, { until: Date.now() + 40_000, linkDeps: n.deps });
  assert.deepEqual([linksOf(msgOf('em_1'))[0].status, linksOf(msgOf('em_1'))[0].reason], ['downloaded', null]);
});

test('a link not trusted keeps WHY (the screen words it): another host → "host", another sender → "sender"', async () => {
  const code = await open();
  await receive(event('em_1', `${code}@${DOMAIN}`, 'x <x@supplier.example.test>'), deps(resend({ em_1: { html: `<a href="https://docs.supplier.example/1">להורדת החשבונית</a><a href="${EZ_URL}">להורדת המסמך</a>` } }), net({})));
  assert.deepEqual(linksOf(msgOf('em_1')).map((l) => l.reason).sort(), ['host', 'sender']);
});

test('business isolation through the route: another business\'s owner cannot retry, open, un-duplicate or list; no url anywhere', async () => {
  const { GET, POST } = await import('../src/app/api/mail-invoices/route');
  const code = await open();
  await receive(event('em_1', `${code}@${DOMAIN}`), deps(resend({ em_1: { html: ezHtml(), atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF('a') }] } }), net({ [EZ_URL]: { status: 410 } })));
  const [l] = linksOf(msgOf('em_1')), [f] = tables.mail_invoice_files;
  fake.opts.businessId = OTHER;
  const stranger = (body?: unknown, url?: string) => asUser(OWNER2, body, url);
  for (const body of [{ action: 'link.retry', id: l.id }, { action: 'file.open', id: f.id }, { action: 'file.notDuplicate', id: f.id }, { action: 'file.reviewed', id: f.id }, { action: 'file.hide', id: f.id, hidden: true }]) {
    const res = await POST(stranger(body));
    const text = await res.text();
    assert.ok(res.status >= 400, `${body.action}: ${res.status} ${text}`);
    assert.ok(!text.includes('AbC123'));
  }
  const month = await (await GET(stranger(undefined, 'http://localhost/api/mail-invoices?month=2026-12'))).text();
  const j = JSON.parse(month);
  assert.deepEqual([j.files ?? [], j.links ?? []], [[], []]);
  assert.equal(l.status, 'expired'); assert.equal(f.hidden ?? false, false);
  // the owner's own answers never carry an address
  fake.opts.businessId = BIZ;
  for (const u of ['http://localhost/api/mail-invoices', 'http://localhost/api/mail-invoices?month=2026-12']) {
    const t = await (await GET(asUser(OWNER, undefined, u))).text();
    assert.ok(!t.includes('AbC123') && !t.includes('demo/doc') && !t.includes('storage_path'), u);
  }
  const retried = await (await POST(asUser(OWNER, { action: 'link.retry', id: l.id }))).text();
  assert.ok(!retried.includes('AbC123'));
});

test('the timer runs while the webhook still downloads a forwarded mail\'s link (before the step is saved): the link ends "downloaded"', async () => {
  const code = await open();
  const f = forwarded();
  let raced = false;
  const n = net({ [EZ_URL]: { status: 200, body: INVOICE } });
  const request = n.deps.request;
  n.deps.request = async (u: URL) => {
    if (!raced) { raced = true; await retryLinks(db, { until: Date.now() + 40_000, linkDeps: { lookup: n.deps.lookup, request } }); }
    return request(u);
  };
  await receive(event('em_1', `${code}@${DOMAIN}`, f.from), deps(resend({ em_1: f }), n));
  const [l] = linksOf(msgOf('em_1'));
  assert.equal(tables.mail_invoice_files.length, 1);
  assert.deepEqual([l.status, l.reason], ['downloaded', null]);
});

test('the mail\'s body fails to load for now (500) on a mail that also has another attachment: its link is not lost — tried again', async () => {
  const code = await open();
  const r = resend({ em_1: { html: ezHtml(), atts: [{ filename: 'terms.pdf', content_type: 'application/pdf', bytes: PDF('terms') }] } });
  const get = async (p: string) => (p.includes('/attachments') ? r.get(p) : { status: 500, json: null });
  await receive(event('em_1', `${code}@${DOMAIN}`), deps({ ...r, get }, net({ [EZ_URL]: { status: 200, body: INVOICE } })));
  const m = msgOf('em_1');
  assert.ok(linksOf(m).length === 1 || m.status === 'failed', `the mail ended "${m.status}" with ${linksOf(m).length} links — nothing will read its body again`);
});
