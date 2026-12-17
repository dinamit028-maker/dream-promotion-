/**
 * 2.140 QA — the gaps of store-site-translate.e2e.ts, in Chromium against the in-memory Supabase of fake-supabase.ts and a fake AI
 * (each text comes back "EN: <text>" / "AR: <text>"; the server's own check of the answers is tests/store-translate-qa.test.ts):
 *   1. "✨ תרגום" in a design section's English tab (ThemeTr): fills only the empty fields, writes NOTHING until "שמירת טיוטה",
 *      and the saved draft never publishes (the published version is as it was);
 *   2. the menus' "✨ תרגום שמות הקישורים": fills only empty links' words, saves nothing until "שמירת התפריט";
 *   3. a run in English and then in Arabic: a policy never gets `published` in either language, a page does; the design's texts go
 *      to the draft only (the published version and the publish call are untouched); a Hebrew text changed mid-run is never
 *      overwritten (a product's description, a menu link, a page's title — each left empty and said so);
 *   4. a store with no extra languages — and a store with languages but no AI — shows nothing new: design, menus, product, settings;
 *   5. axe and screenshots of the dialog before / during / after a run, 1280 and 390 (to QA_SHOTS), no side scroll, RTL numbers.
 * All fictitious data (example.test). Needs no env; starts `next dev` on port 3265.
 * Run: npx -y tsx tests/e2e/store-site-translate-qa.e2e.ts   Screenshots: QA_SHOTS=<dir> (default tests/e2e/shots)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_SITE_TR_QA_PORT ?? 3265);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';
const SHOTS = process.env.QA_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000005a1';
const OWNER = 'a0000000-0000-4000-8000-0000000005a1';
const STORE = 'c0000000-0000-4000-8000-0000000005a1';
const PAGE = 'd0000000-0000-4000-8000-0000000005a1';
const POLICY = 'd0000000-0000-4000-8000-0000000005a2';
const PUB = '90000000-0000-4000-8000-0000000005a1';
const DRAFT = '90000000-0000-4000-8000-0000000005a2';
const ITEMS = 30;
const itemId = (n: number) => `f0000000-0000-4000-8000-0000000005${String(n).padStart(2, '0')}`;
const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const PAGE_BODY = '## על הקליניקה\nטיפולי עור עדינים. [לתיאום](/pages/contact)\nמייל: {email}';
const POLICY_BODY = 'מחזירים תוך [14 יום — לעדכן].';

const SETTINGS = {
  kit: '', announcement: { enabled: true, text: 'משלוח חינם מעל 200 ₪', href: '' },
  sections: [
    { id: 'hero', type: 'hero', hidden: false, settings: { eyebrow: '', title: 'קליניקה לדוגמה', subtitle: 'טיפולי עור עדינים', primaryLabel: 'לכל הטיפולים', primaryHref: '/collections/all', secondaryLabel: '', secondaryHref: '', image: '' } },
    { id: 'contact', type: 'contact', hidden: false, settings: { title: 'נדבר?', text: 'כתבו לנו' } },
  ],
  i18n: { en: { sections: { hero: { title: 'Typed title' } } } },
};
const PUBLISHED_SETTINGS = { kit: '', sections: [{ id: 'hero', type: 'hero', hidden: false, settings: { title: 'קליניקה לדוגמה', subtitle: 'ישן' } }] };

function seed(languages: string[], items = ITEMS): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const item = (id: string, n: number) => ({ ...base, id, name: `מוצר ${n}`, kind: 'product', price: 100 + n, active: true, sort: n, favorite: false, fav_order: 0,
    image_url: '', track_stock: false, stock_qty: 0, low_stock: 0, has_variants: false, sku: `SKU-${n}`, barcode: '', publish_online: true, track_serials: false,
    description: `תיאור קצר של מוצר ${n}`, slug: `item-${n}`, seo_title: '', seo_description: '', translations: {} });
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '', legal_name: '', street: '', house_no: '', city: '', zip: '' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'קליניקה לדוגמה', status: 'draft', template: 'kit', lang: 'he', slug: 'clinic-demo', email: 'shop@example.test',
      description: 'קליניקה לטיפולי עור', address: '', languages, translations: languages.length ? { en: { name: 'Demo Clinic' }, ar: { name: 'عيادة' } } : {}, created_at: '2026-01-01T00:00:00Z' }],
    store_pages: [
      { id: PAGE, business_id: BIZ, store_id: STORE, kind: 'page', policy: null, slug: 'about', title: 'עלינו', body: PAGE_BODY, seo_title: '', seo_description: '', published: true, translations: {}, updated_at: '2026-01-01T00:00:00Z' },
      { id: POLICY, business_id: BIZ, store_id: STORE, kind: 'policy', policy: 'returns', slug: 'returns', title: 'מדיניות החזרות', body: POLICY_BODY, seo_title: '', seo_description: '', published: true, translations: {}, updated_at: '2026-01-01T00:00:00Z' },
    ],
    store_menus: [{ store_id: STORE, kind: 'main', items: [
      { label: 'חנות', href: '/products', t: { en: 'Our shop' } }, { label: 'צרו קשר', href: '/contact' }, { label: 'אודות', href: '/pages/about' }] },
    { store_id: STORE, kind: 'footer', items: [] }],
    catalog_collections: [], catalog_collection_items: [],
    catalog_items: Array.from({ length: items }, (_, n) => item(itemId(n), n)),
    store_theme_versions: [
      { id: PUB, store_id: STORE, business_id: BIZ, version: 1, status: 'published', template: 'kit', settings: JSON.parse(JSON.stringify(PUBLISHED_SETTINGS)), note: '', published_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
      { id: DRAFT, store_id: STORE, business_id: BIZ, version: 2, status: 'draft', template: 'kit', settings: JSON.parse(JSON.stringify(SETTINGS)), note: '', published_at: null, created_at: '2026-01-02T00:00:00Z' },
    ],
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
  const ai = { asks: [] as { lang: string; fields: Record<string, string> }[], delay: 0, available: true, onAsk: null as null | ((n: number) => void) };
  let browser: any;
  const stop = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stop);
  const reset = (languages: string[], o: { available?: boolean } = {}) => {
    fake = new FakeSupabase(seed(languages), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
    log.length = 0; ai.asks = []; ai.delay = 0; ai.onAsk = null; ai.available = o.available ?? true;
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
      await ctx.route(`${BASE}/api/store/revalidate`, (r: any) => r.fulfill({ json: { ok: true } }));
      await ctx.route(`${BASE}/api/store/preview-token`, (r: any) => r.fulfill({ json: { url: 'https://storefront.test/?preview=x', expires: 2_000_000_000, token: 'x', base: 'https://storefront.test' } }));
      await ctx.route(`${BASE}/api/ai`, async (r: any) => {
        const req = r.request();
        if (req.method() === 'GET') return r.fulfill({ json: { available: ai.available, model: 'test' } });
        const { task, payload } = JSON.parse(req.postData() ?? '{}');
        if (task !== 'storeTranslate') return r.fulfill({ status: 400, json: { code: 'unknown_task' } });
        ai.asks.push({ lang: payload.lang, fields: payload.fields });
        ai.onAsk?.(ai.asks.length);
        if (ai.delay) await new Promise((res) => setTimeout(res, ai.delay));
        const tag = payload.lang === 'ar' ? 'AR' : 'EN';
        return r.fulfill({ json: { translations: Object.fromEntries(Object.entries(payload.fields as Record<string, string>).map(([k, v]) => [k, `${tag}: ${v}`])), rejected: {} } });
      });
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      page.on('pageerror', (e: Error) => errors.push(`${viewport.width}: ${e.message}`));
      page.on('dialog', (d: any) => d.accept());
      await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
      await (typeof ready === 'string' ? page.getByLabel(ready, { exact: true }) : page.getByText(ready)).first().waitFor({ timeout: 180_000 });
      await page.waitForTimeout(600);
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
    const noSideScroll = async (p: any, what: string) => {
      const [sw, cw] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sw <= cw + 1, `${what}: ${sw} > ${cw}`);
    };
    const item = (n: number) => fake.tables.catalog_items.find((i: any) => i.id === itemId(n))!;
    const draftRow = () => fake.tables.store_theme_versions.find((v: any) => v.status === 'draft')!;
    const pubRow = () => fake.tables.store_theme_versions.find((v: any) => v.id === PUB)!;
    const dialog = (p: any) => p.getByRole('dialog');
    const btn = (p: any, lang: 'English' | 'العربية') => p.getByRole('button', { name: new RegExp(`תרגום כל האתר — ${lang}`) });

    // ============================ 1. the design tab's "✨ תרגום" ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/design', /^עמוד הבית$/);
      const p = w.page;
      await step('design: "✨ תרגום" in the hero\'s English tab fills only the empty fields and writes nothing until "שמירת טיוטה"', async () => {
        const hero = p.getByRole('region', { name: 'תרגום: פתיח' });
        assert.equal(await hero.getByLabel('כותרת — English', { exact: true }).inputValue(), 'Typed title');
        const before = writes(/store_theme_versions/).length;
        await hero.getByRole('button', { name: '✨ תרגום השדות הריקים באנגלית' }).click();
        await hero.getByText(/מולאו \d+ שדות/).waitFor();
        assert.equal(await hero.getByLabel('כותרת — English', { exact: true }).inputValue(), 'Typed title', 'the typed title is kept');
        assert.equal(await hero.getByLabel('טקסט — English', { exact: true }).inputValue(), 'EN: טיפולי עור עדינים');
        assert.ok(ai.asks.length === 1 && !Object.values(ai.asks[0].fields).includes('קליניקה לדוגמה'), 'the typed field was not asked for');
        assert.equal(writes(/store_theme_versions/).length, before, 'nothing written yet');
        assert.equal(draftRow().settings.i18n.en.sections.hero.subtitle, undefined);
        await axe(p, 'design tab after the AI fill');
        await p.getByRole('button', { name: 'שמירת טיוטה' }).click();
        await p.getByText('הטיוטה נשמרה').waitFor();
        assert.equal(draftRow().settings.i18n.en.sections.hero.title, 'Typed title');
        assert.equal(draftRow().settings.i18n.en.sections.hero.subtitle, 'EN: טיפולי עור עדינים');
        assert.deepEqual(pubRow().settings, PUBLISHED_SETTINGS, 'the published design is as it was');
        assert.equal(writes(/store_publish_theme/).length, 0, 'never published');
        assert.equal(fake.tables.store_theme_versions.filter((v: any) => v.status === 'published').length, 1);
      });
      await w.ctx.close();
    }

    // ============================ 2. the menus' button ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/navigation', /^תפריט ראשי$/);
      const p = w.page;
      await step('menus: "✨ תרגום שמות הקישורים" fills the empty links\' words only, saves nothing until "שמירת התפריט"', async () => {
        const en = p.locator('input[lang="en"]');
        assert.deepEqual(await en.evaluateAll((els: any[]) => els.slice(0, 3).map((e) => e.value)), ['Our shop', '', '']);
        const before = writes(/store_menus/).length;
        await p.getByRole('button', { name: '✨ תרגום שמות הקישורים באנגלית' }).first().click();
        await p.getByText(/מולאו 2 שדות/).waitFor();
        assert.deepEqual(await en.evaluateAll((els: any[]) => els.slice(0, 3).map((e) => e.value)), ['Our shop', 'EN: צרו קשר', 'EN: אודות']);
        assert.deepEqual(Object.values(ai.asks[0].fields), ['צרו קשר', 'אודות'], 'the filled link was not asked for');
        assert.equal(writes(/store_menus/).length, before, 'nothing saved yet');
        assert.deepEqual(fake.tables.store_menus.find((m: any) => m.kind === 'main')!.items.map((l: any) => l.t?.en), ['Our shop', undefined, undefined]);
        await axe(p, 'menus after the AI fill');
        await p.getByRole('button', { name: 'שמירת התפריט' }).first().click();
        await p.waitForTimeout(1200);
        assert.deepEqual(fake.tables.store_menus.find((m: any) => m.kind === 'main')!.items.map((l: any) => l.t?.en), ['Our shop', 'EN: צרו קשר', 'EN: אודות']);
        // the Arabic button is its own: the English words are not touched
        await p.getByRole('button', { name: '✨ תרגום שמות הקישורים בערבית' }).first().click();
        await p.getByText(/מולאו 3 שדות/).waitFor();
        assert.equal(ai.asks[1].lang, 'ar');
      });
      await w.ctx.close();
    }

    // ============================ 3. policy / theme / mid-run, English then Arabic ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/settings', 'שפות האתר');
      const p = w.page;
      await step('a run in English with the Hebrew changed mid-run: the changed fields are left empty and said so, the rest is saved', async () => {
        ai.onAsk = (n) => {
          if (n !== 1) return;
          item(2).description = 'תיאור ששונה באמצע';
          const main = fake.tables.store_menus.find((m: any) => m.kind === 'main')!;
          main.items = main.items.map((l: any) => (l.label === 'צרו קשר' ? { ...l, label: 'יצירת קשר' } : l));
          fake.tables.store_pages.find((g: any) => g.id === PAGE)!.title = 'עלינו — חדש';
        };
        await btn(p, 'English').click();
        await dialog(p).getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await dialog(p).getByText(/תורגמו ונשמרו/).waitFor({ timeout: 90_000 });
        assert.equal(item(2).translations.en?.description, undefined, 'the product\'s changed Hebrew description got no English');
        assert.equal(item(2).translations.en?.name, 'EN: מוצר 2', 'its other field was saved');
        assert.equal(item(2).description, 'תיאור ששונה באמצע');
        const main = fake.tables.store_menus.find((m: any) => m.kind === 'main')!;
        assert.equal(main.items[1].t?.en, undefined, 'the changed link got no English');
        assert.equal(main.items[1].label, 'יצירת קשר');
        assert.equal(main.items[2].t?.en, 'EN: אודות');
        const page = fake.tables.store_pages.find((g: any) => g.id === PAGE)!;
        assert.equal(page.translations.en?.title, undefined, 'the changed title got no English');
        assert.equal(page.title, 'עלינו — חדש');
        assert.equal(page.translations.en?.body, `EN: ${PAGE_BODY}`);
        await dialog(p).getByText('מה לא תורגם ולמה').click();
        assert.match(await dialog(p).innerText(), /השתנה בינתיים/);
      });
      await step('policy: translated, never published in English; the design only in the draft; nothing published', async () => {
        const policy = fake.tables.store_pages.find((g: any) => g.id === POLICY)!;
        assert.deepEqual(policy.translations.en, { title: 'EN: מדיניות החזרות', body: `EN: ${POLICY_BODY}` });
        assert.equal('published' in (policy.translations.en ?? {}), false);
        // English: the title was changed mid-run, so the language has no title yet — the page is not published in it (needs title + body)
        assert.equal(fake.tables.store_pages.find((g: any) => g.id === PAGE)!.translations.en.published, undefined);
        assert.deepEqual(pubRow().settings, PUBLISHED_SETTINGS);
        assert.equal(draftRow().settings.i18n.en.sections.hero.title, 'Typed title', 'what was typed in the draft is kept');
        assert.ok(JSON.stringify(draftRow().settings.i18n.en).includes('EN: '), 'English went to the draft');
        assert.equal(writes(/store_publish_theme/).length, 0);
        assert.equal(fake.tables.store_theme_versions.length, 2, 'no new version');
      });
      await step('then Arabic: the policy is not published in Arabic either; English untouched; the design still a draft', async () => {
        await dialog(p).getByRole('button', { name: 'סגירה' }).click();
        await btn(p, 'العربية').click();
        await dialog(p).getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await dialog(p).getByText(/תורגמו ונשמרו/).waitFor({ timeout: 90_000 });
        const policy = fake.tables.store_pages.find((g: any) => g.id === POLICY)!;
        assert.deepEqual(policy.translations.ar, { title: 'AR: מדיניות החזרות', body: `AR: ${POLICY_BODY}` });
        assert.equal('published' in policy.translations.ar, false);
        assert.equal('published' in policy.translations.en, false);
        assert.deepEqual(policy.translations.en, { title: 'EN: מדיניות החזרות', body: `EN: ${POLICY_BODY}` }, 'English untouched');
        assert.equal(fake.tables.store_pages.find((g: any) => g.id === PAGE)!.translations.ar.published, true);
        assert.ok(JSON.stringify(draftRow().settings.i18n.ar).includes('AR: '));
        assert.ok(JSON.stringify(draftRow().settings.i18n.en).includes('EN: '), 'English is still in the draft');
        assert.deepEqual(pubRow().settings, PUBLISHED_SETTINGS);
        assert.equal(fake.tables.store_theme_versions.filter((v: any) => v.status === 'published').length, 1);
        assert.equal(writes(/store_publish_theme/).length, 0, 'never published, in either language');
      });
      await w.ctx.close();
    }

    // ============================ 4. nothing new for a store without extra languages / without the AI ============================
    for (const [what, languages, o] of [['no extra languages', [], {}], ['languages but the AI is not set up', ['en', 'ar'], { available: false }]] as const) {
      reset([...languages], o);
      const w = await open(DESK, '/store/design', /^עמוד הבית$/);
      const p = w.page;
      await step(`${what}: no "✨ תרגום" anywhere — design, menus, a product, settings`, async () => {
        const none = async (where: string) => { await p.waitForTimeout(800); assert.equal(await p.getByText(/✨ תרגום/).count(), 0, where); assert.equal(await p.getByRole('button', { name: /✨ תרגום|תרגום השדות|תרגום שמות/ }).count(), 0, where); };
        await none('design');
        if (!languages.length) assert.equal(await p.getByRole('tablist').count(), 0, 'no language tabs');
        await p.goto(`${BASE}/store/navigation`, { waitUntil: 'domcontentloaded' });
        await p.getByText(/^תפריט ראשי$/).first().waitFor({ timeout: 120_000 });
        await none('menus');
        await p.goto(`${BASE}/store/products/${itemId(3)}`, { waitUntil: 'domcontentloaded' });
        await p.getByLabel('תיאור המוצר').first().waitFor({ timeout: 120_000 });
        await none('product');
        await p.goto(`${BASE}/store/settings`, { waitUntil: 'domcontentloaded' });
        await p.getByRole('heading', { name: 'שפות האתר' }).waitFor({ timeout: 120_000 });
        await none('settings');
        assert.equal(ai.asks.length, 0, 'the AI was never asked');
      });
      await w.ctx.close();
    }

    // ============================ 5. the dialog before / during / after — shots + axe ============================
    for (const [vp, tag] of [[DESK, '1280'], [PHONE, '390']] as const) {
      reset(['en', 'ar']);
      const w = await open(vp, '/store/settings', 'שפות האתר');
      const p = w.page;
      await step(`dialog ${tag}: before / during / after — axe, no side scroll, RTL numbers (screenshots)`, async () => {
        await btn(p, 'English').click();
        await dialog(p).getByRole('button', { name: 'להתחיל בתרגום' }).waitFor();
        const text = await dialog(p).innerText();
        assert.match(text, /מוצרים\s*30 \(60 שדות\)/, text);
        assert.equal(await dialog(p).evaluate((el: any) => getComputedStyle(el).direction), 'rtl');
        assert.equal(await dialog(p).locator('bdi[lang="en"]').first().getAttribute('dir'), 'ltr');
        await noSideScroll(p, 'before'); await p.waitForTimeout(400);
        await shot(p, `modal-before-${tag}.png`); await axe(p, `dialog before ${tag}`);
        ai.delay = 2500;
        await dialog(p).getByRole('button', { name: 'להתחיל בתרגום' }).click();
        await dialog(p).getByRole('progressbar', { name: 'התקדמות התרגום' }).waitFor();
        await p.waitForFunction(() => /[1-9] מתוך/.test(document.querySelector('[role=dialog]')?.textContent ?? ''), null, { timeout: 60_000 });
        await noSideScroll(p, 'during'); await p.waitForTimeout(300);
        await shot(p, `modal-during-${tag}.png`); await axe(p, `dialog during ${tag}`);
        ai.delay = 0;
        await dialog(p).getByText(/תורגמו ונשמרו/).waitFor({ timeout: 90_000 });
        assert.match(await dialog(p).innerText(), /מדיניות תורגמה — לבדוק ולפרסם ידנית/);
        await noSideScroll(p, 'after'); await p.waitForTimeout(300);
        await shot(p, `modal-after-${tag}.png`); await axe(p, `dialog after ${tag}`);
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
