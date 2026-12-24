/**
 * 2.156.0 — two-step sign-in (TOTP) in a real browser (Chromium via Playwright), phone (390) and computer (1280), against the
 * in-memory Supabase of fake-supabase.ts. The fake has no MFA, so this file stands in for Supabase Auth's factor endpoints
 * (/auth/v1/factors…) and issues sessions that carry the `aal` claim. All data fictitious (example.test).
 *   settings: enroll → QR + secret → a wrong code (Hebrew) → the right one → on; an abandoned factor is removed first;
 *   cancel; removal with a code.
 *   sign-in with a factor: the code screen before the app; also on reload / a deep link with an aal1 session; sign out from it.
 *   a new password after a reset link when the account has a factor (insufficient_aal → the code → the password).
 *   the nudge: a super admin without a factor (/dashboard, /admin) — not an owner, not with a factor, not on other screens.
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/mfa.e2e.ts   (starts `next dev` on port 3311; MFA_SHOTS=<dir>)
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MFA_PORT ?? 3311);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.MFA_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.156.0');
const BIZ = 'b0000000-0000-4000-8000-000000000311';
const OWNER = 'a0000000-0000-4000-8000-000000000311';
const EMAIL = 'owner@example.test';
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const GOOD = '123456';
const WRONG_HE = 'הקוד שגוי. הקלידו את הקוד שמופיע עכשיו באפליקציה ונסו שוב.';
const NUDGE = 'מומלץ מאוד להפעיל אימות דו-שלבי';

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [], employees: [], leads: [], sales: [], documents: [], content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [],
  };
}

interface Factor { id: string; factor_type: 'totp'; status: 'verified' | 'unverified'; friendly_name: string; created_at: string; updated_at: string }
const factor = (id: string, status: Factor['status']): Factor => ({ id, factor_type: 'totp', status, friendly_name: id, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' });
function makeSession(aal: 'aal1' | 'aal2', factors: Factor[]) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600 * 12;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: OWNER, email: EMAIL, role: 'authenticated', aud: 'authenticated', aal, exp })}.sig`,
    refresh_token: `refresh-${aal}`, token_type: 'bearer', expires_in: 3600 * 12, expires_at: exp,
    user: { id: OWNER, aud: 'authenticated', role: 'authenticated', email: EMAIL, app_metadata: {}, user_metadata: {}, factors, created_at: '2026-01-01T00:00:00Z' } };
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

    interface Opts { factors?: Factor[]; signedIn?: 'aal1' | 'aal2' | null; superAdmin?: boolean; usedBefore?: boolean }
    async function open(width: number, o: Opts = {}) {
      const phone = width < 600;
      const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      const state = { factors: [...(o.factors ?? [])], calls: [] as string[], appData: 0, reads: [] as string[] };
      if (o.signedIn) await ctx.addInitScript(([k, v]: string[]) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } },
        ['sb-sb-auth-token', JSON.stringify(makeSession(o.signedIn, state.factors))]);
      // a device that was signed in before: the app's saved state (the wizard already done)
      if (o.usedBefore) await ctx.addInitScript(() => { if (!localStorage.getItem('dream-promotion')) localStorage.setItem('dream-promotion', JSON.stringify({ state: { onboarded: true }, version: 2 })); });
      const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: EMAIL });
      await ctx.route('http://sb.test/**', async (route: any) => {
        const req = route.request(); const url = new URL(req.url()); const method = req.method();
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const json = (status: number, body: unknown) => route.fulfill({ status, headers: cors, json: body });
        const p = url.pathname;
        if (!p.startsWith('/auth/v1/')) {
          if (p.startsWith('/rest/')) { state.appData++; state.reads.push(`${method} ${p}`); }
          const r = fake.handle(method, req.url(), await req.allHeaders(), req.postData());
          return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
        }
        state.calls.push(`${method} ${p}`);
        const auth = (await req.allHeaders()).authorization ?? '';
        let aal = 'aal1';
        try { aal = JSON.parse(Buffer.from(auth.split('.')[1], 'base64url').toString()).aal ?? 'aal1'; } catch { /* the anon key */ }
        if (p === '/auth/v1/token') return json(200, makeSession('aal1', state.factors));
        if (p === '/auth/v1/user' && method === 'PUT') {
          const body = JSON.parse(req.postData() || '{}');
          if (body.password && aal !== 'aal2' && state.factors.some((f) => f.status === 'verified'))
            return json(401, { code: 'insufficient_aal', error_code: 'insufficient_aal', msg: 'AAL2 session is required to update email or password when MFA is enabled.' });
          return json(200, makeSession(aal as any, state.factors).user);
        }
        if (p === '/auth/v1/user') return json(200, makeSession('aal1', state.factors).user);
        if (p === '/auth/v1/logout') return route.fulfill({ status: 204, headers: cors });
        if (p === '/auth/v1/factors' && method === 'POST') {
          const f = factor(`factor-${state.factors.length + 1}-new`, 'unverified'); state.factors.push(f);
          return json(200, { id: f.id, type: 'totp', friendly_name: f.friendly_name, totp: { qr_code: '<svg/>', secret: SECRET, uri: `otpauth://totp/Dream:${EMAIL}?secret=${SECRET}&issuer=Dream` } });
        }
        const m = p.match(/^\/auth\/v1\/factors\/([^/]+)(\/challenge|\/verify)?$/);
        if (m) {
          const f = state.factors.find((x) => x.id === m[1]);
          if (!f) return json(404, { code: 'mfa_factor_not_found', error_code: 'mfa_factor_not_found', msg: 'Factor not found' });
          if (m[2] === '/challenge') return json(200, { id: 'challenge-1', type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 });
          if (m[2] === '/verify') {
            if (JSON.parse(req.postData() || '{}').code !== GOOD) return json(422, { code: 'mfa_verification_failed', error_code: 'mfa_verification_failed', msg: 'Invalid TOTP code entered' });
            f.status = 'verified';
            return json(200, makeSession('aal2', state.factors));
          }
          if (method === 'DELETE') {
            if (f.status === 'verified' && aal !== 'aal2') return json(422, { code: 'insufficient_aal', msg: 'AAL2 required to unenroll verified factor' });
            state.factors = state.factors.filter((x) => x.id !== f.id); return json(200, { id: m[1] });
          }
        }
        return json(200, {});
      });
      const superAdmin = o.superAdmin ?? false;
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }], superAdmin, access: 'full' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: superAdmin, superAdmin } }));
      await ctx.route(`${BASE}/api/social/accounts**`, (r: any) => r.fulfill({ json: { accounts: [], configured: { tiktok: true, meta: true } } }));
      await ctx.route(`${BASE}/api/admin/businesses**`, (r: any) => r.fulfill({ json: { businesses: [] } }));
      ctx.setDefaultTimeout(60_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      const errors: string[] = [];
      page.on('pageerror', (e: Error) => errors.push(e.message));
      return { ctx, page, state, errors };
    }
    const fits = async (p: any) => {
      const [sw, cw] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sw <= cw + 1, `nothing sideways (${sw} > ${cw})`);
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(500); await fits(p); await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true }); };
    /** no app menu on the screen (the code screen stands alone) */
    const noApp = async (p: any) => {
      assert.equal(await p.locator('a[href="/leads"]').count(), 0, 'no app menu');
      assert.equal(await p.locator('a[href="/settings"]').count(), 0, 'no app menu');
    };
    const step = async (name: string, width: number, o: Opts, fn: (x: Awaited<ReturnType<typeof open>>) => Promise<void>) => {
      const x = await open(width, o);
      try { await fn(x); assert.deepEqual(x.errors, []); passed++; console.log(`ok - ${width}: ${name}`); }
      catch (e: any) {
        failed++; console.log(`not ok - ${width}: ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}\n  auth calls: ${x.state.calls.slice(-10).join(' · ')}`);
        await x.page.screenshot({ path: path.join(process.env.MFA_FAIL_SHOTS ?? path.join(__dirname, 'shots'), `mfa-fail-${failed}.png`) }).catch(() => null);
      }
      await x.ctx.close();
    };

    for (const width of [390, 1280]) {
      const size = width < 600 ? 'phone' : 'desktop';

      await step('turning it on: QR and secret, a wrong code is told in Hebrew, the right one turns it on; then removed with a code', width, { signedIn: 'aal1' }, async ({ page, state }) => {
        await page.goto(`${BASE}/settings`);
        await page.getByRole('heading', { name: 'אבטחת החשבון' }).waitFor({ timeout: 180_000 });
        await page.getByText('אימות דו-שלבי כבוי').waitFor();
        await page.locator('#account-security').scrollIntoViewIfNeeded();
        await shot(page, `mfa-settings-off-${size}`);
        await page.getByRole('button', { name: 'הפעלת אימות דו-שלבי' }).click();
        const qr = page.getByRole('img', { name: 'קוד QR לסריקה באפליקציית האימות' });
        await qr.waitFor();
        assert.match(await qr.getAttribute('src'), /^data:image\/png;base64,/);
        assert.ok(await qr.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), 'the QR image is drawn');
        const code = page.locator('code');
        assert.equal((await code.innerText()).replace(/\s+/g, ''), SECRET);
        assert.equal(await code.getAttribute('dir'), 'ltr');
        // the groups of four are visibly apart (and a group never breaks in the middle)
        const boxes: { x: number; r: number; y: number; h: number }[] = await code.locator('span').evaluateAll((all: Element[]) => all.map((e) => { const b = e.getBoundingClientRect(); return { x: b.x, r: b.right, y: b.y, h: b.height }; }));
        assert.equal(boxes.length, SECRET.length / 4);
        const gaps = boxes.slice(1).map((b, i) => (Math.abs(b.y - boxes[i].y) < 2 ? b.x - boxes[i].r : null)).filter((g): g is number => g !== null);
        assert.ok(gaps.every((g) => g >= 3), `space between the groups on a line (gaps in px: ${gaps.map((g) => g.toFixed(1)).join(', ')})`);
        assert.ok(boxes.every((b) => b.h < 30), 'a group stays on one line');
        const confirm = page.getByRole('button', { name: 'אישור והפעלה' });
        assert.ok(await confirm.isDisabled(), 'no code yet');
        await page.getByLabel('הקוד מהאפליקציה').fill('000000');
        await confirm.click();
        await page.getByRole('alert').filter({ hasText: WRONG_HE }).waitFor();
        assert.equal(await page.getByLabel('הקוד מהאפליקציה').inputValue(), '', 'the wrong code is cleared');
        await shot(page, `mfa-enroll-wrong-code-${size}`);
        await page.getByLabel('הקוד מהאפליקציה').fill(GOOD);
        await confirm.click();
        await page.getByText('האימות הדו-שלבי פעיל. בכניסה הבאה נבקש גם קוד מהאפליקציה.').waitFor();
        await page.getByText('אימות דו-שלבי פעיל', { exact: true }).waitFor();
        assert.equal(state.factors.filter((f) => f.status === 'verified').length, 1);
        assert.equal(await page.locator('code').count(), 0, 'the secret is gone from the screen');
        await shot(page, `mfa-settings-on-${size}`);
        await page.getByRole('button', { name: 'הסרת האימות הדו-שלבי' }).click();
        await page.getByLabel('הקוד מהאפליקציה').fill('999999');
        await page.getByRole('button', { name: 'הסרה', exact: true }).click();
        await page.getByRole('alert').filter({ hasText: WRONG_HE }).waitFor();
        assert.equal(state.factors.length, 1, 'still on');
        await page.getByLabel('הקוד מהאפליקציה').fill(GOOD);
        await page.getByRole('button', { name: 'הסרה', exact: true }).click();
        await page.getByText('האימות הדו-שלבי הוסר.', { exact: false }).waitFor();
        await page.getByText('אימות דו-שלבי כבוי').waitFor();
        assert.equal(state.factors.length, 0);
      });

      await step('an abandoned enrolment is removed before a new one; "ביטול" removes the new one', width, { signedIn: 'aal1', factors: [factor('old-pending', 'unverified')] }, async ({ page, state }) => {
        await page.goto(`${BASE}/settings`);
        await page.getByRole('button', { name: 'הפעלת אימות דו-שלבי' }).click({ timeout: 180_000 });
        await page.locator('code').waitFor();
        assert.deepEqual(state.factors.map((f) => f.id), ['factor-1-new']);
        await page.getByRole('button', { name: 'ביטול', exact: true }).click();
        await page.getByRole('button', { name: 'הפעלת אימות דו-שלבי' }).waitFor();
        for (let i = 0; i < 50 && state.factors.length; i++) await page.waitForTimeout(100);
        assert.equal(state.factors.length, 0);
      });

      await step('sign-in with a factor: the code screen before the app; a wrong code; the right one enters', width, { factors: [factor('f1', 'verified')] }, async ({ page, state }) => {
        await page.goto(`${BASE}/auth`);
        await page.locator('input[type=email]').fill(EMAIL);
        await page.locator('input[type=password]').fill('Synthetic2026');
        await page.getByRole('button', { name: 'כניסה', exact: true }).click();
        await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor();
        await page.waitForTimeout(1500);
        assert.equal(new URL(page.url()).pathname, '/auth', 'did not go into the app');
        assert.equal(state.appData, 0, 'no app data was read before the code');
        await noApp(page);
        const input = page.getByLabel('קוד מהאפליקציה');
        assert.equal(await input.getAttribute('dir'), 'ltr');
        await shot(page, `mfa-signin-code-${size}`);
        await input.fill('000000');
        await input.press('Enter');
        await page.getByRole('alert').filter({ hasText: WRONG_HE }).waitFor();
        await shot(page, `mfa-signin-wrong-code-${size}`);
        assert.equal(new URL(page.url()).pathname, '/auth');
        await input.fill('١٢٣ ٤٥٦');   // an Arabic-digit keyboard
        assert.equal(await input.inputValue(), GOOD);
        await page.getByRole('button', { name: 'אישור וכניסה' }).click();
        await page.waitForURL('**/dashboard');
        await page.locator('a[href="/leads"]').first().waitFor({ state: 'attached', timeout: 180_000 });
      });

      await step('a device with nothing saved, an aal1 session: the code screen stays (no jump to the onboarding wizard)', width, { signedIn: 'aal1', factors: [factor('f1', 'verified')] }, async ({ page }) => {
        await page.goto(`${BASE}/settings`);
        await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor({ timeout: 180_000 });
        await page.waitForTimeout(8000);
        await page.screenshot({ path: path.join(SHOTS, `mfa-reload-new-device-${size}.png`), fullPage: true });
        assert.equal(new URL(page.url()).pathname, '/settings', 'left the code screen without a code');
        await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor({ timeout: 2000 });
      });

      await step('a reload / a deep link with a session that did not enter the code: the code screen only; then the screen asked for', width, { signedIn: 'aal1', factors: [factor('f1', 'verified')], usedBefore: true }, async ({ page, state }) => {
        for (const url of ['/leads', '/finance', '/settings']) {
          await page.goto(`${BASE}${url}`);
          await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor({ timeout: 180_000 });
          await page.waitForTimeout(2500);
          assert.equal(new URL(page.url()).pathname, url);
          await noApp(page);
        }
        assert.deepEqual([...new Set(state.reads)], [], 'nothing is read before the code (the menu checks wait too)');
        await shot(page, `mfa-reload-code-${size}`);
        await page.getByLabel('קוד מהאפליקציה').fill(GOOD);
        await page.getByRole('button', { name: 'אישור וכניסה' }).click();
        await page.getByRole('heading', { name: 'אבטחת החשבון' }).waitFor({ timeout: 180_000 });
        assert.equal(new URL(page.url()).pathname, '/settings');
        await page.reload();
        await page.getByRole('heading', { name: 'אבטחת החשבון' }).waitFor({ timeout: 180_000 });
        assert.equal(await page.getByRole('heading', { name: 'אימות דו-שלבי', exact: true }).count(), 0, 'an aal2 session is not asked again');
      });

      await step('the onboarding wizard opened directly with an aal1 session: the code screen first, then the wizard', width, { signedIn: 'aal1', factors: [factor('f1', 'verified')] }, async ({ page, state }) => {
        await page.goto(`${BASE}/onboarding`);
        await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor({ timeout: 180_000 });
        await page.waitForTimeout(3000);
        assert.equal(await page.getByText('ספרו לנו על העסק').count(), 0, 'no wizard before the code');
        assert.equal(state.appData, 0);
        await page.getByLabel('קוד מהאפליקציה').fill(GOOD);
        await page.getByRole('button', { name: 'אישור וכניסה' }).click();
        await page.getByText('ספרו לנו על העסק').waitFor();
      });

      await step('the repro: password, no code, then the app opened again — the code screen, never the wizard', width, { factors: [factor('f1', 'verified')] }, async ({ page }) => {
        await page.goto(`${BASE}/auth`);
        await page.locator('input[type=email]').fill(EMAIL);
        await page.locator('input[type=password]').fill('Synthetic2026');
        await page.getByRole('button', { name: 'כניסה', exact: true }).click();
        await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor();
        for (const url of ['/dashboard', '/settings', '/finance']) {
          await page.goto(`${BASE}${url}`);
          await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor({ timeout: 180_000 });
          await page.waitForTimeout(6000);
          assert.equal(new URL(page.url()).pathname, url);
          await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor({ timeout: 2000 });
        }
      });

      await step('/auth with a restored aal1 session shows the code screen; "יציאה מהחשבון" goes back to sign-in', width, { signedIn: 'aal1', factors: [factor('f1', 'verified')] }, async ({ page, state }) => {
        await page.goto(`${BASE}/auth`);
        await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor({ timeout: 180_000 });
        assert.equal(new URL(page.url()).pathname, '/auth');
        await page.getByRole('button', { name: 'יציאה מהחשבון' }).click();
        await page.locator('input[type=password]').waitFor();
        assert.ok(state.calls.some((c) => c.endsWith('/auth/v1/logout')), 'signed out on the server');
        assert.equal(await page.evaluate(() => localStorage.getItem('sb-sb-auth-token')), null);
      });

      await step('a reset link on an account with a factor: the code first, then the new password is saved', width, { factors: [factor('f1', 'verified')] }, async ({ page, state }) => {
        const s = makeSession('aal1', state.factors);
        await page.goto(`${BASE}/auth#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&token_type=bearer&type=recovery`);
        await page.getByRole('heading', { name: 'בחירת סיסמה חדשה' }).waitFor({ timeout: 180_000 });
        const fill = async () => {
          await page.locator('input[type=password]').nth(0).fill('Synthetic2026');
          await page.locator('input[type=password]').nth(1).fill('Synthetic2026');
          await page.getByRole('button', { name: 'שמירת הסיסמה' }).click();
        };
        await fill();
        await page.getByRole('heading', { name: 'אימות דו-שלבי' }).waitFor();
        await page.getByLabel('קוד מהאפליקציה').fill(GOOD);
        await page.getByRole('button', { name: 'אישור וכניסה' }).click();
        await page.getByText('הקוד אושר. עכשיו אפשר לשמור את הסיסמה החדשה.').waitFor();
        await fill();
        await page.getByText('הסיסמה עודכנה.', { exact: false }).waitFor();
      });

      await step('the nudge: a super admin without a factor — the home screen and /admin, not the settings', width, { signedIn: 'aal1', superAdmin: true }, async ({ page }) => {
        await page.goto(`${BASE}/dashboard`);
        const nudge = page.getByRole('status').filter({ hasText: NUDGE });
        await nudge.waitFor({ timeout: 180_000 });
        await shot(page, `mfa-nudge-${size}`);
        await page.goto(`${BASE}/admin`);
        await nudge.waitFor({ timeout: 180_000 });
        await nudge.getByRole('link', { name: 'להפעלה עכשיו' }).click();
        await page.getByRole('heading', { name: 'אבטחת החשבון' }).waitFor({ timeout: 180_000 });
        assert.equal(new URL(page.url()).pathname, '/settings');
        assert.equal(await nudge.count(), 0);
      });

      for (const [name, o] of [
        ['no nudge for a normal owner', { signedIn: 'aal1', superAdmin: false }],
        ['no nudge for a super admin who has a factor', { signedIn: 'aal2', superAdmin: true, factors: [factor('f1', 'verified')] }],
      ] as [string, Opts][]) {
        await step(name, width, o, async ({ page, state }) => {
          await page.goto(`${BASE}/dashboard`);
          await page.locator('a[href="/leads"]').first().waitFor({ state: 'attached', timeout: 180_000 });
          for (let i = 0; i < 40 && !state.appData; i++) await page.waitForTimeout(100);
          await page.waitForTimeout(3000);
          assert.equal(await page.getByText(NUDGE, { exact: false }).count(), 0);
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
