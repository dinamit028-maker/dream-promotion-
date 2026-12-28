/**
 * 2.164.0 QA, round 3 — a possible duplicate a person kept ("זו חשבונית אחרת") is still the original of a later automatic
 * duplicate; a re-read that finds nothing does not hold the next one for 24 hours. Over the model of 9900; every value invented.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb } from './mail-invoices-model';

const BIZ = 'b0000000-0000-4000-8000-0000000000d4', OWNER = 'a0000000-0000-4000-8000-0000000000d1';
const M = 'c0000000-0000-4000-8000-0000000000d1';
let tables: Record<string, any[]>, db: any;
before(() => {
  mailModel.v9900 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, current_business_id: BIZ }],
    mail_invoice_messages: [{ id: M, business_id: BIZ, provider_email_id: 'qa2', status: 'received', received_at: '2026-12-02T08:00:00Z', duplicate_file_ids: [], files_count: 3 }],
    mail_invoice_files: [], mail_invoice_reread_runs: [],
  };
  const fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  db = mailServerDb(fake as any, new Map());
});
after(() => { mailModel.v9900 = true; });

const file = (n: number) => {
  const f = { id: `d0000000-0000-4000-8000-00000000000${n}`, business_id: BIZ, message_id: M, storage_path: `${BIZ}/2026-12/x${n}.pdf`, filename: `qa${n}.pdf`,
    content_type: 'application/pdf', size: 100 + n, sha256: String(n).repeat(64), month: '2026-12', category: null, supplier: null, doc_date: null, total_agorot: null, currency: 'ILS',
    ai_status: 'pending', ai_attempts: 0, hidden: false, edited_fields: [], duplicate_of: null, review_reason: null, supplier_tax_id: null, invoice_number: null, doc_type: null,
    created_at: `2026-12-02T08:0${n}:00Z` };
  tables.mail_invoice_files.push(f);
  return f;
};
const read = (id: string, number: string | null) => db.rpc('mail_invoice_file_ai_finish', { p_file: id, p_status: 'done', p_supplier: 'ספק דמו', p_doc_date: '2026-12-05',
  p_total_agorot: 5900, p_currency: 'ILS', p_category: 'business', p_error: null, p_supplier_tax_id: null, p_invoice_number: number, p_doc_type: number ? 'receipt' : null,
  p_before_vat_agorot: null, p_vat_agorot: null });
const rereadAll = () => db.rpc('mail_invoice_files_reread_all_as', { p_user: OWNER, p_business: BIZ });

test('a re-read that finds nothing does not lock; "זו חשבונית אחרת" leaves the file an original for a later same-number copy', async () => {
  assert.equal(Number((await rereadAll()).data), 0);
  assert.equal(tables.mail_invoice_reread_runs.length, 0, 'nothing found — not held for 24 hours');
  const a = file(1), b = file(2);
  await read(a.id, '11'); await read(b.id, null);
  assert.equal(b.review_reason, 'possible_duplicate');
  const r = await db.rpc('mail_invoice_file_edit_as', { p_user: OWNER, p_business: BIZ, p_file: b.id, p_patch: { duplicate_of: null } });
  assert.equal(r.error, null);
  assert.equal(b.review_reason, null);
  assert.deepEqual(b.edited_fields, ['not_possible_duplicate'], 'the marker only — never duplicate_of');
  Object.assign(b, { invoice_number: '22' });
  const c = file(3);
  await read(c.id, '22');
  assert.equal(c.duplicate_of, b.id, 'still an original for an automatic duplicate');
});
