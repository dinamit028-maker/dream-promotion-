/**
 * The password rule in the sign-in form (/auth), phone (390) and computer (1280): the rule under the field before sending; a
 * weak password is refused in Hebrew and nothing is sent; a good one is sent; a leaked one (the service's refusal) is told in
 * Hebrew; signing in with an old short password is still sent; choosing a new password after a reset link follows the rule.
 * The sign-in service is a stand-in (http://sb.test). Synthetic data only.
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/auth-password.e2e.ts   (starts `next dev` on port 3262)
 * Screenshots: docs/screenshots/<version of package.json>/
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { session } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_AUTH_PORT ?? 3262);
const BASE = `http://localhost:${PORT}`;
const SHOTS = path.join(ROOT, 'docs/screenshots', JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
const RULE = '8 תווים לפחות, אותיות וגם מספרים';
const USER = 'a0000000-0000-4000-8000-0000000000f1';

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: 'ignore', detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  let browser: any; let failed = 0;
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  try {
    for (let i = 0; ; i++) { if (await fetch(`${BASE}/auth`).then((r) => r.ok, () => false)) break; assert.ok(i < 180, 'server did not start'); await new Promise((r) => setTimeout(r, 1000)); }
    browser = await chromium.launch();
    for (const [size, viewport] of Object.entries({ phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 900 } })) {
      const step = async (name: string, fn: (page: any, sent: { method: string; path: string; body: any }[], refuse: { weak: boolean }) => Promise<void>) => {
        const context = await browser.newContext({ viewport, locale: 'he-IL' });
        const sent: { method: string; path: string; body: any }[] = []; const refuse = { weak: false };
        try {
          await context.route('http://sb.test/**', async (r: any) => {
            const q = r.request(); const url = new URL(q.url());
            if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
            const json = (status: number, body: unknown) => r.fulfill({ status, headers: cors, json: body });
            if (url.pathname.startsWith('/auth/v1/')) {
              const body = q.postData() ? JSON.parse(q.postData()) : null;
              sent.push({ method: q.method(), path: url.pathname, body });
              if (refuse.weak) return json(422, { code: 'weak_password', msg: 'Password is known to be weak and easy to guess, please choose a different one.' });
              if (url.pathname === '/auth/v1/signup') return json(200, { id: USER, email: body.email, aud: 'authenticated' });
              if (url.pathname === '/auth/v1/token') return json(400, { code: 'invalid_credentials', msg: 'Invalid login credentials' });
              if (url.pathname === '/auth/v1/user') return json(200, session(USER, 'qa@example.test').user);
              return json(200, {});
            }
            return json(200, []);
          });
          const page = await context.newPage(); page.setDefaultTimeout(60_000);
          await fn(page, sent, refuse);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'no horizontal scroll');
          console.log(`ok - ${size}: ${name}`);
        } catch (e: any) { failed++; console.log(`not ok - ${size}: ${name}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}`); }
        await context.close();
      };

      await step('sign-up: the rule is shown; weak passwords are not sent; a good one is', async (page, sent) => {
        await page.goto(`${BASE}/auth?mode=up`);
        const field = page.locator('input[type=password]');
        await page.getByText(RULE, { exact: true }).waitFor();
        assert.equal(await field.getAttribute('aria-describedby'), 'password-rule');
        await page.locator('input[type=email]').fill('qa@example.test');
        await page.screenshot({ path: path.join(SHOTS, `signup-rule-${size}.png`), fullPage: true });
        for (const [weak, message] of [['abc12', 'סיסמה של 8 תווים לפחות.'], ['abcdefghij', 'אותיות וגם מספרים'], ['1234567890', 'אותיות וגם מספרים']]) {
          await field.fill(weak);
          await page.getByRole('button', { name: 'יצירת חשבון' }).click();
          await page.locator('p.text-\\(--danger\\)', { hasText: message }).waitFor();
        }
        assert.equal(sent.filter((s) => s.path === '/auth/v1/signup').length, 0, 'nothing sent');
        await page.screenshot({ path: path.join(SHOTS, `signup-weak-${size}.png`), fullPage: true });
        await field.fill('Synthetic2026');
        await field.press('Enter');
        await page.getByText('שלחנו מייל לאישור הכתובת', { exact: false }).waitFor();
        assert.equal(sent.filter((s) => s.path === '/auth/v1/signup').length, 1);
      });

      await step('sign-up: a leaked password refused by the service is told in Hebrew', async (page, _sent, refuse) => {
        await page.goto(`${BASE}/auth?mode=up`);
        refuse.weak = true;
        await page.locator('input[type=email]').fill('qa@example.test');
        await page.locator('input[type=password]').fill('Password123');
        await page.getByRole('button', { name: 'יצירת חשבון' }).click();
        await page.getByText('הסיסמה הזו מופיעה ברשימות של סיסמאות שדלפו', { exact: false }).waitFor();
      });

      await step('sign-in: an old short password is still sent, and no rule is shown', async (page, sent) => {
        await page.goto(`${BASE}/auth`);
        await page.locator('input[type=email]').fill('qa@example.test');
        await page.locator('input[type=password]').fill('123456');
        assert.equal(await page.getByText(RULE, { exact: true }).count(), 0);
        await page.getByRole('button', { name: 'כניסה', exact: true }).click();
        await page.getByText('האימייל או הסיסמה שגויים.').waitFor();
        assert.equal(sent.filter((s) => s.path === '/auth/v1/token').length, 1);
      });

      await step('a reset link: the new password follows the rule', async (page, sent) => {
        const s = session(USER, 'qa@example.test') as any;
        await page.goto(`${BASE}/auth#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`);
        await page.getByRole('heading', { name: 'בחירת סיסמה חדשה' }).waitFor();
        await page.getByText(RULE, { exact: true }).waitFor();
        const [a, b] = [page.locator('input[type=password]').nth(0), page.locator('input[type=password]').nth(1)];
        const save = page.getByRole('button', { name: 'שמירת הסיסמה' });
        await a.fill('abc12'); await b.fill('abc12'); await save.click();
        await page.getByText('סיסמה של 8 תווים לפחות.').waitFor();
        await a.fill('Synthetic2026'); await b.fill('Synthetic2027'); await save.click();
        await page.getByText('שתי הסיסמאות לא זהות.').waitFor();
        assert.equal(sent.filter((x) => x.method === 'PUT').length, 0, 'nothing sent');
        await page.screenshot({ path: path.join(SHOTS, `newpass-rule-${size}.png`), fullPage: true });
        await b.fill('Synthetic2026'); await save.click();
        for (let i = 0; i < 100 && !sent.some((x) => x.method === 'PUT'); i++) await page.waitForTimeout(100);
        assert.equal(sent.find((x) => x.method === 'PUT')?.body?.password, 'Synthetic2026');
      });
    }
  } finally {
    await browser?.close();
    try { process.kill(-dev.pid!); } catch { /* already gone */ }
  }
  console.log(failed ? `${failed} failed` : 'all passed');
  process.exit(failed ? 1 : 0);
}
main();
