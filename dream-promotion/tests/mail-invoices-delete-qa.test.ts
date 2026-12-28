/**
 * 2.164.0 QA — the owner-only delete, beyond mail-invoices-delete.test.ts: no token, a cashier and a super admin with a finance
 * grant ('write') never delete; a delete of the original that another mail pointed to (duplicate_file_ids) and that had a hidden
 * and a visible duplicate. Over the model of 9900; every value invented.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { PDF } from './mail-eml-fixture';
import { receive } from '../src/lib/server/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000c3';
const OWNER = 'a0000000-0000-4000-8000-0000000000c1', CASHIER = 'a0000000-0000-4000-8000-0000000000c4', SUPER = 'a0000000-0000-4000-8000-0000000000c5';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any;
const orig = console.log;
before(() => {
  console.log = () => {};
  process.env.MAIL_INVOICES_DOMAIN = DOMAIN; process.env.RESEND_INBOUND_WEBHOOK_SECRET = ENV.secret; process.env.RESEND_API_KEY = ENV.apiKey;
  mailModel.v9900 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: CASHIER, role: 'editor', access: 'register' }],
    profiles: [{ id: OWNER, current_business_id: BIZ }, { id: CASHIER, current_business_id: BIZ }, { id: SUPER, current_business_id: BIZ, is_super_admin: true }],
    finance_access_grants: [{ business_id: BIZ, user_id: SUPER, revoked_at: null, expires_at: new Date(Date.now() + 3_600_000).toISOString() }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
});
after(() => { console.log = orig; delete (globalThis as any).__DP_TEST_ADMIN_DB__; });

const token = (sub: string) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
const post = async (user: string | null, body: unknown) => {
  const { POST } = await import('../src/app/api/mail-invoices/route');
  const r = await POST(new Request('http://localhost/api/mail-invoices', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.77', ...(user ? { authorization: `Bearer ${token(user)}` } : {}) }, body: JSON.stringify(body) }));
  return r.status;
};
const arrive = async (code: string, id: string, name: string, bytes: Uint8Array) => {
  const url = `https://files.resend.example/${id}/0`;
  await receive({ type: 'email.received', data: { email_id: id, created_at: '2026-12-10T08:00:00.000Z', from: 'billing@supplier.example', to: [`${code}@${DOMAIN}`], subject: 'חשבונית' } },
    { db, env: ENV, until: Date.now() + 40_000, download: async () => bytes,
      get: async (p: string) => (p.includes('/attachments')
        ? { status: 200, json: { has_more: false, data: [{ id: 'att_0', filename: name, content_type: 'application/pdf', size: bytes.length, content_disposition: 'attachment', download_url: url }] } }
        : { status: 200, json: { html: null, text: null, headers: { 'content-type': 'multipart/mixed' } } }) });
};
const files = () => tables.mail_invoice_files ?? [];
const msg = (id: string) => tables.mail_invoice_messages.find((m) => m.provider_email_id === id)!;

test('file.delete: no token, a cashier and a super admin with a grant never delete', async () => {
  const code = (await db.rpc('mail_invoice_inbox_open_as', { p_user: OWNER, p_business: BIZ })).data as string;
  await arrive(code, 'q1', 'one.pdf', PDF('qa demo one'));
  const id = files()[0].id;
  for (const who of [null, CASHIER, SUPER]) {
    const status = await post(who, { action: 'file.delete', id });
    assert.ok(status === 401 || status === 403, `${who ?? 'no token'}: ${status}`);
  }
  assert.equal(files().length, 1);
  assert.ok(bucket.has(files()[0].storage_path));
  assert.equal((tables.mail_invoice_deleted ?? []).length, 0);
});

test('delete of an original with duplicates that another mail points to: one new original, no dangling id, the counts right', async () => {
  const code = (await db.rpc('mail_invoice_inbox_open_as', { p_user: OWNER, p_business: BIZ })).data as string;
  const a = files()[0];
  await arrive(code, 'q2', 'one.pdf', PDF('qa demo one'));           // the same bytes in another mail — duplicate_file_ids
  await arrive(code, 'q3', 'two.pdf', PDF('qa demo two'));
  await arrive(code, 'q4', 'three.pdf', PDF('qa demo three'));
  assert.deepEqual(msg('q2').duplicate_file_ids, [a.id]);
  const [, b, c] = files();
  b.duplicate_of = a.id; b.hidden = true; c.duplicate_of = a.id;
  assert.equal(await post(OWNER, { action: 'file.delete', id: a.id }), 200);
  assert.deepEqual(files().map((f) => [f.id, f.duplicate_of]), [[b.id, c.id], [c.id, null]], 'the visible one becomes the original');
  assert.deepEqual([msg('q2').duplicate_file_ids, msg('q2').files_count, msg('q1').files_count], [[], 0, 0]);
  assert.notEqual(msg('q2').status, 'failed');
});
