/**
 * 2.159.0 QA — gaps of staff-ledger.e2e.ts (same harness): a line whose appointment was moved after it was written stays visible
 * on its day; after saving the settings the screen shows the new values; saving with no practitioner checked does not lock the
 * owner out; an editor who is not the owner sees no contact deletion (round 3: the owner only); a purge of the client file refused for a wrong
 * name takes no name off the staff's lines; after "delete from everyone" the name is nowhere in "סגירת יום"; 1280px pictures.
 * All data invented.
 * Run: npx -y tsx tests/e2e/staff-ledger-qa.e2e.ts   (port 3264)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_LEDGER_QA_PORT ?? 3264);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000d9';
const OWNER = 'a0000000-0000-4000-8000-0000000000d1';
const KARIN = 'a0000000-0000-4000-8000-0000000000d2';
const DANA = 'a0000000-0000-4000-8000-0000000000d3';
const NOA = 'd0000000-0000-4000-8000-0000000000d1';
const RONI = 'd0000000-0000-4000-8000-0000000000d2';
const MAYA = 'd0000000-0000-4000-8000-0000000000d3';
const S_KARIN = 'c0000000-0000-4000-8000-0000000000d2';
const S_DANA = 'c0000000-0000-4000-8000-0000000000d3';
const LEGS = 'e0000000-0000-4000-8000-0000000000d1';
const PKG = 'f0000000-0000-4000-8000-0000000000d1';
const PHONE = { width: 390, height: 844 };
const TABLET = { width: 820, height: 1180 };
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const offset = /GMT\+0?(\d)/.exec(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', timeZoneName: 'shortOffset' }).format(new Date()))?.[1] ?? '2';
const at = (hm: string) => new Date(`${TODAY}T${hm}:00+0${offset}:00`).toISOString();
const NOW = new Date(at('18:00'));
const A9 = '90000000-0000-4000-8000-0000000000d1', A11 = '90000000-0000-4000-8000-0000000000d2', A13 = '90000000-0000-4000-8000-0000000000d3', AD = '90000000-0000-4000-8000-0000000000d4';

type Row = Record<string, any>;

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const appt = (id: string, lead: string, name: string, phone: string, svc: string, hm: string, end: string, status: string, staff = S_KARIN) => ({ ...base, id, service_id: LEGS,
    service_name: svc, lead_id: lead, name, phone, email: '', note: '', start_at: at(hm), end_at: at(end), status, source: 'manual', staff_id: staff });
  return {
    businesses: [{ id: BIZ, name: 'קליניקה לבדיקה', status: 'active', paid_until: null, grace_days: 0 }],
    brands: [{ ...base, name: 'קליניקה לבדיקה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: KARIN, role: 'editor', access: 'calendar' },
      { business_id: BIZ, user_id: DANA, role: 'editor', access: 'calendar' }],
    profiles: [{ id: OWNER, full_name: 'בעלת העסק', email: 'owner@example.test' }, { id: KARIN, full_name: 'קרין בדיקה', email: 'karin@example.test' },
      { id: DANA, full_name: 'דנה בדיקה', email: 'dana@example.test' }],
    register_settings: [{ ...base, business_type: 'licensed', entity_type: 'company', vat_rate: 18, pay_link: '', dealer_number: '000000018', legal_name: 'קליניקה לבדיקה', street: 'בדיקה', house_no: '1', city: 'עיר', zip: '' }],
    lead_staff: [
      { id: S_KARIN, business_id: BIZ, name: 'קרין בדיקה', phone: null, active: true, member_user_id: KARIN, practitioner: true, color: 'pink', created_at: '2026-01-01T00:00:00Z' },
      { id: S_DANA, business_id: BIZ, name: 'דנה בדיקה', phone: null, active: true, member_user_id: DANA, practitioner: true, color: 'teal', created_at: '2026-01-01T00:00:00Z' }],
    booking_services: [{ ...base, id: LEGS, name: 'לייזר רגליים', minutes: 60, price: 300, active: true, sort: 0 }],
    booking_settings: [{ ...base, slug: null, enabled: false, title: 'קליניקה', address: '', phone: '', message: '', slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30,
      hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [['08:00', '20:00']]])), closed_dates: [] }],
    appointments: [appt(A9, NOA, 'נועה בדיקה', '0500000021', 'לייזר רגליים', '09:00', '10:00', 'done'), appt(A11, RONI, 'רוני בדיקה', '0500000022', 'טיפול פנים', '11:00', '12:00', 'done'),
      appt(A13, RONI, 'רוני בדיקה', '0500000022', 'לייזר רגליים', '13:00', '14:00', 'no_show'), appt(AD, NOA, 'נועה בדיקה', '0500000021', 'לייזר רגליים', '15:00', '16:00', 'done', S_DANA)],
    leads: [{ ...base, id: NOA, name: 'נועה בדיקה', phone: '0500000021', source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' },
      { ...base, id: RONI, name: 'רוני בדיקה', phone: '0500000022', source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' },
      { ...base, id: MAYA, name: 'מאיה בדיקה', phone: '0500000023', source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' }],
    staff_ledger_settings: [{ business_id: BIZ, enabled: true, day_fee: 350, staff_ids: [S_KARIN] }],
    staff_ledger_days: [], staff_ledger_lines: [], staff_ledger_months: [],
    client_packages: [{ id: PKG, business_id: BIZ, lead_id: NOA, name: 'לייזר רגליים 6', kind: 'record', sessions_total: 6, price: 0, status: 'active', sold_on: TODAY, booking_service_ids: [LEGS], created_at: '2026-01-01T00:00:00Z' }],
    client_package_uses: [{ id: 'f0000000-0000-4000-8000-0000000000e1', business_id: BIZ, lead_id: NOA, package_id: PKG, session_id: null, appointment_id: A9, used_at: at('10:05'), returned_at: null }],
    treatment_types: [], client_treatments: [], client_sessions: [], client_file_views: [], appointment_events: [],
    catalog_items: [], employees: [], business_finance_profile: [], sales: [], documents: [], sale_refunds: [], stock_movements: [], register_shifts: [],
    content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [], social_messages: [],
    payments: [], quotes: [], expenses: [], document_drafts: [], document_cancellations: [], tax_allocations: [], finance_audit_log: [], finance_access_grants: [],
    payment_requests: [], business_locations: [], registers: [], tax_allocation_rules: [],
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

/** the route's service-role client, answered by the fake: REST / RPC through fake.handle, auth from the token */
function serverSide(fake: FakeSupabase) {
  const db: any = createClient('http://sb.test', 'service-test-key', {
    auth: { persistSession: false },
    global: {
      fetch: (async (input: any, init: any = {}) => {
        const url = String(input?.url ?? input), method = String(init.method ?? 'GET').toUpperCase();
        const headers: Record<string, string> = {};
        new Headers(init.headers ?? {}).forEach((v, k) => { headers[k] = v; });
        const r = fake.handle(method, url, headers, typeof init.body === 'string' ? init.body : null);
        return new Response(r.status === 204 ? null : r.body ?? '', { status: r.status, headers: r.headers });
      }) as typeof fetch,
    },
  });
  db.auth.getUser = async (token: string) => ({ data: { user: { id: JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub } }, error: null });
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
}

