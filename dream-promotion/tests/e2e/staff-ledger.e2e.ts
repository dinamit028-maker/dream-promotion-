/**
 * "סגירת יום" (2.159.0, migration 20261227009400) in a real browser, on a phone (390×844) and a tablet (820×1180), against the
 * in-memory Supabase of fake-supabase.ts (its ledger functions — tests/ledger-model.ts, as the SQL reads; flag staffLedger9400).
 * The route /api/staff-ledger is NOT stubbed: the real route handler runs in this process, its service-role client pointed at
 * the same fake (globalThis.__DP_TEST_ADMIN_DB__), and the browser's requests to it are handed over.
 * Clicked through: before the migration (no entry); the owner — the day (worked, the fee of the day, amounts on an appointment —
 * two on one, a client not in the calendar, a cancelled line, "סדרה", the greyed no-show), the month (days × fee, totals, the
 * punches), approval (locked, read-only) and reopening with a reason; Karin (a "יומן ולידים" member) — her own only, no fee change
 * and no approval; another calendar member — no entry at all. axe (serious / critical) in dark and light. All data invented.
 *
 * Run: npx -y tsx tests/e2e/staff-ledger.e2e.ts   (starts `next dev` on port 3263; needs Chromium and storefront/node_modules/axe-core)
 * Screenshots: E2E_SHOTS (default tests/e2e/shots, ledger-*).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_LEDGER_PORT ?? 3263);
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
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: biz, businesses: [biz], superAdmin: false, access: who === 'owner' ? 'full' : 'calendar' } }));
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

    await step('before migration 9400: no "סגירת יום" in the appointments screen', async () => {
      server.staffLedger9400 = false;
      const p = await open('owner', PHONE);
      await appointments(p);
      assert.equal(await p.getByRole('button', { name: 'סגירת יום', exact: true }).count(), 0);
      assert.ok(routeLog.some((r) => r.url.includes('me=1') && r.status === 404 && r.body.includes('not_ready')));
      server.staffLedger9400 = true;
    });

    await step('another calendar member (not in the ledger): no entry', async () => {
      const p = await open('dana', PHONE);
      await appointments(p);
      assert.equal(await p.getByRole('button', { name: 'סגירת יום', exact: true }).count(), 0);
    });

    const owner = await open('owner', PHONE);
    await step('owner, phone: the day — her appointments, "סדרה", the no-show greyed; worked; the default fee', async () => {
      await openLedger(owner);
      const l = ledger(owner);
      await l.getByText('רישום פנימי בלבד').waitFor();
      await apptRow(owner, '09:00').getByText('סדרה').waitFor();
      await apptRow(owner, '13:00').getByText('לא הגיע/ה').waitFor();
      assert.equal(await l.getByText('15:00').count(), 0, 'another practitioner\'s appointment is not hers');
      await l.getByText('₪350').first().waitFor();
      await fits(owner, 'owner day, empty');
      await shot(owner, 'phone-owner-day-empty');
      await l.getByRole('checkbox', { name: 'עבדתי היום' }).check();
      await owner.getByText('✓ נרשם יום עבודה').waitFor();
      assert.equal(tables.staff_ledger_days.length, 1);
      assert.equal(tables.staff_ledger_days[0].day_fee, 350);
    });

    await step('owner, phone: two amounts on one appointment, a client not in the calendar, refusals in Hebrew', async () => {
      const l = ledger(owner);
      await apptRow(owner, '09:00').getByRole('button', { name: '+ סכום' }).click();
      const d = dialog(owner);
      await d.getByRole('heading', { name: /סכום — נועה בדיקה/ }).waitFor();
      await d.getByLabel('סכום ₪').fill('1,200');
      await d.getByRole('button', { name: 'רישום' }).click();
      await d.getByText(/בלי פסיק של אלפים/).waitFor();
      await d.getByText(/בחרו איך שולם/).waitFor();
      // who received the money: always on screen, the practitioner by default
      const got = d.getByRole('radiogroup', { name: 'מי קיבל/ה?' });
      assert.equal(await got.getByRole('radio', { name: 'קרין בדיקה' }).getAttribute('aria-checked'), 'true');
      assert.equal(await got.getByRole('radio', { name: 'בעלת העסק' }).getAttribute('aria-checked'), 'false');
      // the keyboard (round 4): one Tab stop per group (the chosen chip), the arrows move and choose — ← is the next one (RTL)
      const tabStops = () => got.getByRole('radio').evaluateAll((bs: Element[]) => bs.map((b) => b.getAttribute('tabindex')));
      assert.deepEqual(await tabStops(), ['0', '-1']);
      await got.getByRole('radio', { name: 'קרין בדיקה' }).focus();
      await owner.keyboard.press('ArrowLeft');
      assert.equal(await got.getByRole('radio', { name: 'בעלת העסק' }).getAttribute('aria-checked'), 'true');
      assert.equal(await owner.evaluate(() => document.activeElement?.textContent), 'בעלת העסק', 'the focus moved with the choice');
      assert.deepEqual(await tabStops(), ['-1', '0']);
      await owner.keyboard.press('Home');
      assert.equal(await got.getByRole('radio', { name: 'קרין בדיקה' }).getAttribute('aria-checked'), 'true');
      const how = d.getByRole('radiogroup', { name: 'איך שולם' });
      assert.deepEqual(await how.getByRole('radio').evaluateAll((bs: Element[]) => bs.map((b) => b.getAttribute('tabindex'))), ['0', '-1', '-1', '-1', '-1'], 'nothing chosen: the first chip');
      assert.equal(await how.getAttribute('aria-label'), null, 'named once — by its visible label');
      await fits(owner, 'the amount sheet');
      await shot(owner, 'phone-owner-sheet-errors', false);
      await d.getByRole('button', { name: 'ביטול' }).click();
      await addAmount(owner, apptRow(owner, '09:00'), '600', 'אשראי');
      await addAmount(owner, apptRow(owner, '09:00'), '160,5', 'מזומן', 'מחצית במזומן');
      // the same client paid part to the owner: a line to her
      await addAmount(owner, apptRow(owner, '09:00'), '200', 'פייבוקס', '', 'בעלת העסק');
      assert.deepEqual(lines().map((x) => [x.amount, x.method, x.received_by]), [[600, 'credit', 'staff'], [160.5, 'cash', 'staff'], [200, 'paybox', 'owner']]);
      await apptRow(owner, '09:00').getByText('₪160.50').waitFor();
      await apptRow(owner, '09:00').getByText('בעלת העסק', { exact: true }).waitFor();   // the receiver's tag on the line
      assert.equal(await apptRow(owner, '09:00').getByText('קרין בדיקה', { exact: true }).count(), 2, 'her two lines carry her name');
      await addAmount(owner, apptRow(owner, '11:00'), '120', 'ביט');

      await l.getByRole('button', { name: '+ שורה' }).click();
      await dialog(owner).getByLabel('סכום ₪').fill('250');
      await dialog(owner).getByRole('radio', { name: 'פייבוקס' }).click();
      await dialog(owner).getByRole('button', { name: 'רישום' }).click();
      await dialog(owner).getByText('כתבו את שם הלקוח/ה.').waitFor();
      await dialog(owner).getByLabel('שם הלקוח/ה').fill('לקוחה מזדמנת');
      await dialog(owner).getByRole('button', { name: 'רישום' }).click();
      await dialog(owner).waitFor({ state: 'detached' });
      await l.getByText(/לקוחה מזדמנת/).waitFor();
      assert.equal(lines().length, 5);
    });

    await step('owner, phone: a line cancelled with a reason, the fee of the day changed, the totals', async () => {
      const l = ledger(owner);
      await apptRow(owner, '11:00').getByRole('button', { name: /ביטול השורה/ }).click();
      await dialog(owner).getByLabel('סיבה (לא חובה)').fill('נרשם בטעות');
      await dialog(owner).getByRole('button', { name: 'ביטול השורה' }).click();
      await dialog(owner).waitFor({ state: 'detached' });
      await apptRow(owner, '11:00').getByText('בוטלה: נרשם בטעות').waitFor();
      await l.getByRole('button', { name: 'שינוי' }).click();
      await dialog(owner).getByLabel('דמי יום ₪').fill('400');
      await dialog(owner).getByLabel('סיבה (לא חובה)').fill('יום לייזר');
      await dialog(owner).getByRole('button', { name: 'שמירה' }).click();
      await dialog(owner).waitFor({ state: 'detached' });
      await l.getByText('₪400').first().waitFor();
      const box = l.locator('div').filter({ has: owner.getByRole('heading', { name: 'סה״כ היום' }) }).last();
      await box.getByText('₪1,210.50').waitFor();   // 600 + 160.5 + 250 + 200; the cancelled 120 not counted
      assert.equal(await box.getByText('ביט').count(), 0, 'a method with no money is not listed');
      // who received what: Karin 1,010.50 (credit, cash, paybox of the walk-in), the owner 200 (paybox)
      const hers = box.getByRole('group', { name: 'קרין בדיקה קיבלה' }), mine = box.getByRole('group', { name: 'בעלת העסק קיבלה' });
      await hers.getByText('₪1,010.50').waitFor();
      await mine.getByText('₪200').first().waitFor();
      assert.deepEqual((await mine.locator('dt').allInnerTexts()).map((x: string) => x.trim()), ['בעלת העסק קיבלה', 'פייבוקס']);
      // numbers are never reversed: the amount reads left to right
      assert.equal(await box.getByText('₪1,210.50').evaluate((e: Element) => e.getAttribute('dir')), 'ltr');
      await fits(owner, 'owner day, full');
      await shot(owner, 'phone-owner-day');
      await axe(owner, 'section[aria-labelledby="ledger-title"]', 'dark phone: owner day');
    });

    await step('owner, tablet: the month — days × fee, totals by method, lines, punches; approve → locked, read-only', async () => {
      const p = await open('owner', TABLET);
      await openLedger(p);
      await ledger(p).getByRole('button', { name: 'חודש', exact: true }).click();
      const l = ledger(p);
      await l.getByRole('heading', { name: 'סיכום החודש' }).waitFor();
      await l.getByText('יום אחד').waitFor();
      await l.getByText('₪1,210.50').first().waitFor();
      await l.getByRole('group', { name: 'בעלת העסק קיבלה' }).getByText('₪200').first().waitFor();
      await l.getByRole('group', { name: 'קרין בדיקה קיבלה' }).getByText('₪1,010.50').waitFor();
      await l.getByText('לייזר רגליים 6').waitFor();
      await l.getByText('בוטלה: נרשם בטעות').waitFor();
      // the month's list: "ביטול" on each active line while the month is open (4 active lines)
      assert.equal(await l.getByRole('button', { name: /^ביטול השורה/ }).count(), 4);
      await fits(p, 'tablet month');
      await shot(p, 'tablet-owner-month');
      await axe(p, 'section[aria-labelledby="ledger-title"]', 'dark tablet: owner month');
      await l.getByRole('button', { name: 'אישור החודש' }).click();
      await l.getByText('החודש אושר ונעול — אפשר רק לצפות.').waitFor();
      assert.equal(tables.staff_ledger_months.length, 1);
      await shot(p, 'tablet-owner-month-locked');
      await l.getByRole('button', { name: dayLabelRe() }).first().click();
      await l.getByText('החודש אושר ונעול — אפשר רק לצפות.').waitFor();
      assert.equal(await l.getByRole('button', { name: '+ סכום' }).count(), 0, 'no adding after approval');
      assert.equal(await l.getByRole('button', { name: /ביטול השורה/ }).count(), 0, 'no cancelling after approval');
      assert.equal(await l.getByRole('checkbox', { name: 'עבדתי היום' }).isDisabled(), true);
      await shot(p, 'tablet-owner-day-locked');
    });

    await step('Karin, phone: her own only — no fee change, no approval; locked until the owner reopens', async () => {
      const k = await open('karin', PHONE);
      await openLedger(k);
      const l = ledger(k);
      await l.getByRole('heading', { name: 'סגירת יום — קרין בדיקה' }).waitFor();
      assert.equal(await l.getByRole('combobox').count(), 0, 'no practitioner picker');
      await l.getByText('החודש אושר ונעול — אפשר רק לצפות.').waitFor();
      assert.equal(await l.getByRole('button', { name: 'שינוי' }).count(), 0);
      await shot(k, 'phone-karin-day-locked');
      await l.getByRole('button', { name: 'חודש', exact: true }).click();
      await l.getByRole('heading', { name: 'סיכום החודש' }).waitFor();
      assert.equal(await l.getByRole('button', { name: /אישור החודש|פתיחה מחדש/ }).count(), 0);
      assert.equal(await l.getByText('הגדרות סגירת יום').count(), 0);
      await fits(k, 'karin month');
      await shot(k, 'phone-karin-month');
      assert.ok(routeLog.filter((r) => r.url.includes('staff=')).every((r) => r.url.includes(S_KARIN)), 'only her staff was asked');
    });

    await step('owner: reopen needs a reason; then Karin writes again', async () => {
      const p = await open('owner', PHONE);
      await openLedger(p);
      await ledger(p).getByRole('button', { name: 'חודש', exact: true }).click();
      await ledger(p).getByRole('button', { name: 'פתיחה מחדש' }).click();
      await dialog(p).getByRole('button', { name: 'פתיחה מחדש' }).click();
      await dialog(p).getByText(/לפחות 2 תווים/).waitFor();
      await dialog(p).getByLabel('סיבה').fill('תיקון סכום');
      await shot(p, 'phone-owner-reopen', false);
      await axe(p, '[role=dialog]', 'dark phone: reopen sheet');
      await dialog(p).getByRole('button', { name: 'פתיחה מחדש' }).click();
      await dialog(p).waitFor({ state: 'detached' });
      await ledger(p).getByRole('button', { name: 'אישור החודש' }).waitFor();
      assert.equal(tables.staff_ledger_months[0].reopen_reason, 'תיקון סכום');

      const k = await open('karin', PHONE);
      await openLedger(k);
      await addAmount(k, apptRow(k, '11:00'), '120', 'העברה');
      assert.equal(lines().filter((x) => !x.cancelled_at).length, 5);
      await fits(k, 'karin day');
      await shot(k, 'phone-karin-day');
    });

    await step('owner: her own name in the settings — shown by the lines and the totals, for Karin too', async () => {
      const p = await open('owner', PHONE);
      await openLedger(p);
      await ledger(p).getByRole('button', { name: 'הגדרות סגירת יום' }).click();
      const name = ledger(p).getByLabel('השם שלך בסגירת היום');
      assert.equal(await name.inputValue(), 'בעלת העסק');
      await name.fill(' ');
      await ledger(p).getByRole('button', { name: 'שמירת ההגדרות' }).click();
      await ledger(p).getByText(/השם: 1 עד 40 תווים/).waitFor();
      await name.fill('שגית בדיקה');
      await fits(p, 'the settings');
      await shot(p, 'phone-owner-settings');
      await ledger(p).getByRole('button', { name: 'שמירת ההגדרות' }).click();
      await p.getByText(/ההגדרות נשמרו/).waitFor();
      assert.equal(tables.staff_ledger_settings[0].owner_label, 'שגית בדיקה');
      const k = await open('karin', PHONE);
      await openLedger(k);
      await apptRow(k, '09:00').getByText('שגית בדיקה', { exact: true }).waitFor();
      await ledger(k).getByRole('group', { name: 'שגית בדיקה קיבלה' }).getByText('₪200').first().waitFor();
      await apptRow(k, '09:00').getByRole('button', { name: '+ סכום' }).click();
      await dialog(k).getByRole('radio', { name: 'שגית בדיקה' }).waitFor();
      await dialog(k).getByRole('button', { name: 'ביטול' }).click();
      await fits(k, 'karin day with the owner\'s name');
      await shot(k, 'phone-karin-day-receivers');
    });

    await step('light theme: the day, the sheet and the month for axe', async () => {
      const p = await open('karin', PHONE, 'light');
      await openLedger(p);
      assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'light');
      await axe(p, 'section[aria-labelledby="ledger-title"]', 'light phone: day');
      await shot(p, 'phone-light-karin-day');
      await apptRow(p, '09:00').getByRole('button', { name: '+ סכום' }).click();
      await dialog(p).getByRole('radio', { name: 'מזומן' }).click();
      await dialog(p).getByRole('button', { name: 'רישום' }).click();
      await dialog(p).getByText('כתבו סכום.').waitFor();
      await axe(p, '[role=dialog]', 'light phone: amount sheet with an error');
      await shot(p, 'phone-light-sheet', false);
      await dialog(p).getByRole('button', { name: 'ביטול' }).click();
      await ledger(p).getByRole('button', { name: 'חודש', exact: true }).click();
      await ledger(p).getByRole('heading', { name: 'סיכום החודש' }).waitFor();
      await axe(p, 'section[aria-labelledby="ledger-title"]', 'light phone: month');
      const t = await open('owner', TABLET, 'light');
      await openLedger(t);
      await axe(t, 'section[aria-labelledby="ledger-title"]', 'light tablet: owner day');
      await shot(t, 'tablet-light-owner-day');
    });

    await step('deleting a client (owner, by the server): the name stays in the staff\'s lines — unless "from everyone"; a refusal deletes nothing', async () => {
      const p = await open('owner', PHONE);
      const card = async (who: RegExp) => {
        await goto(p, '/leads');
        await p.getByRole('button', { name: who }).first().click({ timeout: 120_000 });
        const c = dialog(p);
        await c.getByText('פרטים', { exact: true }).click();
        await c.getByRole('button', { name: 'מחיקת איש הקשר' }).click();
        return c;
      };
      // the server fails → nothing deleted, the error shown in the box
      await p.route(`${BASE}/api/leads/delete`, (r: any) => (r.request().method() === 'POST'
        ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'error', message: 'הפעולה נכשלה. נסו שוב.' }) }) : r.fallback()));
      let c = await card(/רוני בדיקה/);
      const box = c.getByRole('group', { name: 'אישור מחיקה' });
      const scrub = box.getByRole('checkbox', { name: 'למחוק גם מהרישומים של הצוות ומהיומן' });
      assert.equal(await scrub.isChecked(), false, 'unchecked by default');
      await box.getByText("בתורים ביומן (גם עתידיים) השם יוחלף ב'לקוח/ה שנמחק/ה' והטלפון יימחק").waitFor();
      await scrub.check();
      // the card's own older fields (date / time of the follow-up) are not this change's: only the new box is measured
      for (const h of [await scrub.evaluate((e: Element) => e.closest('label')!.getBoundingClientRect().height),
        ...await box.getByRole('button').evaluateAll((bs: Element[]) => bs.map((b) => b.getBoundingClientRect().height))]) assert.ok(h >= 43.5, `a small target: ${h}`);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'no sideways scroll');
      await box.getByRole('button', { name: 'ביטול' }).scrollIntoViewIfNeeded();
      await shot(p, 'phone-owner-delete-scrub', false);
      await axe(p, '[role=group][aria-label="אישור מחיקה"]', 'dark phone: delete confirmation');   // the card's own dialog (unnamed, older) is not this change's
      await box.getByRole('button', { name: 'מחיקה' }).click();
      await box.getByText(/איש הקשר לא נמחק/).waitFor();
      assert.ok(tables.leads.some((l: Row) => l.id === RONI), 'not deleted');
      assert.ok(lines().filter((x) => x.appointment_id === A11).every((x) => x.client_name === 'רוני בדיקה'), 'nothing scrubbed');
      await p.unroute(`${BASE}/api/leads/delete`);
      // ticked: client_delete_as with the full scrub — the lines and her appointments lose the name and phone, then the card
      await box.getByRole('button', { name: 'מחיקה' }).click();
      await c.waitFor({ state: 'detached' });
      assert.ok(routeLog.some((x) => x.url === '/api/leads/delete' && x.method === 'POST' && x.status === 200 && x.body.includes('"deleted":true')), 'deleted by the server');
      assert.ok(!tables.leads.some((l: Row) => l.id === RONI), 'Roni deleted');
      assert.equal(await p.getByRole('button', { name: /רוני בדיקה/ }).count(), 0, 'off the screen');
      const roni = lines().filter((x) => x.appointment_id === A11 || x.appointment_id === A13);
      assert.ok(roni.length >= 2 && roni.every((x) => x.client_name === 'לקוח/ה שנמחק/ה' && x.lead_id === null), JSON.stringify(roni.map((x) => x.client_name)));
      assert.ok((tables.appointments as Row[]).filter((x) => x.id === A11 || x.id === A13).every((x) => x.name === 'לקוח/ה שנמחק/ה' && x.phone === ''), 'the calendar too');
      // Noa has a punch card (the purge does not remove it): refused with its own message, nothing removed — the error in the box
      c = await card(/נועה בדיקה/);
      const nbox = c.getByRole('group', { name: 'אישור מחיקה' });
      await nbox.getByRole('button', { name: 'מחיקה' }).click();
      await nbox.getByText('יש ללקוח/ה כרטיסייה או חיוב חוזר — אי אפשר למחוק את איש הקשר').waitFor();
      assert.ok(tables.leads.some((l: Row) => l.id === NOA));
      // the card gone (as after a purge): not ticked — deleted, her name stays in the staff's lines
      const keep = { packages: tables.client_packages, uses: tables.client_package_uses };
      tables.client_packages = []; tables.client_package_uses = [];
      await nbox.getByRole('button', { name: 'מחיקה' }).click();
      await c.waitFor({ state: 'detached' });
      assert.ok(!tables.leads.some((l: Row) => l.id === NOA));
      assert.ok(lines().filter((x) => x.appointment_id === A9).every((x) => x.client_name === 'נועה בדיקה'), 'the staff keep her name');
      tables.client_packages = keep.packages; tables.client_package_uses = keep.uses;
      // before migration 9410: the browser's confirmation and deletion as before — never the box
      server.clientDelete9410 = false;
      try {
        const q = await open('owner', PHONE);
        const asked: string[] = [];
        q.on('dialog', (d: any) => asked.push(d.message()));
        await goto(q, '/leads');
        await q.getByRole('button', { name: /מאיה בדיקה/ }).first().click({ timeout: 120_000 });
        await dialog(q).getByText('פרטים', { exact: true }).click();
        await dialog(q).getByRole('button', { name: 'מחיקת איש הקשר' }).click();
        await dialog(q).waitFor({ state: 'detached' });
        assert.deepEqual(asked, ['למחוק את מאיה בדיקה וכל ההיסטוריה שלו/ה?']);
        assert.equal(await q.getByRole('group', { name: 'אישור מחיקה' }).count(), 0);
        await q.waitForTimeout(800);
        assert.ok(!tables.leads.some((l: Row) => l.id === MAYA), 'deleted from the browser, as before');
      } finally { server.clientDelete9410 = true; }
    });

    await step('the month label and the totals are of this month', async () => {
      assert.ok(tables.staff_ledger_lines.every((x) => String(x.day).startsWith(thisMonth)));
    });

    await step('axe: no serious or critical violation in the new parts', async () => { assert.deepEqual(axeFound, []); });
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

/** a worked day's button in the month ("יום שישי, 26.12.2026") */
function dayLabelRe() { return new RegExp(`^יום .+, ${Number(TODAY.slice(8, 10))}\\.${Number(TODAY.slice(5, 7))}\\.${TODAY.slice(0, 4)}$`); }

main().catch((e) => { console.error(e); process.exit(1); });
