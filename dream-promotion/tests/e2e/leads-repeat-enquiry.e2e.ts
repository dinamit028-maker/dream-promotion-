/**
 * 2.152 — a known contact's new enquiry on "לידים" in a real browser (Chromium), a computer and a 390px phone, against the
 * in-memory Supabase of fake-supabase.ts; /api/leads/departments and /api/leads/assignment are stand-ins. Synthetic data only.
 *
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/leads-repeat-enquiry.e2e.ts   (starts `next dev` on port 3279)
 * Screenshots: tests/e2e/shots/leads-repeat-* (not committed; LEADS_REPEAT_SHOTS=<dir>).
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_REPEAT_PORT ?? 3279);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.LEADS_REPEAT_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000f1';
const OWNER = 'a0000000-0000-4000-8000-0000000000f1';
const id = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = 3_600_000, D = 24 * H;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const REASON = 'פנייה חוזרת · טופס: טופס בדיקה';

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, email: '', source: 'יומן', tags: [] as string[], value: 0, notes: '', next_followup_at: null, last_contact_at: null };
  const row = (n: number, name: string, status: string, age: number, more: Record<string, unknown> = {}) => ({
    ...base, id: id(n), name, phone: `050-00000${String(n).padStart(2, '0')}`, status, created_at: ago(age), date: ago(age).slice(0, 10),
    external_source: null, department_id: 'men', assigned_staff_id: 's1', routed_at: null, routed_by: '', ...more,
  });
  return {
    brands: [{ user_id: OWNER, business_id: BIZ, name: 'סטודיו בדיקה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    leads: [
      row(1, 'בדיקה חוזרת', 'חדש', 40 * D, { routed_at: ago(30 * 60_000 + 5_000), routed_by: REASON }),
      row(2, 'בדיקה חדשה', 'חדש', 5 * H, { external_source: 'meta_lead_ads', routed_at: ago(5 * H), routed_by: 'טופס: טופס בדיקה' }),
      row(3, 'בדיקה ותיקה', 'חדש', 6 * D, { external_source: 'meta_lead_ads', routed_at: ago(6 * D), routed_by: 'טופס: טופס בדיקה' }),
      row(4, 'בדיקה בלי כלל', 'חדש', H, { external_source: 'meta_lead_ads', department_id: null, routed_at: ago(H), routed_by: 'טופס: טופס כללי · ללא מחלקה' }),
      row(5, 'בדיקה לקוחה', 'נסגר', 90 * D, { routed_at: ago(2 * H), routed_by: REASON }),
      row(6, 'אדם מהיומן', 'חדש', 2 * D),
    ],
    lead_activities: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [], social_messages: [],
    register_settings: [], employees: [], catalog_items: [], sales: [], documents: [], payments: [], quotes: [], document_drafts: [],
    client_packages: [], client_package_uses: [], client_sessions: [], client_treatments: [], treatment_types: [], recurring_plans: [], recurring_charges: [],
    payment_plans: [], payment_plan_items: [], payment_requests: [], expenses: [], appointments: [], booking_services: [],
  };
}
const VIEW = {
  ready: true, connected: false, owner: true, me: ['s1'], defaultStaffId: null,
  staff: [{ id: 's1', name: 'אחראית א', active: true, memberUserId: OWNER }],
  departments: [{ id: 'men', name: 'לייזר גברים', staffId: 's1', position: 0, active: true, rules: [] }],
};

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  let failed = 0, passed = 0, browser: any;
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('next dev did not start')), 120_000);
      const on = (b: Buffer) => { if (/Ready/i.test(b.toString())) { clearTimeout(t); resolve(); } };
      dev.stdout?.on('data', on); dev.stderr?.on('data', on);
      dev.on('exit', (c) => { clearTimeout(t); reject(new Error(`next dev exited ${c}`)); });
    });
    browser = await chromium.launch();
    for (const phone of [false, true]) {
      const tag = phone ? 'phone-390' : 'desktop-1280';
      const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
      const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 900 }, isMobile: phone, hasTouch: phone, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
      await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test'))]);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route('http://sb.test/**', async (route: any) => {
        const q = route.request();
        if (q.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const r = fake.handle(q.method(), q.url(), await q.allHeaders(), q.postData());
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${BASE}/api/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'סטודיו בדיקה', state: 'active' },
        businesses: [{ id: BIZ, name: 'סטודיו בדיקה', state: 'active' }], superAdmin: false, access: 'full' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/meta/**`, (r: any) => r.fulfill({ json: { pages: [], connected: false } }));
      await ctx.route(`${BASE}/api/leads/departments**`, (r: any) => r.fulfill({ json: VIEW }));
      await ctx.route(`${BASE}/api/leads/assignment**`, (r: any) => {
        const lid = new URL(r.request().url()).searchParams.get('lead');
        const l = fake.tables.leads.find((x: any) => x.id === lid) as any;
        return r.fulfill({ json: { ready: true, notifications: [], lead: { id: l.id, departmentId: l.department_id, assignedStaffId: l.assigned_staff_id, routedAt: l.routed_at, routedBy: l.routed_by } } });
      });
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      const step = async (name: string, fn: () => Promise<void>) => {
        try { await fn(); passed++; console.log(`ok - ${tag}: ${name}`); }
        catch (e: any) { failed++; console.log(`not ok - ${tag}: ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}`); }
      };
      const names = (): Promise<string[]> => page.locator('button strong:visible').evaluateAll((els: Element[]) =>
        els.map((e) => e.textContent!.trim()).filter((t) => t.startsWith('בדיקה') || t.startsWith('אדם')));
      const noSideways = async () => {
        const [s, c] = await page.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]') as number[];
        assert.ok(s <= c + 1, `sideways scroll ${s} > ${c}`);
      };

      await step('the repeat enquiry and the lead with no rule are in "ממתינים", newest first; the calendar person is not', async () => {
        await page.goto(`${BASE}/leads/inbox`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('tab', { name: /^ממתינים/ }).waitFor({ timeout: 120_000 });
        await page.locator('button strong:visible', { hasText: 'בדיקה חוזרת' }).first().waitFor();
        const shown = await names();
        assert.ok(!shown.includes('אדם מהיומן') && !shown.includes('בדיקה לקוחה'), shown.join(', '));
        if (phone) assert.deepEqual(shown, ['בדיקה חוזרת', 'בדיקה בלי כלל', 'בדיקה חדשה', 'בדיקה ותיקה']);
        else assert.deepEqual(shown, ['בדיקה חוזרת', 'בדיקה חדשה', 'בדיקה ותיקה', 'בדיקה בלי כלל']);
        assert.equal(await page.getByText('מחכה 30 דק׳', { exact: true }).filter({ visible: true }).count(), 1);
        await noSideways();
        await page.screenshot({ path: path.join(SHOTS, `leads-repeat-inbox-${tag}.png`), fullPage: true });
      });
      await step('its card says "פנייה אחרונה: ..." with the department and the person it had', async () => {
        await page.locator('button strong:visible', { hasText: 'בדיקה חוזרת' }).first().click();
        const d = page.getByRole('dialog').last();
        const panel = d.getByRole('region', { name: 'מחלקה ואחראי' });
        await panel.getByText(`פנייה אחרונה: ${REASON.replace("פנייה חוזרת · ", "")}`, { exact: true }).waitFor();
        await panel.getByText('🏷️ מחלקה: לייזר גברים').waitFor();
        await panel.getByText('👤 אחראי: אחראית א').waitFor();
        await panel.scrollIntoViewIfNeeded();
        await noSideways();
        await page.screenshot({ path: path.join(SHOTS, `leads-repeat-card-${tag}.png`) });
        await page.keyboard.press('Escape');
      });
      await step('a customer that filled a form again is in "לקוחות"', async () => {
        await page.getByRole('tab', { name: /^לקוחות/ }).click();
        assert.deepEqual(await names(), ['בדיקה לקוחה']);
        await noSideways();
        assert.deepEqual(errors, []);
      });
      await ctx.close();
    }
  } finally {
    await browser?.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
