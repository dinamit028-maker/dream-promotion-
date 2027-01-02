/**
 * 2.169.0 — a mail whose receipt is only in its body, kept before 10300 as "no file" / 'body_invoice': the owner's "שמירה כ-PDF"
 * (message.bodyAgain → mail_invoice_message_body_again_as) puts it back for the timer, which keeps the body as a PDF.
 * Every address, business, number and text here is invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { withLinkApprove } from './mail-link-approve-model';
import { PDF, message } from './mail-eml-fixture';
import { receive, retryMessages, DownloadError } from '../src/lib/server/mail-invoices';
import { linkCanApprove, linkCanRetry } from '../src/features/mail-invoices/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const OWNER = 'a0000000-0000-4000-8000-000000000001', OWNER2 = 'a0000000-0000-4000-8000-000000000009';
const EDITOR = 'a0000000-0000-4000-8000-000000000002', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const GMAIL = 'בעלת העסק <owner.demo@gmail.com>';
const EZ_URL = 'https://files.ezcount.co.il/demo/doc?k=ApproveDemo1&t=1';
const ezHtml = (url = EZ_URL) => `<p>---------- Forwarded message ---------</p><p>מצורפת חשבונית מס קבלה מאת קבוצת דמו בע"מ</p><p><a href="${url.replace(/&/g, '&amp;')}">להורדת המסמך</a></p>`;

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any, m10000: ReturnType<typeof withLinkApprove>;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => { for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); }; });
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
beforeEach(() => {
  mailModel.v9800 = true; mailModel.v10300 = true;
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
function resend(mails: Record<string, { html?: string; text?: string; atts?: { filename: string; content_type: string; bytes: Uint8Array }[] }>) {
  const files = new Map<string, Uint8Array>();
  const get = async (p: string) => {
    const m = /^\/emails\/receiving\/([^/?]+)(\/attachments)?/.exec(p);
    const mail = m && mails[decodeURIComponent(m[1])];
    if (!mail) return { status: 404, json: null };
    if (!m![2]) return { status: 200, json: { html: mail.html ?? null, text: mail.text ?? null, headers: { 'content-type': 'multipart/alternative' } } };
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
async function arrive(code: string, id: string, n: ReturnType<typeof net>, o: { from?: string; html?: string; text?: string; atts?: any[] } = {}) {
  const event = { type: 'email.received', created_at: '2026-12-01T08:00:00.000Z', data: { email_id: id, created_at: '2026-12-01T08:00:00.000Z',
    from: o.from ?? GMAIL, to: [`${code}@${DOMAIN}`], received_for: [], subject: 'Fwd: חשבונית', attachments: [], message_id: `<${id}@example.test>` } };
  const r = resend({ [id]: o.atts ? { atts: o.atts } : o.text ? { text: o.text } : { html: o.html ?? ezHtml() } });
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

const RECEIPT = 'קבלה על תשלום לפרסום\nסה"כ שולם 3,058.00 ₪\nמזהה עסקה DEMO-REF-1\nזו לא חשבונית';
const FROM = 'Demo Ads <receipts@ads.example.test>';
const bodyAgain = (user: string, id: string) => post(user, { action: 'message.bodyAgain', id });
const msg = () => tables.mail_invoice_messages[0];
/** a receipt mail that arrived before 10300 — "no file" / 'body_invoice' */
const waiting = async () => {
  const code = await open();
  mailModel.v10300 = false;
  try { await arrive(code, 'em_r', net({}), { from: FROM, text: RECEIPT }); } finally { mailModel.v10300 = true; }
  assert.deepEqual([msg().status, msg().reason], ['no_file', 'body_invoice']);
  assert.equal((tables.mail_invoice_files ?? []).length, 0);
};
const timer = () => retryMessages(db, { env: ENV, ...resend({ em_r: { text: RECEIPT } }), until: Date.now() + 40_000, linkDeps: net({}).deps });

test('the owner: "שמירה כ-PDF" → the timer keeps the body as one PDF (source body), the mail received', async () => {
  await waiting();
  const r = await bodyAgain(OWNER, msg().id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.message.status, 'processing');
  assert.equal((tables.mail_invoice_files ?? []).length, 0, 'the route itself keeps nothing');
  await timer();
  assert.deepEqual([msg().status, msg().reason], ['received', null]);
  const files = tables.mail_invoice_files.filter((f: any) => f.message_id === msg().id);
  assert.deepEqual(files.map((f: any) => [f.source, f.content_type, f.business_id]), [['body', 'application/pdf', BIZ]]);
  assert.equal(Buffer.from(bucket.get(files[0].storage_path)!.bytes.slice(0, 5)).toString(), '%PDF-');
  // again: the mail is done — 409, nothing new
  assert.equal((await bodyAgain(OWNER, msg().id)).status, 409);
  await timer();
  assert.equal(tables.mail_invoice_files.length, 1);
  for (const l of logs) assert.ok(!l.includes('DEMO-REF-1') && !l.includes('3,058') && !l.includes('ads.example.test'), `nothing private in the log: ${l}`);
});

