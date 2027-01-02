/**
 * 2.161.0 — "חשבוניות מהמייל", the server end to end on the model of migration 9600's functions (tests/mail-invoices-model.ts,
 * through FakeSupabase with mailInvoices9600): the webhook's receive (unknown address, a retry, the same file twice, the type
 * and size filter, Gmail's confirmation, the limits), the timer's AI (a fake provider — __DP_TEST_AI_FETCH__; the quota; a
 * person's values never overwritten), the screen's route (who — mail_invoice_role; the edit's patch) and the ZIP route.
 * No sender, subject, file name or amount in the console. A demo business only; every value invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { PDF, message } from './mail-eml-fixture';
/** what "confirm" locks: 9600 — the five values; 9800 — also the document's identity (the migration's list, exactly) */
const CONFIRMED = () => (mailModel.v9800
  ? ['amount_before_vat_agorot', 'category', 'currency', 'doc_date', 'doc_type', 'invoice_number', 'supplier', 'supplier_tax_id', 'total_agorot', 'vat_agorot']
  : ['category', 'currency', 'doc_date', 'supplier', 'total_agorot']);
import { EML_MAX_BYTES, MAIL_TEXT_MAX, RAW_MAX_BYTES, decodeMime, receive, retryMessages, runAi } from '../src/lib/server/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const OWNER = 'a0000000-0000-4000-8000-000000000001', EDITOR = 'a0000000-0000-4000-8000-000000000002', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const CASHIER = 'a0000000-0000-4000-8000-000000000004', LIMITED = 'a0000000-0000-4000-8000-000000000005';
const DOMAIN = 'invoices.example.test';
const SECRET_KEY = Buffer.from('made-up-webhook-key-for-tests');
const ENV = { domain: DOMAIN, secret: `whsec_${SECRET_KEY.toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const enc = (s: string) => new TextEncoder().encode(s);
const PDF_A = enc('%PDF-1.4 demo invoice A'), PDF_B = enc('%PDF-1.4 demo invoice B');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const HTML = enc('<html>not a pdf</html>');

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => {
  for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  process.env.MAIL_INVOICES_DOMAIN = DOMAIN; process.env.RESEND_INBOUND_WEBHOOK_SECRET = ENV.secret; process.env.RESEND_API_KEY = ENV.apiKey;
  process.env.CRON_SECRET = 'cron-secret-for-tests-only';
});
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; delete (globalThis as any).__DP_TEST_AI_FETCH__; delete (globalThis as any).__DP_TEST_QUOTA_DB__; });
beforeEach(() => {
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active', paid_until: null, grace_days: 0 }, { id: OTHER, name: 'עסק דמו 2', status: 'active' }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: EDITOR, role: 'editor', access: 'full' },
      { business_id: BIZ, user_id: VIEWER, role: 'viewer', access: 'full' }, { business_id: BIZ, user_id: CASHIER, role: 'editor', access: 'register' },
      { business_id: BIZ, user_id: LIMITED, role: 'editor', access: 'full', locations: [BIZ] }],
    profiles: [{ id: OWNER }, { id: EDITOR }, { id: VIEWER }, { id: CASHIER }, { id: LIMITED }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  logs.length = 0;
});

const open = async (biz = BIZ, user = OWNER) => (await db.rpc('mail_invoice_inbox_open_as', { p_user: user, p_business: biz })).data as string;
/** a Resend API: the mails by id, each with its attachments (download_url → the bytes) */
function resend(mails: Record<string, { atts?: { filename: string; content_type: string; size?: number; bytes: Uint8Array }[]; text?: string; status?: number; headers?: Record<string, string> }>) {
  const files = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const get = async (p: string) => {
    calls.push(p);
    const m = /^\/emails\/receiving\/([^/?]+)(\/attachments)?/.exec(p);
    const mail = m && mails[decodeURIComponent(m[1])];
    if (!mail) return { status: 404, json: null };
    if (mail.status) return { status: mail.status, json: null };
    if (!m![2]) return { status: 200, json: { subject: 'Gmail Forwarding Confirmation', text: mail.text ?? '', headers: mail.headers ?? null } };
    return { status: 200, json: { has_more: false, data: (mail.atts ?? []).map((a, i) => {
      const url = `https://files.resend.example/${m![1]}/${i}`; files.set(url, a.bytes);
      return { id: `att_${i}`, filename: a.filename, content_type: a.content_type, size: a.size ?? a.bytes.length, content_disposition: 'attachment', download_url: url, expires_at: '2099-01-01T00:00:00Z' };
    }) } };
  };
  const download = async (u: string) => { const b = files.get(u); if (!b) throw new Error('download'); return b; };
  return { get, download, calls };
}
const event = (id: string, to: string[], o: Record<string, unknown> = {}) => ({ type: 'email.received', created_at: '2026-12-01T08:00:00.000Z',
  data: { email_id: id, created_at: '2026-11-30T23:30:00.000Z', from: 'ספק דמו <billing@supplier.example>', to, received_for: [], subject: 'חשבונית מס 1001 — סכום 118.00',
    attachments: [], message_id: '<x@supplier.example>', ...o } });

test('the webhook: an address that is not ours / not active is ignored; a mail is kept with its files, in Israel\'s month', async () => {
  const code = await open();
  const r0 = resend({});
  assert.deepEqual((await receive(event('em_1', ['someone@other.example']), { db, env: ENV, ...r0, until: Date.now() + 30_000 })).body, { ok: true, ignored: 'address' });
  assert.deepEqual((await receive(event('em_1', [`zzzzzzzzzz@${DOMAIN}`]), { db, env: ENV, ...r0, until: Date.now() + 30_000 })).body, { ok: true, businesses: 0 }, 'our domain, no such code');
  assert.equal(tables.mail_invoice_messages?.length ?? 0, 0, 'nothing kept for an unknown code');
  const r = resend({ em_2: { atts: [{ filename: 'חשבונית 1001.pdf', content_type: 'application/pdf', bytes: PDF_A }, { filename: 'logo.png', content_type: 'image/png', bytes: PNG },
    { filename: 'fake.pdf', content_type: 'application/pdf', bytes: HTML }, { filename: 'big.pdf', content_type: 'application/pdf', size: 16 * 1024 * 1024, bytes: PDF_B },
    { filename: 'a.gif', content_type: 'image/gif', bytes: enc('GIF89a') }] } });
  const res = await receive(event('em_2', [`Invoices <${code}@${DOMAIN}>`]), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.equal(res.status, 200);
  const m = tables.mail_invoice_messages.find((x) => x.provider_email_id === 'em_2');
  assert.equal(m.status, 'received'); assert.equal(m.business_id, BIZ); assert.equal(m.files_count, 2);
  const f = tables.mail_invoice_files.filter((x) => x.message_id === m.id);
  assert.deepEqual(f.map((x) => x.content_type).sort(), ['application/pdf', 'image/png'], 'the HTML called a PDF, the 16 MB one and the GIF are not kept');
  assert.ok(f.every((x) => x.month === '2026-12'), '30.11 23:30 UTC is 1.12 in Israel');
  assert.ok(f.every((x) => bucket.has(x.storage_path) && x.storage_path.startsWith(`${BIZ}/2026-12/`)));
  assert.ok(f.every((x) => x.ai_status === 'pending'));
  assert.ok(!r.calls.some((c) => !c.startsWith('/emails/receiving/em_2')), 'only this mail asked of Resend');
});

test('the webhook: a retry is the same mail; the same file in another mail is a pointer ("כפילות"), stored once', async () => {
  const code = await open();
  const r = resend({ em_1: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] }, em_2: { atts: [{ filename: 'a again.pdf', content_type: 'application/pdf', bytes: PDF_A }] } });
  const deps = { db, env: ENV, ...r, until: Date.now() + 30_000 };
  await receive(event('em_1', [`${code}@${DOMAIN}`]), deps);
  await receive(event('em_1', [`${code}@${DOMAIN}`]), deps);
  assert.equal(tables.mail_invoice_messages.length, 1); assert.equal(tables.mail_invoice_files.length, 1); assert.equal(bucket.size, 1);
  await receive(event('em_2', [`${code}@${DOMAIN}`]), deps);
  const m2 = tables.mail_invoice_messages.find((x) => x.provider_email_id === 'em_2');
  assert.equal(tables.mail_invoice_files.length, 1, 'one file'); assert.equal(bucket.size, 1, 'never uploaded twice');
  assert.equal(m2.status, 'received'); assert.equal(m2.reason, 'duplicate'); assert.deepEqual(m2.duplicate_file_ids, [tables.mail_invoice_files[0].id]);
});

test('the webhook: an unfinished mail (download failed) is "failed" for the timer; the timer finishes it with a fresh list (3 tries)', async () => {
  const code = await open();
  const ok = resend({ em_1: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] } });
  const { DownloadError } = await import('../src/lib/server/mail-invoices');
  const broken = { ...ok, download: async () => { throw new DownloadError('download 503', true); } };   // the file host down for now
  const a = await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...broken, until: Date.now() + 30_000 });
  // round 2: the failure is kept — the timer tries again (Resend is not asked to)
  assert.equal(a.status, 200);
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual([m.status, m.reason, m.processing_until], ['failed', 'download', null]);
  const b = await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...ok, until: Date.now() + 30_000 });
  assert.equal(b.status, 200, 'Resend\'s own retry of a failed mail: nothing (the timer\'s)');
  assert.equal(tables.mail_invoice_files?.length ?? 0, 0);
  const before = ok.calls.length;
  const t = await retryMessages(db, { env: ENV, get: ok.get, download: ok.download, until: Date.now() + 30_000 });
  assert.deepEqual([t.done, t.stopped], [1, 0]);
  assert.ok(ok.calls.slice(before).some((c) => c.startsWith('/emails/receiving/em_1/attachments')), 'a fresh list of the attachments (new signed links)');
  // 9700: the claim counted a try (1), and the file it kept is progress — the tries start again (register resets them)
  assert.deepEqual([m.status, m.retry_attempts, tables.mail_invoice_files.length], ['received', 0, 1]);
  assert.deepEqual((await retryMessages(db, { env: ENV, get: ok.get, download: ok.download, until: Date.now() + 30_000 })), { done: 0, stopped: 0 }, 'nothing left');
  // Resend did not answer: failed / provider — and after 3 tries the timer stops (the screen says to send it again)
  const r500 = resend({ em_3: { status: 500 } });
  assert.equal((await receive(event('em_3', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r500, until: Date.now() + 30_000 })).status, 200);
  const m3 = tables.mail_invoice_messages.find((x) => x.provider_email_id === 'em_3');
  assert.deepEqual([m3.status, m3.reason], ['failed', 'provider']);
  for (let i = 0; i < 4; i++) await retryMessages(db, { env: ENV, get: r500.get, download: r500.download, until: Date.now() + 30_000 });
  assert.deepEqual([m3.status, m3.reason, m3.retry_attempts], ['failed', 'provider', 3]);
});

