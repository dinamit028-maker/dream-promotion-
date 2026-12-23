/**
 * 2.154.0 — the screens of the security hardening, in Chromium against the in-memory Supabase of fake-supabase.ts, on a phone
 * (390) and a computer (1280): the settings (the access-code card is gone in production and marked "test only" elsewhere), the
 * integrations' TikTok error and the admin's Meta error (our own sentence, never the text of the address), the security headers
 * on the document, no CSP refusal in the console and no sideways scroll. All fictitious data (example.test).
 * Run: npx -y tsx tests/e2e/security-screens.e2e.ts   (starts `next dev` twice on port 3297)
 * Screenshots: docs/screenshots/2.154.0 (or SEC_SHOTS=<dir>)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SEC_PORT ?? 3297);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';
const SHOTS = process.env.SEC_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.154.0');
const BIZ = 'b0000000-0000-4000-8000-0000000002f1';
const OWNER = 'a0000000-0000-4000-8000-0000000002f1';
const PLANTED = 'התקשרו עכשיו למספר 050-0000099';

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [], employees: [], leads: [], sales: [], documents: [], content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [],
  };
}

async function start(vercelEnv: string) {
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, VERCEL_ENV: vercelEnv, NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`next dev did not start:\n${out}`)), 120_000);
    const on = (b: Buffer) => { out += b.toString(); if (/Ready|ready on|started server/i.test(out)) { clearTimeout(t); resolve(); } };
    dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    dev.on('exit', (c) => { clearTimeout(t); reject(new Error(`next dev exited ${c}\n${out}`)); });
  });
  return dev;
}
const stop = async (dev: ChildProcess) => {
  const gone = new Promise((r) => dev.on('exit', r));
  try { process.kill(-dev.pid!, 'SIGTERM'); } catch { return; }
  await Promise.race([gone, new Promise((r) => setTimeout(r, 10_000))]);
  await new Promise((r) => setTimeout(r, 1500));
};

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const browser = await chromium.launch();
  const problems: string[] = [];
  let passed = 0, failed = 0;
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); passed++; console.log(`ok - ${name}`); }
    catch (e: any) { failed++; console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}`); }
  };

  async function open(width: number, url: string) {
    const phone = width < 600;
    const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
    await ctx.addInitScript(([k, v]: string[]) => localStorage.setItem(k, v), ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test'))]);
    const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route(`${SB}/**`, async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
      return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
    });
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }], superAdmin: true, access: 'full' } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: true, superAdmin: true } }));
    await ctx.route(`${BASE}/api/social/accounts**`, (r: any) => r.fulfill({ json: { accounts: [], configured: { tiktok: true, meta: true } } }));
    await ctx.route(`${BASE}/api/admin/meta**`, (r: any) => r.fulfill({ json: { connections: [], assets: [], businesses: [], configured: true } }));
    ctx.setDefaultTimeout(60_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => problems.push(`${url} ${width}: ${e.message}`));
    page.on('console', (m: any) => { if (/Content Security Policy|frame-ancestors|Permissions.Policy|Refused to/i.test(m.text())) problems.push(`${url} ${width}: ${m.text()}`); });
    const res = await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
    const h = res!.headers();
    assert.equal(h['x-frame-options'], 'SAMEORIGIN');
    assert.equal(h['x-content-type-options'], 'nosniff');
    assert.equal(h['content-security-policy'], "frame-ancestors 'self'");
    assert.equal(h['x-powered-by'], undefined);
    return { ctx, page };
  }
  const noSideScroll = async (p: any) => {
    const [sw, cw] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert.ok(sw <= cw + 1, `nothing sideways (${sw} > ${cw})`);
  };

  for (const env of ['production', 'preview']) {
    const dev = await start(env);
    process.on('exit', () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } });
    try {
      for (const width of [390, 1280]) {
        await step(`settings, ${env}, ${width}: the access-code card ${env === 'production' ? 'is not there' : 'is marked test-only'}`, async () => {
          const { ctx, page } = await open(width, '/settings');
          await page.getByText('מצב המערכת').waitFor({ timeout: 180_000 });
          if (env === 'production') {
            assert.equal(await page.getByText('קוד גישה').count(), 0);
          } else {
            await page.getByRole('heading', { name: 'קוד גישה (סביבת בדיקה בלבד)' }).waitFor();
          }
          await noSideScroll(page);
          await page.screenshot({ path: path.join(SHOTS, `settings-${env}-${width}.png`), fullPage: true });
          await ctx.close();
        });
      }
      if (env !== 'production') continue;
      for (const width of [390, 1280]) {
        await step(`integrations, ${width}: a planted reason in the address is never shown`, async () => {
          const { ctx, page } = await open(width, `/integrations?tiktok=error&reason=${encodeURIComponent(PLANTED)}`);
          await page.getByText('החיבור ל-TikTok לא הושלם. משהו השתבש בדרך. נסו שוב.').waitFor({ timeout: 180_000 });
          assert.equal(await page.getByText(PLANTED).count(), 0);
          await noSideScroll(page);
          await page.screenshot({ path: path.join(SHOTS, `integrations-error-${width}.png`), fullPage: true });
          await ctx.close();
        });
        await step(`admin connections, ${width}: the Meta error is our sentence`, async () => {
          const { ctx, page } = await open(width, `/admin?tab=connections&meta=error&reason=${encodeURIComponent(PLANTED)}`);
          await page.getByText('החיבור ל-Meta לא הושלם. משהו השתבש בדרך. נסו שוב.').waitFor({ timeout: 180_000 });
          assert.equal(await page.getByText(PLANTED).count(), 0);
          await noSideScroll(page);
          await page.screenshot({ path: path.join(SHOTS, `admin-meta-error-${width}.png`), fullPage: true });
          await ctx.close();
        });
      }
    } finally { await stop(dev); }
  }
  await step('no page error and no CSP / Permissions-Policy refusal in the console', async () => assert.deepEqual(problems, []));
  await browser.close();
  console.log(`\n${passed}/${passed + failed} passed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
