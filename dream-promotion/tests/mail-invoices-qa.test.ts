/**
 * 2.161.0 — QA: "חשבוניות מהמייל" tried from the outside (the webhook's signature, the address lookup, retries and dedupe, the
 * file filters, Gmail's confirmation, the limits, the AI's respect for a person's values, who may call which route, the ZIP's
 * names and CSV, and what reaches the console). Same model of migration 9600 as mail-invoices-server.test.ts; the database's own
 * rules are proven on Postgres (tests/sql). Every value invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import JSZip from 'jszip';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailServerDb, type Bucket } from './mail-invoices-model';
import { receive, runAi, verifySignature } from '../src/lib/server/mail-invoices';
import { codesFor, isGmailConfirmation, parseAmount, parseGmailConfirmation } from '../src/features/mail-invoices/mail-invoices';

const BIZ = 'b0000000-0000-4000-8000-0000000000a1', OTHER = 'b0000000-0000-4000-8000-0000000000b2';
const uid = (n: number) => `a0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
const OWNER = uid(1), EDITOR = uid(2), VIEWER = uid(3), CASHIER = uid(4), CALENDAR = uid(5), AGENDA = uid(6), LIMITED = uid(7), SA = uid(8), SA_NOGRANT = uid(9), OTHER_OWNER = uid(10), STRANGER = uid(11);
const DOMAIN = 'invoices.example.test';
const KEY = Buffer.from('made-up-webhook-key-for-qa');
const ENV = { domain: DOMAIN, secret: `whsec_${KEY.toString('base64')}`, apiKey: 're_qa_not_real', authservId: 'mx.example.test' };
const enc = (s: string) => new TextEncoder().encode(s);
const pdf = (s: string) => enc(`%PDF-1.4 ${s}`);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

let tables: Record<string, any[]>, fake: FakeSupabase, bucket: Bucket, db: any;
const logs: string[] = [];
const orig = { log: console.log, error: console.error, warn: console.warn };
before(() => {
  for (const k of ['log', 'error', 'warn'] as const) (console as any)[k] = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
  process.env.MAIL_INVOICES_DOMAIN = DOMAIN; process.env.RESEND_INBOUND_WEBHOOK_SECRET = ENV.secret; process.env.RESEND_API_KEY = ENV.apiKey;
});
after(() => { Object.assign(console, orig); delete (globalThis as any).__DP_TEST_ADMIN_DB__; delete (globalThis as any).__DP_TEST_AI_FETCH__; });
beforeEach(() => {
  const m = (user_id: string, role: string, access = 'full', extra: object = {}) => ({ business_id: BIZ, user_id, role, access, ...extra });
  tables = {
    businesses: [{ id: BIZ, name: 'עסק דמו', status: 'active', paid_until: null, grace_days: 0 }, { id: OTHER, name: 'עסק דמו 2', status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [m(OWNER, 'owner'), m(EDITOR, 'editor'), m(VIEWER, 'viewer'), m(CASHIER, 'editor', 'register'), m(CALENDAR, 'editor', 'calendar'),
      m(AGENDA, 'editor', 'agenda'), m(LIMITED, 'editor', 'full', { locations: [BIZ] }), { business_id: OTHER, user_id: OTHER_OWNER, role: 'owner', access: 'full' }],
    profiles: [OWNER, EDITOR, VIEWER, CASHIER, CALENDAR, AGENDA, LIMITED, OTHER_OWNER, STRANGER].map((id) => ({ id }))
      .concat([{ id: SA, is_super_admin: true }, { id: SA_NOGRANT, is_super_admin: true }] as any),
    finance_access_grants: [{ id: 'g1', business_id: BIZ, user_id: SA, revoked_at: null, expires_at: '2099-01-01T00:00:00Z' }],
  };
  fake = new FakeSupabase(tables as any, { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  fake.mailInvoices9600 = true;
  bucket = new Map();
  db = mailServerDb(fake as any, bucket);
  db.auth.admin.mfa = { listFactors: async () => ({ data: { factors: [] }, error: null }) };   // no MFA factor (else the super admin fails closed)
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  logs.length = 0;
});

const open = async (biz = BIZ, user = OWNER) => (await db.rpc('mail_invoice_inbox_open_as', { p_user: user, p_business: biz })).data as string;
type Att = { filename: string; content_type: string; size?: number; bytes: Uint8Array };
function resend(mails: Record<string, { atts?: Att[]; text?: string; html?: string; headers?: Record<string, string> }>) {
  const files = new Map<string, Uint8Array>();
  const get = async (p: string) => {
    const m = /^\/emails\/receiving\/([^/?]+)(\/attachments)?/.exec(p)!;
    const mail = mails[decodeURIComponent(m[1])];
    if (!mail) return { status: 404, json: null };
    if (!m[2]) return { status: 200, json: { subject: 'x', text: mail.text ?? '', html: mail.html ?? '', headers: mail.headers ?? null } };
    return { status: 200, json: { data: (mail.atts ?? []).map((a, i) => { const url = `https://files.resend.example/${m[1]}/${i}`; files.set(url, a.bytes);
      return { id: `a${i}`, filename: a.filename, content_type: a.content_type, size: a.size ?? a.bytes.length, download_url: url }; }) } };
  };
  return { get, download: async (u: string) => files.get(u)! };
}
const event = (id: string, to: string[], o: Record<string, unknown> = {}) => ({ type: 'email.received',
  data: { email_id: id, created_at: '2026-12-10T08:00:00.000Z', from: 'ספק סודי <secret-sender@supplier.example>', to, subject: 'נושא סודי 4321.99', ...o } });
const deps = (r: ReturnType<typeof resend>) => ({ db, env: ENV, ...r, until: Date.now() + 30_000 });
const one = (name: string, bytes: Uint8Array, content_type = 'application/pdf', size?: number): Att => ({ filename: name, content_type, bytes, ...(size === undefined ? {} : { size }) });
const files = () => tables.mail_invoice_files ?? [];
const msgs = () => tables.mail_invoice_messages ?? [];

// ---- signature ---------------------------------------------------------------------------------------------------------------
const body = '{"type":"email.received"}';
const now = 1_800_000_000_000, ts = now / 1000;
const mac = (id: string, t: number | string, b: string, key: Buffer = KEY) => `v1,${createHmac('sha256', key).update(`${id}.${t}.${b}`).digest('base64')}`;
const H = (prefix: string, id: string, t: number | string, sig: string) => new Headers({ [`${prefix}-id`]: id, [`${prefix}-timestamp`]: String(t), [`${prefix}-signature`]: sig });

test('signature: both header families, several v1 entries, skew, tamper, wrong secret, missing headers', () => {
  const check = (h: Headers, b = body, secret = ENV.secret) => verifySignature(b, h, secret, now);
  for (const p of ['webhook', 'svix']) {
    assert.equal(check(H(p, 'm1', ts, mac('m1', ts, body))), 'ok', p);
    for (const k of ['id', 'timestamp', 'signature']) { const h = H(p, 'm1', ts, mac('m1', ts, body)); h.delete(`${p}-${k}`); assert.equal(check(h), 'missing', `${p} without ${k}`); }
  }
  assert.equal(check(H('webhook', 'm1', ts, `v1,AAAA v2,BBBB ${mac('m1', ts, body)}`)), 'ok', 'the good one is not the first');
  assert.equal(check(H('webhook', 'm1', ts, mac('m1', ts, body).replace('v1,', 'v2,'))), 'bad', 'only v1');
  assert.equal(check(H('webhook', 'm1', ts, mac('m1', ts, body)), `${body} `), 'bad', 'tampered');
  assert.equal(check(H('webhook', 'm2', ts, mac('m1', ts, body))), 'bad', 'another id');
  assert.equal(check(H('webhook', 'm1', ts, mac('m1', ts, body, Buffer.from('wrong')))), 'bad');
  assert.equal(check(H('webhook', 'm1', ts, 'v1,')), 'bad');
  for (const [d, want] of [[-300, 'ok'], [300, 'ok'], [-301, 'stale'], [301, 'stale']] as const) assert.equal(check(H('webhook', 'm1', ts + d, mac('m1', ts + d, body))), want, `skew ${d}`);
  for (const bad of ['abc', '1.8e9', `${ts} `, `-${ts}`, '']) assert.notEqual(check(H('webhook', 'm1', bad, mac('m1', bad, body))), 'ok', `timestamp "${bad}"`);
  assert.equal(check(H('webhook', 'm1', ts, mac('m1', ts, body)), body, ''), 'no_secret');
});

test('signature: a replay of a delivered call inside 5 minutes changes nothing (one mail, one file)', async () => {
  const code = await open();
  const r = resend({ em: { atts: [one('a.pdf', pdf('a'))] } });
  for (let i = 0; i < 3; i++) assert.equal((await receive(event('em', [`${code}@${DOMAIN}`]), deps(r))).status, 200);
  assert.deepEqual([msgs().length, files().length, bucket.size], [1, 1, 1]);
});

// ---- the address -------------------------------------------------------------------------------------------------------------
test('address: case, "Name <addr>", plus-addressing; never another domain or a look-alike', () => {
  const c = 'abcde12345';
  for (const a of [`${c}@${DOMAIN}`, `${c.toUpperCase()}@${DOMAIN.toUpperCase()}`, `${c}+x@${DOMAIN}`, `"שם" <${c}@${DOMAIN}>`, ` ${c}@${DOMAIN} `]) assert.deepEqual(codesFor([a], DOMAIN), [c], a);
  for (const a of [`${c}@evil-${DOMAIN}`, `${c}@sub.${DOMAIN}`, `${c}@${DOMAIN}.evil.example`, `${c}@example.test`, `x${c}@${DOMAIN}`, `${c}.x@${DOMAIN}`, c, `@${DOMAIN}`, `${c}@${DOMAIN} <z@other.example>`]) {
    assert.deepEqual(codesFor([a], DOMAIN), [], a);
  }
});

test('address: two businesses on one mail (to + received_for) get it each in its own folder; a repeated address once', async () => {
  const a = await open(), b = await open(OTHER, OTHER_OWNER);
  const r = resend({ em: { atts: [one('a.pdf', pdf('a'))] } });
  const res = await receive(event('em', [`${a}@${DOMAIN}`, `${a}+2@${DOMAIN}`, 'owner@gmail.example'], { received_for: [`${b.toUpperCase()}@${DOMAIN}`] }), deps(r));
  assert.deepEqual(res.body, { ok: true, businesses: 2 });
  assert.deepEqual(files().map((f) => f.business_id).sort(), [BIZ, OTHER].sort());
  assert.ok(files().every((f) => f.storage_path.startsWith(`${f.business_id}/`)));
});

// ---- retries and dedupe ------------------------------------------------------------------------------------------------------
test('dedupe: two mails with the same file racing (by_sha said "not there") — the unused upload is removed', async () => {
  const code = await open();
  await receive(event('em_1', [`${code}@${DOMAIN}`]), deps(resend({ em_1: { atts: [one('a.pdf', pdf('same'))] } })));
  const blind = { rpc: (fn: string, a: any) => (fn === 'mail_invoice_file_by_sha' ? Promise.resolve({ data: null, error: null }) : db.rpc(fn, a)), from: db.from.bind(db), storage: db.storage };
  await receive(event('em_2', [`${code}@${DOMAIN}`]), { ...deps(resend({ em_2: { atts: [one('b.pdf', pdf('same'))] } })), db: blind as any });
  assert.deepEqual([files().length, bucket.size], [1, 1]);
  assert.ok(bucket.has(files()[0].storage_path), 'the kept object is the registered one');
});

test('retry after the first delivery died mid-download (function timeout / crash): the retry must still keep the file', async () => {
  const code = await open();
  const r = resend({ em: { atts: [one('a.pdf', pdf('a'))] } });
  // the first delivery never gets past the download — as a serverless function killed at maxDuration
  void receive(event('em', [`${code}@${DOMAIN}`]), { ...deps(r), download: () => new Promise<Uint8Array>(() => {}) });
  await new Promise((ok) => setTimeout(ok, 200));
  assert.equal(msgs().length, 1, 'the first delivery registered the mail');
  const again = await receive(event('em', [`${code}@${DOMAIN}`]), deps(r));
  assert.ok(files().length === 1 || again.status !== 200,
    `the retry answered ${again.status} with ${files().length} files; the mail is "${msgs()[0].status}" with files_count ${msgs()[0].files_count} — the invoice is lost and nothing shows it`);
});

test('retry after "failed" could not be written (database hiccup): the retry must still keep the file', async () => {
  const code = await open();
  const r = resend({ em: { atts: [one('a.pdf', pdf('a'))] } });
  const hiccup = { rpc: (fn: string, a: any) => (fn === 'mail_invoice_message_finish' ? Promise.resolve({ data: null, error: { code: '08006' } }) : db.rpc(fn, a)), from: db.from.bind(db), storage: db.storage };
  const first = await receive(event('em', [`${code}@${DOMAIN}`]), { ...deps(r), db: hiccup as any, download: async () => { throw new Error('net'); } });
  assert.equal(first.status, 503);
  const again = await receive(event('em', [`${code}@${DOMAIN}`]), deps(r));
  assert.ok(files().length === 1 || again.status !== 200, `the retry answered ${again.status} with ${files().length} files`);
});

// ---- the files ---------------------------------------------------------------------------------------------------------------
test('files: the bytes decide — a PDF named jpg is kept as PDF; HTML as PDF, zero bytes and > 15 MB (claimed small) are not kept', async () => {
  const code = await open();
  const big = new Uint8Array(15 * 1024 * 1024 + 1); big.set(enc('%PDF-1.4 '));
  const r = resend({ em: { atts: [one('scan.jpg', pdf('renamed'), 'image/jpeg'), one('x.pdf', enc('<!doctype html><script>1</script>')),
    one('empty.pdf', new Uint8Array()), one('big.pdf', big, 'application/pdf', 1000), one('p.pdf', JPG)] } });
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(r));
  assert.deepEqual(files().map((f) => [f.filename, f.content_type, f.storage_path.split('.').pop()]), [['scan.jpg', 'application/pdf', 'pdf'], ['p.pdf', 'image/jpeg', 'jpg']]);
});

test('files: more than 20 attachments — the first 20 only', async () => {
  const code = await open();
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(resend({ em: { atts: Array.from({ length: 25 }, (_, i) => one(`${i}.pdf`, pdf(`n${i}`))) } })));
  assert.deepEqual([files().length, msgs()[0].files_count], [20, 20]);
});

test('files: a real PDF that the sender\'s system labelled application/octet-stream is kept', async () => {
  const code = await open();
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(resend({ em: { atts: [one('invoice.pdf', pdf('octet'), 'application/octet-stream')] } })));
  assert.equal(files().length, 1, `mail status "${msgs()[0]?.status}" — the screen says there was no file`);
});

// ---- Gmail -------------------------------------------------------------------------------------------------------------------
test('Gmail: English and Hebrew confirmations, plain and HTML-only', async () => {
  assert.deepEqual(parseGmailConfirmation('(#615243870) Gmail Forwarding Confirmation\nConfirmation code: 615243870\nhttps://mail-settings.google.com/mail/vf-%5Bdemo%5D-abc\nIf this was a mistake: https://mail-settings.google.com/mail/uf-cancel'),
    { code: '615243870', url: 'https://mail-settings.google.com/mail/vf-%5Bdemo%5D-abc' });
  for (const t of ['קוד אישור: 123456789', 'קוד האישור: 123456789', 'קוד אישור:\u200f 123456789', '(#123456789) אישור העברה ב-Gmail']) assert.equal(parseGmailConfirmation(t).code, '123456789', t);
  const code = await open();
  const html = '<div dir="rtl"><p>קוד אישור: <b>987654321</b></p><a href="https://mail-settings.google.com/mail/vf-he?a=1&amp;b=2">אישור</a></div>';
  // signed by Google (DKIM — the receiver's Authentication-Results): the code and the link
  await receive(event('em_h', [`${code}@${DOMAIN}`], { from: 'צוות Gmail <Forwarding-NoReply@Google.com>', subject: 'אישור העברה' }),
    deps(resend({ em_h: { html, headers: { 'Authentication-Results': 'mx.example.test; dkim=pass header.d=google.com' } } })));
  const i = tables.mail_invoice_inboxes[0];
  assert.deepEqual([i.gmail_confirm_code, i.gmail_confirm_url], ['987654321', 'https://mail-settings.google.com/mail/vf-he?a=1&b=2']);
  // the same mail WITHOUT the header (another business's address): the code is kept, never the link
  const code2 = await open(OTHER, OTHER_OWNER);
  await receive(event('em_h2', [`${code2}@${DOMAIN}`], { from: 'צוות Gmail <Forwarding-NoReply@Google.com>', subject: 'אישור העברה' }), deps(resend({ em_h2: { html } })));
  const i2 = tables.mail_invoice_inboxes.find((x) => x.business_id === OTHER)!;
  assert.deepEqual([i2.gmail_confirm_code, i2.gmail_confirm_url], ['987654321', null]);
});

test('Gmail: a look-alike sender is an ordinary mail; a link that is not on google.com is never kept', async () => {
  for (const from of ['forwarding-noreply@google.com.evil.example', 'forwarding-noreply@google.co', '"forwarding-noreply@google.com" <x@evil.example>', 'forwarding-noreply+x@google.com']) {
    assert.equal(isGmailConfirmation(from), false, from);
  }
  for (const u of ['http://mail.google.com/x', 'https://google.com.evil.example/x', 'https://evilgoogle.com/x', 'https://google.com@evil.example/x', 'https://mail.google.com:8443/x', 'https://evil.example/?https://x']) {
    assert.equal(parseGmailConfirmation(u).url, null, u);
  }
});

// ---- limits ------------------------------------------------------------------------------------------------------------------
test('limits: the 301st mail of a day is kept as "limit" with no file; past 400 not even the row', async () => {
  const code = await open();
  tables.mail_invoice_messages = Array.from({ length: 300 }, (_, i) => ({ id: `old-${i}`, business_id: BIZ, provider_email_id: `old_${i}`, status: 'no_file', reason: null, files_count: 0, duplicate_file_ids: [], created_at: new Date().toISOString() }));
  const r = resend({ em: { atts: [one('a.pdf', pdf('a'))] }, em2: { atts: [one('b.pdf', pdf('b'))] } });
  assert.equal((await receive(event('em', [`${code}@${DOMAIN}`]), deps(r))).status, 200);
  assert.deepEqual([msgs().at(-1)!.status, msgs().at(-1)!.reason, files().length, bucket.size], ['failed', 'limit', 0, 0]);
  for (let i = 301; i < 400; i++) msgs().push({ ...msgs()[0], id: `old-${i}`, provider_email_id: `old_${i}` });
  assert.equal((await receive(event('em2', [`${code}@${DOMAIN}`]), deps(r))).status, 200);
  assert.deepEqual([msgs().length, files().length], [400, 0]);
});

// ---- the AI and a person -----------------------------------------------------------------------------------------------------
test('AI: a value a person set — also cleared to empty — is never written over, also after "קריאה מחדש"', async () => {
  const code = await open();
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(resend({ em: { atts: [one('a.pdf', pdf('a'))] } })));
  const f = files()[0];
  f.ai_status = 'failed';
  await db.rpc('mail_invoice_file_edit_as', { p_user: OWNER, p_business: BIZ, p_file: f.id, p_patch: { supplier: null, total_agorot: 500, doc_date: '2026-09-02' } });
  await db.rpc('mail_invoice_file_reread_as', { p_user: OWNER, p_business: BIZ, p_file: f.id });
  (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test',
    content: [{ type: 'text', text: JSON.stringify({ supplierName: 'אחר', docDate: '2026-12-01', total: 999, mailCategory: 'cleaning', currency: 'USD' }) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
  const g = files()[0];
  assert.deepEqual([g.supplier, g.total_agorot, g.doc_date, g.month, g.category, g.currency], [null, 500, '2026-09-02', '2026-09', 'cleaning', 'USD']);
});

test('amounts typed by a person: agorot from text only', () => {
  for (const [s, want] of [['1,234.50', 123450], ['1234,5', 123450], ['₪ 80', 8000], ['80 ₪', 8000], ['0', 0], ['0.07', 7], ['1,234,567.89', 123456789], ['', null]] as const) assert.equal(parseAmount(s), want, s);
  for (const s of ['1.234,50', '12.345', '--5', 'abc', '1e3', '5-']) assert.ok(Number.isNaN(parseAmount(s)), s);
});

// ---- who may call what -------------------------------------------------------------------------------------------------------
const token = (sub: string) => `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.sig`;
let ip = 0;
const asUser = (user: string | null, url: string, b?: unknown) => new Request(`http://localhost/api/mail-invoices${url}`, {
  method: b === undefined ? 'GET' : 'POST', headers: { ...(user ? { authorization: `Bearer ${token(user)}` } : {}), 'content-type': 'application/json', 'x-forwarded-for': `10.9.${Math.floor(++ip / 250)}.${ip % 250}` },
  ...(b === undefined ? {} : { body: JSON.stringify(b) }) });

test('who: every route for every role (list, month, open, ZIP, folder ZIP, edit, hide, reread, the address)', async () => {
  const { GET, POST } = await import('../src/app/api/mail-invoices/route');
  const { GET: ZIP } = await import('../src/app/api/mail-invoices/zip/route');
  const code = await open();
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(resend({ em: { atts: [one('a.pdf', pdf('a'))] } })));
  const f = files()[0];
  const READ = ['list', 'month', 'open', 'zip', 'zipFolder'], WRITE = ['edit', 'hide', 'reread'], ADDR = ['inbox.open', 'inbox.replace'];
  const want: Record<string, [string, string[]]> = {
    owner: [OWNER, [...READ, ...WRITE, ...ADDR]], editor: [EDITOR, [...READ, ...WRITE]], viewer: [VIEWER, READ], cashier: [CASHIER, []], calendar: [CALENDAR, []],
    agenda: [AGENDA, []], 'limited to a location': [LIMITED, []], 'super admin with a grant': [SA, [...READ, ...WRITE]], 'super admin without a grant': [SA_NOGRANT, []], stranger: [STRANGER, []],
  };
  const wrong: string[] = [];
  for (const [who, [user, allowed]] of Object.entries(want)) {
    tables.profiles.find((p) => p.id === user)!.current_business_id = BIZ;
    (fake as any).opts.businessId = BIZ; (fake as any).opts.userId = user;
    const calls: Record<string, () => Promise<Response>> = {
      list: () => GET(asUser(user, '')), month: () => GET(asUser(user, '?month=2026-12')), open: () => POST(asUser(user, '', { action: 'file.open', id: f.id })),
      zip: () => ZIP(asUser(user, '/zip?month=2026-12')), zipFolder: () => ZIP(asUser(user, '/zip?month=2026-12&category=none')),
      edit: () => POST(asUser(user, '', { action: 'file.edit', id: f.id, category: '', supplier: '', docDate: '', total: '', currency: 'ILS' })),
      hide: () => POST(asUser(user, '', { action: 'file.hide', id: f.id, hidden: false })),
      reread: () => { f.ai_status = 'failed'; return POST(asUser(user, '', { action: 'file.reread', id: f.id })); },
      'inbox.open': () => POST(asUser(user, '', { action: 'inbox.open' })), 'inbox.replace': () => POST(asUser(user, '', { action: 'inbox.replace' })),
    };
    for (const [name, call] of Object.entries(calls)) {
      const res = await call(); await res.arrayBuffer();
      const ok = res.status === 200;
      if (ok !== allowed.includes(name)) wrong.push(`${who}: ${name} → ${res.status} (expected ${allowed.includes(name) ? '200' : 'a refusal'})`);
    }
  }
  for (const [name, res] of [['list', await GET(asUser(null, ''))], ['zip', await ZIP(asUser(null, '/zip?month=2026-12'))]] as const) if (res.status !== 401) wrong.push(`no token: ${name} → ${res.status}`);
  assert.deepEqual(wrong, []);
});

test('who: another business\'s owner reaches none of this business\'s file (open, edit, hide, reread, ZIP)', async () => {
  const { GET, POST } = await import('../src/app/api/mail-invoices/route');
  const { GET: ZIP } = await import('../src/app/api/mail-invoices/zip/route');
  const code = await open();
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(resend({ em: { atts: [one('a.pdf', pdf('a'))] } })));
  const f = files()[0];
  f.ai_status = 'failed';
  tables.profiles.find((p) => p.id === OTHER_OWNER)!.current_business_id = OTHER;
  (fake as any).opts.businessId = OTHER;
  for (const b of [{ action: 'file.open' }, { action: 'file.edit', category: '', supplier: 'x', docDate: '', total: '', currency: 'ILS' }, { action: 'file.hide', hidden: true }, { action: 'file.reread' }]) {
    const res = await POST(asUser(OTHER_OWNER, '', { ...b, id: f.id }));
    assert.ok([403, 404].includes(res.status), `${b.action} → ${res.status}`);
  }
  assert.equal((await ZIP(asUser(OTHER_OWNER, '/zip?month=2026-12'))).status, 404);
  assert.equal(((await (await GET(asUser(OTHER_OWNER, '?month=2026-12'))).json()) as any).files.length, 0);
  assert.deepEqual([f.supplier, f.hidden, f.ai_status], [null, false, 'failed']);
});

// ---- the ZIP -----------------------------------------------------------------------------------------------------------------
test('ZIP: hostile supplier names stay inside their folder; duplicates numbered; hidden and another business left out; CSV safe with a BOM', async () => {
  const { GET: ZIP } = await import('../src/app/api/mail-invoices/zip/route');
  const code = await open(), other = await open(OTHER, OTHER_OWNER);
  const names = ['../../../etc/passwd', '..\\..\\win', '/abs', '\u202Egpj.exe\u200F', '=HYPERLINK("http://evil.example","x")', '+1', '@SUM(A1)', '-2+3', 'כפול', 'כפול', 'CON', 'שם, עם "מרכאות"\nושורה', 'א'.repeat(120), 'מוסתר'];
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(resend({ em: { atts: names.map((_, i) => one(`${i}.pdf`, pdf(`f${i}`))) } })));
  await receive(event('emo', [`${other}@${DOMAIN}`]), deps(resend({ emo: { atts: [one('o.pdf', pdf('other business'))] } })));
  for (const [i, f] of files().filter((x) => x.business_id === BIZ).entries()) {
    await db.rpc('mail_invoice_file_edit_as', { p_user: OWNER, p_business: BIZ, p_file: f.id, p_patch: { supplier: names[i], doc_date: '2026-12-03', category: 'other', ...(names[i] === 'מוסתר' ? { hidden: true } : {}) } });
  }
  tables.profiles.find((p) => p.id === OWNER)!.current_business_id = BIZ;
  const res = await ZIP(asUser(OWNER, '/zip?month=2026-12'));
  assert.equal(res.status, 200);
  const zip = await JSZip.loadAsync(new Uint8Array(await res.arrayBuffer()));
  const entries = Object.values(zip.files).filter((e) => !e.dir).map((e: any) => String(e.unsafeOriginalName ?? e.name));
  assert.equal(entries.length, names.length - 1 + 1, 'every visible file of this business and the summary');
  for (const n of entries) {
    const parts = n.split('/');
    assert.ok(parts.length <= 2 && !parts.includes('..') && !parts.includes('.') && !n.startsWith('/') && !n.includes('\\') && !/[\u0000-\u001f\u200e\u200f\u202a-\u202e]/.test(n), JSON.stringify(n));
  }
  assert.equal(new Set(entries.map((n) => n.toLowerCase())).size, entries.length, 'no name twice');
  assert.ok(entries.some((n) => n.endsWith('כפול (2).pdf')));
  const raw = Buffer.from(await zip.file('סיכום.csv')!.async('uint8array'));
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const csv = raw.toString('utf8');
  for (const cell of ['"\'=HYPERLINK(', '"\'+1"', '"\'@SUM(A1)"', '"\'-2+3"']) assert.ok(csv.includes(cell), cell);
  assert.ok(!csv.includes('מוסתר') && !csv.includes('other business'));
});

// ---- the console -------------------------------------------------------------------------------------------------------------
test('the console: no sender, subject, file name, amount, address code or confirmation code — also on failures', async () => {
  const code = await open();
  const r = resend({ em: { atts: [one('שם-קובץ-סודי.pdf', pdf('a'))] }, emf: { atts: [one('secret-file.pdf', pdf('b'))] }, emg: { text: 'Confirmation code: 555666777\nhttps://mail-settings.google.com/mail/vf-SECRETLINK' } });
  await receive(event('em', [`${code}@${DOMAIN}`]), deps(r));
  await receive(event('emf', [`${code}@${DOMAIN}`]), { ...deps(r), download: async () => { throw new Error('secret-file.pdf failed'); } });
  await receive(event('emg', [`${code}@${DOMAIN}`], { from: 'forwarding-noreply@google.com' }), deps(r));
  await receive(event('emx', ['zzzzzzzzzz@' + DOMAIN]), deps(r));
  (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad secret-file.pdf' } }), { status: 400, headers: { 'content-type': 'application/json' } });
  await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
  const all = logs.filter((l) => l.startsWith('[mail-invoices]')).join('\n');
  assert.ok(all.length > 0);
  for (const s of ['secret-sender', 'supplier.example', 'סודי', 'secret-file', '4321.99', code, '555666777', 'SECRETLINK', 'zzzzzzzzzz']) assert.ok(!logs.join('\n').includes(s), `the console has "${s}"`);
});
