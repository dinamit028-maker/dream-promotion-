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
import { mailServerDb, type Bucket } from './mail-invoices-model';
import { receive, runAi } from '../src/lib/server/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const OWNER = 'a0000000-0000-4000-8000-000000000001', EDITOR = 'a0000000-0000-4000-8000-000000000002', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const CASHIER = 'a0000000-0000-4000-8000-000000000004';
const DOMAIN = 'invoices.example.test';
const SECRET_KEY = Buffer.from('made-up-webhook-key-for-tests');
const ENV = { domain: DOMAIN, secret: `whsec_${SECRET_KEY.toString('base64')}`, apiKey: 're_test_not_real' };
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
      { business_id: BIZ, user_id: VIEWER, role: 'viewer', access: 'full' }, { business_id: BIZ, user_id: CASHIER, role: 'editor', access: 'register' }],
    profiles: [{ id: OWNER }, { id: EDITOR }, { id: VIEWER }, { id: CASHIER }],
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
function resend(mails: Record<string, { atts?: { filename: string; content_type: string; size?: number; bytes: Uint8Array }[]; text?: string; status?: number }>) {
  const files = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const get = async (p: string) => {
    calls.push(p);
    const m = /^\/emails\/receiving\/([^/?]+)(\/attachments)?/.exec(p);
    const mail = m && mails[decodeURIComponent(m[1])];
    if (!mail) return { status: 404, json: null };
    if (mail.status) return { status: mail.status, json: null };
    if (!m![2]) return { status: 200, json: { subject: 'Gmail Forwarding Confirmation', text: mail.text ?? '' } };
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

test('the webhook: an unfinished mail (download failed) answers 503 and is "failed"; Resend\'s retry finishes it', async () => {
  const code = await open();
  const ok = resend({ em_1: { atts: [{ filename: 'a.pdf', content_type: 'application/pdf', bytes: PDF_A }] } });
  const broken = { ...ok, download: async () => { throw new Error('download'); } };
  const a = await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...broken, until: Date.now() + 30_000 });
  assert.equal(a.status, 503);
  assert.equal(tables.mail_invoice_messages[0].status, 'failed'); assert.equal(tables.mail_invoice_messages[0].reason, 'download');
  const b = await receive(event('em_1', [`${code}@${DOMAIN}`]), { db, env: ENV, ...ok, until: Date.now() + 30_000 });
  assert.equal(b.status, 200);
  assert.equal(tables.mail_invoice_messages[0].status, 'received'); assert.equal(tables.mail_invoice_files.length, 1);
  const c = await receive(event('em_3', [`${code}@${DOMAIN}`]), { db, env: ENV, ...resend({ em_3: { status: 500 } }), until: Date.now() + 30_000 });
  assert.equal(c.status, 503, 'Resend did not answer');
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
  const r = resend({ em_g: { text: `owner@example.test has requested to automatically forward mail to ${code}@${DOMAIN}.\nConfirmation code: 482910375\nhttps://mail-settings.google.com/mail/vf-demo-link` } });
  await receive(event('em_g', [`${code}@${DOMAIN}`], { from: 'Gmail Team <forwarding-noreply@google.com>', subject: '(#482910375) Gmail Forwarding Confirmation' }),
    { db, env: ENV, ...r, until: Date.now() + 30_000 });
  const i = tables.mail_invoice_inboxes.find((x) => x.active);
  assert.equal(i.gmail_confirm_code, '482910375'); assert.equal(i.gmail_confirm_url, 'https://mail-settings.google.com/mail/vf-demo-link');
  const m = tables.mail_invoice_messages[0];
  assert.equal(m.status, 'no_file'); assert.equal(m.reason, 'gmail');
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
  assert.ok(src.indexOf('await logGeneration(') > 0 && src.indexOf('await logGeneration(') < src.indexOf('await commitUsage(slot!'), 'logGeneration before commitUsage');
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
  assert.deepEqual(files[0].edited_fields, ['category', 'currency', 'doc_date', 'supplier', 'total_agorot'], 'saved = checked');
  assert.equal((await POST(asUser(EDITOR, { action: 'file.edit', id: files[0].id, category: '', supplier: '', docDate: '', total: '12.345', currency: 'ILS' }))).status, 400);
  assert.equal((await POST(asUser(EDITOR, { action: 'file.hide', id: files[0].id, hidden: true }))).status, 200);
  assert.equal(files[0].hidden, true);
  r = await (await GET(asUser(VIEWER, undefined, 'http://localhost/api/mail-invoices?month=2026-11'))).json() as any;
  assert.equal(r.files.length, 1, 'a viewer reads the month');
  assert.equal((await POST(asUser(VIEWER, { action: 'file.edit', id: files[0].id, category: 'other', supplier: '', docDate: '', total: '', currency: 'ILS' }))).status, 403);
  const link = await POST(asUser(VIEWER, { action: 'file.open', id: files[0].id }));
  assert.equal(link.status, 200); assert.match(((await link.json()) as any).url, /token=/);
  assert.equal((await GET(asUser(CASHIER))).status, 403, 'a cashier — nothing');
  // another business's file is not there
  assert.equal((await POST(asUser(EDITOR, { action: 'file.open', id: 'c0000000-0000-4000-8000-000000000099' }))).status, 404);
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
  void b;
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
