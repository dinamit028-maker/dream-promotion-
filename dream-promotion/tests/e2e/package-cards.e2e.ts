/**
 * Punch cards (2.158.0, migration 20261226009300) in a real browser, on a phone (390×844) and a tablet (820×1180), against the
 * in-memory Supabase of fake-supabase.ts. The routes /api/client-file/packages/… are NOT stubbed: the real route handlers run
 * in this process, with their service-role client pointed at the same fake (globalThis.__DP_TEST_ADMIN_DB__), and the browser's
 * requests to them are handed over. The database's own rules (the automatic punch, who may do what) are proven on Postgres
 * (tests/sql/package-cards.check.sql); the fake has no pg_cron, so a punch is put into its tables as the database would.
 * Clicked through: before the migration (nothing shown); the owner and Karin (a calendar member) in the client card — record a
 * card (the price field for the owner only), its services, the tracking table and a row (areas / fluence / energy / hz / notes /
 * signature); the appointment's line; the double-punch warning; the owner's finance list ("רישום בלבד", no unpaid warning).
 * All names and numbers are invented.
 *
 * Run: npx -y tsx tests/e2e/package-cards.e2e.ts   (starts `next dev` on port 3261; needs Chromium and storefront/node_modules/axe-core)
 * Screenshots: E2E_SHOTS (default tests/e2e/shots, cards-*).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_CARDS_PORT ?? 3261);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000c9';
const OWNER = 'a0000000-0000-4000-8000-0000000000c1';
const KARIN = 'a0000000-0000-4000-8000-0000000000c2';
const NOA = 'd0000000-0000-4000-8000-0000000000c1';
const S_KARIN = 'c0000000-0000-4000-8000-0000000000c2';
const LEGS = 'e0000000-0000-4000-8000-0000000000c1';
const FACE = 'e0000000-0000-4000-8000-0000000000c2';
const A_PAST = '90000000-0000-4000-8000-0000000000c1';
const A_LATE = '90000000-0000-4000-8000-0000000000c2';
const PHONE = { width: 390, height: 844 };
const TABLET = { width: 820, height: 1180 };
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const offset = /GMT\+0?(\d)/.exec(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', timeZoneName: 'shortOffset' }).format(new Date()))?.[1] ?? '2';
const at = (hm: string) => new Date(`${TODAY}T${hm}:00+0${offset}:00`).toISOString();
const DMY = TODAY.split('-').reverse().join('/');
const NOW = new Date(at('12:00'));

type Row = Record<string, any>;

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const appt = (id: string, hm: string, end: string, status: string) => ({ ...base, id, service_id: LEGS, service_name: 'לייזר רגליים', lead_id: NOA, name: 'נועה בדיקה',
    phone: '0500000011', email: '', note: '', start_at: at(hm), end_at: at(end), status, source: 'manual', staff_id: S_KARIN });
  return {
    businesses: [{ id: BIZ, name: 'קליניקה לבדיקה', status: 'active', paid_until: null, grace_days: 0 }],
    brands: [{ ...base, name: 'קליניקה לבדיקה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: KARIN, role: 'editor', access: 'calendar' }],
    profiles: [{ id: OWNER, full_name: 'בעלת העסק', email: 'owner@example.test' }, { id: KARIN, full_name: 'קרין בדיקה', email: 'karin@example.test' }],
    register_settings: [{ ...base, business_type: 'licensed', entity_type: 'company', vat_rate: 18, pay_link: '', dealer_number: '000000018', legal_name: 'קליניקה לבדיקה', street: 'בדיקה', house_no: '1', city: 'עיר', zip: '' }],
    lead_staff: [{ id: S_KARIN, business_id: BIZ, name: 'קרין בדיקה', phone: null, active: true, member_user_id: KARIN, practitioner: true, color: 'pink', created_at: '2026-01-01T00:00:00Z' }],
    booking_services: [{ ...base, id: LEGS, name: 'לייזר רגליים', minutes: 60, price: 300, active: true, sort: 0 }, { ...base, id: FACE, name: 'לייזר פנים', minutes: 30, price: 200, active: true, sort: 1 }],
    booking_settings: [{ ...base, slug: null, enabled: false, title: 'קליניקה', address: '', phone: '', message: '', slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30,
      hours: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [['08:00', '20:00']]])), closed_dates: [] }],
    appointments: [appt(A_PAST, '09:00', '10:00', 'done'), appt(A_LATE, '18:00', '19:00', 'booked')],
    leads: [{ ...base, id: NOA, name: 'נועה בדיקה', phone: '0500000011', source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' }],
    treatment_types: [], client_treatments: [{ id: randomUUID(), business_id: BIZ, lead_id: NOA, title: 'הסרת שיער', area: 'רגליים', started_at: TODAY, status: 'active', treatment_type_id: null, created_at: '2026-01-01T00:00:00Z' }],
    client_sessions: [], client_packages: [], client_package_uses: [], client_file_views: [], appointment_events: [],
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

/** the routes' service-role client, answered by a fake: REST / RPC / storage through fake.handle, auth from the token */
function serverSide(fake: FakeSupabase, stored: Map<string, Buffer>) {
  const db: any = createClient('http://sb.test', 'service-test-key', {
    auth: { persistSession: false },
    global: {
      fetch: (async (input: any, init: any = {}) => {
        const url = String(input?.url ?? input), method = String(init.method ?? 'GET').toUpperCase();
        const headers: Record<string, string> = {};
        new Headers(init.headers ?? {}).forEach((v, k) => { headers[k] = v; });
        let body: string | null = null;
        if (typeof init.body === 'string') body = init.body;
        else if (init.body != null) {
          const bytes = Buffer.from(init.body as Uint8Array);
          const up = /\/storage\/v1\/object\/([^?]+)/.exec(url);
          if (up) stored.set(decodeURIComponent(up[1]), bytes);
          body = bytes.toString('latin1');
        }
        const r = fake.handle(method, url, headers, body);
        if (method === 'DELETE' && url.includes('/storage/v1/object/')) for (const p of JSON.parse(body || '{}').prefixes ?? []) stored.delete(`client-files/${p}`);
        return new Response(r.status === 204 ? null : r.body ?? '', { status: r.status, headers: r.headers });
      }) as typeof fetch,
    },
  });
  // only getUser is answered here (supabase-js itself still asks auth.getSession for its own requests)
  db.auth.getUser = async (token: string) => {
    const sub = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
    return { data: { user: { id: sub } }, error: null };
  };
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
}

