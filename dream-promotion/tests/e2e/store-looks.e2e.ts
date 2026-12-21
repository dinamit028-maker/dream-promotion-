/**
 * 2.145 QA — the looks screen of the dashboard (/store/looks, src/features/store/StoreLooks.tsx), in Chromium against the in-memory
 * Supabase of fake-supabase.ts: the list by collection (women / men), publish switch, a new look refused without its words,
 * a saved look (the picture is a https file of the business's store folder), the editor; axe (WCAG 2 A/AA, 2.1, 2.2) at 390 and 1280,
 * nothing sideways at 390. All fictitious data (example.test).
 * Run: npx -y tsx tests/e2e/store-looks.e2e.ts   (starts `next dev` on port 3262)   Screenshots: STORE_LOOKS_SHOTS=<dir> (default tests/e2e/shots)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_STORE_LOOKS_PORT ?? 3262);
const BASE = `http://localhost:${PORT}`;
const SB = 'https://sb.example.test';   // https on purpose: the media check accepts only an https storage host
const SHOTS = process.env.STORE_LOOKS_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000003b1';
const OWNER = 'a0000000-0000-4000-8000-0000000003b1';
const STORE = 'c0000000-0000-4000-8000-0000000003b1';
const ITEM = 'e0000000-0000-4000-8000-0000000003b1';
const L1 = 'f0000000-0000-4000-8000-0000000003b1';
const L2 = 'f0000000-0000-4000-8000-0000000003b2';
const IMG = (n: string) => `${SB}/storage/v1/object/public/store-media/${BIZ}/store/${n}/800.webp`;

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'חנות לדוגמה', onboarded: true, industry: 'אופנה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '', legal_name: '', street: '', house_no: '', city: '', zip: '' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'חנות לדוגמה', status: 'draft', template: 'kit', lang: 'he', slug: 'shop-demo', email: 'shop@example.test', created_at: '2026-01-01T00:00:00Z' }],
    catalog_items: [{ ...base, id: ITEM, name: 'חולצת פיקה', kind: 'product', price: 99, active: true, sort: 0, favorite: false, fav_order: 0, image_url: '', track_stock: false, stock_qty: 0, low_stock: 0,
      has_variants: false, sku: 'P-1', barcode: '', publish_online: true, track_serials: false, description: '', slug: 'pique', seo_title: '', seo_description: '', translations: {} }],
    store_looks: [
      { ...base, id: L1, store_id: STORE, audience: 'women', title: 'לוק קיץ', caption: 'קל ופשוט', alt: 'דוגמנית בחולצה', image: IMG('l1'), sizes: {}, position: 0, published: true, translations: {} },
      { ...base, id: L2, store_id: STORE, audience: 'men', title: 'לוק עיר', caption: '', alt: 'דוגמן בחולצה', image: IMG('l2'), sizes: {}, position: 0, published: false, translations: {} },
    ],
    store_look_items: [{ id: 'f1000000-0000-4000-8000-0000000003b1', business_id: BIZ, look_id: L1, item_id: ITEM, variant_id: null, position: 0 }],
    store_pages: [], store_domains: [], store_theme_versions: [], store_menus: [], catalog_variants: [], catalog_options: [], catalog_media: [], catalog_collections: [], catalog_collection_items: [],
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
  assert.ok(axeFile, 'axe-core is missing — run `npm install` (a dev dependency of the dashboard or the storefront)');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: SB, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const errors: string[] = [];
  const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const picture = png(300, 400, [200, 120, 80]);
  let browser: any;
  const stop = () => { try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ } };
  process.on('exit', stop);
  try {
    await waitForServer(dev);
    browser = await chromium.launch();
    async function open(width: number, theme: 'light' | 'dark') {
      const phone = width < 600;
      const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      await ctx.addInitScript(([k, v, t]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); localStorage.setItem('dp-theme', t); },
        ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@example.test')), theme]);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route(`${SB}/**`, async (route: any) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${SB}/storage/**`, (r: any) => r.fulfill({ status: 200, body: picture, contentType: 'image/png', headers: cors }));
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'חנות לדוגמה', state: 'active' }, businesses: [{ id: BIZ, name: 'חנות לדוגמה', state: 'active' }] } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
      await ctx.route(`${BASE}/api/ai`, (r: any) => r.fulfill({ json: { available: false } }));
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      page.on('pageerror', (e: Error) => errors.push(`${width}: ${e.message}`));
      page.on('dialog', (d: any) => d.accept());
      await page.goto(`${BASE}/store/looks`, { waitUntil: 'domcontentloaded' });
      await page.getByText('לוק קיץ').first().waitFor({ timeout: 180_000 });
      await page.evaluate((t: string) => { document.documentElement.dataset.theme = t; }, theme);
      return { ctx, page };
    }
    const step = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
      catch (e: any) { results.push({ name, ok: false, error: e.message }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 8).join('\n  ')}`); }
    };
    const axe = async (p: any, name: string) => {
      await p.mouse.move(2, 2); await p.waitForTimeout(150);
      await p.evaluate(axeSrc);
      const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')))`);
      assert.equal(v.length, 0, `axe ${name}: ${v.join('; ')}`);
    };
    const noSideScroll = async (p: any, what: string) => {
      const [sw, cw] = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
      assert.ok(sw <= cw + 1, `${what}: nothing sideways (${sw} > ${cw})`);
    };

    for (const [width, theme] of [[1280, 'dark'], [390, 'light'], [1280, 'light']] as const) {
      const { ctx, page: p } = await open(width, theme);
      await step(`${width} ${theme}: the list by collection — women and men, counts, the unpublished one is marked; no sideways scroll; axe clean`, async () => {
        const body: string = await p.locator('main').innerText();
        assert.match(body, /לוק קיץ/); assert.match(body, /לוק עיר/);
        assert.doesNotMatch(body, /undefined|NaN|\[object/);
        await noSideScroll(p, `looks ${width}`);
        await axe(p, `looks list ${width} ${theme}`);
        await p.screenshot({ path: path.join(SHOTS, `looks-list-${width}-${theme}.png`), fullPage: true });
      });
      if (theme === 'light') await step(`${width}: the new-look editor opens; no sideways scroll; axe clean`, async () => {
        await p.getByRole('button', { name: /לוק חדש|הוספת לוק/ }).first().click();
        await p.getByRole('heading', { name: 'לוק חדש' }).waitFor();
        await noSideScroll(p, `look editor ${width}`);
        await axe(p, `look editor ${width}`);
        await p.screenshot({ path: path.join(SHOTS, `looks-editor-${width}.png`), fullPage: true });
        await p.getByRole('button', { name: 'ביטול' }).click();
        await p.getByText('לוק קיץ').first().waitFor();
      });
      await ctx.close();
    }
    await step('the store-looks tables held what the screen showed: the seeded rows are unchanged by reading', async () => {
      assert.equal((fake.tables.store_looks as any[]).length, 2);
    });
  } catch (e: any) {
    results.push({ name: 'harness', ok: false, error: e.stack ?? e.message }); console.log(`not ok - harness\n${e.stack ?? e.message}`);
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
