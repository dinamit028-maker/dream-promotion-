/**
 * 2.156.0 — the screens after migration 20261224009100, in a real browser (Chromium via Playwright), phone (390) and computer
 * (1280). The fake-supabase.ts has the new functions (security9100) but not the privileges taken away, so this file takes them
 * from the browser itself: client_treatments / client_sessions / client_session_add refused, employees without the pay and the
 * clock-link columns. The client card's server route is the REAL one (/api/client-file/sessions), run here on the same
 * in-memory tables. All data fictitious.
 *   the client card: sessions listed (the view logged), one added, one cancelled — and the same before 9100 (the old path);
 *   the employees screen and the register's commissions: the owner (pay, link), payroll (pay, no link), an approver (neither).
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/security-9100.e2e.ts   (starts `next dev` on port 3312; SEC9100_SHOTS=<dir>)
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { fakeDb } from '../fakedb';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SEC9100_PORT ?? 3312);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.SEC9100_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.156.0');
const BIZ = 'b0000000-0000-4000-8000-000000000312';
const OWNER = 'a0000000-0000-4000-8000-000000000312';
const NOA = 'd0000000-0000-4000-8000-000000000312';
const TREAT = 'e0000000-0000-4000-8000-000000000312';
const EMP = 'c0000000-0000-4000-8000-000000000312';
const TOKEN = 'f'.repeat(56) + 'abcd1234';
const PAY_COLUMNS = ['hourly_rate', 'commission_service_pct', 'commission_product_pct', 'token'];

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    businesses: [{ id: BIZ, name: 'קליניקת בדיקה', status: 'active', paid_until: null, grace_days: 0, modules: ['dream', 'attendance'] }],
    brands: [{ ...base, name: 'קליניקת בדיקה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full', attendance_role: null }],
    profiles: [{ id: OWNER, is_super_admin: false, full_name: 'בעלים לדוגמה', email: 'owner@example.test', current_business_id: BIZ }],
    business_locations: [{ id: BIZ, business_id: BIZ, name: 'ראשי', kind: 'clinic', address: '', phone: '', hours: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
    registers: [{ id: BIZ, business_id: BIZ, location_id: BIZ, name: 'קופה 1', device: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
    register_settings: [{ ...base, business_type: 'licensed', entity_type: 'company', vat_rate: 18, pay_link: '', dealer_number: '000000018', legal_name: 'קליניקת בדיקה', street: 'רחוב לדוגמה', house_no: '1', city: 'עיר לדוגמה', zip: '' }],
    employees: [{ ...base, id: EMP, name: 'דנה בדיקה', phone: '050-0000012', active: true, employee_code: '7', department_id: null, title: 'מטפלת', track_id: null, start_date: '2026-01-01', end_date: null,
      last_active_at: null, invited_at: null, hourly_rate: 47.5, commission_service_pct: 12, commission_product_pct: 7, token: TOKEN }],
    time_entries: [], timeclock_settings: [], departments: [], work_tracks: [], employee_private: [], attendance_approvers: [],
    time_requests: [], absences: [], attendance_months: [], attendance_month_events: [], time_entry_events: [],
    leads: [{ ...base, id: NOA, name: 'נועה בדיקה', phone: '050-0000011', source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' }],
    treatment_types: [], client_treatments: [{ id: TREAT, business_id: BIZ, lead_id: NOA, title: 'הסרת שיער', area: 'רגליים', started_at: '2026-10-01', status: 'active', treatment_type_id: null, created_at: '2026-10-01T00:00:00Z' }],
    client_sessions: [{ id: '90000000-0000-4000-8000-000000000312', business_id: BIZ, treatment_id: TREAT, lead_id: NOA, at: '2026-11-01T10:00:00Z', notes: 'עוצמה 18', by_user: OWNER, cancelled_at: null, cancel_reason: '' }],
    client_packages: [], client_package_uses: [], client_file_views: [],
    sales: [], documents: [], sale_refunds: [], stock_movements: [], register_shifts: [], catalog_items: [], catalog_variants: [], appointments: [], booking_services: [],
    content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [], payments: [], quotes: [], expenses: [], document_drafts: [],
    document_cancellations: [], tax_allocations: [], finance_audit_log: [], finance_access_grants: [], payment_requests: [],
  };
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: 'ignore', detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  let browser: any; let failed = 0, passed = 0;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
  try {
    for (let i = 0; ; i++) { if (await fetch(`${BASE}/auth`).then((r) => r.ok, () => false)) break; assert.ok(i < 180, 'server did not start'); await new Promise((r) => setTimeout(r, 1000)); }
    browser = await chromium.launch();

    // ---- the real route of the card, here, on a service-role stand-in over the current fake's tables ----
    let fake: FakeSupabase;
    (globalThis as any).__DP_TEST_ADMIN_DB__ = {
      from: (t: string) => fakeDb(fake.tables).from(t),
      auth: { getUser: async () => ({ data: { user: { id: OWNER } } }) },
      rpc: async (fn: string, a: any) => {
        if (fn === 'business_for_user') return { data: BIZ, error: null };
        const r = (fake as any).rpc(fn, a ?? {});
        return r.status >= 400 ? { data: null, error: r.body } : { data: r.body, error: null };
      },
    };
    const sessions = await import('../../src/app/api/client-file/sessions/route');

    async function open(width: number, o: { migrated?: boolean; attRole?: string } = {}) {
      const migrated = o.migrated ?? true;
      fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
      fake.security9100 = migrated;
      (fake as any).attendanceRole = o.attRole ?? 'admin';
      const me = fake;
      const phone = width < 600;
      const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test'))]);
      const seen = { refused: [] as string[], direct: [] as string[], employees: [] as string[], route: [] as string[], popups: [] as string[] };
      await ctx.route('http://sb.test/**', async (route: any) => {
        const req = route.request(); const method = req.method();
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const url = new URL(req.url()); const p = url.pathname;
        const deny = () => { seen.refused.push(`${method} ${p}${url.search}`); return route.fulfill({ status: 403, headers: cors, json: { code: '42501', message: 'permission denied' } }); };
        if (/^\/rest\/v1\/(client_treatments|client_sessions)$/.test(p) || p === '/rest/v1/rpc/client_session_add') {
          seen.direct.push(`${method} ${p}`);
          if (migrated) return deny();
        }
        const emp = p === '/rest/v1/employees';
        if (emp && migrated && method === 'GET') {
          const select = url.searchParams.get('select') ?? '*';
          if (select === '*' || PAY_COLUMNS.some((c) => select.split(',').map((x) => x.trim()).includes(c))) return deny();
        }
        const r = me.handle(method, req.url(), await req.allHeaders(), req.postData());
        let body = r.body ?? '';
        if (emp && migrated && method === 'GET' && body) {   // the fake does not cut columns: the privilege does
          const cut = (row: any) => Object.fromEntries(Object.entries(row).filter(([k]) => !PAY_COLUMNS.includes(k)));
          const j = JSON.parse(body); body = JSON.stringify(Array.isArray(j) ? j.map(cut) : cut(j));
        }
        if (emp || p === '/rest/v1/rpc/employees_pay') seen.employees.push(body);
        return route.fulfill({ status: r.status, body, headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקת בדיקה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקת בדיקה', state: 'active' }], superAdmin: false, access: 'full', modules: ['dream', 'attendance'] } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/attendance/members`, (r: any) => r.fulfill({ json: { members: [] } }));
      await ctx.route(`${BASE}/api/attendance/form101**`, (r: any) => r.fulfill({ json: { year: 2026, submitted: [], open: [] } }));
      await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
      await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה (בדיקה)' } }));
      await ctx.route(`${BASE}/api/client-file/sessions**`, async (r: any) => {
        const req = r.request();
        const handler = req.method() === 'GET' ? sessions.GET : sessions.POST;
        const res = await handler(new Request(req.url(), { method: req.method(), headers: await req.allHeaders(), body: req.method() === 'GET' ? undefined : req.postDataBuffer() }));
        const text = await res.text();
        seen.route.push(`${req.method()} ${res.status} ${text.slice(0, 120)}`);
        return r.fulfill({ status: res.status, body: text, headers: Object.fromEntries(res.headers) });
      });
      await ctx.route('https://wa.me/**', (r: any) => { seen.popups.push(r.request().url()); return r.fulfill({ status: 200, body: 'wa', headers: { 'content-type': 'text/plain' } }); });
      ctx.on('request', (req: any) => { if (req.url().startsWith('https://wa.me/')) seen.popups.push(req.url()); });
      ctx.setDefaultTimeout(40_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      return { ctx, page, fake: me, seen, errors };
    }
    const fits = async (p: any) => {
      const [sw, cw] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sw <= cw + 1, `nothing sideways (${sw} > ${cw})`);
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(600); await fits(p); await p.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
    const step = async (name: string, width: number, o: Parameters<typeof open>[1], fn: (x: Awaited<ReturnType<typeof open>>) => Promise<void>) => {
      const x = await open(width, o);
      try { await fn(x); assert.deepEqual(x.errors, []); passed++; console.log(`ok - ${width}: ${name}`); }
      catch (e: any) {
        failed++; console.log(`not ok - ${width}: ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}\n  route: ${x.seen.route.slice(-4).join(' | ')}\n  refused: ${x.seen.refused.slice(-6).join(' | ')}`);
        await x.page.screenshot({ path: path.join(__dirname, 'shots', `sec9100-fail-${failed}.png`) }).catch(() => null);
      }
      await x.ctx.close();
    };
    const dialog = (p: any) => p.getByRole('dialog').last();

    for (const width of [390, 1280]) {
      const size = width < 600 ? 'phone' : 'desktop';
      for (const migrated of [true, false]) {
        await step(`the client card's sessions ${migrated ? 'after' : 'before'} 9100: listed, one added, one cancelled`, width, { migrated }, async ({ page, fake, seen }) => {
          await page.goto(`${BASE}/leads`);
          await page.getByRole('button', { name: /נועה בדיקה/ }).first().click({ timeout: 180_000 });
          const box = dialog(page);
          await box.getByText('🩺 טיפולים שבוצעו').waitFor();
          await box.getByText('עוצמה 18').waitFor();
          assert.ok(fake.tables.client_file_views.length >= 1, 'the opening was logged');
          await box.getByRole('button', { name: '+ רישום טיפול שבוצע' }).click();
          const d = dialog(page);
          await d.getByLabel('הערות (לא חובה)').fill('עוצמה 20');
          await d.getByRole('button', { name: 'רישום הטיפול' }).click();
          await box.getByText(/^✓ הטיפול נרשם$/).waitFor();
          await box.getByText('עוצמה 20').waitFor();
          assert.equal(fake.tables.client_sessions.length, 2);
          await box.getByText('🩺 טיפולים שבוצעו').scrollIntoViewIfNeeded();
          if (migrated) await shot(page, `card-sessions-9100-${size}`);
          await box.getByRole('button', { name: 'ביטול הטיפול' }).first().click();
          const c = dialog(page);
          await c.getByLabel('סיבה (לא חובה)').fill('נרשם בטעות');
          await c.getByRole('button', { name: 'ביטול הטיפול' }).click();
          await box.getByText('בוטל: נרשם בטעות').waitFor();
          assert.equal(fake.tables.client_sessions.filter((s) => s.cancelled_at).length, 1);
          if (migrated) assert.deepEqual(seen.direct, [], 'the card never went to the tables directly');
          else assert.ok(seen.direct.some((x) => x.includes('rpc/client_session_add')), 'before 9100 the card writes as before');
        });
      }

      await step('the employees screen, the owner: the list, the personal link copied and sent', width, {}, async ({ ctx, page, seen }) => {
        await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.goto(`${BASE}/attendance/employees`);
        await page.getByRole('link', { name: 'דנה בדיקה' }).filter({ visible: true }).first().waitFor({ timeout: 180_000 });
        await shot(page, `employees-owner-9100-${size}`);
        await page.getByRole('button', { name: 'עריכה' }).filter({ visible: true }).first().click();
        const d = dialog(page);
        await d.getByRole('button', { name: 'העתקת הקישור' }).click();
        await page.waitForTimeout(400);
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), `${BASE}/clock/${TOKEN}`);
        await page.keyboard.press('Escape');
        const popup = ctx.waitForEvent('page');
        await page.getByRole('button', { name: width < 600 ? 'זימון' : 'זימון דנה בדיקה בוואטסאפ' }).filter({ visible: true }).first().click();
        const w = await popup; await w.waitForLoadState().catch(() => null);
        assert.ok([w.url(), ...seen.popups].some((u) => decodeURIComponent(u).includes(`/clock/${TOKEN}`)), `the invitation carries the link: ${w.url()}`);
        assert.deepEqual(seen.refused, [], 'no read the database would refuse');
      });

      for (const role of ['payroll', 'approver']) {
        await step(`the employees screen, ${role}: no clock link, no invitation${role === 'approver' ? ', no wages' : ''}`, width, { attRole: role }, async ({ page, seen }) => {
          await page.goto(`${BASE}/attendance/employees`);
          await page.getByRole('link', { name: 'דנה בדיקה' }).filter({ visible: true }).first().waitFor({ timeout: 180_000 });
          await page.waitForTimeout(1000);
          assert.equal(await page.getByRole('button', { name: /זימון|עריכה|העתקת הקישור/ }).count(), 0);
          const text = await page.locator('body').innerText();
          assert.ok(!text.includes('47.5') && !text.includes(TOKEN), 'no wage and no token on the screen');
          const answers = seen.employees.join(' ');
          assert.ok(!answers.includes(TOKEN), 'the token never reached the browser');
          if (role === 'approver') assert.ok(!answers.includes('47.5'), 'the wage never reached the browser');
          else assert.ok(answers.includes('47.5'), 'payroll reads the pay through employees_pay()');
          assert.deepEqual(seen.refused, [], 'no read the database would refuse');
          await shot(page, `employees-${role}-9100-${size}`);
        });
      }

      for (const role of ['admin', 'approver']) {
        await step(`the register's commissions, ${role}: ${role === 'admin' ? 'the percents and the report' : 'no permission — no percents, report or buttons'}`, width, { attRole: role }, async ({ page, seen }) => {
          await page.goto(`${BASE}/register`);
          await page.getByRole('button', { name: 'עמלות', exact: true }).or(page.getByRole('tab', { name: 'עמלות' })).first().click({ timeout: 180_000 });
          const input = page.getByLabel('אחוז עמלה על טיפולים: דנה בדיקה');
          if (role === 'admin') {
            await input.waitFor();
            assert.equal(await input.inputValue(), '12');
            assert.equal(await page.getByLabel('אחוז עמלה על מוצרים: דנה בדיקה').inputValue(), '7');
            await page.getByRole('button', { name: 'ייצוא לאקסל' }).waitFor();
            assert.equal(await page.getByText('אין הרשאה לראות עמלות').count(), 0);
          } else {
            await page.getByText('אין הרשאה לראות עמלות').waitFor();
            await page.waitForTimeout(800);
            assert.equal(await page.getByLabel(/אחוז עמלה/).count(), 0, 'no percent fields');
            assert.equal(await page.getByRole('button', { name: /ייצוא לאקסל|רישום כהוצאה/ }).count(), 0, 'no export, no expense');
            assert.equal(await page.getByText('אחוזי עמלה').count(), 0);
          }
          assert.deepEqual(seen.refused, [], 'no read the database would refuse');
          await shot(page, `commissions-${role}-9100-${size}`);
        });
      }
    }
  } finally {
    await browser?.close();
    try { process.kill(-dev.pid!); } catch { /* already gone */ }
  }
  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