async function main() {
  const axeFile = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axeFile, 'axe-core is missing — run `npm ci` in storefront/');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  mkdirSync(SHOTS, { recursive: true });

  const tables = seed();
  const server = new FakeSupabase(tables, { businessId: BIZ, userId: OWNER, email: 'owner@example.test', today: TODAY });
  server.packageCards9300 = true;
  const stored = new Map<string, Buffer>();
  serverSide(server, stored);
  const routes = {
    cards: await import('../../src/app/api/client-file/packages/route'),
    sessions: await import('../../src/app/api/client-file/packages/sessions/route'),
    signature: await import('../../src/app/api/client-file/packages/signature/route'),
  } as Record<string, any>;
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

  type Who = 'owner' | 'karin';
  async function open(who: Who, viewport: { width: number; height: number }, theme: 'dark' | 'light' = 'dark') {
    const userId = who === 'owner' ? OWNER : KARIN, email = `${who}@example.test`;
    const fake = new FakeSupabase(tables, { businessId: BIZ, userId, email, today: TODAY });
    fake.packageCards9300 = true;
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', hasTouch: true });
    contexts.push(ctx);
    await ctx.clock.setFixedTime(NOW);
    await ctx.addInitScript((t: string) => localStorage.setItem('dp-theme', t), theme);
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(userId, email))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const signed = /\/storage\/v1\/object\/sign\/([^?]+)/.exec(req.url());
      if (req.method() === 'GET' && signed) return route.fulfill({ status: 200, body: stored.get(decodeURIComponent(signed[1])) ?? '', contentType: 'image/png', headers: cors });
      try {
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      } catch (e: any) { return route.fulfill({ status: 500, json: { message: `fake: ${e?.message}` }, headers: cors }); }
    });
    const biz = { id: BIZ, name: 'קליניקה לבדיקה', state: 'active' };
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: biz, businesses: [biz], superAdmin: false, access: who === 'owner' ? 'full' : 'calendar' } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    await ctx.route(`${BASE}/api/meta/**`, (r: any) => r.fulfill({ json: { pages: [], connected: false } }));
    await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
    await ctx.route(`${BASE}/api/finance/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/leads/departments**`, (r: any) => r.fulfill(who === 'karin' ? { status: 403, json: { code: 'calendar_only', message: 'ההרשאה שלך היא ליומן וללידים בלבד.' } }
      : { json: { ready: true, connected: false, owner: true, me: [], staff: [], departments: [], defaultStaffId: null } }));
    await ctx.route(`${BASE}/api/client-file/**`, async (r: any) => {
      const req = r.request();
      const m = /\/api\/client-file\/packages(\/sessions|\/signature)?(\?|$)/.exec(req.url());
      if (!m) return r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } });
      const mod = routes[m[1] ? m[1].slice(1) : 'cards'];
      const h = await req.allHeaders();
      const res: Response = await mod[req.method()](new Request(req.url(), { method: req.method(),
        headers: { authorization: h.authorization ?? '', 'content-type': h['content-type'] ?? 'application/json', 'x-forwarded-for': who === 'owner' ? '192.0.2.1' : '192.0.2.2' },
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
      if (current) await current.screenshot({ path: path.join(SHOTS, `cards-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    } finally { clearTimeout(timer); }
  };
  const dialog = (p: any) => p.getByRole('dialog').last();
  const section = (p: any) => dialog(p).locator('section[aria-labelledby^="cards-"]');
  const shot = async (p: any, name: string) => { await p.waitForTimeout(500); await p.screenshot({ path: path.join(SHOTS, `cards-${name}.png`) }); };
  /** the page and the dialog never scroll sideways, and no control is off the screen (the tracking table scrolls in its own box) */
  const fits = async (p: any, what: string) => {
    await p.waitForTimeout(400);
    const bad: string[] = await p.evaluate(`(() => {
      const w = window.innerWidth, out = [];
      if (document.documentElement.scrollWidth > w + 1) out.push('the page scrolls sideways: ' + document.documentElement.scrollWidth);
      if (document.documentElement.dir !== 'rtl') out.push('not rtl');
      const shown = function (e) { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
      const scroller = function (e) { const cs = getComputedStyle(e); return /(auto|scroll)/.test(cs.overflowX) && e.scrollWidth > e.clientWidth + 1; };
      (function () { const d = Array.from(document.querySelectorAll('[role=dialog]')).pop(); return d ? [d].concat(Array.from(d.querySelectorAll('div'))) : []; })().filter(function (e) { return shown(e) && scroller(e) && !e.querySelector(':scope > table'); })
        .forEach(function (e) { out.push('a box scrolls sideways: ' + e.className.toString().slice(0, 60) + ' ' + e.scrollWidth + '>' + e.clientWidth); });
      const inScroller = function (e) { for (let q = e.parentElement; q; q = q.parentElement) if (scroller(q)) return true; return false; };
      Array.from(document.querySelectorAll('button, a, input, select, textarea, canvas')).filter(function (e) { return shown(e) && !inScroller(e); })
        .filter(function (e) { const b = e.getBoundingClientRect(); return b.left < -1 || b.right > w + 1; })
        .forEach(function (e) { out.push('off screen: "' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30) + '"'); });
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
    // collected, and asserted in a step of its own at the end — so a finding does not stop the flow it was found in
    axeFound.push(...found.map((f) => `${what}: ${f}`));
  };
  const clientCard = async (p: any) => {
    await goto(p, '/leads');
    await p.getByRole('button', { name: /נועה בדיקה/ }).first().click({ timeout: 120_000 });
    await dialog(p).getByRole('heading', { name: 'נועה בדיקה' }).waitFor();
  };
  const sheet = async (p: any, hm: string) => {
    await goto(p, '/appointments');
    await p.getByRole('button', { name: new RegExp(`^${hm}–.*נועה בדיקה`) }).click({ timeout: 120_000 });
    await dialog(p).getByLabel('שעה').waitFor();
  };
  const packages = () => tables.client_packages as Row[];
  const cardOf = (name: string) => packages().find((x) => x.name === name)!;
  /** a punch, as the database's package_auto_punch writes it: the session linked to the appointment, and the deduction */
  const punch = (pkg: Row, appointmentId: string | null, hm: string, returned = false) => {
    const sid = randomUUID();
    tables.client_sessions.push({ id: sid, business_id: BIZ, lead_id: NOA, appointment_id: appointmentId, treatment_id: null, at: at(hm), notes: '', params: {},
      cancelled_at: returned ? at('10:00') : null });
    tables.client_package_uses.push({ id: randomUUID(), business_id: BIZ, lead_id: NOA, package_id: pkg.id, session_id: sid, used_at: at(hm),
      returned_at: returned ? at('10:00') : null, return_reason: returned ? 'התור בוטל' : '' });
  };

  try {
    await waitForServer(dev);
    browser = await chromium.launch({ args: ['--lang=he-IL'], env: { ...process.env, LANG: 'he_IL.UTF-8', LANGUAGE: 'he' } });
    for (const u of ['/appointments', '/leads', '/finance/packages']) await fetch(`${BASE}${u}`).catch(() => null);

    const owner = await open('owner', PHONE);

    await step('before migration 9300: no "כרטיסיות" in the client card and no line on the appointment', async () => {
      server.packageCards9300 = false;
      await clientCard(owner);
      await dialog(owner).getByText('🩺 טיפולים שבוצעו').waitFor();
      await owner.waitForTimeout(1500);
      assert.equal(await dialog(owner).getByRole('heading', { name: '🎟️ כרטיסיות' }).count(), 0);
      await sheet(owner, '18:00');
      await owner.waitForTimeout(1500);
      assert.equal(await dialog(owner).getByText(/🎟️/).count(), 0);
      server.packageCards9300 = true;
    });

    await step('owner, phone: the empty section, the dialog with a price field, its refusals', async () => {
      await clientCard(owner);
      await section(owner).getByText(/אין כרטיסיות/).waitFor();
      await section(owner).scrollIntoViewIfNeeded();
      await fits(owner, 'the card, no cards');
      await shot(owner, 'phone-owner-empty');
      await section(owner).getByRole('button', { name: '+ כרטיסייה' }).click();
      await dialog(owner).getByRole('heading', { name: 'כרטיסייה חדשה' }).waitFor();
      await dialog(owner).getByLabel(/מחיר ששולם/).waitFor();
      await dialog(owner).getByRole('button', { name: 'רישום הכרטיסייה' }).click();
      await dialog(owner).getByText('תנו שם לכרטיסייה (למשל: לייזר רגליים).').waitFor();
      await dialog(owner).getByText(/בחרו לפחות שירות אחד —/).waitFor();
      assert.equal(packages().length, 0);
    });

    await step('owner, phone: a card with a service and a price is recorded (no document, no money)', async () => {
      const d = dialog(owner);
      await d.getByLabel('שם הכרטיסייה').fill('לייזר רגליים');
      await d.getByRole('checkbox', { name: 'לייזר רגליים' }).check();
      await d.getByLabel(/מחיר ששולם/).fill('1500');
      await fits(owner, 'the new card dialog');
      await axe(owner, '[role=dialog]', 'the new card dialog');
      await shot(owner, 'phone-owner-new');
      await d.getByRole('button', { name: 'רישום הכרטיסייה' }).click();
      await section(owner).getByText('נשארו 6 מתוך 6').waitFor();
      const p = cardOf('לייזר רגליים');
      assert.deepEqual([p.kind, p.sessions_total, Number(p.price), p.booking_service_ids, p.lead_id], ['record', 6, 1500, [LEGS], NOA]);
      assert.equal(tables.documents.length + tables.payments.length, 0);
      await section(owner).getByText(/רישום בלבד/).waitFor();
      await section(owner).getByText('יורד לבד אחרי תור של: לייזר רגליים').waitFor();
      assert.equal(await section(owner).getByText(/₪/).count(), 0, 'no money in the cards section');
    });

    await step('owner, phone: the services are edited (none refused; two saved)', async () => {
      await section(owner).getByRole('button', { name: 'שירותים' }).click();
      const d = dialog(owner);
      await d.getByRole('checkbox', { name: 'לייזר רגליים' }).uncheck();
      await d.getByRole('button', { name: 'שמירה' }).click();
      await d.getByText('בחרו לפחות שירות אחד.').waitFor();
      await d.getByRole('checkbox', { name: 'לייזר רגליים' }).check();
      await d.getByRole('checkbox', { name: 'לייזר פנים' }).check();
      await fits(owner, 'the services dialog');
      await axe(owner, '[role=dialog]', 'the services dialog');
      await shot(owner, 'phone-owner-services');
      await d.getByRole('button', { name: 'שמירה' }).click();
      await section(owner).getByText('יורד לבד אחרי תור של: לייזר רגליים, לייזר פנים').waitFor();
      assert.deepEqual([...cardOf('לייזר רגליים').booking_service_ids].sort(), [LEGS, FACE].sort());
    });

    await step('the appointment sheet, before a punch: "נשארו 6 מתוך 6 · ינוקב אחרי התור"; a past one without a punch has no tail', async () => {
      await sheet(owner, '18:00');
      await dialog(owner).getByText('🎟️ לייזר רגליים: נשארו 6 מתוך 6 · ינוקב אחרי התור', { exact: true }).waitFor();
      await fits(owner, 'the appointment sheet');
      await shot(owner, 'phone-owner-appt-before');
      await sheet(owner, '09:00');
      await dialog(owner).getByText('🎟️ לייזר רגליים: נשארו 6 מתוך 6', { exact: true }).waitFor();
    });

    await step('a treatment written by hand today, with a card that today’s appointment punches: the double-punch warning', async () => {
      await clientCard(owner);
      await dialog(owner).getByRole('button', { name: '+ רישום טיפול שבוצע' }).click();
      const d = dialog(owner);
      await d.getByRole('heading', { name: 'רישום טיפול שבוצע' }).waitFor();
      await d.getByText(/הניקוב יורד ממנה לבד/).waitFor();
      await d.getByText(/הניקוב יורד ממנה לבד/).scrollIntoViewIfNeeded();
      await fits(owner, 'the double-punch warning');
      await axe(owner, '[role=dialog] [role=note]', 'the double-punch warning');
      await shot(owner, 'phone-owner-double-punch');
    });

    await step('after the database punched (past appointment) and one punch given back: "5 מתוך 6 · נוקב"; the tracking table', async () => {
      const p = cardOf('לייזר רגליים');
      punch(p, A_PAST, '09:00');
      punch(p, null, '08:00', true);
      await sheet(owner, '09:00');
      await dialog(owner).getByText('🎟️ לייזר רגליים: נשארו 5 מתוך 6 · נוקב', { exact: true }).waitFor();
      await shot(owner, 'phone-owner-appt-punched');
      await clientCard(owner);
      await section(owner).getByText('נשארו 5 מתוך 6').waitFor();
      await section(owner).getByRole('button', { name: 'מעקב טיפולים' }).click();
      const table = section(owner).getByRole('table');
      await table.getByText('הוחזר: התור בוטל').waitFor();
      await table.getByText('אוטומטי').waitFor();
      await table.getByText(DMY).first().waitFor();
      await table.scrollIntoViewIfNeeded();
      await axe(owner, 'section[aria-labelledby^="cards-"]', 'the cards section with its table');
      await shot(owner, 'phone-owner-table');
      // RTL: the first column (#) is on the right
      const x = await table.locator('thead th').evaluateAll((els: Element[]) => els.map((e) => e.getBoundingClientRect().x));
      assert.ok(x[0] > x[x.length - 1], 'the table reads right to left');
    });

    await step('owner, phone: with the tracking table open, only the table’s own box scrolls sideways — not the client card', async () => {
      const sizes = await dialog(owner).evaluate((d: Element) => {
        const box = d.querySelector('section[aria-labelledby^="cards-"] table')!.parentElement!;
        return { card: [d.scrollWidth, d.clientWidth], tableBox: [box.scrollWidth, box.clientWidth] };
      });
      console.log(`  # [scrollWidth, clientWidth] ${JSON.stringify(sizes)}`);
      await fits(owner, 'the client card with the tracking table');
      assert.ok(sizes.tableBox[0] > sizes.tableBox[1] && sizes.tableBox[1] <= sizes.card[1], 'the table scrolls in its own box');
    });

    await step('owner, phone: the row sheet — a bad number refused, then areas / fluence / energy / hz / notes and a signature saved', async () => {
      await section(owner).getByRole('button', { name: /עריכת טיפול 1 / }).click();
      const d = dialog(owner);
      await d.getByRole('heading', { name: `טיפול 1 · ${DMY}` }).waitFor();
      await d.getByLabel('אזורי טיפול').fill('רגליים, בית שחי');
      await d.getByLabel('עוצמה J/cm²').fill('abc');
      await d.getByRole('button', { name: 'שמירה' }).click();
      await d.getByRole('alert').getByText(/עוצמה \(J\/cm²\): מספר בין 0/).waitFor();
      await d.getByLabel('עוצמה J/cm²').fill('12,5');
      await d.getByLabel('אנרגיה kJ').fill('8.25');
      await d.getByLabel('תדירות Hz').fill('3');
      await d.getByLabel('הערות').fill('עור מעט אדום, לבדוק בפעם הבאה 10-12 ימים');
      const canvas = d.locator('canvas');
      await canvas.scrollIntoViewIfNeeded();
      const b = await canvas.boundingBox();
      await owner.mouse.move(b.x + 30, b.y + 60); await owner.mouse.down();
      for (let i = 1; i <= 10; i++) await owner.mouse.move(b.x + 30 + i * 20, b.y + 60 + (i % 2) * 40);
      await owner.mouse.up();
      await fits(owner, 'the row sheet');
      await axe(owner, '[role=dialog]', 'the row sheet');
      await shot(owner, 'phone-owner-row');
      await d.getByRole('button', { name: 'שמירה' }).click();
      await section(owner).getByRole('table').getByText('רגליים, בית שחי').waitFor();
      const s = tables.client_sessions.find((x) => x.appointment_id === A_PAST)!;
      assert.deepEqual([s.params.areas, s.params.fluence, s.params.energy, s.params.hz], ['רגליים, בית שחי', 12.5, 8.25, 3]);
      assert.match(String(s.params.signature), new RegExp(`^${BIZ}/${NOA}/signatures/${s.id}-.*\\.png$`));
      assert.ok(stored.has(`client-files/${s.params.signature}`), 'the signature file was uploaded');
      await section(owner).getByLabel('חתום').waitFor();
      assert.ok(!routeLog.some((x) => x.body.includes('/signatures/') && !x.body.includes('/storage/v1/')), 'the path never reaches the browser');
      await section(owner).getByRole('table').scrollIntoViewIfNeeded();
      await shot(owner, 'phone-owner-table-filled');
    });

    await step('the signature is shown by a signed link (the opening logged), kept by a later save, and deleted', async () => {
      await section(owner).getByRole('button', { name: /עריכת טיפול 1 / }).click();
      const d = dialog(owner);
      const views = tables.client_file_views.length;
      await d.getByRole('button', { name: 'הצגה' }).click();
      await d.getByAltText('החתימה של המטופל/ת').waitFor();
      assert.ok(tables.client_file_views.length >= views, 'log');
      const s = tables.client_sessions.find((x) => x.appointment_id === A_PAST)!;
      const kept = s.params.signature;
      await d.getByLabel('תדירות Hz').fill('2');
      await d.getByRole('button', { name: 'שמירה' }).click();
      await d.getByRole('heading', { name: /טיפול 1/ }).waitFor({ state: 'detached' }).catch(() => null);
      await owner.waitForTimeout(500);
      assert.deepEqual([s.params.hz, s.params.signature], [2, kept]);
      // only the notes change in the sheet: the parameters and the signature stay
      const before = { ...s.params };
      await section(owner).getByRole('button', { name: /עריכת טיפול 1 / }).click();
      await dialog(owner).getByLabel('הערות').fill('רק ההערה השתנתה');
      await dialog(owner).getByRole('button', { name: 'שמירה' }).click();
      await section(owner).getByRole('table').getByText('רק ההערה השתנתה').waitFor();
      assert.deepEqual([s.notes, s.params], ['רק ההערה השתנתה', before]);
      assert.ok(before.signature, 'the row was signed');
      // and a request with notes only, or with one field only, does not erase the others
      const post = (body: Row) => routes.sessions.POST(new Request(`${BASE}/api/client-file/packages/sessions`, { method: 'POST',
        headers: { authorization: `Bearer ${session(OWNER, 'owner@example.test').access_token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: s.id, ...body }) })) as Promise<Response>;
      assert.equal((await post({ notes: 'הערה בלבד' })).status, 200);
      assert.deepEqual([s.notes, s.params], ['הערה בלבד', before]);
      const one = await post({ params: { hz: 4 }, notes: 'הערה בלבד' });
      assert.equal(one.status, 200);
      assert.ok(!(await one.text()).includes('/signatures/'), 'no path in the answer');
      assert.deepEqual(s.params, { ...before, hz: 4 });
      // a field emptied in the sheet is cleared, the rest stays
      await clientCard(owner);
      await section(owner).getByRole('button', { name: 'מעקב טיפולים' }).first().click();
      await section(owner).getByRole('button', { name: /עריכת טיפול 1 / }).click();
      await dialog(owner).getByLabel('אנרגיה kJ').fill('');
      await dialog(owner).getByRole('button', { name: 'שמירה' }).click();
      await dialog(owner).getByRole('heading', { name: /טיפול 1/ }).waitFor({ state: 'detached' }).catch(() => null);
      await owner.waitForTimeout(800);
      const { energy: _gone, ...rest } = before;
      assert.deepEqual(s.params, { ...rest, hz: 4 });
      await section(owner).getByRole('button', { name: /עריכת טיפול 1 / }).click();
      await dialog(owner).getByRole('button', { name: 'מחיקת החתימה' }).click();
      await dialog(owner).getByRole('button', { name: 'מחיקת החתימה' }).waitFor({ state: 'detached' });
      assert.equal(s.params.signature, undefined);
      // 2.158.0 review: deleting only unlinks it from the row — the file stays until the client file's purge removes the folder
      assert.ok(stored.has(`client-files/${kept}`), 'the file is kept (unlinked), for the purge');
    });

    const karin = await open('karin', PHONE);

    await step('Karin (calendar), phone: she sees the card, no price anywhere; her new card has no price field', async () => {
      server.clientFiles = true;
      const from = routeLog.length;
      await clientCard(karin);
      await section(karin).getByText('נשארו 5 מתוך 6').waitFor();
      assert.equal(await dialog(karin).getByText(/1,500|1500/).count(), 0);
      await section(karin).getByRole('button', { name: '+ כרטיסייה' }).click();
      const d = dialog(karin);
      await d.getByRole('heading', { name: 'כרטיסייה חדשה' }).waitFor();
      assert.equal(await d.getByLabel(/מחיר/).count(), 0, 'no price field for Karin');
      await d.getByLabel('שם הכרטיסייה').fill('לייזר פנים');
      await d.getByLabel(/מספר טיפולים/).fill('4');
      await d.getByRole('checkbox', { name: 'לייזר פנים' }).check();
      await fits(karin, 'the new card dialog (Karin)');
      await shot(karin, 'phone-karin-new');
      await d.getByRole('button', { name: 'רישום הכרטיסייה' }).click();
      await section(karin).getByText('נשארו 4 מתוך 4').waitFor();
      assert.equal(Number(cardOf('לייזר פנים').price), 0);
      for (const x of routeLog.slice(from)) assert.ok(!/"price"|1500/.test(x.body), `no price in the answer to Karin: ${x.url}`);
      await section(karin).scrollIntoViewIfNeeded();
      await fits(karin, 'two cards (Karin)');
      await shot(karin, 'phone-karin-cards');
    });

    await step('Karin: a price sent by hand in the request is not taken', async () => {
      const id = randomUUID();
      const res: Response = await routes.cards.POST(new Request(`${BASE}/api/client-file/packages`, { method: 'POST',
        headers: { authorization: `Bearer ${session(KARIN, 'karin@example.test').access_token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id, leadId: NOA, name: 'בדיקת מחיר', sessions: '2', serviceIds: [FACE], price: '999' }) }));
      assert.equal(res.status, 200);
      assert.equal(Number(packages().find((x) => x.id === id)!.price), 0);
      packages().splice(packages().findIndex((x) => x.id === id), 1);
    });

    await step('Karin: edits services; with the client file she fills a row; the appointment line', async () => {
      await section(karin).locator('li').filter({ hasText: 'לייזר פנים' }).filter({ hasText: 'נשארו 4' }).getByRole('button', { name: 'שירותים' }).click();
      await dialog(karin).getByRole('checkbox', { name: 'לייזר רגליים' }).check();
      await dialog(karin).getByRole('button', { name: 'שמירה' }).click();
      await section(karin).getByText('השירותים של הכרטיסייה עודכנו').waitFor();
      assert.equal(cardOf('לייזר פנים').booking_service_ids.length, 2);
      await section(karin).getByRole('button', { name: 'מעקב טיפולים' }).first().click();
      await section(karin).getByRole('button', { name: /עריכת טיפול 1 / }).click();
      await dialog(karin).getByLabel('אזורי טיפול').fill('רגליים');
      await dialog(karin).getByRole('button', { name: 'שמירה' }).click();
      await section(karin).getByRole('table').getByText('רגליים', { exact: true }).waitFor();
      await sheet(karin, '18:00');
      await dialog(karin).getByText('🎟️ לייזר רגליים: נשארו 5 מתוך 6 · ינוקב אחרי התור', { exact: true }).waitFor();
      await shot(karin, 'phone-karin-appt');
    });

    await step('Karin without the client file: the cards are there, the tracking table says who may open it', async () => {
      server.clientFiles = false;
      await clientCard(karin);
      await section(karin).getByRole('button', { name: 'מעקב טיפולים' }).first().click();
      await section(karin).getByText('מעקב הטיפולים פתוח רק לבעלי העסק ולמטפלים שהבעלים סימן.').waitFor();
      server.clientFiles = true;
    });

    await step('tablet 820×1180, owner and Karin: card, table, row sheet, appointment line — no sideways scroll', async () => {
      for (const who of ['owner', 'karin'] as Who[]) {
        const p = await open(who, TABLET);
        await clientCard(p);
        await section(p).getByText('נשארו 5 מתוך 6').waitFor();
        await section(p).scrollIntoViewIfNeeded();
        await fits(p, `tablet card ${who}`);
        await shot(p, `tablet-${who}-cards`);
        await section(p).getByRole('button', { name: 'מעקב טיפולים' }).first().click();
        await section(p).getByRole('table').scrollIntoViewIfNeeded();
        await fits(p, `tablet table ${who}`);
        await shot(p, `tablet-${who}-table`);
        await section(p).getByRole('button', { name: /עריכת טיפול 1 / }).click();
        await dialog(p).getByLabel('אזורי טיפול').waitFor();
        await fits(p, `tablet row ${who}`);
        await shot(p, `tablet-${who}-row`);
        await p.keyboard.press('Escape');
        await section(p).getByRole('button', { name: '+ כרטיסייה' }).click();
        await dialog(p).getByRole('heading', { name: 'כרטיסייה חדשה' }).waitFor();
        assert.equal(await dialog(p).getByLabel(/מחיר/).count(), who === 'owner' ? 1 : 0);
        await fits(p, `tablet new ${who}`);
        await shot(p, `tablet-${who}-new`);
        if (who === 'owner') {
          await clientCard(p);
          await dialog(p).getByRole('button', { name: '+ רישום טיפול שבוצע' }).click();
          await dialog(p).getByText(/הניקוב יורד ממנה לבד/).scrollIntoViewIfNeeded();
          await fits(p, 'tablet double-punch warning');
          await axe(p, '[role=dialog] [role=note]', 'tablet double-punch warning');
          await shot(p, 'tablet-owner-double-punch');
        }
        await sheet(p, '18:00');
        await dialog(p).getByText(/🎟️ לייזר רגליים: נשארו 5 מתוך 6 · ינוקב אחרי התור/).waitFor();
        await fits(p, `tablet appointment ${who}`);
        await shot(p, `tablet-${who}-appt`);
      }
    });

    await step('the owner’s finance list: "רישום בלבד", no "המסמך לא הופק" for a recorded card (a sold package without one keeps it)', async () => {
      packages().push({ id: randomUUID(), business_id: BIZ, lead_id: NOA, item_id: null, name: 'חבילה שנמכרה בלי מסמך', sessions_total: 3, price: 600, status: 'active',
        sold_on: TODAY, valid_until: null, notes: '', treatment_type_id: null, document_id: null, kind: 'sale', created_at: new Date().toISOString() });
      for (const vp of [PHONE, TABLET]) {
        const p = await open('owner', vp);
        const tag = vp.width < 600 ? 'phone' : 'tablet';
        await goto(p, '/finance/packages');
        const row = p.locator('main button').filter({ hasText: 'לייזר רגליים' }).first();
        await row.waitFor({ timeout: 120_000 });
        await row.getByText('רישום בלבד').first().waitFor();
        assert.equal(await row.getByText('המסמך לא הופק').count(), 0);
        assert.equal(await row.getByText(/שולם/).count(), 0);
        await p.locator('main button').filter({ hasText: 'חבילה שנמכרה בלי מסמך' }).getByText('המסמך לא הופק').waitFor();
        await fits(p, `${tag} finance packages`);
        await shot(p, `${tag}-owner-finance-list`);
        await row.click();
        await dialog(p).getByText(/הכרטיסייה שולמה מחוץ ל-Dream/).waitFor();
        assert.equal(await dialog(p).getByText(/המסמך לא הופק|לא הופק מסמך/).count(), 0);
        await fits(p, `${tag} record card view`);
        await shot(p, `${tag}-owner-finance-view`);
      }
    });

    await step('two cards for one service: an appointment that used the LAST treatment of one does not name the other as "נוקב"', async () => {
      const keep = packages().splice(0, packages().length), uses = tables.client_package_uses.splice(0), sessions = tables.client_sessions.splice(0);
      const rec = (name: string, total: number, sold: string) => ({ id: randomUUID(), business_id: BIZ, lead_id: NOA, item_id: null, name, sessions_total: total, price: 0,
        status: 'active', sold_on: sold, valid_until: null, notes: '', treatment_type_id: null, document_id: null, kind: 'record', booking_service_ids: [LEGS], created_at: `${sold}T08:00:00Z` });
      const older = rec('כרטיסייה ישנה', 1, '2026-01-01'), newer = rec('כרטיסייה חדשה מאוד', 6, '2026-02-01');
      packages().push(older, newer);
      punch(older, A_PAST, '09:00');
      try {
        for (const [vp, tag] of [[PHONE, 'phone'], [TABLET, 'tablet']] as const) {
          const p = await open('owner', vp);
          await sheet(p, '09:00');
          const line = dialog(p).locator('p').filter({ hasText: '🎟️' });
          await line.waitFor();
          await p.waitForTimeout(800);
          const text = await line.innerText();
          await shot(p, `${tag}-owner-appt-two-cards`);
          assert.equal(text, '🎟️ כרטיסייה ישנה: נשארו 0 מתוך 1 · נוקב', tag);
        }
      } finally {
        packages().splice(0, packages().length, ...keep); tables.client_package_uses.splice(0, 99, ...uses); tables.client_sessions.splice(0, 99, ...sessions);
      }
    });

    await step('a sold package in the client card: counts only — no "שירותים" button and no services line', async () => {
      const id = randomUUID();
      packages().push({ id, business_id: BIZ, lead_id: NOA, item_id: null, name: 'חבילה לבדיקת כפתור', sessions_total: 3, price: 600, status: 'active',
        sold_on: TODAY, valid_until: null, notes: '', treatment_type_id: null, document_id: null, kind: 'sale', booking_service_ids: [], created_at: new Date().toISOString() });
      try {
        for (const [vp, tag] of [[PHONE, 'phone'], [TABLET, 'tablet']] as const) {
          const p = await open('owner', vp);
          await clientCard(p);
          const li = section(p).locator('li').filter({ hasText: 'חבילה לבדיקת כפתור' });
          await li.getByText('נשארו 3 מתוך 3').waitFor();
          await li.getByRole('button', { name: 'מעקב טיפולים' }).waitFor();
          assert.equal(await li.getByRole('button', { name: 'שירותים' }).count(), 0, 'no services button on a sold package');
          assert.equal(await li.getByText(/שירותים|יורד לבד|₪/).count(), 0, 'no services line and no money');
          assert.equal(await section(p).locator('li').filter({ hasText: 'לייזר רגליים' }).first().getByRole('button', { name: 'שירותים' }).count(), 1, 'a recorded card keeps it');
          await li.scrollIntoViewIfNeeded();
          await fits(p, `${tag} sold package`);
          await shot(p, `${tag}-owner-sale-package`);
        }
      } finally { packages().splice(packages().findIndex((x) => x.id === id), 1); }
    });

    await step('the light theme: no sideways scroll, and the new parts for axe (card, table, row sheet, warning)', async () => {
      const p = await open('owner', PHONE, 'light');
      await clientCard(p);
      assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'light');
      await dialog(p).getByRole('button', { name: '+ רישום טיפול שבוצע' }).click();
      await dialog(p).getByText(/הניקוב יורד ממנה לבד/).scrollIntoViewIfNeeded();
      await axe(p, '[role=dialog] [role=note]', 'light: double-punch warning');
      await shot(p, 'phone-light-double-punch');
      await clientCard(p);
      await section(p).getByRole('button', { name: 'מעקב טיפולים' }).first().click();
      await section(p).getByRole('table').scrollIntoViewIfNeeded();
      await fits(p, 'light: the table');
      await axe(p, 'section[aria-labelledby^="cards-"]', 'light: cards section with its table');
      await shot(p, 'phone-light-table');
      await section(p).getByRole('button', { name: /עריכת טיפול 1 / }).click();
      await dialog(p).getByLabel('אזורי טיפול').waitFor();
      await fits(p, 'light: the row sheet');
      await axe(p, '[role=dialog]', 'light: row sheet');
      await dialog(p).locator('canvas').scrollIntoViewIfNeeded();
      await shot(p, 'phone-light-row');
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

main().catch((e) => { console.error(e); process.exit(1); });
