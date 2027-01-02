/**
 * QA of 2.169.0 — a receipt only in a mail's body kept as a PDF: what the PDF's text holds, forwarded mails (.eml), before
 * migration 10300, a second run of the same mail, the route without a session. Synthetic data only.
 * The text of a PDF is read with pdftotext (poppler-utils) — as tests/doc-pdf.test.ts.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { withLinkApprove } from './mail-link-approve-model';
import { PDF, message } from './mail-eml-fixture';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bodyLines, buildBodyPdf } from '../src/lib/server/mail-body-pdf';
import { receive, retryMessages } from '../src/lib/server/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const OWNER = 'a0000000-0000-4000-8000-000000000001', OWNER2 = 'a0000000-0000-4000-8000-000000000009';
const EDITOR = 'a0000000-0000-4000-8000-000000000002', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const GMAIL = 'בעלת העסק <owner.demo@mail.example.test>';
const EZ_URL = 'https://files.ezcount.co.il/demo/doc?k=ApproveDemo1&t=1';
const ezHtml = (url = EZ_URL) => `<p>---------- Forwarded message ---------</p><p>מצורפת חשבונית מס קבלה מאת קבוצת דמו בע"מ</p><p><a href="${url.replace(/&/g, '&amp;')}">להורדת המסמך</a></p>`;
const INVOICE = PDF('demo approve receipt');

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

const pdfText = (bytes: Uint8Array) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qa-body-'));
  try { const f = path.join(dir, 'a.pdf'); writeFileSync(f, bytes); return execFileSync('pdftotext', ['-layout', f, '-']).toString(); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const files = () => (tables.mail_invoice_files ?? []) as any[];
const noPrivate = () => { for (const l of logs) for (const s of ['DEMO-REF-1', '3,058', 'ads.example.test', 'Demo Ads', 'Fwd:']) assert.ok(!l.includes(s), `nothing private in the log: ${l}`); };

test('the PDF\'s text: the words of the mail, never a link address, an image, a script or a style', async () => {
  const html = `<html><head><title>TITLEWORD</title><style>.STYLEWORD{background:url(https://example.test/bg.png)}</style></head><body>
    <!-- COMMENTWORD --><script>var SCRIPTWORD = 'x';</script>
    <img src="https://example.test/PIXELWORD.png" alt="ALTWORD"><a href="https://example.test/HREFWORD?u=1">View online</a>
    <p>Receipt DEMO-REF-1</p><p>Total 3,058.00 ILS</p><p>https://example.test/RAWWORD &#104;ttps://example.test/ENTITYWORD</p></body></html>`;
  const out = pdfText(await buildBodyPdf({ from: 'Demo Ads <receipts@ads.example.test>', subject: 'Receipt', receivedAt: '2026-12-01T08:00:00Z', lines: bodyLines(html, '') }));
  for (const w of ['DEMO-REF-1', '3,058.00', 'View online']) assert.ok(out.includes(w), `${w} is there:\n${out}`);
  for (const w of ['STYLEWORD', 'SCRIPTWORD', 'COMMENTWORD', 'TITLEWORD', 'PIXELWORD', 'ALTWORD', 'HREFWORD', 'RAWWORD', 'ENTITYWORD', 'https:', '<', 'base64'])
    assert.ok(!out.includes(w), `${w} is not there:\n${out}`);
});

test('a second run of the same mail (its end was not written) — still one file', async () => {
  const code = await open();
  const real = db.rpc.bind(db);
  let failing = true;
  db.rpc = (fn: string, args: any) => (failing && fn === 'mail_invoice_message_finish' ? Promise.resolve({ data: null, error: { code: '57014', message: 'demo' } }) : real(fn, args));
  const event = { type: 'email.received', created_at: '2026-12-01T08:00:00.000Z', data: { email_id: 'em_twice', created_at: '2026-12-01T08:00:00.000Z',
    from: FROM, to: [`${code}@${DOMAIN}`], received_for: [], subject: 'Fwd: receipt', attachments: [], message_id: '<twice@example.test>' } };
  const once = () => receive(event as any, { db, env: ENV, ...resend({ em_twice: { text: RECEIPT } }), until: Date.now() + 40_000, linkDeps: net({}).deps });
  assert.equal((await once()).status, 503);
  assert.equal(files().length, 1);
  failing = false;
  msg().processing_until = new Date(Date.now() - 1000).toISOString();
  assert.equal((await once()).status, 200);
  await once();
  assert.equal(files().length, 1);
  assert.deepEqual([msg().status, files()[0].source], ['received', 'body']);
  assert.equal(bucket.size, 1);
  noPrivate();
});

const FORWARDED = message('demo forwarded receipt', [{ type: 'text/plain; charset=utf-8', enc: 'base64', bytes: Buffer.from(RECEIPT, 'utf8') }], 'b-qa-1');
const forward = async () => {
  const code = await open();
  const n = net({});
  await arrive(code, 'em_eml', n, { atts: [{ filename: 'forwarded.eml', content_type: 'message/rfc822', bytes: Buffer.from(FORWARDED) }] });
  assert.equal(n.asked.length, 0, 'no address is ever opened');
};

test('a forwarded .eml with a receipt only in its body — one file, source body', async () => {
  await forward();
  assert.deepEqual([msg().status, msg().reason], ['received', null]);
  assert.deepEqual(files().map((f) => [f.source, f.content_type]), [['body', 'application/pdf']]);
  assert.match(String(files()[0].provider_attachment_id), /#body$/);
  noPrivate();
});

test('before migration 10300: a forwarded .eml as before — no file, body_invoice, nothing left in the storage', async () => {
  mailModel.v10300 = false;
  try { await forward(); } finally { mailModel.v10300 = true; }
  assert.deepEqual([msg().status, msg().reason], ['no_file', 'body_invoice']);
  assert.equal(files().length, 0);
  assert.equal(bucket.size, 0);
  noPrivate();
});

test('the route: no session — refused; a mail that is not there — 404; asked twice — one run, one file', async () => {
  await waiting();
  const res = await (await route()).POST(new Request('http://localhost/api/mail-invoices', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77' }, body: JSON.stringify({ action: 'message.bodyAgain', id: msg().id }) }));
  assert.equal(res.status, 401);
  assert.equal(msg().status, 'no_file');
  assert.equal((await bodyAgain(OWNER, 'c0000000-0000-4000-8000-0000000000ff')).status, 404);
  assert.equal((await bodyAgain(OWNER, msg().id)).status, 200);
  assert.equal((await bodyAgain(OWNER, msg().id)).status, 200);
  await timer();
  await timer();
  assert.equal(files().length, 1);
});

test('"שמירה כ-PDF" on a forwarded .eml kept before 10300 (with an inline logo) — the forwarded body is kept', async () => {
  const logo = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]);
  const eml = message('demo forwarded receipt', [{ type: 'text/plain; charset=utf-8', enc: 'base64', bytes: Buffer.from(RECEIPT, 'utf8') },
    { type: 'image/png', bytes: logo, disposition: 'inline; filename="logo.png"', cid: 'logo1' }], 'b-qa-2');
  const atts = [{ filename: 'forwarded.eml', content_type: 'message/rfc822', bytes: Buffer.from(eml) }];
  const code = await open();
  mailModel.v10300 = false;
  try { await arrive(code, 'em_eml', net({}), { atts }); } finally { mailModel.v10300 = true; }
  assert.deepEqual([msg().status, msg().reason, files().length], ['no_file', 'body_invoice', 0]);
  assert.equal((await bodyAgain(OWNER, msg().id)).status, 200);
  await retryMessages(db, { env: ENV, ...resend({ em_eml: { atts } }), until: Date.now() + 40_000, linkDeps: net({}).deps });
  assert.deepEqual([msg().status, files().map((f) => f.source).join()], ['received', 'body']);
  noPrivate();
});

// 2.169.0 (after QA round 2): the day it arrived is drawn only when given (the mail itself — two monthly receipts with the same words
// stay two files); without it (a forwarded mail) no date at all — the same receipt forwarded twice is the same bytes
test('long unbroken words do not make the PDF slow; no date in the bytes unless the day is given', async () => {
  const started = Date.now();
  const make = (receivedAt?: string) => buildBodyPdf({ from: '', subject: '', receivedAt, lines: Array(75).fill('W'.repeat(400)) });
  const a = await make(), b = await make();
  assert.ok(Date.now() - started < 15_000, `${Date.now() - started}ms`);
  assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0);
  const dec = await make('2026-12-01T08:00:00Z'), jan = await make('2027-01-01T08:00:00Z'), jan2 = await make('2027-01-01T20:00:00Z');
  assert.notEqual(Buffer.compare(Buffer.from(dec), Buffer.from(jan)), 0, 'another month — another file');
  assert.equal(Buffer.compare(Buffer.from(jan), Buffer.from(jan2)), 0, 'the same day — the same bytes (no time, no creation date)');
});

test('a DOCTYPE, a very long tag, ">" in an attribute and an unclosed style are not printed', () => {
  const html = `<!DOCTYPE html PUBLIC "DOCWORD"><img src="data:image/png;base64,${'QUJD'.repeat(2000)}" alt="x > ALTWORD"><p>Receipt 50 ILS</p><style>.STYLEWORD{}`;
  assert.deepEqual(bodyLines(html, ''), ['Receipt 50 ILS']);
});
