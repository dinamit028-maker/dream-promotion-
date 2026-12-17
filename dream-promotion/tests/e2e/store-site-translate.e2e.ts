/**
 * 2.140 QA — "✨ תרגום כל האתר" (StoreLanguages → SiteTranslate) and the "✨ תרגום" of a tab (TrAi) in Chromium, against the
 * in-memory Supabase of fake-supabase.ts and a fake AI (the browser's /api/ai answered here: each text comes back as "EN: <text>"
 * — the server's own check of the answers is tested in tests/store-translate-route.test.ts):
 *   1. a store with no other languages: nothing new (no button in "שפות האתר");
 *   2. a store with English + Arabic: the dialog counts what is left (per kind) and says it uses the AI quota (axe, screenshots);
 *      a run stopped half-way keeps what was saved; the second run asks only for what is still empty and overwrites nothing (a
 *      hand-typed translation, an existing menu word, the store's English name and glossary); a page is published in English, a
 *      policy is not ("מדיניות תורגמה — לבדוק ולפרסם ידנית"); the design's texts go into a DRAFT, nothing is published; a third
 *      run has nothing left;
 *   3. the quota running out stops the run cleanly, with what was saved kept;
 *   4. "✨ תרגום" in a product's English tab fills its empty fields and writes nothing until "שמירה";
 *   5. only the translations are written: a hand-picked collection of 1,200 products (read page by page, PostgREST max 1000)
 *      keeps every product; a page whose Hebrew changed in another tab during the run is not overwritten (and its changed field
 *      not filled); a page someone had started in English stays unpublished; a page whose title and body go in different
 *      requests is published once both are saved; a menu link whose target changed is not filled;
 *      Escape while it runs says "עוצר…" at once.
 * All fictitious data (example.test). Needs no env; starts `next dev` on port 3264.
 * Run: npx -y tsx tests/e2e/store-site-translate.e2e.ts   Screenshots: TR_SHOTS=<dir> (default tests/e2e/shots)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SITE_TR_PORT ?? 3264);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';
const SHOTS = process.env.TR_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000004a1';
const OWNER = 'a0000000-0000-4000-8000-0000000004a1';
const STORE = 'c0000000-0000-4000-8000-0000000004a1';
const PAGE = 'd0000000-0000-4000-8000-0000000004a1';
const POLICY = 'd0000000-0000-4000-8000-0000000004a2';
const HIDDEN_PAGE = 'd0000000-0000-4000-8000-0000000004a3';
const COLL = 'e0000000-0000-4000-8000-0000000004a1';
const VER = '90000000-0000-4000-8000-0000000004a1';
const ITEMS = 30;
const itemId = (n: number) => `f0000000-0000-4000-8000-0000000004${String(n).padStart(2, '0')}`;
const OFFLINE = 'f0000000-0000-4000-8000-0000000004ff';
const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const PAGE_BODY = '## על הקליניקה\nטיפולי עור עדינים. [לתיאום](/pages/contact)\nמייל: {email}';
const POLICY_BODY = 'מחזירים תוך [14 יום — לעדכן].';

function seed(languages: string[]): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const item = (id: string, n: number, extra: Record<string, unknown> = {}) => ({ ...base, id, name: `מוצר ${n}`, kind: 'product', price: 100 + n, active: true, sort: n, favorite: false, fav_order: 0,
    image_url: '', track_stock: false, stock_qty: 0, low_stock: 0, has_variants: false, sku: `SKU-${n}`, barcode: '', publish_online: true, track_serials: false,
    description: `תיאור קצר של מוצר ${n}`, slug: `item-${n}`, seo_title: '', seo_description: '', translations: {}, ...extra });
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '', legal_name: '', street: '', house_no: '', city: '', zip: '' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'קליניקה לדוגמה', status: 'draft', template: 'kit', lang: 'he', slug: 'clinic-demo', email: 'shop@example.test',
      description: 'קליניקה לטיפולי עור', address: '', languages,
      translations: languages.length ? { en: { name: 'Demo Clinic', glossary: { צבע: 'Color' } } } : {}, created_at: '2026-01-01T00:00:00Z' }],
    store_pages: [
      { id: PAGE, business_id: BIZ, store_id: STORE, kind: 'page', policy: null, slug: 'about', title: 'עלינו', body: PAGE_BODY, seo_title: '', seo_description: '', published: true, translations: {}, updated_at: '2026-01-01T00:00:00Z' },
      { id: POLICY, business_id: BIZ, store_id: STORE, kind: 'policy', policy: 'returns', slug: 'returns', title: 'מדיניות החזרות', body: POLICY_BODY, seo_title: '', seo_description: '', published: true, translations: {}, updated_at: '2026-01-01T00:00:00Z' },
      { id: HIDDEN_PAGE, business_id: BIZ, store_id: STORE, kind: 'page', policy: null, slug: 'draft', title: 'טיוטה', body: 'לא באתר', seo_title: '', seo_description: '', published: false, translations: {}, updated_at: '2026-01-01T00:00:00Z' },
    ],
    store_menus: [{ store_id: STORE, kind: 'main', items: [{ label: 'חנות', href: '/products', t: { en: 'Our shop' } }, { label: 'צרו קשר', href: '/contact' }] }, { store_id: STORE, kind: 'footer', items: [] }],
    catalog_collections: [{ id: COLL, business_id: BIZ, store_id: STORE, title: 'קרמים', slug: 'creams', description: 'כל הקרמים', image_url: '', kind: 'manual', rules: {}, sort: 'manual', publish_online: true,
      seo_title: '', seo_description: '', position: 0, translations: {}, created_at: '2026-01-01T00:00:00Z' }],
    catalog_collection_items: [{ collection_id: COLL, item_id: itemId(1), position: 0 }],
    catalog_items: [
      ...Array.from({ length: ITEMS }, (_, n) => item(itemId(n), n, n === 0 ? { translations: { en: { name: 'Hand typed' } } } : {})),
      item(OFFLINE, 99, { publish_online: false }),
    ],
    store_theme_versions: [{ id: VER, store_id: STORE, business_id: BIZ, version: 1, status: 'published', template: 'kit', settings: {}, note: '', published_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' }],
    store_domains: [], catalog_variants: [], catalog_options: [], catalog_media: [],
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
  assert.ok(axeFile, 'axe-core is missing — run `npm install`');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean }[] = [];
  const errors: string[] = [];
  let fake = new FakeSupabase(seed([]), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const log: Req[] = [];
  // the fake AI: what it was asked, how long it takes, and after how many requests the quota is gone (null — never)
  const ai = { asks: [] as { lang: string; fields: Record<string, string> }[], delay: 0, quotaAfter: null as number | null,
    /** called with each request's texts before it is answered (another tab changing things meanwhile) */
    onAsk: null as null | ((fields: Record<string, string>) => void) };
  let refreshes = 0;
  let browser: any;
  const stop = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stop);
  const reset = (languages: string[]) => {
    fake = new FakeSupabase(seed(languages), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
    log.length = 0; ai.asks = []; ai.delay = 0; ai.quotaAfter = null; ai.onAsk = null; refreshes = 0;
  };
  const writes = (re: RegExp) => log.filter((r) => r.method !== 'GET' && re.test(r.path));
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
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), raw);
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקה לדוגמה', state: 'active' }], superAdmin: false, access: 'full' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
      await ctx.route(`${BASE}/api/store/revalidate`, (r: any) => { refreshes++; return r.fulfill({ json: { ok: true } }); });
      await ctx.route(`${BASE}/api/ai`, async (r: any) => {
        const req = r.request();
        if (req.method() === 'GET') return r.fulfill({ json: { available: true, model: 'test' } });
        const { task, payload } = JSON.parse(req.postData() ?? '{}');
        if (task !== 'storeTranslate') return r.fulfill({ status: 400, json: { code: 'unknown_task' } });
        ai.asks.push({ lang: payload.lang, fields: payload.fields });
        ai.onAsk?.(payload.fields);
        if (ai.delay) await new Promise((res) => setTimeout(res, ai.delay));
        if (ai.quotaAfter !== null && ai.asks.length > ai.quotaAfter) return r.fulfill({ status: 429, json: { code: 'quota_exceeded', message: 'הגעתם למכסה החודשית' } });
        const tag = payload.lang === 'ar' ? 'AR' : 'EN';
        return r.fulfill({ json: { translations: Object.fromEntries(Object.entries(payload.fields as Record<string, string>).map(([k, v]) => [k, `${tag}: ${v}`])), rejected: {} } });
      });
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
    const axe = async (p: any, name: string) => {
      await p.mouse.move(2, 2); await p.waitForTimeout(150);
      await p.evaluate(axeSrc);
      const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')))`);
      assert.equal(v.length, 0, `axe ${name}: ${v.join('; ')}`);
    };
    const shot = (p: any, name: string) => p.screenshot({ path: path.join(SHOTS, name), fullPage: false });
    const item = (n: number) => fake.tables.catalog_items.find((i: any) => i.id === itemId(n))!;
    const enItems = () => Array.from({ length: ITEMS }, (_, n) => item(n)).filter((i: any) => i.translations?.en?.description).length;
    const asked = () => ai.asks.flatMap((a) => Object.values(a.fields));
    const dialog = (p: any) => p.getByRole('dialog');
    const runButton = (p: any) => p.getByRole('button', { name: /תרגום כל האתר — English/ });

    // ============================ 1. no other languages: nothing new ============================
    reset([]);
    {
      const w = await open(DESK, '/store/settings', 'שפות האתר');
      await step('no languages: no "✨ תרגום כל האתר" (the AI is there, the store has no other language)', async () => {
        await w.page.getByRole('heading', { name: 'שפות האתר' }).waitFor();
        await w.page.waitForTimeout(800);
        assert.equal(await w.page.getByRole('button', { name: /תרגום כל האתר/ }).count(), 0);
        assert.equal(await w.page.getByRole('button', { name: /✨ תרגום/ }).count(), 0);
      });
      await w.ctx.close();
    }

    // ============================ 2. English + Arabic: plan, stop, resume, nothing overwritten ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/settings', 'שפות האתר');
      await step('the dialog: counts per kind, the quota sentence, the policy and design notes (axe, screenshots)', async () => {
        await runButton(w.page).click();
        const d = dialog(w.page);
        await d.getByRole('button', { name: 'להתחיל בתרגום' }).waitFor();
        const text = await d.innerText();
        assert.match(text, /מוצרים\s*30 \(59 שדות\)/, text);           // 30 on the site (not the one offline), 2 fields each, one already typed
        assert.match(text, /עמודים\s*1 \(2 שדות\)/);
        assert.match(text, /מדיניות\s*1 \(2 שדות\)/);
        assert.match(text, /קולקציות\s*1 \(2 שדות\)/);
        assert.match(text, /קישורים בתפריטים\s*1 \(1 שדות\)/);
        assert.match(text, /טקסטים של העיצוב\s*\d+ שדות/);
        assert.match(text, /פרטי החנות\s*1 שדות/);                    // the description; the name is typed already
        assert.match(text, /מכסת ה-AI של העסק/);
        assert.match(text, /מדיניות מתורגמת אבל לא מתפרסמת/);
        assert.match(text, /טיוטת העיצוב/);
        assert.equal(await d.getAttribute('aria-labelledby') !== null, true);
        await w.page.waitForTimeout(400);
        await shot(w.page, 'site-translate-dialog-1280.png');
        await axe(w.page, 'dialog ready');
      });
      await step('a run stopped half-way: what was saved stays, the rest is untouched', async () => {
        ai.delay = 1200;
        const d = dialog(w.page);
        await d.getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await d.getByRole('progressbar', { name: 'התקדמות התרגום' }).waitFor();
        await w.page.waitForFunction(() => /[1-9] מתוך/.test(document.querySelector('[role=dialog]')?.textContent ?? ''), null, { timeout: 30_000 });
        await d.getByRole('button', { name: 'עצירה' }).click();
        await d.getByText(/התרגום הופסק/).waitFor({ timeout: 30_000 });
        const n = enItems();
        assert.ok(n > 0 && n < ITEMS, `some products translated, not all (${n})`);
        assert.equal(item(0).translations.en.name, 'Hand typed', 'the hand-typed name is kept');
        assert.equal(fake.tables.store_pages.find((g: any) => g.id === POLICY)!.translations.en, undefined, 'not reached yet');
        await axe(w.page, 'dialog stopped');
      });
      const first = new Set(asked());
      await step('the second run goes on from there — never asks again for what was saved, and finishes', async () => {
        ai.delay = 0;
        const d = dialog(w.page);
        await d.getByRole('button', { name: /להמשיך/ }).click();
        await d.getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await d.getByText(/תורגמו ונשמרו/).waitFor({ timeout: 60_000 });
        assert.equal(enItems(), ITEMS, 'every product on the site has English now');
        assert.equal(item(0).translations.en.name, 'Hand typed');
        assert.equal(item(0).translations.en.description, 'EN: תיאור קצר של מוצר 0');
        assert.equal(fake.tables.catalog_items.find((i: any) => i.id === OFFLINE)!.translations.en, undefined, 'a product not on the site is not translated');
        await shot(w.page, 'site-translate-done-1280.png');
        await axe(w.page, 'dialog done');
      });
      await step('what was saved where: page published in English, policy not (and said), menu, collection, store, design draft only', async () => {
        const d = dialog(w.page);
        assert.match(await d.innerText(), /מדיניות תורגמה — לבדוק ולפרסם ידנית/);
        const page = fake.tables.store_pages.find((g: any) => g.id === PAGE)!;
        assert.deepEqual(page.translations.en, { title: 'EN: עלינו', body: `EN: ${PAGE_BODY}`, published: true });
        assert.equal(page.published, true);
        const policy = fake.tables.store_pages.find((g: any) => g.id === POLICY)!;
        assert.deepEqual(policy.translations.en, { title: 'EN: מדיניות החזרות', body: `EN: ${POLICY_BODY}` }, 'translated, not published');
        assert.equal(fake.tables.store_pages.find((g: any) => g.id === HIDDEN_PAGE)!.translations.en, undefined);
        assert.deepEqual(fake.tables.catalog_collections[0].translations, { en: { title: 'EN: קרמים', description: 'EN: כל הקרמים' } });
        assert.deepEqual(fake.tables.catalog_collection_items.map((x: any) => [x.collection_id, x.item_id, x.position]), [[COLL, itemId(1), 0]], 'the collection\'s products as they were');
        const main = fake.tables.store_menus.find((m: any) => m.kind === 'main')!;
        assert.deepEqual(main.items, [{ label: 'חנות', href: '/products', t: { en: 'Our shop' } }, { label: 'צרו קשר', href: '/contact', t: { en: 'EN: צרו קשר' } }]);
        const s = fake.tables.stores[0];
        assert.deepEqual(s.translations.en, { name: 'Demo Clinic', description: 'EN: קליניקה לטיפולי עור', glossary: { צבע: 'Color' } });
        const versions = fake.tables.store_theme_versions;
        assert.equal(versions.find((v: any) => v.id === VER)!.status, 'published', 'the site\'s design is as it was');
        assert.deepEqual(versions.find((v: any) => v.id === VER)!.settings, {});
        const draft = versions.find((v: any) => v.status === 'draft');
        assert.ok(draft, 'a draft was made');
        assert.ok(JSON.stringify(draft.settings.i18n?.en ?? {}).includes('EN: '), 'the design\'s English is in the draft');
        assert.equal(writes(/rpc\/store_publish_theme/).length, 0, 'nothing published');
        assert.ok(refreshes > 0, 'the site was asked to refresh (data.ts refreshed)');
        assert.ok(ai.asks.every((a) => a.lang === 'en'));
        assert.ok(asked().every((t) => !t.startsWith('EN: ')), 'a translation is never sent to be translated');
        // nothing asked twice: the second run asked only for what the first did not save
        const all = asked();
        assert.equal(all.filter((t) => t === 'תיאור קצר של מוצר 1').length, 1, 'the product saved in the first run is not asked again');
        assert.ok(first.size > 0);
      });
      await step('a third run has nothing left; closing refreshes the card', async () => {
        const d = dialog(w.page);
        await d.getByRole('button', { name: 'סגירה' }).click();
        await runButton(w.page).click();
        await dialog(w.page).getByText(/אין מה לתרגם/).waitFor();
        await dialog(w.page).getByRole('button', { name: 'סגירה' }).click();
        await w.page.getByText(/מוצרים/).first().waitFor();
      });
      await w.ctx.close();
    }
    {
      const w = await open(PHONE, '/store/settings', 'שפות האתר');
      await step('phone: the dialog fits (no side scroll) and passes axe', async () => {
        await w.page.getByRole('button', { name: /תרגום כל האתר — العربية/ }).click();
        await dialog(w.page).getByRole('button', { name: 'להתחיל בתרגום' }).waitFor();
        const [sw, cw] = await w.page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        assert.ok(sw <= cw + 1, `${sw} > ${cw}`);
        await shot(w.page, 'site-translate-dialog-ar-390.png');
        await axe(w.page, 'dialog phone');
      });
      await w.ctx.close();
    }

    // ============================ 3. the quota runs out ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/settings', 'שפות האתר');
      await step('quota exhausted: the run stops cleanly with a message; what was saved stays', async () => {
        ai.quotaAfter = 1;
        await runButton(w.page).click();
        await dialog(w.page).getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await dialog(w.page).getByText(/מכסת ה-AI החודשית של העסק נגמרה/).waitFor({ timeout: 60_000 });
        assert.equal(ai.asks.length, 2, 'nothing asked after the quota answer');
        const n = enItems();
        assert.ok(n > 0 && n < ITEMS, `the first request's products saved (${n})`);
      });
      await w.ctx.close();
    }

    // ============================ 4. "✨ תרגום" in a tab: fills, saves nothing ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, `/store/products/${itemId(3)}`, 'תיאור המוצר');
      await step('a product\'s English tab: "✨ תרגום" fills the empty fields as editable values, nothing is written until "שמירה"', async () => {
        await w.page.getByRole('tab', { name: /English/ }).click();
        const before = writes(/catalog_items/).length;
        await w.page.getByRole('button', { name: '✨ תרגום השדות הריקים באנגלית' }).click();
        await w.page.getByText(/מולאו 2 שדות/).waitFor();
        assert.equal(await w.page.getByLabel('שם — English').inputValue(), 'EN: מוצר 3');
        assert.equal(await w.page.getByLabel('תיאור — English').inputValue(), 'EN: תיאור קצר של מוצר 3');
        assert.equal(writes(/catalog_items/).length, before, 'nothing saved yet');
        assert.deepEqual(item(3).translations, {});
        await w.page.getByLabel('שם — English').fill('Cream three');
        await w.page.getByRole('button', { name: 'שמירה', exact: true }).click();
        await w.page.waitForTimeout(1500);
        assert.deepEqual(item(3).translations, { en: { name: 'Cream three', description: 'EN: תיאור קצר של מוצר 3' } });
        await axe(w.page, 'product tab with the AI button');
      });
      await w.ctx.close();
    }

    // ============================ 5. only the translations are written ============================
    reset(['en', 'ar']);
    {
      const STORY = 'd0000000-0000-4000-8000-0000000004a4';
      const TEAM = 'd0000000-0000-4000-8000-0000000004a5';
      const ESSAY = 'd0000000-0000-4000-8000-0000000004a6';
      const ESSAY_BODY = `${'מאמר ארוך על טיפוח העור. '.repeat(198)}סוף.`;   // ~4,950 characters: its own request, after its title's
      fake.maxRows = 1000;   // PostgREST's cut, as on Supabase
      fake.tables.catalog_collection_items = Array.from({ length: 1200 }, (_, n) => ({ collection_id: COLL, item_id: `f1000000-0000-4000-8000-${String(n).padStart(12, '0')}`, position: n }));
      const products = JSON.stringify(fake.tables.catalog_collection_items);
      const pageRow = (id: string, slug: string, title: string, body: string, translations: Record<string, unknown>) =>
        ({ id, business_id: BIZ, store_id: STORE, kind: 'page', policy: null, slug, title, body, seo_title: '', seo_description: '', published: true, translations, updated_at: '2026-01-01T00:00:00Z' });
      fake.tables.store_pages.push(pageRow(STORY, 'story', 'הסיפור', 'הסיפור שלנו מההתחלה', {}), pageRow(TEAM, 'team', 'הצוות', 'מי אנחנו', { en: { title: 'Our team' } }),
        pageRow(ESSAY, 'essay', 'מאמר', ESSAY_BODY, {}));
      const story = () => fake.tables.store_pages.find((g: any) => g.id === STORY)!;
      // another tab, while the run is on: the story's Hebrew body is rewritten, the contact link now leads elsewhere
      ai.onAsk = (fields) => {
        const v = Object.values(fields);
        if (v.includes('הסיפור שלנו מההתחלה')) story().body = 'סיפור חדש שנכתב בלשונית אחרת';
        if (v.includes('צרו קשר')) fake.tables.store_menus.find((m: any) => m.kind === 'main')!.items[1].href = '/pages/contact-us';
      };
      const w = await open(DESK, '/store/settings', 'שפות האתר');
      await step('Escape while it runs: the dialog says it is stopping at once, then stops', async () => {
        ai.delay = 1500;
        await runButton(w.page).click();
        const d = dialog(w.page);
        await d.getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await d.getByRole('progressbar', { name: 'התקדמות התרגום' }).waitFor();
        await w.page.keyboard.press('Escape');
        await d.getByText(/עוצר אחרי הבקשה הנוכחית/).waitFor({ timeout: 2_000 });
        assert.equal(await d.getByRole('button', { name: 'עוצר…' }).isDisabled(), true);
        await d.getByText(/התרגום הופסק/).waitFor({ timeout: 30_000 });
      });
      await step('only translations written: 1,200 collection products kept, a page changed meanwhile not overwritten, a started page unpublished', async () => {
        ai.delay = 0;
        const d = dialog(w.page);
        await d.getByRole('button', { name: /להמשיך/ }).click();
        await d.getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await d.getByText(/תורגמו ונשמרו/).waitFor({ timeout: 60_000 });
        // the collection: every product as it was (read page by page), nothing written to its products
        assert.ok(log.some((r) => r.method === 'GET' && /catalog_collection_items/.test(r.path) && /offset=1000/.test(r.path)), 'read past the first 1000');
        assert.equal(JSON.stringify(fake.tables.catalog_collection_items), products);
        assert.equal(writes(/catalog_collection_items/).length, 0);
        assert.deepEqual(fake.tables.catalog_collections[0].translations, { en: { title: 'EN: קרמים', description: 'EN: כל הקרמים' } });
        // pages and collections: the translations column only
        for (const r of writes(/store_pages|catalog_collections/)) assert.deepEqual(Object.keys(r.body ?? {}), ['translations'], `${r.method} ${r.path}`);
        // the page changed in another tab: its new Hebrew stays, its body is not filled from the old text, nothing published
        assert.equal(story().body, 'סיפור חדש שנכתב בלשונית אחרת');
        assert.deepEqual(story().translations, { en: { title: 'EN: הסיפור' } });
        // the page someone had started: filled, not published
        assert.deepEqual(fake.tables.store_pages.find((g: any) => g.id === TEAM)!.translations, { en: { title: 'Our team', body: 'EN: מי אנחנו' } });
        // a page whose title and body went in different requests: published once both are there
        const titleAsk = ai.asks.findIndex((a) => Object.values(a.fields).includes('מאמר'));
        const bodyAsk = ai.asks.findIndex((a) => Object.values(a.fields).includes(ESSAY_BODY));
        assert.ok(titleAsk >= 0 && bodyAsk > titleAsk, `title in request ${titleAsk}, body in request ${bodyAsk}`);
        assert.deepEqual(fake.tables.store_pages.find((g: any) => g.id === ESSAY)!.translations, { en: { title: 'EN: מאמר', body: `EN: ${ESSAY_BODY}`, published: true } });
        // an untouched, published page: published in English
        assert.equal(fake.tables.store_pages.find((g: any) => g.id === PAGE)!.translations.en.published, true);
        // the menu link that now leads elsewhere: not filled; the menu as it is now
        assert.deepEqual(fake.tables.store_menus.find((m: any) => m.kind === 'main')!.items,
          [{ label: 'חנות', href: '/products', t: { en: 'Our shop' } }, { label: 'צרו קשר', href: '/pages/contact-us' }]);
        assert.match(await d.evaluate((el: HTMLElement) => el.textContent ?? ''), /השתנה בינתיים/);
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