test('not the owner — 403; another business — 404; a database before 10300 — 404 with the migration\'s name', async () => {
  await waiting();
  for (const user of [EDITOR, VIEWER]) assert.equal((await bodyAgain(user, msg().id)).status, 403);
  await open(OTHER, OWNER2);
  assert.equal((await bodyAgain(OWNER2, msg().id)).status, 404);
  assert.deepEqual([msg().status, msg().reason], ['no_file', 'body_invoice']);
  mailModel.v10300 = false;
  try {
    const r = await bodyAgain(OWNER, msg().id);
    assert.equal(r.status, 404); assert.match(r.body.message, /20270102010300/);
  } finally { mailModel.v10300 = true; }
});

test('only a body_invoice mail: a received mail — 409', async () => {
  const code = await open();
  await arrive(code, 'em_pdf', net({}), { from: FROM, atts: [{ filename: 'r.pdf', content_type: 'application/pdf', bytes: PDF('demo receipt file') }] });
  assert.equal(msg().status, 'received');
  assert.equal((await bodyAgain(OWNER, msg().id)).status, 409);
});

test('a forwarded mail (.eml) kept before 10300: "שמירה כ-PDF" opens it again; a passing download failure — the timer tries again, never "no file"', async () => {
  const code = await open();
  const fw = message('הקבלה שלך', [{ type: 'text/plain; charset=utf-8', text: 'קבלה על תשלום\r\nסה"כ שולם 120.00 ₪' }]);
  const atts = [{ filename: 'r.eml', content_type: 'message/rfc822', bytes: Buffer.from(fw) }];
  mailModel.v10300 = false;
  try { await arrive(code, 'em_f', net({}), { atts }); } finally { mailModel.v10300 = true; }
  assert.deepEqual([msg().status, msg().reason, msg().bulk_done], ['no_file', 'body_invoice', 1]);
  assert.equal((await bodyAgain(OWNER, msg().id)).status, 200);
  const r = resend({ em_f: { atts } });
  // the file host fails for now (503; one claim of the timer): the mail waits for its next try — not "no file"
  await retryMessages(db, { env: ENV, ...r, download: async () => { throw new DownloadError('503', true); }, limit: 1, until: Date.now() + 40_000, linkDeps: net({}).deps });
  assert.deepEqual([msg().status, msg().reason], ['failed', 'download']);
  assert.equal((tables.mail_invoice_files ?? []).length, 0);
  msg().processing_until = new Date(Date.now() - 1000).toISOString();
  await retryMessages(db, { env: ENV, ...r, until: Date.now() + 40_000, linkDeps: net({}).deps });
  assert.deepEqual([msg().status, msg().reason], ['received', null]);
  assert.deepEqual(tables.mail_invoice_files.map((f: any) => [f.source, f.provider_attachment_id]), [['body', 'att_0#body']]);
});

test('a bulk of forwarded receipts: a "שמירה כ-PDF" run out of time keeps what it did, and the next run keeps the rest — every receipt once', async () => {
  const code = await open();
  const atts = [1, 2, 3].map((k) => ({ filename: `r${k}.eml`, content_type: 'message/rfc822',
    bytes: Buffer.from(message(`קבלה ${k}`, [{ type: 'text/plain; charset=utf-8', text: `קבלה על תשלום מספר ${k}\r\nסה"כ שולם ${k}0.00 ₪` }])) }));
  mailModel.v10300 = false;
  try { await arrive(code, 'em_b', net({}), { atts }); } finally { mailModel.v10300 = true; }
  assert.deepEqual([msg().status, msg().reason, msg().bulk_done], ['no_file', 'body_invoice', 3]);
  assert.equal((await bodyAgain(OWNER, msg().id)).status, 200);
  const r = resend({ em_b: { atts } });
  // a clock that jumps after the first forwarded mail is downloaded: the run stops there ('timeout') — the timer goes on later
  let t = Date.now(), n = 0;
  const until = t + 40_000;
  await retryMessages(db, { env: ENV, ...r, download: async (u: string) => { if (++n === 1) t += 30_000; return r.download(u); }, now: () => t, until, limit: 1, linkDeps: net({}).deps });
  const kept1 = tables.mail_invoice_files.length;
  assert.ok(kept1 >= 1 && kept1 < 3, `kept ${kept1} before the time ran out`);
  assert.deepEqual([msg().status, msg().reason], ['failed', 'timeout']);
  await retryMessages(db, { env: ENV, ...r, until: Date.now() + 40_000, linkDeps: net({}).deps });
  assert.deepEqual([msg().status, msg().reason], ['received', null]);
  assert.deepEqual(tables.mail_invoice_files.map((f: any) => f.provider_attachment_id).sort(), ['att_0#body', 'att_1#body', 'att_2#body']);
});
