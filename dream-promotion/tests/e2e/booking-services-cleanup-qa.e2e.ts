/**
 * QA of 2.160.0 ("סידור השירותים", migration 9500) — the edges calendar.e2e.ts does not click: the end by the length picked,
 * again and again on a slowed processor; a service that lost its length and its old appointment; "יומן בלבד" (Karin) adding a
 * service with no length; the register and the deposit of such a service. The set-up (fake Supabase, the team, the week) is
 * the one of calendar.e2e.ts.
 *
 * Run: npx -y tsx tests/e2e/booking-services-cleanup-qa.e2e.ts   (starts `next dev` on port 3239)
 * Screenshots: SVC_QA_SHOTS, or tests/e2e/shots (svcqa-*). SVC_QA_ROUNDS — rounds of the repeat (default 15).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { staffPhone, staffPhoneShow } from '../../src/features/crm/lead-routing';
import { addDays, isCalendarColor, isPractitionerColor } from '../../src/features/booking/calendar';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SVC_QA_PORT ?? 3239);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SVC_QA_SHOTS || path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000a5';
const OWNER = 'a0000000-0000-4000-8000-0000000000a5';      // the owner's account — שגית פרץ on the team
const KARIN_USER = 'a0000000-0000-4000-8000-0000000000a6';
const GAL_USER = 'a0000000-0000-4000-8000-0000000000a7';
const SAGIT = 'c0000000-0000-4000-8000-0000000000a5';
const KARIN = 'c0000000-0000-4000-8000-0000000000a6';
const GAL = 'c0000000-0000-4000-8000-0000000000a7';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const TODAY = '2026-10-18';                                 // a Sunday (summer time until the 25th: +03:00)
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+03:00`).toISOString();
let clock = new Date(at(TODAY, '12:40'));                   // the browser's and the history's

type Row = Record<string, any>;
const SVC = {
  micro: { id: 'e0000000-0000-4000-8000-0000000000a1', name: 'מיקרובליידינג', minutes: 60, price: 1200 },
  face: { id: 'e0000000-0000-4000-8000-0000000000a2', name: 'לייזר פנים', minutes: 30, price: 250 },
  body: { id: 'e0000000-0000-4000-8000-0000000000a3', name: 'לייזר גוף מלא', minutes: 90, price: 700 },
  firm: { id: 'e0000000-0000-4000-8000-0000000000a4', name: 'טיפול מיצוק', minutes: 45, price: 400 },
  carbon: { id: 'e0000000-0000-4000-8000-0000000000a5', name: 'קרבון', minutes: 30, price: 300 },
};
/** [the day from Sunday 18.10, the practitioner, "HH:MM", the treatment, the customer (invented), the status] */
type Appt = [number, string | null, string, keyof typeof SVC, string, string?];
const WEEK: Appt[] = [
  [0, KARIN, '09:00', 'micro', 'דנה ל.', 'done'], [0, KARIN, '10:30', 'micro', 'הדס ב.', 'done'], [0, KARIN, '13:00', 'micro', 'שירה מ.', 'confirmed'], [0, KARIN, '16:00', 'micro', 'מיכל ו.'],
  [0, GAL, '08:30', 'face', 'רוני ש.', 'done'], [0, GAL, '09:00', 'body', 'ליאת ג.', 'done'], [0, GAL, '11:00', 'face', 'מאיה פ.', 'done'], [0, GAL, '12:00', 'face', 'סתיו א.', 'confirmed'],
  [0, GAL, '14:00', 'body', 'יובל ק.', 'confirmed'], [0, GAL, '17:00', 'face', 'אלה ח.'],
  [0, SAGIT, '10:00', 'firm', 'גלית ד.', 'done'], [0, SAGIT, '12:30', 'firm', 'לינוי צ.', 'confirmed'], [0, SAGIT, '15:30', 'carbon', 'אביגיל ר.'], [0, SAGIT, '18:00', 'firm', 'רינת ס.'],
  [0, null, '15:00', 'face', 'עדי ק.'],
  [1, KARIN, '09:00', 'micro', 'מיכל ו.'], [1, KARIN, '11:00', 'micro', 'נגה ת.'], [1, KARIN, '14:30', 'micro', 'ספיר ה.'],
  [1, GAL, '09:30', 'face', 'אורין ב.'], [1, GAL, '10:00', 'body', 'קים ל.'], [1, GAL, '13:00', 'face', 'מעיין ש.'], [1, GAL, '16:00', 'face', 'רוני ש.'],
  [1, SAGIT, '10:00', 'firm', 'הדס ב.'], [1, SAGIT, '12:00', 'carbon', 'שירה מ.'], [1, SAGIT, '15:00', 'firm', 'ליאת ג.'],
  [2, KARIN, '10:00', 'micro', 'מאיה פ.'], [2, KARIN, '12:00', 'micro', 'יובל ק.'],
  [2, GAL, '08:30', 'face', 'אלה ח.'], [2, GAL, '09:00', 'face', 'גלית ד.'], [2, GAL, '11:00', 'body', 'רינת ס.'], [2, GAL, '15:00', 'face', 'סתיו א.'], [2, GAL, '17:30', 'face', 'מיכל ו.'],
  [2, SAGIT, '09:00', 'firm', 'אביגיל ר.'], [2, SAGIT, '13:00', 'firm', 'לינוי צ.'], [2, SAGIT, '16:00', 'carbon', 'עדי ק.'],
  [3, KARIN, '09:30', 'micro', 'נגה ת.'], [3, KARIN, '13:30', 'micro', 'קים ל.'], [3, KARIN, '16:00', 'micro', 'ספיר ה.'],
  [3, GAL, '10:00', 'body', 'מעיין ש.'], [3, GAL, '14:00', 'face', 'אורין ב.'], [3, GAL, '18:00', 'face', 'דנה ל.'],
  [3, SAGIT, '11:00', 'firm', 'הדס ב.'], [3, SAGIT, '14:30', 'firm', 'רוני ש.'],
  [4, KARIN, '09:00', 'micro', 'שירה מ.'], [4, KARIN, '11:30', 'micro', 'ליאת ג.'], [4, KARIN, '15:00', 'micro', 'מאיה פ.'], [4, KARIN, '17:00', 'micro', 'יובל ק.'],
  [4, GAL, '09:00', 'face', 'אלה ח.'], [4, GAL, '12:00', 'body', 'גלית ד.'], [4, GAL, '16:30', 'face', 'רינת ס.'],
  [4, SAGIT, '10:00', 'firm', 'סתיו א.'], [4, SAGIT, '13:00', 'carbon', 'מיכל ו.'], [4, SAGIT, '17:30', 'firm', 'אביגיל ר.'],
  [5, KARIN, '09:00', 'micro', 'לינוי צ.'], [5, GAL, '09:30', 'face', 'עדי ק.'], [5, GAL, '10:00', 'body', 'נגה ת.'], [5, SAGIT, '10:00', 'firm', 'ספיר ה.'], [5, SAGIT, '11:00', 'carbon', 'קים ל.'],
];
const apptId = (i: number) => `90000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
const person = (id: string, name: string, extra: Row = {}) =>
  ({ id, business_id: BIZ, name, phone: null, active: true, member_user_id: null, practitioner: false, color: '', created_at: '2026-10-18T05:00:00Z', ...extra });
/** the team when the calendar is in use: Sagit (on the team since the leads — her WhatsApp), Karin and Gal (no number) */
const TEAM = () => [
  person(SAGIT, 'שגית פרץ', { phone: '972501111111', member_user_id: OWNER, practitioner: true, color: 'yellow', created_at: '2026-10-12T08:00:00Z' }),
  person(KARIN, 'קרין בן ניזרי', { member_user_id: KARIN_USER, practitioner: true, color: 'pink', created_at: '2026-10-18T05:00:00Z' }),
  person(GAL, 'גל שחר', { member_user_id: GAL_USER, practitioner: true, color: 'turquoise', created_at: '2026-10-18T05:01:00Z' }),
];
const MEMBERS = [{ userId: OWNER, name: 'שגית פרץ', role: 'owner' }, { userId: KARIN_USER, name: 'קרין בן ניזרי', role: 'editor' }, { userId: GAL_USER, name: 'גל שחר', role: 'editor' }];

function seed(team: Row[], appts: Appt[], calendar = true): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-10-01T08:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לייט', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: KARIN_USER, role: 'editor', access: 'full' },
      { business_id: BIZ, user_id: GAL_USER, role: 'editor', access: 'full' }],
    profiles: [{ id: OWNER, full_name: 'שגית פרץ', email: 'owner@clinic.test' }, { id: KARIN_USER, full_name: 'קרין בן ניזרי', email: 'karin@clinic.test' },
      { id: GAL_USER, full_name: 'גל שחר', email: 'gal@clinic.test' }],
    lead_staff: team,
    booking_services: Object.values(SVC).map((s, i) => ({ ...base, ...s, active: true, sort: i })),
    booking_settings: [{ ...base, slug: null, enabled: false, title: 'קליניקה לייט', address: '', phone: '', message: '', slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30,
      hours: { 0: [['08:00', '20:00']], 1: [['08:00', '20:00']], 2: [['08:00', '20:00']], 3: [['08:00', '20:00']], 4: [['08:00', '20:00']], 5: [['08:00', '14:00']] }, closed_dates: [] }],
    appointments: appts.map(([d, staff, time, kind, name, status], i) => {
      const s = SVC[kind], start = at(addDays(TODAY, d), time);
      return { ...base, id: apptId(i), service_id: s.id, service_name: s.name, lead_id: null, name, phone: `05${String(20000101 + i)}`, email: '', note: '',
        start_at: start, end_at: new Date(Date.parse(start) + s.minutes * 60_000).toISOString(), status: status ?? 'booked', source: 'manual',
        ...(calendar ? { staff_id: staff } : {}) };
    }),
    appointment_events: [],
    leads: [], lead_activities: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [], social_messages: [],
    register_settings: [], employees: [], catalog_items: [], sales: [], documents: [], payments: [], quotes: [], document_drafts: [],
    client_packages: [], client_package_uses: [], client_sessions: [], client_treatments: [], treatment_types: [], payment_requests: [],
    business_locations: [], registers: [],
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

const CALENDAR_NOT_READY = 'צריך קודם להריץ את מיגרציה 20261018005700 (יומן התורים והמטפלות).';

/** /api/leads/departments as the real route answers (routingView, staff.save, staff.calendar), on the fake's lead_staff */
function teamRoute(fake: FakeSupabase, owner: boolean, userId: string, posts: Row[]) {
  return async (r: any) => {
    const req = r.request();
    if (!(req.headers().authorization ?? '').startsWith('Bearer ')) return r.fulfill({ status: 401, json: { code: 'no_session' } });
    const team = () => fake.tables.lead_staff as Row[];
    const bad = (message: string, code = 'invalid', status = 400) => r.fulfill({ status, json: { code, message } });
    const view = () => ({
      ready: true, connected: false, owner, me: team().filter((s) => s.active && s.member_user_id === userId).map((s) => s.id),
      staff: [...team()].sort((x, y) => String(x.created_at).localeCompare(String(y.created_at))).map((s) => ({
        id: s.id, name: s.name, active: s.active, memberUserId: s.member_user_id ?? null,
        ...('practitioner' in s ? { practitioner: Boolean(s.practitioner), color: s.color ?? '' } : {}),
        ...(owner ? { phone: s.phone ?? '', phoneShown: staffPhoneShow(s.phone) } : {}),
      })),
      departments: [], defaultStaffId: null,
    });
    if (req.method() === 'GET') {
      const setup = new URL(req.url()).searchParams.get('view') === 'setup';
      return r.fulfill({ json: setup && owner ? { ...view(), members: MEMBERS, health: { connected: false }, recent: [] } : view() });
    }
    if (!owner) return bad('רק בעלי העסק יכולים לשנות את זה.', 'owner_only', 403);
    const b = JSON.parse(req.postData() ?? '{}');
    posts.push(b);
    const ready = fake.calendarTables;
    if (b.action === 'staff.save') {
      const typed = String(b.phone ?? '').trim();
      const phone = typed ? staffPhone(typed) : null;
      if (typed && !phone) return bad('מספר וואטסאפ לא תקין. למשל 050-1234567, או מספר בחו״ל עם קידומת: ‎+1 555 010 0123');
      // before 5700: no such columns, and the number may not be empty
      if (!ready && (!phone || b.practitioner !== undefined || b.color !== undefined)) return bad(CALENDAR_NOT_READY, 'not_ready', 409);
      if (b.color !== undefined && b.color !== '' && !isCalendarColor(b.color)) return bad('צבע לא מוכר.');
      if (b.color !== undefined && b.color !== '' && !isPractitionerColor(b.color)) return bad('הצבע הזה שמור ליומן (כתום — שישי, כחול — שבת, סגול — חגים). בחרו צבע אחר.');
      if (b.memberUserId && team().some((s) => s.member_user_id === b.memberUserId)) return bad('החשבון הזה ב-Dream כבר משויך לאדם אחר בצוות.', 'duplicate', 409);
      team().push({ id: randomUUID(), business_id: BIZ, name: String(b.name).trim(), phone, active: true, member_user_id: b.memberUserId ?? null,
        created_at: clock.toISOString(), ...(ready ? { practitioner: Boolean(b.practitioner), color: b.color ?? '' } : {}) });
    } else if (b.action === 'staff.calendar') {
      if (!ready) return bad(CALENDAR_NOT_READY, 'not_ready', 409);
      const s = team().find((x) => x.id === b.id && x.active);
      if (!s) return bad('האדם הזה לא נמצא ברשימת הצוות.', 'not_found', 404);
      if (b.color !== undefined && b.color !== '' && !isCalendarColor(b.color)) return bad('צבע לא מוכר.');
      if (b.color !== undefined && b.color !== '' && !isPractitionerColor(b.color)) return bad('הצבע הזה שמור ליומן (כתום — שישי, כחול — שבת, סגול — חגים). בחרו צבע אחר.');
      if (b.practitioner !== undefined) s.practitioner = Boolean(b.practitioner);
      if (b.color !== undefined) s.color = b.color;
    } else return bad('פעולה לא מוכרת.');
    return r.fulfill({ json: view() });
  };
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  if (process.env.E2E_DEV_LOG) { const { createWriteStream } = await import('node:fs'); const log = createWriteStream(process.env.E2E_DEV_LOG); dev.stdout?.pipe(log); dev.stderr?.pipe(log); }
  const results: { name: string; ok: boolean; error?: string }[] = [];
  // --lang: the date and the hour in a form as on a phone in Hebrew (24 hours), not as an American one
  const browser = await (async () => { await waitForServer(dev); return chromium.launch({ args: ['--lang=he-IL'], env: { ...process.env, LANG: 'he_IL.UTF-8', LANGUAGE: 'he' } }); })();
  for (let i = 0; i < 3; i++) { const ok = await fetch(`${BASE}/appointments`).then((r) => r.ok, () => false); if (ok) break; }
  const errors: string[] = [];
  const calls: string[] = [];
  const posts: Row[] = [];
  const contexts: any[] = [];

  /** a browser for one person, on a fake that may be shared (the same tables, another account) */
  async function open(viewport: { width: number; height: number }, tables: Tables, who: { userId: string; email: string; owner: boolean; access?: 'full' | 'calendar' | 'agenda' }, calendar = true) {
    const fake = new FakeSupabase(tables, { businessId: BIZ, userId: who.userId, email: who.email, today: TODAY, clock: () => clock.getTime() });
    fake.calendarTables = calendar;
    const phone = viewport.width < 600;
    const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 1, isMobile: true, hasTouch: true } : {}) });
    contexts.push(ctx);
    await ctx.clock.setFixedTime(clock);
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(who.userId, who.email))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const where = `${req.method()} ${req.url().replace('http://sb.test', '').slice(0, 140)}`;
      try {
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        calls.push(`${r.status} ${where}${r.status >= 400 ? ` ${String(r.body ?? '').slice(0, 160)}` : ''}`); calls.splice(0, calls.length - 14);
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      } catch (e: any) {
        calls.push(`THROW ${where}: ${e?.message}`);
        return route.fulfill({ status: 500, json: { message: `fake: ${e?.message}` }, headers: cors });
      }
    });
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לייט', state: 'active' },
      businesses: [{ id: BIZ, name: 'קליניקה לייט', state: 'active' }], superAdmin: false, access: who.access ?? 'full' } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    await ctx.route(`${BASE}/api/meta/**`, (r: any) => r.fulfill({ json: { pages: [], connected: false } }));
    await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/finance/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    // a calendar member (2.109): the real route refuses her (leadsCaller) — as here
    await ctx.route(`${BASE}/api/leads/departments**`, who.access === 'calendar' || who.access === 'agenda'
      ? (r: any) => r.fulfill({ status: 403, json: who.access === 'agenda' ? { code: 'agenda_only', message: 'ההרשאה שלך היא ליומן בלבד.' }
        : { code: 'calendar_only', message: 'ההרשאה שלך היא ליומן וללידים בלבד.' } })
      : teamRoute(fake, who.owner, who.userId, posts));
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => d.accept());
    return { ctx, page, fake };
  }
  const owner = { userId: OWNER, email: 'owner@clinic.test', owner: true };
  const gal = { userId: GAL_USER, email: 'gal@clinic.test', owner: false };
  /** the clock moves on: the browsers' and the history's */
  const tick = async (hm: string) => { clock = new Date(at(TODAY, hm)); for (const c of contexts) await c.clock.setFixedTime(clock).catch(() => null); };

  const goto = async (p: any, to: string) => {
    try { return await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; return p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
  };
  let current: any = null;
  const step = async (name: string, fn: () => Promise<void>) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the step did not end in 300s')), 300_000); });
    try { await Promise.race([fn(), late]); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) {
      results.push({ name, ok: false, error: e.message });
      console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}\n  last requests:\n    ${calls.join('\n    ')}`);
      if (current) await current.screenshot({ path: path.join(SHOTS, `svcqa-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    } finally { clearTimeout(timer); }
  };
  const shot = async (p: any, name: string, full = true) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, name), fullPage: full }); };
  /** a phone's screen as it is, from a place on the page (under the bar at the top): the bar at the bottom stays where it is */
  const screen = async (p: any, name: string, css: string) => {
    await p.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(css)}); if (e) window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 72); })()`);
    await shot(p, name, false);
  };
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
    assert.deepEqual(bad, [], `${what} fits the phone`);
  };
  /** the day's column titles — "קרין · 4 תורים" — or the week's days */
  const heads = (p: any): Promise<string[]> => p.evaluate(`Array.from(document.querySelectorAll('main .flex.border-b > div.flex-1')).map(function (e) { return e.innerText.replace(/\\s+/g, ' ').trim(); })`);
  /** the titles, once the screen has them (a view loads its days after it is drawn with the days it had) */
  const expectHeads = async (p: any, want: string[], what = 'the titles') => {
    let got: string[] = [];
    for (let i = 0; i < 50; i++) { got = await heads(p); if (JSON.stringify(got) === JSON.stringify(want)) return; await p.waitForTimeout(200); }
    assert.deepEqual(got, want, what);
  };
  /** a column of the day (its practitioner's place), a tap at an hour — the quarter it falls in */
  const tapHour = async (p: any, col: number, hm: string, from = 8 * 60) => {
    const [h, m] = hm.split(':').map(Number);
    const y = (h * 60 + m - from) * (64 / 60) + 6;
    const c = p.locator('main div.cursor-copy').nth(col);
    const box = await c.boundingBox();
    await c.click({ position: { x: box.width / 2, y } });
  };
  const block = (p: any, label: RegExp) => p.getByRole('button', { name: label });
  const dialog = (p: any) => p.getByRole('dialog').last();
  const events = (fake: FakeSupabase, id: string) => (fake.tables.appointment_events as Row[]).filter((e) => e.appointment_id === id);
  const appt = (fake: FakeSupabase, name: string, day = TODAY) =>
    (fake.tables.appointments as Row[]).find((a) => a.name === name && new Date(a.start_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) === day)!;
  const israelTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });

  const karin = { userId: KARIN_USER, email: 'karin@clinic.test', owner: false, access: 'agenda' as const };
  const svcRow = (fake: FakeSupabase, name: string) => (fake.tables.booking_services as Row[]).find((x) => x.name === name)!;
  const svcCard = (p: any, name: string, button: string) => p.locator('div', { has: p.getByText(name, { exact: true }) })
    .filter({ has: p.getByRole('button', { name: button, exact: true }) }).last();
  const tables = () => {
    const t = seed(TEAM(), WEEK);
    (t.booking_services as Row[]).push({ ...(t.booking_services as Row[])[0], id: 'e0000000-0000-4000-8000-0000000000b1', name: 'ייעוץ', minutes: null, price: 150, deposit: 50, sort: 9 });
    return t;
  };
  const openNew = async (p: any, phone: boolean) => {
    await p.getByRole('button', { name: phone ? 'תור חדש' : '+ תור', exact: true }).click();
    const d = dialog(p);
    await d.getByRole('heading', { name: 'תור חדש' }).waitFor();
    return d;
  };
  const endBecomes = async (p: any, d: any, want: string) => {
    let got = '';
    for (let i = 0; i < 25; i++) { got = await d.getByLabel('סיום').inputValue(); if (got === want) break; await p.waitForTimeout(200); }
    return got;
  };
  const ROUNDS = Number(process.env.SVC_QA_ROUNDS ?? 15);

  try {
    for (const [label, size] of [['phone', PHONE], ['computer', DESK]] as const) {
      const o = await open(size, tables(), owner);
      current = o.page;
      await step(`${label}: a length picked, then an hour chip — the end is start + length, ${ROUNDS} rounds, processor slowed x4`, async () => {
        await goto(o.page, '/appointments');
        await block(o.page, /^15:30–16:00 אביגיל ר\./).waitFor({ timeout: 120_000 });
        const d = await openNew(o.page, label === 'phone');
        const cdp = await o.ctx.newCDPSession(o.page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
        const bad: string[] = [];
        for (let n = 0; n < ROUNDS; n++) {
          await d.getByLabel('שירות').selectOption({ label: 'קרבון · 30 דק׳' });
          await d.getByLabel('שירות').selectOption({ label: 'ייעוץ · ללא משך' });
          const group = d.getByRole('group', { name: 'משך התור' });
          await group.getByRole('button', { name: 'חצי שעה', exact: true }).click();
          await d.getByRole('button', { name: '17:00', exact: true }).click();
          let got = await endBecomes(o.page, d, '17:30');
          if (got !== '17:30') bad.push(`round ${n} half an hour: end "${got}", start "${await d.getByLabel('או שעה אחרת').inputValue()}"`);
          await group.getByRole('button', { name: 'שעה', exact: true }).click();
          got = await endBecomes(o.page, d, '18:00');
          if (got !== '18:00') bad.push(`round ${n} then an hour: end "${got}"`);
          await d.getByRole('button', { name: '18:30', exact: true }).click();
          got = await endBecomes(o.page, d, '19:30');
          if (got !== '19:30') bad.push(`round ${n} another hour chip: end "${got}"`);
        }
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        assert.deepEqual(bad, []);
      });
      await step(`${label}: services and a new appointment with no length — fits, pictures`, async () => {
        await o.page.keyboard.press('Escape');
        await goto(o.page, '/appointments');
        await block(o.page, /^15:30–16:00 אביגיל ר\./).waitFor();
        await o.page.getByRole('button', { name: 'שירותים', exact: true }).click();
        await o.page.getByLabel('שם הטיפול').fill('לייזר-פָּנִים');
        await o.page.getByText('כבר יש שירות דומה: לייזר פנים').waitFor();
        await o.page.getByRole('button', { name: 'ללא משך', exact: true }).click();
        await svcCard(o.page, 'ייעוץ', 'עריכה').getByRole('button', { name: 'עריכה', exact: true }).click();
        if (label === 'phone') await fits(o.page, 'the services');
        await shot(o.page, `svcqa-services-${label}.png`);
        const d = await (async () => { await o.page.getByRole('button', { name: 'יומן תורים', exact: true }).click(); return openNew(o.page, label === 'phone'); })();
        await d.getByLabel('שירות').selectOption({ label: 'ייעוץ · ללא משך' });
        await d.getByRole('group', { name: 'משך התור' }).getByRole('button', { name: 'שעה וחצי', exact: true }).click();
        await d.getByRole('button', { name: '17:00', exact: true }).click();
        assert.equal(await endBecomes(o.page, d, '18:30'), '18:30');
        if (label === 'phone') await fits(o.page, 'the new appointment');
        await shot(o.page, `svcqa-new-appt-${label}.png`, false);
        await d.getByRole('button', { name: '+ שירות חדש' }).click();
        await d.getByRole('group', { name: 'שירות חדש' }).getByLabel('שם השירות').fill('לייזר פנים');
        await d.getByRole('group', { name: 'שירות חדש' }).getByRole('button', { name: 'להשתמש בקיים' }).waitFor();
        if (label === 'phone') await fits(o.page, 'the new service in the appointment');
        await shot(o.page, `svcqa-new-service-${label}.png`, false);
      });
      await o.ctx.close();
    }

    const o = await open(PHONE, tables(), owner);
    current = o.page;
    await step('an existing service edited to "ללא משך": its old appointment keeps its hours and moves with them; a new one asks', async () => {
      await goto(o.page, '/appointments');
      await block(o.page, /^15:30–16:00 אביגיל ר\./).waitFor({ timeout: 120_000 });
      await o.page.getByRole('button', { name: 'שירותים', exact: true }).click();
      await svcCard(o.page, 'קרבון', 'עריכה').getByRole('button', { name: 'עריכה', exact: true }).click();
      const form = o.page.locator('form').filter({ has: o.page.getByRole('button', { name: 'שמירה' }) }).first();
      await form.getByLabel('משך (דקות)').fill('');
      await form.getByRole('button', { name: 'שמירה' }).click();
      await svcCard(o.page, 'קרבון', 'עריכה').getByText(/^ללא משך/).waitFor();
      assert.equal(svcRow(o.fake, 'קרבון').minutes, null);
      assert.equal(svcRow(o.fake, 'קרבון').price, 300, 'the price stays');
      await o.page.getByRole('button', { name: 'יומן תורים', exact: true }).click();
      await block(o.page, /^15:30–16:00 אביגיל ר\./).click();
      let d = dialog(o.page);
      await d.getByText(/קרבון · 30 דק׳/).waitFor();
      await d.getByLabel('שעה', { exact: true }).fill('19:00');
      assert.equal(await d.getByLabel('סיום').inputValue(), '19:30', 'moved with its own 30 minutes');
      await d.getByRole('button', { name: 'שמירת השינוי' }).click();
      for (let i = 0; i < 25 && israelTime(appt(o.fake, 'אביגיל ר.').start_at) !== '19:00'; i++) await o.page.waitForTimeout(200);
      assert.deepEqual([israelTime(appt(o.fake, 'אביגיל ר.').start_at), israelTime(appt(o.fake, 'אביגיל ר.').end_at)], ['19:00', '19:30']);
      await goto(o.page, '/appointments');
      await block(o.page, /^19:00–19:30 אביגיל ר\./).waitFor();
      d = await openNew(o.page, true);
      await d.getByLabel('שירות').selectOption({ label: 'קרבון · ללא משך' });
      assert.equal(await d.getByRole('button', { name: 'קביעת התור' }).isDisabled(), true);
      await d.getByText('בחרו משך כדי לראות את השעות הפנויות.').waitFor();
    });
    await step('observed: no length, start and end typed, then another hour chip — the end follows the start (start + 1h)', async () => {
      const d = dialog(o.page);
      await d.getByLabel('או שעה אחרת').fill('19:00');
      await d.getByLabel('סיום').fill('20:00');
      await d.getByRole('button', { name: '10:00', exact: false }).first().click().catch(async () => { await d.locator('button', { hasText: /^\d\d:\d\d$/ }).first().click(); });
      await o.page.waitForTimeout(500);
      const start = await d.getByLabel('או שעה אחרת').inputValue(), end = await d.getByLabel('סיום').inputValue();
      const chips = await d.locator('button', { hasText: /^\d\d:\d\d$/ }).allInnerTexts();
      await shot(o.page, 'svcqa-typed-end-then-chip.png', false);
      const plus = `${String(Number(start.slice(0, 2)) + 1).padStart(2, '0')}${start.slice(2)}`;
      assert.equal(end, plus, `start ${start}, end ${end} — the chips offered (${chips.length}) were free for 1h`);
    });
    await o.ctx.close();

    const k = await open(PHONE, tables(), karin);
    current = k.page;
    await step('Karin ("יומן בלבד"): adds a service with no length, in "שירותים" and from the appointment, and books it — no money, no delete', async () => {
      await goto(k.page, '/appointments');
      await block(k.page, /^15:30–16:00 אביגיל ר\./).waitFor({ timeout: 120_000 });
      await k.page.getByRole('button', { name: 'שירותים', exact: true }).click();
      await k.page.getByLabel('שם הטיפול').fill('בדיקת עור');
      await k.page.getByRole('button', { name: 'ללא משך', exact: true }).click();
      await k.page.getByRole('button', { name: 'הוספה', exact: true }).click();
      await svcCard(k.page, 'בדיקת עור', 'עריכה').getByText('ללא משך', { exact: true }).waitFor();
      assert.equal(svcRow(k.fake, 'בדיקת עור').minutes, null);
      assert.equal(await k.page.getByRole('button', { name: 'מחיקה', exact: true }).count(), 0);
      assert.equal(await k.page.getByText(/₪/).count(), 0, 'no money');
      await shot(k.page, 'svcqa-karin-services-phone.png');
      await k.page.getByRole('button', { name: 'יומן תורים', exact: true }).click();
      const d = await openNew(k.page, true);
      await d.getByRole('button', { name: '+ שירות חדש' }).click();
      const ns = d.getByRole('group', { name: 'שירות חדש' });
      await ns.getByLabel('שם השירות').fill('שיחת היכרות');
      await ns.getByRole('button', { name: 'ללא משך', exact: true }).click();
      await ns.getByRole('button', { name: 'שמירת השירות' }).click();
      await ns.waitFor({ state: 'detached' });
      assert.equal(svcRow(k.fake, 'שיחת היכרות').minutes, null);
      assert.equal(await d.getByLabel('שירות').inputValue(), svcRow(k.fake, 'שיחת היכרות').id);
      await d.getByRole('group', { name: 'משך התור' }).getByRole('button', { name: 'רבע שעה', exact: true }).click();
      await d.getByLabel('או שעה אחרת').fill('19:45');
      await d.locator('input[list="crm-names"]').fill('טל ב.');
      await d.getByLabel(/^טלפון/).fill('050-0000031');
      await d.getByRole('button', { name: 'קביעת התור' }).click();
      await d.waitFor({ state: 'detached' });
      const a = appt(k.fake, 'טל ב.');
      assert.deepEqual([a.service_name, israelTime(a.start_at), israelTime(a.end_at)], ['שיחת היכרות', '19:45', '20:00']);
    });
    await k.ctx.close();

    const t = tables();
    (t.appointments as Row[]).push({ ...(t.appointments as Row[])[0], id: apptId(90), service_id: 'e0000000-0000-4000-8000-0000000000b1', service_name: 'ייעוץ', name: 'נועם ד.',
      phone: '050-0000032', start_at: at(TODAY, '19:00'), end_at: at(TODAY, '19:20'), status: 'booked', staff_id: null });
    const r = await open(DESK, t, owner);
    current = r.page;
    await step('the deposit and the register of a service with no length', async () => {
      await goto(r.page, '/appointments');
      await block(r.page, /^15:30–16:00 אביגיל ר\./).waitFor({ timeout: 120_000 });
      await r.page.getByRole('tab', { name: 'הכול' }).or(r.page.getByRole('tab', { name: 'רשימה' })).first().click();
      await r.page.getByText('מקדמה ₪50:').first().waitFor();
      await shot(r.page, 'svcqa-list-deposit-desktop.png', false);
      await goto(r.page, '/register');
      await r.page.getByText(/התור של נועם היום · 19:00/).waitFor({ timeout: 180_000 });
      await r.page.getByRole('button', { name: '+ הוסף לקופה' }).last().click();
      await r.page.getByText(/150/).first().waitFor();
      await shot(r.page, 'svcqa-register-desktop.png', false);
    });
    await r.ctx.close();

    assert.deepEqual(errors, [], `page errors: ${errors.join(' · ')}`);
  } finally {
    await browser.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (errors.length) console.log(`page errors: ${errors.join(' · ')}`);
  process.exit(failed.length || errors.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
