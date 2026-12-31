/**
 * 2.167.0 — QA: the server's path of a link's origin — a forwarded mail (".eml") with a link of an unknown vendor, through
 * receive() and the screen's route, on the model of the mail functions (+ tests/mail-link-origin-model.ts). Every value invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailModel, mailServerDb } from './mail-invoices-model';
import { withLinkOrigin, type OriginState } from './mail-link-origin-model';
import { receive } from '../src/lib/server/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OWNER = 'a0000000-0000-4000-8000-000000000001', VIEWER = 'a0000000-0000-4000-8000-000000000003';
const DOMAIN = 'invoices.example.test';
const ENV = { domain: DOMAIN, secret: `whsec_${Buffer.from('made-up-webhook-key-for-tests').toString('base64')}`, apiKey: 're_test_not_real', authservId: 'mx.example.test' };
/** strings of the forwarded mails that must never reach a log */
const PRIVATE = ['ספקית', 'זנגביל', 'quartz', 'papaya', 'billing@', 'unknown-vendor', 'walnut'];

let tables: Record<string, any[]>, db: any, origin: OriginState;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
before(() => { for (const k of ['log', 'error', 'warn', 'info', 'debug'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x) + String(x))).join(' ')); }; });
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; });
beforeEach(() => {
  mailModel.v9800 = true;
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active' }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: VIEWER, role: 'viewer', access: 'full' }],
    profiles: [{ id: OWNER }, { id: VIEWER }],
  };
  const fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  db = mailServerDb(fake as any, new Map());
  origin = withLinkOrigin(db, tables);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  logs.length = 0;
});

const word = (s: string) => `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`;
const eml = (from: string, subject: string | null, ...urls: string[]) => Buffer.from([
  `From: ${from}`, 'To: owner@example.test', ...(subject === null ? [] : [`Subject: ${subject}`]), 'MIME-Version: 1.0', 'Content-Type: text/html; charset=utf-8', '',
  `<p>שלום</p>${urls.map((u) => `<p><a href="${u}">לחץ לצפייה במסמך</a></p>`).join('')}`, '',
].join('\r\n'));
const A = eml(`${word('ספקית זנגביל')} <billing@quartz.example.test>`, word('חשבונית מס 000123 - papaya'), 'https://docs.unknown-vendor.example.test/d/1');
const B = eml('Walnut Demo <billing@walnut.example.test>', null, 'https://docs.unknown-vendor.example.test/d/2');

async function arrive(emls: Buffer[]) {
  const code = (await db.rpc('mail_invoice_inbox_open_as', { p_user: OWNER, p_business: BIZ })).data as string;
  const files = new Map<string, Uint8Array>();
  const get = async (p: string) => {
    if (!p.includes('/attachments')) return { status: 200, json: { html: null, text: 'forwarded', headers: { 'content-type': 'multipart/mixed' } } };
    return { status: 200, json: { has_more: false, data: emls.map((bytes, i) => { const url = `https://files.resend.example/e/${i}`; files.set(url, bytes);
      return { id: `att_${i}`, filename: `m${i}.eml`, content_type: 'message/rfc822', size: bytes.length, content_disposition: 'attachment', download_url: url }; }) } };
  };
  const asked: string[] = [];
  const at = '2026-12-01T08:00:00.000Z';
  const res = await receive({ type: 'email.received', created_at: at, data: { email_id: 'em_fwd', created_at: at, from: 'owner@example.test', to: [`${code}@${DOMAIN}`], subject: '' } },
    { db, env: ENV, get, download: async (u: string) => files.get(u)!, until: Date.now() + 40_000,
      linkDeps: { lookup: async () => [{ address: '203.0.113.10', family: 4 }], request: async (u: URL) => { asked.push(u.href); return new Response('no', { status: 404 }); } } });
  assert.equal(res.status, 200);
  assert.deepEqual(asked, [], 'an unknown vendor is never fetched');
}
const month = async (user = VIEWER) => {
  const { GET } = await import('../src/app/api/mail-invoices/route');
  const token = `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: user })).toString('base64url')}.sig`;
  const r = await GET(new Request('http://localhost/api/mail-invoices?month=2026-12', { headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': '198.51.100.7' } }));
  assert.equal(r.status, 200);
  return await r.json() as any;
};
const noPrivateInLogs = () => { for (const l of logs) for (const x of PRIVATE) assert.ok(!l.includes(x), `sender / subject / address in a log: ${l}`); };
const byUrl = (end: string) => tables.mail_invoice_links.find((l) => l.url.endsWith(end));

test('forwarded .eml, unknown vendor: each link row keeps its own forwarded mail\'s sender and subject; the screen gets them; nothing in a log', async () => {
  await arrive([A, B]);
  assert.equal(tables.mail_invoice_links.length, 2);
  assert.deepEqual([byUrl('/d/1')!.status, byUrl('/d/1')!.origin_from, byUrl('/d/1')!.origin_subject],
    ['needs_review', 'ספקית זנגביל <billing@quartz.example.test>', 'חשבונית מס 000123 - papaya']);
  assert.deepEqual([byUrl('/d/2')!.origin_from, byUrl('/d/2')!.origin_subject], ['Walnut Demo <billing@walnut.example.test>', ''], 'no Subject header: empty, not another mail\'s');
  const j = await month();
  const got = j.links.map((l: any) => [l.originFrom, l.originSubject]).sort();
  assert.deepEqual(got, [['Walnut Demo <billing@walnut.example.test>', ''], ['ספקית זנגביל <billing@quartz.example.test>', 'חשבונית מס 000123 - papaya']].sort());
  assert.ok(!JSON.stringify(j).includes('/d/1'), 'never the address');
  noPrivateInLogs();
});

test('before migration 10200: the links are registered as before, the list falls back to mail_invoice_links_as, asked once, nothing logged about it', async () => {
  origin.present = false;
  await arrive([A, B]);
  assert.equal(tables.mail_invoice_links.length, 2);
  assert.ok(tables.mail_invoice_links.every((l) => l.status === 'needs_review' && !l.origin_from && !l.origin_subject));
  assert.equal(origin.calls.filter((c) => c.fn === 'mail_invoice_link_origin').length, 1, 'turned off after the first "no such function"');
  assert.equal(tables.mail_invoice_messages[0].status, 'received');
  const j = await month();
  assert.equal(j.links.length, 2);
  assert.ok(j.links.every((l: any) => l.originFrom === '' && l.originSubject === ''));
  assert.ok(origin.calls.some((c) => c.fn === 'mail_invoice_links_with_origin_as'), 'the new list was tried first');
  assert.ok(!logs.some((l) => l.includes('link origin')));
  noPrivateInLogs();
});

test('another failure of the origin call: the link stays, the log has the error code only — never the database\'s message or the values', async () => {
  origin.fail = { code: 'XX000', message: 'failed for ספקית זנגביל <billing@quartz.example.test> papaya' };
  await arrive([A, B]);
  assert.equal(tables.mail_invoice_links.length, 2);
  assert.equal(tables.mail_invoice_messages[0].status, 'received');
  assert.deepEqual(logs.filter((l) => l.includes('link origin')), ['[mail-invoices] link origin failed XX000', '[mail-invoices] link origin failed XX000']);
  noPrivateInLogs();
});
