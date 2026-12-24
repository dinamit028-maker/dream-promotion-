/**
 * 2.155.0 — security hardening, phase 2 (synthetic data only):
 *  - the shared limiter of the public links (sf_rate_hit through the service-role client), and its fallback to memory;
 *  - the caps of a business on its public booking page (per hour, per phone per day) — over them nothing is written;
 *  - a booking never edits a contact that already has the phone (stage, name, note) — only links and adds a fixed line;
 *  - the one password rule in the sign-in form's logic;
 *  - Vercel BotID: nothing at all outside Vercel; a failed check lets the request through.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakedb';
import { israelParts } from '../src/lib/il-time';
import { MINUTE, capAllows, resetRateLimits, sharedHit, sharedKey, sharedRateLimited } from '../src/lib/server/rate-limit';
import { existingLeadNote, phonePattern } from '../src/lib/server/booking';
import { authPasswordProblem, explainAuthError } from '../src/features/auth/AuthForm';
import { BOTID_TIMEOUT_MS, botidOn, isBot } from '../src/lib/server/bot-check';
import { giveUpAfter, SLOW_TEXT_HE, SUBMIT_TIMEOUT_MS } from '../src/lib/give-up';
import { passwordProblem, weakPasswordError } from '../src/features/admin/business-state';
import { BOTID_PROTECT } from '../src/lib/botid-paths';
import { phoneDigits } from '../src/features/crm/crm';

const g = globalThis as any;
const from = (ip: string) => new Request('http://x', { headers: { 'x-forwarded-for': ip } });
beforeEach(() => resetRateLimits());

// ---------- the shared limiter ----------

test('the shared key: the route and a hash of the address — never the address itself, at most 200 characters', () => {
  const k = sharedKey('book-post', '203.0.113.7');
  assert.match(k, /^book-post\|[0-9a-f]{32}$/);
  assert.ok(!k.includes('203.0.113.7'));
  assert.equal(sharedKey('book-post', '203.0.113.7'), k, 'the same address, the same key');
  assert.notEqual(sharedKey('book-post', '203.0.113.8'), k);
  assert.ok(sharedKey('x'.repeat(400), '1.1.1.1').length <= 200);
});

test('the shared limiter: the database answers — its count decides, for all the instances together', async () => {
  const calls: any[] = [];
  let allow = true;
  g.__DP_TEST_ADMIN_DB__ = fakeDb({}, { rpc: { sf_rate_hit: (a: any) => { calls.push(a); return allow; } } });
  assert.equal(await sharedRateLimited(from('198.51.100.1'), 'r1', 10, MINUTE), null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].p_window, 60); assert.equal(calls[0].p_max, 10);
  assert.match(calls[0].p_key, /^r1\|[0-9a-f]{32}$/);
  allow = false;   // another instance already used the minute's limit
  const no = await sharedRateLimited(from('198.51.100.1'), 'r1', 10, MINUTE);
  assert.ok(no); assert.equal(no!.status, 429);
  assert.match((await no!.json()).message, /יותר מדי בקשות/);
  const after = Number(no!.headers.get('Retry-After'));
  assert.ok(after >= 1 && after <= 60, 'until the end of the database\'s window');
});

test('the shared limiter: the database fails — the memory limit still holds (never unlimited)', async () => {
  for (const db of [fakeDb({}), fakeDb({}, { rpc: { sf_rate_hit: () => { throw new Error('down'); } } }), fakeDb({}, { rpc: { sf_rate_hit: () => null } })]) {
    resetRateLimits();
    g.__DP_TEST_ADMIN_DB__ = db;
    for (let i = 0; i < 3; i++) assert.equal(await sharedRateLimited(from('198.51.100.2'), 'r2', 3, MINUTE), null);
    const no = await sharedRateLimited(from('198.51.100.2'), 'r2', 3, MINUTE);
    assert.equal(no?.status, 429, 'the 4th one in the minute is refused by the memory count');
  }
  g.__DP_TEST_ADMIN_DB__ = fakeDb({});
  assert.equal(await sharedHit('k', 60, 1), null, 'no such function = no answer');
  assert.equal(await capAllows('book-biz:x', 1, 3600), true, 'a cap without an answer lets the request through');
});

test('the shared limiter: memory first — over the memory limit the database is not asked', async () => {
  let n = 0;
  g.__DP_TEST_ADMIN_DB__ = fakeDb({}, { rpc: { sf_rate_hit: () => { n += 1; return true; } } });
  for (let i = 0; i < 2; i++) await sharedRateLimited(from('198.51.100.3'), 'r3', 2, MINUTE);
  assert.equal((await sharedRateLimited(from('198.51.100.3'), 'r3', 2, MINUTE))?.status, 429);
  assert.equal(n, 2);
});

// ---------- the booking page: caps and an existing contact ----------

const OWNER = 'owner-p2', BIZ = 'biz-p2';
const hours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [['09:00', '19:00']]]));
function world(rpc: Record<string, (a: any) => any> = {}) {
  const tables: Record<string, any[]> = {
    booking_settings: [{ user_id: OWNER, business_id: BIZ, slug: 'synthetic-p2', enabled: true, title: 'עסק לדוגמה', address: '', phone: '', message: '',
      slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30, closed_dates: [], hours }],
    booking_services: [{ id: 'svc-p2', user_id: OWNER, business_id: BIZ, name: 'טיפול לדוגמה', minutes: 30, price: 100, active: true, sort: 0 }],
    businesses: [{ id: BIZ, status: 'active' }],
    appointments: [],
    leads: [
      { id: 'lead-old', user_id: OWNER, business_id: BIZ, name: 'לקוחה קיימת', phone: '050-000-1111', status: 'נסגר', notes: 'הערה של העסק', created_at: '2026-01-01T00:00:00Z' },
      { id: 'lead-other', user_id: OWNER, business_id: 'biz-else', name: 'עסק אחר', phone: '0500001111', status: 'חדש', created_at: '2025-01-01T00:00:00Z' },
      { id: 'lead-near', user_id: OWNER, business_id: BIZ, name: 'מספר דומה', phone: '050-000-11112', status: 'חדש', created_at: '2025-06-01T00:00:00Z' },
    ],
    lead_activities: [],
  };
  g.__DP_TEST_ADMIN_DB__ = fakeDb(tables, { rpc });
  return tables;
}
const day = israelParts(Date.now() + 2 * 864e5).date;
const ctx = { params: Promise.resolve({ slug: 'synthetic-p2' }) };
const post = (body: any, ip = '192.0.2.10') => new Request('http://x/api/book/synthetic-p2', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body) });
async function freeStarts() {
  const slots = await import('../src/app/api/book/[slug]/slots/route');
  return ((await (await slots.GET(new Request(`http://x/s?service=svc-p2&date=${day}`), ctx)).json()).slots as any[]).map((s) => s.start);
}

test('phonePattern: every way of writing the phone matches the database filter; not a phone = no filter', () => {
  const p = phonePattern('+972 50-000-1111');
  for (const raw of ['050-000-1111', '0500001111', '+972500001111', '00972 50 000 1111', '972-50-0001111']) {
    const re = new RegExp(`^${p.replace(/%/g, '.*')}$`);
    assert.ok(re.test(raw), raw);
    assert.equal(phoneDigits(raw), phoneDigits('+972 50-000-1111'));
  }
  assert.equal(phonePattern('12345'), '');
  assert.equal(phonePattern('03-1234567'), '%3%1%2%3%4%5%6%7%', 'a landline: the digits after the 0');
});

test('booking: a contact with the same phone is only linked — its stage, name and notes stay; one fixed line on its card', async () => {
  const tables = world();
  const route = await import('../src/app/api/book/[slug]/route');
  const [start] = await freeStarts();
  const r = await route.POST(post({ serviceId: 'svc-p2', start, name: 'שם שהמבקר הקליד', phone: '+972 50 000 1111', note: 'טקסט חופשי של המבקר' }), ctx);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const lead = tables.leads.find((l) => l.id === 'lead-old');
  assert.deepEqual({ status: lead.status, name: lead.name, notes: lead.notes }, { status: 'נסגר', name: 'לקוחה קיימת', notes: 'הערה של העסק' });
  assert.equal(tables.leads.length, 3, 'no new contact');
  assert.equal(tables.appointments[0].lead_id, 'lead-old', 'the oldest contact of this business with the same phone key');
  assert.equal(tables.appointments[0].name, 'שם שהמבקר הקליד', 'the typed name stays on the appointment');
  assert.equal(tables.appointments[0].note, 'טקסט חופשי של המבקר', 'and the typed note');
  assert.equal(tables.lead_activities.length, 1);
  assert.equal(tables.lead_activities[0].body, existingLeadNote('טיפול לדוגמה'));
  assert.equal(tables.lead_activities[0].body, '📅 נקבע תור אונליין · טיפול לדוגמה');
  assert.ok(!JSON.stringify(tables.lead_activities).includes('טקסט חופשי'), 'nothing the visitor typed on the contact\'s card');
  assert.ok(!JSON.stringify(tables.leads).includes('שם שהמבקר הקליד'));
});

test('booking: a new phone makes a new contact, as before ("נקבע תור", the summary with the note)', async () => {
  const tables = world();
  const route = await import('../src/app/api/book/[slug]/route');
  const [start] = await freeStarts();
  const r = await route.POST(post({ serviceId: 'svc-p2', start, name: 'לקוח חדש', phone: '052-000-2222', note: 'בקשה' }), ctx);
  assert.equal(r.status, 200);
  const fresh = tables.leads.find((l) => l.phone === '052-000-2222');
  assert.ok(fresh); assert.equal(fresh.status, 'נקבע תור'); assert.equal(fresh.source, 'הזמנת תור אונליין');
  assert.equal(fresh.business_id, BIZ);
  assert.match(tables.lead_activities[0].body, /^נקבע תור אונליין: טיפול לדוגמה · .* · "בקשה"$/);
});

test('booking: the business\'s hourly cap — over it a polite 429 and nothing is written', async () => {
  const keys: string[] = [];
  const tables = world({ sf_rate_hit: (a: any) => { keys.push(a.p_key); return !a.p_key.startsWith('book-biz:'); } });
  const route = await import('../src/app/api/book/[slug]/route');
  const [start] = await freeStarts();
  const r = await route.POST(post({ serviceId: 'svc-p2', start, name: 'לקוח', phone: '052-000-3333' }), ctx);
  assert.equal(r.status, 429);
  const j = await r.json();
  assert.equal(j.code, 'busy'); assert.match(j.message, /נסו שוב מאוחר יותר/);
  assert.equal(tables.appointments.length, 0); assert.equal(tables.leads.length, 3); assert.equal(tables.lead_activities.length, 0);
  const biz = keys.find((k) => k.startsWith('book-biz:'));
  assert.equal(biz, `book-biz:${BIZ}`);
  assert.ok(keys.findIndex((k) => k.startsWith('book-phone:')) < keys.indexOf(biz!), 'the phone is counted before the business');
  const left = Number(r.headers.get('Retry-After'));
  assert.ok(left >= 1 && left <= 3600, 'Retry-After = the rest of the hour window');
});

test('booking: a phone\'s daily cap (the database\'s counter, hashed) — over it 429 and nothing is written', async () => {
  const seen: any[] = [];
  const tables = world({ sf_rate_hit: (a: any) => { seen.push(a); return !a.p_key.startsWith('book-phone:'); } });
  const route = await import('../src/app/api/book/[slug]/route');
  const [start] = await freeStarts();
  const r = await route.POST(post({ serviceId: 'svc-p2', start, name: 'לקוח', phone: '052-000-4444' }), ctx);
  assert.equal(r.status, 429);
  assert.equal((await r.json()).code, 'too_many');
  assert.equal(tables.appointments.length, 0); assert.equal(tables.leads.length, 3);
  const ph = seen.find((a) => a.p_key.startsWith('book-phone:'));
  assert.match(ph.p_key, new RegExp(`^book-phone:${BIZ}:[0-9a-f]{32}$`));
  assert.ok(!ph.p_key.includes('0520004444') && !ph.p_key.includes('972520004444'), 'the phone itself is not stored');
  assert.equal(ph.p_window, 86400); assert.equal(ph.p_max, 5);
  assert.ok(!seen.some((a) => a.p_key.startsWith('book-biz:')), 'a refused phone does not use up the business\'s hour');
  const left = Number(r.headers.get('Retry-After'));
  assert.ok(left >= 1 && left <= 86400);
});

test('booking: within the caps the database is asked for the address, the business and the phone', async () => {
  const seen: string[] = [];
  const tables = world({ sf_rate_hit: (a: any) => { seen.push(a.p_key); return true; } });
  const route = await import('../src/app/api/book/[slug]/route');
  const [start] = await freeStarts();
  assert.equal((await route.POST(post({ serviceId: 'svc-p2', start, name: 'לקוח', phone: '052-000-5555' }), ctx)).status, 200);
  assert.equal(tables.appointments.length, 1);
  assert.ok(seen.some((k) => k.startsWith('book-post|')), 'the address, shared');
  assert.ok(seen.some((k) => k.startsWith('book-biz:')));
  assert.ok(seen.some((k) => k.startsWith('book-phone:')));
});

// ---------- one password rule ----------

test('the sign-in form: a new account and a new password follow the one rule; signing in checks nothing', () => {
  assert.match(authPasswordProblem('up', 'abc123')!, /8 תווים/);
  assert.match(authPasswordProblem('up', 'abcdefgh')!, /אותיות וגם מספרים/);
  assert.match(authPasswordProblem('up', '12345678')!, /אותיות וגם מספרים/);
  assert.equal(authPasswordProblem('up', 'Synthetic2026'), null);
  assert.match(authPasswordProblem('newpass', 'short1', 'short1')!, /8 תווים/);
  assert.match(authPasswordProblem('newpass', 'Synthetic2026', 'Synthetic2027')!, /לא זהות/);
  assert.equal(authPasswordProblem('newpass', 'Synthetic2026', 'Synthetic2026'), null);
  assert.equal(authPasswordProblem('in', '123456'), null, 'an existing short password still signs in');
  assert.equal(authPasswordProblem('reset', ''), null);
  assert.match(explainAuthError('Password should be at least 8 characters.'), /8 תווים לפחות/);
  assert.match(explainAuthError('Password is known to be weak and easy to guess, please choose a different one.'), /דלפו/);
});

test('the password rule: 8+, at least one letter of any script and at least one digit', () => {
  assert.match(passwordProblem('!!!!!!!!')!, /אותיות וגם מספרים/, 'symbols only');
  assert.match(passwordProblem('abc-defg')!, /אותיות וגם מספרים/, 'letters and a symbol, no digit');
  assert.match(passwordProblem('1234-5678')!, /אותיות וגם מספרים/, 'digits and a symbol, no letter');
  assert.match(passwordProblem('שלוםשלום')!, /אותיות וגם מספרים/, 'Hebrew letters only');
  assert.equal(passwordProblem('שלום2026'), null, 'Hebrew letters count as letters');
  assert.equal(passwordProblem('Synthetic2026'), null);
  assert.equal(passwordProblem('a1!a1!a1'), null);
});

test('a weak / leaked password refused by the sign-in service — one Hebrew wording everywhere', async () => {
  assert.match(weakPasswordError('Password is known to be weak and easy to guess, please choose a different one.')!, /דלפו/);
  assert.match(weakPasswordError('Password has been pwned')!, /דלפו/);
  assert.match(weakPasswordError('Password should be at least 8 characters.')!, /8 תווים לפחות/);
  assert.equal(weakPasswordError('Email not confirmed'), null);
  assert.equal(weakPasswordError(undefined), null);
  const fs = await import('node:fs');
  const join = fs.readFileSync(new URL('../src/features/admin/JoinScreen.tsx', import.meta.url), 'utf8');
  assert.match(join, /weakPasswordError\(error\.message\)/, 'the invite page explains a refused password');
  const admin = fs.readFileSync(new URL('../src/app/api/admin/businesses/route.ts', import.meta.url), 'utf8');
  assert.ok((admin.match(/weakPasswordError\(/g) ?? []).length >= 3, 'create_user (both paths) and set_password');
});

test('a protected submit gives up after the timeout ("reload the page"), and passes a real answer through', async () => {
  assert.equal(SUBMIT_TIMEOUT_MS, 15_000);
  assert.match(SLOW_TEXT_HE, /רעננו את הדף/);
  let aborted = false;
  const slow = await giveUpAfter((signal) => new Promise((ok) => { signal.addEventListener('abort', () => { aborted = true; }); void ok; }), 20);
  assert.equal(slow, 'slow'); assert.equal(aborted, true, 'the request is aborted too');
  assert.equal(await giveUpAfter(async () => 'answer', 1000), 'answer');
});

// ---------- Vercel BotID ----------

test('BotID: off unless VERCEL=1 and BOTID=1; a failed check lets the request through', async () => {
  let asked = 0;
  const bot = async () => { asked += 1; return { isBot: true }; };
  const on = { VERCEL: '1', BOTID: '1' };
  assert.equal(await isBot({ env: {}, check: bot }), false);
  assert.equal(await isBot({ env: { VERCEL: '0', BOTID: '1' }, check: bot }), false);
  assert.equal(await isBot({ env: { VERCEL: '1' }, check: bot }), false, 'on Vercel but not switched on = off');
  assert.equal(await isBot({ env: { VERCEL: '1', BOTID: '0' }, check: bot }), false);
  assert.equal(await isBot({ env: { BOTID: '1' }, check: bot }), false, 'switched on but not on Vercel = off');
  assert.equal(asked, 0, 'never asked while off');
  assert.equal(botidOn(on), true); assert.equal(botidOn({ VERCEL: '1' }), false);
  assert.equal(await isBot({ env: on, check: bot }), true);
  assert.equal(await isBot({ env: on, check: async () => ({ isBot: false }) }), false);
  const err = console.error; const logged: string[] = []; console.error = (m: string) => { logged.push(m); };
  try {
    assert.equal(await isBot({ env: on, check: async () => { throw new Error('no OIDC'); } }), false, 'fails open');
    // a check that never answers: let through after the timeout, with a log line
    const t0 = Date.now();
    assert.equal(await isBot({ env: on, check: () => new Promise(() => {}), timeoutMs: 30 }), false);
    assert.ok(Date.now() - t0 < 1000);
    assert.ok(logged.includes('[botid] timeout'));
  } finally { console.error = err; }
  assert.equal(BOTID_TIMEOUT_MS, 2000);
  assert.equal(await isBot(), false, 'this process is not switched on');
});

test('BotID: the package itself answers "human" outside production, without the network', async () => {
  const { checkBotId } = await import('botid/server');
  const warn = console.warn; console.warn = () => {};
  try {
    assert.notEqual(process.env.NODE_ENV, 'production');
    const r = await checkBotId();
    assert.equal(r.isBot, false); assert.equal(r.isHuman, true);
  } finally { console.warn = warn; }
});

test('BotID: the browser marks the booking POST — the address the page calls', async () => {
  // the package's own matching: '*' = anything, the rest literal, the whole path
  const match = (pattern: string, path: string) => new RegExp(`^${pattern.replace(/[.?+^$[\]\\(){}|-]/g, '\\$&').split('*').join('.*')}$`).test(path);
  const hit = (path: string, method: string) => BOTID_PROTECT.some((p) => match(p.path, path) && p.method === method);
  assert.ok(hit('/api/book/synthetic-p2', 'POST'));
  assert.ok(!hit('/api/book/synthetic-p2', 'GET'), 'reading the page is not marked');
  assert.ok(!hit('/api/book/synthetic-p2/slots', 'GET'));
  const fs = await import('node:fs');
  const page = fs.readFileSync(new URL('../src/app/book/[slug]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /fetch\(`\/api\/book\/\$\{params\.slug\}`, \{ method: 'POST'/);
  assert.match(page, /giveUpAfter\(/, 'the booking submit gives up instead of spinning');
  const client = fs.readFileSync(new URL('../src/instrumentation-client.ts', import.meta.url), 'utf8');
  assert.match(client, /process\.env\.NEXT_PUBLIC_BOTID === '1'/, 'only in a build made on Vercel');
});
