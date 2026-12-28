/**
 * 2.164.0 — "חשבוניות מהמייל": the owner's delete, "קריאה מחדש" of everything, and the duplicate rules of migration
 * 20261228009900 — the route and the server over the model of 9900 (tests/mail-invoices-model.ts, mailModel.v9900), and the pure
 * pairing of a possible duplicate (possibleDuplicateOf). Demo businesses only; every mail, name, number and amount here is invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { PDF, message, type Part } from './mail-eml-fixture';
import { receive, runAi, retryLinks } from '../src/lib/server/mail-invoices';
import {
  DOC_STATUS_LABEL, FILE_REVIEW_HE, MAIL_MIGRATION_9900, MESSAGE_REASON, fileReviewNote, fileStatus, foldersOf, isPossibleDuplicate, linkCanRetry, linkNote, linkStatus,
  possibleDuplicateOf, toMailFile, type MailFile,
} from '../src/features/mail-invoices/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const OWNER = 'a0000000-0000-4000-8000-000000000001', EDITOR = 'a0000000-0000-4000-8000-000000000002', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const OWNER2 = 'a0000000-0000-4000-8000-000000000009';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const FILE_A = PDF('demo taxi invoice A'), FILE_B = PDF('demo taxi receipt B'), FILE_C = PDF('demo other invoice C');
const PRIVATE = ['taxi-invoice.pdf', 'taxi-receipt.pdf', 'billing@supplier', 'מוניות דמו', '4250', '42.50'];

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => {
  for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  process.env.MAIL_INVOICES_DOMAIN = DOMAIN; process.env.RESEND_INBOUND_WEBHOOK_SECRET = ENV.secret; process.env.RESEND_API_KEY = ENV.apiKey;
});
after(() => {
  Object.assign(console, orig); mailModel.v9900 = true;
  delete (globalThis as any).__DP_TEST_ADMIN_DB__; delete (globalThis as any).__DP_TEST_AI_FETCH__; delete (globalThis as any).__DP_TEST_QUOTA_DB__;
});
beforeEach(() => {
  mailModel.v9900 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active', paid_until: null, grace_days: 0 }, { id: OTHER, name: 'עסק דמו 2', status: 'active' }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: EDITOR, role: 'editor', access: 'full' },
      { business_id: BIZ, user_id: VIEWER, role: 'viewer', access: 'full' }, { business_id: OTHER, user_id: OWNER2, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, current_business_id: BIZ }, { id: EDITOR, current_business_id: BIZ }, { id: VIEWER, current_business_id: BIZ }, { id: OWNER2, current_business_id: OTHER }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  logs.length = 0;
});

const open = async (biz = BIZ, user = OWNER) => (await db.rpc('mail_invoice_inbox_open_as', { p_user: user, p_business: biz })).data as string;
type Att = { filename: string; content_type: string; bytes: Uint8Array };
/** a Resend API: each mail's attachments (signed links) and its body */
function resend(mails: Record<string, { atts?: Att[]; html?: string; from?: string }>) {
  const files = new Map<string, Uint8Array>();
  const get = async (p: string) => {
    const m = /^\/emails\/receiving\/([^/?]+)(\/attachments)?/.exec(p);
    const mail = m && mails[decodeURIComponent(m[1])];
    if (!mail) return { status: 404, json: null };
    if (!m![2]) return { status: 200, json: { object: 'email', html: mail.html ?? null, text: null, headers: { 'content-type': 'multipart/mixed' } } };
    return { status: 200, json: { has_more: false, data: (mail.atts ?? []).map((a, i) => {
      const url = `https://files.resend.example/${m![1]}/${i}`; files.set(url, a.bytes);
      return { id: `att_${i}`, filename: a.filename, content_type: a.content_type, size: a.bytes.length, content_disposition: 'attachment', download_url: url };
    }) } };
  };
  const download = async (u: string) => { const b = files.get(u); if (!b) throw new Error('download'); return b; };
  return { get, download };
}
const event = (id: string, to: string, from = 'ספק דמו <billing@supplier.example>') => ({ type: 'email.received', created_at: '2026-12-10T08:00:00.000Z',
  data: { email_id: id, created_at: '2026-12-10T08:00:00.000Z', from, to: [to], received_for: [], subject: 'חשבונית', attachments: [] } });
