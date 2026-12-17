/**
 * 2.138 QA — the design's translations (settings.i18n) beyond the builder's own e2e: what a structure change does to them
 * (a list's row removed / the list reset to the template's text, a column with blocks deleted, a section deleted, duplicated and
 * undone), the visual editor on /ar (its words are i18n.ar — the Hebrew and the English untouched), the size-cap sentence, and
 * screenshots + axe of the design editor (English tab) and the visual editor (Arabic), phone and desk.
 * All fictitious data (example.test). Starts `next dev` on port 3264.
 * Run: npx -y tsx tests/e2e/store-design-tr-qa.e2e.ts   Screenshots: TR_SHOTS=<dir> (default tests/e2e/shots)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_DESIGN_TR_QA_PORT ?? 3264);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';
const SHOTS = process.env.TR_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000003c1';
const OWNER = 'a0000000-0000-4000-8000-0000000003c1';
const STORE = 'c0000000-0000-4000-8000-0000000003c1';
const VER = 'd0000000-0000-4000-8000-0000000003c1';
const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

const HE_STEPS = ['קובעים', 'מגיעים', 'נהנים'];
const EN_STEPS = ['Book', 'Come', 'Enjoy'];
const AR_STEPS = ['احجزوا', 'تعالوا', 'استمتعوا'];
const settings = () => ({
  kit: '', announcement: { enabled: true, text: 'משלוח חינם', href: '' },
  sections: [
    { id: 'hero', type: 'hero', hidden: false, settings: { eyebrow: '', title: 'קליניקה לדוגמה', subtitle: 'טיפולי עור עדינים', primaryLabel: 'לכל הטיפולים', primaryHref: '/collections/all', secondaryLabel: '', secondaryHref: '', image: '' } },
    { id: 'steps', type: 'steps', hidden: false, settings: { title: 'איך זה עובד', items: HE_STEPS.map((t) => ({ title: t, text: `${t} — הסבר` })) } },
    { id: 'custom-1', type: 'custom', hidden: false, settings: {}, columns: [
      { id: 'c1', span: 6, blocks: [{ id: 'b1', type: 'heading', settings: { text: 'כותרת בלוק', size: 'l' } }] },
      { id: 'c2', span: 6, blocks: [{ id: 'b2', type: 'paragraph', settings: { text: 'פסקה בלוק' } }] },
    ] },
  ],
  i18n: {
    en: { announcement: { text: 'Free shipping' }, sections: {
      hero: { title: 'Demo clinic' },
      steps: { title: 'How', items: EN_STEPS.map((t) => ({ title: t, text: `${t} text` })) },
      'custom-1': { blocks: { b1: { text: 'Block title' }, b2: { text: 'Block para' } } } } },
    ar: { sections: { hero: { title: 'عيادة' }, steps: { items: AR_STEPS.map((t) => ({ title: t })) } } },
  },
});
/** a design far over 200000 bytes with its translations (store_theme_versions.settings cap) */
const hugeSettings = () => {
  const faq = (id: string) => ({ id, type: 'faq', hidden: false, settings: { title: 'שאלות', items: Array.from({ length: 12 }, (_, i) => ({ q: `שאלה ${i}`, a: 'ת'.repeat(1200) })) } });
  const ids = ['faq1', 'faq2', 'faq3', 'faq4'];
  const tr = (ch: string) => Object.fromEntries(ids.map((id) => [id, { items: Array.from({ length: 12 }, () => ({ a: ch.repeat(1200) })) }]));
  return { kit: '', announcement: { enabled: false, text: '', href: '' }, sections: ids.map(faq), i18n: { en: { sections: tr('x') }, ar: { sections: tr('ع') } } };
};