test('the webhook: a mail another call handles right now — 503 (Resend tries again); its lease over — taken over and finished', async () => {
  const code = await open();
  const ok = resend({ em_p: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] } });
  void receive(event('em_p', [`${code}@${DOMAIN}`]), { db, env: ENV, ...ok, download: () => new Promise<Uint8Array>(() => {}), until: Date.now() + 30_000 });
  await new Promise((r) => setTimeout(r, 50));
  const m = tables.mail_invoice_messages[0];
  assert.equal(m.status, 'processing');
  assert.equal((await receive(event('em_p', [`${code}@${DOMAIN}`]), { db, env: ENV, ...ok, until: Date.now() + 30_000 })).status, 503);
  m.processing_until = new Date(Date.now() - 1000).toISOString();   // the first call's function was stopped: its lease ran out
  assert.equal((await receive(event('em_p', [`${code}@${DOMAIN}`]), { db, env: ENV, ...ok, until: Date.now() + 30_000 })).status, 200);
  assert.deepEqual([m.status, tables.mail_invoice_files.length], ['received', 1]);
});

test('the webhook: no new file is started with less than 20 seconds left — "timeout", and the timer goes on from there', async () => {
  const code = await open();
  const r = resend({ em_t: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }, { filename: 'b.pdf', content_type: 'application/pdf', bytes: PDF_B }] } });
  let clock = 1_000_000;
  const download = async (u: string) => { clock += 15_000; return r.download(u); };   // each file takes 15 seconds
  await receive(event('em_t', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, now: () => clock, until: 1_000_000 + 30_000 });
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual([m.status, m.reason, tables.mail_invoice_files.length], ['failed', 'timeout', 1], 'the first file is in; the second was not started');
  await retryMessages(db, { env: ENV, get: r.get, download: r.download, until: Date.now() + 30_000 });
  assert.deepEqual([m.status, tables.mail_invoice_files.length], ['received', 2], 'the same first file again is not a second copy');
  assert.equal(bucket.size, 2);
});

test('the webhook: a forwarded mail with a foreign To — our address only in received_for — is kept', async () => {
  const code = await open();
  const r = resend({ em_f: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] } });
  const res = await receive(event('em_f', ['someone@supplier.example'], { received_for: [`${code}@${DOMAIN}`] }), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.equal(res.status, 200);
  assert.deepEqual([tables.mail_invoice_messages.length, tables.mail_invoice_files.length], [1, 1]);
});

test('the webhook: skipped attachments are counted on the mail; a small inline logo is not a file (counted); a PDF labelled octet-stream is kept', async () => {
  const code = await open();
  const r = resend({ em_s: { atts: [{ filename: 'a.pdf', content_type: 'application/octet-stream', bytes: PDF_A }, { filename: 'page.pdf', content_type: 'application/pdf', bytes: HTML },
    { filename: 'big.pdf', content_type: 'application/pdf', size: 16 * 1024 * 1024, bytes: PDF_B }] } });
  // the logo: inline + content id
  const get = async (p: string) => { const x: any = await r.get(p); if (x.json?.data) x.json.data.push({ id: 'logo', filename: 'logo.png', content_type: 'image/png', size: 10,
    content_disposition: 'inline', content_id: '<logo@supplier.example>', download_url: 'https://files.resend.example/logo' }); return x; };
  await receive(event('em_s', [`${code}@${DOMAIN}`]), { db, env: ENV, get, download: r.download, until: Date.now() + 30_000 });
  const m = tables.mail_invoice_messages[0];
  // round 3: the small inline logo is counted too (HTML "PDF", the 16 MB one, the logo)
  assert.deepEqual([m.status, m.skipped_files, tables.mail_invoice_files.length, tables.mail_invoice_files[0].content_type], ['received', 3, 1, 'application/pdf']);
});

