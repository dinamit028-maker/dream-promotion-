/**
 * 2.153 — a customer that fills an ad form again, in a real browser (Chromium), 1280 and a 390px phone. The state is made by
 * the real server import (importLeads) on the in-memory Supabase of fake-supabase.ts, then the screens read it.
 * /api/leads/* are stand-ins. Synthetic data only; WhatsApp is not configured (nothing is sent).
 *
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/leads-back-to-new.e2e.ts   (starts `next dev` on port 3281)
 * Screenshots: tests/e2e/shots/leads-back-* (not committed; LEADS_BACK_SHOTS=<dir>).
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { fakeDb } from '../fakedb';
import { BACK_TO_NEW_NOTE } from '../../src/features/crm/lead-routing';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_BACK_PORT ?? 3281);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.LEADS_BACK_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000f3';
const OWNER = 'a0000000-0000-4000-8000-0000000000f3';
const LEAD = 'f3000000-0000-4000-8000-000000000001';
const D = 24 * 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function seed(): Tables {
  return {
    brands: [{ user_id: OWNER, business_id: BIZ, name: 'סטודיו בדיקה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    leads: [{ id: LEAD, user_id: OWNER, business_id: BIZ, name: 'בדיקה לקוחה', phone: '050-0000011', email: '', source: 'יומן', status: 'נסגר', tags: [], value: 0, notes: '',
      next_followup_at: null, last_contact_at: null, created_at: ago(90 * D), date: ago(90 * D).slice(0, 10), external_source: '', external_id: '', department_id: 'men', assigned_staff_id: 's1', routed_at: null, routed_by: '' }],
    lead_staff: [{ id: 's1', business_id: BIZ, name: 'אחראית א', phone: '972500000001', active: true }],
    lead_departments: [{ id: 'men', business_id: BIZ, name: 'לייזר גברים', staff_id: 's1', position: 0, active: true }],
    lead_department_rules: [], lead_routing: [], lead_notifications: [],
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

/** the Meta form, through the server's own import, onto the tables the screens will read */
async function fillForm(tables: Tables) {
  (globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb(tables as any);
  delete process.env.WHATSAPP_TOKEN;
  const { importLeads } = await import('../../src/lib/server/meta-leads');
  const { loadRouting } = await import('../../src/lib/server/lead-routing');
  await importLeads(BIZ, OWNER, 'טופס בדיקה', [{ externalId: 'B-1', name: 'בדיקה לקוחה', phone: '0500000011', email: '', answers: [{ q: 'איזה טיפול?', a: 'לייזר גב' }], campaign: '', formId: '111', createdAt: ago(30 * 60_000 + 5_000) } as any], await loadRouting(BIZ));
}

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
      await fillForm(fake.tables);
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
        const l = fake.tables.leads[0] as any;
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
      const noSideways = async () => {
        const [s, c] = await page.evaluate('[document.documentElement.scrollWidth, document.documentElement.clientWidth]') as number[];
        assert.ok(s <= c + 1, `sideways scroll ${s} > ${c}`);
      };
      await step('the customer is in "ממתינים", waiting since the form', async () => {
        await page.goto(`${BASE}/leads/inbox`, { waitUntil: 'domcontentloaded' });
        await page.locator('button strong:visible', { hasText: 'בדיקה לקוחה' }).first().waitFor({ timeout: 120_000 });
        assert.equal(await page.getByText('מחכה 30 דק׳', { exact: true }).filter({ visible: true }).count(), 1);
        await noSideways();
        await page.screenshot({ path: path.join(SHOTS, `leads-back-inbox-${tag}.png`), fullPage: true });
      });
      await step('the card: the note, "חדש", and the client file open (she was a customer — 2.153 review round)', async () => {
        await page.locator('button strong:visible', { hasText: 'בדיקה לקוחה' }).first().click();
        const d = page.getByRole('dialog').last();
        await d.getByText('שלב: ליד חדש').waitFor();
        await d.getByText(BACK_TO_NEW_NOTE).waitFor();
        assert.equal(await d.locator('summary', { hasText: 'תיק לקוח' }).count(), 0, 'not folded');
        await d.getByText('💰 כספים', { exact: true }).waitFor(); // the client file's money box is there (owner)
        await noSideways();
        await d.getByRole('region', { name: 'מחלקה ואחראי' }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOTS, `leads-back-card-${tag}.png`) });
        const note = d.getByText(BACK_TO_NEW_NOTE);
        await note.scrollIntoViewIfNeeded();
        await note.waitFor();
        await noSideways();
        await page.screenshot({ path: path.join(SHOTS, `leads-back-note-${tag}.png`) });
        await page.keyboard.press('Escape');
      });
      await step('"לקוחות": the screen no longer counts her as a customer', async () => {
        await page.goto(`${BASE}/leads`, { waitUntil: 'domcontentloaded' });
        await page.getByText('1 אנשי קשר · 0 לקוחות').waitFor({ timeout: 120_000 });
        await noSideways();
        await page.screenshot({ path: path.join(SHOTS, `leads-back-customers-${tag}.png`) });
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
