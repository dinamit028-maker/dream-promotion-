/**
 * 2.125.0 (complements calendar.e2e.ts): the appointments screen's search by customer — a name (any part, any order) or a phone
 * (any format) shows every appointment of theirs, past and future, not only the days on the screen: upcoming first (nearest
 * first), then the past (latest first), 20 at a time with "עוד"; tapping one opens its sheet as the calendar does. The calendar's
 * practitioner filter applies, and a member limited to locations finds only theirs (the fake's *_location_gate). The reminder
 * of an appointment opened from the search — the owner's wording (2.125.0), in Israel time.
 * Run: npx -y tsx tests/e2e/calendar-search.e2e.ts   (next dev on port 3256)
 * Screenshots: docs/screenshots/2.125.0/ (CAL_SEARCH_SHOTS=<dir> to change).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { addDays } from '../../src/features/booking/calendar';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_CALENDAR_SEARCH_PORT ?? 3256);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.CAL_SEARCH_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.125.0');
const BIZ = 'b0000000-0000-4000-8000-0000000000b5';
const OTHER_LOC = 'b0000000-0000-4000-8000-0000000000b6';  // a second location of the business
const OWNER = 'a0000000-0000-4000-8000-0000000000b5';
const KARIN_USER = 'a0000000-0000-4000-8000-0000000000b6';
const SAGIT = 'c0000000-0000-4000-8000-0000000000b5';
const KARIN = 'c0000000-0000-4000-8000-0000000000b6';
const GAL = 'c0000000-0000-4000-8000-0000000000b7';
const DANA_LEAD = 'd0000000-0000-4000-8000-0000000000b1';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const TODAY = '2026-11-30';                                 // a Monday (winter time: +02:00)
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+02:00`).toISOString();
const clock = new Date(at(TODAY, '12:40'));

type Row = Record<string, any>;
const SVC = {
  micro: { id: 'e0000000-0000-4000-8000-0000000000b1', name: 'מיקרובליידינג', minutes: 60, price: 1200 },
  face: { id: 'e0000000-0000-4000-8000-0000000000b2', name: 'לייזר פנים', minutes: 30, price: 250, deposit: 100 },
  firm: { id: 'e0000000-0000-4000-8000-0000000000b3', name: 'טיפול מיצוק', minutes: 45, price: 400 },
};
/** [days from today, the practitioner, "HH:MM", the treatment, the customer (invented), the phone as typed, the status, the location] */
type Appt = [number, string | null, string, keyof typeof SVC, string, string, string?, string?];
const DANA = 'דנה כהן', DANA_PHONE = '050-1234567';
const APPTS: Appt[] = [
  // דנה כהן — her phone in other formats on some of them; 120 days back and 75 days ahead: no view of the calendar holds them all
  [-120, KARIN, '10:00', 'micro', DANA, '0501234567', 'done'],
  [-30, GAL, '11:00', 'face', DANA, '+972 50-123-4567', 'no_show'],
  [-7, KARIN, '09:30', 'micro', 'דנה כהן', '050 123 4567', 'cancelled'],
  [-2, SAGIT, '16:00', 'firm', DANA, DANA_PHONE, 'done'],
  [0, KARIN, '15:00', 'micro', DANA, DANA_PHONE, 'confirmed'],     // today, after the clock — upcoming
  [0, GAL, '12:00', 'face', DANA, DANA_PHONE, 'confirmed'],         // started 40 minutes ago — still upcoming (on now)
  [21, GAL, '13:30', 'face', DANA, DANA_PHONE],
  [75, KARIN, '10:00', 'micro', DANA, '972501234567'],
  [9, SAGIT, '12:00', 'firm', DANA, DANA_PHONE, 'booked', OTHER_LOC], // at the other location
  // others — not her
  [0, GAL, '10:00', 'face', 'דנית לוי', '052-7654321'],
  [3, SAGIT, '11:00', 'firm', 'רונית כהנא', '03-5551234'],
  [-1, KARIN, '14:00', 'micro', 'אלה ח.', '054-1112233', 'done'],
  // מאיה פ. — 25 past appointments: the first 20, then "עוד"
  ...Array.from({ length: 25 }, (_, i): Appt => [-(i + 1) * 3, GAL, '18:00', 'face', 'מאיה פרץ', '058-9998877', 'booked']),
];
const apptId = (i: number) => `90000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
const DEPOSIT_APPT = apptId(APPTS.findIndex((a) => a[4] === DANA && a[0] === 21));
const idOf = (pred: (a: Appt) => boolean) => APPTS.map((a, i) => [a, i] as const).filter(([a]) => pred(a)).map(([, i]) => apptId(i));
const person = (id: string, name: string, extra: Row = {}) =>
  ({ id, business_id: BIZ, name, phone: null, active: true, member_user_id: null, practitioner: true, color: '', created_at: '2026-10-18T05:00:00Z', ...extra });
const TEAM = () => [
  person(SAGIT, 'שגית פרץ', { member_user_id: OWNER, color: 'yellow', created_at: '2026-10-12T08:00:00Z' }),
  person(KARIN, 'קרין בן ניזרי', { member_user_id: KARIN_USER, color: 'pink' }),
  person(GAL, 'גל שחר', { color: 'turquoise', created_at: '2026-10-18T05:01:00Z' }),
];

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-06-01T08:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: KARIN_USER, role: 'editor', access: 'full' }],
    profiles: [{ id: OWNER, full_name: 'שגית פרץ', email: 'owner@clinic.test' }, { id: KARIN_USER, full_name: 'קרין בן ניזרי', email: 'karin@clinic.test' }],
    lead_staff: TEAM(),
    booking_services: Object.values(SVC).map((s, i) => ({ ...base, ...s, active: true, sort: i })),
    booking_settings: [{ ...base, slug: null, enabled: false, title: 'קליניקה לדוגמה', address: 'רחוב הדוגמה 1 תל אביב', phone: '', message: '', slot_minutes: 30,
      min_notice_minutes: 0, max_days_ahead: 30, hours: { 0: [['08:00', '20:00']], 1: [['08:00', '20:00']], 2: [['08:00', '20:00']], 3: [['08:00', '20:00']], 4: [['08:00', '20:00']] }, closed_dates: [] }],
    appointments: APPTS.map(([d, staff, time, kind, name, phone, status, loc], i) => {
      const s = SVC[kind], start = at(addDays(TODAY, d), time);
      return { ...base, id: apptId(i), service_id: s.id, service_name: s.name, lead_id: name === DANA ? DANA_LEAD : null, name, phone, email: '', note: '',
        start_at: start, end_at: new Date(Date.parse(start) + s.minutes * 60_000).toISOString(), status: status ?? 'booked', source: 'manual', staff_id: staff,
        ...(loc ? { location_id: loc } : {}) };
    }),
    appointment_events: [],
    leads: [{ ...base, id: DANA_LEAD, name: DANA, phone: DANA_PHONE, status: 'נקבע תור', source: 'תור', value: 0, tags: [], notes: '' }],
    lead_activities: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [], social_messages: [],
    register_settings: [], employees: [], catalog_items: [], sales: [], documents: [], payments: [], quotes: [], document_drafts: [],
    client_packages: [], client_package_uses: [], client_sessions: [], client_treatments: [], treatment_types: [],
    business_locations: [], registers: [],
    // a deposit really paid (₪100) for her appointment 21 days ahead — outside every view the screen opens on
    payment_requests: [{ id: 'f1000000-0000-4000-8000-0000000000b1', business_id: BIZ, user_id: OWNER, kind: 'deposit', appointment_id: DEPOSIT_APPT, lead_id: DANA_LEAD,
      label: 'מקדמה', customer_name: DANA, customer_phone: DANA_PHONE, customer_email: '', amount: 100, is_test: false, provider: 'mock', status: 'paid',
      expires_at: '2026-12-20T10:00:00Z', sent_via: 'link', sends: 1, paid_at: '2026-11-25T10:00:00Z', paid_amount: 100, paid_late: false, failed_at: null,
      fail_reason: null, cancelled_at: null, receipt_status: 'pending', receipt_document_id: null, receipt_error: null, created_at: '2026-11-25T09:00:00Z' }],
  };
}

async function waitForServer(dev: ChildProcess) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`next dev did not start:\n${out}`)), 120_000);
    const on = (b: Buffer) => { out += b.toString(); if (/Ready|ready on|started server/i.test(out)) { clearTimeout(t); resolve(); } };
    dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    dev.on('exit', (c) => { clearTimeout(t); reject(new Error(`next dev exited ${c}\n${out}`)); });
  });
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const browser = await (async () => { await waitForServer(dev); return chromium.launch({ args: ['--lang=he-IL'], env: { ...process.env, LANG: 'he_IL.UTF-8', LANGUAGE: 'he' } }); })();
  for (let i = 0; i < 3; i++) { const ok = await fetch(`${BASE}/appointments`).then((r) => r.ok, () => false); if (ok) break; }
  const errors: string[] = [];
  const calls: string[] = [];
  const gapAsks: string[][] = [];

  async function open(viewport: { width: number; height: number }, who: { userId: string; email: string }, locations: string[] | null = null) {
    const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: who.userId, email: who.email, today: TODAY, clock: () => clock.getTime() });
    fake.calendarTables = true;
    fake.memberLocations = locations;
    const phone = viewport.width < 600;
    const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
    await ctx.clock.setFixedTime(clock);
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(who.userId, who.email))]);
    // window.open (the reminder's WhatsApp) — kept, not opened
    await ctx.addInitScript({ content: 'window.__opened = []; window.open = function (u) { window.__opened.push(String(u)); return null; };' });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const where = `${req.method()} ${req.url().replace('http://sb.test', '').slice(0, 160)}`;
      try {
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        calls.push(`${r.status} ${where}${r.status >= 400 ? ` ${String(r.body ?? '').slice(0, 160)}` : ''}`); calls.splice(0, calls.length - 14);
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      } catch (e: any) {
        calls.push(`THROW ${where}: ${e?.message}`);
        return route.fulfill({ status: 500, json: { message: `fake: ${e?.message}` }, headers: cors });
      }
    });
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' },
      businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }], superAdmin: false, access: 'full' } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    await ctx.route(`${BASE}/api/meta/**`, (r: any) => r.fulfill({ json: { pages: [], connected: false } }));
    await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    // the health declarations (2.86): the appointment 21 days ahead has none for its treatment — when it is asked about
    await ctx.route(`${BASE}/api/client-file/declarations`, (r: any) => {
      const asked: { id: string }[] = JSON.parse(r.request().postData() ?? '{}').appointments ?? [];
      gapAsks.push(asked.map((a) => a.id));
      return r.fulfill({ json: { gaps: asked.some((a) => a.id === DEPOSIT_APPT) ? { [DEPOSIT_APPT]: { type: 'לייזר' } } : {} } });
    });
    await ctx.route(`${BASE}/api/finance/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/leads/departments**`, (r: any) => r.fulfill({ status: 403, json: { code: 'owner_only', message: 'אין גישה' } }));
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => d.accept());
    return { ctx, page, fake };
  }
  const owner = { userId: OWNER, email: 'owner@clinic.test' };

  const goto = async (p: any, to: string) => {
    try { return await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; return p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
  };
  let current: any = null;
  const step = async (name: string, fn: () => Promise<void>) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the step did not end in 150s')), 150_000); });
    try { await Promise.race([fn(), late]); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) {
      results.push({ name, ok: false, error: e.message });
      console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 40).join('\n  ')}\n  last requests:\n    ${calls.join('\n    ')}`);
      if (current) await current.screenshot({ path: path.join(SHOTS, `search-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    } finally { clearTimeout(timer); }
  };
  const shot = async (p: any, name: string, full = false) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, name), fullPage: full }); };
  const fits = async (p: any, what: string) => {
    const bad: string[] = await p.evaluate(`(() => {
      const w = window.innerWidth, out = [];
      if (document.documentElement.scrollWidth > w + 1) out.push('the page scrolls sideways: ' + document.documentElement.scrollWidth);
      const shown = function (e) { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const inScroller = function (e) { for (let p = e.parentElement; p; p = p.parentElement) { const cs = getComputedStyle(p); if (/(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
      Array.from(document.querySelectorAll('button, a, input, select, textarea')).filter(function (e) { return shown(e) && !inScroller(e); })
        .filter(function (e) { const b = e.getBoundingClientRect(); return b.left < -1 || b.right > w + 1; })
        .forEach(function (e) { out.push('off screen: "' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30) + '"'); });
      return out.slice(0, 8);
    })()`);
    assert.deepEqual(bad, [], `${what} fits the screen`);
  };
  const ready = async (p: any) => {
    await p.getByRole('tab', { name: 'יום', selected: true }).waitFor({ timeout: 120_000 });
    await p.getByText('יום שני, 30 בנובמבר').waitFor();
  };
  const box = (p: any) => p.getByRole('searchbox', { name: 'חיפוש תורים לפי לקוח/ה' });
  /** the ids of the results, by section */
  const found = async (p: any, section: 'תורים קרובים' | 'תורים קודמים') =>
    p.getByRole('region', { name: section }).locator('[data-appt]').evaluateAll((l: Element[]) => l.map((e) => e.getAttribute('data-appt')));
  const search = async (p: any, q: string, expectUp: number, expectPast: number) => {
    await box(p).fill(q);
    // the results of this query, loaded (not the previous query's)
    await p.waitForFunction(`(function () {
      var box = Array.prototype.find.call(document.querySelectorAll('[data-search]'), function (e) { return e.getAttribute('data-search') === ${JSON.stringify(q)}; });
      if (!box || box.getAttribute('aria-busy') !== 'false') return false;
      var n = function (t) { return box.querySelectorAll('section[aria-label="' + t + '"] [data-appt]').length; };
      return n('תורים קרובים') === ${expectUp} && n('תורים קודמים') === ${expectPast};
    })()`, undefined, { timeout: 20_000 });
  };

  // her appointments as the screen must list them: upcoming nearest first, then the past latest first (not the other location's
  // for a member limited to the main one)
  const dana = (a: Appt) => a[4] === DANA;
  const startOf = (a: Appt) => at(addDays(TODAY, a[0]), a[2]);
  const since = new Date(clock.getTime() - 60 * 60_000).toISOString();   // "upcoming" — from an hour ago
  const order = (pred: (a: Appt) => boolean, up: boolean) => APPTS.map((a, i) => ({ a, id: apptId(i) })).filter(({ a }) => pred(a) && (startOf(a) >= since) === up)
    .sort((x, y) => (up ? 1 : -1) * startOf(x.a).localeCompare(startOf(y.a))).map((x) => x.id);
  const DANA_UP = order(dana, true), DANA_PAST = order(dana, false);

  try {
    const phone = await open(PHONE, owner);
    const desk = await open(DESK, owner);

    await step('(א) phone 390: "דנה" — all her appointments, past and future, upcoming nearest first then the past latest first; not "דנית"', async () => {
      current = phone.page;
      await goto(phone.page, '/appointments');
      await ready(phone.page);
      await search(phone.page, 'דנה', DANA_UP.length, DANA_PAST.length);
      assert.deepEqual(await found(phone.page, 'תורים קרובים'), DANA_UP);
      assert.deepEqual(await found(phone.page, 'תורים קודמים'), DANA_PAST);
      assert.equal(DANA_UP.length + DANA_PAST.length, 9, 'the 9 of hers, the cancelled one and the other location\'s included');
      assert.equal(DANA_UP[0], idOf((a) => dana(a) && a[0] === 0 && a[2] === '12:00')[0], 'the one that started 40 minutes ago — first of the upcoming');
      assert.equal(await phone.page.getByRole('status').filter({ hasText: 'נמצאו' }).innerText(), 'נמצאו 9 תורים', 'one short line with the count');
      assert.equal(await phone.page.getByText('תורים ביום הזה').count(), 0, 'the header\'s count of the day is hidden while searching');
      assert.equal(await phone.page.getByText('דנית לוי').count(), 0, 'another customer is not found');
      assert.equal(await phone.page.getByRole('tab', { name: 'יום' }).count(), 0, 'the calendar gives way to the results');
      const first = phone.page.locator(`[data-appt="${DANA_UP[1]}"]`);
      const t = await first.innerText();
      for (const part of ['30.11.2026', '15:00–16:00', DANA, 'מיקרובליידינג', 'קרין בן ניזרי', 'אושר']) assert.ok(t.includes(part), `the card says "${part}": ${t}`);
      assert.ok((await phone.page.locator(`[data-appt="${idOf((a) => a[0] === -7 && dana(a))[0]}"]`).innerText()).includes('בוטל'), 'the status of a cancelled one');
      await fits(phone.page, 'the results on a phone');
      await phone.page.evaluate(() => window.scrollTo(0, 0));
      await shot(phone.page, 'search-name-phone-390.png');
      await shot(phone.page, 'search-name-phone-390-full.png', true);
    });

    await step('(ב) phone: the same appointments by her phone in any format, and by the full name in any order', async () => {
      current = phone.page;
      for (const q of ['050-1234567', '+972 50 123 4567', '0501234567', '972501234567', '1234567', 'כהן דנה', 'דנה  כהן', 'נה כה']) {
        await search(phone.page, q, DANA_UP.length, DANA_PAST.length);
        assert.deepEqual([...await found(phone.page, 'תורים קרובים'), ...await found(phone.page, 'תורים קודמים')], [...DANA_UP, ...DANA_PAST], q);
      }
      await search(phone.page, '+972 50 123 4567', DANA_UP.length, DANA_PAST.length);
      await phone.page.evaluate(() => window.scrollTo(0, 0));
      await shot(phone.page, 'search-phone-number-phone-390.png');
    });

    await step('(ג) phone: tapping a result opens its sheet, as the calendar does — and its reminder is the owner\'s wording', async () => {
      current = phone.page;
      await search(phone.page, 'דנה', DANA_UP.length, DANA_PAST.length);
      const id = idOf((a) => dana(a) && a[0] === 21)[0];   // 21 days ahead — not on the calendar's day
      await phone.page.locator(`[data-appt="${id}"]`).click();
      const d = phone.page.getByRole('dialog').last();
      await d.getByRole('button', { name: DANA }).waitFor();
      assert.equal(await d.getByLabel('יום', { exact: true }).inputValue(), addDays(TODAY, 21));
      await fits(phone.page, 'the sheet');
      await shot(phone.page, 'search-open-sheet-phone-390.png');
      await d.getByRole('button', { name: '💬 תזכורת' }).click();
      const opened: string[] = await phone.page.evaluate('window.__opened');
      const text = decodeURIComponent(new URL(opened.at(-1)!).searchParams.get('text') ?? '');
      assert.equal(text, 'היי דנה ❤️\nתזכורת לתור שלך ללייזר פנים ביום שני, 21.12, בשעה 13:30 ב־קליניקה לדוגמה\nבכתובת רחוב הדוגמה 1 תל אביב\nאשר/י בבקשה');
      assert.match(opened.at(-1)!, /^https:\/\/wa\.me\/972501234567\?/);
      // a change in the sheet is in the results too
      await d.getByRole('button', { name: 'אישור', exact: true }).click();
      await phone.page.keyboard.press('Escape');
      await d.waitFor({ state: 'hidden' });
      await phone.page.locator(`[data-appt="${id}"]`, { hasText: 'אושר' }).waitFor();
    });

    await step('(ג2) phone: a paid deposit of an appointment outside the calendar, opened from the search — "💳 חיוב" after the deposit; its health-declaration warning', async () => {
      current = phone.page;
      await search(phone.page, 'דנה', DANA_UP.length, DANA_PAST.length);
      await phone.page.locator(`[data-appt="${DEPOSIT_APPT}"]`).click();
      const d = phone.page.getByRole('dialog').last();
      await d.getByRole('button', { name: DANA }).waitFor();
      const charge = d.getByRole('link', { name: /חיוב/ });
      await charge.waitFor();
      assert.match(await charge.innerText(), /אחרי מקדמה/, 'the charge says the deposit');
      const q = new URL(`http://x${await charge.getAttribute('href')}`).searchParams;
      assert.equal(q.get('price'), '150', 'the price after the ₪100 paid — never the full 250 (a double deposit)');
      assert.equal(q.get('appt'), DEPOSIT_APPT);
      await d.getByText(/^מקדמה .*:$/).first().waitFor();   // the deposit line, with its link
      await d.getByText('⚠️ אין הצהרת בריאות בתוקף ללייזר').waitFor({ timeout: 20_000 });
      assert.ok(gapAsks.some((ids) => ids.includes(DEPOSIT_APPT)), 'the search\'s upcoming appointments are asked about');
      await fits(phone.page, 'the sheet with the deposit');
      await shot(phone.page, 'search-deposit-sheet-phone-390.png');
      await phone.page.keyboard.press('Escape');
      await d.waitFor({ state: 'hidden' });
    });

    await step('(ג3) phone: an appointment moved to yesterday from its sheet goes to "תורים קודמים", in its place', async () => {
      current = phone.page;
      await search(phone.page, 'דנה', DANA_UP.length, DANA_PAST.length);
      const id = idOf((a) => dana(a) && a[0] === 75)[0];
      await phone.page.locator(`[data-appt="${id}"]`).click();
      const d = phone.page.getByRole('dialog').last();
      await d.getByRole('button', { name: DANA }).waitFor();
      await d.getByLabel('יום', { exact: true }).fill(addDays(TODAY, -1));
      await d.getByRole('button', { name: 'שמירת השינוי' }).click();
      await phone.page.getByText('✓ נשמר').waitFor();
      await phone.page.keyboard.press('Escape');
      await d.waitFor({ state: 'hidden' });
      assert.deepEqual(await found(phone.page, 'תורים קרובים'), DANA_UP.filter((x) => x !== id));
      assert.deepEqual(await found(phone.page, 'תורים קודמים'), [id, ...DANA_PAST], 'yesterday — the latest of the past');
      assert.equal(await phone.page.getByRole('status').filter({ hasText: 'נמצאו' }).innerText(), 'נמצאו 9 תורים');
      // the database agrees: a new search finds it there too
      await box(phone.page).fill('');
      await search(phone.page, 'כהן דנה', DANA_UP.length - 1, DANA_PAST.length + 1);
      assert.deepEqual(await found(phone.page, 'תורים קודמים'), [id, ...DANA_PAST]);
    });

    await step('(ד) phone: 25 past appointments — 20, then "עוד תורים קודמים" brings the rest, latest first', async () => {
      current = phone.page;
      const maya = order((a) => a[4] === 'מאיה פרץ', false);
      await search(phone.page, 'מאיה', 0, 20);
      assert.deepEqual(await found(phone.page, 'תורים קודמים'), maya.slice(0, 20));
      const more = phone.page.getByRole('button', { name: 'עוד תורים קודמים' });
      await more.scrollIntoViewIfNeeded();
      await shot(phone.page, 'search-more-phone-390.png');
      await more.click();
      await phone.page.waitForFunction(`document.querySelectorAll('section[aria-label="תורים קודמים"] [data-appt]').length === 25`);
      assert.deepEqual(await found(phone.page, 'תורים קודמים'), maya);
      assert.equal(await more.count(), 0, 'no "עוד" when there is no more');
    });

    await step('(ד2) phone: a status changed on the 20th (the last loaded, with "עוד") keeps it and its sheet; moved past the part loaded — gone from the list, its sheet still open', async () => {
      current = phone.page;
      const maya = order((a) => a[4] === 'מאיה פרץ', false);
      await box(phone.page).fill('');
      await ready(phone.page);   // the calendar back: the next search starts from its first page
      await phone.page.waitForTimeout(600);   // past the pause in typing (300ms): the empty search took effect
      await search(phone.page, 'מאיה', 0, 20);
      const twentieth = maya[19];
      await phone.page.locator(`[data-appt="${twentieth}"]`).click();
      const d = phone.page.getByRole('dialog').last();
      await d.getByRole('button', { name: 'מאיה פרץ' }).waitFor();
      await d.getByRole('button', { name: 'אישור', exact: true }).click();   // booked → confirmed: still movable
      await phone.page.locator(`[data-appt="${twentieth}"]`, { hasText: 'אושר' }).waitFor();
      assert.equal(await d.isVisible(), true, 'the sheet stays open');
      assert.deepEqual(await found(phone.page, 'תורים קודמים'), maya.slice(0, 20), 'still the 20th, in its place');
      // moved to long before every loaded one: its place is in "עוד" — not in the list now, the sheet still open with the new day
      const far = addDays(TODAY, -200);
      await d.getByLabel('יום', { exact: true }).fill(far);
      await d.getByRole('button', { name: 'שמירת השינוי' }).click();
      await phone.page.getByText('✓ נשמר').waitFor();
      await phone.page.waitForFunction(`!document.querySelector('[data-appt="${twentieth}"]')`);
      assert.equal(await d.isVisible(), true, 'the sheet is still open');
      assert.equal(await d.getByLabel('יום', { exact: true }).inputValue(), far);
      await shot(phone.page, 'search-moved-beyond-sheet-phone-390.png');
      await phone.page.keyboard.press('Escape');
      await d.waitFor({ state: 'hidden' });
      await phone.page.getByRole('button', { name: 'עוד תורים קודמים' }).click();
      await phone.page.waitForFunction(`document.querySelectorAll('section[aria-label="תורים קודמים"] [data-appt]').length === 25`);
      const all = await found(phone.page, 'תורים קודמים');
      assert.equal(all[all.length - 1], twentieth, '"עוד" brings it, last (the earliest)');
    });

    await step('(ה) phone: too little, nothing found, and ✕ brings the calendar back', async () => {
      current = phone.page;
      await box(phone.page).fill('ד');
      await phone.page.getByText('הקלידו לפחות 2 אותיות של שם, או 3 ספרות של טלפון.').waitFor();
      await box(phone.page).fill('ישראלה');
      await phone.page.getByText('לא נמצאו תורים ללקוח/ה הזה/זו.').waitFor({ timeout: 20_000 });
      await phone.page.getByRole('button', { name: 'ניקוי החיפוש' }).click();
      await ready(phone.page);
      assert.equal(await box(phone.page).inputValue(), '');
    });

    await step('(ו) computer 1280: the search, the results and a result\'s sheet', async () => {
      current = desk.page;
      await goto(desk.page, '/appointments');
      await ready(desk.page);
      await search(desk.page, 'כהן', DANA_UP.length, DANA_PAST.length);   // not רונית כהנא — another name
      assert.deepEqual(await found(desk.page, 'תורים קרובים'), DANA_UP);
      assert.equal(await desk.page.locator(`[data-appt="${idOf((a) => a[4] === 'רונית כהנא')[0]}"]`).count(), 0);
      await search(desk.page, 'כהנ', DANA_UP.length + 1, DANA_PAST.length);   // typed half-way: כהן and כהנא
      await fits(desk.page, 'the results on a computer');
      await shot(desk.page, 'search-desktop-1280.png');
      await desk.page.locator(`[data-appt="${DANA_PAST[0]}"]`).click();
      const d = desk.page.getByRole('dialog').last();
      await d.getByRole('button', { name: DANA }).waitFor();
      assert.equal(await d.getByLabel('יום', { exact: true }).inputValue(), addDays(TODAY, -2));
      await shot(desk.page, 'search-open-sheet-desktop-1280.png');
      await desk.page.keyboard.press('Escape');
    });

    await step('(ז) computer: the practitioner filter applies to the search ("קרין" — only hers, with a note)', async () => {
      current = desk.page;
      await desk.page.getByRole('button', { name: 'קרין בן ניזרי', exact: true }).click();
      const karin = (up: boolean) => order((a) => dana(a) && a[1] === KARIN, up);
      await search(desk.page, 'דנה', karin(true).length, karin(false).length);
      assert.deepEqual(await found(desk.page, 'תורים קרובים'), karin(true));
      assert.deepEqual(await found(desk.page, 'תורים קודמים'), karin(false));
      await desk.page.getByText('מוצגים רק התורים של קרין בן ניזרי. לכל התורים — "הכול".').waitFor();
      await shot(desk.page, 'search-filter-desktop-1280.png');
      await desk.page.getByRole('button', { name: 'הכול', exact: true }).click();
      await search(desk.page, 'דנה', DANA_UP.length, DANA_PAST.length);
    });

    await step('(ח) a member limited to the main location: her appointment at the other location is not found', async () => {
      const m = await open(PHONE, { userId: KARIN_USER, email: 'karin@clinic.test' }, [BIZ]);
      current = m.page;
      await goto(m.page, '/appointments');
      await ready(m.page);
      const other = idOf((a) => a[7] === OTHER_LOC)[0];
      const up = DANA_UP.filter((x) => x !== other);
      await search(m.page, 'דנה', up.length, DANA_PAST.length);
      assert.deepEqual(await found(m.page, 'תורים קרובים'), up);
      assert.equal(await m.page.locator(`[data-appt="${other}"]`).count(), 0);
      await m.ctx.close();
    });

    await step('no error in the browser', async () => { assert.deepEqual(errors, []); });
  } finally {
    await browser.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