test('the webhook: no usable file → "no_file"; a replaced address no longer receives; a locked business neither', async () => {
  const code = await open();
  const r = resend({ em_1: { atts: [{ filename: 'x.gif', content_type: 'image/gif', bytes: enc('GIF89a') }] }, em_2: { atts: [] } });
  await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.equal(tables.mail_invoice_messages[0].status, 'no_file');
  await db.rpc('mail_invoice_inbox_replace_as', { p_user: OWNER, p_business: BIZ });
  const x = await receive(event('em_2', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.equal(x.status, 200); assert.equal(tables.mail_invoice_messages.length, 1, 'the old address is ignored');
  const fresh = tables.mail_invoice_inboxes.find((i) => i.active).code;
  tables.businesses[0].status = 'locked';
  await receive(event('em_2', [`${fresh}@${DOMAIN}`]), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.equal(tables.mail_invoice_messages.length, 1, 'a locked business receives nothing');
});

test('the webhook: Gmail\'s forwarding confirmation — its code and link on the address, not a mail with files', async () => {
  const code = await open();
  const r = resend({ em_g: { text: `owner@example.test has requested to automatically forward mail to ${code}@${DOMAIN}.\nConfirmation code: 482910375\nhttps://mail-settings.google.com/mail/vf-demo-link`,
    headers: { 'Authentication-Results': 'mx.example.test; dkim=pass header.d=google.com header.s=20230601; spf=pass' } } });
  await receive(event('em_g', [`${code}@${DOMAIN}`], { from: 'Gmail Team <forwarding-noreply@google.com>', subject: '(#482910375) Gmail Forwarding Confirmation' }),
    { db, env: ENV, ...r, until: Date.now() + 30_000 });
  const i = tables.mail_invoice_inboxes.find((x) => x.active);
  assert.equal(i.gmail_confirm_code, '482910375'); assert.equal(i.gmail_confirm_url, 'https://mail-settings.google.com/mail/vf-demo-link');
  assert.equal(i.gmail_confirm_verified, true);
  const m = tables.mail_invoice_messages[0];
  assert.equal(m.status, 'no_file'); assert.equal(m.reason, 'gmail');
});

test('the webhook: a Gmail confirmation not signed by Google — the code only (no link), and the screen shows no link', async () => {
  const code = await open();
  const text = 'Confirmation code: 482910375\nhttps://mail-settings.google.com/mail/vf-demo-link';
  const r = resend({ em_u: { text, headers: { 'authentication-results': 'mx.example.test; dkim=fail header.d=google.com' } }, em_v: { text: 'Confirmation code: 111222333', headers: {} } });
  await receive(event('em_u', [`${code}@${DOMAIN}`], { from: 'forwarding-noreply@google.com' }), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  const i = tables.mail_invoice_inboxes.find((x) => x.active);
  assert.deepEqual([i.gmail_confirm_code, i.gmail_confirm_url, i.gmail_confirm_verified], ['482910375', null, false]);
  const { GET } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const j = await (await GET(asUser(OWNER))).json() as any;
  assert.deepEqual([j.inbox.gmail.code, j.inbox.gmail.url, j.inbox.gmail.verified], ['482910375', null, false]);
  // an unverified confirmation never locks: the next one (unverified too) replaces it
  await receive(event('em_v', [`${code}@${DOMAIN}`], { from: 'forwarding-noreply@google.com' }), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.deepEqual([i.gmail_confirm_code, i.gmail_confirm_verified], ['111222333', false]);
});

test('the webhook: no MAIL_INVOICES_AUTHSERV_ID — a Gmail mail with dkim=pass is still not verified (the code only); a verified one is not replaced by an unverified one', async () => {
  const code = await open();
  const pass = { 'Authentication-Results': 'mx.example.test; dkim=pass header.d=google.com' };
  const r = resend({ em_a: { text: 'Confirmation code: 482910375\nhttps://mail-settings.google.com/mail/vf-demo-link', headers: pass },
    em_b: { text: 'Confirmation code: 482910376\nhttps://mail-settings.google.com/mail/vf-demo-2', headers: pass }, em_c: { text: 'Confirmation code: 999888777', headers: {} } });
  await receive(event('em_a', [`${code}@${DOMAIN}`], { from: 'forwarding-noreply@google.com' }), { db, env: { ...ENV, authservId: null }, ...r, until: Date.now() + 30_000 });
  const i = tables.mail_invoice_inboxes.find((x) => x.active);
  assert.deepEqual([i.gmail_confirm_code, i.gmail_confirm_url, i.gmail_confirm_verified], ['482910375', null, false]);
  // with the setting: verified replaces the unverified one; then an unverified one does not replace it (24 hours)
  await receive(event('em_b', [`${code}@${DOMAIN}`], { from: 'forwarding-noreply@google.com' }), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.deepEqual([i.gmail_confirm_code, i.gmail_confirm_url, i.gmail_confirm_verified], ['482910376', 'https://mail-settings.google.com/mail/vf-demo-2', true]);
  await receive(event('em_c', [`${code}@${DOMAIN}`], { from: 'forwarding-noreply@google.com' }), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  assert.equal(i.gmail_confirm_code, '482910376');
  const { mailEnv } = await import('../src/lib/server/mail-invoices');
  assert.equal(mailEnv({ MAIL_INVOICES_DOMAIN: DOMAIN, RESEND_INBOUND_WEBHOOK_SECRET: ENV.secret, RESEND_API_KEY: 'k', MAIL_INVOICES_AUTHSERV_ID: ' mx.example.test ' })?.authservId, 'mx.example.test');
  assert.equal(mailEnv({ MAIL_INVOICES_DOMAIN: DOMAIN, RESEND_INBOUND_WEBHOOK_SECRET: ENV.secret, RESEND_API_KEY: 'k' })?.authservId, null, 'optional: receiving works, Gmail is never verified');
});

test('the timer: an AI call our timeout stopped is still in the ledger (failed, the estimated cost) — the business cap is not under-counted', async () => {
  await twoFiles();
  // the model never answers; our timeout (the time left — 5 s at the least) aborts the call
  (globalThis as any).__DP_TEST_AI_FETCH__ = (_u: any, init: any) => new Promise((_ok, no) => {
    init?.signal?.addEventListener('abort', () => no(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })));
  });
  const base = Date.now();
  let calls = 0;
  const now = () => (++calls <= 4 ? base : base + 12_000);   // 16 s at the checks, then 4 s left → the 5-second floor
  const r = await runAi(db, { key: 'sk-test-not-real', until: base + 16_000, now, limit: 1 });
  assert.deepEqual(r.runs.map((x) => x.result), ['later']);
  const g = (tables.ai_generations ?? []) as any[];
  assert.equal(g.length, 1);
  assert.deepEqual([g[0].status, g[0].business_id, g[0].actual_cost_usd, g[0].error], ['failed', BIZ, null, 'timeout']);
  assert.ok(Number(g[0].estimated_cost_usd) > 0, 'the estimated cost counts');
});

test('the webhook route: no settings — 503; a bad or old signature — 401; nothing about the mail in the console', async () => {
  const { POST } = await import('../src/app/api/mail-invoices/webhook/route');
  const body = JSON.stringify(event('em_1', [`abcdefghij@${DOMAIN}`]));
  const ts = Math.floor(Date.now() / 1000);
  const sig = (t: number, b = body) => `v1,${createHmac('sha256', SECRET_KEY).update(`msg_1.${t}.${b}`).digest('base64')}`;
  const req = (h: Record<string, string>) => new Request('http://localhost/api/mail-invoices/webhook', { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9', ...h } });
  assert.equal((await POST(req({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': 'v1,AAAA' }))).status, 401);
  assert.equal((await POST(req({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts - 600), 'webhook-signature': sig(ts - 600) }))).status, 401);
  const okRes = await POST(req({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': sig(ts) }));
  assert.equal(okRes.status, 200, 'a valid signature for an address that is not anyone\'s — 200, nothing kept');
  const keep = process.env.RESEND_API_KEY; delete process.env.RESEND_API_KEY;
  assert.equal((await POST(req({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': sig(ts) }))).status, 503);
  process.env.RESEND_API_KEY = keep;
  const all = logs.join('\n');
  for (const secret of ['supplier.example', 'חשבונית', '118.00', 'billing@', ENV.apiKey, ENV.secret, 'abcdefghij']) assert.ok(!all.includes(secret), `the console has no ${secret}`);
});

// ---- the timer ---------------------------------------------------------------------------------------------------------------
const aiAnswer = (o: Record<string, unknown>) => async () => new Response(JSON.stringify({ id: 'msg_t', type: 'message', role: 'assistant', model: 'claude-test',
  content: [{ type: 'text', text: JSON.stringify(o) }], stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 40 } }), { status: 200, headers: { 'content-type': 'application/json' } });
async function twoFiles() {
  const code = await open();
  const r = resend({ em_1: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }, { filename: 'b.pdf', content_type: 'application/pdf', bytes: PDF_B }] } });
  await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  return tables.mail_invoice_files;
}

test('the timer: the AI\'s reading (the scan\'s prompt + sanitizeExtraction) → supplier, date, agorot, currency, our category', async () => {
  const files = await twoFiles();
  (globalThis as any).__DP_TEST_AI_FETCH__ = aiAnswer({ supplierName: 'ניקיון דמו בע"מ', docDate: '2026-11-28', total: 118, category: 'other', currency: 'ILS', mailCategory: 'cleaning', supplierDealer: '123' });
  // a person already set the category of the second file: the AI never writes over it
  await db.rpc('mail_invoice_file_edit_as', { p_user: OWNER, p_business: BIZ, p_file: files[1].id, p_patch: { category: 'private' } });
  const r = await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
  assert.deepEqual(r.runs.map((x) => x.result), ['done', 'done']);
  assert.deepEqual([files[0].supplier, files[0].doc_date, files[0].total_agorot, files[0].currency, files[0].category, files[0].month], ['ניקיון דמו בע"מ', '2026-11-28', 11800, 'ILS', 'cleaning', '2026-11']);
  assert.equal(files[1].category, 'private', 'the person\'s category stays');
  assert.equal(files[1].total_agorot, 11800, 'what the person did not set is filled');
  assert.ok(!('supplier_dealer' in files[0]), 'no dealer number kept');
  assert.equal(tables.ai_generations?.length, 2, 'each reading in the AI ledger');
  assert.deepEqual((await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 })).runs, [], 'nothing left');
  assert.deepEqual(await runAi(db, { key: undefined, until: Date.now() + 30_000 }), { skipped: 'no_key', runs: [] });
});

test('the timer: over the business\'s AI cap → "skipped_quota" (no value); "קריאה מחדש" brings it back', async () => {
  const files = await twoFiles();
  const spent: string[] = [];
  (globalThis as any).__DP_TEST_QUOTA_DB__ = { rpc: async (fn: string, a: any) => { spent.push(`${fn}:${a.p_business ?? ''}`);
    return fn === 'ai_spend_check' ? { data: { allowed: false, reason: 'business_cap', month: '2026-12', hold_id: null, alerts_due: [] }, error: null } : { data: null, error: null }; } };
  try {
    (globalThis as any).__DP_TEST_AI_FETCH__ = async () => { throw new Error('the AI must not be called over the cap'); };
    const r = await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
    assert.deepEqual(r.runs.map((x) => x.result), ['skipped_quota', 'skipped_quota']);
    assert.ok(spent.every((s) => s === `ai_spend_check:${BIZ}` || s.startsWith('ai_spend_release')), 'the cap of this business');
    assert.ok(!spent.some((s) => s.startsWith('reserve_usage')), 'never a person\'s quota (round 2: the business\'s cap only)');
    assert.ok(files.every((f) => f.ai_status === 'skipped_quota' && f.total_agorot === null));
  } finally { delete (globalThis as any).__DP_TEST_QUOTA_DB__; }
  const { POST } = await import('../src/app/api/mail-invoices/route');
  const res = await POST(asUser(OWNER, { action: 'file.reread', id: files[0].id }));
  assert.equal(res.status, 200); assert.equal(files[0].ai_status, 'pending');
});

test('the timer route: only with the cron secret; the S-1 order (the ledger row before the commit) in the server module', async () => {
  const { GET } = await import('../src/app/api/cron/mail-invoices/route');
  assert.equal((await GET(new Request('http://localhost/api/cron/mail-invoices'))).status, 403);
  assert.equal((await GET(new Request('http://localhost/api/cron/mail-invoices', { headers: { authorization: 'Bearer wrong' } }))).status, 403);
  const ok = await GET(new Request('http://localhost/api/cron/mail-invoices', { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } }));
  assert.equal(ok.status, 200);
  const src = readFileSync(path.join(__dirname, '../src/lib/server/mail-invoices.ts'), 'utf8');
  // round 2: the business's cap only (spendGate) — the ledger row before the hold goes; never a person's quota
  assert.ok(src.indexOf('await logGeneration(') > 0 && src.indexOf('await logGeneration(') < src.indexOf('await releaseHold(spend, hold); hold = null;'), 'logGeneration before releaseHold');
  assert.ok(!/reserveUsage|commitUsage/.test(src), 'no personal quota in the mail\'s AI');
});

test('the timer: a claimed file not started is given back (time ran out / the cap could not be checked); the AI call — the time left, no retry', async () => {
  const files = await twoFiles();
  // the cap can not be checked: both given back, their attempts not counted
  (globalThis as any).__DP_TEST_QUOTA_DB__ = { rpc: async () => ({ data: null, error: { code: '08006' } }) };
  try {
    const r = await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
    assert.deepEqual(r.runs.map((x) => x.result), ['later', 'later']);
    assert.deepEqual(files.map((f) => [f.ai_status, f.ai_attempts, f.ai_lease_until]), [['pending', 0, null], ['pending', 0, null]]);
  } finally { delete (globalThis as any).__DP_TEST_QUOTA_DB__; }
  // time for one only: the second is given back
  let clock = 1_000_000;
  const seen: any[] = [];
  (globalThis as any).__DP_TEST_AI_FETCH__ = async (_u: any, init: any) => { seen.push(init); clock += 20_000; return aiAnswer({ supplierName: 'ספק דמו', total: 10 })(); };
  const r = await runAi(db, { key: 'sk-test-not-real', until: 1_000_000 + 30_000, now: () => clock });
  assert.deepEqual(r.runs.map((x) => x.result), ['done', 'later']);
  assert.deepEqual([files[1].ai_status, files[1].ai_attempts, files[1].ai_lease_until], ['pending', 0, null]);
  assert.equal(seen.length, 1, 'one call — no retry');
  const src = readFileSync(path.join(__dirname, '../src/lib/server/mail-invoices.ts'), 'utf8');
  assert.match(src, /readSupplierDocument\(\{[^}]*timeoutMs: left, maxRetries: 0 \}\)/, 'the time left, and no retry (the scan keeps its own)');
  const scan = readFileSync(path.join(__dirname, '../src/app/api/finance/expenses/scan/route.ts'), 'utf8');
  assert.ok(!/timeoutMs|maxRetries/.test(scan), 'the scan route unchanged — its 50 s and 1 retry');
});

test('the timer: a credit note read by the AI is kept as a negative total', async () => {
  const files = await twoFiles();
  (globalThis as any).__DP_TEST_AI_FETCH__ = aiAnswer({ supplierName: 'ספק דמו', docDate: '2026-11-28', total: 118, supplierDocType: 'credit', currency: 'ILS' });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
  assert.deepEqual(files.map((f) => f.total_agorot), [-11800, -11800]);
});

// ---- the screen's route ------------------------------------------------------------------------------------------------
const token = (sub: string) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
function asUser(user: string, body?: unknown, url = 'http://localhost/api/mail-invoices') {
  return new Request(url, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${user.slice(-1)}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
const asIn = async (user: string, biz = BIZ) => { tables.profiles.find((p) => p.id === user)!.current_business_id = biz; (fake as any).opts.businessId = biz; };

test('the screen\'s route: the owner opens the address; an editor edits but never sees the address; a viewer reads; a cashier nothing', async () => {
  const { GET, POST } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  let r = await (await GET(asUser(OWNER))).json() as any;
  assert.deepEqual([r.ready, r.configured, r.inbox, r.canSetup, r.canEdit], [true, true, null, true, true]);
  const opened = await (await POST(asUser(OWNER, { action: 'inbox.open' }))).json() as any;
  assert.match(opened.inbox.address, new RegExp(`^[a-z0-9]{10}@${DOMAIN.replace(/\./g, '\\.')}$`));
  assert.equal((await (await POST(asUser(OWNER, { action: 'inbox.open' }))).json() as any).inbox.address, opened.inbox.address, 'open twice — the same address');
  const files = await (async () => { const code = opened.inbox.address.split('@')[0]; const rr = resend({ em_1: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] } });
    await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...rr, until: Date.now() + 30_000 }); return tables.mail_invoice_files; })();
  r = await (await GET(asUser(EDITOR))).json() as any;
  assert.deepEqual([r.inbox, r.canSetup, r.canEdit], [null, false, true], 'an editor never sees the address');
  assert.equal(r.summaries[0].month, '2026-12'); assert.equal(r.summaries[0].count, 1);
  assert.equal((await POST(asUser(EDITOR, { action: 'inbox.replace' }))).status, 403);
  const e = await POST(asUser(EDITOR, { action: 'file.edit', id: files[0].id, category: 'equipment', supplier: 'ציוד דמו', docDate: '2026-11-20', total: '1,234.50', currency: 'ils' }));
  assert.equal(e.status, 200);
  assert.deepEqual([files[0].category, files[0].supplier, files[0].doc_date, files[0].total_agorot, files[0].currency, files[0].month], ['equipment', 'ציוד דמו', '2026-11-20', 123450, 'ILS', '2026-11']);
  assert.deepEqual(files[0].edited_fields, CONFIRMED(), 'saved = checked');
  assert.equal((await POST(asUser(EDITOR, { action: 'file.edit', id: files[0].id, category: '', supplier: '', docDate: '', total: '12.345', currency: 'ILS' }))).status, 400);
  assert.equal((await POST(asUser(EDITOR, { action: 'file.hide', id: files[0].id, hidden: true }))).status, 200);
  assert.equal(files[0].hidden, true);
  r = await (await GET(asUser(VIEWER, undefined, 'http://localhost/api/mail-invoices?month=2026-11'))).json() as any;
  assert.equal(r.files.length, 1, 'a viewer reads the month');
  assert.equal((await POST(asUser(VIEWER, { action: 'file.edit', id: files[0].id, category: 'other', supplier: '', docDate: '', total: '', currency: 'ILS' }))).status, 403);
  const link = await POST(asUser(VIEWER, { action: 'file.open', id: files[0].id }));
  assert.equal(link.status, 200); assert.match(((await link.json()) as any).url, /token=/);
  assert.equal((await GET(asUser(CASHIER))).status, 403, 'a cashier — nothing');
  assert.equal((await GET(asUser(LIMITED))).status, 403, 'a member limited to locations — nothing');
  assert.deepEqual(await (await GET(asUser(VIEWER, undefined, 'http://localhost/api/mail-invoices?who=1'))).json(), { ready: true, role: 'read' });
  assert.deepEqual(await (await GET(asUser(EDITOR, undefined, 'http://localhost/api/mail-invoices?who=1'))).json(), { ready: true, role: 'write' });
  assert.equal((await GET(asUser(CASHIER, undefined, 'http://localhost/api/mail-invoices?who=1'))).status, 403);
  // another business's file is not there
  assert.equal((await POST(asUser(EDITOR, { action: 'file.open', id: 'c0000000-0000-4000-8000-000000000099' }))).status, 404);
});

test('2.171.0 — inbox.mailed: only a mail (not Gmail\'s confirmation) to the ACTIVE address; false again after "כתובת חדשה"', async () => {
  const { GET, POST } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const mailed = async () => ((await (await GET(asUser(OWNER))).json()) as any).inbox.mailed;
  const opened = await (await POST(asUser(OWNER, { action: 'inbox.open' }))).json() as any;
  assert.equal(opened.inbox.mailed, false, 'a new address — nothing arrived');
  const code = opened.inbox.address.split('@')[0];
  // Gmail's confirmation is not "connected"
  const g = resend({ em_g: { text: 'Confirmation code: 482910375', headers: {} } });
  await receive(event('em_g', [`${code}@${DOMAIN}`], { from: 'forwarding-noreply@google.com' }), { db, env: ENV, ...g, until: Date.now() + 30_000 });
  assert.equal(tables.mail_invoice_messages[0].reason, 'gmail');
  assert.equal(await mailed(), false, 'Gmail\'s confirmation alone');
  // a mail of another business (same fake tables) does not count
  tables.mail_invoice_messages.push({ ...tables.mail_invoice_messages[0], id: 'c0000000-0000-4000-8000-0000000000f1', business_id: OTHER, reason: null, status: 'received' });
  assert.equal(await mailed(), false, 'another business\'s mail');
  // a mail with no file (reason null) — the forwarding works: connected, even without a Gmail confirmation on the inbox
  tables.mail_invoice_inboxes.forEach((i) => Object.assign(i, { gmail_confirm_code: null, gmail_confirm_url: null, gmail_confirm_verified: null, gmail_confirm_at: null }));
  const r = resend({ em_n: {} });
  await receive(event('em_n', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  const j = ((await (await GET(asUser(OWNER))).json()) as any).inbox;
  assert.deepEqual([j.mailed, j.gmail], [true, null], 'connected without Gmail\'s confirmation');
  // a new address: the old mails are of the old address — not connected until a mail reaches the new one
  const replaced = await (await POST(asUser(OWNER, { action: 'inbox.replace' }))).json() as any;
  assert.notEqual(replaced.inbox.address, opened.inbox.address);
  assert.equal(replaced.inbox.mailed, false, 'the POST answer after a replace');
  assert.equal(await mailed(), false, 'GET after a replace');
  const code2 = replaced.inbox.address.split('@')[0];
  const r2 = resend({ em_2: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] } });
  await receive(event('em_2', [`${code2}@${DOMAIN}`]), { db, env: ENV, ...r2, until: Date.now() + 30_000 });
  assert.equal(await mailed(), true, 'a mail to the new address');
});

test('the ZIP route: the month\'s folders in Hebrew + סיכום.csv; one folder; an empty month 404', async () => {
  const { GET: ZIP } = await import('../src/app/api/mail-invoices/zip/route');
  await asIn(OWNER);
  const code = await open();
  const r = resend({ em_1: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }, { filename: 'b.png', content_type: 'image/png', bytes: PNG }] } });
  await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r, until: Date.now() + 30_000 });
  const [a, b] = tables.mail_invoice_files;
  await db.rpc('mail_invoice_file_edit_as', { p_user: OWNER, p_business: BIZ, p_file: a.id, p_patch: { category: 'cleaning', supplier: 'ניקיון דמו', doc_date: '2026-12-03', total_agorot: 11800 } });
  const res = await ZIP(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices/zip?month=2026-12'));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') ?? '', /filename\*=UTF-8''/);
  const zip = await JSZip.loadAsync(new Uint8Array(await res.arrayBuffer()));
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
  assert.deepEqual(names, [`ללא קטגוריה/${today} ללא ספק.png`, 'ניקיון/2026-12-03 ניקיון דמו.pdf', 'סיכום.csv'].sort());
  assert.equal(await zip.file('ניקיון/2026-12-03 ניקיון דמו.pdf')!.async('string'), '%PDF-1.4 demo invoice A');
  const csv = await zip.file('סיכום.csv')!.async('string');
  assert.ok(csv.startsWith('\uFEFF') && csv.includes('"118.00"'));
  const one = await ZIP(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices/zip?month=2026-12&category=cleaning'));
  const z1 = await JSZip.loadAsync(new Uint8Array(await one.arrayBuffer()));
  assert.deepEqual(Object.keys(z1.files).filter((n) => !z1.files[n].dir).sort(), ['ניקיון/2026-12-03 ניקיון דמו.pdf', 'סיכום.csv'].sort());
  assert.equal((await ZIP(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices/zip?month=2026-05'))).status, 404);
  assert.equal((await ZIP(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices/zip?month=bad'))).status, 400);
  assert.equal((await ZIP(asUser(CASHIER, undefined, 'http://localhost/api/mail-invoices/zip?month=2026-12'))).status, 403);
  // round 2 (the blocker): the ZIP asks the database's mail_invoice_role as the screen's route — a member limited to locations: 403
  assert.equal((await ZIP(asUser(LIMITED, undefined, 'http://localhost/api/mail-invoices/zip?month=2026-12'))).status, 403);
  assert.equal((await ZIP(asUser(VIEWER, undefined, 'http://localhost/api/mail-invoices/zip?month=2026-12'))).status, 200, 'a reader downloads');
  void b;
});

test('not the money\'s area: the routes work for a business without the money set up, and never ask financeCaller', async () => {
  // a business that never set up the money (no finance_settings, no finance table of any kind in this database)
  assert.ok(!Object.keys(tables).some((k) => k.startsWith('finance_') && k !== 'finance_access_grants'));
  const { GET, POST } = await import('../src/app/api/mail-invoices/route');
  const { GET: ZIP } = await import('../src/app/api/mail-invoices/zip/route');
  await asIn(OWNER);
  const r = await GET(asUser(OWNER));
  assert.equal(r.status, 200);
  assert.equal((await POST(asUser(OWNER, { action: 'inbox.open' }))).status, 200);
  assert.equal((await ZIP(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices/zip?month=2026-05'))).status, 404, 'asked, and an empty month — not refused');
  for (const f of ['src/app/api/mail-invoices/route.ts', 'src/app/api/mail-invoices/zip/route.ts', 'src/lib/server/mail-invoices.ts']) {
    const imports = readFileSync(path.join(__dirname, '..', f), 'utf8').split('\n').filter((l) => l.startsWith('import ')).join('\n');
    assert.ok(!/financeCaller|server\/finance'|'\.\/finance'/.test(imports), f);
  }
});

test('the edit sends the five values as the form shows them + confirm; a credit note typed by a person; a date of another month moves the file', async () => {
  const { POST } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const files = await twoFiles();
  const seen: any[] = [];
  const rpc = db.rpc.bind(db);
  db.rpc = (fn: string, a: any) => { if (fn === 'mail_invoice_file_edit_as') seen.push(a.p_patch); return rpc(fn, a); };
  try {
    const res = await POST(asUser(OWNER, { action: 'file.edit', id: files[0].id, category: 'other', supplier: 'ספק דמו', docDate: '2026-10-05', total: '-50', currency: 'ILS' }));
    assert.equal(res.status, 200);
    assert.deepEqual(seen[0], { category: 'other', supplier: 'ספק דמו', doc_date: '2026-10-05', total_agorot: -5000, currency: 'ILS', confirm: true });
    const j = await res.json() as any;
    assert.deepEqual([j.file.month, j.file.totalAgorot], ['2026-10', -5000], 'the screen gets the new month (and takes the file out of the month shown)');
  } finally { db.rpc = rpc; }
});

test('"קריאה מחדש" of a file the AI can not read (HEIC) — refused with what to do', async () => {
  const { POST } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const files = await twoFiles();
  Object.assign(files[0], { content_type: 'image/heic', ai_status: 'failed' });
  const res = await POST(asUser(OWNER, { action: 'file.reread', id: files[0].id }));
  assert.equal(res.status, 409);
  assert.match(String(((await res.json()) as any).message), /למלא ביד/);
  assert.equal(files[0].ai_status, 'failed');
});

test('the summary: months with only hidden / no-file / failed mails are listed (mail_invoice_summary_as)', async () => {
  const { GET } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const files = await twoFiles();
  for (const f of files) { f.hidden = true; }
  const code = tables.mail_invoice_inboxes[0].code;
  await receive(event('em_n', [`${code}@${DOMAIN}`], { created_at: '2026-09-15T08:00:00.000Z' }), { db, env: ENV, ...resend({ em_n: { atts: [] } }), until: Date.now() + 30_000 });
  const j = await (await GET(asUser(VIEWER))).json() as any;
  assert.deepEqual(j.summaries.map((s: any) => [s.month, s.count, s.hidden, s.noFile]), [['2026-12', 0, 2, 0], ['2026-09', 0, 0, 1]]);
});

test('before the migration: the screen says what to run; the webhook and the timer do nothing', async () => {
  fake.mailInvoices9600 = false;
  const { GET } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const res = await GET(asUser(OWNER));
  const j = await res.json() as any;
  assert.equal(res.status, 404); assert.equal(j.code, 'not_ready'); assert.match(String(j.message ?? ''), /20261228009600/);
  assert.deepEqual((await receive(event('em_1', [`abcdefghij@${DOMAIN}`]), { db, env: ENV, ...resend({}), until: Date.now() + 30_000 })).body, { ok: true, ignored: 'not_ready' });
  assert.deepEqual(await runAi(db, { key: 'sk-test', until: Date.now() + 30_000 }), { skipped: 'migration', runs: [] });
});

test('a retry never downloads again what the mail already kept (by Resend\'s attachment id; before that column — by name and size)', async () => {
  for (const withColumn of [true, false]) {
    tables.mail_invoice_files = []; tables.mail_invoice_messages = [];
    const code = await open();
    const r = resend({ em_r: { atts: Array.from({ length: 5 }, (_, i) => ({ filename: `${i}.pdf`, content_type: 'application/pdf', bytes: enc(`%PDF-1.4 r${i}`) })) } });
    const got: string[] = [];
    let clock = 1_000_000;
    const download = async (u: string) => { got.push(u); clock += 5_000; return r.download(u); };
    const rpc = db.rpc.bind(db);
    // the database before provider_attachment_id: file_register refuses the argument (PGRST202) — the server registers without it
    const dbx = withColumn ? db : { ...db, from: db.from.bind(db), storage: db.storage,
      rpc: (fn: string, a: any) => (fn === 'mail_invoice_file_register' && 'p_provider_attachment_id' in a ? Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'x' } }) : rpc(fn, a)) };
    await receive(event('em_r', [`${code}@${DOMAIN}`]), { db: dbx, env: ENV, get: r.get, download, now: () => clock, until: 1_000_000 + 30_000 });
    assert.equal(tables.mail_invoice_files.length, 3, 'three in the time');
    assert.deepEqual(tables.mail_invoice_files.map((f: any) => f.provider_attachment_id), withColumn ? ['att_0', 'att_1', 'att_2'] : [null, null, null]);
    got.length = 0;
    await retryMessages(dbx as any, { env: ENV, get: r.get, download, now: () => clock, until: clock + 32_000 });
    assert.deepEqual(got.map((u) => u.split('/').pop()), ['3', '4'], `only the two not kept (${withColumn ? 'by id' : 'by name and size'})`);
    assert.deepEqual([tables.mail_invoice_messages[0].status, tables.mail_invoice_files.length], ['received', 5]);
  }
});

// ---- the pilot (27.12.2026): Gmail's code never saved; confirmations counted as "no file"; unread files ---------------------
const GMAIL_EN = (code: string, addr: string) => `sagit.demo@example.test has requested to automatically forward mail to your email
address ${addr}.
Confirmation code: ${code}

To allow sagit.demo@example.test to automatically forward mail to your address,
please click the link below to confirm the request:

https://mail-settings.google.com/mail/vf-%5BANGjdJ8demo%5D-demo

If you click the link and it appears to be broken, please copy and paste it
into a new browser window. If you aren't able to access the link, you can send
the confirmation code ${code} to sagit.demo@example.test.`;
const GMAIL_HE = (code: string, addr: string) => `sagit.demo@example.test ביקש/ה להעביר באופן אוטומטי דואר לכתובת האימייל שלך ${addr}.
קוד אישור: ${code}

כדי לאפשר ל-sagit.demo@example.test להעביר באופן אוטומטי דואר לכתובת שלך, יש ללחוץ על הקישור הבא לאישור הבקשה:
https://mail-settings.google.com/mail/vf-%5BANGjdJ8demo%5D-he`;
const gmailEvent = (id: string, code: string, subject = '(Gmail Forwarding Confirmation - Receive Mail from sagit.demo@example.test)') =>
  event(id, [`${code}@${DOMAIN}`], { from: 'Gmail Team <forwarding-noreply@google.com>', subject });

test('Gmail\'s confirmation (the pilot): the code from the text, the HTML, a wrapped payload, the headers\' subject, or the raw message', async () => {
  const code = await open();
  const addr = `${code}@${DOMAIN}`;
  const html = `<div dir="rtl"><p>${GMAIL_HE('222333444', addr).replace(/\n/g, '<br>')}</p></div>`;
  const raw = `Subject: =?UTF-8?Q?Gmail_Forwarding_Confirmation?=\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n`
    + 'Confirmation code: 55566=\r\n6777\r\nhttps://mail-settings.google.com/mail/vf-%5BANGjdJ8demo%5D-raw\r\n';
  const cases: [string, any, string][] = [
    ['text', { subject: null, text: GMAIL_EN('111222333', addr), html: null, headers: {} }, '111222333'],
    ['html only (Hebrew)', { subject: null, text: null, html, headers: {} }, '222333444'],
    ['wrapped in data', { object: 'email', data: { text: GMAIL_EN('333444555', addr), html: null, headers: {} } }, '333444555'],
    ['the subject in the headers', { text: '', html: '', headers: { Subject: '(#444555666) Gmail Forwarding Confirmation - Receive Mail from x' } }, '444555666'],
    ['the raw message only (quoted-printable)', { text: null, html: null, headers: null, raw: { download_url: 'https://files.resend.example/raw/1', expires_at: '2099-01-01T00:00:00Z' } }, '555666777'],
  ];
  for (const [what, json, want] of cases) {
    tables.mail_invoice_inboxes.forEach((i) => Object.assign(i, { gmail_confirm_code: null, gmail_confirm_url: null, gmail_confirm_verified: null, gmail_confirm_at: null }));
    const id = `em_${want}`;
    const get = async (p: string) => (p.startsWith(`/emails/receiving/${id}`) ? { status: 200, json } : { status: 404, json: null });
    const download = async (u: string) => { if (u !== 'https://files.resend.example/raw/1') throw new Error('download'); return enc(raw); };
    logs.length = 0;
    await receive(gmailEvent(id, code), { db, env: ENV, get, download, until: Date.now() + 30_000 });
    const i = tables.mail_invoice_inboxes.find((x) => x.active);
    assert.equal(i.gmail_confirm_code, want, what);
    // the diagnostic line: keys and lengths only — never the code, the address or any text
    const line = logs.find((l) => l.includes('gmail payload'));
    assert.ok(line && /keys=/.test(line) && (/digits=yes/.test(line) || /\(raw\)/.test(line)) && /code=found/.test(line), `${what}: ${line}`);
    assert.ok(!logs.join('\n').includes(want) && !logs.join('\n').includes(code) && !logs.join('\n').includes('sagit'), `${what}: no value in the log`);
  }
});

test('Gmail\'s confirmations are not "mails without a file": not on the month\'s list, not in the month\'s count, no month of their own', async () => {
  const { GET } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const code = await open();
  const get = async () => ({ status: 200, json: { text: GMAIL_EN('111222333', `${code}@${DOMAIN}`), headers: {} } });
  await receive(gmailEvent('em_g1', code), { db, env: ENV, get, download: async () => enc(''), until: Date.now() + 30_000 });
  await receive(gmailEvent('em_g2', code), { db, env: ENV, get, download: async () => enc(''), until: Date.now() + 30_000 });
  // one real mail without a file, the same month
  await receive(event('em_n', [`${code}@${DOMAIN}`]), { db, env: ENV, ...resend({ em_n: { atts: [] } }), until: Date.now() + 30_000 });
  const j = await (await GET(asUser(OWNER))).json() as any;
  assert.deepEqual(j.summaries.map((s: any) => [s.month, s.noFile]), [['2026-12', 1]], 'the two confirmations are not counted');
  const m = await (await GET(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices?month=2026-12'))).json() as any;
  assert.deepEqual(m.messages.map((x: any) => x.reason), [null], 'only the real one on the list');
  // a month that had only Gmail's confirmations — no month at all
  tables.mail_invoice_messages = tables.mail_invoice_messages.filter((x: any) => x.reason === 'gmail');
  const j2 = await (await GET(asUser(OWNER))).json() as any;
  assert.deepEqual(j2.summaries, []);
});

test('files not read yet: counted per month ("בקריאה…"), with no amount; after the reading they move to their document\'s month', async () => {
  const { GET } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const files = await twoFiles();
  let j = await (await GET(asUser(OWNER))).json() as any;
  assert.deepEqual(j.summaries.map((s: any) => [s.month, s.count, s.pending, s.totalAgorot]), [['2026-12', 2, 2, 0]]);
  (globalThis as any).__DP_TEST_AI_FETCH__ = aiAnswer({ supplierName: 'גז דמו', docDate: '2026-06-15', total: 523.18, category: 'other', currency: 'ILS', mailCategory: 'utilities' });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
  assert.deepEqual(files.map((f) => [f.month, f.category, f.total_agorot]), [['2026-06', 'utilities', 52318], ['2026-06', 'utilities', 52318]], 'a gas bill — "חשבונות שוטפים" (2.162.0), its month');
  j = await (await GET(asUser(OWNER))).json() as any;
  assert.deepEqual(j.summaries.map((s: any) => [s.month, s.count, s.pending ?? 0]), [['2026-06', 2, 0]]);
});

test('decodeMime (review of 2.161.1): base64 parts line by line, quoted-printable, HTML; linear on a hostile message; capped', () => {
  const b64 = Buffer.from('קוד אישור: 987654321\n', 'utf8').toString('base64');
  const msg = ['Subject: x', 'Content-Type: multipart/alternative; boundary="b"', '', '--b', 'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '', b64.slice(0, 20), b64.slice(20), '', '--b', 'Content-Type: text/html',
    'Content-Transfer-Encoding: quoted-printable', '', '<p>Confirmation code: 12345=', '6789</p>', '--b--'].join('\r\n');
  const out = decodeMime(msg);
  assert.match(out, /קוד אישור: 987654321/);
  assert.match(out, /Confirmation code: 123456789/);
  assert.doesNotMatch(out, /<p>/, 'the HTML part stripped');
  // hostile: a base64 header, then 1MB on one line (no newline) — returns quickly
  const hostile = 'Content-Transfer-Encoding: base64\n' + 'a '.repeat(500_000);
  let t = performance.now();
  decodeMime(hostile);
  assert.ok(performance.now() - t < 500, 'a 1MB line after a base64 header');
  // unclosed tags that are really read (under the cap, in an HTML body): each kind alone fills ~200KB — under 200ms
  for (const unit of ['<a href="x"', '<a ', '<style', '<a href="', '<x' + ' '.repeat(1990) + '>']) {
    const body = '<b>' + unit.repeat(Math.floor((MAIL_TEXT_MAX - 10) / unit.length));
    assert.ok(body.length <= MAIL_TEXT_MAX);
    t = performance.now();
    decodeMime(`Content-Type: text/html\r\n\r\n${body}`);
    decodeMime(body);
    assert.ok(performance.now() - t < 400, `${JSON.stringify(unit.slice(0, 12))}: ${Math.round(performance.now() - t)} ms for two reads`);
  }
  // the combined one of the first review: 20,000 base64 headers, then unclosed tags (cut at the cap — still under 400ms)
  const combined = 'Content-Transfer-Encoding: base64\n\n'.repeat(20_000) + '<a href="x'.repeat(20_000) + '<style'.repeat(20_000);
  t = performance.now();
  decodeMime(combined);
  decodeMime(combined.slice(combined.length - MAIL_TEXT_MAX)); // and its tail alone — only tags, all read
  assert.ok(performance.now() - t < 400, `combined: ${Math.round(performance.now() - t)} ms`);
  // the text around tags is kept, a link's href too; <style> left out
  assert.equal(decodeMime('Content-Type: text/html\n\n<style>p{}</style><p>קוד אישור: <b>123456789</b></p><a class="x" href="https://mail-settings.google.com/mail/vf-1">x</a> a < b').replace(/\s+/g, ' ').trim(),
    'קוד אישור: 123456789 https://mail-settings.google.com/mail/vf-1 x a < b');
  // header lines give no digits (only the Subject is kept, last); the body's code first
  const withHeaders = 'X-Error-Code: 555555555\r\nReceived: from 10.0.0.1 id 666666666\r\nSubject: =?UTF-8?B?' + Buffer.from('(#444444444) אישור', 'utf8').toString('base64') + '?=\r\n\r\nConfirmation code: 123456789\r\n';
  const d = decodeMime(withHeaders);
  assert.doesNotMatch(d, /555555555|666666666/);
  assert.ok(d.indexOf('123456789') < d.indexOf('444444444'), 'the body before the subject');
  assert.match(d, /\(#444444444\) אישור/);
  // quoted-printable bytes are UTF-8: Hebrew, and in the subject's Q words
  const qpHe = [...Buffer.from('קוד אישור: 123456789', 'utf8')].map((x) => (x > 126 ? `=${x.toString(16).toUpperCase()}` : String.fromCharCode(x))).join('');
  assert.match(decodeMime(`Content-Transfer-Encoding: quoted-printable\r\n\r\n${qpHe.slice(0, 20)}=\r\n${qpHe.slice(20)}\r\n`), /קוד אישור: 123456789/);
  assert.match(decodeMime(`Subject: =?UTF-8?Q?${qpHe.replace(/ /g, '_')}?=\r\n\r\n`), /קוד אישור: 123456789/);
  // only the first MAIL_TEXT_MAX characters are read
  assert.equal(decodeMime('x'.repeat(MAIL_TEXT_MAX) + ' Confirmation code: 111222333').includes('111222333'), false);
});

test('editing a file "בקריאה…" (final review): only what the person filled, no confirm — the AI fills the rest as "הערכה"; nothing blanked', async () => {
  const { POST } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const files = await twoFiles();
  const [a, b] = files;
  const blank = { category: '', supplier: '', docDate: '', total: '', currency: 'ILS' };
  // (1) the form opened on a pending file; the person typed only the supplier
  let res = await POST(asUser(OWNER, { action: 'file.edit', id: a.id, ...blank, supplier: 'גז דמו', fields: ['supplier'] }));
  assert.equal(res.status, 200);
  assert.deepEqual([a.supplier, a.category, a.doc_date, a.total_agorot, a.month, a.ai_status], ['גז דמו', null, null, null, '2026-12', 'pending'], 'stays in the month received, unread');
  assert.deepEqual(a.edited_fields, ['supplier'], 'only the supplier is locked');
  // (2) the form opened on the other file while it was pending; the AI reads both before the person saves
  (globalThis as any).__DP_TEST_AI_FETCH__ = aiAnswer({ supplierName: 'אמישראגז דמו', docDate: '2026-06-15', total: 523.18, category: 'other', currency: 'ILS', mailCategory: 'utilities' });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
  assert.deepEqual([a.supplier, a.category, a.doc_date, a.total_agorot, a.month], ['גז דמו', 'utilities', '2026-06-15', 52318, '2026-06'], 'the AI filled the rest, never the supplier');
  const { isEstimate, toMailFile } = await import('../src/features/mail-invoices/mail-invoices');
  assert.equal(isEstimate(toMailFile(a)), true, 'the AI\'s values — still "הערכה"');
  // the form of b still shows blanks (opened before the reading); the person changes only the category
  res = await POST(asUser(OWNER, { action: 'file.edit', id: b.id, ...blank, category: 'business', fields: ['category'] }));
  assert.equal(res.status, 200);
  assert.deepEqual([b.category, b.supplier, b.doc_date, b.total_agorot, b.month], ['business', 'אמישראגז דמו', '2026-06-15', 52318, '2026-06'], 'the AI\'s values are not blanked');
  assert.deepEqual(b.edited_fields, ['category']);
  // a list that is not ours, or empty — refused; a file read and saved from its form — all five + confirm, as before
  for (const fields of [['hidden'], ['supplier', 'supplier'], [], 'supplier']) {
    assert.equal((await POST(asUser(OWNER, { action: 'file.edit', id: b.id, ...blank, fields }))).status, 400, JSON.stringify(fields));
  }
  assert.equal((await POST(asUser(OWNER, { action: 'file.edit', id: b.id, category: 'business', supplier: 'אמישראגז דמו', docDate: '2026-06-15', total: '523.18', currency: 'ILS' }))).status, 200);
  assert.deepEqual(b.edited_fields, CONFIRMED());
  assert.equal(isEstimate(toMailFile(b)), false);
});


// ---- 2.162.0: old invoices — Gmail's "העבר כקובץ מצורף" (one mail, the selected mails attached as .eml) --------------------------
const emlBytes = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

test('a bulk forward: each forwarded mail opened, its invoices kept one by one (Hebrew names); one the archive had — not kept or read again', async () => {
  const { GET } = await import('../src/app/api/mail-invoices/route');
  await asIn(OWNER);
  const code = await open();
  const r0 = resend({ em_0: { atts: [{ filename: 'b.pdf', content_type: 'application/pdf', bytes: PDF_B }] } });
  await receive(event('em_0', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r0, until: Date.now() + 30_000 });
  const fileB = tables.mail_invoice_files[0];
  const he = encodeURIComponent('חשבונית חשמל.pdf');
  const r = resend({ em_b: { atts: [
    { filename: 'חשבונית חשמל.eml', content_type: 'message/rfc822', bytes: emlBytes(message('חשבונית חשמל', [{ type: 'text/plain', text: 'מצורפת' },
      { type: 'application/pdf', disposition: `attachment; filename*=UTF-8''${he}`, bytes: PDF('electric') }, { type: 'image/png', disposition: 'inline', cid: 'logo', bytes: PNG }])) },
    { filename: 'again.eml', content_type: 'message/rfc822', bytes: emlBytes(message('again', [{ type: 'application/pdf', disposition: 'attachment; filename="b.pdf"', bytes: PDF_B }])) },
    { filename: 'text.eml', content_type: 'message/rfc822', bytes: emlBytes(message('text only', [{ type: 'text/plain', text: 'no invoice' }])) },
    { filename: 'water.eml', content_type: 'application/octet-stream', bytes: emlBytes(message('water', [{ type: 'application/pdf', disposition: 'attachment; filename="w1.pdf"', bytes: PDF('water 1') },
      { type: 'image/jpeg', disposition: 'attachment; filename="w2.jpg"', bytes: JPG }])) },
  ] } });
  const maxes: (number | undefined)[] = [];
  const download = async (u: string, max?: number) => { maxes.push(max); return r.download(u); };
  logs.length = 0;
  const res = await receive(event('em_b', [`${code}@${DOMAIN}`], { subject: 'Fwd: 4 חשבוניות' }), { db, env: ENV, get: r.get, download, until: Date.now() + 30_000 });
  assert.equal(res.status, 200);
  const m = tables.mail_invoice_messages.find((x) => x.provider_email_id === 'em_b');
  const mine = tables.mail_invoice_files.filter((f) => f.message_id === m.id);
  assert.deepEqual(mine.map((f) => [f.provider_attachment_id, f.filename, f.content_type]),
    [['att_0#0', 'חשבונית חשמל.pdf', 'application/pdf'], ['att_3#0', 'w1.pdf', 'application/pdf'], ['att_3#1', 'w2.jpg', 'image/jpeg']]);
  assert.deepEqual([m.status, m.skipped_files, m.duplicate_file_ids], ['received', 0, [fileB.id]], 'a small inline logo of a forwarded mail is not "not kept"');
  assert.equal(tables.mail_invoice_files.length, 4, 'b.pdf once'); assert.equal(bucket.size, 4, 'never uploaded twice');
  assert.ok(mine.every((f) => f.ai_status === 'pending' && f.month === '2026-12'), 'the month received until read');
  assert.deepEqual(maxes, [EML_MAX_BYTES, EML_MAX_BYTES, EML_MAX_BYTES, EML_MAX_BYTES], 'each .eml downloaded with its own size cap');
  // every forwarded mail is a step of the cursor (the text-only one too); its files — the ones kept new
  assert.ok(logs.some((l) => /3 stored, 1 duplicate\(s\), 0 skipped, 4 forwarded mail\(s\) with 3 file\(s\)/.test(l)), logs.join(' | '));
  assert.deepEqual([m.bulk_done, m.bulk_files, m.bulk_duplicates], [4, 3, 1], 'the cursor and its counts — the mail\'s columns (9700)');
  assert.ok(!logs.join('\n').match(/חשמל|w1\.pdf|water|Fwd/), 'no name or subject in the log');
  // the month: "הועברו 3 חשבוניות מ-4 מיילים · עוד אחת כבר בארכיון או נמחקה בעבר" — from the columns
  const j = await (await GET(asUser(OWNER, undefined, 'http://localhost/api/mail-invoices?month=2026-12'))).json() as any;
  const row = j.messages.find((x: any) => x.id === m.id);
  assert.deepEqual(row.bulk, { mails: 4, files: 3, duplicates: 1 });
  const { bulkNote } = await import('../src/features/mail-invoices/mail-invoices');
  assert.equal(bulkNote(row.bulk), 'הועברו 3 חשבוניות מ-4 מיילים · עוד אחת כבר בארכיון או נמחקה בעבר');
  // Resend tries the same event again: nothing new, nothing counted twice
  await receive(event('em_b', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, until: Date.now() + 30_000 });
  assert.equal(tables.mail_invoice_files.length, 4);
  assert.deepEqual([m.bulk_done, m.bulk_files, m.bulk_duplicates], [4, 3, 1]);
});

test('a bulk forward that runs out of time: the timer goes on from the cursor (bulk_done) — none downloaded or kept twice', async () => {
  const code = await open();
  const atts = ['X', 'Y', 'Z', 'W'].map((n) => ({ filename: `${n}.eml`, content_type: 'message/rfc822',
    bytes: emlBytes(message(n, [{ type: 'application/pdf', disposition: `attachment; filename="${n}.pdf"`, bytes: PDF(`invoice ${n}`) }])) }));
  const r = resend({ em_t: { atts } });
  let t = 1_000_000;
  const got: string[] = [];
  const download = async (u: string) => { got.push(u.split('/').pop()!); t += 15_000; return r.download(u); };
  await receive(event('em_t', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, now: () => t, until: t + 50_000 });
  const m = tables.mail_invoice_messages.find((x) => x.provider_email_id === 'em_t');
  assert.deepEqual([m.status, m.reason], ['failed', 'timeout']);
  assert.deepEqual(tables.mail_invoice_files.map((f) => f.provider_attachment_id), ['att_0#0', 'att_1#0']);
  assert.deepEqual(got, ['0', '1', '2']);
  // Z was downloaded but its file not kept (the time): the cursor is after Y — X and Y finished, their counts in
  assert.deepEqual([m.bulk_done, m.bulk_files, m.bulk_duplicates], [2, 2, 0]);
  got.length = 0;
  const done = await retryMessages(db, { env: ENV, get: r.get, download, now: () => t, until: t + 200_000 });
  assert.deepEqual(done, { done: 1, stopped: 0 });
  assert.deepEqual(got, ['2', '3'], 'X and Y are finished (the cursor) — not downloaded again');
  assert.deepEqual(tables.mail_invoice_files.map((f) => f.provider_attachment_id), ['att_0#0', 'att_1#0', 'att_2#0', 'att_3#0']);
  assert.equal(m.status, 'received');
  assert.deepEqual([m.bulk_done, m.bulk_files, m.bulk_duplicates], [4, 4, 0]);
});

test('nothing in the list: forwarded mails only in the raw message — only the files INSIDE them are taken', async () => {
  const code = await open();
  const raw = message('Fwd', [{ type: 'application/pdf', disposition: 'attachment; filename="top.pdf"', bytes: PDF('top level — not forwarded') },
    { type: 'message/rfc822', raw: `Content-Type: message/rfc822\r\n\r\n${message('one', [{ type: 'application/pdf', disposition: 'attachment; filename="one.pdf"', bytes: PDF('one') }], 'b-1')}` },
    { type: 'message/rfc822', raw: `Content-Type: message/rfc822\r\n\r\n${message('two', [{ type: 'application/pdf', disposition: 'attachment; filename="two.pdf"', bytes: PDF('two') }], 'b-2')}` }]);
  const maxes: (number | undefined)[] = [];
  const get = async (p: string) => p.endsWith('/attachments?limit=100') ? { status: 200, json: { data: [] } }
    : { status: 200, json: { object: 'email', raw: { download_url: 'https://files.resend.example/raw/em_r', expires_at: '2099-01-01T00:00:00Z' } } };
  const download = async (u: string, max?: number) => { maxes.push(max); if (!u.endsWith('/raw/em_r')) throw new Error('download'); return emlBytes(raw); };
  await receive(event('em_r', [`${code}@${DOMAIN}`]), { db, env: ENV, get, download, until: Date.now() + 30_000 });
  assert.deepEqual(tables.mail_invoice_files.map((f) => [f.provider_attachment_id, f.filename]), [['raw1#0', 'one.pdf'], ['raw2#0', 'two.pdf']]);
  assert.deepEqual(maxes, [RAW_MAX_BYTES]);
  assert.equal(tables.mail_invoice_messages[0].status, 'received');
  // a plain mail with no file and no forwarded mail: still "no file"
  const plain = async (p: string) => p.endsWith('/attachments?limit=100') ? { status: 200, json: { data: [] } } : { status: 200, json: { object: 'email', raw: null } };
  await receive(event('em_p', [`${code}@${DOMAIN}`]), { db, env: ENV, get: plain, download, until: Date.now() + 30_000 });
  assert.equal(tables.mail_invoice_messages.find((x) => x.provider_email_id === 'em_p').status, 'no_file');
});

test('before migration 9700 (a summary of nine columns): the server leaves Gmail\'s confirmations out and counts the unread itself', async () => {
  const { GET } = await import('../src/app/api/mail-invoices/route');
  mailModel.v9700 = false;
  try {
    await asIn(OWNER);
    const code = await open();
    const get = async () => ({ status: 200, json: { text: 'Confirmation code: 111222333', headers: {} } });
    await receive(event('em_g', [`${code}@${DOMAIN}`], { from: 'Gmail Team <forwarding-noreply@google.com>', subject: 'Gmail Forwarding Confirmation' }),
      { db, env: ENV, get, download: async () => enc(''), until: Date.now() + 30_000 });
    await twoFiles();
    const j = await (await GET(asUser(OWNER))).json() as any;
    assert.deepEqual(j.summaries.map((s: any) => [s.month, s.count, s.noFile, s.pending]), [['2026-12', 2, 0, 2]]);
  } finally { mailModel.v9700 = true; }
});

// ---- 2.162.0 review: the cursor of a bulk forward (9700), the raw message per forwarded mail ---------------------------------
const fwdPart = (subject: string, n: number, b: string) => ({ type: 'x', raw: `Content-Type: message/rfc822\r\n\r\n${message(subject,
  Array.from({ length: n }, (_, k) => ({ type: 'application/pdf', disposition: `attachment; filename="${b}-${k}.pdf"`, bytes: PDF(`${b} ${k}`) })), `b-${b}`)}` });
const rawGet = (headers: Record<string, string> | null) => async (p: string) => p.includes('/attachments')
  ? { status: 200, json: { data: [] } } : { status: 200, json: { object: 'email', headers, raw: { download_url: 'https://files.resend.example/raw/x' } } };

test('the cursor (mail_invoice_bulk_progress): forward only, a step counted once, another business refused, its limits', async () => {
  const code = await open();
  await receive(event('em_c', [`${code}@${DOMAIN}`]), { db, env: ENV, ...resend({ em_c: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] } }), until: Date.now() + 30_000 });
  const m = tables.mail_invoice_messages[0];
  m.retry_attempts = 2;
  const step = (done: number, files: number, dups: number, business = BIZ, skips = 0) => db.rpc('mail_invoice_bulk_progress',
    { p_message: m.id, p_business: business, p_done: done, p_files_added: files, p_dups_added: dups, p_skips_added: skips });
  assert.deepEqual((await step(3, 2, 1, BIZ, 2)).data, { id: m.id, bulk_done: 3, bulk_files: 2, bulk_duplicates: 1, retry_attempts: 0, advanced: true, skipped_files: 2 });
  assert.equal((await step(3, 2, 1, BIZ, 2)).data.advanced, false, 'the same step again (its answer lost) — not counted twice');
  assert.equal(m.skipped_files, 2, 'its skips not counted twice either');
  assert.equal((await step(2, 5, 5)).data.bulk_files, 2, 'never back');
  assert.equal((await step(4, 0, 9)).data.bulk_duplicates, 10, 'all duplicates — still progress');
  assert.equal((await step(5, 0, 0, 'b0000000-0000-4000-8000-0000000000ff')).error?.code, '42501');
  assert.equal((await step(1001, 0, 0)).error?.code, '22023');
  assert.equal((await step(5, 1001, 0)).error?.code, '22023');
  assert.equal((await step(5, 0, 0, BIZ, 1001)).error?.code, '22023');
  assert.deepEqual([m.bulk_done, m.bulk_files, m.bulk_duplicates, m.skipped_files], [4, 2, 10, 2]);
});

test('the raw message: each forwarded mail by its own limits (20 files each), the rest counted "not kept" — none dropped silently', async () => {
  const code = await open();
  const raw = emlBytes(message('Fwd', [fwdPart('one', 25, 'p'), fwdPart('two', 25, 'q'), fwdPart('three', 3, 'r')]));
  await receive(event('em_rl', [`${code}@${DOMAIN}`]), { db, env: ENV, get: rawGet(null), download: async () => raw, until: Date.now() + 60_000 });
  const m = tables.mail_invoice_messages[0];
  assert.equal(tables.mail_invoice_files.length, 43, '20 + 20 + 3 — not 60 for the whole raw message');
  assert.deepEqual([m.status, m.skipped_files, m.bulk_done, m.bulk_files], ['received', 10, 3, 43]);
  assert.ok(tables.mail_invoice_files.some((f) => f.provider_attachment_id === 'raw3#2'));
});

test('a forwarded mail of more files than are read (60): "not kept" is counted, in the list and in the raw message', async () => {
  const code = await open();
  const big = emlBytes(message('many', Array.from({ length: 70 }, (_, k) => ({ type: 'application/pdf', disposition: `attachment; filename="${k}.pdf"`, bytes: PDF(`m${k}`) }))));
  await receive(event('em_big', [`${code}@${DOMAIN}`]), { db, env: ENV, ...resend({ em_big: { atts: [{ filename: 'many.eml', content_type: 'message/rfc822', bytes: big }] } }), until: Date.now() + 60_000 });
  const m = tables.mail_invoice_messages[0];
  assert.equal(tables.mail_invoice_files.length, 20);
  assert.ok(m.skipped_files >= 41, `skipped ${m.skipped_files}: the 40 over 20 of the 60 read, and the ones not read`);
});

test('no attachment listed and the raw message does not download: a mail of parts — failed for the timer; a plain one — "no file"', async () => {
  const code = await open();
  const broken = async () => { throw new Error('download'); };
  const downloads: string[] = [];
  const counted = async (u: string) => { downloads.push(u); throw new Error('download'); };
  await receive(event('em_mp', [`${code}@${DOMAIN}`]), { db, env: ENV, get: rawGet({ 'Content-Type': 'multipart/mixed; boundary="x"' }), download: broken, until: Date.now() + 30_000 });
  await receive(event('em_tx', [`${code}@${DOMAIN}`]), { db, env: ENV, get: rawGet({ 'content-type': 'text/plain; charset=utf-8' }), download: counted, until: Date.now() + 30_000 });
  assert.equal(downloads.length, 0, 'a plain text mail: the raw message is not fetched');
  await receive(event('em_nh', [`${code}@${DOMAIN}`]), { db, env: ENV, get: rawGet(null), download: counted, until: Date.now() + 30_000 });
  assert.equal(downloads.length, 2, 'no Content-Type known: tried (twice in the run — a passing 5xx), then "no file"');
  const st = (id: string) => { const x = tables.mail_invoice_messages.find((y) => y.provider_email_id === id); return [x.status, x.reason]; };
  assert.deepEqual([st('em_mp'), st('em_tx'), st('em_nh')], [['failed', 'download'], ['no_file', null], ['no_file', null]]);
});

test('the files of one bulk forward: the cap counts the files kept on earlier runs (bulk_files)', async () => {
  const code = await open();
  const atts = [1, 2, 3].map((i) => ({ filename: `${i}.eml`, content_type: 'message/rfc822', bytes: emlBytes(message(`m${i}`, [{ type: 'application/pdf', disposition: `attachment; filename="${i}.pdf"`, bytes: PDF(`cap ${i}`) }])) }));
  const r = resend({ em_cap: { atts } });
  await receive(event('em_cap', [`${code}@${DOMAIN}`]), { db, env: ENV, ...r, get: async () => ({ status: 500, json: null }), until: Date.now() + 30_000 });
  const m = tables.mail_invoice_messages[0];
  const { MAX_BULK_FILES } = await import('../src/lib/server/mail-invoices');
  m.bulk_files = MAX_BULK_FILES - 1;                              // as if earlier runs kept all but one
  await retryMessages(db, { env: ENV, get: r.get, download: r.download, until: Date.now() + 30_000 });
  assert.deepEqual([tables.mail_invoice_files.length, m.status, m.skipped_files, m.bulk_files], [1, 'received', 2, MAX_BULK_FILES]);
});

// ---- re-review of 30ea7a1: skips kept with the cursor; a passing download stops, one for good is passed ----------------------
const emlOf = (i: number) => ({ filename: `${i}.eml`, content_type: 'message/rfc822', bytes: emlBytes(message(`m${i}`, [{ type: 'application/pdf', disposition: `attachment; filename="${i}.pdf"`, bytes: PDF(`rr ${i}`) }])) });

test('a .eml that fails for good (404, over the size cap): counted as not kept with the cursor, the next ones go on', async () => {
  const { DownloadError } = await import('../src/lib/server/mail-invoices');
  const { BlockedUrlError } = await import('../src/lib/server/safe-fetch');
  const code = await open();
  const r = resend({ em_g: { atts: [0, 1, 2, 3].map(emlOf) } });
  const tries: string[] = [];
  const download = async (u: string) => { tries.push(u.split('/').pop()!);
    if (u.endsWith('/1')) throw new DownloadError('download 404', false);
    if (u.endsWith('/2')) throw new BlockedUrlError('file too large');
    return r.download(u); };
  await receive(event('em_g', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, until: Date.now() + 60_000 });
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual(tries, ['0', '1', '2', '3'], 'a failure for good is not tried twice');
  assert.deepEqual([m.status, m.bulk_done, m.bulk_files, m.skipped_files, tables.mail_invoice_files.length], ['received', 4, 2, 2, 2]);
});

test('a .eml that fails for now (503, the network): once more, then the run stops — the cursor stays, the timer goes on from it', async () => {
  const { DownloadError } = await import('../src/lib/server/mail-invoices');
  const code = await open();
  const r = resend({ em_n: { atts: [0, 1, 2].map(emlOf) } });
  let down = true;
  const tries: string[] = [];
  const download = async (u: string) => { tries.push(u.split('/').pop()!);
    if (down && u.endsWith('/1')) throw Object.assign(new Error('socket'), { code: 'ECONNRESET' });
    if (down && u.endsWith('/2')) throw new DownloadError('download 503', true);
    return r.download(u); };
  await receive(event('em_n', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, until: Date.now() + 60_000 });
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual(tries, ['0', '1', '1'], 'tried twice, then stopped — the third not started');
  assert.deepEqual([m.status, m.reason, m.bulk_done, m.skipped_files], ['failed', 'download', 1, 0]);
  down = false; tries.length = 0;
  await retryMessages(db, { env: ENV, get: r.get, download, until: Date.now() + 60_000 });
  assert.deepEqual(tries, ['1', '2'], 'from the cursor');
  assert.deepEqual([m.status, m.bulk_done, tables.mail_invoice_files.length, m.skipped_files], ['received', 3, 3, 0]);
});

test('a passing failure with no time left for the second try: stops with "timeout", the cursor does not move', async () => {
  const code = await open();
  const r = resend({ em_tt: { atts: [0, 1].map(emlOf) } });
  let t = 1_000_000;
  const download = async (u: string) => { t += 16_000; if (u.endsWith('/1')) throw new (await import('../src/lib/server/mail-invoices')).DownloadError('download 502', true); return r.download(u); };
  await receive(event('em_tt', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, now: () => t, until: t + 50_000 });
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual([m.status, m.reason, m.bulk_done], ['failed', 'timeout', 1]);
});

test('the skips of a resumed bulk forward: kept with each step, never written smaller by a later run', async () => {
  const code = await open();
  const big = (i: number) => ({ filename: `${i}.eml`, content_type: 'message/rfc822', bytes: emlBytes(message(`b${i}`,
    Array.from({ length: 22 }, (_, k) => ({ type: 'application/pdf', disposition: `attachment; filename="${k}.pdf"`, bytes: PDF(`sk ${i} ${k}`) })))) });
  const r = resend({ em_s: { atts: [0, 1, 2].map(big) } });
  let t = 1_000_000;
  const download = async (u: string) => { t += 15_000; return r.download(u); };
  // the first run: one .eml (2 over the 20 of a mail), then out of time
  await receive(event('em_s', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, now: () => t, until: t + 36_000 });
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual([m.status, m.bulk_done, m.skipped_files], ['failed', 1, 2]);
  await retryMessages(db, { env: ENV, get: r.get, download, now: () => t, until: t + 200_000 });
  assert.deepEqual([m.status, m.bulk_done, m.skipped_files, tables.mail_invoice_files.length], ['received', 3, 6, 60]);
});

test('which failures are for now: 5xx / 408 / 429, the network, the time — not a 4xx, too big or a blocked link', async () => {
  const { DownloadError, downloadPassing } = await import('../src/lib/server/mail-invoices');
  const { BlockedUrlError } = await import('../src/lib/server/safe-fetch');
  for (const e of [new DownloadError('download 500', true), new BlockedUrlError('timeout'), new BlockedUrlError('cannot resolve x.example'),
    Object.assign(new Error('x'), { code: 'ETIMEDOUT' }), Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_SOCKET' } })]) assert.equal(downloadPassing(e), true, e.message);
  for (const e of [new DownloadError('download 404', false), new BlockedUrlError('file too large'), new BlockedUrlError('host not allowed: x'), new Error('download')]) assert.equal(downloadPassing(e), false, e.message);
});

test('a direct attachment that fails for good (404) beside a forwarded mail: counted, the forwarded mail kept, the mail received', async () => {
  const { DownloadError } = await import('../src/lib/server/mail-invoices');
  const code = await open();
  const r = resend({ em_d: { atts: [{ filename: 'gone.pdf', content_type: 'application/pdf', bytes: PDF('gone') }, emlOf(7)] } });
  const tries: string[] = [];
  const download = async (u: string) => { tries.push(u.split('/').pop()!); if (u.endsWith('/0')) throw new DownloadError('download 404', false); return r.download(u); };
  await receive(event('em_d', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, until: Date.now() + 60_000 });
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual(tries, ['0', '1'], 'not tried twice');
  assert.deepEqual([m.status, m.reason, m.skipped_files, tables.mail_invoice_files.length], ['received', null, 1, 1]);
});

test('a direct attachment that fails for now: the forwarded mails still kept; the mail waits for the timer, which tries only it again', async () => {
  const { DownloadError } = await import('../src/lib/server/mail-invoices');
  const code = await open();
  const r = resend({ em_dn: { atts: [{ filename: 'later.pdf', content_type: 'application/pdf', bytes: PDF('later') }, emlOf(8), emlOf(9)] } });
  let down = true;
  const tries: string[] = [];
  const download = async (u: string) => { tries.push(u.split('/').pop()!); if (down && u.endsWith('/0')) throw new DownloadError('download 503', true); return r.download(u); };
  await receive(event('em_dn', [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download, until: Date.now() + 60_000 });
  const m = tables.mail_invoice_messages[0];
  assert.deepEqual(tries, ['0', '0', '1', '2']);
  assert.deepEqual([m.status, m.reason, m.bulk_done, tables.mail_invoice_files.length, m.skipped_files], ['failed', 'download', 2, 2, 0]);
  down = false; tries.length = 0;
  await retryMessages(db, { env: ENV, get: r.get, download, until: Date.now() + 60_000 });
  assert.deepEqual(tries, ['0'], 'the forwarded mails are finished (the cursor)');
  assert.deepEqual([m.status, tables.mail_invoice_files.length, m.skipped_files], ['received', 3, 0]);
});
