/**
 * 2.137 QA — the dashboard's translation screens (src/features/store/{LangTabs,StoreLanguages,StorePages,StoreCollections,
 * StoreNavigation}.tsx, catalog/ProductEditor.tsx) in Chromium against the in-memory Supabase of fake-supabase.ts.
 *   1. a store WITHOUT other languages: no tabs, no translations column sent by a page / a collection / a product save, a menu keeps
 *      the "t" of its links; only the settings card "שפות האתר" is new;
 *   2. a store WITH en + ar: saving keeps the other languages and fields (page, collection, product, menu), Hebrew limit errors,
 *      a policy per language ([brackets] block, acknowledgement), Arabic as the default refused by an old stores_lang_check;
 *   3. screenshots (390 / 1280, light) and axe of the settings card, a product's English tab and a page's Arabic tab (dir checks).
 * All fictitious data (example.test). Needs no env; starts `next dev` on port 3262.
 * Run: npx -y tsx tests/e2e/store-translations.e2e.ts   Screenshots: TR_SHOTS=<dir> (default tests/e2e/shots)
 * Before / after a change of the no-language screens: NOLANG_ONLY=1 TR_SHOTS=<dir> (only part 1's screenshots, nothing else).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_STORE_TR_PORT ?? 3262);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';
const SHOTS = process.env.TR_SHOTS ?? path.join(__dirname, 'shots');
const NOLANG_ONLY = process.env.NOLANG_ONLY === '1';
const BIZ = 'b0000000-0000-4000-8000-0000000003a1';
const OWNER = 'a0000000-0000-4000-8000-0000000003a1';
const STORE = 'c0000000-0000-4000-8000-0000000003a1';
const PAGE = 'd0000000-0000-4000-8000-0000000003a1';
const POLICY = 'd0000000-0000-4000-8000-0000000003a2';
const COLL = 'e0000000-0000-4000-8000-0000000003a1';
const ITEM = 'f0000000-0000-4000-8000-0000000003a1';
const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const AR_TITLE = 'عن العيادة';

const TR_PAGE = { en: { title: 'Laser', body: 'Laser body', published: true }, ar: { title: 'ليزر' } };
const TR_COLL = { en: { title: 'Creams', description: 'All creams' }, ar: { title: 'كريمات' } };
const TR_ITEM = { en: { name: 'Cream', description: 'A light cream', seo_title: 'Cream SEO' }, ar: { name: 'كريم' } };
const MENU = [
  { label: 'חנות', href: '/products', t: { en: 'Shop', ar: 'المتجر' } },
  { label: 'צרו קשר', href: '/contact' },
];

function seed(languages: string[]): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const withTr = languages.length > 0;
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '', legal_name: '', street: '', house_no: '', city: '', zip: '' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'קליניקה לדוגמה', status: 'draft', template: 'kit', lang: 'he', slug: 'clinic-demo', email: 'shop@example.test', description: 'קליניקה לטיפולי עור',
      languages, translations: withTr ? { en: { name: 'Demo Clinic' } } : {}, created_at: '2026-01-01T00:00:00Z' }],
    store_pages: [
      { id: PAGE, business_id: BIZ, store_id: STORE, kind: 'page', policy: null, slug: 'laser', title: 'לייזר', body: 'טיפולי לייזר לשיער', seo_title: '', seo_description: '', published: false, translations: withTr ? TR_PAGE : {}, updated_at: '2026-01-01T00:00:00Z' },
      { id: POLICY, business_id: BIZ, store_id: STORE, kind: 'policy', policy: 'returns', slug: 'returns', title: 'מדיניות החזרות', body: 'מחזירים תוך 14 יום', seo_title: '', seo_description: '', published: true,
        translations: withTr ? { en: { title: 'Returns', body: 'Returns within [DAYS] days' } } : {}, updated_at: '2026-01-01T00:00:00Z' },
    ],
    store_menus: [{ store_id: STORE, kind: 'main', items: MENU }, { store_id: STORE, kind: 'footer', items: [] }],
    catalog_collections: [{ id: COLL, business_id: BIZ, store_id: STORE, title: 'קרמים', slug: 'creams', description: 'כל הקרמים', image_url: '', kind: 'manual', rules: {}, sort: 'manual', publish_online: true,
      seo_title: '', seo_description: '', position: 0, translations: withTr ? TR_COLL : {}, created_at: '2026-01-01T00:00:00Z' }],
    catalog_collection_items: [],
    catalog_items: [{ ...base, id: ITEM, name: 'קרם לחות', kind: 'product', price: 120, active: true, sort: 0, favorite: false, fav_order: 0, image_url: '', track_stock: false, stock_qty: 0, low_stock: 0,
      has_variants: false, sku: 'CR-1', barcode: '', publish_online: true, track_serials: false, description: 'קרם קליל', slug: 'cream', seo_title: '', seo_description: '', translations: withTr ? TR_ITEM : {} }],
    store_domains: [], store_theme_versions: [], catalog_variants: [], catalog_options: [], catalog_media: [],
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

type Req = { method: string; path: string; body: any };

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const axeFile = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axeFile, 'axe-core is missing — run `npm install` (it is a dev dependency of the dashboard or the storefront)');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean }[] = [];
  const errors: string[] = [];
  let fake = new FakeSupabase(seed([]), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const log: Req[] = [];
  let failWhen: { re: RegExp; status: number; message: string } | null = null;
  let browser: any;
  const stop = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stop);
  const reset = (languages: string[]) => { fake = new FakeSupabase(seed(languages), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' }); log.length = 0; failWhen = null; };
  const writes = (re: RegExp, method?: string) => log.filter((r) => r.method !== 'GET' && re.test(r.path) && (!method || r.method === method));
  try {
    await waitForServer(dev);
    browser = await chromium.launch();

    async function open(viewport: { width: number; height: number }, url: string, ready: string | RegExp) {
      const phone = viewport.width < 600;
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      await ctx.addInitScript(([k, v, t]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); localStorage.setItem('dp-theme', t); },
        ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test')), 'light']);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route(`${SB}/**`, async (route: any) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const u = new URL(req.url());
        const raw = req.postData();
        let body: any = null; try { body = raw ? JSON.parse(raw) : null; } catch { body = raw; }
        log.push({ method: req.method(), path: u.pathname + u.search, body });
        if (failWhen && req.method() !== 'GET' && failWhen.re.test(u.pathname)) {
          return route.fulfill({ status: failWhen.status, contentType: 'application/json', body: JSON.stringify({ code: '23514', message: failWhen.message }), headers: cors });
        }
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), raw);
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }], superAdmin: false, access: 'full' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
      await ctx.route(`${BASE}/api/ai`, (r: any) => r.fulfill({ json: { available: false } }));
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      page.on('pageerror', (e: Error) => errors.push(`${viewport.width}: ${e.message}`));
      page.on('dialog', (d: any) => d.accept());
      await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
      await (typeof ready === 'string' ? page.getByLabel(ready, { exact: true }) : page.getByText(ready)).first().waitFor({ timeout: 180_000 });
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
      assert.equal(await p.getByRole('tablist', { name: 'שפה' }).count(), 0, 'no language tabs');
      assert.equal(await p.getByText('שפות נוספות', { exact: false }).count(), 0, 'no "other languages" section');
      assert.equal(await p.getByText('מה שלא תורגם מוצג באתר').count(), 0, 'no translation notice');
    };
    const save = (p: any, name = 'שמירה') => p.getByRole('button', { name, exact: true }).click();
    const SCREENS: [string, string, string | RegExp][] = [
      ['pages', `/store/pages?page=${PAGE}`, 'טקסט'],
      ['collections', `/store/collections?edit=${COLL}`, 'שם'],
      ['navigation', '/store/navigation', 'תפריט ראשי'],
      ['product', `/store/products/${ITEM}`, 'תיאור המוצר'],
    ];

    // ============================ 1. a store without other languages ============================
    reset([]);
    for (const [vp, tag] of [[PHONE, '390'], [DESK, '1280']] as const) {
      for (const [name, url, ready] of SCREENS) {
        const w = await open(vp, url, ready);
        await step(`no languages: ${name} ${tag} — no tabs, no side scroll`, async () => {
          await noTabs(w.page);
          await noSideScroll(w.page, `${name} ${tag}`);
          await shot(w.page, `nolang-${name}-${tag}.png`);
        });
        await w.ctx.close();
      }
    }
    if (NOLANG_ONLY) { console.log(`\nNOLANG_ONLY: ${results.filter((r) => r.ok).length}/${results.length} (screenshots in ${SHOTS})`); }
    else {
    {
      const w = await open(DESK, `/store/pages?page=${PAGE}`, 'טקסט');
      await step('no languages: saving a page never sends the translations column', async () => {
        await w.page.getByLabel('כותרת', { exact: true }).first().fill('לייזר 2');
        await save(w.page);
        await w.page.getByRole('heading', { name: 'עמודים', exact: true }).waitFor();
        const ws = writes(/store_pages/);
        assert.ok(ws.length >= 1, 'a write happened');
        for (const r of ws) assert.equal(JSON.stringify(r.body).includes('translations'), false, JSON.stringify(r.body));
        assert.deepEqual(fake.tables.store_pages.find((g) => g.id === PAGE)!.translations, {}, 'the stored translations untouched');
      });
      await w.ctx.close();
    }
    {
      const w = await open(DESK, `/store/collections?edit=${COLL}`, 'שם');
      await step('no languages: saving a collection never sends the translations column', async () => {
        await w.page.getByLabel('שם', { exact: true }).first().fill('קרמים 2');
        await save(w.page);
        await w.page.getByText(/נשמר/).first().waitFor();
        const ws = writes(/catalog_collections/);
        assert.ok(ws.length >= 1);
        for (const r of ws) assert.equal(JSON.stringify(r.body).includes('translations'), false, JSON.stringify(r.body));
      });
      await w.ctx.close();
    }
    {
      const w = await open(DESK, `/store/products/${ITEM}`, 'תיאור המוצר');
      await step('no languages: saving a product never sends the translations column', async () => {
        await w.page.getByLabel('תיאור המוצר').fill('קרם קליל מאוד');
        await save(w.page);
        await w.page.waitForTimeout(1500);
        const ws = writes(/catalog_items/);
        assert.ok(ws.length >= 1, 'a write happened');
        for (const r of ws) assert.equal(JSON.stringify(r.body).includes('translations'), false, JSON.stringify(r.body));
        assert.equal(fake.tables.catalog_items[0].description, 'קרם קליל מאוד');
      });
      await w.ctx.close();
    }
    {
      reset([]);
      const w = await open(DESK, '/store/navigation', 'תפריט ראשי');
      await step('no languages: a menu save keeps the "t" of an existing link (and shows no language inputs)', async () => {
        assert.equal(await w.page.getByText(/שם הקישור (באנגלית|בערבית)/).count(), 0);
        await w.page.locator('input[value="צרו קשר"]').fill('צור קשר');
        await w.page.locator('#main').getByRole('button', { name: 'שמירת התפריט' }).click();
        await w.page.getByText(/נשמר/).first().waitFor();
        const m = fake.tables.store_menus.find((x) => x.kind === 'main')!;
        assert.deepEqual(m.items, [MENU[0], { label: 'צור קשר', href: '/contact' }]);
      });
      await w.ctx.close();
    }
    {
      const w = await open(DESK, '/store/settings', 'שפות האתר');
      await step('no languages: the settings card exists, closed — default he, no tabs, no counts', async () => {
        await w.page.getByRole('heading', { name: 'שפות האתר' }).waitFor();
        assert.equal(await w.page.getByText('כמה כבר תורגם').count(), 0);
        assert.equal(await w.page.getByRole('tablist', { name: 'שפה' }).count(), 0);
      });
      await w.ctx.close();
    }

    // ============================ 2. a store with English and Arabic ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, `/store/pages?page=${PAGE}`, 'טקסט');
      await step('round trip, page: editing the Arabic title keeps English (title, body, published) and the Arabic fields', async () => {
        await w.page.getByRole('tab', { name: /العربية/ }).click();
        await w.page.getByLabel('כותרת — العربية').fill(AR_TITLE);
        await save(w.page);
        await w.page.getByRole('heading', { name: 'עמודים', exact: true }).waitFor();
        assert.deepEqual(fake.tables.store_pages.find((g) => g.id === PAGE)!.translations, { en: TR_PAGE.en, ar: { title: AR_TITLE } });
      });
      await w.ctx.close();
    }
    {
      reset(['en', 'ar']);
      const w = await open(DESK, `/store/pages?page=${PAGE}`, 'טקסט');
      await step('limits, page: the English / Arabic fields carry the database limits as maxlength (typing past them is cut, never sent)', async () => {
        assert.equal(await w.page.getByLabel('טקסט — English').getAttribute('maxlength'), '30000');
        assert.equal(await w.page.getByLabel('כותרת — English').getAttribute('maxlength'), '120');
        await w.page.getByLabel('טקסט — English').fill('x'.repeat(30001));
        assert.equal((await w.page.getByLabel('טקסט — English').inputValue()).length, 30000);
      });
      await step('limits, page: the database refusing (store_pages_translations_check) → a Hebrew message, not "saved"', async () => {
        await w.page.getByLabel('טקסט — English').fill('Laser body');
        await w.page.getByLabel('כותרת — English').fill('Laser');
        failWhen = { re: /store_pages/, status: 400, message: 'new row for relation "store_pages" violates check constraint "store_pages_translations_check"' };
        await save(w.page);
        await w.page.getByText(/אחד התרגומים לא נשמר/).waitFor();
        assert.equal(await w.page.getByText('העמוד נשמר').count(), 0);
        failWhen = null;
      });
      await w.ctx.close();
    }
    {
      reset(['en', 'ar']);
      const w = await open(DESK, `/store/pages?page=${POLICY}`, 'טקסט');
      await step('policy: English "published" with a [bracket] left → blocked; fixed → needs the acknowledgement; then saved', async () => {
        await w.page.getByRole('switch', { name: 'פורסם באנגלית' }).click();
        await save(w.page);
        await w.page.getByText(/סימונים בסוגריים מרובעים/).waitFor();
        assert.equal(writes(/store_pages/).length, 0);
        await w.page.getByLabel('טקסט — English').fill('Returns within 14 days');
        await save(w.page);
        await w.page.getByText(/סמנו "קראתי ואני מאשר\/ת"/).waitFor();
        assert.equal(writes(/store_pages/).length, 0);
        await w.page.getByRole('checkbox', { name: /קראתי ואני מאשר\/ת \(באנגלית\)/ }).check();
        await save(w.page);
        await w.page.getByRole('heading', { name: 'עמודים', exact: true }).waitFor();
        const tr: any = fake.tables.store_pages.find((g) => g.id === POLICY)!.translations;
        assert.deepEqual(tr.en, { title: 'Returns', body: 'Returns within 14 days', published: true });
      });
      await w.ctx.close();
    }
    {
      reset(['en', 'ar']);
      const w = await open(DESK, `/store/collections?edit=${COLL}`, 'שם');
      await step('round trip, collection: editing the Arabic title keeps English; a 2001-character English description → Hebrew message', async () => {
        await w.page.getByRole('tab', { name: /العربية/ }).click();
        await w.page.getByLabel('שם — العربية').fill('كريمات 2');
        await save(w.page);
        await w.page.getByText(/נשמר/).first().waitFor();
        assert.deepEqual(fake.tables.catalog_collections[0].translations, { en: TR_COLL.en, ar: { title: 'كريمات 2' } });
      });
      await w.ctx.close();
      const w2 = await open(DESK, `/store/collections?edit=${COLL}`, 'שם');
      await step('limits, collection: the English description carries maxlength 2000; the database refusing → a Hebrew message', async () => {
        assert.equal(await w2.page.getByLabel('תיאור — English').getAttribute('maxlength'), '2000');
        await w2.page.getByLabel('תיאור — English').fill('fine');
        failWhen = { re: /catalog_collections/, status: 400, message: 'violates check constraint "catalog_collections_translations_check"' };
        await save(w2.page);
        await w2.page.getByText(/אחד התרגומים לא נשמר/).waitFor();
        failWhen = null;
      });
      await w2.ctx.close();
    }
    {
      reset(['en', 'ar']);
      const w = await open(DESK, `/store/products/${ITEM}`, 'תיאור המוצר');
      await step('round trip, product: editing the Arabic name keeps English (name, description, seo_title)', async () => {
        await w.page.getByRole('tab', { name: /العربية/ }).click();
        await w.page.getByLabel('שם — العربية').fill('كريم ٢');
        await save(w.page);
        await w.page.waitForTimeout(1500);
        assert.deepEqual(fake.tables.catalog_items[0].translations, { en: TR_ITEM.en, ar: { name: 'كريم ٢' } });
      });
      await step('limits, product: the English description carries maxlength 5000', async () => {
        await w.page.getByRole('tab', { name: /English/ }).click();
        assert.equal(await w.page.getByLabel('תיאור — English').getAttribute('maxlength'), '5000');
      });
      await step('limits, product: the database refusing (catalog_items_translations_check) → a Hebrew message', async () => {
        await w.page.getByLabel('תיאור — English').fill('fine');
        failWhen = { re: /catalog_items/, status: 400, message: 'violates check constraint "catalog_items_translations_check"' };
        await save(w.page);
        await w.page.getByText(/התרגומים לא נשמרו: אחד הטקסטים בשפה אחרת ארוך מדי/).waitFor();
        failWhen = null;
      });
      await w.ctx.close();
    }
    {
      reset(['en', 'ar']);
      const w = await open(DESK, '/store/navigation', 'תפריט ראשי');
      await step('round trip, menu: editing one language of one link keeps "t" of the others, and the unrelated link', async () => {
        await w.page.getByLabel(/שם הקישור באנגלית/).first().fill('Store');
        await w.page.locator('#main').getByRole('button', { name: 'שמירת התפריט' }).click();
        await w.page.getByText(/נשמר/).first().waitFor();
        const m = fake.tables.store_menus.find((x) => x.kind === 'main')!;
        assert.deepEqual(m.items, [{ label: 'חנות', href: '/products', t: { en: 'Store', ar: 'المتجر' } }, { label: 'צרו קשר', href: '/contact' }]);
      });
      await step('limits, menu: a link name carries maxlength 40; the database refusing (store_menus_tr_check) → a Hebrew message', async () => {
        const f = w.page.getByLabel(/שם הקישור באנגלית/).first();
        assert.equal(await f.getAttribute('maxlength'), '40');
        await f.fill('Shop');
        failWhen = { re: /store_menus/, status: 400, message: 'violates check constraint "store_menus_tr_check"' };
        await w.page.locator('#main').getByRole('button', { name: 'שמירת התפריט' }).click();
        await w.page.getByText(/השם של אחד הקישורים בשפה אחרת לא תקין/).waitFor();
        failWhen = null;
      });
      await w.ctx.close();
    }
    {
      reset(['en', 'ar']);
      const w = await open(DESK, '/store/settings', 'שפות האתר');
      await step('Arabic as the default: an old stores_lang_check → a Hebrew error, not "saved", the screen keeps the choice', async () => {
        await w.page.getByRole('heading', { name: 'שפות האתר' }).waitFor();
        await w.page.getByLabel('שפת ברירת המחדל').selectOption('ar');
        failWhen = { re: /\/rest\/v1\/stores/, status: 400, message: 'new row for relation "stores" violates check constraint "stores_lang_check"' };
        await w.page.getByRole('button', { name: 'שמירת השפות' }).click();
        await w.page.getByText('ערבית כשפה הראשית של האתר עוד לא זמינה. שום דבר לא נשמר.').waitFor();
        assert.equal(await w.page.getByText('השפות נשמרו').count(), 0);
        assert.equal(await w.page.getByLabel('שפת ברירת המחדל').inputValue(), 'ar');
        failWhen = null;
        assert.equal(fake.tables.stores[0].lang, 'he');
      });
      await w.ctx.close();
    }

    // ============================ 3. screenshots, direction, axe ============================
    reset(['en', 'ar']);
    for (const [vp, tag] of [[PHONE, '390'], [DESK, '1280']] as const) {
      {
        const w = await open(vp, '/store/settings', 'שפות האתר');
        await step(`shots + axe: settings "שפות האתר" with en + ar, ${tag}`, async () => {
          await w.page.getByRole('heading', { name: 'שפות האתר' }).scrollIntoViewIfNeeded();
          await w.page.getByText('כמה כבר תורגם').waitFor();
          await noSideScroll(w.page, `settings ${tag}`);
          await shot(w.page, `settings-languages-${tag}.png`);
          await axe(w.page, `settings ${tag}`);
        });
        await w.ctx.close();
      }
      {
        const w = await open(vp, `/store/products/${ITEM}`, 'תיאור המוצר');
        await step(`shots + axe: product editor, English tab, ${tag}`, async () => {
          await w.page.getByRole('tab', { name: /English/ }).click();
          const f = w.page.getByLabel('שם — English');
          assert.equal(await f.getAttribute('dir'), 'ltr'); assert.equal(await f.getAttribute('lang'), 'en');
          assert.equal(await f.inputValue(), 'Cream');
          await f.scrollIntoViewIfNeeded();
          await noSideScroll(w.page, `product ${tag}`);
          await shot(w.page, `product-en-tab-${tag}.png`);
          await axe(w.page, `product ${tag}`);
        });
        await w.ctx.close();
      }
      {
        const w = await open(vp, `/store/pages?page=${PAGE}`, 'טקסט');
        await step(`shots + axe: page editor, Arabic tab, RTL inputs (ar rtl, en ltr), ${tag}`, async () => {
          await w.page.getByRole('tab', { name: /العربية/ }).click();
          for (const lab of ['כותרת — العربية']) { const f = w.page.getByLabel(lab); assert.equal(await f.getAttribute('dir'), 'rtl'); assert.equal(await f.getAttribute('lang'), 'ar'); }
          await w.page.getByRole('tab', { name: /English/ }).click();
          assert.equal(await w.page.getByLabel('כותרת — English').getAttribute('dir'), 'ltr');
          await w.page.getByRole('tab', { name: /العربية/ }).click();
          await w.page.getByLabel('כותרת — العربية').scrollIntoViewIfNeeded();
          await noSideScroll(w.page, `page ${tag}`);
          await shot(w.page, `page-ar-tab-${tag}.png`);
          await axe(w.page, `page ${tag}`);
        });
        await w.ctx.close();
      }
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
