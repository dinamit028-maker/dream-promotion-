/**
 * QA of 2.169.1 — a forwarded mail's own Date: header is drawn on the PDF of its body ("התקבל: <day in Israel>"): the same .eml
 * again is the same bytes, the same words on another day are another file, no / bad Date — a PDF with no date line. Through the
 * webhook's own code on the fake. The PDF's text is read with pdftotext (poppler-utils). Synthetic data only.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb, type Bucket } from './mail-invoices-model';
import { withLinkApprove } from './mail-link-approve-model';
import { receive, retryMessages } from '../src/lib/server/mail-invoices';
import { mimeFiles } from '../src/lib/server/mail-mime';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1';
const OWNER = 'a0000000-0000-4000-8000-000000000001';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
const FROM = 'בעלת העסק <owner.demo@mail.example.test>';
const RECEIPT = 'קבלה על תשלום לפרסום\nסה"כ שולם 3,058.00 ₪\nמזהה עסקה DEMO-REF-1\nזו לא חשבונית';
const RAW_URL = 'https://files.resend.example/raw/1';

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any, code = '';
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => { for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = () => {}; });
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
beforeEach(async () => {
  mailModel.v9800 = true; mailModel.v10300 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active' }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, current_business_id: BIZ }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  withLinkApprove(fake);
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  code = (await db.rpc('mail_invoice_inbox_open_as', { p_user: OWNER, p_business: BIZ })).data as string;
});

/** a forwarded mail with the receipt only in its text; `date` — its Date: header lines as written (null — none) */
const eml = (date: string | null, words = RECEIPT) => Buffer.from([
  'From: Demo Ads <receipts@ads.example.test>', 'To: owner.demo@mail.example.test', 'Subject: Demo receipt',
  ...(date === null ? [] : [`Date: ${date}`]), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: base64', '', Buffer.from(words, 'utf8').toString('base64'), ''].join('\r\n'));

function resend(emls: Uint8Array[], raw?: Uint8Array) {
  const files = new Map<string, Uint8Array>();
  if (raw) files.set(RAW_URL, raw);
  const get = async (p: string) => {
    if (!p.includes('/attachments')) {
      return { status: 200, json: { html: null, text: 'fwd', headers: { 'content-type': raw ? 'multipart/mixed' : 'multipart/alternative' }, ...(raw ? { raw: { download_url: RAW_URL } } : {}) } };
    }
    return { status: 200, json: { has_more: false, data: emls.map((b, i) => { const url = `https://files.resend.example/e/${i}`; files.set(url, b);
      return { id: `att_${i}`, filename: `forwarded-${i}.eml`, content_type: 'message/rfc822', size: b.length, content_disposition: 'attachment', download_url: url }; }) } };
  };
  return { get, download: async (u: string) => files.get(u)! };
}
const deps = { lookup: async () => [{ address: '203.0.113.10', family: 4 }], request: async () => new Response(null, { status: 404 }) };
async function arrive(id: string, emls: Uint8Array[], raw?: Uint8Array) {
  const event = { type: 'email.received', created_at: '2026-12-20T08:00:00.000Z', data: { email_id: id, created_at: '2026-12-20T08:00:00.000Z',
    from: FROM, to: [`${code}@${DOMAIN}`], received_for: [], subject: 'Fwd: Demo receipt', attachments: [], message_id: `<${id}@example.test>` } };
  const res = await receive(event as any, { db, env: ENV, ...resend(emls, raw), until: Date.now() + 40_000, linkDeps: deps as any });
  assert.equal(res.status, 200);
}
const files = () => (tables.mail_invoice_files ?? []) as any[];
const msgs = () => tables.mail_invoice_messages;
const bytesOf = (f: any): Uint8Array => {
  const v: any = bucket.get(f.storage_path) ?? [...bucket.entries()].find(([k]) => k.endsWith(f.storage_path))?.[1];
  assert.ok(v, `the file is in the storage: ${f.storage_path}`);
  return v.bytes ?? v.body ?? v;
};
const pdfText = (f: any) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'qa-date-'));
  try { const p = path.join(dir, 'a.pdf'); writeFileSync(p, bytesOf(f)); return execFileSync('pdftotext', ['-layout', p, '-']).toString(); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const dayOf = (f: any) => (pdfText(f).match(/\d{1,2}[./]\d{1,2}[./]\d{4}/g) ?? []);
const oneBody = () => { assert.deepEqual(files().map((f) => [f.source, f.content_type]), [['body', 'application/pdf']]); return files()[0]; };

test('a Date: header — its day is on the PDF, in Israel (23:30 UTC in summer and in winter — the next day)', async () => {
  await arrive('em_a', [eml('Wed, 12 Aug 2026 23:30:00 +0000')]);
  assert.deepEqual(dayOf(oneBody()), ['13.08.2026']);
  assert.match(pdfText(files()[0]), /התקבל|לבקתה/);
  await arrive('em_b', [eml('Thu, 31 Dec 2026 22:30:00 +0000')]);
  assert.equal(files().length, 2);
  assert.deepEqual(dayOf(files()[1]), ['01.01.2027']);
});

test('the same .eml forwarded twice — the same bytes, a duplicate (one file)', async () => {
  const one = eml('Wed, 12 Aug 2026 09:30:00 +0300');
  await arrive('em_a', [one]);
  await arrive('em_b', [one]);
  oneBody();
  assert.equal(bucket.size, 1);
  assert.deepEqual(msgs().map((m) => m.status), ['received', 'received']);
  assert.ok(msgs()[1].duplicate_file_ids?.includes(files()[0].id), 'the second mail points at the first file');
});

test('the same words, another Date: — two files, each with its own day (in one mail and in two)', async () => {
  await arrive('em_a', [eml('Wed, 12 Aug 2026 09:30:00 +0300'), eml('Sat, 12 Sep 2026 09:30:00 +0300')]);
  assert.equal(files().length, 2);
  await arrive('em_b', [eml('Mon, 12 Oct 2026 09:30:00 +0300')]);
  assert.deepEqual(files().map((f) => dayOf(f).join()), ['12.08.2026', '12.09.2026', '12.10.2026']);
});

for (const [name, date] of [['no Date: header', null], ['an empty one', ''], ['words', 'not a date'], ['before 2000', 'Mon, 1 Jan 1990 00:00:00 +0000'],
  ['far in the future', 'Fri, 1 Jan 2100 00:00:00 +0000']] as const) {
  test(`${name} — the PDF is still made, with no date line; again — a duplicate`, async () => {
    assert.equal(mimeFiles(eml(date)).dates[0], '');
    await arrive('em_a', [eml(date)]);
    const f = oneBody();
    assert.deepEqual(dayOf(f), []);
    assert.ok(pdfText(f).includes('DEMO-REF-1'));
    assert.doesNotMatch(pdfText(f), /התקבל|לבקתה/);
    await arrive('em_b', [eml(date)]);
    oneBody();
  });
}

for (const [name, date] of [
  ['folded over three lines (space and tab)', 'Wed,\r\n 12 Aug 2026\r\n\t23:30:00 +0000'],
  ['folded right after the colon', '\r\n Wed, 12 Aug 2026 23:30:00 +0000'],
  ['a zone comment', 'Wed, 12 Aug 2026 23:30:00 +0000 (UTC)'],
  ['a nested comment first, folded', '(sent (demo))\r\n Wed, 12 Aug 2026 23:30:00 +0000'],
  ['no weekday, two-digit year, GMT', '12 Aug 26 23:30:00 GMT'],
] as const) {
  test(`an odd Date: header — ${name}`, async () => {
    await arrive('em_a', [eml(date)]);
    assert.deepEqual(dayOf(oneBody()), ['13.08.2026']);
  });
}

test('the Date: of the outer mail is never the forwarded one\'s; the forwarded mails only in the raw message get their own', async () => {
  const inner = (d: string) => `--b\r\nContent-Type: message/rfc822\r\n\r\n${eml(d).toString('latin1')}\r\n`;
  const raw = Buffer.from(`From: owner.demo@mail.example.test\r\nDate: Sun, 20 Dec 2026 10:00:00 +0200\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n`
    + `${inner('Wed, 12 Aug 2026 09:30:00 +0300')}${inner('Sat, 12 Sep 2026 09:30:00 +0300')}--b--\r\n`, 'latin1');
  await arrive('em_raw', [], raw);
  assert.deepEqual(files().map((f) => [f.source, dayOf(f).join()]), [['body', '12.08.2026'], ['body', '12.09.2026']]);
});

test('"שמירה כ-PDF" (the re-open pass, a mail kept before migration 10300) — the Date: day is drawn too', async () => {
  const atts = [eml('Wed, 12 Aug 2026 23:30:00 +0000')];
  mailModel.v10300 = false;
  try { await arrive('em_old', atts); } finally { mailModel.v10300 = true; }
  assert.deepEqual([msgs()[0].status, msgs()[0].reason, files().length], ['no_file', 'body_invoice', 0]);
  const token = `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: OWNER })).toString('base64url')}.sig`;
  const { POST } = await import('../src/app/api/mail-invoices/route');
  const res = await POST(new Request('http://localhost/api/mail-invoices', { method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' },
    body: JSON.stringify({ action: 'message.bodyAgain', id: msgs()[0].id }) }));
  assert.equal(res.status, 200);
  await retryMessages(db, { env: ENV, ...resend(atts), until: Date.now() + 40_000, linkDeps: deps as any });
  assert.deepEqual(dayOf(oneBody()), ['13.08.2026']);
});
