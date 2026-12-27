/**
 * 2.162.0 QA — the bulk forward of old invoices and month vs month, tried to break: the server end to end on the model of the
 * database's functions; a fake Resend that pages its list like the real API (limit ≤ 100, has_more). Every value invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailServerDb, type Bucket } from './mail-invoices-model';
import { PDF, message, type Part } from './mail-eml-fixture';
import { MAX_BULK_FILES, receive, retryMessages, runAi } from '../src/lib/server/mail-invoices';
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
    if (!a || a.fail) throw new Error('download');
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

test('bulk: 150 forwarded mails in one mail (the list is paged by 100) — every invoice kept', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const r = resend(Array.from({ length: 150 }, (_, i) => eml(i)));
  await receive(event('em_150', address), deps(r));
  assert.equal(files().length, 150);
});

test('bulk: 100 forwarded mails at ~0.8 s each — the webhook and the timer\'s 3 retries finish all of them', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const clock = { t: Date.now() };
  const r = resend(Array.from({ length: 100 }, (_, i) => eml(i)), { cost: 800, clock });
  await runToEnd(r, clock, address, 'em_slow');
  assert.deepEqual({ files: files().length, status: msg('em_slow').status, reason: msg('em_slow').reason }, { files: 100, status: 'received', reason: null });
});

test('bulk resume: stopped by time, finished by the timer — nothing skipped, nothing twice', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const clock = { t: Date.now() };
  const atts = Array.from({ length: 30 }, (_, i) => (i % 3 === 0
    ? { filename: `m${i}.eml`, content_type: 'message/rfc822', bytes: Buffer.from(message('two', [pdfPart('a.pdf', `a${i}`), pdfPart('b.pdf', `b${i}`)])) } : eml(i)));
  const r = resend(atts, { cost: 1500, clock });
  await runToEnd(r, clock, address, 'em_res');
  assert.equal(files().length, 40);
  assert.equal(new Set(files().map((f) => f.sha256)).size, 40);
  assert.equal(bucket.size, 40, 'no orphan objects');
  assert.equal(msg('em_res').status, 'received');
});

test('bulk: one forwarded mail that never downloads (over the size cap / a broken link) does not block the ones after it', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const clock = { t: Date.now() };
  const atts = Array.from({ length: 10 }, (_, i) => eml(i));
  atts[2].fail = true;
  await runToEnd(resend(atts, { clock }), clock, address, 'em_bad');
  assert.equal(files().length, 9);
});

test('duplicates: inside one forwarded mail, between two forwarded mails, and in a later mail — one file, one object', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const same = (name: string): Att => ({ filename: name, content_type: 'message/rfc822', bytes: Buffer.from(message('s', [pdfPart('a.pdf', 'same'), pdfPart('b.pdf', 'same')])) });
  await receive(event('em_d1', address), deps(resend([same('1.eml'), same('2.eml'), { filename: 'x.pdf', content_type: 'application/pdf', bytes: PDF('same') }])));
  assert.equal(files().length, 1); assert.equal(bucket.size, 1);
  assert.equal(msg('em_d1').status, 'received');
  await receive(event('em_d2', address), deps(resend([same('1.eml')])));
  assert.equal(files().length, 1); assert.equal(bucket.size, 1);
  assert.deepEqual([msg('em_d2').status, msg('em_d2').reason], ['received', 'duplicate']);
});

test('raw fallback (no attachments listed): 80 forwarded mails in the raw message — every invoice kept', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const raw = Buffer.from(message('Fwd', Array.from({ length: 80 }, (_, i) => ({ type: 'message/rfc822', raw: `Content-Type: message/rfc822\r\n\r\n${emlText(i).replaceAll('b-outer-1', `b-in-${i}`)}` }))));
  await receive(event('em_raw', address), deps(resend([], { raw })));
  assert.equal(files().length, 80);
});

test('raw fallback: Resend answers 500 for the message — kept as a failure for the timer, not "no file" for good', async () => {
  const address = `${await open()}@${DOMAIN}`;
  await receive(event('em_500', address), deps(resend([], { messageStatus: 500 })));
  assert.equal(msg('em_500').status, 'failed', `got ${msg('em_500').status} / ${msg('em_500').reason}`);
});

test('the limit of files of one bulk forward holds across retries', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const clock = { t: Date.now() };
  const atts = Array.from({ length: 20 }, (_, i) => ({ filename: `m${i}.eml`, content_type: 'message/rfc822',
    bytes: Buffer.from(message('many', Array.from({ length: 20 }, (_, k) => pdfPart(`${k}.pdf`, `${i}-${k}`)))) }));
  await runToEnd(resend(atts, { cost: 2500, clock }), clock, address, 'em_cap');
  assert.ok(files().length <= MAX_BULK_FILES, `${files().length} files kept, the cap is ${MAX_BULK_FILES}`);
});

test('sending the old invoices again (as the screen says): 90 already kept and 10 new at the end — the new ones get in', async () => {
  const address = `${await open()}@${DOMAIN}`;
  const clock = { t: Date.now() };
  await receive(event('em_first', address), deps(resend(Array.from({ length: 90 }, (_, i) => eml(i)))));
  assert.equal(files().length, 90);
  await runToEnd(resend(Array.from({ length: 100 }, (_, i) => eml(i)), { cost: 800, clock }), clock, address, 'em_again');
  assert.equal(files().length, 100);
});

test('the AI cap with 100 files: stops at the cap, the rest "skipped_quota", the model never called past it', async () => {
  const address = `${await open()}@${DOMAIN}`;
  await receive(event('em_ai', address), deps(resend(Array.from({ length: 100 }, (_, i) => eml(i)))));
  assert.equal(files().length, 100);
  let allowed = 0, calls = 0;
  (globalThis as any).__DP_TEST_QUOTA_DB__ = { rpc: async (fn: string) => fn === 'ai_spend_check'
    ? { data: allowed++ < 7 ? { allowed: true, month: '2026-12', hold_id: null, alerts_due: [] } : { allowed: false, reason: 'business_cap', month: '2026-12', hold_id: null, alerts_due: [] }, error: null }
    : { data: null, error: null } };
  (globalThis as any).__DP_TEST_AI_FETCH__ = async () => { calls++; return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-x', stop_reason: 'end_turn',
    content: [{ type: 'text', text: JSON.stringify({ supplierName: 'ספק דמו', total: 10 }) }], usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  for (let i = 0; i < 40; i++) await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
  assert.equal(calls, 7);
  assert.equal(files().filter((f) => f.ai_status === 'skipped_quota').length, 93);
  delete (globalThis as any).__DP_TEST_QUOTA_DB__; delete (globalThis as any).__DP_TEST_AI_FETCH__;
});

// ---- hostile .eml ---------------------------------------------------------------------------------------------------------------
const timed = (name: string, input: string, maxMs: number) => {
  const b = Buffer.from(input, 'latin1'); const t0 = performance.now(); const r = mimeFiles(b); const ms = performance.now() - t0;
  orig.log(`  [time] ${name}: ${(b.length / 1e6).toFixed(1)} MB, ${ms.toFixed(0)} ms, files ${r.files.length}, truncated ${r.truncated}`);
  assert.ok(ms < maxMs, `${name}: ${ms.toFixed(0)} ms`);
  return r;
};
test('hostile: 200KB headers (one line, folded, many parameters, RFC 2047 openers) and 25MB inputs — time', () => {
  const n = 200_000;
  timed('one long header', `X-A: ${'a'.repeat(n)}\r\n\r\n`, 200);
  timed('folded header', `Content-Type: text/plain\r\n${' a\r\n'.repeat(n / 4)}\r\n`, 200);
  timed('many params', `Content-Type: application/pdf; ${'a=1;'.repeat(n / 4)}\r\n\r\nx`, 200);
  timed('2047 openers', `Content-Type: application/pdf; name="${'=?utf-8?q?'.repeat(n / 10)}"\r\n\r\nx`, 500);
  timed('unterminated quote', `Content-Type: application/pdf; name="${'\\'.repeat(n)}\r\n\r\nx`, 200);
  const mb = 25 * 1024 * 1024;
  timed('25MB of newlines', '\n'.repeat(mb), 5000);
  timed('25MB of "--" lines in multipart', `Content-Type: multipart/mixed; boundary=b\n\n${'--c\n'.repeat(mb / 4)}`, 5000);
  timed('25MB base64 attachment', `Content-Type: application/pdf\nContent-Transfer-Encoding: base64\n\n${`${'QUFB'.repeat(19)}\n`.repeat(Math.floor(mb / 77))}`, 3000);
  timed('25MB qp "="', `Content-Type: application/pdf\nContent-Transfer-Encoding: quoted-printable\n\n${'=\n'.repeat(mb / 2)}`, 5000);
  let deep = '';
  for (let i = 0; i < 8; i++) deep += `Content-Type: multipart/mixed; boundary=b${i}\n\n--b${i}\n`;
  timed('8 nested levels over 25MB', deep + 'x\n'.repeat(mb / 2), 20000);
});
test('hostile: nested eml, many parts, bad charsets, path names, NUL', () => {
  const inner = emlText(1);
  const wrap = (x: string, b: string) => message('w', [{ type: 'x', raw: `Content-Type: message/rfc822\r\n\r\n${x}` }], b);
  assert.equal(mimeFiles(Buffer.from(wrap(wrap(inner, 'n2'), 'n3'))).files.length, 0, 'two levels deep is not opened');
  assert.equal(mimeFiles(Buffer.from(wrap(inner, 'n2'))).files.length, 1);
  const many = mimeFiles(Buffer.from(message('p', Array.from({ length: 5000 }, (_, i) => pdfPart(`${i}.pdf`, `${i}`)))));
  assert.ok(many.files.length <= 60 && many.truncated);
  for (const [disp, want] of [['filename="../../x.pdf"', 'x.pdf'], ['filename="..\\\\..\\\\x.pdf"', 'x.pdf'], ["filename*=UTF-8''..%2F..%2Fx.pdf", 'x.pdf'], ["filename*=UTF-8''a%00b.pdf", 'a b.pdf'],
    ["filename*=no-such-charset''a.pdf", 'a.pdf'], ['filename="=?no-such?B?YS5wZGY=?="', 'a.pdf']]) {
    const f = mimeFiles(Buffer.from(message('n', [{ type: 'application/pdf', disposition: `attachment; ${disp}`, bytes: PDF('n') }]))).files[0];
    assert.equal(f.filename, want, disp);
    assert.ok(!/[\/\\\u0000]/.test(f.filename));
  }
  assert.ok(MIME_HEADER_MAX > 0);
});
test('a hostile name never reaches the storage path', async () => {
  const address = `${await open()}@${DOMAIN}`;
  await receive(event('em_path', address), deps(resend([{ filename: '../../../etc/x.eml', content_type: 'message/rfc822', bytes: Buffer.from(message('n', [pdfPart('../../x.pdf', 'p')])) }])));
  assert.match(files()[0].storage_path, new RegExp(`^${BIZ}/\\d{4}-\\d{2}/[0-9a-f-]{36}\\.pdf$`));
  assert.equal(files()[0].filename, 'x.pdf');
});
test('a long Hebrew name split into two RFC 2047 words is joined without a space (RFC 2047 §6.2)', () => {
  const w = (s: string) => `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
  const f = mimeFiles(Buffer.from(message('n', [{ type: 'application/pdf', disposition: `attachment;\r\n filename="${w('חשבו')}\r\n ${w('נית.pdf')}"`, bytes: PDF('n') }]))).files[0];
  assert.equal(f.filename, 'חשבונית.pdf');
});

// ---- month vs month ---------------------------------------------------------------------------------------------------------------
test('compare: agorot, a credit month, a month with no data, estimates marked, another currency out of the total', () => {
  const row = (month: string, category: string, total: number, est = 0, foreign = 0, n = 1) => ({ month, category, files: n, total_agorot: total, estimates: est, foreign_files: foreign, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 0 });
  const s = summariesFromDb([row('2026-12', 'utilities', 10, 1), row('2026-12', 'cleaning', -8000), row('2026-12', 'other', 0, 0, 1), row('2026-11', 'utilities', 20), row('2026-09', 'other', 100)]);
  const c = compareMonths(s, '2026-12');
  assert.equal(c.prev, '2026-11');
  assert.deepEqual(c.rows.map((r) => [r.key, r.cur, r.prev, r.diff, r.estimate]), [['cleaning', -8000, 0, -8000, false], ['utilities', 10, 20, -10, true]]);
  assert.deepEqual(c.total, { cur: -7990, prev: 20, diff: -8010, estimate: true });
  assert.equal(shekelsShort(-8000), '\u200e-₪80');
  assert.equal(shekelsShort(-10), '₪0');
  assert.equal(changeText(-8010), '▼ ₪80');
  assert.equal(compareMonths(s, '2026-01').prev, '2025-12');
  const four = lastMonths(s, '2026-12', 4);
  assert.deepEqual(four.months, ['2026-09', '2026-10', '2026-11', '2026-12']);
  assert.deepEqual(four.totals, [100, 0, 20, -7990]);
});
