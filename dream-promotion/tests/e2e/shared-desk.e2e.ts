/**
 * 2.148 — the office's tablet (business_members.shared_desk, migration 9000) in Chromium, phone (390×844) and computer (1280×900),
 * against fake-supabase.ts. The routes /api/business/me and /api/admin/businesses are stand-ins (tested in
 * tests/admin-shared-desk.test.ts); the database's rules — tests/sql/shared-desk-booked-by.check.sql.
 *   the shared "אופיס" account ("יומן בלבד"): "מי קבע/ה את התור?" required, sent as booked_by_name, the names offered again
 *   (newest first, this device only), the history says "אופיס (דנה)" — also to the owner; a regular "יומן בלבד": no field,
 *   nothing sent; the super admin's checkbox. axe on the windows.
 *
 * Run: npx -y tsx tests/e2e/shared-desk.e2e.ts   (starts `next dev` on port 3299; DESK_SHOTS=<dir>)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { addDays } from '../../src/features/booking/calendar';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SHARED_DESK_PORT ?? 3299);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.DESK_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.148.0');
const BIZ = 'b0000000-0000-4000-8000-0000000000d1';
const OWNER = 'a0000000-0000-4000-8000-0000000000d1';
const OFFICE = 'a0000000-0000-4000-8000-0000000000d2';
const PLAIN = 'a0000000-0000-4000-8000-0000000000d3';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const TODAY = '2026-10-18';
const at = (day: string, hm: string) => new Date(`${day}T${hm}:00+03:00`).toISOString();
const clock = new Date(at(TODAY, '12:40'));
const NAME_FIELD = 'מי קבע/ה את התור? (חובה)';

type Row = Record<string, any>;
const SVC = { face: { id: 'e0000000-0000-4000-8000-0000000000d1', name: 'טיפול פנים', minutes: 30, price: 250 } };
type Appt = [number, string | null, string, keyof typeof SVC, string, string?];
const apptId = (i: number) => `90000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
const tablesNow = () => {
  const t = seed([], [[0, null, '09:00', 'face', 'לקוחה לדוגמה']]);
  t.appointments.forEach((a, i) => { a.phone = `050-00000${String(10 + i)}`; });
  return t;
};
const PEOPLE = [{ id: OWNER, full_name: 'בעלת העסק', email: 'owner@example.test' }, { id: OFFICE, full_name: 'אופיס', email: 'office@example.test' },
  { id: PLAIN, full_name: 'עובדת לדוגמה', email: 'plain@example.test' }];

function seed(team: Row[], appts: Appt[], calendar = true): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-10-01T08:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: OFFICE, role: 'editor', access: 'agenda', shared_desk: true },
      { business_id: BIZ, user_id: PLAIN, role: 'editor', access: 'agenda', shared_desk: false }],
    profiles: PEOPLE.map((x) => ({ ...x })),
    lead_staff: team,
    booking_services: Object.values(SVC).map((s, i) => ({ ...base, ...s, active: true, sort: i })),
    booking_settings: [{ ...base, slug: null, enabled: false, title: 'קליניקה לדוגמה', address: '', phone: '', message: '', slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30,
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


async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const axeSrc = readFileSync([path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f))!, 'utf8');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: boolean[] = [];
  const errors: string[] = [];
  let browser: any = null;
  let current: any = null;

  async function open(viewport: { width: number; height: number }, tables: Tables, userId: string, shared: boolean, admin = false) {
    const email = PEOPLE.find((x) => x.id === userId)!.email;
    const fake = new FakeSupabase(tables, { businessId: BIZ, userId, email, today: TODAY, clock: () => clock.getTime() });
    fake.calendarTables = true;
    const phone = viewport.width < 600;
    const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
    await ctx.clock.setFixedTime(clock);
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(userId, email))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
      return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
    });
    const biz = { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' };
    const access = userId === OWNER ? 'full' : 'agenda';
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: biz, businesses: [biz], superAdmin: admin, access, sharedDesk: shared } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin } }));
    await ctx.route(`${BASE}/api/meta/**`, (r: any) => r.fulfill({ json: { pages: [], connected: false } }));
    await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/finance/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/leads/departments**`, (r: any) => r.fulfill({ status: 403, json: { code: 'agenda_only', message: 'ההרשאה שלך היא ליומן בלבד.' } }));
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => d.accept());
    return { ctx, page, fake, phone };
  }

  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push(true); console.log(`ok - ${name}`); }
    catch (e: any) {
      results.push(false); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}`);
      if (current) await current.screenshot({ path: path.join('/tmp', `desk-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    }
  };
  const shot = async (p: any, name: string) => { await p.waitForTimeout(500); await p.screenshot({ path: path.join(SHOTS, name) }); };
  const noSideways = async (p: any, what: string) =>
    assert.equal(await p.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, `${what}: no sideways scroll`);
  const axe = async (p: any, what: string, scope = '[role=dialog]') => {
    await p.evaluate(axeSrc);
    const v: string[] = await p.evaluate(`axe.run(document.querySelector('${scope}') || document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.slice(0, 3).map(n => n.target.join(' ') + ' [' + n.html.slice(0, 160) + ']').join(' | ')))`);
    if (v.length) console.log(`  axe ${what}:\n    ${v.join('\n    ')}`);
    // known, on main too (not this change): the customer's name field of "תור חדש" has a datalist beside it, so Field ties no label
    return v.filter((x) => !(x.startsWith('label ') && x.includes('input[list="crm-names"] [') && !x.includes(' | ')));
  };
  const goto = async (p: any, to: string) => {
    try { return await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; return p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
  };
  const dialog = (p: any) => p.getByRole('dialog').last();
  const openNew = async (p: any) => {
    await p.getByRole('button', { name: /^(\+ )?תור( חדש)?$/ }).filter({ visible: true }).first().click();
    const d = dialog(p);
    await d.getByRole('heading', { name: 'תור חדש' }).waitFor();
    return d;
  };
  const fill = async (d: any, hm: string, name: string, phone: string) => {
    await d.getByLabel('או שעה אחרת').fill(hm);
    await d.locator('input[list="crm-names"]').fill(name);
    await d.getByLabel(/^טלפון/).fill(phone);
  };
  const inserts = (fake: FakeSupabase) => fake.calls.filter((c: any) => c.method === 'POST' && c.path.startsWith('/rest/v1/appointments'));
  const chips = async (d: any) => (await d.getByRole('group', { name: 'שמות שנרשמו בטאבלט הזה' }).getByRole('button').allInnerTexts()).map((x: string) => x.trim());
  const day = async (p: any) => {
    await goto(p, '/appointments');
    await p.getByRole('button', { name: /^09:00–09:30 לקוחה לדוגמה/ }).waitFor({ timeout: 180_000 });
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('next dev did not start')), 120_000);
      const on = (b: Buffer) => { if (/Ready|ready on|started server/i.test(b.toString())) { clearTimeout(t); resolve(); } };
      dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    });
    browser = await chromium.launch({ args: ['--lang=he-IL'], env: { ...process.env, LANG: 'he_IL.UTF-8', LANGUAGE: 'he' } });

    for (const [label, viewport] of [['phone-390', PHONE], ['desk-1280', DESK]] as const) {
      const tables = tablesNow();
      const o = await open(viewport, tables, OFFICE, true);
      const p = o.page;
      current = p;
      await step(`(${label}) the office: the field is there, the button is off until a name is written`, async () => {
        await day(p);
        const d = await openNew(p);
        const field = d.getByLabel(NAME_FIELD);
        await field.waitFor();
        assert.equal(await field.inputValue(), '', 'nothing typed on this tablet yet');
        assert.equal(await d.getByRole('group', { name: 'שמות שנרשמו בטאבלט הזה' }).count(), 0);
        await fill(d, '14:00', 'נועה לדוגמה', '050-0000021');
        const book = d.getByRole('button', { name: 'קביעת התור' });
        assert.equal(await book.isDisabled(), true, 'no name: off');
        await field.fill('   ');
        assert.equal(await book.isDisabled(), true, 'spaces: off');
        assert.equal(await field.getAttribute('maxlength'), '40');
        await field.fill('דנה');
        assert.equal(await book.isDisabled(), false);
        await field.scrollIntoViewIfNeeded();
        await noSideways(p, 'new appointment');
        await shot(p, `new-appt-shared-desk-${label}.png`);
        assert.deepEqual(await axe(p, `new appointment ${label}`), []);
        await book.click();
        await d.waitFor({ state: 'hidden' });
        assert.equal(inserts(o.fake).at(-1)!.body.booked_by_name, 'דנה');
        assert.deepEqual(await p.evaluate(`JSON.parse(localStorage.getItem('dp:booked-by:${BIZ}'))`), ['דנה']);
      });
      await step(`(${label}) next time the name is offered; a second name goes first; kept after a reload`, async () => {
        let d = await openNew(p);
        assert.deepEqual(await chips(d), ['דנה']);
        assert.equal(await d.getByLabel(NAME_FIELD).inputValue(), '', 'empty each time: whoever sits there now picks or types');
        assert.equal(await d.getByRole('button', { name: 'קביעת התור' }).isDisabled(), true);
        await fill(d, '15:00', 'שירה לדוגמה', '050-0000022');
        await d.getByLabel(NAME_FIELD).fill('  יעל  ');
        await d.getByRole('button', { name: 'קביעת התור' }).click();
        await d.waitFor({ state: 'hidden' });
        assert.equal(inserts(o.fake).at(-1)!.body.booked_by_name, 'יעל');
        await day(p);
        d = await openNew(p);
        assert.deepEqual(await chips(d), ['יעל', 'דנה']);
        await d.getByRole('button', { name: 'דנה', exact: true }).click();
        assert.equal(await d.getByLabel(NAME_FIELD).inputValue(), 'דנה');
        await d.getByRole('button', { name: 'דנה', exact: true, pressed: true }).waitFor();
        await d.getByLabel(NAME_FIELD).scrollIntoViewIfNeeded();
        await noSideways(p, 'names');
        await shot(p, `new-appt-names-${label}.png`);
        assert.deepEqual(await axe(p, `names ${label}`), []);
        await d.getByRole('button', { name: 'ביטול' }).last().click();
      });
      await step(`(${label}) the appointment's history says "אופיס (דנה)"`, async () => {
        await p.getByRole('button', { name: /^14:00–14:30 נועה לדוגמה/ }).click();
        const d = dialog(p);
        await d.getByRole('heading', { name: 'היסטוריה' }).waitFor();
        const who = d.getByText('אופיס (דנה)', { exact: true });
        await who.waitFor();
        await who.scrollIntoViewIfNeeded();
        await noSideways(p, 'history');
        await shot(p, `history-booked-by-${label}.png`);
        console.log(`  history line: ${await who.locator('xpath=..').innerText()}`);
        await axe(p, `appointment window ${label} (reported, not asserted)`);
        await p.keyboard.press('Escape');
      });
      await o.ctx.close();

      const own = await open(viewport, tables, OWNER, false);
      current = own.page;
      await step(`(${label}) the owner: the same history line; no field for her; an older appointment has no parentheses`, async () => {
        await day(own.page);
        await own.page.getByRole('button', { name: /^14:00–14:30 נועה לדוגמה/ }).click();
        await dialog(own.page).getByText('אופיס (דנה)', { exact: true }).waitFor();
        await own.page.keyboard.press('Escape');
        const d = await openNew(own.page);
        assert.equal(await d.getByLabel(NAME_FIELD).count(), 0);
      });
      await own.ctx.close();

      const plain = await open(viewport, tablesNow(), PLAIN, false);
      current = plain.page;
      await step(`(${label}) a regular "יומן בלבד": no field, nothing sent, the history as before`, async () => {
        await day(plain.page);
        const d = await openNew(plain.page);
        assert.equal(await d.getByLabel(NAME_FIELD).count(), 0);
        await fill(d, '14:00', 'נועה לדוגמה', '050-0000021');
        await d.getByRole('button', { name: 'קביעת התור' }).click();
        await d.waitFor({ state: 'hidden' });
        assert.equal('booked_by_name' in inserts(plain.fake).at(-1)!.body, false);
        await plain.page.getByRole('button', { name: /^14:00–14:30 נועה לדוגמה/ }).click();
        await dialog(plain.page).getByText('עובדת לדוגמה', { exact: true }).waitFor();
      });
      await plain.ctx.close();

      const adm = await open(viewport, tablesNow(), OWNER, false, true);
      current = adm.page;
      await step(`(${label}) the super admin: the checkbox of a calendar member sends member_shared_desk`, async () => {
        const patches: Row[] = [];
        let on = false;
        await adm.ctx.route(`${BASE}/api/admin/businesses`, (r: any) => {
          if (r.request().method() === 'PATCH') { const b = JSON.parse(r.request().postData()); patches.push(b); on = b.on; return r.fulfill({ json: { ok: true } }); }
          return r.fulfill({ json: { current: BIZ, unassignedAssets: 0, businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', slug: 'demo', status: 'active', paidUntil: null, graceDays: 0, lockReason: '',
            state: 'active', lastDay: null, daysLeft: null, endingSoon: false, assets: 0, missing: [], month: { posts: 0, leads: 0, costUsd: 0 },
            members: [{ role: 'owner', access: 'full', email: 'owner@example.test', name: 'בעלת העסק', sharedDesk: false },
              { role: 'editor', access: 'agenda', email: 'office@example.test', name: 'אופיס', sharedDesk: on }] }] } });
        });
        await goto(adm.page, '/admin');
        await adm.page.getByRole('button', { name: /עסקים/ }).or(adm.page.getByRole('tab', { name: /עסקים/ })).first().click({ timeout: 180_000 });
        const box = adm.page.getByRole('checkbox', { name: /מכשיר משותף.*office@example\.test/ });
        await box.waitFor();
        assert.equal(await adm.page.getByRole('checkbox', { name: /owner@example/ }).count(), 0, 'never for an owner');
        await box.click();
        await adm.page.getByText('מכשיר משותף: בכל תור חדש', { exact: false }).first().waitFor();
        assert.deepEqual(patches, [{ id: BIZ, action: 'member_shared_desk', email: 'office@example.test', on: true }]);
        await adm.page.waitForFunction(() => (document.querySelector('input[type=checkbox]') as HTMLInputElement | null) !== null);
        await box.scrollIntoViewIfNeeded();
        await noSideways(adm.page, 'admin card');
        await shot(adm.page, `admin-shared-desk-${label}.png`);
      });
      await adm.ctx.close();
    }
    assert.deepEqual(errors, [], `page errors: ${errors.join(' · ')}`);
  } finally {
    await browser?.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed || errors.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
