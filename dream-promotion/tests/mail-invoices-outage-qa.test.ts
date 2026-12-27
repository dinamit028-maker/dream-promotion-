/**
 * 2.162.0 QA, second round (07d99bf) — failures that pass with time: the server end to end on the model of the
 * database's functions; a fake Resend that pages its list like the real API (limit ≤ 100, has_more). Every value invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailServerDb, type Bucket } from './mail-invoices-model';
import { PDF, message, type Part } from './mail-eml-fixture';
import { DownloadError, MAX_BULK_FILES, receive, retryMessages, runAi } from '../src/lib/server/mail-invoices';
import { MIME_HEADER_MAX, mimeFiles } from '../src/lib/server/mail-mime';
import { changeText, compareMonths, lastMonths, shekelsShort, summariesFromDb } from '../src/features/mail-invoices/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OWNER = 'a0000000-0000-4000-8000-000000000001';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-key').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any;
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => { for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = () => {}; });
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_AI_FETCH__; delete (globalThis as any).__DP_TEST_QUOTA_DB__; delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
beforeEach(() => {
  tables = { businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }], profiles: [{ id: OWNER }] };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
});
const open = async () => (await db.rpc('mail_invoice_inbox_open_as', { p_user: OWNER, p_business: BIZ })).data as string;

type Att = { filename: string; content_type: string; bytes: Uint8Array; fail?: boolean };
/** a clock: each download costs `cost` ms */
function resend(atts: Att[], o: { cost?: number; clock?: { t: number }; raw?: Uint8Array; messageStatus?: number } = {}) {
  const downloads: string[] = [];
  const get = async (p: string) => {
    const u = new URL(p, 'https://api.resend.example');
    if (!u.pathname.endsWith('/attachments')) {
      if (o.messageStatus) return { status: o.messageStatus, json: null };
      return { status: 200, json: { subject: 'x', raw: o.raw ? { download_url: 'raw' } : null } };
    }
    const limit = Math.min(100, Number(u.searchParams.get('limit') ?? 20));
    const after = u.searchParams.get('after');
    const list = atts.map((a, i) => ({ id: `att_${String(i).padStart(4, '0')}`, filename: a.filename, content_type: a.content_type, size: a.bytes.length, content_disposition: 'attachment', download_url: `f/${i}` }));
    const from = after ? list.findIndex((a) => a.id === after) + 1 : 0;
    return { status: 200, json: { object: 'list', has_more: from + limit < list.length, data: list.slice(from, from + limit) } };
  };
  const download = async (u: string) => {
    downloads.push(u);
    if (o.clock) o.clock.t += o.cost ?? 0;
    if (u === 'raw') return o.raw!;
    const a = atts[Number(u.slice(2))];
    if (!a || a.fail) throw new DownloadError('download 503', true);
    return a.bytes;
  };
  return { get, download, downloads };
}
const pdfPart = (name: string, body: string): Part => ({ type: 'application/pdf', disposition: `attachment; filename="${name}"`, bytes: PDF(body) });
const emlText = (i: number, body = `invoice ${i}`) => message(`inv ${i}`, [{ type: 'text/plain', text: 'מצורף' }, pdfPart(`inv-${i}.pdf`, body)]);
const eml = (i: number, body?: string): Att => ({ filename: `m${i}.eml`, content_type: 'message/rfc822', bytes: Buffer.from(emlText(i, body)) });
const event = (id: string, to: string) => ({ type: 'email.received', data: { email_id: id, created_at: '2026-12-10T08:00:00.000Z', from: 'owner@example.test', to: [to], received_for: [], subject: 'Fwd' } });
const files = () => tables.mail_invoice_files ?? [];
const msg = (id: string) => tables.mail_invoice_messages.find((m) => m.provider_email_id === id)!;
const deps = (r: ReturnType<typeof resend>) => ({ db, env: ENV, get: r.get, download: r.download, until: Date.now() + 60_000 });
/** as Vercel runs it: the webhook (45 s), then the timer (32 s of retries) until it has nothing */
async function runToEnd(r: ReturnType<typeof resend>, clock: { t: number }, address: string, id: string) {
  const now = () => clock.t;
  await receive(event(id, address), { db, env: ENV, get: r.get, download: r.download, until: clock.t + 45_000, now });
  for (let i = 0; i < 6; i++) { clock.t += 120_000; await retryMessages(db, { env: ENV, get: r.get, download: r.download, until: clock.t + 32_000, now }); }
}

test('a passing outage of the file host (every download fails for one run) — the forwarded mails are not given up for good', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const atts = Array.from({ length: 10 }, (_, i) => eml(i));
  atts.forEach((a) => { a.fail = true; });                       // the host is down now
  const clock = { t: Date.now() };
  const r = resend(atts, { clock });
  const now = () => clock.t;
  await receive(event('em_out', address), { db, env: ENV, get: r.get, download: r.download, until: clock.t + 45_000, now });
  atts.forEach((a) => { a.fail = false; });                      // and back a few minutes later
  for (let i = 0; i < 4; i++) { clock.t += 120_000; await retryMessages(db, { env: ENV, get: r.get, download: r.download, until: clock.t + 32_000, now }); }
  assert.equal(files().length, 10, `status ${msg('em_out').status} / ${msg('em_out').reason}, skipped ${msg('em_out').skipped_files}`);
});

test('one direct attachment that never downloads, beside forwarded mails — the forwarded mails are still kept', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const clock = { t: Date.now() };
  const atts: Att[] = [{ filename: 'broken.pdf', content_type: 'application/pdf', bytes: PDF('broken'), fail: true }, eml(1), eml(2)];
  await runToEnd(resend(atts, { clock }), clock, address, 'em_direct');
  assert.equal(files().length, 2, `status ${msg('em_direct').status} / ${msg('em_direct').reason}`);
});
