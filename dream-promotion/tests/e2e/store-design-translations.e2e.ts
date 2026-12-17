/**
 * 2.138 — the design's texts in the site's other languages (settings.i18n of the theme), in Chromium against the in-memory
 * Supabase of fake-supabase.ts and a mocked storefront frame (https://storefront.test — what EditBridge sends, as in
 * commerce.e2e.ts):
 *   1. a store WITHOUT other languages: the classic design editor and "עריכה על האתר" — no tabs, no language picker, and a save
 *      writes no i18n (screenshots nolang-design-*.png / nolang-visual-*.png for a before / after compare);
 *   2. a store WITH en + ar: the classic editor — a section's English title, a list's rows (a row removed: the others' words move
 *      with their rows), the announcement; saved as settings.i18n; the visual editor — the language picker opens the frame on
 *      /en, a title typed on the page there is its English translation (the Hebrew untouched), Hebrew again — as before;
 *   3. screenshots (390 / 1280) and axe of both editors with the tabs.
 * All fictitious data (example.test). Needs no env; starts `next dev` on port 3263.
 * Run: npx -y tsx tests/e2e/store-design-translations.e2e.ts   Screenshots: TR_SHOTS=<dir> (default tests/e2e/shots)
 * Before / after a change of the no-language screens: NOLANG_ONLY=1 TR_SHOTS=<dir> (only part 1's screenshots).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_DESIGN_TR_PORT ?? 3263);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';
const SHOTS = process.env.TR_SHOTS ?? path.join(__dirname, 'shots');
const NOLANG_ONLY = process.env.NOLANG_ONLY === '1';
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

/** a tap on the editor's frame where the person sees it (commerce.e2e.ts tapFrame — the frame is scaled) */
async function tapFrame(page: any, sel: string) {
  const f = page.locator('iframe[title^="האתר"]');
  const el = page.frameLocator('iframe[title^="האתר"]').locator(sel);
  await el.waitFor();
  const k = Number(await f.getAttribute('data-scale')) || 1;
  const point = async () => {
    const fb = (await f.boundingBox())!;
    const b = await el.evaluate((e: Element) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    return { x: fb.x + b.x * k, y: fb.y + b.y * k };
  };
  let p = await point();
  await f.evaluate((frameEl: Element, dy: number) => {
    let n: Element | null = frameEl.parentElement;
    while (n && !(n.scrollHeight > n.clientHeight && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement;
    const t = n ?? document.scrollingElement!;
    t.scrollTo({ top: t.scrollTop + dy, behavior: 'instant' });
  }, p.y - 160);
  p = await point();
  await page.mouse.click(p.x, p.y);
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
    const VISUAL = /^עריכה על האתר$/;

    // ============================ 1. a store without other languages ============================
    reset([]);
    for (const [vp, tag] of [[PHONE, '390'], [DESK, '1280']] as const) {
      {
        const w = await open(vp, '/store/design', CLASSIC);
        await step(`no languages: the design editor ${tag} — no tabs, no side scroll`, async () => {
          await noTabs(w.page);
          await noSideScroll(w.page, `design ${tag}`);
          await shot(w.page, `nolang-design-${tag}.png`);
        });
        await w.ctx.close();
      }
      {
        const w = await open(vp, '/store/design?visual=1', VISUAL);
        await step(`no languages: "עריכה על האתר" ${tag} — no picker, no tabs, the frame on the home page`, async () => {
          await w.page.frameLocator('iframe[title^="האתר"]').locator('#title').waitFor();
          await noTabs(w.page);
          assert.match(frameLoads.at(-1)!, /^https:\/\/storefront\.test\/\?edit=/);
          await w.page.waitForTimeout(300);
          await shot(w.page, `nolang-visual-${tag}.png`);
        });
        await w.ctx.close();
      }
    }
    if (NOLANG_ONLY) { console.log(`\nNOLANG_ONLY: ${results.filter((r) => r.ok).length}/${results.length} (screenshots in ${SHOTS})`); }
    else {
      {
        const w = await open(DESK, '/store/design', CLASSIC);
        await step('no languages: a saved design has no i18n', async () => {
          await w.page.getByLabel('כותרת', { exact: true }).first().fill('כותרת חדשה');
          await w.page.getByRole('button', { name: 'שמירת טיוטה' }).click();
          await w.page.getByText('הטיוטה נשמרה').waitFor();
          assert.equal(draft().sections.find((s: any) => s.id === 'hero').settings.title, 'כותרת חדשה');
          assert.equal('i18n' in draft(), false);
        });
        await w.ctx.close();
      }

      // ============================ 2. a store with en + ar ============================
      reset(['en', 'ar']);
      {
        const w = await open(DESK, '/store/design', CLASSIC);
        const p = w.page;
        await step('classic: the hero\'s English title, the announcement — saved as settings.i18n (only what was typed)', async () => {
          const hero = p.getByRole('region', { name: 'תרגום: פתיח' });
          assert.equal(await hero.getByRole('tab', { name: /English/ }).getAttribute('aria-selected'), 'true');
          const f = hero.getByLabel('כותרת — English', { exact: true });
          assert.equal(await f.getAttribute('lang'), 'en'); assert.equal(await f.getAttribute('dir'), 'ltr');
          assert.equal(await f.getAttribute('maxlength'), '90');
          assert.match(await hero.innerText(), /בעברית: קליניקה לדוגמה/);
          assert.equal(await hero.getByLabel(/לאן הכפתור/).count(), 0, 'never a link');
          await f.fill('  Demo   clinic ');
          await hero.getByRole('tab', { name: /العربية/ }).click();
          const ar = hero.getByLabel('כותרת — العربية', { exact: true });
          assert.equal(await ar.getAttribute('dir'), 'rtl');
          await ar.fill('عيادة');
          const glob = p.getByRole('region', { name: /טקסטים כלליים/ });
          await glob.getByLabel('הודעה בראש האתר — English', { exact: true }).fill('Free shipping over 200');
          await p.getByRole('button', { name: 'שמירת טיוטה' }).click();
          await p.getByText('הטיוטה נשמרה').waitFor();
          assert.deepEqual(draft().i18n, {
            en: { announcement: { text: 'Free shipping over 200' }, sections: { hero: { title: 'Demo clinic' } } },
            ar: { sections: { hero: { title: 'عيادة' } } },
          });
          assert.equal(draft().sections.find((s: any) => s.id === 'hero').settings.title, 'קליניקה לדוגמה', 'the Hebrew untouched');
        });
        await step('classic: a list\'s rows — a row removed, the others\' words move with their rows', async () => {
          await p.getByRole('button', { name: /^איך זה עובד/ }).first().click();
          const steps = p.getByRole('region', { name: 'תרגום: איך זה עובד' });
          for (const [i, t] of [[1, 'Book'], [2, 'Come'], [3, 'Enjoy']] as const) await steps.getByRole('group', { name: `שלבים — ${i}` }).getByLabel('שלב — English', { exact: true }).fill(t);
          // the second row removed (ListInput "הסרה")
          await p.getByRole('button', { name: 'הסרה' }).nth(1).click();
          assert.equal(await steps.getByRole('group', { name: 'שלבים — 2' }).getByLabel('שלב — English', { exact: true }).inputValue(), 'Enjoy');
          assert.match(await steps.getByRole('group', { name: 'שלבים — 2' }).innerText(), /נהנים/);
          await p.getByRole('button', { name: 'שמירת טיוטה' }).click();
          await p.getByText('הטיוטה נשמרה').waitFor();
          assert.deepEqual(draft().i18n.en.sections.steps, { items: [{ title: 'Book' }, { title: 'Enjoy' }] });
        });
        await w.ctx.close();
      }
      {
        const w = await open(DESK, '/store/design?visual=1', VISUAL);
        const p = w.page;
        await step('visual: the picker opens the frame on /en; a title typed there is the English translation; Hebrew again — as before', async () => {
          const pick = p.getByRole('group', { name: 'שפת האתר בחלון' });
          assert.deepEqual(await pick.getByRole('button').allInnerTexts(), ['עברית', 'English', 'العربية']);
          await p.frameLocator('iframe[title^="האתר"]').locator('#title').waitFor();
          await pick.getByRole('button', { name: 'English' }).click();
          await until(p, () => /^https:\/\/storefront\.test\/en\?edit=/.test(frameLoads.at(-1) ?? ''), `the frame on /en (${frameLoads.at(-1)})`);
          await p.getByText('החלון מציג את האתר באנגלית').waitFor();
          assert.equal(await pick.getByRole('button', { name: 'English' }).getAttribute('aria-pressed'), 'true');
          await tapFrame(p, '#title');
          await until(p, () => draft().i18n?.en?.sections?.hero?.title === 'Demo clinic, edited on the page', 'saved as the English title');
          assert.equal(draft().sections.find((s: any) => s.id === 'hero').settings.title, 'קליניקה לדוגמה', 'the Hebrew untouched');
          // the panel: the section, its English tab open, with the words typed on the page
          const tr = p.getByRole('region', { name: 'תרגום: פתיח' });
          assert.equal(await tr.getByLabel('כותרת — English', { exact: true }).inputValue(), 'Demo clinic, edited on the page');
          await noSideScroll(p, 'visual en');
          await shot(p, 'design-tr-visual-en-1280.png');
          await axe(p, 'visual en');
          // back to Hebrew: the page edits the Hebrew title, as always
          await pick.getByRole('button', { name: 'עברית' }).click();
          await until(p, () => /^https:\/\/storefront\.test\/\?edit=/.test(frameLoads.at(-1) ?? ''), 'the frame on /');
          await tapFrame(p, '#title');
          await until(p, () => draft().sections.find((s: any) => s.id === 'hero').settings.title === 'כותרת שנערכה באתר', 'the Hebrew title');
          assert.equal(draft().i18n.en.sections.hero.title, 'Demo clinic, edited on the page');
        });
        await w.ctx.close();
      }

      // ============================ 3. screenshots, axe ============================
      for (const [vp, tag] of [[PHONE, '390'], [DESK, '1280']] as const) {
        const w = await open(vp, '/store/design', CLASSIC);
        await step(`shots + axe: the design editor with the tabs, ${tag}`, async () => {
          const hero = w.page.getByRole('region', { name: 'תרגום: פתיח' });
          await hero.scrollIntoViewIfNeeded();
          await noSideScroll(w.page, `design ${tag}`);
          await shot(w.page, `design-tr-classic-${tag}.png`);
          await axe(w.page, `design ${tag}`);
        });
        await w.ctx.close();
      }
      {
        const w = await open(PHONE, '/store/design?visual=1', VISUAL);
        await step('shots + axe: "עריכה על האתר" on a phone, Arabic', async () => {
          await w.page.getByRole('group', { name: 'שפת האתר בחלון' }).getByRole('button', { name: 'العربية' }).click();
          await until(w.page, () => /^https:\/\/storefront\.test\/ar\?edit=/.test(frameLoads.at(-1) ?? ''), 'the frame on /ar');
          await w.page.getByText('החלון מציג את האתר בערבית').waitFor();
          await noSideScroll(w.page, 'visual ar 390');
          await shot(w.page, 'design-tr-visual-ar-390.png');
          await axe(w.page, 'visual ar 390');
        });
        await w.ctx.close();
      }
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