async function main() {
  const axeFile = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axeFile, 'axe-core is missing — run `npm ci` in storefront/');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  mkdirSync(SHOTS, { recursive: true });

  const tables = seed();
  const server = new FakeSupabase(tables, { businessId: BIZ, userId: OWNER, email: 'owner@example.test', today: TODAY, clock: () => Date.now() });
  server.staffLedger9400 = true;
  serverSide(server);
  const route = await import('../../src/app/api/staff-ledger/route') as Record<string, any>;
  // 2.159.0 round 4: the contact's deletion by the server (client_delete_as, migration 9410 — on in this fake)
  const deleteRoute = await import('../../src/app/api/leads/delete/route') as Record<string, any>;
  server.clientDelete9410 = true;
  const routeLog: { method: string; url: string; status: number; body: string }[] = [];

  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const errors: string[] = [];
  const axeFound: string[] = [];
  let browser: any;
  const contexts: any[] = [];
  let current: any = null;

  type Who = 'owner' | 'karin' | 'dana';
  const ids: Record<Who, string> = { owner: OWNER, karin: KARIN, dana: DANA };
  async function open(who: Who, viewport: { width: number; height: number }, theme: 'dark' | 'light' = 'dark') {
    const userId = ids[who], email = `${who}@example.test`;
    const fake = new FakeSupabase(tables, { businessId: BIZ, userId, email, today: TODAY });
    fake.staffLedger9400 = server.staffLedger9400;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', hasTouch: true });
    contexts.push(ctx);
    await ctx.clock.setFixedTime(NOW);
    await ctx.addInitScript((t: string) => localStorage.setItem('dp-theme', t), theme);
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(userId, email))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (r: any) => {
      const req = r.request();
      if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
      try {
        const x = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        return r.fulfill({ status: x.status, body: x.body ?? '', headers: { ...(x.headers ?? {}), ...cors } });
      } catch (e: any) { return r.fulfill({ status: 500, json: { message: `fake: ${e?.message}` }, headers: cors }); }
    });
    const biz = { id: BIZ, name: 'קליניקה לבדיקה', state: 'active' };
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: biz, businesses: [biz], superAdmin: false, access: (tables.business_members as Row[]).find((m) => m.user_id === userId)!.access } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    await ctx.route(`${BASE}/api/meta/**`, (r: any) => r.fulfill({ json: { pages: [], connected: false } }));
    await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
    await ctx.route(`${BASE}/api/finance/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/leads/departments**`, (r: any) => r.fulfill(who !== 'owner' ? { status: 403, json: { code: 'calendar_only', message: 'ההרשאה שלך היא ליומן וללידים בלבד.' } }
      : { json: { ready: true, connected: false, owner: true, me: [], staff: [], departments: [], defaultStaffId: null } }));
    await ctx.route(`${BASE}/api/staff-ledger**`, async (r: any) => {
      const req = r.request();
      const h = await req.allHeaders();
      const res: Response = await route[req.method()](new Request(req.url(), { method: req.method(),
        headers: { authorization: h.authorization ?? '', 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${Object.keys(ids).indexOf(who) + 1}` },
        body: req.method() === 'GET' ? undefined : req.postData() }));
      const body = await res.text();
      routeLog.push({ method: req.method(), url: req.url().replace(BASE, ''), status: res.status, body });
      return r.fulfill({ status: res.status, contentType: 'application/json', body });
    });
    await ctx.route(`${BASE}/api/leads/delete`, async (r: any) => {
      const req = r.request();
      const h = await req.allHeaders();
      const res: Response = await deleteRoute[req.method()](new Request(req.url(), { method: req.method(),
        headers: { authorization: h.authorization ?? '', 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${Object.keys(ids).indexOf(who) + 11}` },
        body: req.method() === 'GET' ? undefined : req.postData() }));
      const body = await res.text();
      routeLog.push({ method: req.method(), url: req.url().replace(BASE, ''), status: res.status, body });
      return r.fulfill({ status: res.status, contentType: 'application/json', body });
    });
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => d.accept());
    current = page;
    return page;
  }

  const goto = async (p: any, to: string) => {
    try { return await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; return p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
  };
  const step = async (name: string, fn: () => Promise<void>) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the step did not end in 180s')), 180_000); });
    try { await Promise.race([fn(), late]); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) {
      results.push({ name, ok: false, error: e.message });
      console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 12).join('\n  ')}\n  routes:\n    ${routeLog.slice(-5).map((x) => `${x.status} ${x.method} ${x.url} ${x.body.slice(0, 160)}`).join('\n    ')}`);
      if (current) await current.screenshot({ path: path.join(SHOTS, `ledger-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    } finally { clearTimeout(timer); }
  };
  const dialog = (p: any) => p.getByRole('dialog').last();
  const ledger = (p: any) => p.locator('section[aria-labelledby="ledger-title"]');
  const shot = async (p: any, name: string, full = true) => { await p.waitForTimeout(500); await p.screenshot({ path: path.join(SHOTS, `ledger-${name}.png`), fullPage: full }); };
  /** the page never scrolls sideways, no control is off the screen, and every control of the ledger is at least 44px high */
  const fits = async (p: any, what: string) => {
    await p.waitForTimeout(400);
    const bad: string[] = await p.evaluate(`(() => {
      const w = window.innerWidth, out = [];
      if (document.documentElement.scrollWidth > w + 1) out.push('the page scrolls sideways: ' + document.documentElement.scrollWidth);
      if (document.documentElement.dir !== 'rtl') out.push('not rtl');
      const shown = function (e) { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const scroller = function (e) { const cs = getComputedStyle(e); return /(auto|scroll)/.test(cs.overflowX) && e.scrollWidth > e.clientWidth + 1; };
      const inScroller = function (e) { for (let q = e.parentElement; q; q = q.parentElement) if (scroller(q)) return true; return false; };
      Array.from(document.querySelectorAll('button, a, input, select, textarea')).filter(function (e) { return shown(e) && !inScroller(e); })
        .filter(function (e) { const b = e.getBoundingClientRect(); return b.left < -1 || b.right > w + 1; })
        .forEach(function (e) { out.push('off screen: "' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30) + '"'); });
      const mine = Array.from(document.querySelectorAll('section[aria-labelledby="ledger-title"] button, section[aria-labelledby="ledger-title"] input, section[aria-labelledby="ledger-title"] select, [role=dialog] button, [role=dialog] input'));
      mine.filter(shown).forEach(function (e) {
        const b = e.getBoundingClientRect();
        const box = e.type === 'checkbox' ? e.closest('label').getBoundingClientRect() : b;
        if (box.height < 43.5) out.push('small target: "' + (e.getAttribute('aria-label') || e.textContent || e.type || '').trim().slice(0, 30) + '" ' + Math.round(box.height));
      });
      return out.slice(0, 8);
    })()`);
    assert.deepEqual(bad, [], `${what}: ${bad.join(' · ')}`);
  };
  /** axe on the part that is new: serious and critical only */
  const axe = async (p: any, css: string, what: string) => {
    if (!(await p.evaluate('Boolean(window.axe)'))) await p.addScriptTag({ content: axeSrc });
    const found: string[] = await p.evaluate(async (sel: string) => {
      const el = Array.from(document.querySelectorAll(sel)).pop();
      const r = await (window as any).axe.run(el, { resultTypes: ['violations'] });
      return r.violations.filter((v: any) => v.impact === 'serious' || v.impact === 'critical').map((v: any) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n: any) => `${n.html.slice(0, 90)} [${n.any?.[0]?.data?.contrastRatio ?? ''} ${n.any?.[0]?.data?.fgColor ?? ''}/${n.any?.[0]?.data?.bgColor ?? ''}]`).join(' | ')}`);
    }, css);
    axeFound.push(...found.map((f) => `${what}: ${f}`));
  };
  const appointments = async (p: any) => {
    await goto(p, '/appointments');
    await p.getByRole('button', { name: 'יומן תורים' }).waitFor({ timeout: 120_000 });
    await p.waitForTimeout(1500);   // the ledger's "me" answers after the screen
  };
  const openLedger = async (p: any) => {
    await appointments(p);
    await p.getByRole('button', { name: 'סגירת יום', exact: true }).click();
    await ledger(p).getByRole('checkbox', { name: 'עבדתי היום' }).waitFor();
  };
  const apptRow = (p: any, hm: string) => ledger(p).locator('li').filter({ hasText: hm }).first();
  const addAmount = async (p: any, row: any, amount: string, method: string, note = '', receiver = '') => {
    await row.getByRole('button', { name: '+ סכום' }).click();
    const d = dialog(p);
    await d.getByLabel('סכום ₪').fill(amount);
    await d.getByRole('radio', { name: method }).click();
    if (receiver) await d.getByRole('radiogroup', { name: 'מי קיבל/ה?' }).getByRole('radio', { name: receiver }).click();
    if (note) await d.getByLabel('הערה (לא חובה)').fill(note);
    await d.getByRole('button', { name: 'רישום' }).click();
    await d.waitFor({ state: 'detached' });
  };
  const lines = () => tables.staff_ledger_lines as Row[];
  const thisMonth = TODAY.slice(0, 7);

  try {
    await waitForServer(dev);
    browser = await chromium.launch({ args: ['--lang=he-IL'], env: { ...process.env, LANG: 'he_IL.UTF-8', LANGUAGE: 'he' } });
    await fetch(`${BASE}/appointments`).catch(() => null);

    const DESKTOP = { width: 1280, height: 900 };
    const settings = () => (tables.staff_ledger_settings as Row[])[0];
    const owner = await open('owner', DESKTOP);
    await step('desktop 1280: the day, the sheet, the month and the settings fit', async () => {
      settings().owner_label = 'שגית בדיקה';
      await openLedger(owner);
      await ledger(owner).getByRole('checkbox', { name: 'עבדתי היום' }).check();
      await owner.getByText('✓ נרשם יום עבודה').waitFor();
      await addAmount(owner, apptRow(owner, '09:00'), '800', 'מזומן');
      await addAmount(owner, apptRow(owner, '09:00'), '200', 'פייבוקס', 'חלק שני', 'שגית בדיקה');
      await addAmount(owner, apptRow(owner, '11:00'), '120', 'ביט');
      await apptRow(owner, '09:00').getByRole('button', { name: '+ סכום' }).click();
      await dialog(owner).getByRole('radiogroup', { name: 'מי קיבל/ה?' }).waitFor();
      await shot(owner, 'desktop-sheet', false);
      await dialog(owner).getByRole('button', { name: 'ביטול' }).click();
      await fits(owner, 'desktop day');
      await shot(owner, 'desktop-owner-day');
      await ledger(owner).getByRole('button', { name: 'חודש', exact: true }).click();
      await ledger(owner).getByRole('heading', { name: 'סיכום החודש' }).waitFor();
      await fits(owner, 'desktop month');
      await shot(owner, 'desktop-owner-month');
      await ledger(owner).getByRole('button', { name: 'הגדרות סגירת יום' }).click();
      await ledger(owner).getByLabel('השם שלך בסגירת היום').waitFor();
      await shot(owner, 'desktop-owner-settings');
    });

    await step('an appointment moved to another day after its amount was written: the line is still shown on its day, with "ביטול"', async () => {
      const appt = (tables.appointments as Row[]).find((x) => x.id === A11)!;
      const was = [appt.start_at, appt.end_at];
      appt.start_at = '2027-03-01T09:00:00Z'; appt.end_at = '2027-03-01T10:00:00Z';
      try {
        const p = await open('karin', PHONE);
        await openLedger(p);
        await shot(p, 'phone-moved-appointment');
        await ledger(p).getByText('₪1,120').first().waitFor();
        assert.equal(await ledger(p).getByRole('button', { name: /ביטול השורה ₪120 ביט/ }).count(), 1, 'the ₪120 line is counted in the total but shown nowhere');
      } finally { [appt.start_at, appt.end_at] = was; }
    });

    await step('settings saved: reopening them shows the new fee and name (without a refresh)', async () => {
      const p = await open('owner', DESKTOP);
      await openLedger(p);
      const l = ledger(p);
      await l.getByRole('button', { name: 'הגדרות סגירת יום' }).click();
      await l.getByLabel('דמי יום ₪ (ברירת מחדל ליום חדש)').fill('400');
      await l.getByLabel('השם שלך בסגירת היום').fill('שם חדש');
      await l.getByRole('button', { name: 'שמירת ההגדרות' }).click();
      await p.getByText(/ההגדרות נשמרו/).waitFor();
      await shot(p, 'desktop-settings-saved');
      await l.getByRole('button', { name: 'הגדרות סגירת יום' }).click();
      assert.deepEqual([await l.getByLabel('דמי יום ₪ (ברירת מחדל ליום חדש)').inputValue(), await l.getByLabel('השם שלך בסגירת היום').inputValue()],
        ['400', 'שם חדש'], 'the reopened settings show the old values (saving again puts them back)');
    });

    await step('saving with no practitioner checked does not lock the owner out of "סגירת יום"', async () => {
      const was = [...settings().staff_ids];
      try {
        const p = await open('owner', DESKTOP);
        await openLedger(p);
        const l = ledger(p);
        await l.getByRole('button', { name: 'הגדרות סגירת יום' }).click();
        await l.getByRole('group', { name: 'מי רושמת סגירת יום' }).getByRole('checkbox', { name: 'קרין בדיקה' }).uncheck();
        await l.getByRole('button', { name: 'שמירת ההגדרות' }).click();
        await p.waitForTimeout(1500);
        await appointments(p);
        assert.equal(await p.getByRole('button', { name: 'סגירת יום', exact: true }).count(), 1, 'the entry is gone — only the SQL Editor can bring it back');
      } finally { settings().staff_ids = was; }
    });

    const card = async (p: any, who: RegExp) => {
      await goto(p, '/leads');
      await p.getByRole('button', { name: who }).first().click({ timeout: 120_000 });
      return dialog(p);
    };
    const roniLines = () => lines().filter((x) => x.appointment_id === A11).map((x) => x.client_name);

    await step('an editor who is not the owner (a business with "סגירת יום"): no contact deletion at all (the owner only, 27.12.2026) — no checkbox', async () => {
      const m = (tables.business_members as Row[]).find((x) => x.user_id === DANA)!;
      m.access = 'full';
      try {
        const p = await open('dana', PHONE);
        const asked: string[] = [];
        p.on('dialog', (d: any) => asked.push(d.message()));
        const c = await card(p, /מאיה בדיקה/);
        await c.getByText('פרטים', { exact: true }).click();
        await c.getByRole('button', { name: 'שמירת פרטים' }).or(c.getByRole('button', { name: 'נשמר' })).first().waitFor();
        await p.waitForTimeout(2000);   // the member's role answers after the card
        // the owner's decision (27.12.2026): only the owner deletes a client — an editor never sees the button (the database refuses too)
        assert.equal(await c.getByRole('button', { name: 'מחיקת איש הקשר' }).count(), 0, 'an editor sees "מחיקת איש הקשר"');
        assert.deepEqual(asked, []);
        assert.equal(await p.getByRole('checkbox', { name: /סגירת יום/ }).count(), 0);
        assert.ok((tables.leads as Row[]).some((l) => l.id === MAYA), 'nothing deleted');
      } finally { m.access = 'calendar'; }
    });

    await step('purge of a client file refused for a wrong name, box ticked: no name comes off the staff\'s lines', async () => {
      const p = await open('owner', PHONE);
      // the card's declarations part as the owner gets it; the purge answers as app/api/client-file/purge does for a wrong name
      await p.route(`${BASE}/api/client-file/**`, (r: any) => {
        const url = r.request().url(), body = String(r.request().postData() ?? '');
        if (url.includes('/purge')) return r.fulfill({ status: 400, json: { code: 'confirm', message: 'כדי למחוק, הקלידו את שם הלקוח/ה בדיוק כמו בכרטיס.' } });
        if (body.includes('"action":"lead"')) return r.fulfill({ json: { declarations: [], requests: [], templates: [], types: [], copies: [], owner: true } });
        return r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } });
      });
      const c = await card(p, /רוני בדיקה/);
      await c.getByRole('button', { name: /מחיקת תיק הלקוח/ }).first().click();
      await c.getByLabel('שם הלקוח/ה לאישור המחיקה').fill('שם שגוי');
      await c.getByRole('checkbox', { name: /גם מהרישומים של הצוות/ }).check();   // round 4: "למחוק את השם גם מהרישומים של הצוות (סגירת יום)"
      await shot(p, 'phone-owner-purge-scrub', false);
      await c.getByRole('button', { name: 'מחיקה מהמערכת' }).click();
      await c.getByText(/בדיוק כמו בכרטיס/).waitFor();
      assert.deepEqual(roniLines(), ['רוני בדיקה'], 'the name was taken off (for good) although the purge was refused');
    });

    await step('"delete from everyone": the client\'s name is nowhere in "סגירת יום" afterwards', async () => {
      const p = await open('owner', PHONE);
      const c = await card(p, /רוני בדיקה/);
      await c.getByText('פרטים', { exact: true }).click();
      await c.getByRole('button', { name: 'מחיקת איש הקשר' }).click();
      const box = c.getByRole('group', { name: 'אישור מחיקה' });
      await box.getByRole('checkbox').check();
      await box.getByRole('button', { name: 'מחיקה' }).click();
      await c.waitFor({ state: 'detached' });
      await p.waitForTimeout(800);
      // as the database does when the contact goes (appointments.lead_id on delete set null; the appointment keeps its name)
      for (const x of tables.appointments as Row[]) if (x.lead_id === RONI) x.lead_id = null;
      const k = await open('karin', PHONE);
      await openLedger(k);
      await shot(k, 'phone-after-delete-from-everyone');
      assert.equal(await ledger(k).getByText('רוני בדיקה').count(), 0, 'the deleted client is still named on the day (her appointments)');
    });

    await step('settings saved without the practitioner on screen: the day shown is of one who is still in the list', async () => {
      const was = [...settings().staff_ids];
      try {
        const p = await open('owner', DESKTOP);
        await openLedger(p);
        const l = ledger(p);
        await l.getByRole('button', { name: 'הגדרות סגירת יום' }).click();
        const group = l.getByRole('group', { name: 'מי רושמת סגירת יום' });
        await group.getByRole('checkbox', { name: 'דנה בדיקה' }).check();
        await group.getByRole('checkbox', { name: 'קרין בדיקה' }).uncheck();
        await l.getByRole('button', { name: 'שמירת ההגדרות' }).click();
        await p.getByText(/ההגדרות נשמרו/).waitFor();
        await p.waitForTimeout(2500);
        await shot(p, 'desktop-settings-switched-practitioner');
        assert.deepEqual(settings().staff_ids, [S_DANA]);
        const last = routeLog.filter((x) => x.method === 'GET' && /day=/.test(x.url)).at(-1)!;
        assert.ok(last.url.includes(S_DANA), `the screen still asks for the removed practitioner: ${last.status} ${last.url} ${last.body.slice(0, 120)}`);
      } finally { settings().staff_ids = was; }
    });

    await step('purge of a client file: the request carries scrubLedger only when the box is ticked', async () => {
      const p = await open('owner', PHONE);
      const bodies: any[] = [];
      await p.route(`${BASE}/api/client-file/**`, (r: any) => {
        const url = r.request().url(), body = String(r.request().postData() ?? '');
        if (url.includes('/purge')) { bodies.push(JSON.parse(body)); return r.fulfill({ status: 500, json: { code: 'purge_failed', message: 'המחיקה לא הצליחה — נסו שוב.' } }); }
        if (body.includes('"action":"lead"')) return r.fulfill({ json: { declarations: [], requests: [], templates: [], types: [], copies: [], owner: true } });
        return r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } });
      });
      const c = await card(p, /נועה בדיקה/);
      await c.getByRole('button', { name: /מחיקת תיק הלקוח/ }).first().click();
      await c.getByLabel('שם הלקוח/ה לאישור המחיקה').fill('נועה בדיקה');
      const box = c.getByRole('checkbox', { name: 'למחוק את השם גם מהרישומים של הצוות (סגירת יום)' });
      await box.waitFor();
      assert.equal(await box.isChecked(), false, 'unchecked until chosen');
      const send = async () => { const n = bodies.length; await c.getByRole('button', { name: 'מחיקה מהמערכת' }).click(); for (let i = 0; i < 50 && bodies.length === n; i++) await p.waitForTimeout(100); await p.waitForTimeout(300); };
      await send();
      await box.check();
      await send();
      assert.deepEqual(bodies.map((b) => b.scrubLedger ?? false), [false, true]);
    });

    await step('no page errors', async () => { assert.deepEqual(errors, []); });
  } finally {
    for (const c of contexts) await c.close().catch(() => null);
    await browser?.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { dev.kill(); }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
