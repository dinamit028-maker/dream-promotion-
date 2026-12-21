/**
 * 2.146 QA — the hero's focus point in the dashboard's design editor (src/features/store/theme-fields.ts, key "focus"): the field is
 * there with its Hebrew label and three choices, nothing is chosen by default, a choice is saved in the draft (settings.focus) and
 * shown again after a reload; axe clean and no sideways scroll at 390 and 1280. In-memory Supabase (fake-supabase.ts). Starts
 * `next dev` on port 3264.   Run: npx -y tsx tests/e2e/store-hero-focus.e2e.ts   Screenshots: HERO_FOCUS_SHOTS=<dir>
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_HERO_FOCUS_PORT ?? 3264);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';
const SHOTS = process.env.HERO_FOCUS_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000003b1';
const OWNER = 'a0000000-0000-4000-8000-0000000003b1';
const STORE = 'c0000000-0000-4000-8000-0000000003b1';
const VER = 'd0000000-0000-4000-8000-0000000003b1';
const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

const SETTINGS = {
  kit: '', announcement: { enabled: true, text: 'משלוח חינם מעל 200 ₪', href: '' },
  sections: [
    { id: 'hero', type: 'hero', hidden: false, settings: { eyebrow: '', title: 'קליניקה לדוגמה', subtitle: 'טיפולי עור עדינים', primaryLabel: 'לכל הטיפולים', primaryHref: '/collections/all', secondaryLabel: '', secondaryHref: '', image: '' } },
    { id: 'steps', type: 'steps', hidden: false, settings: { title: 'איך זה עובד', items: [{ title: 'קובעים', text: 'בוחרים מועד' }, { title: 'מגיעים', text: 'לטיפול' }, { title: 'נהנים', text: 'מהתוצאה' }] } },
    { id: 'contact', type: 'contact', hidden: false, settings: { title: 'נדבר?', text: 'כתבו לנו' } },
  ],
};

function seed(languages: string[]): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '', legal_name: '', street: '', house_no: '', city: '', zip: '' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'קליניקה לדוגמה', status: 'draft', template: 'kit', lang: 'he', slug: 'clinic-demo', email: 'shop@example.test', description: '',
      languages, translations: {}, created_at: '2026-01-01T00:00:00Z' }],
    store_theme_versions: [{ id: VER, store_id: STORE, business_id: BIZ, version: 1, status: 'draft', template: 'kit', settings: JSON.parse(JSON.stringify(SETTINGS)), note: '',
      created_at: '2026-01-01T00:00:00Z', published_at: null }],
    store_pages: [], store_menus: [{ store_id: STORE, kind: 'main', items: [] }, { store_id: STORE, kind: 'footer', items: [] }],
    catalog_collections: [], catalog_collection_items: [], catalog_items: [], store_domains: [], catalog_variants: [], catalog_options: [], catalog_media: [],
    employees: [], leads: [], sales: [], documents: [], content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [],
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

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const axeFile = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axeFile, 'axe-core is missing — run `npm install`');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean }[] = [];
  const errors: string[] = [];
  let fake = new FakeSupabase(seed([]), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const frameLoads: string[] = [];
  let browser: any;
  const stop = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stop);
  const reset = (languages: string[]) => { fake = new FakeSupabase(seed(languages), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' }); frameLoads.length = 0; };
  const draft = () => (fake.tables.store_theme_versions ?? []).find((v: any) => v.status === 'draft')!.settings;
  const until = async (p: any, ok: () => boolean, what: string) => { for (let i = 0; i < 100 && !ok(); i++) await p.waitForTimeout(100); assert.ok(ok(), what); };
  try {
    await waitForServer(dev);
    browser = await chromium.launch();

    async function open(viewport: { width: number; height: number }, url: string, ready: RegExp) {
      const phone = viewport.width < 600;
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      await ctx.addInitScript(([k, v, t]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); localStorage.setItem('dp-theme', t); },
        ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test')), 'light']);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route(`${SB}/**`, async (route: any) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }], superAdmin: false, access: 'full' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
      await ctx.route(`${BASE}/api/ai`, (r: any) => r.fulfill({ json: { available: false } }));
      await ctx.route(`${BASE}/api/store/preview-token`, (r: any) => r.fulfill({ json: { url: `https://storefront.test/?preview=${STORE}.2000000000.sig`, expires: 2_000_000_000,
        token: `${STORE}.2000000000.sig`, base: 'https://storefront.test' } }));
      // the store's page in the frame: what EditBridge sends — "ready" with its path (/en/… in English), a title typed in place
      await ctx.route('https://storefront.test/**', (r: any) => {
        frameLoads.push(r.request().url());
        return r.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html dir="rtl" lang="he"><head><title>האתר</title></head><body><main>
          <button id="title">הכותרת</button>
          <script>
            const send = (m) => parent.postMessage(m, ${JSON.stringify(BASE)});
            const en = location.pathname.startsWith('/en');
            send({ type: 'ready', path: location.pathname });
            document.getElementById('title').onclick = () => send({ type: 'text', section: 'hero', field: 'title', value: en ? 'Demo clinic, edited on the page' : 'כותרת שנערכה באתר' });
          </script></main></body></html>` });
      });
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      page.on('pageerror', (e: Error) => errors.push(`${viewport.width}: ${e.message}`));
      page.on('dialog', (d: any) => d.accept());
      await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
      await page.getByText(ready).first().waitFor({ timeout: 180_000 });
      await page.waitForTimeout(500);
      return { ctx, page };
    }
    const step = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
      catch (e: any) { results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}`); }
    };
    const noSideScroll = async (p: any, what: string) => {
      const [sw, cw] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sw <= cw + 1, `${what}: nothing sideways (${sw} > ${cw})`);
    };
    const axe = async (p: any, name: string) => {
      await p.mouse.move(2, 2); await p.waitForTimeout(150);
      await p.evaluate(axeSrc);
      const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')))`);
      assert.equal(v.length, 0, `axe ${name}: ${v.join('; ')}`);
    };
    const shot = (p: any, name: string) => p.screenshot({ path: path.join(SHOTS, name), fullPage: true });
    const noTabs = async (p: any) => {
      assert.equal(await p.getByRole('tablist').count(), 0, 'no language tabs');
      assert.equal(await p.getByText('מה שלא תורגם מוצג באתר').count(), 0, 'no translation notice');
      assert.equal(await p.getByRole('group', { name: 'שפת האתר בחלון' }).count(), 0, 'no language picker');
    };
    const CLASSIC = /^עמוד הבית$/;
    for (const [vp, tag] of [[DESK, '1280'], [PHONE, '390']] as const) {
      reset([]);
      const w = await open(vp, '/store/design', CLASSIC);
      const p = w.page;
      await step(`${tag}: the hero's "focus" field — its label, three choices, none chosen by default; no sideways scroll; axe clean`, async () => {
        const field = p.getByLabel(/נקודת מיקוד/);
        await field.first().waitFor();
        const body: string = await p.locator('main').innerText();
        assert.match(body, /נקודת מיקוד — איזה צד של התמונה נשאר כשהיא נחתכת/);
        const opts: string[] = await field.first().evaluate((el: HTMLElement) => el.tagName === 'SELECT'
          ? Array.from((el as HTMLSelectElement).options).map((o) => o.text.trim()) : []);
        if (opts.length) for (const t of ['שמאל', 'מרכז', 'ימין']) assert.ok(opts.includes(t), `${t} in ${opts.join('|')}`);
        else for (const t of ['שמאל', 'מרכז', 'ימין']) assert.ok(await p.getByText(t, { exact: true }).count() >= 1, t);
        assert.equal('focus' in (draft().sections.find((s: any) => s.id === 'hero').settings), false, 'not chosen, not written');
        await noSideScroll(p, `hero focus ${tag}`);
        await axe(p, `hero focus ${tag}`);
        await shot(p, `hero-focus-editor-${tag}.png`);
      });
      if (tag === '1280') await step('a choice is saved in the draft as settings.focus and shown again after a reload', async () => {
        const field = p.getByLabel(/נקודת מיקוד/).first();
        if (await field.evaluate((el: HTMLElement) => el.tagName === 'SELECT')) await field.selectOption({ label: 'שמאל' });
        else await p.getByText('שמאל', { exact: true }).first().click();
        await p.getByRole('button', { name: 'שמירת טיוטה' }).click();
        await p.getByText('הטיוטה נשמרה').waitFor();
        assert.equal(draft().sections.find((s: any) => s.id === 'hero').settings.focus, 'left');
        await p.reload({ waitUntil: 'domcontentloaded' });
        await p.getByText(CLASSIC).first().waitFor({ timeout: 120_000 });
        const again = p.getByLabel(/נקודת מיקוד/).first();
        await again.waitFor();
        if (await again.evaluate((el: HTMLElement) => el.tagName === 'SELECT')) assert.equal(await again.inputValue(), 'left');
        await shot(p, 'hero-focus-editor-saved-1280.png');
      });
      await w.ctx.close();
    }
  } catch (e: any) {
    results.push({ name: 'harness', ok: false }); console.log(`not ok - harness\n${e.stack ?? e.message}`);
  } finally {
    if (browser) await browser.close();
    stop();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (errors.length) console.log(`page errors:\n${[...new Set(errors)].join('\n')}`);
  process.exit(failed.length || errors.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
