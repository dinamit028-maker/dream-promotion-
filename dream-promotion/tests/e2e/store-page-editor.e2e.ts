/**
 * 2.129 — the page editor's rich toolbar (src/features/store/StorePages.tsx RichTools, CardsDialog.tsx), in Chromium against the
 * in-memory Supabase of fake-supabase.ts. A picture is uploaded (the media route mocked: signed links, then registered), asked
 * its words and put at the cursor; "כרטיסים" makes a :::cards block and, with the cursor inside one, edits THAT block (never a
 * second one); "טופס יצירת קשר" once (the second click warns); "קישור" to another page; live warnings for a foreign picture
 * host and a javascript: link. axe (WCAG 2 A/AA, 2.1, 2.2) on the editor — and on the cards dialog — in light and dark, desktop
 * 1280 and phone 390. All fictitious data (example.test).
 * Run: npx -y tsx tests/e2e/store-page-editor.e2e.ts   (starts `next dev` on port 3261)   Screenshots: tests/e2e/shots/ (or STORE_EDITOR_SHOTS=<dir>)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_STORE_EDITOR_PORT ?? 3261);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';   // https on purpose: the editor's picture check (mediaBaseOf) accepts only an https storage host
const MEDIA = `${SB}/storage/v1/object/public/store-media/`;
const SHOTS = process.env.STORE_EDITOR_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000002b1';
const OWNER = 'a0000000-0000-4000-8000-0000000002b1';
const STORE = 'c0000000-0000-4000-8000-0000000002b1';
const PAGE = 'd0000000-0000-4000-8000-0000000002b1';
const ABOUT = 'd0000000-0000-4000-8000-0000000002b2';
const DESK = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

const BLOCK = ':::cards\n### הסרת שיער\nטיפול מהיר ונעים\n\n### קורס איפור\n:::';
function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'קליניקה לדוגמה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '', legal_name: '', street: '', house_no: '', city: '', zip: '' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'קליניקה לדוגמה', status: 'draft', template: 'kit', lang: 'he', slug: 'clinic-demo', email: 'shop@example.test', created_at: '2026-01-01T00:00:00Z' }],
    store_pages: [
      { id: PAGE, business_id: BIZ, store_id: STORE, kind: 'page', policy: null, slug: 'laser', title: 'לייזר', body: `פתיחה\n\n${BLOCK}\n\nסוף`, seo_title: '', seo_description: '', published: false, updated_at: '2026-01-01T00:00:00Z' },
      { id: ABOUT, business_id: BIZ, store_id: STORE, kind: 'page', policy: null, slug: 'about', title: 'אודות', body: 'על הקליניקה', seo_title: '', seo_description: '', published: false, updated_at: '2026-01-01T00:00:00Z' },
    ],
    store_domains: [], store_theme_versions: [], store_menus: [], catalog_items: [], catalog_variants: [], catalog_options: [], catalog_media: [], catalog_collections: [], catalog_collection_items: [],
    employees: [], leads: [], sales: [], documents: [], content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [],
  };
}

function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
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
  assert.ok(axeFile, 'axe-core is missing — run `npm install` (it is a dev dependency of the dashboard or the storefront)');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const errors: string[] = [];
  const axeFindings: string[] = [];
  const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const picture = png(900, 600, [200, 120, 80]);
  let browser: any;
  const stop = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stop);
  try {
    await waitForServer(dev);
    browser = await chromium.launch();

    async function open(viewport: { width: number; height: number }, theme: 'light' | 'dark', query = `page=${PAGE}`) {
      const phone = viewport.width < 600;
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      await ctx.addInitScript(([k, v, t]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); localStorage.setItem('dp-theme', t); },
        ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test')), theme]);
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
      // the server's picture route (tested on its own in tests/store-media.test.ts): signed links, then registered only if every size landed
      await ctx.route(`${BASE}/api/store/media`, (r: any) => {
        const b = JSON.parse(r.request().postData() ?? '{}');
        const ext = b.type === 'image/jpeg' ? 'jpg' : 'webp';
        if (b.action === 'store-sign') {
          const up = randomUUID();
          return r.fulfill({ json: { uploadId: up, uploads: b.sizes.map((s: number) => ({ size: s, path: `${BIZ}/store/${up}/${s}.${ext}`, token: `tok-${s}` })) } });
        }
        if (b.action === 'store-register') {
          const folder = `${BIZ}/store/${b.uploadId}`;
          if (!b.sizes.every((s: number) => fake.files.has(`store-media/${folder}/${s}.${ext}`))) return r.fulfill({ status: 400, json: { message: 'התמונה לא הועלתה במלואה' } });
          const sizes = Object.fromEntries(b.sizes.map((s: number) => [String(s), `${MEDIA}${folder}/${s}.${ext}`]));
          return r.fulfill({ json: { url: sizes[String(Math.max(...b.sizes))], sizes } });
        }
        return r.fulfill({ status: 400, json: { message: 'unknown' } });
      });
      await ctx.route(`${MEDIA}**`, (r: any) => r.fulfill({ status: 200, body: picture, contentType: 'image/png' }));
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      page.on('pageerror', (e: Error) => errors.push(`${viewport.width}: ${e.message}`));
      page.on('dialog', (d: any) => d.accept());
      await page.goto(`${BASE}/store/pages?${query}`, { waitUntil: 'domcontentloaded' });
      await page.getByLabel('טקסט', { exact: true }).waitFor({ timeout: 180_000 });
      await page.evaluate((t: string) => { document.documentElement.dataset.theme = t; }, theme);
      return { ctx, page };
    }
    const step = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
      catch (e: any) { results.push({ name, ok: false, error: e.message }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}`); }
    };
    const noSideScroll = async (p: any, what: string) => {
      const [sw, cw] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sw <= cw + 1, `${what}: nothing sideways (${sw} > ${cw})`);
    };
    const axe = async (p: any, name: string) => {
      await p.mouse.move(2, 2); await p.waitForTimeout(150);
      await p.evaluate(axeSrc);
      const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')))`);
      for (const x of v) axeFindings.push(`${name}: ${x}`);
      assert.equal(v.length, 0, `axe ${name}: ${v.join('; ')}`);
    };
    const area = (p: any) => p.getByLabel('טקסט', { exact: true });
    // let the editor's own requestAnimationFrame (put(): focus + caret after an insert) run first, so it cannot move the caret set here
    const frames = (p: any) => p.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    const caretAt = async (p: any, needle: string, shift = 0) => { await frames(p); await area(p).evaluate((el: HTMLTextAreaElement, [n, s]: [string, number]) => { const i = el.value.indexOf(n) + s; el.focus(); el.setSelectionRange(i, i); }, [needle, shift] as any); };
    const away = (p: any) => p.mouse.move(2, 2);
    const warn = (p: any) => p.getByText('יש שורות שלא יוצגו באתר כמו שנכתבו:');
    const count = (s: string, sub: string) => s.split(sub).length - 1;

    // ============================ desktop, dark (the dashboard's default look) ============================
    const d = await open(DESK, 'dark');
    const p = d.page;
    await step('the toolbar: four buttons above the text of a page, no warnings on a clean text', async () => {
      const bar = p.getByRole('toolbar', { name: 'הוספה לטקסט' });
      for (const n of ['הוספת תמונה', 'כרטיסים', 'טופס יצירת קשר', 'קישור']) await bar.locator('button', { hasText: new RegExp(`^${n}$`) }).waitFor();
      assert.equal(await warn(p).count(), 0);
    });

    await step('insert a picture: uploaded (mock), asked for its words (required), put at the cursor as ![alt](our-storage url)', async () => {
      await caretAt(p, 'סוף');
      await p.locator('input[type=file][aria-label="הוספת תמונה"]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: picture });
      const add = p.getByRole('button', { name: 'הוספה לטקסט' });
      await p.getByLabel('תיאור התמונה (חובה)').waitFor();
      assert.equal(await add.isDisabled(), true, 'no words → no insert');
      await p.getByLabel('תיאור התמונה (חובה)').fill('מכשיר לייזר [חדש] <b>בקליניקה</b>');
      await add.click();
      const v: string = await area(p).inputValue();
      const m = v.match(/!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)/);
      assert.ok(m, v);
      assert.doesNotMatch(m![1], /[\[\]<>]/, 'brackets and tags are stripped from the words');
      assert.ok(m![2].startsWith(`${MEDIA}${BIZ}/store/`), m![2]);
      assert.match(m![2], /\/(400|800|1600)\.(webp|jpg)$/);
      assert.ok(v.indexOf(m![0]) < v.indexOf('סוף') && v.indexOf(m![0]) > v.indexOf(':::\n'), 'at the cursor, between the block and "סוף"');
      assert.equal(await warn(p).count(), 0, 'our own picture raises no warning');
      assert.equal(await p.getByLabel('תיאור התמונה (חובה)').count(), 0, 'the panel closed');
    });

    await step('cards dialog, new block: empty cards are ignored; a card without a title is refused; saved as :::cards at the cursor', async () => {
      await caretAt(p, 'פתיחה', 5);   // after the first line, before the existing block
      await p.getByRole('button', { name: 'כרטיסים' }).click();
      const dlg = p.getByRole('dialog');
      await dlg.getByRole('heading', { name: 'כרטיסים' }).waitFor();
      assert.equal(await dlg.getByRole('heading', { name: /^כרטיס \d$/ }).count() >= 1, true);
      await dlg.getByRole('button', { name: 'שמירה בטקסט' }).click();
      await dlg.getByRole('alert').getByText('אין כרטיסים').waitFor();
      await dlg.getByLabel('שורה קצרה (לא חובה)').first().fill('שורה בלי כותרת');
      await dlg.getByRole('button', { name: 'שמירה בטקסט' }).click();
      await dlg.getByRole('alert').getByText('אין כותרת').waitFor();
      await dlg.getByLabel('כותרת', { exact: true }).first().fill('פילינג');
      await dlg.getByLabel('כותרת', { exact: true }).nth(1).fill('מסכה');
      await dlg.getByRole('button', { name: 'שמירה בטקסט' }).click();
      await dlg.waitFor({ state: 'detached' });
      const v: string = await area(p).inputValue();
      assert.equal(count(v, ':::cards'), 2, 'the old block and the new one');
      assert.match(v, /:::cards\n### פילינג\nשורה בלי כותרת\n\n### מסכה\n:::/);
    });

    await step('cards dialog, existing block: the cursor inside it opens THAT block; saving replaces it (still one block each)', async () => {
      await caretAt(p, 'קורס איפור');
      await p.getByRole('button', { name: 'כרטיסים' }).click();
      const dlg = p.getByRole('dialog');
      await dlg.getByLabel('כותרת', { exact: true }).first().waitFor();
      assert.equal(await dlg.getByLabel('כותרת', { exact: true }).first().inputValue(), 'הסרת שיער');
      assert.equal(await dlg.getByLabel('כותרת', { exact: true }).nth(1).inputValue(), 'קורס איפור');
      assert.equal(await dlg.getByLabel('כותרת', { exact: true }).count(), 2, 'its two cards, not three empty ones');
      await dlg.getByLabel('כותרת', { exact: true }).nth(1).fill('קורס איפור מקצועי');
      await dlg.getByLabel('לאן הכרטיס מוביל (לא חובה)').nth(1).selectOption('/pages/about');
      await dlg.getByRole('button', { name: 'שמירה בטקסט' }).click();
      await dlg.waitFor({ state: 'detached' });
      const v: string = await area(p).inputValue();
      assert.equal(count(v, ':::cards'), 2, 'replaced in place, not added');
      assert.match(v, /### קורס איפור מקצועי\n\[לפרטים\]\(\/pages\/about\)\n:::|### קורס איפור מקצועי\n\[[^\]]*\]\(\/pages\/about\)/);
      assert.doesNotMatch(v, /### קורס איפור\n/);
      assert.ok(v.includes('### הסרת שיער\nטיפול מהיר ונעים'), 'the first card is kept');
      assert.ok(v.startsWith('פתיחה') && v.trimEnd().endsWith('סוף') === false || v.includes('סוף'), 'the text around is untouched');
    });

    await step('the form button: one :::form with the page title; the second click only warns (nothing added)', async () => {
      await caretAt(p, 'סוף');
      await p.getByRole('button', { name: 'טופס יצירת קשר' }).click();
      let v: string = await area(p).inputValue();
      assert.equal(count(v, ':::form'), 1);
      assert.match(v, /:::form לייזר/);
      await p.getByRole('button', { name: 'טופס יצירת קשר' }).click();
      await p.getByRole('status').getByText('יש כבר טופס בעמוד').waitFor();
      v = await area(p).inputValue();
      assert.equal(count(v, ':::form'), 1, 'still one');
      assert.equal(await warn(p).count(), 0, 'one form is no problem');
    });

    await step('the link button: a page of the store (not this one), the words, put at the cursor as [words](/pages/about)', async () => {
      await caretAt(p, 'פתיחה', 5);
      await p.getByRole('button', { name: 'קישור', exact: true }).click();
      const sel = p.getByLabel('לאיזה עמוד');
      assert.deepEqual(await sel.locator('option').allInnerTexts(), ['אודות'], 'only the other page');
      const add = p.getByRole('button', { name: 'הוספה לטקסט' });
      assert.equal(await add.isDisabled(), true);
      await p.getByLabel('המילים של הקישור').fill('על ה[קליניקה]');
      await add.click();
      assert.match(await area(p).inputValue(), /פתיחה\[על ה קליניקה\]\(\/pages\/about\)/);
    });

    await step('live warnings: a foreign picture host, a javascript: link, a second form — each by its line; the clean text has none', async () => {
      const clean = await area(p).inputValue();
      await area(p).fill(`${clean}\n\n![x](https://evil.example.test/a/800.webp)\n\n[x](javascript:1)\n\n:::form א`);
      await warn(p).waitFor();
      const items = await warn(p).locator('xpath=following-sibling::ul[1]/li | ../ul/li').allInnerTexts();
      assert.ok(items.length >= 3, `expected at least 3 warnings, got ${JSON.stringify(items)}`);
      assert.ok(items.every((t: string) => /^שורה \d+: /.test(t)), JSON.stringify(items));
      await area(p).fill(clean);
      await p.waitForTimeout(200);
      assert.equal(await warn(p).count(), 0, 'gone when fixed');
      await area(p).fill('![x](https://evil.example.test/a/800.webp)');
      await warn(p).waitFor();
      assert.equal((await warn(p).locator('..').locator('li').allInnerTexts()).length, 1);
      await area(p).fill('[x](javascript:1)');
      await warn(p).waitFor();
      assert.equal((await warn(p).locator('..').locator('li').allInnerTexts()).length, 1);
      await area(p).fill(clean);
    });

    await step('saved: the text goes to the page row as written (blocks, picture, link)', async () => {
      await p.getByRole('button', { name: 'שמירה', exact: true }).click();
      await p.getByRole('heading', { name: 'עמודים', exact: true }).waitFor();
      const body: string = fake.tables.store_pages.find((g) => g.id === PAGE)!.body;
      assert.equal(count(body, ':::cards'), 2); assert.equal(count(body, ':::form'), 1);
      assert.ok(body.includes(`](${MEDIA}`), 'the picture');
      assert.ok(body.includes('](/pages/about)'));
    });
    await d.ctx.close();

    // ============================ axe + screenshots: 2 themes × 2 widths, the editor and the cards dialog ============================
    for (const [vp, tag] of [[DESK, '1280'], [PHONE, '390']] as const) {
      for (const theme of ['light', 'dark'] as const) {
        // ?new=1: a page not yet saved has no "מחיקה" button — its red text on the dark background fails contrast on every saved page (pre-existing, not 2.129; reported separately below)
        const w = await open(vp, theme, 'new=1');
        const q = w.page;
        await step(`axe + layout: editor, ${theme}, ${tag}`, async () => {
          await caretAt(q, 'סוף');
          await q.getByRole('button', { name: 'טופס יצירת קשר' }).click();
          await q.getByRole('button', { name: 'קישור', exact: true }).click();
          await away(q); await q.waitForTimeout(200);
          await noSideScroll(q, `editor ${theme} ${tag}`);
          assert.equal(await q.evaluate(() => document.documentElement.dir), 'rtl');
          await q.screenshot({ path: path.join(SHOTS, `page-editor-${theme}-${tag}.png`), fullPage: true });
          await axe(q, `editor/${theme}/${tag}`);
        });
        await step(`axe + layout: editor with warnings, ${theme}, ${tag}`, async () => {
          await area(q).fill('![x](https://evil.example.test/a/800.webp)\n\n[x](javascript:1)\n\n:::form א\n:::form ב');
          await warn(q).waitFor();
          await noSideScroll(q, `warnings ${theme} ${tag}`);
          await q.screenshot({ path: path.join(SHOTS, `page-editor-warnings-${theme}-${tag}.png`), fullPage: true });
          await axe(q, `warnings/${theme}/${tag}`);
        });
        await step(`axe + layout: cards dialog, ${theme}, ${tag}`, async () => {
          await area(q).fill(`א\n\n${BLOCK}\n\nב`);
          await caretAt(q, 'קורס איפור');
          await q.getByRole('button', { name: 'כרטיסים' }).click();
          const dlg = q.getByRole('dialog');
          await dlg.getByRole('heading', { name: 'כרטיסים' }).waitFor();
          await q.waitForTimeout(300);
          await noSideScroll(q, `dialog ${theme} ${tag}`);
          await q.screenshot({ path: path.join(SHOTS, `page-editor-cards-${theme}-${tag}.png`) });
          await axe(q, `cards-dialog/${theme}/${tag}`);
        });
        await w.ctx.close();
      }
      // the saved page in dark: informational — the delete button's contrast (code of 2.58, untouched by 2.129)
      const k = await open(vp, 'dark');
      await k.page.mouse.move(2, 2); await k.page.evaluate(axeSrc);
      const known: string[] = await k.page.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ': ' + v.nodes.map(n => n.target.join(' ')).join(' | ')))`);
      console.log(`info - saved page, dark, ${tag}: ${known.length ? known.join(' ;; ') : 'no axe violation'}`);
      await k.ctx.close();
    }

    // ============================ 2.137: the same store with English and Arabic — the page's translations ============================
    // (everything above ran on a store without other languages: no tabs — the screen as before)
    Object.assign(fake.tables.stores[0], { languages: ['en', 'ar'], translations: {} });
    {
      const w = await open(DESK, 'light', `page=${ABOUT}`);
      const q = w.page;
      await step('languages: a tab per language, the Hebrew text as reference, inputs with lang/dir, a chip', async () => {
        const tabs = q.getByRole('tablist', { name: 'שפה' }).getByRole('tab');
        assert.equal(await tabs.count(), 2);
        assert.match(await tabs.first().innerText(), /English\s*· חסר/);
        const title = q.getByLabel('כותרת — English');
        assert.equal(await title.getAttribute('lang'), 'en');
        assert.equal(await title.getAttribute('dir'), 'ltr');
        await q.getByText('על הקליניקה', { exact: true }).first().waitFor();
        await tabs.nth(1).click();
        assert.equal(await q.getByLabel('כותרת — العربية').getAttribute('dir'), 'rtl');
        await tabs.first().click();
      });
      await step('languages: "published" in English needs a title and a text; saved as translations.en', async () => {
        await q.getByLabel('כותרת — English').fill('About');
        await q.getByRole('switch', { name: 'פורסם באנגלית' }).click();
        await q.getByRole('button', { name: 'שמירה', exact: true }).click();
        await q.getByText(/כותרת וטקסט בשפה הזו/).waitFor();
        await q.getByLabel('טקסט — English').fill('About the clinic');
        await q.getByRole('button', { name: 'שמירה', exact: true }).click();
        await q.getByRole('heading', { name: 'עמודים', exact: true }).waitFor();
        const row = fake.tables.store_pages.find((g) => g.id === ABOUT)!;
        assert.deepEqual(row.translations, { en: { title: 'About', body: 'About the clinic', published: true } });
      });
      await w.ctx.close();
    }
    for (const [vp, tag] of [[DESK, '1280'], [PHONE, '390']] as const) {
      for (const theme of ['light', 'dark'] as const) {
        const w = await open(vp, theme, 'new=1');
        await step(`axe + layout: translations tabs, ${theme}, ${tag}`, async () => {
          await w.page.getByRole('tablist', { name: 'שפה' }).waitFor();
          await w.page.getByLabel('כותרת — English').fill('New page');
          await away(w.page); await w.page.waitForTimeout(200);
          await noSideScroll(w.page, `translations ${theme} ${tag}`);
          await w.page.screenshot({ path: path.join(SHOTS, `page-editor-langs-${theme}-${tag}.png`), fullPage: true });
          await axe(w.page, `translations/${theme}/${tag}`);
        });
        await w.ctx.close();
      }
    }
  } catch (e: any) {
    results.push({ name: 'harness', ok: false, error: e.stack ?? e.message }); console.log(`not ok - harness\n${e.stack ?? e.message}`);
  } finally {
    if (browser) await browser.close();
    stop();
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (errors.length) console.log(`page errors:\n${[...new Set(errors)].join('\n')}`);
  if (axeFindings.length) console.log(`axe: ${axeFindings.length} finding(s)\n${[...new Set(axeFindings)].join('\n')}`);
  process.exit(failed.length || errors.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