const arrive = async (code: string, id: string, atts: Att[], extra: { html?: string; from?: string } = {}, linkDeps?: any) =>
  receive(event(id, `${code}@${DOMAIN}`, extra.from), { db, env: ENV, ...resend({ [id]: { atts, ...extra } }), until: Date.now() + 40_000, linkDeps });
const pdf = (filename: string, bytes: Uint8Array): Att => ({ filename, content_type: 'application/pdf', bytes });
const files = () => tables.mail_invoice_files ?? [];
const msgOf = (id: string) => tables.mail_invoice_messages.find((m) => m.provider_email_id === id)!;
const token = (sub: string) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
const asUser = (user: string, body?: unknown) => new Request('http://localhost/api/mail-invoices', { method: body === undefined ? 'GET' : 'POST',
  headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${user.slice(-1)}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const asIn = (user: string) => { (fake as any).opts.businessId = tables.profiles.find((p) => p.id === user)!.current_business_id; };
const post = async (user: string, body: unknown) => { asIn(user); const { POST } = await import('../src/app/api/mail-invoices/route'); const r = await POST(asUser(user, body)); return { status: r.status, body: await r.json() as any }; };
const aiSays = (by: Record<string, Record<string, unknown>>) => {
  (globalThis as any).__DP_TEST_AI_FETCH__ = async (_u: unknown, init: any) => {
    // the file is told by its bytes (the request carries them, base64)
    const sent = [...String(init?.body ?? '').matchAll(/"data":\s*"([A-Za-z0-9+/=]+)"/g)].map((m) => Buffer.from(m[1], 'base64').toString('latin1')).join('\n');
    const key = Object.keys(by).find((k) => sent.includes(k)) ?? '';
    return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test', content: [{ type: 'text', text: JSON.stringify(by[key] ?? {}) }],
      stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
};
const noPrivateInLogs = () => { for (const l of logs) for (const x of PRIVATE) assert.ok(!l.includes(x), `the log has no name, supplier, sender or amount: ${l}`); };

// ---- the route: file.delete ------------------------------------------------------------------------------------------------
test('file.delete: the owner only — an editor and a viewer get 403 and nothing changes; another business\'s file is 404', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A)]);
  const f = files()[0];
  const ed = await post(EDITOR, { action: 'file.delete', id: f.id });
  assert.deepEqual([ed.status, ed.body.code], [403, 'not_owner']);
  assert.match(ed.body.message, /רק בעלי העסק/);
  // a viewer is refused before (a change — blockedFor: view only)
  assert.equal((await post(VIEWER, { action: 'file.delete', id: f.id })).status, 403);
  assert.equal(files().length, 1); assert.ok(bucket.has(f.storage_path), 'still stored');
  // the owner of another business: the file is not of their business — "not found", and nothing of it is touched
  const code2 = await open(OTHER, OWNER2);
  void code2;
  const r = await post(OWNER2, { action: 'file.delete', id: f.id });
  assert.equal(r.status, 404);
  assert.equal(files().length, 1); assert.ok(bucket.has(f.storage_path));
  assert.equal((tables.mail_invoice_deleted ?? []).length, 0, 'nothing remembered');
  assert.equal((await post(OWNER, { action: 'file.delete', id: 'not-a-uuid' })).status, 400);
});

test('file.delete: the owner deletes — the row, the object and the sums are gone; the sha remembered; twice — 404; the overview says who may', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A), pdf('other.pdf', FILE_C)]);
  const [a, c] = files();
  const { GET } = await import('../src/app/api/mail-invoices/route');
  asIn(OWNER);
  const ov = await (await GET(asUser(OWNER))).json() as any;
  assert.equal(ov.canDelete, true);
  asIn(EDITOR);
  assert.equal((await (await GET(asUser(EDITOR))).json() as any).canDelete, false, 'an editor never sees "מחיקה"');
  const r = await post(OWNER, { action: 'file.delete', id: a.id });
  assert.deepEqual([r.status, r.body.deleted, r.body.id], [200, true, a.id]);
  assert.deepEqual(files().map((x) => x.id), [c.id]);
  assert.ok(!bucket.has(a.storage_path), 'the object removed from the bucket');
  assert.ok(bucket.has(c.storage_path), 'the other file untouched');
  assert.equal(tables.mail_invoice_deleted.length, 1);
  assert.equal(tables.mail_invoice_deleted[0].sha256, a.sha256);
  assert.equal(msgOf('em_1').files_count, 1, 'the mail counts one file now');
  asIn(OWNER);
  const after = await (await GET(asUser(OWNER))).json() as any;
  assert.equal(after.summaries[0].count, 1, 'the sums without it');
  assert.equal((await post(OWNER, { action: 'file.delete', id: a.id })).status, 404, 'already gone');
  noPrivateInLogs();
});

