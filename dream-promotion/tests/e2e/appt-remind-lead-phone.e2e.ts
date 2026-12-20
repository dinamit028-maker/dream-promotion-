/**
 * 2.144.5: the appointment's reminder / call / charge use the appointment's phone, else the client's (apptPhone). An appointment booked
 * without a phone whose client card got one later still shows "💬 תזכורת" (list and the appointment's window), and it opens wa.me with
 * the client's number; no phone anywhere -> "💬 אין טלפון לתזכורת — הוספה" opens the client card; adding a phone there brings the reminder.
 * Run: npx -y tsx tests/e2e/appt-remind-lead-phone.e2e.ts   (next dev on port 3257; REMIND_SHOTS=<dir>)
 * Invented data only: 050-00000NN phones, example.test.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_REMIND_PORT ?? 3257);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.REMIND_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.144.5');
const BIZ = 'b0000000-0000-4000-8000-0000000000c5';
const OWNER = 'a0000000-0000-4000-8000-0000000000c5';
const SAGIT = 'c0000000-0000-4000-8000-0000000000c5';
const L_PHONE = 'd0000000-0000-4000-8000-0000000000c1';   // client card with a phone
const L_NONE = 'd0000000-0000-4000-8000-0000000000c2';    // client card without one
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const TODAY = '2026-11-30';
const at = (hm: string) => new Date(`${TODAY}T${hm}:00+02:00`).toISOString();
const clock = new Date(at('08:00'));
const A_LATER = 'f0000000-0000-4000-8000-0000000000c1', A_NONE = 'f0000000-0000-4000-8000-0000000000c2', A_OWN = 'f0000000-0000-4000-8000-0000000000c3';
const SVC = { id: 'e0000000-0000-4000-8000-0000000000c1', name: 'לייזר פנים', minutes: 30, price: 250 };

type Row = Record<string, any>;
function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-06-01T08:00:00Z' };
  const appt = (id: string, time: string, name: string, phone: string, lead: string | null) => ({ ...base, id, service_id: SVC.id, service_name: SVC.name, lead_id: lead, name, phone, email: '', note: '',
    start_at: at(time), end_at: new Date(Date.parse(at(time)) + 30 * 60_000).toISOString(), status: 'booked', source: 'manual', staff_id: SAGIT });
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, full_name: 'שגית פרץ', email: 'owner@example.test' }],
    lead_staff: [{ id: SAGIT, business_id: BIZ, name: 'שגית פרץ', phone: null, active: true, member_user_id: OWNER, practitioner: true, color: 'yellow', created_at: '2026-10-12T08:00:00Z' }],
    booking_services: [{ ...base, ...SVC, active: true, sort: 0 }],
    booking_settings: [{ ...base, slug: null, enabled: false, title: 'קליניקה לדוגמה', address: 'רחוב הדוגמה 1 תל אביב', phone: '', message: '', slot_minutes: 30,
      min_notice_minutes: 0, max_days_ahead: 30, hours: { 0: [['08:00', '20:00']], 1: [['08:00', '20:00']], 2: [['08:00', '20:00']], 3: [['08:00', '20:00']], 4: [['08:00', '20:00']] }, closed_dates: [] }],
    appointments: [
      appt(A_LATER, '10:00', 'נועה לדוגמה', '', L_PHONE),      // booked without a phone; the card got one later
      appt(A_NONE, '11:00', 'ליאור לדוגמה', '', L_NONE),       // no phone anywhere
      appt(A_OWN, '12:00', 'מיכל לדוגמה', '050-0000013', null), // its own phone, no card
    ],
    appointment_events: [],
    leads: [
      { ...base, id: L_PHONE, name: 'נועה לדוגמה', phone: '050-0000011', status: 'נקבע תור', source: 'תור', value: 0, tags: [], notes: '' },
      { ...base, id: L_NONE, name: 'ליאור לדוגמה', phone: '', status: 'נקבע תור', source: 'תור', value: 0, tags: [], notes: '' },
    ],
    lead_activities: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [], social_messages: [],
    register_settings: [], employees: [], catalog_items: [], sales: [], documents: [], payments: [], quotes: [], document_drafts: [],
    client_packages: [], client_package_uses: [], client_sessions: [], client_treatments: [], treatment_types: [],
    business_locations: [], registers: [], payment_requests: [],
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
      if (current) await current.screenshot({ path: path.join(SHOTS, `remind-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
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

  const axeSrc = readFileSync([path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f))!, 'utf8');
  /** known: a violation that exists on main too (reported separately, not part of this change) */
  const axe = async (p: any, what: string, known?: RegExp) => {
    await p.evaluate(axeSrc);
    const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.slice(0, 3).map(n => n.target.join(' ') + ' [' + n.html.slice(0, 160) + ']').join(' | ')))`);
    if (known && v.some((x) => known.test(x))) console.log(`  (known, not from this change) ${what}: ${v.filter((x) => known.test(x)).join(' ; ')}`);
    assert.deepEqual(v.filter((x) => !known?.test(x)), [], `axe: ${what}`);
  };
  const lastWa = async (p: any) => { const o: string[] = await p.evaluate('window.__opened'); return o.at(-1) ?? ''; };
  const REM = '💬 תזכורת', NOPH = '💬 אין טלפון לתזכורת — הוספה';

  try {
    const phone = await open(PHONE, owner);
    const desk = await open(DESK, owner);
    for (const [label, t] of [['phone-390', phone], ['desk-1280', desk]] as const) {
      const p = t.page;
      const card = (name: string) => p.locator('section .grid > div').filter({ hasText: name });
      await step(`(${label}) list: reminder for a card-only phone, "no phone" for none, wa.me gets the client's number`, async () => {
        current = p;
        await goto(p, '/appointments');
        await ready(p);
        await p.getByRole('tab', { name: 'רשימה' }).click();
        await p.getByText('נועה לדוגמה').first().waitFor();
        const n = card('נועה לדוגמה');
        await n.getByRole('button', { name: REM }).waitFor();
        assert.ok(await n.locator('a[href^="tel:"]').count() >= 1, 'call link for the client phone');
        assert.equal(await card('ליאור לדוגמה').getByRole('button', { name: NOPH }).count(), 1, 'no phone anywhere');
        assert.equal(await card('ליאור לדוגמה').getByRole('button', { name: REM }).count(), 0);
        assert.equal(await card('מיכל לדוגמה').getByRole('button', { name: REM }).count(), 1, 'own phone, no card');
        assert.equal(await card('מיכל לדוגמה').getByRole('button', { name: NOPH }).count(), 0, 'no card: no add button');
        await fits(p, 'the list');
        await shot(p, `list-${label}.png`);
        await axe(p, `list ${label}`);
        await n.getByRole('button', { name: REM }).click();
        assert.match(await lastWa(p), /^https:\/\/wa\.me\/972500000011\?/, 'the client card number');
        await card('מיכל לדוגמה').getByRole('button', { name: REM }).click();
        assert.match(await lastWa(p), /^https:\/\/wa\.me\/972500000013\?/, 'the appointment own number');
      });
      await step(`(${label}) the appointment window: same, and no phone -> add -> the reminder appears`, async () => {
        current = p;
        await goto(p, '/appointments');
        await ready(p);
        await p.getByRole('tab', { name: 'רשימה' }).click();
        await p.getByText('נועה לדוגמה').first().waitFor();
        await card('נועה לדוגמה').getByRole('button', { name: /שינוי והיסטוריה/ }).click();
        let d = p.getByRole('dialog').last();
        await d.getByRole('button', { name: REM }).waitFor();
        await fits(p, 'the window');
        await shot(p, `sheet-phone-from-card-${label}.png`);
        await axe(p, `sheet ${label}`, /bg-primary-soft px-2\.5 py-0\.5 text-xs font-bold text-primary/);
        await d.getByRole('button', { name: REM }).click();
        assert.match(await lastWa(p), /^https:\/\/wa\.me\/972500000011\?/);
        await p.keyboard.press('Escape'); await d.waitFor({ state: 'hidden' });
        await card('ליאור לדוגמה').getByRole('button', { name: /שינוי והיסטוריה/ }).click();
        d = p.getByRole('dialog').last();
        await d.getByRole('button', { name: NOPH }).waitFor();
        assert.equal(await d.getByRole('button', { name: REM }).count(), 0);
        await shot(p, `sheet-no-phone-${label}.png`);
        await d.getByRole('button', { name: NOPH }).click();
        const cc = p.getByRole('dialog').last();
        await cc.getByLabel('טלפון').waitFor();
        await shot(p, `client-card-add-phone-${label}.png`);
        await cc.getByLabel('טלפון').fill('050-0000012');
        await cc.getByRole('button', { name: 'שמירת פרטים' }).click();
        await cc.getByRole('link', { name: /וואטסאפ/ }).waitFor();   // the card now has a phone: its WhatsApp link, and the details fold
        await p.keyboard.press('Escape');
        await p.waitForTimeout(500);
        if (await p.getByRole('dialog').count() === 0) await card('ליאור לדוגמה').getByRole('button', { name: /שינוי והיסטוריה/ }).click();
        d = p.getByRole('dialog').last();
        await d.getByRole('button', { name: REM }).waitFor();
        await d.getByRole('button', { name: REM }).click();
        assert.match(await lastWa(p), /^https:\/\/wa\.me\/972500000012\?/, 'the number added to the card');
        await shot(p, `sheet-after-add-${label}.png`);
      });
    }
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