function seed(languages: string[], s: unknown): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '', legal_name: '', street: '', house_no: '', city: '', zip: '' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'קליניקה לדוגמה', status: 'draft', template: 'kit', lang: 'he', slug: 'clinic-demo', email: 'shop@example.test', description: '',
      languages, translations: {}, created_at: '2026-01-01T00:00:00Z' }],
    store_theme_versions: [{ id: VER, store_id: STORE, business_id: BIZ, version: 1, status: 'draft', template: 'kit', settings: JSON.parse(JSON.stringify(s)), note: '',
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

/** a tap on the editor's frame where the person sees it (the frame is scaled) */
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
  let fake = new FakeSupabase(seed([], settings()), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const frameLoads: string[] = [];
  let browser: any;
  const stop = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stop);
  const reset = (languages: string[], s: unknown = settings()) => { fake = new FakeSupabase(seed(languages, s), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' }); frameLoads.length = 0; };
  const draft = () => (fake.tables.store_theme_versions ?? []).find((v: any) => v.status === 'draft')!.settings;
  const sec = (id: string) => draft().sections.find((s: any) => s.id === id);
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
      // the store's page in the frame: "ready" with its path (/en, /ar), and a title typed in place (the hero's or the steps')
      await ctx.route('https://storefront.test/**', (r: any) => {
        frameLoads.push(r.request().url());
        return r.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html dir="rtl" lang="he"><head><title>האתר</title></head><body><main>
          <button id="title">הכותרת</button> <button id="steps">איך</button>
          <script>
            const send = (m) => parent.postMessage(m, ${JSON.stringify(BASE)});
            const lang = location.pathname.startsWith('/en') ? 'en' : location.pathname.startsWith('/ar') ? 'ar' : 'he';
            const words = { he: 'כותרת שנערכה', en: 'Edited on the page', ar: 'عنوان معدل في الصفحة' };
            send({ type: 'ready', path: location.pathname });
            document.getElementById('title').onclick = () => send({ type: 'text', section: 'hero', field: 'title', value: words[lang] });
            document.getElementById('steps').onclick = () => send({ type: 'text', section: 'steps', field: 'title', value: words[lang] });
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
    const CLASSIC = /^עמוד הבית$/;
    const VISUAL = /^עריכה על האתר$/;
    const saveDraft = async (p: any) => { await p.getByRole('button', { name: 'שמירת טיוטה' }).click(); await p.getByText('הטיוטה נשמרה').waitFor(); };
    const stepsTitleOf = (en: any[], he: any[]) => he.map((r, i) => `${r.title}=${en[i]?.title ?? '-'}`);

    // ============================ the classic editor: structure changes ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/design', CLASSIC);
      const p = w.page;
      await step('classic: a row removed — English AND Arabic words follow their rows (never on another row), the other texts of the row too', async () => {
        await p.getByRole('button', { name: /^איך זה עובד/ }).first().click();
        await p.getByRole('button', { name: 'הסרה' }).nth(0).click();   // the first row ("קובעים")
        await saveDraft(p);
        assert.deepEqual(sec('steps').settings.items.map((r: any) => r.title), ['מגיעים', 'נהנים']);
        assert.deepEqual(draft().i18n.en.sections.steps.items, [{ title: 'Come', text: 'Come text' }, { title: 'Enjoy', text: 'Enjoy text' }]);
        assert.deepEqual(draft().i18n.ar.sections.steps.items, [{ title: 'تعالوا' }, { title: 'استمتعوا' }]);
        assert.equal(draft().i18n.en.sections.steps.title, 'How', 'the list change leaves the section title\'s translation');
      });
      await step('classic: a row added at the end keeps every other row\'s words; the new row has none', async () => {
        await p.getByRole('button', { name: '+ שלב' }).click();
        await p.getByLabel('שלב', { exact: true }).last().fill('חוזרים');
        await saveDraft(p);
        assert.deepEqual(draft().i18n.en.sections.steps.items, [{ title: 'Come', text: 'Come text' }, { title: 'Enjoy', text: 'Enjoy text' }]);
        assert.equal(sec('steps').settings.items.length, 3);
      });
      await step('classic: "חזרה לטקסט של התבנית" replaces the list — a translation never lands on a row with other words', async () => {
        await p.getByRole('button', { name: /חזרה לטקסט של (התבנית|הערכה)/ }).first().click();
        await saveDraft(p);
        const rows = (sec('steps').settings.items ?? []) as any[];
        const en = (draft().i18n?.en?.sections?.steps?.items ?? []) as any[];
        const ar = (draft().i18n?.ar?.sections?.steps?.items ?? []) as any[];
        const enOf: Record<string, string> = Object.fromEntries(HE_STEPS.map((h, i) => [h, EN_STEPS[i]]));
        const arOf: Record<string, string> = Object.fromEntries(HE_STEPS.map((h, i) => [h, AR_STEPS[i]]));
        rows.forEach((r, i) => {
          if (en[i]?.title) assert.equal(en[i].title, enOf[r.title], `English "${en[i].title}" sits on "${r.title}"`);
          if (ar[i]?.title) assert.equal(ar[i].title, arOf[r.title], `Arabic "${ar[i].title}" sits on "${r.title}"`);
        });
        console.log(`  info - after the reset (rows=${rows.length}, en=${JSON.stringify(en)}): ${stepsTitleOf(en, rows).join(' | ')}`);
      });
      await w.ctx.close();
    }
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/design', CLASSIC);
      const p = w.page;
      await step('classic: a column deleted — its blocks\' translations go, the other block\'s stay', async () => {
        await p.getByRole('button', { name: /^חלק חופשי|^custom/i }).first().click().catch(() => undefined);
        const del = p.getByRole('button', { name: 'למחוק את עמודה 1' });
        if (!(await del.count())) { // open the custom section's row by its label
          await p.locator('ol >> text=/חלק חופשי|בלוקים|עמודות/').first().click();
        }
        await p.getByRole('button', { name: 'למחוק את עמודה 1' }).click();
        await saveDraft(p);
        assert.deepEqual(draft().i18n.en.sections['custom-1'], { blocks: { b2: { text: 'Block para' } } });
        assert.equal(draft().i18n.ar?.sections?.['custom-1'], undefined);
      });
      await w.ctx.close();
    }

    // ============================ the size cap ============================
    reset(['en', 'ar'], hugeSettings());
    {
      const w = await open(DESK, '/store/design', CLASSIC);
      await step('size cap: a design with its translations over 200000 bytes is not saved — a Hebrew sentence, nothing written', async () => {
        const before = JSON.stringify(draft()).length;
        await w.page.getByRole('button', { name: /^שאלות/ }).first().click();
        await w.page.getByLabel('כותרת', { exact: true }).first().fill('שאלות נפוצות');
        await w.page.getByRole('button', { name: 'שמירת טיוטה' }).click();
        await w.page.getByText('העיצוב עם התרגומים ארוך מדי לשמירה').waitFor();
        assert.equal(JSON.stringify(draft()).length, before, 'the stored draft is untouched');
        assert.equal(await w.page.getByText('הטיוטה נשמרה').count(), 0);
      });
      await w.ctx.close();
    }

    // ============================ the visual editor ============================
    reset(['en', 'ar']);
    {
      const w = await open(DESK, '/store/design?visual=1', VISUAL);
      const p = w.page;
      const pick = p.getByRole('group', { name: 'שפת האתר בחלון' });
      await step('visual /ar: a title typed on the page is i18n.ar — the Hebrew and the English untouched', async () => {
        await p.frameLocator('iframe[title^="האתר"]').locator('#title').waitFor();
        await pick.getByRole('button', { name: 'العربية' }).click();
        await until(p, () => /^https:\/\/storefront\.test\/ar\?edit=/.test(frameLoads.at(-1) ?? ''), `the frame on /ar (${frameLoads.at(-1)})`);
        await p.getByText('החלון מציג את האתר בערבית').waitFor();
        await tapFrame(p, '#title');
        await until(p, () => draft().i18n?.ar?.sections?.hero?.title === 'عنوان معدل في الصفحة', 'saved as the Arabic title');
        assert.equal(sec('hero').settings.title, 'קליניקה לדוגמה');
        assert.equal(draft().i18n.en.sections.hero.title, 'Demo clinic');
        const tr = p.getByRole('region', { name: 'תרגום: פתיח' });
        const f = tr.getByLabel('כותרת — العربية', { exact: true });
        assert.equal(await f.inputValue(), 'عنوان معدل في الصفحة'); assert.equal(await f.getAttribute('dir'), 'rtl'); assert.equal(await f.getAttribute('lang'), 'ar');
      });
      await step('visual: undo of a typed Arabic title puts the old Arabic title back (translations are in the history)', async () => {
        await p.getByRole('button', { name: /ביטול הפעולה האחרונה/ }).click();
        await until(p, () => draft().i18n?.ar?.sections?.hero?.title === 'عيادة', `back to the old title (${JSON.stringify(draft().i18n?.ar?.sections?.hero)})`);
        await p.getByRole('button', { name: /חזרה על הפעולה/ }).click();
        await until(p, () => draft().i18n?.ar?.sections?.hero?.title === 'عنوان معدل في الصفحة', 'redo');
      });
      await step('visual: duplicate a section — the copy has the translations too; the copy deleted → gone', async () => {
        await tapFrame(p, '#steps');
        await p.getByRole('button', { name: 'שכפול' }).click();
        await until(p, () => draft().sections.length === 4, 'a copy was added');
        const copy = draft().sections.find((s: any) => s.type === 'steps' && s.id !== 'steps')!;
        const en = draft().i18n.en.sections;
        assert.deepEqual(en[copy.id].items, en.steps.items, 'the copy has the English rows');
        assert.deepEqual(draft().i18n.ar.sections[copy.id].items, draft().i18n.ar.sections.steps.items, 'and the Arabic');
        // the copy is selected: delete it
        await p.getByRole('button', { name: 'מחיקה' }).first().click();
        await until(p, () => draft().sections.length === 3, 'the copy deleted');
        assert.equal(draft().i18n.en.sections[copy.id], undefined, 'its English words are gone');
        assert.equal(draft().i18n.ar.sections[copy.id], undefined, 'its Arabic words are gone');
        assert.ok(draft().i18n.en.sections.steps.items.length === 3, 'the original keeps its words');
      });
      await step('visual: delete a section, then undo — its translations come back, whole', async () => {
        await tapFrame(p, '#steps');
        await p.getByRole('button', { name: 'מחיקה' }).first().click();
        await until(p, () => draft().sections.length === 2, 'the section deleted');
        assert.equal(draft().i18n.en.sections.steps, undefined, 'English words of the deleted section gone');
        assert.equal(draft().i18n.ar.sections.steps, undefined, 'Arabic words gone');
        await p.getByRole('button', { name: /ביטול הפעולה האחרונה/ }).click();
        await until(p, () => draft().sections.length === 3, 'undone');
        await until(p, () => draft().i18n?.en?.sections?.steps?.items?.length === 3, `English rows back (${JSON.stringify(draft().i18n?.en?.sections?.steps)})`);
        assert.deepEqual(draft().i18n.ar.sections.steps.items.map((r: any) => r.title), AR_STEPS);
        assert.equal(draft().i18n.en.sections.steps.title, 'How');
      });
      await step('visual: Hebrew again — the page edits the Hebrew title as before and the translations stay', async () => {
        await pick.getByRole('button', { name: 'עברית' }).click();
        await until(p, () => /^https:\/\/storefront\.test\/\?edit=/.test(frameLoads.at(-1) ?? ''), 'the frame on /');
        await tapFrame(p, '#title');
        await until(p, () => sec('hero').settings.title === 'כותרת שנערכה', 'Hebrew title');
        assert.equal(draft().i18n.en.sections.hero.title, 'Demo clinic');
        assert.equal(draft().i18n.ar.sections.hero.title, 'عنوان معدל في الصفحة'.replace('معدל', 'معدل'));
      });
      await w.ctx.close();
    }

    // ============================ screenshots + axe ============================
    reset(['en', 'ar']);
    for (const [vp, tag] of [[PHONE, '390'], [DESK, '1280']] as const) {
      {
        const w = await open(vp, '/store/design', CLASSIC);
        await step(`shots + axe: the design editor, English tab, ${tag}`, async () => {
          const hero = w.page.getByRole('region', { name: 'תרגום: פתיח' });
          assert.equal(await hero.getByRole('tab', { name: /English/ }).getAttribute('aria-selected'), 'true');
          const f = hero.getByLabel('כותרת — English', { exact: true });
          assert.equal(await f.getAttribute('dir'), 'ltr'); assert.equal(await f.inputValue(), 'Demo clinic');
          await hero.scrollIntoViewIfNeeded();
          await noSideScroll(w.page, `design ${tag}`);
          await shot(w.page, `design-en-tab-${tag}.png`);
          await axe(w.page, `design en ${tag}`);
        });
        await w.ctx.close();
      }
      {
        const w = await open(vp, '/store/design?visual=1', VISUAL);
        await step(`shots + axe: the visual editor on /ar, ${tag}`, async () => {
          await w.page.getByRole('group', { name: 'שפת האתר בחלון' }).getByRole('button', { name: 'العربية' }).click();
          await until(w.page, () => /^https:\/\/storefront\.test\/ar\?edit=/.test(frameLoads.at(-1) ?? ''), 'the frame on /ar');
          await w.page.getByText('החלון מציג את האתר בערבית').waitFor();
          await tapFrame(w.page, '#title');
          await w.page.getByRole('region', { name: 'תרגום: פתיח' }).getByLabel('כותרת — العربية', { exact: true }).waitFor();
          await noSideScroll(w.page, `visual ar ${tag}`);
          await shot(w.page, `visual-ar-${tag}.png`);
          await axe(w.page, `visual ar ${tag}`);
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
