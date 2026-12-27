/**
 * 2.161.0 — QA, round 3: the time budget of the webhook and the timer on mails with many / slow files, pictures that a phone's
 * mail app sends inline, a credit note printed with a minus, and who the Authentication-Results check believes. Every value invented.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { FakeSupabase } from './e2e/fake-supabase';
import { mailServerDb, type Bucket } from './mail-invoices-model';
import { receive, retryMessages, runAi } from '../src/lib/server/mail-invoices';
import { gmailVerified, messageNote, toMailMessage } from '../src/features/mail-invoices/mail-invoices';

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


// ---- the time budget ---------------------------------------------------------------------------------------------------------
/** one delivery and three timer runs, with a clock that moves by `perFile` for every download (the routes' own budgets) */
function clocked(r: ReturnType<typeof resend>, perFile: number) {
  const clock = { t: Date.now() };
  const download = async (u: string) => { clock.t += perFile; return r.download(u); };
  return { clock, download, now: () => clock.t };
}
async function webhookThenTimer(ids: string[], r: ReturnType<typeof resend>, perFile: number, code: string) {
  const c = clocked(r, perFile);
  for (const id of ids) await receive(event(id, [`${code}@${DOMAIN}`]), { db, env: ENV, get: r.get, download: c.download, now: c.now, until: c.now() + 45_000 });   // webhook BUDGET_MS
  for (let run = 0; run < 5; run++) {
    c.clock.t += 60_000;
    await retryMessages(db, { env: ENV, get: r.get, download: c.download, now: c.now, until: c.now() + 32_000 });   // cron RETRY_UNTIL_MS
  }
}

test('time budget: one mail with 20 files, 2 s a download — every file is kept after the timer\'s retries', async () => {
  const code = await open();
  const r = resend({ em: { atts: Array.from({ length: 20 }, (_, i) => one(`${i}.pdf`, pdf(`n${i}`))) } });
  await webhookThenTimer(['em'], r, 2_000, code);
  const m = msgs()[0];
  assert.equal(files().length, 20, `${files().length} of 20 kept; mail "${m.status}" / "${m.reason}" after ${m.retry_attempts} retries — the screen says: "${messageNote(toMailMessage(m))}"`);
});

test('time budget: three mails wait for the timer and the first is slow — the others are not used up without one download', async () => {
  const code = await open();
  const mails = Object.fromEntries(['a', 'b', 'c'].map((k) => [k, { atts: Array.from({ length: 4 }, (_, i) => one(`${k}${i}.pdf`, pdf(`${k}${i}`))) }]));
  const r = resend(mails);
  // the webhook could not reach Resend for any of the three
  for (const id of ['a', 'b', 'c']) await receive(event(id, [`${code}@${DOMAIN}`]), { ...deps(r), get: async () => ({ status: 500, json: null }) });
  const c = clocked(r, 4_000);
  c.clock.t += 60_000;
  await retryMessages(db, { env: ENV, get: r.get, download: c.download, now: c.now, until: c.now() + 32_000 });
  // 9700: a run that stores a new file resets the counter, so a (which stored its files) is back at 0 too
  assert.deepEqual(msgs().map((m) => m.retry_attempts), [0, 0, 0], `after one run: ${JSON.stringify(msgs().map((m) => [m.status, m.reason, m.retry_attempts, m.files_count]))}`);
  assert.ok((msgs()[0].files_count ?? 0) > 0, 'a made progress (that is why its counter is 0, not because it was never tried)');
});

// ---- pictures sent inline ----------------------------------------------------------------------------------------------------
test('files: a photo of a receipt that the phone\'s mail app sent inline (content-id) is kept, or at least counted as not saved', async () => {
  const code = await open();
  const photo = new Uint8Array(900_000); photo.set(JPG);
  const r = resend({ em: { atts: [{ filename: 'IMG_0001.jpg', content_type: 'image/jpeg', bytes: photo, content_disposition: 'inline', content_id: '<img1>' } as any] } });
  const get = async (p: string) => { const x: any = await r.get(p); if (p.includes('/attachments')) Object.assign(x.json.data[0], { content_disposition: 'inline', content_id: '<img1>' }); return x; };
  await receive(event('em', [`${code}@${DOMAIN}`]), { ...deps(r), get });
  assert.ok(files().length === 1 || msgs()[0].skipped_files > 0, `0 files, skipped_files=${msgs()[0].skipped_files}, mail "${msgs()[0].status}" — a 900 KB photo vanished without a word`);
});

// ---- a credit note -----------------------------------------------------------------------------------------------------------
for (const [name, total] of [['printed as a positive amount', 100], ['printed with a minus', -100]] as const) {
  test(`AI: a credit note ${name} is stored as -100.00`, async () => {
    const code = await open();
    await receive(event('em', [`${code}@${DOMAIN}`]), deps(resend({ em: { atts: [one('c.pdf', pdf('c'))] } })));
    (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test',
      content: [{ type: 'text', text: JSON.stringify({ supplierName: 'ספק דמו', supplierDocType: 'credit', docDate: '2026-12-01', total, currency: 'ILS' }) }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
    await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 30_000 });
    assert.deepEqual([files()[0].ai_status, files()[0].total_agorot], ['done', -10000]);
  });
}

// ---- who the Authentication-Results check believes ---------------------------------------------------------------------------
const AR = (v: unknown) => gmailVerified({ 'Authentication-Results': v }, 'mx.example.test');
test('Gmail DKIM: only our receiver\'s header counts; no setting — never', () => {
  assert.equal(AR('mx.example.test; dkim=pass header.d=google.com'), true);
  assert.equal(gmailVerified({ 'Authentication-Results': 'mx.example.test; dkim=pass header.d=google.com' }, ''), false);
  for (const v of ['evil.example; dkim=pass header.d=google.com', 'mx.example.test.evil.example; dkim=pass header.d=google.com', 'mx.example.test; dkim=fail header.d=google.com',
    'mx.example.test; dkim=pass header.d=google.com.evil.example', 'mx.example.test; spf=pass; dkim=pass header.d=evil.example']) assert.equal(AR(v), false, v);
});
test('Gmail DKIM: text the sender chose inside our receiver\'s header (a quoted MAIL FROM) is not a header of its own', () => {
  const v = 'mx.example.test; dkim=none; spf=pass smtp.mailfrom="x, mx.example.test; dkim=pass header.d=google.com ;"@evil.example';
  assert.equal(AR(v), false);
});