test('file.delete: the storage fails after the row is gone — still 200, the log says a count and a code only', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A)]);
  const f = files()[0];
  // supabase-js makes a new storage client on every read of db.storage — this test's own, for the one delete
  const real = db.storage;
  Object.defineProperty(db, 'storage', { configurable: true, value: { from: (bk: string) => Object.assign(real.from(bk),
    { remove: async () => ({ data: null, error: { statusCode: '500', message: `could not remove ${f.storage_path}` } }) }) } });
  try {
    const r = await post(OWNER, { action: 'file.delete', id: f.id });
    assert.equal(r.status, 200);
    assert.equal(files().length, 0);
    assert.ok(logs.some((l) => /delete: 1 stored file not removed 500/.test(l)));
    for (const l of logs) assert.ok(!l.includes(f.storage_path) && !l.includes(BIZ), `no path in the log: ${l}`);
  } finally { delete db.storage; }
});

test('file.delete and files.rereadAll before 9900 — a clear message, nothing changes', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A)]);
  mailModel.v9900 = false;
  const d = await post(OWNER, { action: 'file.delete', id: files()[0].id });
  assert.deepEqual([d.status, d.body.code, d.body.message], [404, 'not_ready', MAIL_MIGRATION_9900]);
  const rr = await post(OWNER, { action: 'files.rereadAll' });
  assert.deepEqual([rr.status, rr.body.message], [404, MAIL_MIGRATION_9900]);
  assert.equal(files().length, 1);
  // and the mail of a file is kept as before (the register's answer has no 'deleted')
  await arrive(code, 'em_2', [pdf('other.pdf', FILE_C)]);
  assert.equal(files().length, 2);
});

// ---- the register's 'deleted' ----------------------------------------------------------------------------------------------
test('a deleted file forwarded again: never stored (no row, no object), the mail "received" / deleted — never failed, never "no file"', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A)]);
  assert.equal((await post(OWNER, { action: 'file.delete', id: files()[0].id })).status, 200);
  logs.length = 0;
  const res = await arrive(code, 'em_2', [pdf('taxi-invoice.pdf', FILE_A)]);
  assert.equal(res.status, 200);
  assert.equal(files().length, 0, 'not kept again');
  assert.equal(bucket.size, 0, 'the upload removed');
  const m = msgOf('em_2');
  assert.deepEqual([m.status, m.reason, m.files_count], ['received', 'deleted', 0]);
  assert.match(MESSAGE_REASON.deleted, /נמחק/);
  assert.ok(logs.some((l) => /1 deleted before \(not kept\)/.test(l)));
  noPrivateInLogs();
  // with a new file beside it: the new one kept, the mail as any mail with a file
  await arrive(code, 'em_3', [pdf('taxi-invoice.pdf', FILE_A), pdf('other.pdf', FILE_C)]);
  assert.equal(files().length, 1); assert.equal(files()[0].filename, 'other.pdf');
  assert.deepEqual([msgOf('em_3').status, msgOf('em_3').reason], ['received', null]);
  assert.equal(bucket.size, 1);
});

test('a deleted file inside a bulk forward (.eml): not stored, the step goes on, the mail is not failed', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A)]);
  await post(OWNER, { action: 'file.delete', id: files()[0].id });
  const part = (name: string, bytes: Uint8Array): Part => ({ type: 'application/pdf', disposition: `attachment; filename="${name}"`, bytes });
  const eml = (i: number, parts: Part[]): Att => ({ filename: `m${i}.eml`, content_type: 'message/rfc822', bytes: Buffer.from(message(`inv ${i}`, [{ type: 'text/plain', text: 'מצורף' }, ...parts])) });
  const res = await arrive(code, 'em_bulk', [eml(1, [part('taxi-invoice.pdf', FILE_A)]), eml(2, [part('other.pdf', FILE_C)])], { from: 'owner@example.test' });
  assert.equal(res.status, 200);
  assert.equal(files().length, 1, 'only the new one');
  const m = msgOf('em_bulk');
  assert.notEqual(m.status, 'failed');
  assert.equal(m.bulk_done, 2, 'both forwarded mails finished');
  assert.equal(bucket.size, 1);
  noPrivateInLogs();
});

