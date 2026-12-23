/**
 * The public booking page (/book/<slug>) in a real browser, phone (390) and computer (1280). The page's requests are answered
 * by the REAL route code of this test process over an in-memory database (tests/fakedb.ts). Synthetic data only.
 *   a new phone → success screen, a new contact; an existing contact (typed +972, stored with dashes) → success, the contact
 *   unchanged; the business's hourly cap → the Hebrew message, nothing written.
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/booking-public.e2e.ts   (starts `next dev` on port 3261)
 * Screenshots: docs/screenshots/<version of package.json>/
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fakeDb } from '../fakedb';
import * as route from '../../src/app/api/book/[slug]/route';
import * as slotsRoute from '../../src/app/api/book/[slug]/slots/route';
import { resetRateLimits } from '../../src/lib/server/rate-limit';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_BOOKING_PORT ?? 3261);
const BASE = `http://localhost:${PORT}`;
const SHOTS = path.join(ROOT, 'docs/screenshots', JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
const OWNER = 'owner-e2e', BIZ = 'biz-e2e';
const hours = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [['09:00', '19:00']]]));
let capped = false;
const tables: Record<string, any[]> = {
  booking_settings: [{ user_id: OWNER, business_id: BIZ, slug: 'synthetic-e2e', enabled: true, title: 'קליניקה לדוגמה', address: 'רחוב לדוגמה 1', phone: '050-0000001', message: '',
    slot_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30, closed_dates: [], hours }],
  booking_services: [{ id: 'svc', user_id: OWNER, business_id: BIZ, name: 'טיפול לדוגמה', minutes: 45, price: 1250, active: true, sort: 0 }],
  businesses: [{ id: BIZ, status: 'active' }], appointments: [],
  leads: [{ id: 'lead-old', user_id: OWNER, business_id: BIZ, name: 'לקוחה קיימת', phone: '050-000-0042', status: 'מעוניין', created_at: '2026-01-01T00:00:00Z' }],
  lead_activities: [],
};
(globalThis as any).__DP_TEST_ADMIN_DB__ = fakeDb(tables, { rpc: { sf_rate_hit: (a: any) => !(capped && a.p_key.startsWith('book-biz:')) } });

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: 'ignore', detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  let browser: any; let failed = 0;
  try {
    for (let i = 0; ; i++) { if (await fetch(`${BASE}/book/synthetic-e2e`).then((r) => r.ok, () => false)) break; assert.ok(i < 180, 'server did not start'); await new Promise((r) => setTimeout(r, 1000)); }
    browser = await chromium.launch();
    const sizes = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 900 } };
    let k = 0;
    for (const [size, viewport] of Object.entries(sizes)) {
      const cases = [
        { name: 'new', phone: '052-0000077', cap: false },
        { name: 'existing', phone: '+972 50 000 0042', cap: false },
        { name: 'cap', phone: '052-0000088', cap: true },
      ];
      for (const c of cases) {
        const label = `${size}: ${c.name}`;
        const context = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
        try {
          resetRateLimits(); capped = c.cap;
          await context.route((u: URL) => u.pathname.startsWith('/api/book/'), async (r: any) => {
            const q = r.request(); const url = q.url(); const slots = new URL(url).pathname.endsWith('/slots');
            const req = new Request(url, { method: q.method(), headers: q.headers(), ...(q.method() === 'POST' ? { body: q.postData() } : {}) });
            const ctx = { params: Promise.resolve({ slug: 'synthetic-e2e' }) };
            const res = await (slots ? slotsRoute.GET(req, ctx) : q.method() === 'POST' ? route.POST(req, ctx) : route.GET(req, ctx));
            await r.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
          });
          const page = await context.newPage();
          const errors: string[] = [];
          page.on('pageerror', (e: Error) => errors.push(e.message));
          page.setDefaultTimeout(60_000);
          const before = { leads: tables.leads.length, appts: tables.appointments.length };
          const old = JSON.stringify(tables.leads[0]);
          await page.goto(`${BASE}/book/synthetic-e2e`);
          await page.getByRole('button', { name: /^(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)/ }).nth(2 + (k % 3)).click();
          await page.getByRole('button', { name: /^1[0-9]:(00|30)$/ }).nth(k++).click();
          await page.getByPlaceholder('שם מלא').fill('שם לדוגמה');
          await page.getByPlaceholder('טלפון נייד').fill(c.phone);
          await page.getByRole('button', { name: 'קביעת התור' }).click();
          if (c.cap) {
            await page.getByText('יש כרגע עומס בקביעת תורים אונליין', { exact: false }).waitFor();
            assert.deepEqual({ leads: tables.leads.length, appts: tables.appointments.length }, before);
          } else {
            await page.getByRole('heading', { name: 'התור נקבע' }).waitFor();
            assert.equal(tables.appointments.length, before.appts + 1);
            assert.equal(tables.leads.length, before.leads + (c.name === 'new' && size === 'phone' ? 1 : 0));
            assert.equal(JSON.stringify(tables.leads[0]), old, 'the existing contact is unchanged');
          }
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'no horizontal scroll');
          await page.screenshot({ path: path.join(SHOTS, `booking-${c.cap ? 'cap' : c.name === 'new' ? 'success' : 'success-existing'}-${size}.png`), fullPage: true });
          assert.deepEqual(errors, []);
          console.log(`ok - ${label}`);
        } catch (e: any) { failed++; console.log(`not ok - ${label}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}`); }
        await context.close();
      }
    }
  } finally {
    await browser?.close();
    try { process.kill(-dev.pid!); } catch { /* already gone */ }
  }
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
}
main();