// ---- links -----------------------------------------------------------------------------------------------------------------
test('a link whose file is deleted: the link "נמחק" (not retried, not to check); the same link\'s file again — not stored', async () => {
  const code = await open();
  const EZ = 'קבוצת דמו בע"מ <noreply@ezcount.co.il>', URL1 = 'https://files.ezcount.co.il/demo/doc?k=Del1&t=1';
  const html = `<p>חשבונית מס קבלה</p><p><a href="${URL1.replace(/&/g, '&amp;')}">להורדת המסמך</a></p>`;
  const linkDeps = { lookup: async () => [{ address: '203.0.113.10', family: 4 }], request: async () => new Response(PDF('demo link invoice') as any, { status: 200 }) };
  await arrive(code, 'em_l1', [], { html, from: EZ }, linkDeps);
  const f = files()[0];
  assert.equal(tables.mail_invoice_links[0].file_id, f.id);
  await post(OWNER, { action: 'file.delete', id: f.id });
  const l = tables.mail_invoice_links[0];
  assert.deepEqual([l.status, l.file_id], ['deleted', null]);
  // the screen's words
  assert.equal(DOC_STATUS_LABEL[linkStatus(l)], 'נמחק');
  assert.equal(linkCanRetry(l), false);
  assert.equal(linkNote(l), 'החשבונית נמחקה');
  // never claimed by the timer; not in the summary's review count
  assert.deepEqual(await retryLinks(db, { until: Date.now() + 40_000, linkDeps }), { done: 0, waiting: 0 });
  const sum = (await db.rpc('mail_invoice_summary_as', { p_user: OWNER, p_business: BIZ })).data as any[];
  assert.ok(sum.every((r) => !r.review_files), 'a deleted link is not "to check"');
  // the same invoice mailed again (a new mail, the same link): downloaded, the register answers 'deleted' — nothing kept
  await arrive(code, 'em_l2', [], { html, from: EZ }, linkDeps);
  assert.equal(files().length, 0);
  assert.equal(bucket.size, 0);
  const l2 = tables.mail_invoice_links.find((x) => x.message_id === msgOf('em_l2').id)!;
  // link_finish does not take 'deleted' (only delete_as sets it) — closed 'blocked' / 'deleted', in words
  assert.deepEqual([l2.status, l2.reason, l2.file_id], ['blocked', 'deleted', null]);
  assert.equal(linkNote(l2), 'החשבונית נמחקה בעבר — לא נקלטה');
  assert.equal(linkCanRetry(l2), false);
  assert.notEqual(msgOf('em_l2').status, 'failed');
});

// ---- files.rereadAll -------------------------------------------------------------------------------------------------------
test('files.rereadAll: owner / write; every readable visible file back to the AI; a person\'s values stay; a viewer 403; none — 409', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A), pdf('other.pdf', FILE_C), { filename: 'photo.heic', content_type: 'image/heic', bytes: new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 1, 2]) }]);
  assert.equal((await post(OWNER, { action: 'files.rereadAll' })).status, 409, 'all still pending — nothing to send');
  aiSays({ 'demo taxi invoice A': { supplierName: 'מוניות דמו', docDate: '2026-12-08', total: 42.5, mailCategory: 'business' },
    'demo other invoice C': { supplierName: 'ספק אחר דמו', docDate: '2026-12-09', total: 100, mailCategory: 'other' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  const [a, c] = files();
  // a person set the supplier of one; another file is hidden
  assert.equal((await post(EDITOR, { action: 'file.edit', id: a.id, category: 'business', supplier: 'מוניות דמו בע"מ', docDate: '2026-12-08', total: '42.50', currency: 'ILS', fields: ['supplier'] })).status, 200);
  assert.equal((await post(EDITOR, { action: 'file.hide', id: c.id, hidden: true })).status, 200);
  assert.equal((await post(VIEWER, { action: 'files.rereadAll' })).status, 403);
  const r = await post(EDITOR, { action: 'files.rereadAll' });
  // the HEIC — the AI never reads it (failed / type); the hidden one — not sent
  assert.deepEqual([r.status, r.body.count], [200, 1]);
  assert.equal(files().find((x) => x.id === a.id)!.ai_status, 'pending');
  assert.equal(files().find((x) => x.id === c.id)!.ai_status, 'done');
  aiSays({ 'demo taxi invoice A': { supplierName: 'שם אחר', docDate: '2026-12-08', total: 42.5, supplierDocNumber: '7781', supplierDocType: 'receipt', mailCategory: 'business' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  const a2 = files().find((x) => x.id === a.id)!;
  assert.deepEqual([a2.ai_status, a2.supplier, a2.invoice_number, a2.doc_type], ['done', 'מוניות דמו בע"מ', '7781', 'receipt'], 'the number and type read now; the person\'s supplier stays');
  noPrivateInLogs();
});

// ---- the duplicate rules (9900) --------------------------------------------------------------------------------------------
test('the same file made again (other bytes, the same name and size, supplier, date, total) — a duplicate, out of the sums', async () => {
  const code = await open();
  const v1 = PDF('regenerated invoice v1'), v2 = PDF('regenerated invoice v2');
  assert.equal(v1.length, v2.length);
  await arrive(code, 'em_1', [pdf('Invoice-1001.pdf', v1)]);
  await arrive(code, 'em_2', [pdf('Invoice-1001.pdf', v2)]);
  assert.equal(files().length, 2, 'other bytes — two files');
  aiSays({ 'regenerated invoice v1': { supplierName: 'ספק דמו', docDate: '2026-12-05', total: 59, mailCategory: 'business' },
    'regenerated invoice v2': { supplierName: 'ספק דמו', docDate: '2026-12-05', total: 59, mailCategory: 'business' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  const [o, d] = files();
  assert.deepEqual([o.duplicate_of, d.duplicate_of], [null, o.id]);
  assert.equal(foldersOf(files().map(toMailFile))[0].totalAgorot, 5900, 'counted once');
});

test('a possible duplicate (an invoice and a receipt of the same ride): the newer to review, still counted; "זו חשבונית אחרת" clears it for good', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('taxi-invoice.pdf', FILE_A)]);
  await arrive(code, 'em_2', [pdf('taxi-receipt.pdf', FILE_B)]);
  aiSays({ 'demo taxi invoice A': { supplierName: 'מוניות דמו', docDate: '2026-12-08', total: 42.5, supplierDocType: 'tax_invoice', supplierDocNumber: '501', mailCategory: 'business' },
    'demo taxi receipt B': { supplierName: 'מוניות  דמו', docDate: '2026-12-09', total: 42.5, supplierDocType: 'receipt', supplierDocNumber: 'R-77', mailCategory: 'business' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  const [a, b] = files();
  assert.deepEqual([a.review_reason, b.review_reason, a.duplicate_of, b.duplicate_of], [null, 'possible_duplicate', null, null]);
  const shown = files().map(toMailFile);
  assert.equal(foldersOf(shown)[0].totalAgorot, 8500, 'both still counted — a person decides');
  assert.equal(fileStatus(shown[1]), 'review');
  assert.equal(fileReviewNote('possible_duplicate'), FILE_REVIEW_HE.possible_duplicate);
  assert.match(FILE_REVIEW_HE.possible_duplicate, /ייתכן שזו כפילות/);
  assert.equal(possibleDuplicateOf(shown[1], shown)?.id, a.id, 'the screen finds the other one');
  const sum = (await db.rpc('mail_invoice_summary_as', { p_user: OWNER, p_business: BIZ })).data as any[];
  assert.equal(sum[0].review_files, 1, 'in the review count');
  // "זו חשבונית אחרת" — the existing notDuplicate: cleared, and a re-read never flags it again
  const r = await post(EDITOR, { action: 'file.notDuplicate', id: b.id });
  assert.equal(r.status, 200);
  assert.equal(files()[1].review_reason, null);
  assert.ok(files()[1].edited_fields.includes('duplicate_of'));
  assert.equal((await post(OWNER, { action: 'files.rereadAll' })).body.count, 2);
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  assert.equal(files()[1].review_reason, null, 'never flagged again');
  noPrivateInLogs();
});

test('deleting the original of a duplicate: the duplicate becomes the original — the invoice still counted once', async () => {
  const code = await open();
  await arrive(code, 'em_1', [pdf('a.pdf', PDF('scan one of 900'))]);
  await arrive(code, 'em_2', [pdf('b.pdf', PDF('scan two of 900'))]);
  aiSays({ 'scan one of 900': { supplierName: 'ספק דמו', supplierDealer: '000000018', supplierDocType: 'tax_invoice', supplierDocNumber: '900', docDate: '2026-12-03', total: 10, mailCategory: 'business' },
    'scan two of 900': { supplierName: 'ספק דמו', supplierDealer: '000000018', supplierDocType: 'tax_invoice', supplierDocNumber: '900', docDate: '2026-12-03', total: 10, mailCategory: 'business' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
  const [o, d] = files();
  assert.equal(d.duplicate_of, o.id);
  assert.equal((await post(OWNER, { action: 'file.delete', id: o.id })).status, 200);
  assert.deepEqual(files().map((x) => [x.id, x.duplicate_of]), [[d.id, null]]);
  assert.equal(foldersOf(files().map(toMailFile))[0].totalAgorot, 1000);
});

// ---- the pure pairing ------------------------------------------------------------------------------------------------------
const mf = (id: string, o: Partial<MailFile>): MailFile => ({ id, messageId: 'm', filename: `${id}.pdf`, contentType: 'application/pdf', size: 10, month: '2026-12', category: 'business',
  supplier: 'מוניות דמו', docDate: '2026-12-08', totalAgorot: 4250, currency: 'ILS', aiStatus: 'done', aiAt: null, editedAt: null, hidden: false, createdAt: `2026-12-0${id.length}T00:00:00Z`,
  editedFields: [], duplicateOf: null, reviewReason: null, ...o });
test('possibleDuplicateOf: the same supplier (case, spaces, signs ignored), the same total, a day apart at most — the nearest, then the oldest', () => {
  const f = mf('f', { reviewReason: 'possible_duplicate', docDate: '2026-12-09', createdAt: '2026-12-10T00:00:00Z' });
  const sameDay = mf('a', { docDate: '2026-12-09', supplier: 'מוניות-דמו', createdAt: '2026-12-02T00:00:00Z' });
  const dayBefore = mf('b', { docDate: '2026-12-08', createdAt: '2026-12-01T00:00:00Z' });
  const far = mf('c', { docDate: '2026-12-06' });
  const otherTotal = mf('d', { docDate: '2026-12-09', totalAgorot: 4251 });
  const otherSup = mf('e', { docDate: '2026-12-09', supplier: 'ספק אחר' });
  const hidden = mf('g', { docDate: '2026-12-09', hidden: true });
  const dup = mf('h', { docDate: '2026-12-09', duplicateOf: 'x' });
  const own = mf('i', { docDate: '2026-12-09', reviewReason: 'own_document' });
  assert.equal(possibleDuplicateOf(f, [f, far, otherTotal, otherSup, hidden, dup, own, dayBefore, sameDay])?.id, 'a', 'the same day first');
  assert.equal(possibleDuplicateOf(f, [f, far, dayBefore])?.id, 'b', 'a day apart');
  assert.equal(possibleDuplicateOf(f, [f, far, otherTotal, otherSup, hidden, dup, own]), null);
  // the same date apart from the month's end
  assert.equal(possibleDuplicateOf(mf('f', { docDate: '2027-01-01' }), [mf('z', { docDate: '2026-12-31' })])?.id, 'z');
  // nothing to pair on: no supplier, no total (or 0), no date
  assert.equal(possibleDuplicateOf(mf('f', { supplier: null }), [sameDay]), null);
  assert.equal(possibleDuplicateOf(mf('f', { totalAgorot: null }), [mf('a', { totalAgorot: null })]), null);
  assert.equal(possibleDuplicateOf(mf('f', { totalAgorot: 0 }), [mf('a', { totalAgorot: 0 })]), null);
  assert.equal(possibleDuplicateOf(mf('f', { docDate: null }), [mf('a', { docDate: null })]), null);
  // the oldest of two the same distance away
  assert.equal(possibleDuplicateOf(f, [mf('q', { docDate: '2026-12-10', createdAt: '2026-12-05T00:00:00Z' }), mf('p', { docDate: '2026-12-08', createdAt: '2026-12-04T00:00:00Z' })])?.id, 'p');
  assert.equal(isPossibleDuplicate(f), true);
  assert.equal(isPossibleDuplicate(sameDay), false);
});
