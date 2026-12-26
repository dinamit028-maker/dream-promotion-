/**
 * The storefront in a real browser (Chromium via Playwright) against a REAL Postgres — every migration of the dashboard
 * and the seed of tests/e2e/seed.sql — through the same sf_* functions the live site calls (SF_DATA=pg, never on Vercel).
 * Chromium maps *.test to this machine, so each store is reached by its own domain: followme.test (+ www), shoes.test,
 * draft.test, and platform.test (the storefront's own address, where only a preview lives). FollowMe sells in test mode
 * through the pretend provider (PAYMENT_MOCK=1, never on Vercel): cart, checkout, the payment page, the notices, the cron.
 *
 * Run: npm run test:e2e   (needs the local Postgres 16 and the preinstalled Chromium; builds and starts the storefront)
 * One step while fixing it: SF_E2E_ONLY='<words of its name>' (and SF_E2E_SKIP_BUILD=1 when only the test changed).
 * Screenshots go to tests/e2e/shots/ (not committed).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { makePreviewToken, makeRevalidateToken } from '../../src/lib/preview';
import { money } from '../../src/lib/format';
import { sealKeys } from '../../src/lib/seal';
import { orderRef } from '../../src/lib/order-link';
import { CHECKOUT_ERRORS } from '../../src/lib/checkout';
import { EXTERNAL_INVOICE_TEXT } from '../../src/lib/orders';
import { LIBRARY } from '../../src/lib/builder-registry';

const ROOT = path.resolve(__dirname, '../..');
const MIGRATIONS = path.resolve(ROOT, '../dream-promotion/supabase/migrations');
const SHIM = path.resolve(ROOT, '../dream-promotion/tests/sql/supabase-shim.sql');
const PORT = Number(process.env.SF_E2E_PORT ?? 3231);
const DB = process.env.SF_E2E_DB ?? 'sf_e2e';
const SECRET = 'e2e-preview-secret-0123456789abcdef';
const SEAL = 'e2e-payment-seal-key-0123456789abcdef';
const CRON = 'e2e-cron-secret-0123456789';
const COMMERCE = 'e2e-commerce-secret-0123456789';   // the storefront → the dashboard ("an order was paid")
const LINK = 'e2e-order-link-secret-0123456789';     // the signed order link of an email
const DASH_PORT = PORT + 1;                           // a stand-in for the dashboard's server
const MOCK_KEYS = { api_key: 'mock-api', secret_key: 'mock-secret' };
const SHOTS = path.join(__dirname, 'shots');
/** visual regression (2.72): the share of a picture's pixels that may change clearly before it fails */
const VISUAL_MAX = 0.004;
const visualRatios: [string, number][] = [];
const DRAFT_STORE = 'cccccccc-0000-4000-8000-0000000000c1';
const FOLLOWME_STORE = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const LANGS_STORE = 'dddddddd-0000-4000-8000-0000000000d1';
/** 2.136: migration 20261216007900 is in the database (the store in three languages was seeded) */
let LANGS = false;
const url = (host: string, p = '/') => `http://${host}:${PORT}${p}`;

// ---- the database ------------------------------------------------------------------------------------------------------
function psql(sql: string, db = DB): string {
  const args = ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At', '-d', db];
  const asPostgres = process.getuid?.() === 0;
  const r = asPostgres
    ? spawnSync('su', ['postgres', '-c', `psql ${args.join(' ')}`], { input: sql, encoding: 'utf8', env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning' } })
    : spawnSync('psql', args, { input: sql, encoding: 'utf8', env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning' } });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim();
}
function prepareDatabase() {
  psql(`drop database if exists ${DB} with (force);`, 'postgres');
  psql(`create database ${DB};`, 'postgres');
  psql(readFileSync(SHIM, 'utf8'));
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) psql(readFileSync(path.join(MIGRATIONS, f), 'utf8'));
  psql(readFileSync(path.join(__dirname, 'seed.sql'), 'utf8'));
  // 2.136: the store in three languages — only with migration 20261216007900 in the repository (its steps are skipped without it);
  // it sells (test) through the pretend provider, like FollowMe
  LANGS = psql(`select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'stores' and column_name = 'languages'`) === '1';
  if (LANGS) {
    psql(readFileSync(path.join(__dirname, 'seed-langs.sql'), 'utf8'));
    psql(`insert into public.payment_accounts (business_id, provider, mode, sealed, page_uid, hint)
            values ('dddddddd-0000-4000-8000-00000000000d', 'mock', 'test', '${sealKeys(MOCK_KEYS, SEAL)}', 'mock-page', 'mapi');
          update public.stores set checkout_enabled = true, pickup_enabled = true, pickup_note = 'הנביאים 4, ירושלים' where id = '${LANGS_STORE}';`);
  }
  // FollowMe sells (test): a terminal of the pretend provider — its keys sealed as the dashboard seals them — pickup and delivery
  psql(`insert into public.payment_accounts (business_id, provider, mode, sealed, page_uid, hint)
          values ('aaaaaaaa-0000-4000-8000-00000000000a', 'mock', 'test', '${sealKeys(MOCK_KEYS, SEAL)}', 'mock-page', 'mapi');
        update public.stores set checkout_enabled = true, pickup_enabled = true, pickup_note = 'הרצל 10, תל אביב', delivery_enabled = true,
          delivery_price = 30, free_delivery_over = 100 where id = '${FOLLOWME_STORE}';
        insert into public.store_coupons (store_id, code, kind, value) values ('${FOLLOWME_STORE}', 'WELCOME10', 'percent', 10);`);
  // the storefront's login: may become service_role (the sf_* door), nothing more
  psql(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'sf_e2e') then create role sf_e2e login password 'sf_e2e'; end if; end $$;
        grant service_role to sf_e2e;`, 'postgres');
}

// ---- the server --------------------------------------------------------------------------------------------------------
function run(cmd: string, args: string[], env: Record<string, string> = {}): ChildProcess {
  return spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env } });
}
async function waitFor(p: ChildProcess, pattern: RegExp, what: string, ms = 180_000) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} did not finish:\n${out.slice(-3000)}`)), ms);
    const on = (b: Buffer) => { out += b.toString(); if (pattern.test(out)) { clearTimeout(t); resolve(); } };
    p.stdout?.on('data', on); p.stderr?.on('data', on);
    p.on('exit', (c) => { if (!pattern.test(out)) { clearTimeout(t); reject(new Error(`${what} exited ${c}\n${out.slice(-3000)}`)); } });
  });
}

/** a request with any Host, without following redirects (Node, not the browser) */
function raw(host: string, p: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, headers: { host: `${host}:${PORT}`, ...headers } }, (res) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject); req.end();
  });
}

/**
 * 2.74: what the dashboard does after a change the shoppers see (its /api/store/revalidate) — the storefront drops what it
 * keeps of every store (shared-cache.ts). The steps below that write to the database directly call it after each write.
 */
async function refreshAll() {
  for (const id of psql(`select coalesce(string_agg(id::text, ','), '') from public.stores`).split(',').filter(Boolean)) {
    const r = await rawPost('platform.test', '/api/revalidate', JSON.stringify({ token: makeRevalidateToken(id, SECRET, Date.now() / 1000 + 60) }));
    assert.equal(r.status, 200, `refresh ${id}`);
  }
}

/** a POST with any Host (the provider's notice, a form of another site, the cron) */
function rawPost(host: string, p: string, body: string, headers: Record<string, string> = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method: 'POST',
      headers: { host: `${host}:${PORT}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...headers } }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    req.on('error', reject); req.end(body);
  });
}

/** a w × h PNG of one colour (the product pictures of the seed live on cdn.test: the browser gets this instead) */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, d: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) { row[1 + x * 3] = rgb[0]; row[2 + x * 3] = rgb[1]; row[3 + x * 3] = rgb[2]; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}

/** 2.130: a cut-out (RGBA): a figure — a head and shoulders — on a transparent background, like an owner's photo with no background */
function cutout(w: number, h: number): Buffer {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, d: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const rows = Array.from({ length: h }, (_, y) => {
    const row = Buffer.alloc(1 + w * 4);
    for (let x = 0; x < w; x++) {
      const head = ((x - w / 2) / (w * 0.2)) ** 2 + ((y - h * 0.24) / (h * 0.17)) ** 2 <= 1;
      const body = y >= h * 0.44 && ((x - w / 2) / (w * 0.48)) ** 2 + ((y - h) / (h * 0.56)) ** 2 <= 1;
      if (head || body) { row[1 + x * 4] = head ? 214 : 122; row[2 + x * 4] = head ? 170 : 31; row[3 + x * 4] = head ? 140 : 52; row[4 + x * 4] = 255; }
    }
    return row;
  });
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  prepareDatabase();
  if (process.env.SF_E2E_SKIP_BUILD !== '1') {
    const b = run('npx', ['next', 'build']);
    await waitFor(b, /Proxy|Route \(app\)[\s\S]*ƒ/, 'next build', 400_000);
    await new Promise((r) => b.on('exit', r));
  }
  // the dashboard's server, as far as the storefront sees it: "finalize" records the sale the way the dashboard does
  // (commerce_record_sale, VAT 18% of the total), and a document's PDF by its share token
  const finalized: string[] = [];
  const paylinksTold: string[] = [];   // 2.88: "a payment link was paid" (the dashboard's /api/finance/paylinks/finalize)
  const leadsTold: string[] = [];      // 2.102: "a request of the site was recorded" (the dashboard's /api/leads/site)
  const dashboard = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST' && req.url === '/api/leads/site' && req.headers['x-commerce-secret'] === COMMERCE) {
        leadsTold.push(String(JSON.parse(body || '{}').requestId ?? ''));
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return;
      }
      if (req.method === 'POST' && req.url === '/api/finance/paylinks/finalize' && req.headers['x-commerce-secret'] === COMMERCE) {
        paylinksTold.push(String(JSON.parse(body || '{}').requestId ?? ''));
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return;
      }
      if (req.method === 'POST' && req.url === '/api/commerce/finalize' && req.headers['x-commerce-secret'] === COMMERCE) {
        const id = String(JSON.parse(body || '{}').orderId ?? '');
        if (/^[0-9a-f-]{36}$/.test(id)) {
          psql(`select public.commerce_record_sale(o.id, 18, round(o.total * 18 / 118, 2)) from public.orders o where o.id = '${id}' and not o.is_test`);
          finalized.push(id);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); return;
      }
      // since 2.119 the storefront asks with ?via=storefront (a delivery to the customer) — the mock takes the query too
      if (req.method === 'GET' && /^\/api\/doc\/[0-9a-f]+\/pdf(\?via=storefront)?$/.test(req.url ?? '')) {
        res.writeHead(200, { 'Content-Type': 'application/pdf', 'X-Served-By': 'dashboard' }); res.end('%PDF-1.4 e2e'); return;
      }
      // the dashboard's visual editor (2.61), as far as the storefront sees it: a page that frames the store and keeps its messages
      if (req.method === 'GET' && (req.url ?? '').startsWith('/frame?src=')) {
        const src = decodeURIComponent((req.url ?? '').slice('/frame?src='.length));
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body><iframe id="f" src="${src.replace(/"/g, '&quot;')}" width="390" height="800"></iframe>
          <script>window.msgs = []; addEventListener('message', (e) => window.msgs.push({ origin: e.origin, data: e.data }));</script></body></html>`);
        return;
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>((r) => dashboard.listen(DASH_PORT, '127.0.0.1', r));
  // 2.74: what the storefront keeps (shared-cache.ts) lives in .next/cache — never from an earlier run (the same ids)
  rmSync(path.join(ROOT, '.next/cache/fetch-cache'), { recursive: true, force: true });
  const server = run('npx', ['next', 'start', '-p', String(PORT)], {
    SF_DATA: 'pg', SF_DATABASE_URL: `postgres://sf_e2e:sf_e2e@127.0.0.1:5432/${DB}`,
    STOREFRONT_PREVIEW_SECRET: SECRET, STOREFRONT_PLATFORM_HOSTS: 'platform.test',
    PAYMENT_MOCK: '1', PAYMENT_SEAL_KEY: SEAL, STOREFRONT_CRON_SECRET: CRON,
    DASHBOARD_URL: `http://127.0.0.1:${DASH_PORT}`, COMMERCE_SECRET: COMMERCE, ORDER_LINK_SECRET: LINK,
    STORE_ROOT_DOMAIN: 'stores.test',
    // 2.129: a page's pictures only from the store's own storage (lib/rich-text.ts) — here the seed's picture host
    STORE_MEDIA_BASE: 'https://cdn.test/storage/v1/object/public/store-media/',
  });
  await waitFor(server, /Ready|started server|Local:/i, 'next start');

  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const errors: string[] = [];
  const picture = png(80, 100, [176, 122, 69]);
  const ga: string[] = [];
  async function phone(width = 390) {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'he-IL' });
    await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
    await ctx.route('https://www.googletagmanager.com/**', (r: any) => { ga.push(r.request().url()); return r.fulfill({ status: 200, contentType: 'text/javascript', body: '/* gtag */' }); });
    const page = await ctx.newPage();
    page.on('console', (m: any) => { if (m.type() === 'error' && !/status of 404/.test(m.text())) errors.push(`${page.url()}: ${m.text()}`); });
    page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
    return { ctx, page };
  }
  async function step(name: string, fn: () => Promise<void>) {
    // SF_E2E_ONLY=<words>: only the steps whose name has them (a quick rerun of one step while fixing it; never in CI)
    if (process.env.SF_E2E_ONLY && !name.includes(process.env.SF_E2E_ONLY)) return;
    try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e) { results.push({ name, ok: false, error: (e as Error).message }); console.log(`not ok - ${name}\n  ${(e as Error).message.split('\n').join('\n  ')}`); }
  }
  const text = async (page: any) => (await page.locator('body').innerText()) as string;

  try {
    await step('a store on its own domain: its name, its published theme, Hebrew RTL — and no word of the platform', async () => {
      const { ctx, page } = await phone();
      const res = await page.goto(url('followme.test'));
      assert.equal(res.status(), 200);
      assert.equal(await page.getAttribute('html', 'lang'), 'he');
      assert.equal(await page.getAttribute('html', 'dir'), 'rtl');
      await page.getByRole('heading', { level: 1, name: 'שקיות FollowMe' }).waitFor();
      const body = await text(page);
      assert.ok(!body.includes('טיוטה חדשה'), 'the public never sees the draft theme');
      assert.ok(!/dream/i.test(await page.content()), 'Dream is never named to a shopper');
      assert.match(body, /פולואו מי בע"מ/);
      assert.match(body, /ח\.פ\.\s*516000001/);
      assert.match(body, /הרצל 10, תל אביב/);
      await page.locator('footer').getByRole('link', { name: 'נגישות', exact: true }).waitFor();   // 2.104: the statement, as "נגישות"
      assert.equal(await page.locator('h2', { hasText: 'שקיות אקולוגיות' }).count(), 0, 'collections show as tiles, not titles');
      await page.getByRole('link', { name: /שקיות אקולוגיות/ }).first().waitFor();
      const csp = res.headers()['content-security-policy'];
      assert.match(csp, /script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
      assert.doesNotMatch((await raw('followme.test', '/')).body, /\sstyle="/, 'no inline style attribute in the page (the CSP)');
      const ld = await page.locator('script[type="application/ld+json"]').first().textContent();
      assert.match(ld ?? '', /"@type":"Organization"/);
      await page.screenshot({ path: path.join(SHOTS, 'home-390.png'), fullPage: true });
      await ctx.close();
    });

    await step('2.103 — the company that runs the site: its name and address at the bottom of every page, never the business\'s number beside it; its EIN; emptied — the business\'s details again', async () => {
      const { ctx, page } = await phone();
      const legal = async () => { await page.goto(url('followme.test')); return (await page.locator('footer .legal').innerText()) as string; };
      try {
        psql(`update public.stores set legal_name = 'Good Luck Forever Inc.', legal_address = '221 Rutgers St, Maplewood, NJ 07040', legal_country = 'US' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
        const line = await legal();
        assert.match(line, /Good Luck Forever Inc\. · 221 Rutgers St, Maplewood, NJ 07040/);
        assert.doesNotMatch(line, /פולואו מי|516000001|ח\.פ\.|ע\.מ\.|הרצל/, 'never the business\'s name, number or address beside another company');
        const org = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent()) ?? '{}')['@graph'][0];
        assert.deepEqual([org.name, org.address?.streetAddress, org.address?.addressCountry], ['Good Luck Forever Inc.', '221 Rutgers St, Maplewood, NJ 07040', 'US']);
        psql(`update public.stores set legal_number = '12-3456789', legal_number_kind = 'ein' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
        assert.match(await legal(), /Good Luck Forever Inc\. · EIN\s*12-3456789 · 221 Rutgers St/, 'a number of its own, with its label');
      } finally {
        psql(`update public.stores set legal_name = '', legal_number = '', legal_number_kind = '', legal_address = '', legal_country = '' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
      }
      assert.match(await legal(), /פולואו מי בע"מ · ח\.פ\.\s*516000001 · הרצל 10, תל אביב/, 'emptied — the business\'s details again');
      await ctx.close();
    });

    await step('cookies: Google Analytics only after "אישור"; "דחייה" leaves nothing', async () => {
      ga.length = 0;
      const { ctx, page } = await phone();
      await page.goto(url('followme.test'));
      const dialog = page.getByRole('dialog', { name: 'עוגיות ומדידה' });
      await dialog.waitFor();
      assert.equal(ga.length, 0, 'nothing of Google before a choice');
      await dialog.getByRole('button', { name: 'דחייה' }).click();
      await dialog.waitFor({ state: 'detached' });
      await page.reload();
      await page.waitForTimeout(400);
      assert.equal(await page.getByRole('dialog', { name: 'עוגיות ומדידה' }).count(), 0, 'the choice is kept');
      assert.equal(ga.length, 0, 'declined: no script');
      await page.getByRole('button', { name: 'הגדרות עוגיות' }).click();
      await page.getByRole('dialog', { name: 'עוגיות ומדידה' }).getByRole('button', { name: 'אישור' }).click();
      await page.waitForFunction(() => !!document.querySelector('script[src*="googletagmanager.com/gtag/js?id=G-TEST1234"]'));
      assert.equal(ga.length, 1, 'agreed: the script of this store\'s measurement id');
      await ctx.close();
    });

    await step('www goes to the primary domain (308, permanent), with the path', async () => {
      const r = await raw('www.followme.test', '/products/tote-bag?x=1');
      assert.equal(r.status, 308);
      assert.equal(r.headers.location, 'https://followme.test/products/tote-bag?x=1');
    });

    await step('an unknown domain: a neutral 404 — no store, no platform', async () => {
      const r = await raw('nobody.test', '/');
      assert.equal(r.status, 404);
      assert.match(r.body, /העמוד לא נמצא/);
      assert.doesNotMatch(r.body, /FollowMe|Shoes|dream/i);
      const s = await raw('platform.test', '/');
      assert.equal(s.status, 404, 'the storefront\'s own address shows no store without a preview');
      const bad = await raw('followme.test', '/site/shoes.test/products/tote-bag');
      assert.equal(bad.status, 404, 'the internal address cannot be reached from outside');
      const spoof = await raw('nobody.test', '/', { 'x-sf-host': 'followme.test' });
      assert.equal(spoof.status, 404, 'a header that pretends to choose a store is ignored');
    });

    await step('isolation: the same address in another store is never this product', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('shoes.test', '/products/tote-bag'));
      await page.getByRole('heading', { level: 1, name: 'מגף' }).waitFor();
      await page.goto(url('followme.test', '/products/tote-bag'));
      await page.getByRole('heading', { level: 1, name: 'שקית בד' }).waitFor();
      assert.ok(!(await text(page)).includes('מגף'));
      const r = await raw('shoes.test', '/collections/eco');
      assert.equal(r.status, 404, 'a collection of another business is not here');
      await ctx.close();
    });

    await step('a hidden product is 404 (a real status); a moved address is permanent (308)', async () => {
      const hidden = await raw('followme.test', '/products/secret-bag');
      assert.equal(hidden.status, 404);
      assert.doesNotMatch(hidden.body, /שקית סודית/);
      const moved = await raw('followme.test', '/products/old-tote');
      assert.equal(moved.status, 308);
      assert.equal(moved.headers.location, '/products/tote-bag');
      // 2.132.1: an old Hebrew address (a WordPress page) moves too — the target percent-encoded, never a 500
      const he = await raw('followme.test', encodeURI('/שקיות-ישנות'));
      assert.equal(he.status, 308, `a Hebrew moved address: ${he.status}`);
      assert.equal(he.headers.location, encodeURI('/pages/אודות'));
      const nowhere = await raw('followme.test', '/no/such/page');
      assert.equal(nowhere.status, 404);
      assert.match(nowhere.body, /FollowMe Collection/, 'a 404 of a known store keeps its header');
    });

    await step('a product: pictures, sizes / colours, the price and stock of THAT variant, a question on WhatsApp', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/products/tote-bag'));
      await page.getByRole('heading', { level: 1, name: 'שקית בד' }).waitFor();
      assert.equal(await page.locator('.gallery img').count(), 2);
      assert.equal(await page.locator('.gallery img').first().getAttribute('alt'), 'שקית בד שחורה');
      assert.match((await page.locator('.gallery img').first().getAttribute('srcset')) ?? '', /tote-1-400\.webp 400w, .*tote-1-1600\.webp 1600w/);
      // one picture across the phone, the next a swipe away (2.102.2: the section gallery's rules share the class name, and
      // once made it two to a row — the picture in half the width)
      const [first, wide] = await page.evaluate(() => [document.querySelector('.gallery figure')!.getBoundingClientRect().width, innerWidth]);
      assert.ok(first > wide * 0.8, `the first picture fills the phone (${first} of ${wide})`);
      const price = page.locator('.buy-price');
      assert.match(await price.innerText(), /20/);
      await page.getByRole('button', { name: 'M', exact: true }).click();
      await page.getByRole('button', { name: 'שחור', exact: true }).click();
      assert.match(await price.innerText(), /24/, 'M / שחור has its own online price');
      assert.match(page.url(), /variant=aaaaaaaa-0000-4000-8000-000000000113/);
      assert.match(await page.locator('.buy .stock').innerText(), /במלאי/);
      await page.getByRole('button', { name: 'S', exact: true }).click();
      await page.getByRole('button', { name: 'לבן', exact: true }).click();
      assert.match(await page.locator('.buy .stock').innerText(), /אזל המלאי/);
      assert.equal(await page.getByRole('button', { name: 'אזל המלאי' }).isDisabled(), true, 'an out of stock variant cannot be added');
      const wa = await page.getByRole('link', { name: 'שאלה בוואטסאפ' }).getAttribute('href');
      assert.match(wa ?? '', /^https:\/\/wa\.me\/972501234567\?text=/);
      assert.match(decodeURIComponent(wa ?? ''), /שקית בד \(S \/ לבן\)/);
      const body = await text(page);
      assert.match(body, /חומר\s*כותנה/);
      assert.ok(!body.includes('סוד-מסחרי'), 'a field that is not shown on the site never reaches the page');
      assert.match(body, /ארץ ייצור\s*ישראל/);
      assert.equal(await page.getByRole('heading', { level: 2, name: 'מה מקבלים' }).count(), 1, 'the description\'s titles and lists');
      assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), 'https://followme.test/products/tote-bag');
      const lds = await page.locator('script[type="application/ld+json"]').allTextContents();
      const product = JSON.parse(lds.find((t: string) => t.includes('"Product"')) ?? '{}');
      assert.equal(product.name, 'שקית בד');
      assert.equal(product.offers.length, 3, 'one offer per active variant');
      assert.ok(product.offers.some((o: any) => o.price === 24 && o.availability === 'https://schema.org/InStock'));
      assert.ok(product.offers.some((o: any) => o.availability === 'https://schema.org/OutOfStock'));
      assert.ok(lds.some((t: string) => t.includes('"BreadcrumbList"') && t.includes('שקיות אקולוגיות')), 'breadcrumbs through its collection');
      await page.screenshot({ path: path.join(SHOTS, 'product-390.png'), fullPage: true });
      // a product with no picture: its placeholder, as wide as a picture would be
      await page.goto(url('followme.test', '/products/paper-bag'));
      const [empty, w] = await page.evaluate(() => [document.querySelector('.gallery-empty')!.getBoundingClientRect().width, innerWidth]);
      assert.ok(empty > w * 0.8, `the placeholder fills the phone (${empty} of ${w})`);
      await ctx.close();
    });

    await step('a collection, filters, sort and search', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/collections/eco'));
      await page.getByRole('heading', { level: 1, name: 'שקיות אקולוגיות' }).waitFor();
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['שקית בד'], 'the hidden product of the collection is not shown');
      await page.goto(url('followme.test', '/collections/all?sort=price_asc'));
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['שקית נייר', 'שקית קרפט', 'שקית בד']);
      await page.getByText('סינון ומיון').click();
      await page.getByRole('checkbox', { name: 'רק מה שבמלאי' }).check();
      await page.getByRole('button', { name: 'הצגה' }).click();
      await page.waitForURL(/stock=1/);
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['שקית קרפט', 'שקית בד'], 'out of stock is filtered out');
      await page.goto(url('followme.test', `/collections/all?${new URLSearchParams([['o.מידה', 'M']]).toString()}`));
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['שקית בד']);
      await page.goto(url('followme.test', '/collections/paper'));
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['שקית נייר', 'שקית קרפט'], 'an automatic collection, by its own sort');
      assert.equal(await page.locator('.card .badge').first().innerText(), 'אזל');
      await page.goto(url('followme.test', '/search'));
      await page.getByRole('searchbox', { name: 'חיפוש' }).fill('קרפט');
      await page.getByRole('button', { name: 'חיפוש', exact: true }).click();
      await page.waitForURL(/q=/);
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['שקית קרפט']);
      assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex, follow', 'a page of results is not indexed');
      await page.screenshot({ path: path.join(SHOTS, 'collection-390.png'), fullPage: true });
      await ctx.close();
    });

    await step('pages and policies: the business\'s own text', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/policies/returns'));
      await page.getByRole('heading', { level: 1, name: 'ביטולים והחזרות' }).waitFor();
      await page.getByRole('heading', { level: 2, name: 'ביטול עסקה' }).waitFor();
      await page.goto(url('followme.test', '/pages/about'));
      assert.equal(await page.locator('.prose li').count(), 2);
      assert.equal((await raw('followme.test', '/policies/terms')).status, 404, 'a policy that was not written is 404');
      await ctx.close();
    });

    await step('SEO: robots, sitemap, canonical, Search Console, Open Graph', async () => {
      const robots = await raw('followme.test', '/robots.txt');
      assert.equal(robots.status, 200);
      assert.match(robots.body, /Sitemap: https:\/\/followme\.test\/sitemap\.xml/);
      assert.match(robots.body, /Disallow: \/search/);
      const map = await raw('followme.test', '/sitemap.xml');
      assert.equal(map.status, 200);
      assert.match(map.headers['content-type'] ?? '', /xml/);
      for (const loc of ['https://followme.test/', 'https://followme.test/products/tote-bag', 'https://followme.test/products/kraft-bag',
        'https://followme.test/collections/eco', 'https://followme.test/policies/returns', 'https://followme.test/pages/about']) {
        assert.ok(map.body.includes(`<loc>${loc}</loc>`), `the sitemap lists ${loc}`);
      }
      assert.ok(!map.body.includes('secret-bag'), 'never a hidden product');
      const draftRobots = await raw('draft.test', '/robots.txt');
      assert.match(draftRobots.body, /Disallow: \/\n/, 'a store that is not on the air closes the door');
      assert.equal((await raw('draft.test', '/sitemap.xml')).status, 404);
      // 2.60: the Merchant Center feed — the products on the air, as the product page shows them; never a hidden one
      const feed = await raw('followme.test', '/feeds/google.xml');
      assert.equal(feed.status, 200);
      assert.match(feed.body, /^<\?xml[^>]*>\n<rss version="2.0" xmlns:g="http:\/\/base.google.com\/ns\/1.0">/);
      assert.match(feed.body, /<g:link>https:\/\/followme\.test\/products\/tote-bag(\?variant=[^<]+)?<\/g:link>/);
      assert.match(feed.body, /<g:price>\d+\.\d{2} ILS<\/g:price>/);
      assert.match(feed.body, /<g:availability>(in_stock|out_of_stock)<\/g:availability>/);
      assert.ok(!feed.body.includes('secret-bag'), 'never a hidden product');
      assert.equal((await raw('draft.test', '/feeds/google.xml')).status, 404, 'a store that is not on the air has no feed');
      const home = await raw('followme.test', '/');
      assert.match(home.body, /<meta name="google-site-verification" content="gsc-verification-code-1"/);
      assert.match(home.body, /<link rel="canonical" href="https:\/\/followme\.test"/);
      assert.match(home.body, /<meta property="og:site_name" content="FollowMe Collection"/);
      assert.doesNotMatch(home.body, /noindex/);
      // the tab's icon: the store's logo, else none — never a request for a /favicon.ico that does not exist (Lighthouse)
      assert.match(home.body, /<link rel="icon" href="(data:,|https:\/\/[^"]+)"/);
      assert.match((await raw('nowhere.test', '/')).body, /<link rel="icon" href="data:,"/, 'an unknown domain too');
    });

    await step('a store that is not on the air: "בקרוב" — the preview token opens it, and only it', async () => {
      const soon = await raw('draft.test', '/');
      assert.equal(soon.status, 200);
      assert.match(soon.body, /בקרוב/);
      assert.match(soon.body, /noindex/);
      assert.doesNotMatch(soon.body, /מוצר טיוטה/);
      const token = makePreviewToken(DRAFT_STORE, SECRET, Date.now() / 1000 + 3600);
      const { ctx, page } = await phone();
      await page.goto(url('draft.test', `/?preview=${encodeURIComponent(token)}`));
      assert.equal(new URL(page.url()).search, '', 'the token leaves the address');
      await page.getByRole('status').filter({ hasText: 'תצוגה מקדימה' }).waitFor();
      await page.goto(url('draft.test', '/collections/all'));
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['מוצר טיוטה']);
      assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex, nofollow');
      await page.goto(url('platform.test', `/?preview=${encodeURIComponent(token)}`));
      await page.getByRole('status').filter({ hasText: 'תצוגה מקדימה' }).waitFor();
      await page.goto(url('platform.test', '/products/draft-item'));
      await page.getByRole('heading', { level: 1, name: 'מוצר טיוטה' }).waitFor();
      // a token of the draft store does not open another store, and a forged token opens nothing
      await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
      assert.equal(await page.getByRole('status').filter({ hasText: 'תצוגה מקדימה' }).count(), 0);
      const forged = token.slice(0, -2) + (token.endsWith('aa') ? 'bb' : 'aa');
      const { ctx: c2, page: p2 } = await phone();
      await p2.goto(url('draft.test', `/?preview=${encodeURIComponent(forged)}`));
      await p2.getByRole('heading', { level: 1, name: 'בקרוב' }).waitFor();
      await c2.close();
      await ctx.close();
    });

    await step('a store on a starter kit (2.58): its own sections and font; the owner\'s preview shows where pictures and products will be', async () => {
      // the beauty kit as the dashboard writes it (kitSettings): the store's name filled in, "booking" → WhatsApp (no booking page)
      const kit = JSON.parse(readFileSync(path.resolve(ROOT, '../dream-promotion/kits/beauty.json'), 'utf8'));
      const settings = JSON.parse(JSON.stringify({ kit: kit.id, ...kit.theme }).split('{{name}}').join('Draft Store').split('"booking"').join('"whatsapp"'));
      const sql = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      psql(`insert into public.store_theme_versions (store_id, template, settings, note) values ('${DRAFT_STORE}', 'kit', '${sql(settings)}', 'ערכה: ביוטי');
        insert into public.store_pages (store_id, kind, slug, title, body, published) values ('${DRAFT_STORE}', 'page', 'treatments', 'הטיפולים שלנו', '## [שם הטיפול]', false);
        insert into public.store_menus (store_id, kind, items) values ('${DRAFT_STORE}', 'main', '[{"label": "הטיפולים", "href": "/pages/treatments"}, {"label": "לפני ואחרי", "href": "/#before-after"}]');`);
      const token = makePreviewToken(DRAFT_STORE, SECRET, Date.now() / 1000 + 3600);
      const { ctx, page } = await phone();
      await page.goto(url('draft.test', `/?preview=${encodeURIComponent(token)}`));
      await page.getByRole('heading', { level: 1, name: 'הזמן שלך לטפח את עצמך' }).waitFor();
      assert.ok(await page.locator('#before-after').getByRole('heading', { name: 'לפני ואחרי' }).isVisible(), 'the kit\'s gallery, with its anchor');
      // no pictures of the business yet (2.62): the kit's own pictures — the hero, the image and text; the gallery in the preview only
      const hero = page.locator('.hero-media img');
      assert.equal(await hero.getAttribute('src'), '/kit-images/beauty/beauty-hero-wide.webp', 'the kit\'s hero picture');
      assert.ok(await hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), 'the picture loads (the proxy lets kit-images/ through)');
      assert.match(await hero.getAttribute('alt') ?? '', /\S/, 'with its alt text');
      assert.equal(await page.locator('#treatments .split-media img').getAttribute('src'), '/kit-images/beauty/beauty-image-text.webp');
      assert.equal(await page.locator('#before-after .gallery-item img').count(), 3, 'the owner\'s preview: the kit\'s gallery pictures, where the business\'s will be');
      assert.equal(await page.locator('#before-after .gallery-empty').count(), 0);
      assert.ok((await page.locator('#care .card-placeholder').count()) > 0, 'no products yet: where they will be — never a made-up product');
      assert.equal(await page.locator('.card-placeholder .card-name').first().innerText(), 'כאן יופיע מוצר');
      const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
      assert.match(font, /Frank Ruhl Libre/, 'the kit\'s font');
      assert.equal(await page.locator('.bag-art').first().isVisible(), false, 'not the drawn bag of the first template');
      // 2.104: no policy published, no checkout — "מידע" holds "נגישות" alone (every site has its statement), never an empty heading
      assert.deepEqual(await page.locator('nav[aria-labelledby="f-info"] a').allInnerTexts(), ['נגישות']);
      await page.screenshot({ path: path.join(SHOTS, 'kit-beauty-home.png'), fullPage: true });
      // the owner's preview: the menu's link to a page not published yet, and the page itself
      await page.locator('.nav-wide').getByRole('link', { name: 'הטיפולים', includeHidden: true }).waitFor({ state: 'attached' });
      await page.goto(url('draft.test', '/pages/treatments'));
      await page.getByRole('heading', { level: 1, name: 'הטיפולים שלנו' }).waitFor();
      await page.screenshot({ path: path.join(SHOTS, 'kit-beauty-preview.png'), fullPage: true });
      await ctx.close();
      // a shopper never sees the newsletter (stage 5), nor any of this before the store is on the air
      const soon = await raw('draft.test', '/');
      assert.match(soon.body, /בקרוב/);
      // a store with no kit (FollowMe, the bags template): no kit picture, its drawing as before
      assert.ok(!/kit-images/.test((await raw('followme.test', '/')).body), 'no kit, no kit picture');
    });

    await step('on the air: a menu link to a page that is not published is left out for shoppers; the owner\'s preview keeps it', async () => {
      const before = psql(`select items::text from public.store_menus where store_id = '${FOLLOWME_STORE}' and kind = 'main'`);
      psql(`insert into public.store_pages (store_id, kind, slug, title, body, published) values ('${FOLLOWME_STORE}', 'page', 'how-to-order', 'איך מזמינים', 'בקרוב.', false);
        update public.store_menus set items = items || '[{"label": "איך מזמינים", "href": "/pages/how-to-order"}]' where store_id = '${FOLLOWME_STORE}' and kind = 'main';`);
      await refreshAll();
      try {
        const shopper = await raw('followme.test', '/');
        assert.match(shopper.body, /אקולוגיות/, 'the links to what is on the site stay');
        assert.doesNotMatch(shopper.body, /איך מזמינים/, 'the link to a page not published is not in the menu');
        assert.equal((await raw('followme.test', '/pages/how-to-order')).status, 404, 'and the page itself is not shown');
        const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        await page.locator('.nav-wide').getByRole('link', { name: 'איך מזמינים', includeHidden: true }).waitFor({ state: 'attached' });
        await ctx.close();
        psql(`update public.store_pages set published = true where store_id = '${FOLLOWME_STORE}' and slug = 'how-to-order';`);
        await refreshAll();
        assert.match((await raw('followme.test', '/')).body, /איך מזמינים/, 'published: the link is back');
      } finally {
        psql(`update public.store_menus set items = '${before.replace(/'/g, "''")}' where store_id = '${FOLLOWME_STORE}' and kind = 'main';`);
        await refreshAll();
      }
    });

    await step('"לחץ לעריכה" (2.61): only the dashboard frames the editor; a click names what to edit, a title is edited in place', async () => {
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const editUrl = url('followme.test', `/?edit=${encodeURIComponent(token)}`);
      const direct = await raw('followme.test', `/?edit=${encodeURIComponent(token)}`);
      assert.equal(direct.status, 200);
      assert.match(String(direct.headers['content-security-policy']), new RegExp(`frame-ancestors http://127\\.0\\.0\\.1:${DASH_PORT}`));
      assert.match(direct.body, /data-edit-section="hero"/);
      assert.equal(direct.headers['set-cookie'], undefined, 'no preview cookie: the token stays in the address');
      const shopper = await raw('followme.test', '/');
      assert.doesNotMatch(shopper.body, /data-edit-/, 'a shopper\'s page has no edit marks');
      assert.match(String(shopper.headers['content-security-policy']), /frame-ancestors 'none'/);
      const forged = await raw('followme.test', '/?edit=x');
      assert.doesNotMatch(forged.body, /data-edit-/);

      const { ctx, page } = await phone(800);
      await page.goto(`http://127.0.0.1:${DASH_PORT}/frame?src=${encodeURIComponent(editUrl)}`);
      const frame = page.frameLocator('#f');
      await frame.locator('[data-edit-section="hero"]').waitFor();
      const msgs = async () => (await page.evaluate(() => (window as any).msgs)) as { origin: string; data: any }[];
      await page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'ready'));
      assert.ok((await msgs()).every((m) => m.origin === 'http://followme.test:' + PORT), 'the messages come from the store');
      // a section: named to the dashboard
      await frame.locator('[data-edit-section="steps"] .step').first().click();
      await page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'field' && m.data.section === 'steps'));
      // the hero's title: edited in place, sent when done
      const title = frame.locator('[data-edit-section="hero"] [data-edit-field="title"]');
      await title.click();
      await page.keyboard.press('End');
      await page.keyboard.type(' חדש');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'text'));
      const text = (await msgs()).find((m) => m.data.type === 'text')!.data;
      assert.equal(text.section, 'hero'); assert.equal(text.field, 'title'); assert.match(text.value, / חדש$/);
      // a link to another page of the store: the dashboard is asked to go there, the frame stays
      await frame.locator('footer a[href^="/collections/"]').first().click();
      await page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'navigate'));
      assert.match((await msgs()).find((m) => m.data.type === 'navigate')!.data.path, /^\/collections\//);
      // the menus and the business's details: the dashboard opens their editors
      await frame.locator('footer .legal').click();
      await page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'open' && m.data.target === 'settings'));
      await page.screenshot({ path: path.join(SHOTS, 'edit-frame.png') });

      // 2.65 (PR-3a): no reload — the dashboard's "move" / "remove" / "rerender", and a drag on the page that only says where
      const post = (m: unknown) => page.evaluate((msg: unknown) => (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage(msg, '*'), m);
      const order = () => frame.locator('main > [data-edit-section]').evaluateAll((els: Element[]) => els.map((e: Element) => (e as HTMLElement).dataset.editSection));
      await frame.locator('body').evaluate(() => { (window as any).stayed = true; });   // gone if the page loads again
      const stayed = () => frame.locator('body').evaluate(() => (window as any).stayed === true);
      const first = await order();
      const last = first[first.length - 1]!;
      await post({ type: 'move', id: last, to: 0 });
      await frame.locator(`main > [data-edit-section]:first-of-type[data-edit-section="${last}"]`).waitFor();
      assert.deepEqual(await order(), [last, ...first.slice(0, -1)], 'moved at once');
      assert.ok(await stayed(), 'the same page');
      await post({ type: 'remove', id: last });
      await frame.locator(`[data-edit-section="${last}"]`).waitFor({ state: 'detached' });
      // a drag with the mouse: the handle of the chosen section, dropped at the top — the page names the place, moves nothing itself
      await frame.locator('[data-edit-section="steps"] .band-title').click();
      const handle = frame.locator('[data-edit-section="steps"] .edit-drag');
      await handle.waitFor();
      const box = (await handle.boundingBox())!;
      const top = (await frame.locator('main > [data-edit-section]').first().boundingBox())!;
      const before = await order();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 10, top.y + 5, { steps: 12 });
      assert.equal(await frame.locator('.edit-drop-line').count(), 1, 'a line shows where it will land');
      await page.mouse.up();
      await page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'drop' && m.data.id === 'steps'));
      const drop = (await msgs()).find((m) => m.data.type === 'drop')!.data;
      assert.equal(drop.to, 0, 'dropped first');
      assert.deepEqual(await order(), before, 'the page waits for the dashboard');
      // the dashboard saved a draft: the page fetches itself and swaps its content — the new text, no new page
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const was = psql(`select settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      try {
        psql(`update public.store_theme_versions set settings = jsonb_set(settings, '{sections,0,settings,title}', '"כותרת שנשמרה עכשיו"') where id = '${DRAFT}'`);
        await post({ type: 'rerender', rev: 1 });
        await frame.getByRole('heading', { level: 1, name: 'כותרת שנשמרה עכשיו' }).waitFor();
        assert.ok(await stayed(), 'swapped in place, not loaded again');
      } finally {
        psql(`update public.store_theme_versions set settings = '${was.replace(/'/g, "''")}' where id = '${DRAFT}'`);
      }
      // a message from anyone else: nothing
      await frame.locator('body').evaluate(() => window.postMessage({ type: 'remove', id: 'hero' }, '*'));
      await page.waitForTimeout(200);
      assert.equal(await frame.locator('[data-edit-section="hero"]').count(), 1, 'only the dashboard is heard');
      await ctx.close();
    });

    await step('devices and live design (2.66): "style" at once (checked by the page); a section hidden on a phone; the kit\'s second hero picture', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const kit = JSON.parse(readFileSync(path.resolve(ROOT, '../dream-promotion/kits/fashion.json'), 'utf8'));
      const { design: _d, chrome: _c, commerceDesign: _m, ...theme } = kit.theme;
      const settings = JSON.parse(JSON.stringify({ kit: 'fashion', ...theme }).split('{{name}}').join('FollowMe'));
      settings.sections = settings.sections.map(({ variant: _v, ...x }: any) => (x.id === 'hero' ? { ...x, settings: { ...x.settings, kitImage: 2 } }
        : x.id === 'story' ? { ...x, hiddenOn: ['base'] } : x));
      psql(`update public.store_theme_versions set template = 'kit', settings = '${JSON.stringify(settings).replace(/'/g, "''")}' where id = '${DRAFT}'`);
      try {
        const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        assert.equal(await page.locator('.hero-media img').first().getAttribute('src'), '/kit-images/fashion/fashion-hero-wide-2.webp', 'the kit\'s second wide picture');
        assert.equal(await page.locator('#story').isVisible(), false, 'hidden on a phone');
        await ctx.close();
        const desk = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const dp = await desk.newPage();
        await dp.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        assert.equal(await dp.locator('#story').isVisible(), true, 'shown on a computer');
        await desk.close();
        // the visual editor: "style" — the variables and the classes at once, and only valid ones
        const edit = await phone(800);
        await edit.page.goto(`http://127.0.0.1:${DASH_PORT}/frame?src=${encodeURIComponent(url('followme.test', `/?edit=${encodeURIComponent(token)}`))}`);
        const frame = edit.page.frameLocator('#f');
        await frame.locator('[data-edit-section="hero"]').waitFor();
        await edit.page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'ready'));
        const post = (m: unknown) => edit.page.evaluate((msg: unknown) => (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage(msg, '*'), m);
        const colors = { background: '#ffffff', surface: '#ffffff', text: '#111111', muted: '#5c5c5c', primary: '#0a3d62', accent: '#b0413e', accentSoft: '#f6eeee', border: '#e6e6e6' };
        const classes = 'v-sp-compact v-hs-normal v-btn-solid v-ct-normal v-card-border v-h-compact v-f-dark v-logo-original v-pc-classic v-cc-grid v-pp-classic';
        await post({ type: 'style', colors, font: 'rubik', radius: 'none', classes });
        await frame.locator('body.v-h-compact.v-f-dark').waitFor();
        const vars = await frame.locator('html').evaluate((h: Element) => [getComputedStyle(h).getPropertyValue('--c-primary').trim(), getComputedStyle(h).getPropertyValue('--radius').trim()]);
        assert.deepEqual(vars, ['#0a3d62', '0'], 'the colour and the corners at once');
        await post({ type: 'style', colors: { ...colors, primary: 'red;}' }, font: 'rubik', radius: 'none', classes: 'evil v-h-<x>' });
        await edit.page.waitForTimeout(300);
        assert.equal(await frame.locator('html').evaluate((h: Element) => getComputedStyle(h).getPropertyValue('--c-primary').trim()), '#0a3d62', 'a bad value is not taken');
        assert.ok(!((await frame.locator('body').getAttribute('class')) ?? '').includes('evil'));
        // 2.130.1: a dashboard a version behind sends 10 classes (no logo choice): taken, the page's own logo class kept; the
        // same kind twice is not taken
        await post({ type: 'style', colors, font: 'rubik', radius: 'none', classes: classes.replace(' v-logo-original', '').replace('v-h-compact', 'v-h-minimal') });
        await frame.locator('body.v-h-minimal.v-logo-original').waitFor();
        await post({ type: 'style', colors, font: 'rubik', radius: 'none', classes: classes.replace('v-logo-original', 'v-h-classic') });
        await edit.page.waitForTimeout(300);
        const after = ((await frame.locator('body').getAttribute('class')) ?? '').split(' ');
        assert.ok(after.includes('v-h-minimal') && !after.includes('v-h-classic') && after.includes('v-logo-original'), `a kind twice is not taken (${after.join(' ')})`);
        await edit.ctx.close();
      } finally {
        const [tpl, ...rest] = was.split('|');
        psql(`update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}'`);
      }
    });

    await step('a free section (2.67): columns side by side on a computer, one under the other on a phone; only checked values; a block click names the block', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const settings = { sections: [
        { id: 'hero', type: 'hero', settings: { title: 'FollowMe' } },
        { id: 'free', type: 'custom', settings: {}, columns: [
          { id: 'c1', span: 8, blocks: [
            { id: 'b1', type: 'badge', settings: { text: 'חדש בחנות' } },
            { id: 'b2', type: 'heading', settings: { text: 'הסיפור שלנו', size: 'xl' } },
            { id: 'b3', type: 'paragraph', settings: { text: 'פסקה ראשונה.\n\nפסקה שנייה.' } },
            { id: 'b4', type: 'button', settings: { label: 'לכל המוצרים', href: '/collections/all', style: 'ghost' } },
            { id: 'b5', type: 'button', settings: { label: 'רע', href: 'javascript:alert(1)' } },
          ] },
          { id: 'c2', span: 4, blocks: [{ id: 'b6', type: 'image', settings: { image: '', alt: '' } }, { id: 'b7', type: 'script', settings: {} }] },
        ] },
      ] };
      psql(`update public.store_theme_versions set template = 'kit', settings = '${JSON.stringify(settings).replace(/'/g, "''")}' where id = '${DRAFT}'`);
      try {
        const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
        const desk = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const dp = await desk.newPage();
        await dp.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        const free = dp.locator('#free');
        await free.getByRole('heading', { level: 2, name: 'הסיפור שלנו' }).waitFor();
        assert.equal(await free.locator('.blk-p p').count(), 2, 'a paragraph per empty line');
        assert.equal(await free.locator('.blk-tag').innerText(), 'חדש בחנות');
        const hrefs = await free.locator('a').evaluateAll((as: Element[]) => as.map((a) => a.getAttribute('href')));
        assert.deepEqual(hrefs, ['/collections/all', '/collections/all'], 'a bad link is the default — never javascript:');
        assert.equal(await free.locator('a.btn-ghost').count(), 1);
        assert.equal(await free.locator('.blk-img-empty').count(), 1, 'the owner sees where a picture will be');
        assert.equal(await free.locator('script, [data-edit-block]').count(), 0, 'no unknown block, no edit marks in a preview');
        const [a, b] = await Promise.all([free.locator('.blk-span-8').boundingBox(), free.locator('.blk-span-4').boundingBox()]);
        assert.ok(Math.abs(a!.y - b!.y) < 2 && a!.width > b!.width * 1.7, 'side by side, 8 and 4 of 12');
        assert.ok(a!.x > b!.x, 'the first column on the right (RTL)');
        await desk.close();
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        const [m1, m2] = await Promise.all([page.locator('#free .blk-span-8').boundingBox(), page.locator('#free .blk-span-4').boundingBox()]);
        assert.ok(m2!.y > m1!.y + m1!.height - 1 && Math.abs(m1!.width - m2!.width) < 2, 'one under the other on a phone');
        await ctx.close();
        // 2.70: a width for the phone — half and half, side by side; a computer its own (9 + 3)
        const per = JSON.parse(JSON.stringify(settings));
        per.sections[1].columns[0] = { ...per.sections[1].columns[0], spanBase: 6, spanLg: 9 };
        per.sections[1].columns[1] = { ...per.sections[1].columns[1], spanBase: 6, spanLg: 3 };
        psql(`update public.store_theme_versions set settings = '${JSON.stringify(per).replace(/'/g, "''")}' where id = '${DRAFT}'`);
        const p2 = await phone();
        await p2.page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        const [q1, q2] = await Promise.all([p2.page.locator('#free .blk-b-6').first().boundingBox(), p2.page.locator('#free .blk-b-6').nth(1).boundingBox()]);
        assert.ok(Math.abs(q1!.y - q2!.y) < 2 && Math.abs(q1!.width - q2!.width) < 2, 'side by side on a phone');
        await p2.ctx.close();
        const d2 = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const dp2 = await d2.newPage();
        await dp2.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        const [w1, w2] = await Promise.all([dp2.locator('#free .blk-l-9').boundingBox(), dp2.locator('#free .blk-l-3').boundingBox()]);
        assert.ok(w1!.width > w2!.width * 2.5, 'a computer: 9 and 3');
        await d2.close();
        psql(`update public.store_theme_versions set settings = '${JSON.stringify(settings).replace(/'/g, "''")}' where id = '${DRAFT}'`);
        // a shopper's page has no placeholder (the draft is not theirs anyway); the edit frame: a block names itself
        const edit = await phone(800);
        await edit.page.goto(`http://127.0.0.1:${DASH_PORT}/frame?src=${encodeURIComponent(url('followme.test', `/?edit=${encodeURIComponent(token)}`))}`);
        const frame = edit.page.frameLocator('#f');
        await frame.locator('[data-edit-block="b2"]').waitFor();
        await edit.page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'ready'));
        await frame.locator('[data-edit-block="b2"]').click();
        await edit.page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'block'));
        const got = ((await edit.page.evaluate(() => (window as any).msgs)) as { data: any }[]).find((m) => m.data.type === 'block')!.data;
        assert.deepEqual(got, { type: 'block', section: 'free', id: 'b2' });
        assert.equal(await frame.locator('.edit-block-selected').getAttribute('data-edit-block'), 'b2');
        await edit.page.evaluate(() => (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage({ type: 'select', id: 'free', block: 'b4' }, '*'));
        await frame.locator('[data-edit-block="b4"].edit-block-selected').waitFor();
        // 2.69: "+ חלק חדש כאן" — only after the dashboard said sections may be added; it names the section to add after
        assert.equal(await frame.locator('.edit-add').count(), 0, 'not before the dashboard allows it');
        await edit.page.evaluate(() => (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage({ type: 'config', add: true }, '*'));
        await frame.locator('[data-edit-section="free"] .edit-add').click();
        await edit.page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'add'));
        assert.deepEqual(((await edit.page.evaluate(() => (window as any).msgs)) as { data: any }[]).find((m) => m.data.type === 'add')!.data, { type: 'add', after: 'free' });
        await edit.page.screenshot({ path: path.join(SHOTS, 'edit-blocks.png') });
        await edit.ctx.close();
      } finally {
        const [tpl, ...rest] = was.split('|');
        psql(`update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}'`);
      }
    });

    await step('a section\'s own design (2.68): spacing and a background on a phone, other ones on a computer; at once in the editor, only valid classes', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const settings = { sections: [
        { id: 'hero', type: 'hero', settings: { title: 'FollowMe' } },
        { id: 'about', type: 'text', settings: { title: 'עלינו', text: 'כמה מילים.' },
          style: { padY: 'none', surface: 'dark', align: 'center' }, responsive: { lg: { padY: 'xl', surface: 'accentSoft', width: 'narrow' }, md: { padY: '99px' } } },
      ] };
      psql(`update public.store_theme_versions set template = 'kit', settings = '${JSON.stringify(settings).replace(/'/g, "''")}' where id = '${DRAFT}'`);
      try {
        const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
        const look = (p: any) => p.locator('main > div:has(> .band)').first().evaluate((w: Element) => {
          const b = w.firstElementChild as HTMLElement, cs = getComputedStyle(b);
          const root = getComputedStyle(document.documentElement);
          return { cls: w.className, pad: cs.paddingTop, bg: cs.backgroundColor, align: cs.textAlign, text: root.getPropertyValue('--c-text').trim(),
            wrap: getComputedStyle(b.querySelector('.wrap')!).maxWidth };
        });
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        const ph = await look(page);
        assert.equal(ph.cls, 'sx-py-none sx-sf-dark sx-al-center sx-lg-py-xl sx-lg-sf-accent-soft sx-lg-w-narrow', 'a value off the scale is not there');
        assert.deepEqual([ph.pad, ph.align], ['0px', 'center']);
        assert.notEqual(ph.bg, 'rgba(0, 0, 0, 0)', 'a dark background');
        await ctx.close();
        const desk = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const dp = await desk.newPage();
        await dp.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        const dk = await look(dp);
        assert.deepEqual([dk.pad, dk.align, dk.wrap], ['112px', 'center', '760px'], 'a computer: its own spacing and width; the alignment from the phone');
        assert.notEqual(dk.bg, ph.bg, 'its own background');
        await desk.close();
        // the visual editor: "sectionStyle" — the classes at once, and only of the scales' shape
        const edit = await phone(800);
        await edit.page.goto(`http://127.0.0.1:${DASH_PORT}/frame?src=${encodeURIComponent(url('followme.test', `/?edit=${encodeURIComponent(token)}`))}`);
        const frame = edit.page.frameLocator('#f');
        await frame.locator('[data-edit-section="about"]').waitFor();
        await edit.page.waitForFunction(() => (window as any).msgs.some((m: any) => m.data?.type === 'ready'));
        const post = (m: unknown) => edit.page.evaluate((msg: unknown) => (document.getElementById('f') as HTMLIFrameElement).contentWindow!.postMessage(msg, '*'), m);
        await post({ type: 'sectionStyle', id: 'about', classes: ['sx-py-xl', 'sx-sf-primary'] });
        await frame.locator('[data-edit-section="about"].sx-py-xl.sx-sf-primary').waitFor();
        const cls = await frame.locator('[data-edit-section="about"]').getAttribute('class');
        assert.ok(!/sx-sf-dark|sx-lg-/.test(cls!), 'the old ones are gone');
        await post({ type: 'sectionStyle', id: 'about', classes: ['sx-py-l', 'evil'] });
        await edit.page.waitForTimeout(300);
        assert.equal(await frame.locator('[data-edit-section="about"].sx-py-xl').count(), 1, 'a class off the shape: nothing changes');
        await edit.ctx.close();
      } finally {
        const [tpl, ...rest] = was.split('|');
        psql(`update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}'`);
      }
    });

    // 2.74: what the storefront keeps for shoppers (shared-cache.ts) and what it never keeps
    await step('the shared cache: a store\'s details stay until the dashboard\'s signed refresh; a preview, a price and stock are always read', async () => {
      const name = psql(`select name from public.stores where id = '${FOLLOWME_STORE}'`);
      const item = psql(`select id || '|' || slug || '|' || coalesce(online_price::text, 'null') || '|' || coalesce(online_price, price) from public.catalog_items where business_id = 'aaaaaaaa-0000-4000-8000-00000000000a' and publish_online and not has_variants order by name limit 1`);
      const [itemId, slug, online, price] = item.split('|');
      const shopper = async (p = '/') => (await raw('followme.test', p)).body;
      await refreshAll();
      assert.match(await shopper(), new RegExp(name));   // read once: now kept
      try {
        psql(`update public.stores set name = 'שם חדש לבדיקה' where id = '${FOLLOWME_STORE}'`);
        assert.match(await shopper(), new RegExp(name), 'kept: the old name until the refresh');
        assert.doesNotMatch(await shopper(), /שם חדש לבדיקה/);
        // the owner's preview reads the database
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600))}`));
        assert.match(await text(page), /שם חדש לבדיקה/, 'a preview: the database, at once');
        await ctx.close();
        // a refresh nobody signed, or signed as a preview: refused, nothing dropped
        assert.equal((await rawPost('followme.test', '/api/revalidate', JSON.stringify({ token: makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 60) }))).status, 401);
        assert.equal((await rawPost('followme.test', '/api/revalidate', JSON.stringify({ token: 'x' }))).status, 401);
        assert.doesNotMatch(await shopper(), /שם חדש לבדיקה/);
        await refreshAll();
        assert.match(await shopper(), /שם חדש לבדיקה/, 'after the refresh: the new name');
        // a price is never kept: changed at the register, shown at the next visit
        psql(`update public.catalog_items set online_price = ${Number(price) + 7} where id = '${itemId}'`);
        assert.ok((await shopper(`/products/${encodeURI(slug)}`)).includes(money(Number(price) + 7)), 'the new price at once, with no refresh');
      } finally {
        psql(`update public.stores set name = '${name.replace(/'/g, "''")}' where id = '${FOLLOWME_STORE}'`);
        psql(`update public.catalog_items set online_price = ${online} where id = '${itemId}'`);
        await refreshAll();
      }
    });

    await step('the owner previews the draft theme of a store on the air; the shoppers keep the published one', async () => {
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
      await page.getByRole('heading', { level: 1, name: 'טיוטה חדשה' }).waitFor();
      await page.goto(url('followme.test', '/?preview=off'));
      await page.getByRole('heading', { level: 1, name: 'שקיות FollowMe' }).waitFor();
      await ctx.close();
      assert.match((await raw('followme.test', '/')).body, /שקיות FollowMe/);
    });

    await step('variants (2.63): FollowMe\'s own store and products in the fashion and the beauty kit — each one its header, hero, cards, footer and product page; the shoppers keep the published one', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const before = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      // the kit as the dashboard writes it (kitSettings): its texts and sections — no design, no variants: those come from the kit
      const asWritten = (id: string) => {
        const kit = JSON.parse(readFileSync(path.resolve(ROOT, `../dream-promotion/kits/${id}.json`), 'utf8'));
        const { design: _d, chrome: _c, commerceDesign: _m, ...theme } = kit.theme;
        theme.sections = theme.sections.map(({ variant: _v, ...sec }: any) => sec);
        return JSON.parse(JSON.stringify({ kit: kit.id, ...theme }).split('{{name}}').join('FollowMe').split('"booking"').join('"whatsapp"'));
      };
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const desktop = async () => {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'he-IL' });
        await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
        const page = await ctx.newPage();
        page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
        return { ctx, page };
      };
      const product = psql(`select slug from public.catalog_items where business_id = 'aaaaaaaa-0000-4000-8000-00000000000a' and publish_online order by name limit 1`);
      try {
        const seen = new Set<string>();
        for (const [id, expect] of [
          ['fashion', { body: ['v-h-transparent-overlay', 'v-f-minimal', 'v-pc-editorial', 'v-pp-gallery-left', 'v-sp-airy', 'v-btn-underline', 'v-hs-display'], hero: 'hero--full-image' }],
          ['beauty', { body: ['v-h-centered-logo', 'v-f-centered', 'v-pc-minimal', 'v-pp-gallery-right', 'v-btn-soft', 'v-card-soft'], hero: 'hero--editorial' }],
          ['furniture', { body: ['v-h-minimal', 'v-f-multi-column', 'v-pc-minimal', 'v-pp-wide', 'v-btn-outline'], hero: 'hero--editorial' }],
          ['bags', { body: ['v-h-commerce-wide', 'v-f-multi-column', 'v-pc-classic', 'v-pp-classic'], hero: 'hero--split' }],
          ['services', { body: ['v-h-centered-logo', 'v-f-multi-column', 'v-pc-horizontal', 'v-pp-compact', 'v-card-soft'], hero: 'hero--split' }],
          ['retail', { body: ['v-h-search-heavy', 'v-f-dark', 'v-pc-compact', 'v-sp-compact', 'v-card-shadow'], hero: 'hero--slider' }],
          ['general', { body: ['v-h-compact', 'v-f-minimal', 'v-pc-classic'], hero: 'hero--centered' }],
          ['bags-3d', { body: ['v-h-centered-logo', 'v-f-centered', 'v-pc-editorial', 'v-sp-airy', 'v-hs-display', 'v-card-float'], hero: 'hero--float' }],
        ] as const) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(asWritten(id))}' where id = '${DRAFT}'`);
          for (const open of [phone, desktop]) {
            const { ctx, page } = await open();
            await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
            await page.locator(`section.${expect.hero}`).waitFor();
            const cls = (await page.getAttribute('body', 'class')) ?? '';
            for (const c of expect.body) assert.ok(cls.split(' ').includes(c), `${id}: <body> has ${c} (${cls})`);
            seen.add(`${cls}|${expect.hero}`);
            if (id === 'retail') {
              assert.equal(await page.locator('.hero-slides img').count(), 2, 'retail: both wide pictures in the slider');
              assert.equal(await page.locator('form.header-search input[name="q"]').count(), 1, 'retail: a search field in the header');
            }
            const hero = page.locator('.hero-media img').first();
            assert.match((await hero.getAttribute('src')) ?? '', new RegExp(`^/kit-images/${id}/`), `${id}: the kit's hero picture`);
            assert.ok(await hero.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0), `${id}: it loads`);
            await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
            await page.waitForTimeout(400);
            const w = open === phone ? 'phone' : 'desktop';
            await page.screenshot({ path: path.join(SHOTS, `variants-${id}-home-${w}.png`), fullPage: true });
            if (product) {
              await page.goto(url('followme.test', `/products/${encodeURIComponent(product)}`));
              await page.locator('.product').waitFor();
              await page.screenshot({ path: path.join(SHOTS, `variants-${id}-product-${w}.png`), fullPage: true });
            }
            await page.goto(url('followme.test', '/collections'));
            await page.locator('.tiles').waitFor();
            await page.screenshot({ path: path.join(SHOTS, `variants-${id}-collections-${w}.png`), fullPage: true });
            const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
            assert.ok(sw <= cw, `${id} ${w}: nothing sideways (${sw} > ${cw})`);
            await ctx.close();
          }
        }
        assert.equal(seen.size, 8, 'eight kits, eight different sites');
        // the business's own choice wins over the kit's: a saved header and hero layout, the rest from the kit
        const own = asWritten('fashion');
        own.chrome = { header: 'centered-logo' };
        own.sections = own.sections.map((x: any) => (x.id === 'hero' ? { ...x, variant: 'split' } : x));
        psql(`update public.store_theme_versions set settings = '${sqlq(own)}' where id = '${DRAFT}'`);
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        await page.locator('section.hero--split').waitFor();
        const cls = (await page.getAttribute('body', 'class')) ?? '';
        assert.ok(cls.includes('v-h-centered-logo') && cls.includes('v-f-minimal'), `the business's header, the kit's footer (${cls})`);
        await ctx.close();
      } finally {
        const [tpl, ...rest] = before.split('|');
        psql(`update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}'`);
      }
      // the shoppers: the published version, the look of 2.61 — no variant at all
      const shopper = await raw('followme.test', '/');
      assert.match(shopper.body, /class="v-sp-normal v-hs-normal v-btn-solid v-ct-normal v-card-border v-h-classic v-f-classic v-logo-original v-pc-classic v-cc-grid v-pp-classic"/);
      assert.match(shopper.body, /class="hero hero--split/);
    });

    await step('the hero\'s opening animation (2.130): only when turned on ("on" — junk is off); the picture eager; axe clean once it played; nothing for reduced motion', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const before = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      // the fashion kit (its hero: the picture across the page — "full-image"), as the dashboard writes it, the hero's reveal set to `reveal`
      const fashion = (reveal?: unknown) => {
        const kit = JSON.parse(readFileSync(path.resolve(ROOT, '../dream-promotion/kits/fashion.json'), 'utf8'));
        const { design: _d, chrome: _c, commerceDesign: _m, ...theme } = kit.theme;
        theme.sections = theme.sections.map(({ variant: _v, ...sec }: any) => (sec.type === 'hero' && reveal !== undefined ? { ...sec, settings: { ...sec.settings, reveal } } : sec));
        return JSON.parse(JSON.stringify({ kit: kit.id, ...theme }).split('{{name}}').join('FollowMe').split('"booking"').join('"whatsapp"'));
      };
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const open = async (ctx: any) => {
        const page = await ctx.newPage();
        page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        await page.locator('section.hero--full-image').waitFor();
        return page;
      };
      const revealed = (page: any) => page.evaluate(() => document.querySelector('section.hero')!.classList.contains('hero--reveal'));
      try {
        for (const [reveal, on] of [[undefined, false], ['', false], ['yes', false], [true, false], ['on', true]] as const) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion(reveal))}' where id = '${DRAFT}'`);
          const { ctx, page: first } = await phone();
          await first.close();
          const page = await open(ctx);
          assert.equal(await revealed(page), on, `reveal ${JSON.stringify(reveal)}: ${on ? 'on' : 'off'}`);
          if (on) {
            // the picture: eager, high priority, in the page at once (no display: none, no lazy)
            const img = page.locator('.hero-media img').first();
            assert.deepEqual([await img.getAttribute('loading'), await img.getAttribute('fetchpriority')], ['eager', 'high']);
            assert.deepEqual(await page.evaluate(() => ['.hero-media', '.hero-media img', '.hero-title', '.hero-text > .actions'].map((s) => getComputedStyle(document.querySelector(s)!).animationName)),
              ['hero-reveal-media-clip', 'hero-reveal-zoom', 'hero-reveal-up', 'hero-reveal-up'], 'it plays: the picture (a full-image one opens without a slide), then the words');
            assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.hero-media')!).display), 'none');
            // once: every animation of the hero ends (nothing infinite), and then everything is fully shown
            const ends = await page.evaluate(async () => {
              const list = document.querySelector('section.hero')!.getAnimations({ subtree: true });
              await Promise.all(list.map((a) => a.finished));
              return { count: list.length, longest: Math.max(...list.map((a) => Number(a.effect!.getComputedTiming().endTime))) };
            });
            assert.ok(ends.count >= 3 && ends.longest < 1400, `played once, under 1.4s (${JSON.stringify(ends)})`);
            assert.deepEqual(await page.evaluate(() => ['.hero-media', '.hero-title', '.hero-text > .actions'].map((s) => getComputedStyle(document.querySelector(s)!).opacity)), ['1', '1', '1']);
            const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
            assert.ok(sw <= iw, `nothing sideways (${sw} > ${iw})`);
            await page.screenshot({ path: path.join(SHOTS, 'hero-reveal-fashion-phone.png') });
            // axe on it, WCAG 2.2 A/AA: not one violation
            await page.evaluate(AXE);
            const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
              runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help}`));
            assert.deepEqual(bad, [], bad.join('\n'));
          }
          await ctx.close();
        }
        // a computer: the same on the wide picture
        {
          const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'he-IL' });
          const page = await open(ctx);
          assert.equal(await revealed(page), true);
          await page.evaluate(async () => { await Promise.all(document.querySelector('section.hero')!.getAnimations({ subtree: true }).map((a) => a.finished)); });
          const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
          assert.ok(sw <= cw, `computer: nothing sideways (${sw} > ${cw})`);
          await page.screenshot({ path: path.join(SHOTS, 'hero-reveal-fashion-desktop.png') });
          await ctx.close();
        }
        // whoever asked for less motion: the class is there, the motion is not — and everything is shown from the start
        const calm = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, locale: 'he-IL', reducedMotion: 'reduce' });
        const still = await open(calm);
        assert.equal(await revealed(still), true);
        assert.deepEqual(await still.evaluate(() => ['.hero-media', '.hero-media img', '.hero-title', '.hero-text > .actions'].map((s) => getComputedStyle(document.querySelector(s)!).animationName)),
          ['none', 'none', 'none', 'none']);
        assert.deepEqual(await still.evaluate(() => ['.hero-media', '.hero-title'].map((s) => getComputedStyle(document.querySelector(s)!).opacity)), ['1', '1']);
        assert.equal(await still.evaluate(() => document.querySelector('section.hero')!.getAnimations({ subtree: true }).length), 0);
        await calm.close();
      } finally {
        const [tpl, ...rest] = before.split('|');
        psql(`update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}'`);
      }
      // the shoppers (the published version, no reveal saved): no animation
      assert.doesNotMatch((await raw('followme.test', '/')).body, /hero--reveal/);
    });

    await step('the hero\'s top picture (2.130): a cut-out over the picture, on its side, bottom-aligned, with its words; each way in its own animation (physical, RTL too); shown still without the opening and for reduced motion; axe clean; nothing sideways at 390 and 1280; 2.130.1: on a phone the words above a big cut-out, a long title smaller, the dark footer dark on a dark site, the logo white when picked', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const before = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const LAYER = 'https://cdn.test/owner-cutout.png';
      const figure = cutout(360, 520);
      const logoBefore = psql(`select logo_url from public.stores where id = '${FOLLOWME_STORE}'`);   // '' = no logo (not null)
      const ALT = 'דנה, בעלת העסק';
      // a wide cut-out: as wide as the layer may be (48% / 60% on a phone) — the hardest case for the words and the buttons
      const LAYER_WIDE = 'https://cdn.test/owner-cutout-wide.png';
      const wideFigure = cutout(1100, 520);
      // variant: the hero's own layout (else the kit's — full-image)
      const fashion = (hero: Record<string, unknown>, variant?: string) => {
        const kit = JSON.parse(readFileSync(path.resolve(ROOT, '../dream-promotion/kits/fashion.json'), 'utf8'));
        const { design: _d, chrome: _c, commerceDesign: _m, ...theme } = kit.theme;
        theme.sections = theme.sections.map(({ variant: _v, ...sec }: any) => (sec.type === 'hero' ? { ...sec, ...(variant ? { variant } : {}), settings: { ...sec.settings, ...hero } } : sec));
        return JSON.parse(JSON.stringify({ kit: kit.id, ...theme }).split('{{name}}').join('FollowMe').split('"booking"').join('"whatsapp"'));
      };
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const context = async (width: number, more: Record<string, unknown> = {}) => {
        const ctx = await browser.newContext(width < 700
          ? { viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'he-IL', ...more }
          : { viewport: { width, height: 860 }, locale: 'he-IL', ...more });
        await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
        await ctx.route(LAYER, (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: figure }));
        await ctx.route(LAYER_WIDE, (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: wideFigure }));
        return ctx;
      };
      const open = async (ctx: any, hero = 'section.hero--full-image') => {
        const page = await ctx.newPage();
        page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        await page.locator(hero).waitFor();
        await page.locator('img.hero-layer').waitFor();
        await page.waitForFunction(() => (document.querySelector('img.hero-layer') as HTMLImageElement).complete);
        return page;
      };
      const settle = (page: any) => page.evaluate(async () => { await Promise.all(document.querySelector('section.hero')!.getAnimations({ subtree: true }).map((a) => a.finished)); });
      // where the layer stands, measured: its picture's side, its bottom, its height and width, and where the words are
      const measure = (page: any) => page.evaluate(() => {
        const hero = document.querySelector('section.hero')!.getBoundingClientRect();
        const l = document.querySelector('img.hero-layer')!.getBoundingClientRect();
        const t = document.querySelector('.hero-text')!.getBoundingClientRect();
        return { left: l.left - hero.left, right: hero.right - l.right, bottom: hero.bottom - l.bottom, h: l.height / hero.height, w: l.width / hero.width,
          textMid: (t.left + t.right) / 2 - hero.left, heroW: hero.width, textBottom: t.bottom - hero.top, top: l.top - hero.top };
      });
      const noSideways = async (page: any, what: string) => {
        const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        assert.ok(sw <= cw, `${what}: nothing sideways (${sw} > ${cw})`);
      };
      const axe = async (page: any, what: string) => {
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help}`));
        assert.deepEqual(bad, [], `${what}: ${bad.join('\n')}`);
      };
      try {
        // each way in, on both sides, on a phone and a computer
        for (const [side, from] of [['left', 'left'], ['right', 'right'], ['left', 'bottom'], ['right', 'top'], ['left', 'fade']] as const) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ reveal: 'on', layer: LAYER, layerAlt: ALT, layerSide: side, layerFrom: from }))}' where id = '${DRAFT}'`);
          for (const width of [390, 1280]) {
            const what = `${side} / from ${from} / ${width}`;
            const ctx = await context(width);
            const page = await open(ctx);
            const cls = (await page.getAttribute('section.hero', 'class')) ?? '';
            for (const c of ['hero--reveal', 'hero-has-layer', `hero-layer-${side}`, `hero-from-${from}`]) assert.ok(cls.split(' ').includes(c), `${what}: ${c} (${cls})`);
            const img = page.locator('img.hero-layer');
            assert.deepEqual([await img.getAttribute('alt'), await img.getAttribute('loading'), await img.getAttribute('fetchpriority')], [ALT, 'eager', 'low'], `${what}: its words; eager, "low" — the kit picture behind it (the LCP) first (2.141.2)`);
            assert.equal(await page.locator('.hero-media img.hero-img').first().getAttribute('fetchpriority'), 'high', 'the picture behind it keeps the priority');
            assert.equal(await img.evaluate((el: Element) => getComputedStyle(el).animationName), `hero-layer-${from}`, `${what}: its way in`);
            assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.hero-media')!).animationName), 'none', 'the frame itself stands still (the layer enters on its own)');
            await settle(page);
            assert.equal(await img.evaluate((el: Element) => getComputedStyle(el).opacity), '1');
            const m = await measure(page);
            assert.ok(m[side] <= 1, `${what}: on the ${side} (${JSON.stringify(m)})`);
            assert.ok(m.bottom <= 1 && m.bottom >= -1, `${what}: on the bottom edge (${JSON.stringify(m)})`);
            if (width >= 700) {
              assert.ok(Math.abs(m.h - 0.92) < 0.02 && m.w <= 0.481, `${what}: 92% high, at most half wide (${JSON.stringify(m)})`);
              assert.ok(side === 'left' ? m.textMid > m.heroW / 2 : m.textMid < m.heroW / 2, `${what}: the words on the other side (${JSON.stringify(m)})`);
            } else {
              // 2.130.1: on a phone the owner stands under the words, 88% wide, in all the height left (at least 240px) — never over them
              assert.ok(Math.abs(m.w - 0.88) < 0.01 && m.h * (await page.evaluate(() => document.querySelector('section.hero')!.getBoundingClientRect().height)) >= 239, `${what}: 88% wide, at least 240px high (${JSON.stringify(m)})`);
              assert.ok(m.textBottom <= m.top + 1, `${what}: the words above the layer (${JSON.stringify(m)})`);
            }
            await noSideways(page, what);
            if (from === side) {
              await page.screenshot({ path: path.join(SHOTS, `hero-layer-fashion-${side}-${width < 700 ? 'phone' : 'desktop'}.png`) });
              await axe(page, what);
            }
            await ctx.close();
          }
        }
        // without the opening: the layer is simply there, still
        psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ layer: LAYER, layerAlt: ALT }))}' where id = '${DRAFT}'`);
        {
          const ctx = await context(390);
          const page = await open(ctx);
          assert.equal(await page.evaluate(() => document.querySelector('section.hero')!.classList.contains('hero--reveal')), false);
          assert.deepEqual([await page.evaluate(() => document.querySelector('section.hero')!.getAnimations({ subtree: true }).length),
            await page.locator('img.hero-layer').evaluate((el: Element) => getComputedStyle(el).opacity)], [0, '1'], 'no animation, fully shown');
          const m = await measure(page);
          assert.ok(m.left <= 1, `the default side: left (${JSON.stringify(m)})`);
          await axe(page, 'still, phone');
          await ctx.close();
        }
        // whoever asked for less motion: the opening is on, the layer and everything else stand still
        psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ reveal: 'on', layer: LAYER, layerAlt: ALT, layerSide: 'right', layerFrom: 'top' }))}' where id = '${DRAFT}'`);
        for (const width of [390, 1280]) {
          const ctx = await context(width, { reducedMotion: 'reduce' });
          const page = await open(ctx);
          assert.equal(await page.evaluate(() => document.querySelector('section.hero')!.classList.contains('hero--reveal')), true);
          assert.deepEqual(await page.evaluate(() => ['.hero-media', '.hero-media > :not(.hero-layer)', '.hero-media img.hero-img', 'img.hero-layer', '.hero-title']
            .map((x) => getComputedStyle(document.querySelector(x)!).animationName)), ['none', 'none', 'none', 'none', 'none'], `reduced motion ${width}`);
          assert.equal(await page.evaluate(() => document.querySelector('section.hero')!.getAnimations({ subtree: true }).length), 0);
          await noSideways(page, `reduced motion ${width}`);
          await ctx.close();
        }
        // a tablet and a small laptop (768, 1024): the words keep to their own half — never over the owner's photo — on the
        // dark side gradient; the widest layer there may be, on both sides
        for (const side of ['left', 'right'] as const) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ layer: LAYER_WIDE, layerAlt: ALT, layerSide: side }))}' where id = '${DRAFT}'`);
          for (const width of [768, 1024]) {
            const what = `full-image, ${side}, ${width}`;
            const ctx = await context(width);
            const page = await open(ctx);
            const box = await page.evaluate(() => {
              const t = document.querySelector('.hero-text')!.getBoundingClientRect(), l = document.querySelector('img.hero-layer')!.getBoundingClientRect();
              return { text: [Math.round(t.left), Math.round(t.right)], layer: [Math.round(l.left), Math.round(l.right)], gradient: getComputedStyle(document.querySelector('section.hero')!, '::after').backgroundImage };
            });
            assert.ok(box.text[1] <= box.layer[0] || box.text[0] >= box.layer[1], `${what}: the words and the layer side by side, never over each other (${JSON.stringify(box)})`);
            assert.ok(side === 'left' ? box.text[0] >= box.layer[1] : box.text[1] <= box.layer[0], `${what}: the words on the other side (${JSON.stringify(box)})`);
            assert.match(box.gradient, new RegExp(`linear-gradient\\(${side === 'left' ? '270deg' : '90deg'}, rgba\\(0, 0, 0, 0\\.6\\), rgba\\(0, 0, 0, 0\\) 75%\\)`), `${what}: the side gradient behind the words (${box.gradient})`);
            await noSideways(page, what);
            await page.screenshot({ path: path.join(SHOTS, `hero-layer-fashion-${side}-${width}.png`) });
            if (width === 768) await axe(page, what);
            await ctx.close();
          }
        }
        // centered: the layer stays inside its frame, under the box of words — the buttons take the click, also where the layer's
        // (transparent) box lies over them
        psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ reveal: 'on', layer: LAYER_WIDE, layerAlt: ALT, layerSide: 'right', layerFrom: 'fade' }, 'centered'))}' where id = '${DRAFT}'`);
        for (const width of [390, 1280]) {
          const what = `centered ${width}`;
          const ctx = await context(width);
          const page = await open(ctx, 'section.hero--centered');
          await settle(page);
          const primary = page.locator('section.hero .actions .btn-primary');
          await primary.scrollIntoViewIfNeeded();
          const hit = await page.evaluate(() => {
            const b = document.querySelector('section.hero .actions .btn-primary')!.getBoundingClientRect();
            const l = document.querySelector('img.hero-layer')!.getBoundingClientRect();
            const x = b.left + b.width / 2, y = b.top + b.height / 2;
            const at = document.elementFromPoint(x, y);
            return { button: Boolean(at?.closest('.btn-primary')), at: at ? `${at.tagName}.${at.className}` : null, under: x >= l.left && x <= l.right && y >= l.top && y <= l.bottom,
              events: getComputedStyle(document.querySelector('img.hero-layer')!).pointerEvents };
          });
          assert.ok(hit.button, `${what}: the primary button takes the click (${JSON.stringify(hit)})`);
          assert.equal(hit.events, 'none', `${what}: the layer never takes a click`);
          await primary.click({ trial: true, timeout: 5_000 });
          await noSideways(page, what);
          await page.screenshot({ path: path.join(SHOTS, `hero-layer-centered-${width < 700 ? 'phone' : 'desktop'}.png`) });
          await axe(page, what);
          assert.ok(hit.under, `${what}: the case that matters — the layer's box lies over the button (${JSON.stringify(hit)})`);
          await ctx.close();
        }
        // float: the picture opens, then floats as always; slider and float — the frame never clips (the slider's bleed, float's
        // turn and shadow)
        for (const variant of ['float', 'slider'] as const) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ reveal: 'on', layer: LAYER, layerAlt: ALT }, variant))}' where id = '${DRAFT}'`);
          for (const width of [390, 1280]) {
            const what = `${variant} ${width}`;
            const ctx = await context(width);
            const page = await open(ctx, `section.hero--${variant}`);
            assert.notEqual(await page.evaluate(() => getComputedStyle(document.querySelector('section.hero .hero-media')!).overflowX), 'clip', `${what}: the frame does not clip`);
            if (variant === 'float') {
              const img = page.locator('section.hero .hero-media > .hero-img');
              assert.match(await img.evaluate((el: Element) => getComputedStyle(el).animationName), /^hero-reveal-media, hero-float$/, `${what}: opens, then floats`);
              await page.waitForTimeout(1300);
              const running = await img.evaluate((el: Element) => el.getAnimations().map((a: any) => `${a.animationName}:${a.playState}`));
              assert.ok(running.includes('hero-float:running'), `${what}: still floating after the opening (${running})`);
            }
            await noSideways(page, what);
            await ctx.close();
          }
        }
        // 2.130.1 — phones 375 / 390 / 430, a long title (a whole sentence, the hardest case): the words at the top, both buttons
        // take their click and stand above the owner; the picture behind turns its own side toward her (a wide banner keeps its
        // middle otherwise — an empty strip on a phone); the top gradient behind the words
        const LONG = 'ברוכים הבאים לעולם הטיפוח ומרכז ההכשרה של דנה כהן';
        for (const side of ['left', 'right'] as const) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ reveal: 'on', layer: LAYER, layerAlt: ALT, layerSide: side, layerFrom: side, title: LONG }))}' where id = '${DRAFT}'`);
          for (const width of [375, 390, 430]) {
            const what = `phone ${width}, ${side}, long title`;
            const ctx = await context(width);
            const page = await open(ctx);
            await settle(page);
            assert.ok(((await page.getAttribute('section.hero', 'class')) ?? '').split(' ').includes('hero--long-title'), `${what}: marked long`);
            const m = await measure(page);
            assert.ok(m.h >= 0.3 && m[side] <= 1 && Math.abs(m.bottom) <= 1 && m.textBottom <= m.top + 1, `${what}: big, on its side, on the bottom edge, under the words (${JSON.stringify(m)})`);
            const hit = await page.evaluate(() => {
              const l = document.querySelector('img.hero-layer')!.getBoundingClientRect();
              return ['.btn-primary', '.btn-ghost'].map((b) => {
                const r = document.querySelector(`section.hero .actions ${b}`)!.getBoundingClientRect();
                const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                return { b, takes: Boolean(at?.closest(b)), above: r.bottom <= l.top + 1, at: at ? `${at.tagName}.${at.className}` : null };
              });
            });
            for (const h of hit) assert.ok(h.takes && h.above, `${what}: ${h.b} takes the click, above the owner (${JSON.stringify(hit)})`);
            const look = await page.evaluate(() => ({ pos: getComputedStyle(document.querySelector('.hero-media img.hero-img')!).objectPosition,
              gradient: getComputedStyle(document.querySelector('section.hero')!, '::after').backgroundImage,
              text: document.querySelector('.hero-text')!.getBoundingClientRect().top - document.querySelector('section.hero')!.getBoundingClientRect().top }));
            assert.equal(look.pos, side === 'left' ? '0% 50%' : '100% 50%', `${what}: the picture behind turned to her side`);
            assert.match(look.gradient, /^linear-gradient\(rgba\(0, 0, 0, 0\.1\), rgba\(0, 0, 0, 0\.55\) 17%/, `${what}: the top gradient (${look.gradient})`);
            assert.ok(look.text < m.top / 2, `${what}: the words at the top (${look.text}, ${JSON.stringify(m)})`);
            // entering "from top" she passes under the words, never over them
            assert.deepEqual(await page.evaluate(() => ['.hero-text', 'img.hero-layer'].map((x) => getComputedStyle(document.querySelector(x)!).zIndex)), ['2', '1'], `${what}: the words over the layer`);
            await noSideways(page, what);
            if (width === 390) {
              await page.screenshot({ path: path.join(SHOTS, `hero-layer-phone-long-${side}.png`) });
              await axe(page, what);
            }
            await ctx.close();
          }
        }
        // 2.130.1 — the words carry their own shade on a phone: a white picture behind, a long title, the kit's subtitle and both
        // buttons on a short phone (the 600px floor) — behind the subtitle and the ghost button nothing lighter than #777
        {
          const WHITE = 'https://cdn.test/white-banner.png';
          const white = png(400, 200, [255, 255, 255]);
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion({ image: WHITE, layer: LAYER, layerAlt: ALT, title: LONG }))}' where id = '${DRAFT}'`);
          const ctx = await context(390, { viewport: { width: 390, height: 640 } });
          await ctx.route(WHITE, (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: white }));
          const page = await open(ctx);
          await page.waitForFunction(() => [...document.querySelectorAll('section.hero img')].every((i) => (i as HTMLImageElement).complete));
          assert.ok(await page.locator('section.hero .hero-sub').count() === 1, 'the kit\'s subtitle is there');
          // the words themselves out of the way (CSSOM — the CSP allows it), then the pixels behind them
          await page.evaluate(() => document.querySelectorAll('section.hero .hero-text *').forEach((el) => {
            (el as HTMLElement).style.setProperty('color', 'transparent', 'important');
            (el as HTMLElement).style.setProperty('border-color', 'transparent', 'important');
            (el as HTMLElement).style.setProperty('background', 'transparent', 'important');
            (el as HTMLElement).style.setProperty('text-shadow', 'none', 'important');
          }));
          const cmp = await (await browser.newContext()).newPage();
          await cmp.evaluate('window.__name = (f) => f');
          for (const sel of ['section.hero .hero-sub', 'section.hero .actions .btn-ghost']) {
            const shot: Buffer = await page.locator(sel).screenshot();
            const lightest = await cmp.evaluate(async (b64: string) => {
              const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
              const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
              const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
              const d = g.getImageData(0, 0, c.width, c.height).data;
              let max = 0;
              for (let i = 0; i < d.length; i += 4) max = Math.max(max, d[i], d[i + 1], d[i + 2]);
              return max;
            }, shot.toString('base64'));
            assert.ok(lightest <= 0x77, `the shade behind ${sel} on a white picture: ${lightest} > ${0x77}`);
          }
          await cmp.context().close();
          await ctx.close();
        }
        // 2.130.1 — a long title on a computer: two or three lines, not four giant ones; the words still beside the layer (1024);
        // a short title (the kit's own) is not marked and keeps its size
        for (const [hero, width] of [[{ layer: LAYER_WIDE, layerAlt: ALT, layerSide: 'left', title: LONG }, 1024], [{ layer: LAYER_WIDE, layerAlt: ALT, layerSide: 'left', title: LONG }, 1280],
          [{ layer: LAYER, layerAlt: ALT }, 1280]] as const) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(fashion(hero))}' where id = '${DRAFT}'`);
          const long = 'title' in hero;
          const what = `computer ${width}, ${long ? 'long' : 'short'} title`;
          const ctx = await context(width);
          const page = await open(ctx);
          const t = await page.evaluate(() => {
            const h = document.querySelector('.hero-title')!, r = h.getBoundingClientRect(), cs = getComputedStyle(h);
            const l = document.querySelector('img.hero-layer')!.getBoundingClientRect(), x = document.querySelector('.hero-text')!.getBoundingClientRect();
            return { lines: Math.round(r.height / parseFloat(cs.lineHeight)), size: parseFloat(cs.fontSize), cls: document.querySelector('section.hero')!.className,
              apart: x.left >= l.right - 1 };
          });
          assert.equal(t.cls.split(' ').includes('hero--long-title'), long, `${what}: ${t.cls}`);
          if (long) {
            assert.ok(t.lines >= 2 && t.lines <= 3, `${what}: two or three lines (${JSON.stringify(t)})`);
            assert.ok(t.apart, `${what}: the words beside the layer (${JSON.stringify(t)})`);
          } else assert.ok(t.size >= 57, `${what}: a short title keeps its size (${JSON.stringify(t)})`);
          if (long && width === 1280) await page.screenshot({ path: path.join(SHOTS, 'hero-long-title-1280.png') });
          await ctx.close();
        }
        // 2.130.1 — the dark footer: dark on a dark site too (the swap of the page's colours made it white there) — the surface
        // with the text colour; on a light site still the swap; axe clean on both
        // 2.130.1 — and the logo white (chrome.logoOnDark 'white'): a dark logo on a dark header; the logo as uploaded otherwise
        const DARK = { background: '#000000', surface: '#141414', text: '#ffffff', muted: '#bdbdbd', primary: '#c4a194', accent: '#c4a194', accentSoft: '#2a211e', border: '#3a3a3a' };
        psql(`update public.stores set logo_url = 'https://cdn.test/logo-dark.png' where id = '${FOLLOWME_STORE}'`);
        const PRODUCT = psql(`select slug from public.catalog_items where business_id = 'aaaaaaaa-0000-4000-8000-00000000000a' and publish_online order by name limit 1`);
        for (const dark of [true, false]) {
          const base = fashion({});
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq({ ...base, ...(dark ? { colors: DARK } : {}), chrome: { footer: 'dark', logoOnDark: 'white' } })}' where id = '${DRAFT}'`);
          const what = `the dark footer on a ${dark ? 'dark' : 'light'} site`;
          const ctx = await context(1280);
          const page = await ctx.newPage();
          await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
          await page.locator('footer.site-footer').waitFor();
          // (no named function inside evaluate: tsx would wrap it in a helper the page does not have)
          const raw0 = await page.evaluate(() => {
            const cs = getComputedStyle(document.querySelector('.site-footer')!), root = getComputedStyle(document.documentElement);
            return { bg: cs.backgroundColor, fg: cs.color, body: document.body.className, text: root.getPropertyValue('--c-text'), page: root.getPropertyValue('--c-bg'),
              surface: root.getPropertyValue('--c-surface') };
          });
          const rgb = (hex: string) => { const n = parseInt(hex.trim().slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };
          const f = { ...raw0, text: rgb(raw0.text), page: rgb(raw0.page), surface: rgb(raw0.surface) };
          assert.ok(f.body.split(' ').includes('v-f-dark'), `${what}: ${f.body}`);
          assert.ok(f.body.split(' ').includes('v-logo-white'), `${what}: the logo's choice (${f.body})`);
          // the logo white only where the header is dark: on a dark site everywhere; on a light one only see-through over the
          // full-image hero of the home page — on a product page (a light header) as uploaded
          const logoFilter = () => page.locator('header .brand-logo').evaluate((el: Element) => getComputedStyle(el).filter);
          assert.equal(await logoFilter(), 'brightness(0) invert(1)', `${what}: white over the full-image hero`);
          await page.goto(url('followme.test', `/products/${PRODUCT}`));
          await page.locator('header .brand-logo').waitFor();
          assert.equal(await logoFilter(), dark ? 'brightness(0) invert(1)' : 'none', `${what}: a product page`);
          await page.goto(url('followme.test', '/'));
          await page.locator('footer.site-footer').waitFor();
          if (dark) assert.deepEqual([f.bg, f.fg], [f.surface, f.text], `${what}: the surface, the text colour (${JSON.stringify(f)})`);
          else assert.deepEqual([f.bg, f.fg], [f.text, f.page], `${what}: the page's colours swapped, as before (${JSON.stringify(f)})`);
          await page.locator('footer.site-footer').scrollIntoViewIfNeeded();
          await page.locator('footer.site-footer').screenshot({ path: path.join(SHOTS, `footer-dark-on-${dark ? 'dark' : 'light'}.png`) });
          await axe(page, what);
          await ctx.close();
        }
      } finally {
        const [tpl, ...rest] = before.split('|');
        psql(`update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}'`);
        psql(`update public.stores set logo_url = '${logoBefore.replace(/'/g, "''")}' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
      }
      assert.doesNotMatch((await raw('followme.test', '/')).body, /hero-layer/, 'the shoppers: the published version, no layer');
    });

    await step('a kit\'s preview (2.64): FollowMe — its products, prices and details — on three kits and in full, with the token only; nothing in the database changes', async () => {
      const snapshot = () => psql(`select md5(string_agg(t, '|' order by t)) from (
          select 'v' || id || status || template || settings::text as t from public.store_theme_versions where store_id = '${FOLLOWME_STORE}'
          union all select 'p' || id || title || body || published::text from public.store_pages where store_id = '${FOLLOWME_STORE}'
          union all select 'm' || kind || items::text from public.store_menus where store_id = '${FOLLOWME_STORE}'
          union all select 'c' || id || title || slug from public.catalog_collections where business_id = 'aaaaaaaa-0000-4000-8000-00000000000a'
          union all select 'i' || id || name || price::text from public.catalog_items where business_id = 'aaaaaaaa-0000-4000-8000-00000000000a') x`);
      const before = snapshot();
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const { ctx, page } = await phone();
      const looks = new Set<string>();
      for (const [kit, header] of [['fashion', 'v-h-transparent-overlay'], ['beauty', 'v-h-centered-logo'], ['retail', 'v-h-search-heavy']] as const) {
        await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}&kit=${kit}&kitmode=design`));
        await page.locator('.preview-bar', { hasText: 'שום דבר לא נשמר' }).waitFor();
        assert.equal(new URL(page.url()).search, '', 'the address loses the token and the kit');
        const cls = (await page.getAttribute('body', 'class')) ?? '';
        assert.ok(cls.includes(header), `${kit}: its header (${cls})`);
        looks.add(cls);
        assert.match(await text(page), /טיוטה חדשה/, `${kit}: the store's own hero text (the draft's)`);
        // another page of the store: still the kit, with the store's own product and price
        await page.goto(url('followme.test', '/collections/all'));
        assert.ok(((await page.getAttribute('body', 'class')) ?? '').includes(header), `${kit}: the choice stays from page to page`);
        assert.match(await text(page), /שקית בד/);
        await page.screenshot({ path: path.join(SHOTS, `kit-preview-${kit}-phone.png`), fullPage: true });
      }
      assert.equal(looks.size, 3, 'three different looks');
      // the full kit: its own home page, with the store's name; then back to the store's own draft
      await page.goto(url('followme.test', '/?kit=beauty&kitmode=full'));
      await page.locator('.preview-bar', { hasText: 'הערכה המלאה' }).waitFor();
      assert.ok(await page.locator('#before-after').count() === 1, 'the beauty kit\'s own sections');
      await page.getByRole('link', { name: 'חזרה לטיוטה שלכם' }).click();
      await page.getByRole('heading', { level: 1, name: 'טיוטה חדשה' }).waitFor();
      assert.ok(!((await page.getAttribute('body', 'class')) ?? '').includes('v-h-centered-logo'));
      await ctx.close();
      // a shopper who brings the cookie (no token): nothing different
      const shopper = await raw('followme.test', '/', { cookie: 'sf_kit=fashion:design' });
      assert.match(shopper.body, /class="v-sp-normal v-hs-normal v-btn-solid v-ct-normal v-card-border v-h-classic/);
      assert.ok(!/שום דבר לא נשמר/.test(shopper.body));
      assert.equal(snapshot(), before, 'the database is exactly as it was');
    });

    // 2.72 (the spec's section 87): what every kit looks like, held against saved pictures — FollowMe's own data (its
    // products, prices, collections and menus) in each kit in full: the home page on a computer and on a phone, a product,
    // the collection, the footer. Pictures differ a little from run to run (fonts, image decoding): a picture fails only
    // when more than VISUAL_MAX of its pixels changed clearly. `npm run visual:update` saves new ones after a change meant.
    await step('visual regression: every kit — home (computer, phone), a product, the collection, the footer — against their saved pictures', async () => {
      const dir = path.join(__dirname, 'visual');
      // VISUAL_UPDATE=1 saves every picture; VISUAL_UPDATE=<kit> (2.101) saves that kit's only — a new kit — and compares the rest
      const only = process.env.VISUAL_UPDATE && process.env.VISUAL_UPDATE !== '1' ? `${process.env.VISUAL_UPDATE}-` : '';
      const update = Boolean(process.env.VISUAL_UPDATE) && !only;
      mkdirSync(dir, { recursive: true });
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const product = psql(`select slug from public.catalog_items where business_id = 'aaaaaaaa-0000-4000-8000-00000000000a' and publish_online order by name limit 1`);
      const kits = readdirSync(path.resolve(ROOT, '../dream-promotion/kits')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
      const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 0.5, locale: 'he-IL' });
      const mob = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: 'he-IL' });
      for (const c of [desk, mob]) await c.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
      const [dp, mp] = [await desk.newPage(), await mob.newPage()];
      const cmp = await (await browser.newContext()).newPage();   // compares two pictures in a canvas (no image library)
      await cmp.evaluate('window.__name = (f) => f');   // tsx names the functions it hands the page with a helper of its own
      const ready = async (p: any) => {
        // after the page is hydrated: a bar removed before it comes back when React renders the page again (2.103 — seen once,
        // the collection of bags-3d 20px lower)
        await p.waitForLoadState('networkidle');
        // 2.104: the accessibility button too — its own pictures are in its step (a11y-*); the kits' pictures stay as they were
        await p.evaluate(() => document.querySelectorAll('.preview-bar, .consent, .a11y').forEach((e) => e.remove()));
        await p.evaluate(() => document.fonts.ready);
        await p.waitForFunction(() => Array.from(document.images).filter((i) => { const r = i.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }).every((i) => i.complete));
      };
      const failed: string[] = [];
      const check = async (name: string, shot: Buffer) => {
        const file = path.join(dir, `${name}.jpg`);
        if (update || (only && name.startsWith(only))) { writeFileSync(file, shot); return; }
        if (!existsSync(file)) { failed.push(`${name}: no saved picture — npm run visual:update`); return; }
        const r = await cmp.evaluate(async ([a, b]: string[]) => {
          const load = (src: string) => new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
          const [x, y] = await Promise.all([load(a), load(b)]);
          if (x.width !== y.width || x.height !== y.height) return { size: `${x.width}x${x.height} ≠ ${y.width}x${y.height}`, ratio: 1, diff: '' };
          const px = (img: HTMLImageElement) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d')!; g.drawImage(img, 0, 0); return g.getImageData(0, 0, c.width, c.height); };
          const [p, q] = [px(x), px(y)];
          const out = new ImageData(p.width, p.height);
          let n = 0;
          for (let i = 0; i < p.data.length; i += 4) {
            const d = Math.max(Math.abs(p.data[i] - q.data[i]), Math.abs(p.data[i + 1] - q.data[i + 1]), Math.abs(p.data[i + 2] - q.data[i + 2]));
            const bad = d > 48; if (bad) n++;
            out.data[i] = bad ? 255 : p.data[i] / 3; out.data[i + 1] = bad ? 0 : p.data[i + 1] / 3; out.data[i + 2] = bad ? 0 : p.data[i + 2] / 3; out.data[i + 3] = 255;
          }
          const c = document.createElement('canvas'); c.width = p.width; c.height = p.height; c.getContext('2d')!.putImageData(out, 0, 0);
          return { size: '', ratio: n / (p.width * p.height), diff: c.toDataURL('image/png') };
        }, [`data:image/jpeg;base64,${readFileSync(file).toString('base64')}`, `data:image/jpeg;base64,${shot.toString('base64')}`]);
        visualRatios.push([name, r.ratio]);
        if (r.size || r.ratio > VISUAL_MAX) {
          writeFileSync(path.join(SHOTS, `visual-${name}.actual.jpg`), shot);
          if (r.diff) writeFileSync(path.join(SHOTS, `visual-${name}.diff.png`), Buffer.from(r.diff.split(',')[1], 'base64'));
          failed.push(`${name}: ${r.size || `${(r.ratio * 100).toFixed(2)}% of the pixels changed`} (tests/e2e/shots/visual-${name}.diff.png)`);
        }
      };
      const shoot = (p: any, opts: Record<string, unknown> = {}) => p.screenshot({ type: 'jpeg', quality: 80, animations: 'disabled', caret: 'hide', ...opts });
      await dp.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
      await mp.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
      for (const kit of kits) {
        for (const p of [dp, mp]) { await p.goto(url('followme.test', `/?kit=${kit}&kitmode=full`)); await p.locator('.preview-bar').waitFor(); await ready(p); }
        await check(`${kit}-home-computer`, await shoot(dp));
        await check(`${kit}-home-phone`, await shoot(mp));
        await dp.goto(url('followme.test', `/products/${product}`)); await ready(dp);
        await check(`${kit}-product-computer`, await shoot(dp));
        await dp.goto(url('followme.test', '/collections/all')); await ready(dp);
        await check(`${kit}-collection-computer`, await shoot(dp));
        const footer = dp.locator('footer.site-footer');
        await footer.scrollIntoViewIfNeeded(); await ready(dp);
        await check(`${kit}-footer-computer`, await footer.screenshot({ type: 'jpeg', quality: 80, animations: 'disabled' }));
      }
      await desk.close(); await mob.close();
      if (update) console.log(`# visual: ${kits.length * 5} pictures saved in tests/e2e/visual`);
      else console.log(`# visual: the largest change ${(Math.max(...visualRatios.map((x) => x[1])) * 100).toFixed(3)}% (${visualRatios.sort((a, b) => b[1] - a[1])[0][0]})`);
      assert.deepEqual(failed, [], failed.join('\n'));
    });

    // 2.101: a catalog of models (the kit "שקיות יוקרה 3D") — a model is not a product: filters in the page, 12 at a time, a
    // quote on WhatsApp with the model's name and brand; a category card opens the catalog on its category; a model without
    // a picture is drawn in its brand's colour; the floating look stands still for a visitor who asked for less motion
    await step('2.101 — a catalog of models: a category card, filters, 12 at a time, a quote on WhatsApp, the drawing — no cart, no price', async () => {
      const { ctx, page } = await phone();
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
      await page.goto(url('followme.test', '/?kit=bags-3d&kitmode=full'));
      const catalog = page.locator('#catalog');
      await catalog.getByRole('heading', { level: 2, name: 'קטלוג הדגמים' }).waitFor();
      const models = catalog.locator('.sc-item');
      await catalog.getByText('מוצגים 12 מתוך 60 דגמים', { exact: true }).waitFor();
      assert.equal(await models.count(), 12, 'the first 12 of 60');
      const quote = models.first().getByRole('link', { name: /בקשת הצעת מחיר/ });
      assert.equal(await quote.getAttribute('target'), '_blank');
      assert.equal(decodeURIComponent((await quote.getAttribute('href'))!),
        'https://wa.me/972501234567?text=היי, אשמח לקבל הצעת מחיר על הדגם "שקית נייר שחורה עם חבל" (Aurelle) מהקטלוג באתר של FollowMe Collection.');
      assert.equal(await models.first().locator('img').getAttribute('src'), '/kit-images/bags-3d/bag-001.webp', 'the model\'s picture, by its file');
      assert.equal(await catalog.getByText(/₪|הוספה לסל/).count(), 0, 'no price, no cart');
      // a category card opens the catalog on its category; then a handle, a material, and "ניקוי הסינון"
      await page.locator('#categories').getByRole('link', { name: /קופסאות מתנה/ }).click();
      await catalog.getByRole('button', { name: 'קופסאות מתנה', pressed: true }).waitFor();
      await catalog.getByText('10 דגמים', { exact: true }).waitFor();
      assert.ok(await page.evaluate(() => {
        const row = document.querySelector('#catalog .sc-cats')!, chip = row.querySelector('[aria-pressed="true"]')!;
        const r = row.getBoundingClientRect(), c = chip.getBoundingClientRect();
        return c.left >= r.left - 1 && c.right <= r.right + 1;
      }), 'the chosen category in sight, in its row');
      await catalog.getByLabel('ידית').selectOption('עור');
      await catalog.getByText('2 דגמים', { exact: true }).waitFor();
      assert.deepEqual(await models.locator('h3').allInnerTexts(), ['קופסה אפורה עם ידיות עור', 'קופסת בקבוק שחורה']);
      assert.equal(await catalog.getByLabel('חומר').locator('option', { hasText: 'נייר קרפט' }).evaluate((o: HTMLOptionElement) => o.disabled), true, 'a choice that leaves nothing is off');
      // a chip that leaves nothing carries hidden words: out of sight in the row that scrolls, they must not widen the page
      const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      assert.ok(sw <= iw, `filtered: nothing sideways (${sw} > ${iw})`);
      await catalog.getByRole('button', { name: 'ניקוי הסינון' }).first().click();
      await catalog.getByText('מוצגים 12 מתוך 60 דגמים', { exact: true }).waitFor();
      await catalog.getByLabel('חומר').selectOption('קטיפה וסאטן');
      await catalog.getByText('3 דגמים', { exact: true }).waitFor();
      await catalog.getByRole('button', { name: 'ניקוי הסינון' }).first().click();
      // 12 more: the first of them takes the focus
      await catalog.getByRole('button', { name: 'עוד דגמים (48)' }).click();
      await catalog.getByText('מוצגים 24 מתוך 60 דגמים', { exact: true }).waitFor();
      assert.equal(await models.count(), 24);
      assert.equal(await page.evaluate(() => document.activeElement?.querySelector('h3')?.textContent), 'שקית זהב מתכתי');
      // the floating look: moves for a visitor who did not ask otherwise, stands still for one who asked for less motion
      const moving = await page.evaluate(() => getComputedStyle(document.querySelector('.hero--float .hero-img')!).animationName);
      assert.equal(moving, 'hero-float');
      await ctx.close();
      const calm = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, locale: 'he-IL', reducedMotion: 'reduce' });
      const still = await calm.newPage();
      await still.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
      await still.goto(url('followme.test', '/?kit=bags-3d&kitmode=full'));
      await still.locator('#catalog .sc-item').first().waitFor();
      assert.deepEqual(await still.evaluate(() => ['.hero--float .hero-img', '.fcard'].map((s) => getComputedStyle(document.querySelector(s)!).animationName)), ['none', 'none']);
      await calm.close();
      for (const width of [375, 430]) {
        const p = await phone(width);
        await p.page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        await p.page.goto(url('followme.test', '/?kit=bags-3d&kitmode=full'));
        await p.page.locator('#catalog .sc-item').first().waitFor();
        const [sw, iw] = await p.page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
        assert.ok(sw <= iw, `bags-3d at ${width}: nothing sideways (${sw} > ${iw})`);
        await p.ctx.close();
      }
      // the page as the server sends it: no style attribute (the CSP), and the word of the platform nowhere
      const html = (await raw('followme.test', '/', { cookie: `sf_preview=${token}; sf_kit=bags-3d:full` })).body;
      assert.match(html, /קטלוג הדגמים/);
      assert.doesNotMatch(html, /\sstyle="/);
      assert.ok(!/dream/i.test(html), 'Dream is never named to a shopper');
      // a model without a picture of its own: the kit's by its file, else a drawing in its brand's colour (the draft store's
      // draft for a moment — it has no WhatsApp, so the quote goes to its contact section)
      const rows = psql(`select coalesce(json_agg(json_build_object('id', id, 'template', template, 'settings', settings)), '[]') from public.store_theme_versions where store_id = '${DRAFT_STORE}'`);
      const settings = { kit: 'bags-3d', sections: [{ id: 'catalog', type: 'showcase', settings: { title: 'דגמים', items: [
        { name: 'דגם בלי תמונה', brand: 'Halden & Rose', color: '#1F2A40', category: 'א', handle: 'חבל', minQty: 100, pic: '' },
        { name: 'דגם עם תמונה של הערכה', brand: 'Aurelle', color: '#22201e', category: 'ב', pic: 'bag-001.webp' },
        { name: 'דגם עם קובץ שאין בערכה', category: 'ב', pic: 'bag-999.webp' },
      ] } }, { id: 'contact', type: 'contact', settings: { title: 'צרו קשר' } }] };
      psql(`update public.store_theme_versions set template = 'kit', settings = '${JSON.stringify(settings).replace(/'/g, "''")}' where store_id = '${DRAFT_STORE}'`);
      try {
        const d = await phone();
        await d.page.goto(url('draft.test', `/?preview=${encodeURIComponent(makePreviewToken(DRAFT_STORE, SECRET, Date.now() / 1000 + 3600))}`));
        const items = d.page.locator('#catalog .sc-item');
        await items.first().waitFor();
        assert.equal(await items.count(), 3);
        assert.equal(await items.nth(0).locator('svg.sc-bag path[fill="#1f2a40"]').count() > 0, true, 'the brand\'s colour');
        assert.equal(await items.nth(0).locator('svg.sc-bag text').textContent(), 'HALDEN & ROSE');
        assert.equal(await items.nth(1).locator('img').getAttribute('src'), '/kit-images/bags-3d/bag-001.webp');
        assert.equal(await items.nth(2).locator('svg.sc-bag').count(), 1, 'a file the kit does not have: the drawing');
        assert.equal(await items.nth(0).getByRole('link', { name: /בקשת הצעת מחיר/ }).getAttribute('href'), '#contact');
        await d.page.screenshot({ path: path.join(SHOTS, 'showcase-placeholders-390.png'), fullPage: true });
        await d.ctx.close();
      } finally {
        for (const r of JSON.parse(rows) as { id: string; template: string; settings: unknown }[]) {
          psql(`update public.store_theme_versions set template = '${r.template}', settings = '${JSON.stringify(r.settings).replace(/'/g, "''")}' where id = '${r.id}'`);
        }
      }
    });

    // 2.102: a product sold by a quote — "החל מ-" in its own currency, the minimum, a short form into the leads; never a cart.
    // And the contact form of a kit that has it ("עסק משולב"). The product and the requests are this step's own (removed after).
    await step('2.102 — a product sold by a quote: "החל מ-$3.50 ליחידה", a request into the leads, no cart; the contact form of "עסק משולב"', async () => {
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', ITEM = 'aaaaaaaa-0000-4000-8000-000000000199';
      psql(`insert into public.catalog_items (id, user_id, business_id, name, price, kind, slug, publish_online, active, sku, description, tags,
                                              quote_mode, quote_from, quote_currency, quote_min_qty, quote_tiers)
            values ('${ITEM}', 'aaaaaaaa-0000-4000-8000-0000000000f1', '${BIZ}', 'שקית נייר עם ידית חבל – דגם 001', 0, 'product', 'bag-001', true, true,
                    'bag-001', 'נייר שחור מט וחבל שזור.\n\nהעיצוב בתמונה להמחשה. השקית מיוצרת עם הלוגו והצבעים שלכם.', '{חבל וסרט}', true, 3.5, 'USD', 500,
                    '[{"min": 1000, "price": 2.9}, {"min": 5000, "price": 2.5}]')`);
      await refreshAll();
      try {
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', '/products/bag-001'));
        const buy = page.locator('.buy-quote');
        await buy.waitFor();
        // the words as a shopper reads them (the direction marks of the number aside)
        const plain = (t: string) => t.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
        assert.match(plain(await buy.locator('.buy-price').innerText()), /^החל מ- ?(\$ ?3\.50|3\.50 ?\$) USD ליחידה$/);
        assert.equal((await buy.locator('.quote-min').innerText()).trim(), 'מינימום 500 יח׳');
        assert.equal(await page.getByRole('button', { name: 'הוספה לסל' }).count(), 0, 'no cart');
        // 2.126: the price tiers (migration 7400) — a table of quantity and price of one unit, in the quote's currency
        const tiers = buy.locator('table.quote-tiers');
        assert.deepEqual((await tiers.locator('thead th').allInnerTexts()).map(plain), ['כמות', 'מחיר ליחידה']);
        assert.deepEqual((await tiers.locator('tbody th').allInnerTexts()).map(plain), ['1,000+', '5,000+']);
        assert.match(plain(await tiers.locator('tbody td').first().innerText()), /2\.90 ?\$ USD|\$ ?2\.90 USD/);
        // 2.126: search engines read "from" as an AggregateOffer: the lowest of "from" and the tiers, the highest
        const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').first().textContent()) ?? '{}');
        assert.deepEqual([ld.offers?.['@type'], ld.offers?.lowPrice, ld.offers?.highPrice, ld.offers?.priceCurrency], ['AggregateOffer', 2.5, 3.5, 'USD']);
        // the form: what to fix comes back from the server, field by field
        await buy.getByRole('button', { name: 'בקשת הצעת מחיר' }).click();
        const form = buy.locator('form.lead-form');
        await form.waitFor();
        assert.equal(plain(await form.locator('.lead-model').innerText()), 'קוד דגם: bag-001');
        await form.getByRole('button', { name: 'שליחת הבקשה' }).click();
        await form.getByText('נא לכתוב שם (2–80 תווים).').waitFor();
        await form.getByText('נא לכתוב מספר טלפון תקין.').waitFor();
        await form.getByLabel('שם').fill('דנה בדיקה');
        await form.getByText('נא לכתוב שם (2–80 תווים).').waitFor({ state: 'detached' });   // a field being fixed loses its message
        await form.getByText('נא לכתוב מספר טלפון תקין.').waitFor();
        await form.getByLabel('טלפון').fill('050-765 4321');
        await form.getByLabel(/כמות משוערת/).fill('1,000');
        await form.getByLabel(/מה חשוב לדעת/).fill('לוגו בהטבעת זהב');
        await form.getByRole('button', { name: 'שליחת הבקשה' }).click();
        await buy.getByText('הבקשה התקבלה. נחזור אליכם עם הצעת מחיר בהקדם.').waitFor();
        await page.screenshot({ path: path.join(SHOTS, 'quote-product-390.png'), fullPage: true });
        const lead = JSON.parse(psql(`select row_to_json(l) from (select name, phone, source, status, tags, notes from public.leads
                                        where business_id = '${BIZ}' and external_source = 'site') l`));
        assert.deepEqual([lead.name, lead.phone, lead.source, lead.status], ['דנה בדיקה', '0507654321', 'אתר', 'חדש']);
        assert.ok(lead.tags.includes('הצעת מחיר'));
        assert.match(lead.notes, /דגם: bag-001 — שקית נייר עם ידית חבל – דגם 001/);
        assert.match(lead.notes, /כמות משוערת: 1000/);
        const req = psql(`select id from public.site_requests where store_id = '${FOLLOWME_STORE}'`);
        for (let i = 0; i < 50 && !leadsTold.includes(req); i++) await new Promise((r) => setTimeout(r, 100));
        assert.ok(leadsTold.includes(req), 'the dashboard was told (it routes the request to its person on WhatsApp)');
        // the card in the list: "החל מ-" in dollars, no stock badge; the cart refuses it even when asked directly
        await page.goto(url('followme.test', '/collections/all'));
        const card = page.locator('.card', { hasText: 'דגם 001' });
        assert.match(plain(await card.locator('.price').innerText()), /^החל מ- ?(\$ ?3\.50|3\.50 ?\$) USD ליחידה$/);
        const cart = await page.evaluate(async (item: string) => (await fetch('/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'add', item, variant: null, qty: 1 }) })).json(), ITEM);
        assert.equal(cart.ok, false, 'never into a cart');
        // a form of another site is refused
        const forged = await rawPost('followme.test', '/api/lead', JSON.stringify({ kind: 'contact', request: '6f1d2c3b-4a59-4e7f-8a1b-2c3d4e5f6a7b', name: 'x', phone: '0501234567' }),
          { origin: 'https://evil.test' });
        assert.equal(forged.status, 403);
        await ctx.close();
        // "עסק משולב": the contact part has the request form — a contact request, with the model from the address
        const c = await phone();
        const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
        await c.page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        await c.page.goto(url('followme.test', '/?kit=combined-business&kitmode=full&model=bag-032'));
        const contact = c.page.locator('#contact');
        await contact.locator('form.lead-form').waitFor();
        assert.match(plain(await contact.locator('.lead-model').innerText()), /^קוד דגם: bag-032 ?×$/);
        await contact.getByLabel('שם').fill('רינה בדיקה');
        await contact.getByLabel('טלפון').fill('+972 52 111 2233');
        await contact.getByLabel('נושא').selectOption('שקיות ואריזות');
        await contact.getByLabel('במה נוכל לעזור?').fill('קופסאות למארזי מתנה');
        await contact.getByRole('button', { name: 'שליחה' }).click();
        await contact.getByText('הפנייה התקבלה. נחזור אליכם בהקדם.').waitFor();
        const notes = psql(`select notes from public.leads where business_id = '${BIZ}' and phone = '0521112233'`);
        assert.match(notes, /^פנייה מהאתר/);
        assert.match(notes, /דגם: bag-032/);
        assert.match(notes, /נושא: שקיות ואריזות/);
        await c.page.screenshot({ path: path.join(SHOTS, 'combined-business-contact-390.png'), fullPage: true });
        await c.ctx.close();
      } finally {
        psql(`delete from public.site_requests where store_id = '${FOLLOWME_STORE}'; delete from public.leads where business_id = '${BIZ}' and external_source = 'site';
              delete from public.catalog_items where id = '${ITEM}'`);
        await refreshAll();
      }
    });

    await step('2.129 — rich pages: a picture, 6 cards (3 / 2 / 1 in a row), links, the page\'s form into the leads (honeypot, rate), WhatsApp beside it; a gallery picture that leads to a page', async () => {
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a';
      const MEDIA = 'https://cdn.test/storage/v1/object/public/store-media/';
      const pic = (n: number, size = 800) => `${MEDIA}${BIZ}/store/aaaaaaaa-0000-4000-8000-0000000003${String(n).padStart(2, '0')}/${size}.webp`;
      const cards = Array.from({ length: 6 }, (_, i) => `![](${pic(i + 2)})\n### טיפול ${i + 1}\nשורה קצרה על טיפול ${i + 1}\n[לפרטים](/pages/about)`).join('\n\n');
      const body = [`![טיפול לייזר בקליניקה](${pic(1, 1600)})`, '', 'פתיחה על הטיפול. ראו גם [עמוד אודות](/pages/about) ו[עמוד שלא פורסם](/pages/secret).', '',
        '![תמונה זרה](https://evil.test/a/800.webp)', '', `![תמונה שנייה](${pic(9)})`, '', ':::cards', cards, ':::', '', ':::form לייזר', '', 'קישור רע: [x](javascript:alert(1))'].join('\n');
      psql(`insert into public.store_pages (store_id, kind, slug, title, body, published) values ('${FOLLOWME_STORE}', 'page', 'laser', 'הסרת שיער בלייזר', '${body.replace(/'/g, "''")}', true)`);
      await refreshAll();
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      try {
        // the raw page: no inline style, no script of the text, the foreign picture and javascript: never rendered
        const rawPage = await raw('followme.test', '/pages/laser');
        assert.equal(rawPage.status, 200);
        assert.doesNotMatch(rawPage.body, /style="/);
        assert.doesNotMatch(rawPage.body, /src="https:\/\/evil\.test|href="javascript:/);
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', '/pages/laser'));
        await page.getByRole('heading', { level: 1, name: 'הסרת שיער בלייזר' }).waitFor();
        // pictures: the first one at once (the page's main picture), the next one when near; srcset from its sizes
        const imgs = page.locator('.prose figure.rt-img img');
        assert.equal(await imgs.count(), 2, 'two pictures of our storage; the foreign one is not a picture');
        assert.deepEqual([await imgs.nth(0).getAttribute('loading'), await imgs.nth(0).getAttribute('fetchpriority')], ['eager', 'high']);
        assert.equal(await imgs.nth(1).getAttribute('loading'), 'lazy');
        assert.equal(await imgs.nth(0).getAttribute('alt'), 'טיפול לייזר בקליניקה');
        assert.equal(await imgs.nth(0).getAttribute('srcset'), [400, 800, 1600].map((w) => `${pic(1, w)} ${w}w`).join(', '));
        assert.ok(await imgs.nth(0).evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), 'the picture loads (CSP: img-src https)');
        assert.equal(await page.locator('img[src*="evil.test"]').count(), 0);
        // links: a published page is a link; a page not published and javascript: stay words
        assert.equal(await page.locator('.prose a', { hasText: 'עמוד אודות' }).getAttribute('href'), '/pages/about');
        assert.equal(await page.locator('a', { hasText: 'עמוד שלא פורסם' }).count(), 0);
        await page.getByText('עמוד שלא פורסם').waitFor();
        assert.equal(await page.locator('a[href^="javascript"]').count(), 0);
        // cards: 6, each one link to its page, its picture decoration (the title names the link)
        const grid = page.locator('ul.rt-cards');
        assert.equal(await grid.locator('li.rt-card').count(), 6);
        assert.equal(await grid.locator('a.card3-link[href="/pages/about"]').count(), 6);
        assert.equal(await grid.locator('img').first().getAttribute('alt'), '');
        const cols = () => grid.evaluate((el: HTMLElement) => getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length);
        assert.equal(await cols(), 1, 'a phone: one in a row');
        for (const [w, n] of [[800, 2], [1280, 3]] as const) {
          await page.setViewportSize({ width: w, height: 900 });
          assert.equal(await cols(), n, `${w}px: ${n} in a row`);
        }
        await page.screenshot({ path: path.join(SHOTS, 'rich-page-1280.png'), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        // the form: its subject, no country and no topic to choose, WhatsApp beside it with the subject
        const form = page.locator('section.rt-form');
        await form.getByRole('heading', { level: 2, name: 'השאירו פרטים' }).waitFor();
        await form.getByText('בנושא: לייזר').waitFor();
        assert.equal(await form.getByLabel(/מדינה/).count(), 0);
        assert.equal(await form.getByLabel('נושא').count(), 0);
        assert.equal(await form.getByRole('link', { name: 'וואטסאפ' }).getAttribute('href'), `https://wa.me/972501234567?text=${encodeURIComponent('היי, אשמח לפרטים על לייזר')}`);
        await page.screenshot({ path: path.join(SHOTS, 'rich-page-390.png'), fullPage: true });
        await form.getByLabel('שם').fill('נועה בדיקה');
        await form.getByLabel('טלפון').fill('050-0000012');
        await form.getByLabel(/אימייל/).fill('noa@example.test');
        await form.getByLabel('במה נוכל לעזור?').fill('כמה טיפולים צריך?');
        await form.getByRole('button', { name: 'שליחה' }).click();
        await form.getByRole('status').filter({ hasText: 'הפנייה התקבלה. נחזור אליכם בהקדם.' }).waitFor();
        const sr = JSON.parse(psql(`select row_to_json(r) from (select id, topic, page, name, email from public.site_requests where store_id = '${FOLLOWME_STORE}' and phone like '%0000012') r`));
        assert.deepEqual([sr.topic, sr.page, sr.name, sr.email], ['לייזר', '/pages/laser', 'נועה בדיקה', 'noa@example.test']);
        const lead = JSON.parse(psql(`select row_to_json(l) from (select name, source, notes from public.leads where business_id = '${BIZ}' and phone = '0500000012') l`));
        assert.deepEqual([lead.name, lead.source], ['נועה בדיקה', 'אתר']);
        assert.match(lead.notes, /נושא: לייזר/);
        for (let i = 0; i < 50 && !leadsTold.includes(sr.id); i++) await new Promise((r) => setTimeout(r, 100));
        assert.ok(leadsTold.includes(sr.id), 'the dashboard was told (it routes the request, and emails the owner)');
        await ctx.close();
        // the same route as every form: a filled honeypot is a bot; a sixth request in ten minutes is refused
        const post = (o: Record<string, unknown>) => rawPost('followme.test', '/api/lead', JSON.stringify({ kind: 'contact', request: '7a1d2c3b-4a59-4e7f-8a1b-2c3d4e5f6a7b', name: 'בוט', phone: '050-0000013', topic: 'לייזר', page: '/pages/laser', ...o }),
          { origin: `http://followme.test:${PORT}`, 'x-forwarded-for': '203.0.113.129' });
        const bot = await post({ website: 'https://spam.example.test' });
        assert.equal(JSON.parse(bot.body).error, 'bot');
        for (let i = 0; i < 4; i++) assert.equal(JSON.parse((await post({ name: '' })).body).error, 'details');
        const sixth = await post({ name: '' });
        assert.equal(sixth.status, 429);
        assert.equal(JSON.parse(sixth.body).error, 'rate');
        assert.equal(psql(`select count(*) from public.site_requests where store_id = '${FOLLOWME_STORE}' and phone like '%0000013'`), '0', 'the bot left nothing');
        // the home page's gallery: a picture that leads to a page (its picture and caption are the link); a bad link — none
        const settings = { sections: [{ id: 'hero', type: 'hero', settings: { title: 'FollowMe' } }, { id: 'gal', type: 'gallery', settings: { title: 'הטיפולים שלנו', items: [
          { image: 'https://cdn.test/g1.webp', caption: 'לייזר', href: '/pages/laser' },
          { image: 'https://cdn.test/g2.webp', caption: 'רע', href: 'javascript:alert(1)' },
          { image: 'https://cdn.test/g3.webp', caption: '', alt: 'מכשיר', href: 'https://example.test/x' },
        ] } }] };
        psql(`update public.store_theme_versions set template = 'kit', settings = '${JSON.stringify(settings).replace(/'/g, "''")}' where id = '${DRAFT}'`);
        const g = await phone();
        const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
        await g.page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
        const gal = g.page.locator('#gal');
        await gal.locator('ul.gallery').waitFor();
        const links = gal.locator('a.gallery-link');
        assert.equal(await links.count(), 2, 'javascript: is never a link');
        assert.equal(await links.nth(0).getAttribute('href'), '/pages/laser');
        // the caption is inside the link, so the picture is not read twice: alt="" and the link's name is the caption
        assert.equal(await links.nth(0).locator('img').getAttribute('alt'), '');
        assert.equal((await links.nth(0).innerText()).trim(), 'לייזר');
        assert.deepEqual([await links.nth(1).getAttribute('target'), await links.nth(1).getAttribute('rel'), await links.nth(1).locator('img').getAttribute('alt')],
          ['_blank', 'noopener noreferrer', 'מכשיר']);
        await links.nth(0).click();
        await g.page.waitForURL(/\/pages\/laser$/);
        await g.page.getByRole('heading', { level: 1, name: 'הסרת שיער בלייזר' }).waitFor();
        await g.ctx.close();
      } finally {
        const [tpl, ...rest] = was.split('|');
        psql(`update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}';
              delete from public.site_requests where store_id = '${FOLLOWME_STORE}'; delete from public.leads where business_id = '${BIZ}' and external_source = 'site';`);
        await refreshAll();
        // the page stays: axe checks it below, on a phone and a computer
      }
    });

    // 2.132 — sales and trust blocks, for every store: before / after with a slider (no script: side by side), a trust bar,
    // testimonials, the WhatsApp bar on a phone, and quick facts in a page — light and dark, a computer and a phone, axe clean
    await step('2.132 — sales blocks: before / after (a native slider, both pictures without a script), trust, testimonials (a region that scrolls on a phone), quick facts in a page (<dl>), the WhatsApp bar on a phone only (the page in its message, above the safe area, the buttons and banner above it, never on the cart); light and dark; axe clean', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142', PUBLISHED = 'aaaaaaaa-0000-4000-8000-000000000141';
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const wasPublished = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${PUBLISHED}'`);
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const BEFORE = 'https://cdn.test/before-1.png', AFTER = 'https://cdn.test/after-1.png';
      const beforePic = png(400, 500, [214, 196, 180]), afterPic = png(400, 500, [92, 58, 40]);
      const DARK = { background: '#000000', surface: '#141414', text: '#ffffff', muted: '#bdbdbd', primary: '#c4a194', accent: '#c4a194', accentSoft: '#2a211e', border: '#3a3a3a' };
      const sections = [
        { id: 'hero', type: 'hero', settings: { title: 'עיצוב גבות בהתאמה אישית', subtitle: 'טקסט לדוגמה.', primaryLabel: 'לקביעת תור', primaryHref: 'whatsapp' } },
        { id: 'trust', type: 'trust', settings: { title: '', items: [{ value: '15+', label: 'שנות ניסיון' }, { value: '3,000+', label: 'לקוחות' }, { value: '4.9', label: 'דירוג ממוצע' }, { value: 'מוסמכת', label: 'תעודה מקצועית' }] } },
        { id: 'ba', type: 'beforeAfter', settings: { title: 'לפני ואחרי', text: 'מזיזים את הפס כדי לראות את ההבדל.', items: [
          { before: BEFORE, after: AFTER, caption: 'עיצוב גבות', alt: 'גבות, מקרוב' }, { before: BEFORE, after: AFTER, caption: 'הצללה', alt: '' }] } },
        { id: 'tm', type: 'testimonials', settings: { title: 'מה אומרים עלינו', items: [
          { quote: 'יצאתי עם גבות שנראות טבעיות לגמרי. הסבירה כל שלב בסבלנות.', name: 'נועה ל.', detail: 'עיצוב גבות', rating: 5 },
          { quote: 'מקום נקי ונעים, ותוצאה שמחזיקה.', name: 'דנה כ.', detail: 'הצללה', rating: 4 },
          { quote: 'שירות מקצועי ואדיב.', name: 'מיכל ר.', detail: 'ייעוץ', rating: 5, image: 'https://cdn.test/face-1.png' },
          { quote: 'ממליצה בחום.', name: 'שירה א.', detail: '' }] } },
        { id: 'contact', type: 'contact', settings: { title: 'יצירת קשר', text: '' } },
      ];
      const theme = (more: Record<string, unknown> = {}) => ({ sections, chrome: { stickyCta: 'whatsapp' }, ...more });
      const setDraft = (v: unknown) => psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(v)}' where id = '${DRAFT}'`);
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const context = async (width: number, more: Record<string, unknown> = {}) => {
        const ctx = await browser.newContext(width < 700
          ? { viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'he-IL', ...more }
          : { viewport: { width, height: 900 }, locale: 'he-IL', ...more });
        await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: r.request().url() === AFTER ? afterPic : r.request().url() === BEFORE ? beforePic : picture }));
        await ctx.route('https://www.googletagmanager.com/**', (r: any) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '/* gtag */' }));
        return ctx;
      };
      const preview = async (ctx: any, p = '/') => {
        const page = await ctx.newPage();
        page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
        await page.goto(url('followme.test', `${p}${p.includes('?') ? '&' : '?'}preview=${encodeURIComponent(token)}`));
        await page.locator('main h1').first().waitFor();
        return page;
      };
      const axe = async (page: any, what: string) => {
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n: any) => n.target.join(' ')).slice(0, 3).join(', ')}`));
        assert.deepEqual(bad, [], `${what}: ${bad.join('\n')}`);
      };
      const noSideways = async (page: any, what: string) => {
        const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        assert.ok(sw <= cw, `${what}: nothing sideways (${sw} > ${cw})`);
      };
      const loaded = (page: any) => page.waitForFunction(() => [...document.querySelectorAll('#ba img, #tm img')].every((i) => (i as HTMLImageElement).complete));
      const BODY = ['פתיחה על הטיפול.', '', ':::facts', 'מחיר | החל מ-₪1,200', 'משך | כשעתיים', 'עמידות | 1–2 שנים', 'ריענון | אחרי 4–6 שבועות', ':::', '', 'עוד פסקה.'].join('\n');
      psql(`insert into public.store_pages (store_id, kind, slug, title, body, published) values ('${FOLLOWME_STORE}', 'page', 'brows', 'עיצוב גבות', '${BODY.replace(/'/g, "''")}', true)`);
      const PRODUCT = psql(`select slug || '|' || name from public.catalog_items where business_id = 'aaaaaaaa-0000-4000-8000-00000000000a' and publish_online order by name limit 1`).split('|');
      await refreshAll();
      try {
        // ---- the shoppers: the published version names none of it — no section, no bar (pixel-identical: the visual step)
        const before0 = await raw('followme.test', '/');
        assert.doesNotMatch(before0.body, /sticky-cta|ba-list|tm-list|class="trust/);

        for (const dark of [false, true]) {
          setDraft(theme(dark ? { colors: DARK } : {}));
          const tone = dark ? 'dark' : 'light';
          for (const width of [1280, 390]) {
            const what = `${tone} ${width}`;
            const ctx = await context(width);
            const page = await preview(ctx);
            await page.locator('#ba .ba--live').first().waitFor();
            await loaded(page);
            for (const id of ['trust', 'ba', 'tm']) {
              await page.locator(`#${id}`).scrollIntoViewIfNeeded();
              await page.locator(`#${id}`).screenshot({ path: path.join(SHOTS, `sales-${id}-${tone}-${width}.png`) });
            }
            await noSideways(page, what);
            await axe(page, what);
            // trust: two columns on a phone, one row on a computer
            const trust = await page.evaluate(() => {
              const ul = document.querySelector('#trust ul.trust')!, tops = [...ul.children].map((li) => Math.round(li.getBoundingClientRect().top));
              return { display: getComputedStyle(ul).display, cols: getComputedStyle(ul).gridTemplateColumns.split(' ').length, rows: new Set(tops).size };
            });
            if (width < 768) assert.deepEqual([trust.display, trust.cols, trust.rows], ['grid', 2, 2], `${what}: trust in two columns (${JSON.stringify(trust)})`);
            else assert.deepEqual([trust.display, trust.rows], ['flex', 1], `${what}: trust in one row (${JSON.stringify(trust)})`);
            // testimonials: a named region the keyboard can scroll — a row that scrolls and snaps on a phone, three in a row on a computer
            const region = page.getByRole('region', { name: 'רשימת ההמלצות' });
            assert.equal(await region.getAttribute('tabindex'), '0');
            const tm = await page.evaluate(() => {
              const sc = document.querySelector('#tm .tm-scroll') as HTMLElement, ul = sc.querySelector('ul')!;
              return { scrolls: sc.scrollWidth > sc.clientWidth + 1, snap: getComputedStyle(sc).scrollSnapType, cols: getComputedStyle(ul).gridTemplateColumns.split(' ').length };
            });
            if (width < 768) assert.ok(tm.scrolls && /x mandatory/.test(tm.snap), `${what}: a row that scrolls (${JSON.stringify(tm)})`);
            else assert.ok(!tm.scrolls && tm.cols === 3, `${what}: a grid of three (${JSON.stringify(tm)})`);
            assert.equal(await page.locator('#tm .tm-stars .sr-only').first().textContent(), 'דירוג: 5 מתוך 5');
            assert.equal(await page.locator('#tm .tm-stars').count(), 3, 'no stars where no rating');
            // the WhatsApp bar: a phone only
            const bar = page.locator('.sticky-cta');
            assert.equal(await bar.isVisible(), width < 768, `${what}: the bar ${width < 768 ? 'shown' : 'hidden'}`);
            await ctx.close();
          }
        }

        // ---- the slider: a native range, the page's way (RTL — "before" on the right), keyboard and pointer; the line on the thumb
        setDraft(theme());
        {
          const ctx = await context(1280);
          const page = await preview(ctx);
          const box = page.locator('#ba .ba--live').first();
          await box.waitFor();
          await loaded(page);
          const range = box.locator('input[type="range"]');
          assert.equal(await range.getAttribute('aria-label'), 'השוואה לפני ואחרי: גבות, מקרוב', 'named by its own words');
          assert.equal(await page.locator('#ba .ba--live').nth(1).locator('input[type="range"]').getAttribute('aria-label'), 'השוואה לפני ואחרי: הצללה', 'no words of its own: its caption');
          assert.equal(await range.getAttribute('aria-valuetext'), '50% לפני, 50% אחרי');
          assert.deepEqual(await box.locator('img').evaluateAll((l: HTMLImageElement[]) => l.map((i) => i.alt)), ['גבות, מקרוב — לפני', 'גבות, מקרוב — אחרי']);
          assert.deepEqual(await page.locator('#ba .ba--live').nth(1).locator('img').evaluateAll((l: HTMLImageElement[]) => l.map((i) => i.alt)), ['הצללה — לפני', 'הצללה — אחרי'], 'no words of its own: its caption');
          const geo = () => box.evaluate((el: HTMLElement) => {
            const r = el.getBoundingClientRect(), h = el.querySelector('.ba-handle')!.getBoundingClientRect();
            return { right: r.right - (h.left + h.width / 2), left: (h.left + h.width / 2) - r.left, clip: getComputedStyle(el.querySelector('.ba-after')!).clipPath,
              value: (el.querySelector('input') as HTMLInputElement).value, text: el.querySelector('input')!.getAttribute('aria-valuetext') };
          });
          // the keyboard: Tab reaches it (a ring is seen), End / Home take it to each side
          await range.focus();
          await page.keyboard.press('End');
          let g = await geo();
          assert.equal(g.value, '100');
          assert.equal(g.text, '100% לפני, 0% אחרי');
          assert.ok(Math.abs(g.left - 22) <= 2, `RTL: at 100 the line is at the left (all "before") (${JSON.stringify(g)})`);
          await page.keyboard.press('Home');
          g = await geo();
          assert.ok(g.value === '0' && Math.abs(g.right - 22) <= 2, `at 0 the line is at the right (all "after") (${JSON.stringify(g)})`);
          await page.keyboard.press('ArrowLeft');
          await page.keyboard.press('ArrowLeft');
          assert.notEqual((await geo()).value, '0', 'the arrows move it');
          await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
          const ring = await range.evaluate((el: HTMLElement) => [el === document.activeElement, getComputedStyle(el).outlineStyle, parseFloat(getComputedStyle(el).outlineWidth)]);
          assert.ok(ring[0] && ring[1] !== 'none' && (ring[2] as number) >= 2, `the focus is seen (${JSON.stringify(ring)})`);
          // the pointer: a click at a quarter from the left — the line (and the "after" edge) where it was clicked
          await box.evaluate((el: HTMLElement) => el.scrollIntoView({ block: 'center', behavior: 'instant' }));   // clear of the cookie banner at the bottom (no smooth scroll)
          const rb = (await box.boundingBox())!;
          await page.mouse.click(rb.x + rb.width * 0.25, rb.y + rb.height / 2);
          g = await geo();
          assert.ok(Math.abs(g.left - rb.width * 0.25) <= 3, `the line under the pointer (${JSON.stringify(g)}, ${rb.width})`);
          assert.match(g.clip, /^inset\(0px .+ 0px 0px\)$/, `the "after" picture cut from the right (${g.clip})`);
          await box.screenshot({ path: path.join(SHOTS, 'sales-ba-slider-1280.png') });
          await ctx.close();
        }
        // without a script: both pictures, side by side, each with its word; no slider
        {
          const ctx = await context(390, { javaScriptEnabled: false });
          const page = await ctx.newPage();
          await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
          const first = page.locator('#ba .ba').first();
          await first.waitFor();
          assert.equal(await page.locator('#ba input[type="range"]').count(), 0);
          assert.equal(await page.locator('#ba .ba--live').count(), 0);
          await page.waitForFunction(() => [...document.querySelectorAll('#ba img')].every((i) => (i as HTMLImageElement).complete));
          const panes = await first.locator('.ba-pane').evaluateAll((l: HTMLElement[]) => l.map((p) => { const r = p.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width) }; }));
          assert.ok(panes.length === 2 && panes[0].top === panes[1].top && panes[0].left > panes[1].left && panes[0].w > 100, `side by side, "before" on the right (${JSON.stringify(panes)})`);
          assert.deepEqual(await first.locator('.ba-tag').allTextContents(), ['לפני', 'אחרי']);
          await page.locator('#ba').screenshot({ path: path.join(SHOTS, 'sales-ba-no-script-390.png') });
          await ctx.close();
        }

        // ---- the WhatsApp bar on a phone: the store's number, a message that names the page; above the safe area; the end of the
        // page and the accessibility button above it; not on the cart; the business's own words
        {
          const ctx = await context(390);
          const page = await preview(ctx);
          const link = page.locator('.sticky-cta a');
          await link.waitFor();
          assert.equal((await link.textContent())?.trim(), 'שאלה בוואטסאפ', 'the default words');
          assert.equal(await link.getAttribute('href'), `https://wa.me/972501234567?text=${encodeURIComponent('היי, אשמח לפרטים על FollowMe Collection')}`, 'home: the store');
          assert.deepEqual([await link.getAttribute('target'), await link.getAttribute('rel')], ['_blank', 'noopener noreferrer']);
          const pos = await page.evaluate(() => {
            const b = document.querySelector('.sticky-cta')!, r = b.getBoundingClientRect(), fab = document.querySelector('.a11y-fab')?.getBoundingClientRect();
            return { fixed: getComputedStyle(b).position, bottom: Math.round(window.innerHeight - r.bottom), top: r.top, h: r.height, fab: fab ? fab.bottom : null,
              btn: document.querySelector('.sticky-cta-btn')!.getBoundingClientRect().height };
          });
          assert.ok(pos.fixed === 'fixed' && pos.bottom === 0 && pos.h >= 60 && pos.btn >= 44, `at the bottom, a big target (${JSON.stringify(pos)})`);
          assert.ok(pos.fab !== null && pos.fab <= pos.top, `the accessibility button above the bar (${JSON.stringify(pos)})`);
          // the end of the page: scrolled down, the footer's last line is above the bar
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
          await page.waitForTimeout(200);
          const end = await page.evaluate(() => [document.querySelector('.site-footer .legal')!.getBoundingClientRect().bottom, document.querySelector('.sticky-cta')!.getBoundingClientRect().top]);
          assert.ok(end[0] <= end[1] + 1, `the footer is not hidden under the bar (${end})`);
          await page.screenshot({ path: path.join(SHOTS, 'sales-sticky-cta-390.png') });
          await axe(page, 'the bar, 390');
          // a page and a product: the message names them (their own heading)
          for (const [p, name] of [['/pages/brows', 'עיצוב גבות'], [`/products/${encodeURIComponent(PRODUCT[0])}`, PRODUCT[1]]]) {
            const other = await preview(ctx, p);
            await other.waitForFunction((n: string) => decodeURIComponent((document.querySelector('.sticky-cta a') as HTMLAnchorElement)?.href ?? '').endsWith(`על ${n}`), name);
            await other.close();
          }
          // the cart and the payment: no bar (their own buttons are at the bottom)
          for (const p of ['/cart', '/checkout']) {
            const other = await ctx.newPage();
            await other.goto(url('followme.test', p));
            await other.locator('main').waitFor();
            assert.equal(await other.locator('.sticky-cta').count(), 0, `${p}: no bar`);
            await other.close();
          }
          await ctx.close();
          // the business's own words
          setDraft(theme({ chrome: { stickyCta: 'whatsapp', stickyCtaText: 'לתיאום ייעוץ בוואטסאפ' } }));
          const ctx2 = await context(390);
          const own = await preview(ctx2);
          assert.equal((await own.locator('.sticky-cta a').textContent())?.trim(), 'לתיאום ייעוץ בוואטסאפ');
          await ctx2.close();
        }
        // ---- the phone menu, open, with 10 links on a short screen: it scrolls inside itself, the bar and its space step aside,
        // and the last link is not covered — a tap reaches it
        {
          const menuWas = psql(`select items::text from public.store_menus where store_id = '${FOLLOWME_STORE}' and kind = 'main'`);
          const ten = Array.from({ length: 10 }, (_, i) => ({ label: `קישור בתפריט ${i + 1}`, href: `/?m=${i + 1}` }));
          psql(`update public.store_menus set items = '${JSON.stringify(ten).replace(/'/g, "''")}' where store_id = '${FOLLOWME_STORE}' and kind = 'main';`);
          await refreshAll();
          try {
            const ctx = await context(390, { viewport: { width: 390, height: 560 } });
            const page = await preview(ctx);
            await page.locator('.sticky-cta').waitFor();
            assert.ok(await page.locator('.sticky-cta').isVisible(), 'menu closed: the bar is shown');
            await page.locator('details.menu > summary').click();
            const panel = page.locator('.menu-panel');
            await panel.waitFor();
            // the panel unrolls (a short clip-path transition — the motion polish): measure only once it is fully open
            await panel.evaluate((p: HTMLElement) => Promise.all(p.getAnimations().map((x) => x.finished.catch(() => null))));
            await page.waitForFunction(() => { const c = getComputedStyle(document.querySelector('.menu-panel')!).clipPath; return c === 'none' || c === 'inset(0px)'; }, null, { timeout: 5_000 });
            assert.equal(await panel.locator('a').count(), 10);
            assert.equal(await page.locator('.sticky-cta').isVisible(), false, 'menu open: no bar');
            assert.equal(await page.locator('.sticky-cta-space').isVisible(), false, 'menu open: no space for the bar');
            const fits = await panel.evaluate((p: HTMLElement) => ({ h: p.getBoundingClientRect().height, vh: window.innerHeight, scrolls: p.scrollHeight > p.clientHeight }));
            assert.ok(fits.h <= fits.vh - 64 && fits.scrolls, `the panel is shorter than the screen under the header, and scrolls (${JSON.stringify(fits)})`);
            const last = panel.locator('a').last();
            await last.scrollIntoViewIfNeeded();
            assert.ok(await last.isVisible(), 'the last link is visible');
            const top = await last.evaluate((a: HTMLElement) => { const r = a.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!hit && a.contains(hit); });
            assert.ok(top, 'nothing covers the last link');
            await page.screenshot({ path: path.join(SHOTS, 'sales-sticky-cta-menu-open-390.png') });
            await axe(page, 'the open menu, 390');
            await last.click();
            await page.waitForURL(/[?&]m=10\b/);
            // further down the page (the header stuck to the top): the whole open panel ends on the screen, the bar still hidden
            const page2 = await preview(ctx);
            await page2.locator('.sticky-cta').waitFor();
            await page2.evaluate(() => window.scrollTo(0, 400));
            await page2.locator('details.menu > summary').click();
            const mid = await page2.locator('.menu-panel').evaluate((p: HTMLElement) => ({ bottom: p.getBoundingClientRect().bottom, vh: window.innerHeight, top: document.querySelector('.site-header')!.getBoundingClientRect().top }));
            assert.ok(mid.top <= 0.5 && mid.bottom <= mid.vh + 1, `mid-page: the panel ends on the screen (${JSON.stringify(mid)})`);
            assert.equal(await page2.locator('.sticky-cta').isVisible(), false, 'mid-page, menu open: no bar');
            await page2.locator('details.menu > summary').click();
            assert.ok(await page2.locator('.sticky-cta').isVisible(), 'menu closed again: the bar is back');
            await ctx.close();
          } finally {
            psql(`update public.store_menus set items = '${menuWas.replace(/'/g, "''")}' where store_id = '${FOLLOWME_STORE}' and kind = 'main';`);
            await refreshAll();
          }
        }
        // ---- the shoppers, once published: the cookie banner and the accessibility button stand above the bar
        // the published version is never edited by the app (its guard) — the fixture goes around it, as the orders' documents do
        psql(`set session_replication_role = replica;
              update public.store_theme_versions set settings = settings || '{"chrome": {"stickyCta": "whatsapp"}}'::jsonb where id = '${PUBLISHED}';
              set session_replication_role = origin;`);
        await refreshAll();
        {
          const ctx = await context(390);
          const page = await ctx.newPage();
          await page.goto(url('followme.test', '/'));
          await page.locator('.consent').waitFor();
          const r = await page.evaluate(() => ({ bar: document.querySelector('.sticky-cta')!.getBoundingClientRect().top,
            consent: document.querySelector('.consent')!.getBoundingClientRect().bottom, fab: document.querySelector('.a11y-fab')!.getBoundingClientRect().bottom }));
          assert.ok(r.consent <= r.bar && r.fab <= r.bar, `the banner and the button above the bar (${JSON.stringify(r)})`);
          await page.screenshot({ path: path.join(SHOTS, 'sales-sticky-cta-consent-390.png') });
          await ctx.close();
        }

        // ---- quick facts in a page: a definition list of tiles — two in a row on a phone, three on a computer; light and dark
        for (const dark of [false, true]) {
          setDraft(theme(dark ? { colors: DARK } : {}));
          for (const width of [390, 1280]) {
            const ctx = await context(width);
            const page = await preview(ctx, '/pages/brows');
            const dl = page.locator('.prose dl.rt-facts');
            await dl.waitFor();
            assert.deepEqual(await dl.locator('dt').allTextContents(), ['מחיר', 'משך', 'עמידות', 'ריענון']);
            assert.deepEqual(await dl.locator('dd').allTextContents(), ['החל מ-₪1,200', 'כשעתיים', '1–2 שנים', 'אחרי 4–6 שבועות']);
            assert.equal(await dl.evaluate((el: HTMLElement) => getComputedStyle(el).gridTemplateColumns.split(' ').length), width < 600 ? 2 : 3);
            await dl.screenshot({ path: path.join(SHOTS, `sales-facts-${dark ? 'dark' : 'light'}-${width}.png`) });
            await noSideways(page, `facts ${width}`);
            await axe(page, `facts ${dark ? 'dark' : 'light'} ${width}`);
            await ctx.close();
          }
        }
      } finally {
        for (const [id, v] of [[DRAFT, was], [PUBLISHED, wasPublished]]) {
          const [tpl, ...rest] = v.split('|');
          psql(`set session_replication_role = replica;
                update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${id}';
                set session_replication_role = origin;`);
        }
        psql(`delete from public.store_pages where store_id = '${FOLLOWME_STORE}' and slug = 'brows'`);
        await refreshAll();
      }
      assert.doesNotMatch((await raw('followme.test', '/')).body, /sticky-cta/, 'the shoppers: back to the published version, no bar');
    });

    // 2.133: a folded part in a page (":::more <title>" … ":::") — a native <details>, closed until clicked, in the FAQ's look;
    // a long list inside in columns on a wide screen; without a script it is there, closed; axe clean, phone and computer
    await step('2.133 — ":::more" in a page: <details> closed by default, opens on click (and with the keyboard), a long list in 2–3 columns from 700px, axe clean at 390 / 1280', async () => {
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const TOWNS = ['תל אביב', 'רמת גן', 'גבעתיים', 'חולון', 'בת ים', 'הרצליה', 'רעננה', 'כפר סבא', 'פתח תקווה', 'ראשון לציון', 'רחובות', 'נס ציונה'];
      const BODY = ['פתיחה על אזורי השירות.', '', ':::more ערים שבהן אנחנו עובדים', ...TOWNS.map((t) => `- ${t}`), '', 'לא מצאתם? [כתבו לנו](/pages/about).', ':::', '',
        ':::more שאלה נוספת', 'תשובה קצרה.', ':::', '', 'סוף העמוד.'].join('\n');
      psql(`insert into public.store_pages (store_id, kind, slug, title, body, published) values ('${FOLLOWME_STORE}', 'page', 'areas', 'אזורי שירות', '${BODY.replace(/'/g, "''")}', true)`);
      await refreshAll();
      try {
        // the HTML itself (no script): two <details>, neither open, the towns in the page
        const html = (await raw('followme.test', '/pages/areas')).body;
        assert.equal((html.match(/<details>/g) ?? []).length, 2, 'two folded parts, closed (no "open")');
        assert.match(html, /<summary>ערים שבהן אנחנו עובדים<\/summary>/);
        assert.ok(html.includes('פתח תקווה'), 'the towns are in the page (search engines, find in page)');
        for (const width of [390, 1280]) {
          const ctx = await browser.newContext(width < 700
            ? { viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'he-IL' }
            : { viewport: { width, height: 900 }, locale: 'he-IL' });
          const page = await ctx.newPage();
          page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
          await page.goto(url('followme.test', '/pages/areas'));
          const d = page.locator('.prose .rt-more details').first();
          await d.waitFor();
          assert.equal(await page.locator('.prose .rt-more details').count(), 2);
          assert.equal(await d.evaluate((el: HTMLDetailsElement) => el.open), false, `${width}: closed by default`);
          assert.equal(await d.locator('ul li').first().isVisible(), false, `${width}: the list is hidden while closed`);
          // the FAQ's look: the same border and bold summary as .faq on the home page
          const look = await d.evaluate((el: HTMLElement) => { const s = getComputedStyle(el.querySelector('summary')!); return { w: s.fontWeight, cur: s.cursor, b: getComputedStyle(el).borderBottomStyle }; });
          assert.deepEqual(look, { w: '700', cur: 'pointer', b: 'solid' }, `${width}: the FAQ look`);
          await d.locator('summary').click();
          assert.equal(await d.evaluate((el: HTMLDetailsElement) => el.open), true, `${width}: opens on click`);
          assert.equal(await d.locator('ul li').count(), TOWNS.length);
          assert.ok(await d.locator('ul li').last().isVisible(), `${width}: the list shows once open`);
          const cols = await d.locator('ul').evaluate((el: HTMLElement) => getComputedStyle(el).columnCount);
          assert.equal(cols, width >= 1000 ? '3' : width >= 700 ? '2' : 'auto', `${width}: the towns' columns`);
          assert.equal(await d.locator('a[href="/pages/about"]').count(), 1, 'a link inside works');
          const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
          assert.ok(sw <= cw, `${width}: nothing sideways`);
          await page.screenshot({ path: path.join(SHOTS, `rich-more-${width}.png`), fullPage: true });
          // the keyboard: the second one opens with Enter
          const d2 = page.locator('.prose .rt-more details').nth(1);
          await d2.locator('summary').focus();
          await page.keyboard.press('Enter');
          assert.equal(await d2.evaluate((el: HTMLDetailsElement) => el.open), true, `${width}: opens with Enter`);
          await page.evaluate(AXE);
          const bad: string[] = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n: any) => n.target.join(' ')).slice(0, 3).join(', ')}`));
          assert.deepEqual(bad, [], `axe ${width}: ${bad.join('\n')}`);
          await ctx.close();
        }
      } finally {
        psql(`delete from public.store_pages where store_id = '${FOLLOWME_STORE}' and slug = 'areas'`);
        await refreshAll();
      }
    });

    // 2.132 QA: what a hostile or clumsy owner can type into the new blocks — text, never markup; nothing wider than a phone; the bar's edges
    await step('2.132 QA — sales blocks: hostile text stays text (quote, name, facts, bar words), long values fit 390px, malformed facts, the bar at 767/768px, without a WhatsApp number, dark axe', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const wasWa = psql(`select coalesce(whatsapp, '') from public.stores where id = '${FOLLOWME_STORE}'`);
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const EVIL = '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>';
      const LONG = 'א'.repeat(300), LONGLATIN = 'x'.repeat(300);
      const DARK = { background: '#000000', surface: '#141414', text: '#ffffff', muted: '#bdbdbd', primary: '#c4a194', accent: '#c4a194', accentSoft: '#2a211e', border: '#3a3a3a' };
      const sections = [
        { id: 'hero', type: 'hero', settings: { title: 'עיצוב גבות', subtitle: 'טקסט.', primaryLabel: 'לקביעת תור', primaryHref: 'whatsapp' } },
        { id: 'trust', type: 'trust', settings: { title: '', items: [{ value: LONG.slice(0, 20), label: 'שנות ניסיון בעיצוב גבות ובהצללה '.repeat(2).slice(0, 60) }, { value: LONGLATIN.slice(0, 20), label: 'years of experience '.repeat(3).slice(0, 60) }, { value: EVIL.slice(0, 20), label: EVIL }] } },
        { id: 'tm', type: 'testimonials', settings: { title: 'המלצות', items: [
          { quote: EVIL, name: EVIL, detail: EVIL, rating: 5 },
          { quote: 'שירות מצוין '.repeat(50), name: 'Noa Cohen-Levi '.repeat(4).slice(0, 60), detail: 'עיצוב גבות והצללה '.repeat(4).slice(0, 60), rating: 3 },
          { quote: 'great service '.repeat(40), name: 'נועה', detail: '', rating: 1 }] } },
        { id: 'contact', type: 'contact', settings: { title: 'יצירת קשר', text: '' } },
      ];
      const theme = (more: Record<string, unknown> = {}, chrome: Record<string, unknown> = { stickyCta: 'whatsapp', stickyCtaText: EVIL.slice(0, 40) }) => ({ sections, chrome, ...more });
      const setDraft = (v: unknown) => psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq(v)}' where id = '${DRAFT}'`);
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const BODY = ['פתיחה.', '', ':::facts', 'בלי קו', '| בלי כותרת', 'בלי ערך |', `ארוך | ${LONG}`, `${"label words ".repeat(4).slice(0, 40)} | ${LONGLATIN}`, `${EVIL.slice(0, 40)} | ${EVIL}`, 'תקין | כן', ':::', '', ':::facts', 'לא נסגר | כן', '', 'סוף.'].join('\n');
      psql(`insert into public.store_pages (store_id, kind, slug, title, body, published) values ('${FOLLOWME_STORE}', 'page', 'qa-facts', 'בדיקת עובדות', '${BODY.replace(/'/g, "''")}', true)`);
      await refreshAll();
      const open = async (width: number, p = '/') => {
        const ctx = await browser.newContext(width < 700
          ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, locale: 'he-IL' }
          : { viewport: { width, height: 900 }, locale: 'he-IL' });
        await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
        await ctx.route('https://www.googletagmanager.com/**', (r: any) => r.fulfill({ status: 200, contentType: 'text/javascript', body: '/* gtag */' }));
        const page = await ctx.newPage();
        const seen: string[] = [];
        page.on('pageerror', (e: Error) => seen.push(e.message));
        page.on('dialog', async (d: any) => { seen.push(`dialog: ${d.message()}`); await d.dismiss(); });
        await page.goto(url('followme.test', `${p}?preview=${encodeURIComponent(token)}`));
        await page.locator('main h1').first().waitFor();
        await page.waitForTimeout(300);
        return { ctx, page, seen };
      };
      const axe = async (page: any, what: string) => {
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n: any) => n.target.join(' ')).slice(0, 3).join(', ')}`));
        assert.deepEqual(bad, [], `${what}: ${bad.join('\n')}`);
      };
      const noSideways = async (page: any, what: string) => {
        const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
        const wide = sw > cw ? await page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.scrollWidth > document.documentElement.clientWidth + 1 && !e.closest('.a11y')).slice(0, 6).map((e) => `${e.tagName.toLowerCase()}.${(e as HTMLElement).className} sw${e.scrollWidth} cw${e.clientWidth}`)).then((a: string[]) => a.length ? a : page.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => !e.closest('.a11y, .skip') && (e.getBoundingClientRect().right > document.documentElement.clientWidth + 1 || e.getBoundingClientRect().left < -1)).slice(0, 6).map((e) => `${e.tagName.toLowerCase()}.${(e as HTMLElement).className} ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)}`))) : [];
        assert.ok(sw <= cw, `${what}: nothing sideways (${sw} > ${cw}) — ${wide.join(' | ')}`);
      };
      const inert = async (page: any, seen: string[], what: string) => {
        assert.equal(await page.evaluate(() => (window as any).__xss), undefined, `${what}: no script ran`);
        assert.equal(await page.locator('img[src="x"], [onerror], .sticky-cta img, dl.rt-facts img, .tm-list img[src="x"]').count(), 0, `${what}: no element from the typed text`);
        assert.deepEqual(seen, [], `${what}: no error or dialog`);
      };
      try {
        for (const dark of [false, true]) {
          setDraft(theme(dark ? { colors: DARK } : {}));
          const tone = dark ? 'dark' : 'light';
          for (const width of [390, 1280]) {
            const what = `${tone} ${width}`;
            const { ctx, page, seen } = await open(width);
            // typed markup shows as its own letters
            assert.ok((await page.locator('#tm .tm-quote').first().textContent())!.includes('<img src=x'), `${what}: the quote is text`);
            assert.ok((await page.locator('#tm .tm-name').first().textContent())!.includes('<img'), `${what}: the name is text`);
            if (width < 768) {
              assert.ok((await page.locator('.sticky-cta-btn span').textContent())!.includes('<img'), `${what}: the bar's words are text`);
              const hrefOk = await page.locator('.sticky-cta a').getAttribute('href');
              assert.match(hrefOk!, /^https:\/\/wa\.me\/972501234567\?text=/, `${what}: the link stays the store's own`);
            }
            await inert(page, seen, what);
            await noSideways(page, `long values ${what}`);
            // each card/tile stays inside the page (the scroll row is the only thing allowed to be wider than its box)
            const out = await page.evaluate(() => [...document.querySelectorAll('#trust li, #tm .tm-scroll')].filter((e) => { const r = e.getBoundingClientRect(); return r.right > document.documentElement.clientWidth + 1 || r.left < -1; }).map((e) => e.className));
            assert.deepEqual(out, [], `${what}: trust tiles and the testimonials box inside the screen`);
            await page.locator('#trust').screenshot({ path: path.join(SHOTS, `qa2132-long-trust-${tone}-${width}.png`) });
            await axe(page, `hostile ${what}`);
            await ctx.close();
          }
          // the page with facts: malformed lines, long values, markup
          for (const width of [390, 1280]) {
            const what = `facts ${tone} ${width}`;
            const { ctx, page, seen } = await open(width, '/pages/qa-facts');
            const dts = await page.locator('dl.rt-facts dt').allTextContents();
            assert.ok(dts.includes('תקין'), `${what}: the good line is a fact (${dts})`);
            assert.ok(!dts.includes('בלי קו'), `${what}: a line with no "|" is not a fact`);
            assert.ok((await page.locator('dl.rt-facts').first().textContent())!.includes('<img'), `${what}: markup is letters`);
            assert.ok((await page.locator('.prose').textContent())!.includes('לא נסגר'), `${what}: an unclosed block stays as text`);
            await inert(page, seen, what);
            await noSideways(page, what);
            const wide = await page.evaluate(() => [...document.querySelectorAll('dl.rt-facts .rt-fact')].filter((e) => { const r = e.getBoundingClientRect(); return r.right > document.documentElement.clientWidth + 1 || r.left < -1; }).length);
            assert.equal(wide, 0, `${what}: no tile outside the screen`);
            await page.screenshot({ path: path.join(SHOTS, `qa2132-facts-bad-${tone}-${width}.png`), fullPage: true });
            await axe(page, what);
            await ctx.close();
          }
        }
        // the bar's edges: 767 shows, 768 hides; a message with a Hebrew title is percent-encoded, no raw Hebrew or markup in the href
        setDraft(theme({}, { stickyCta: 'whatsapp' }));
        for (const [width, shown] of [[767, true], [768, false]] as const) {
          const { ctx, page } = await open(width, '/pages/qa-facts');
          assert.equal(await page.locator('.sticky-cta').isVisible(), shown, `${width}px: the bar ${shown ? 'shown' : 'hidden'}`);
          if (shown) {
            const href = (await page.locator('.sticky-cta a').getAttribute('href'))!;
            assert.ok(/^https:\/\/wa\.me\/972501234567\?text=[A-Za-z0-9%._~-]+$/.test(href), `encoded href (${href})`);
            assert.equal(decodeURIComponent(href.split('text=')[1]), 'היי, אשמח לפרטים על בדיקת עובדות');
          }
          await ctx.close();
        }
        // the slider's arrows move the visible clip, not only the value (and Home / End go to the ends)
        setDraft({ sections: [{ id: 'ba', type: 'beforeAfter', settings: { title: 'לפני ואחרי', items: [{ before: 'https://cdn.test/b.png', after: 'https://cdn.test/a.png', alt: 'גבות' }] } }], chrome: {} });
        for (const width of [1280, 390]) {
          const { ctx, page } = await open(width);
          const box = page.locator('#ba .ba--live').first();
          await box.waitFor();
          const clip = () => box.evaluate((el: HTMLElement) => ({ c: getComputedStyle(el.querySelector('.ba-after')!).clipPath, v: (el.querySelector('input') as HTMLInputElement).value }));
          await box.locator('input').focus();
          const c0 = await clip();
          await page.keyboard.press('ArrowLeft');
          const c1 = await clip();
          await page.keyboard.press('ArrowRight');
          await page.keyboard.press('ArrowRight');
          const c2 = await clip();
          assert.ok(c0.v !== c1.v && c1.v !== c2.v && c0.c !== c1.c && c1.c !== c2.c, `${width}px: the arrows change the value and the clip (${JSON.stringify([c0, c1, c2])})`);
          await page.keyboard.press('Home'); const h = await clip();
          await page.keyboard.press('End'); const e = await clip();
          assert.deepEqual([h.v, e.v], ['0', '100']);
          assert.notEqual(h.c, e.c, `${width}px: Home and End clip differently`);
          await ctx.close();
        }
        // the bar and the checkout path's real controls: on the cart the bar is absent, so no button lies under it
        {
          const { ctx, page } = await open(390, '/cart');
          assert.equal(await page.locator('.sticky-cta').count(), 0, 'cart: no bar');
          await ctx.close();
        }
        // no WhatsApp number: no bar, even when turned on; the rest of the page is fine
        psql(`update public.stores set whatsapp = '' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
        {
          const { ctx, page, seen } = await open(390);
          assert.equal(await page.locator('.sticky-cta, .sticky-cta-space').count(), 0, 'no number: no bar and no empty space');
          assert.deepEqual(seen, []);
          await ctx.close();
        }
      } finally {
        const [tpl, ...rest] = was.split('|');
        psql(`set session_replication_role = replica;
              update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}';
              set session_replication_role = origin;`);
        psql(`update public.stores set whatsapp = '${wasWa.replace(/'/g, "''")}' where id = '${FOLLOWME_STORE}'`);
        psql(`delete from public.store_pages where store_id = '${FOLLOWME_STORE}' and slug = 'qa-facts'`);
        await refreshAll();
      }
    });

    // 2.133: a local business for Google (settings.business) — the home page's JSON-LD of that type (parseable, with the hours),
    // the hours in the footer (a <dl>, Hebrew days) and in the contact section, the map link; axe clean at 390 and 1280; the
    // shoppers see it once published, and nothing of it before (the visual step keeps every other store pixel-identical)
    await step('2.133 — a local business: JSON-LD of its type with hours, area and map; the hours in the footer and the contact section; axe clean at 390 and 1280', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142', PUBLISHED = 'aaaaaaaa-0000-4000-8000-000000000141';
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const wasPublished = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${PUBLISHED}'`);
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const BUSINESS = {
        type: 'BeautySalon', area: 'רמת אביב, תל אביב', mapUrl: 'https://maps.example.test/?q=studio', priceRange: '₪₪',
        hours: [{ days: ['Su', 'Mo', 'Tu', 'We', 'Th'], opens: '09:00', closes: '19:00' }, { days: ['Fr'], opens: '08:30', closes: '13:00' }],
      };
      const sections = [
        { id: 'hero', type: 'hero', settings: { title: 'סטודיו לדוגמה', subtitle: 'טקסט לדוגמה.', primaryLabel: 'לקביעת תור', primaryHref: '#contact' } },
        { id: 'contact', type: 'contact', settings: { title: 'יצירת קשר', text: '' } },
      ];
      const ldOf = (html: string) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      try {
        // ---- the shoppers before: the Organization, no hours anywhere
        const before = await raw('followme.test', '/');
        assert.equal(ldOf(before.body)[0]['@graph'][0]['@type'], 'Organization');
        assert.doesNotMatch(before.body, /opening-hours|שעות פתיחה|מפה והגעה/);

        psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq({ sections, business: BUSINESS })}' where id = '${DRAFT}'`);
        await refreshAll();
        for (const width of [390, 1280]) {
          const ctx = await browser.newContext(width < 700
            ? { viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'he-IL' }
            : { viewport: { width, height: 900 }, locale: 'he-IL' });
          await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
          const page = await ctx.newPage();
          page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
          await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
          await page.locator('main h1').first().waitFor();
          // the JSON-LD: parseable, the chosen type at the Organization's @id, the hours as schema.org days
          const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t: string) => JSON.parse(t));
          const node = ld[0]['@graph'][0];
          assert.equal(node['@type'], 'BeautySalon');
          assert.match(node['@id'], /\/#org$/);
          assert.deepEqual(node.openingHoursSpecification.map((o: any) => [o.dayOfWeek.join(','), o.opens, o.closes]),
            [['Monday,Tuesday,Wednesday,Thursday,Sunday', '09:00', '19:00'], ['Friday', '08:30', '13:00']]);
          assert.deepEqual([node.areaServed, node.priceRange, node.hasMap], [BUSINESS.area, '₪₪', BUSINESS.mapUrl]);
          assert.equal(ld[0]['@graph'][1].publisher['@id'], node['@id']);
          // the footer: a heading and a list of terms, visible; the map link
          const foot = page.locator('#contact-details .opening-hours');
          await foot.scrollIntoViewIfNeeded();
          assert.ok(await foot.isVisible(), `${width}: the hours in the footer`);
          assert.equal(await foot.locator('h3').textContent(), 'שעות פתיחה');
          assert.deepEqual(await foot.locator('dt').allTextContents(), ['ראשון–חמישי', 'שישי']);
          assert.deepEqual(await foot.locator('dd').allTextContents(), ['09:00–19:00', '08:30–13:00']);
          assert.equal(await page.locator('#contact-details a', { hasText: 'מפה והגעה' }).getAttribute('href'), BUSINESS.mapUrl);
          // the contact section shows them too (when it shows at all — the store has a way to reach it)
          if (await page.locator('section#contact').count()) assert.equal(await page.locator('section#contact .opening-hours dt').count(), 2);
          await page.locator('.site-footer').screenshot({ path: path.join(SHOTS, `local-business-footer-${width}.png`) });
          const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
          assert.ok(sw <= cw, `${width}: nothing sideways (${sw} > ${cw})`);
          await page.evaluate(AXE);
          const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n: any) => n.target.join(' ')).slice(0, 3).join(', ')}`));
          assert.deepEqual(bad, [], `local business ${width}: ${bad.join('\n')}`);
          await ctx.close();
        }
        // ---- published: the shoppers get it — parseable in the raw page, the words escaped
        psql(`set session_replication_role = replica;
              update public.store_theme_versions set settings = settings || '${sqlq({ business: { ...BUSINESS, area: 'רמת אביב </script><b>' } })}'::jsonb where id = '${PUBLISHED}';
              set session_replication_role = origin;`);
        await refreshAll();
        const after = await raw('followme.test', '/');
        assert.doesNotMatch(after.body, /<\/script><b>/, 'the area cannot close the script tag');
        const node = ldOf(after.body)[0]['@graph'][0];
        assert.equal(node['@type'], 'BeautySalon');
        assert.equal(node.areaServed, 'רמת אביב </script><b>');
        assert.match(after.body, /שעות פתיחה/);
      } finally {
        for (const [id, v] of [[DRAFT, was], [PUBLISHED, wasPublished]]) {
          const [tpl, ...rest] = v.split('|');
          psql(`set session_replication_role = replica;
                update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${id}';
                set session_replication_role = origin;`);
        }
        await refreshAll();
      }
      const back = await raw('followme.test', '/');
      assert.equal(ldOf(back.body)[0]['@graph'][0]['@type'], 'Organization', 'back to the published version: the Organization');
      assert.doesNotMatch(back.body, /opening-hours/);
    });

    // 2.133 QA: the local business, set and unset, on a light and a dark site: axe clean at 390 and 1280, nothing sideways, hostile
    // words escaped in the raw HTML, the map link only https; footer pictures to QA_SHOTS (when set) for a look at Hebrew / RTL
    await step('2.133 QA — a local business set / unset, light / dark: axe, nothing sideways, hostile words, footer shots', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const OUT = process.env.QA_SHOTS || '';
      if (OUT) mkdirSync(OUT, { recursive: true });
      const DARK = { background: '#000000', surface: '#141414', text: '#ffffff', muted: '#bdbdbd', primary: '#c4a194', accent: '#c4a194', accentSoft: '#2a211e', border: '#3a3a3a' };
      const HOSTILE = '</script><img src=x onerror=alert(1)> & "q"  ';
      const BUSINESS = {
        type: 'HairSalon', area: HOSTILE, mapUrl: 'https://maps.example.test/?q=a&b=c', priceRange: '₪₪₪',
        hours: [{ days: ['Su', 'Mo', 'Tu', 'We', 'Th'], opens: '09:00', closes: '19:00' }, { days: ['Fr'], opens: '08:30', closes: '13:00' }, { days: ['Sa'], opens: '20:00', closes: '23:30' }],
      };
      const sections = [
        { id: 'hero', type: 'hero', settings: { title: 'סטודיו לדוגמה', subtitle: 'טקסט לדוגמה.', primaryLabel: 'לקביעת תור', primaryHref: '#contact' } },
        { id: 'contact', type: 'contact', settings: { title: 'יצירת קשר', text: '' } },
      ];
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      try {
        for (const withBusiness of [true, false]) for (const dark of [false, true]) for (const width of [390, 1280]) {
          const what = `${withBusiness ? 'business' : 'no-business'} ${dark ? 'dark' : 'light'} ${width}`;
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq({ sections, ...(dark ? { colors: DARK, chrome: { footer: 'dark' } } : {}), ...(withBusiness ? { business: BUSINESS } : {}) })}' where id = '${DRAFT}'`);
          await refreshAll();
          const ctx = await browser.newContext(width < 700
            ? { viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'he-IL' }
            : { viewport: { width, height: 900 }, locale: 'he-IL' });
          await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
          const page = await ctx.newPage();
          page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
          let dialog = false; page.on('dialog', (d: any) => { dialog = true; void d.dismiss(); });
          const html = (await raw('followme.test', `/?preview=${encodeURIComponent(token)}`)).body;
          assert.doesNotMatch(html, /<\/script><img/, `${what}: the hostile area cannot close the script`);
          assert.doesNotMatch(html, /<img src=x onerror/, `${what}: nothing of it as markup`);
          await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
          await page.locator('main h1').first().waitFor();
          const ld = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t: string) => JSON.parse(t));
          const node = ld[0]['@graph'][0];
          if (withBusiness) {
            assert.equal(node['@type'], 'HairSalon'); assert.equal(node.areaServed, HOSTILE.replace(/\s+/g, ' ').trim());
            assert.ok(node.openingHoursSpecification.every((o: any) => o.dayOfWeek.every((d: string) => /^(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day$/.test(d))), 'full day names');
            assert.equal(await page.locator('.site-footer .opening-hours dt').count(), 3);
            assert.equal(await page.locator('.site-footer a', { hasText: 'מפה והגעה' }).getAttribute('href'), BUSINESS.mapUrl);
          } else {
            assert.equal(node['@type'], 'Organization'); assert.equal(await page.locator('.opening-hours').count(), 0);
          }
          assert.equal(dialog, false, `${what}: no script ran`);
          await page.locator('.site-footer').scrollIntoViewIfNeeded();
          if (OUT && (withBusiness || width === 390)) {
            await page.locator('.site-footer').screenshot({ path: path.join(OUT, `footer-${withBusiness ? 'hours' : 'nohours'}-${dark ? 'dark' : 'light'}-${width}.png`) });
            if (withBusiness && !dark) await page.screenshot({ path: path.join(OUT, `home-hours-${width}.png`), fullPage: true });
          }
          const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
          assert.ok(sw <= cw, `${what}: nothing sideways (${sw} > ${cw})`);
          await page.evaluate(AXE);
          const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n: any) => n.target.join(' ')).slice(0, 3).join(', ')}`));
          assert.deepEqual(bad, [], `axe ${what}: ${bad.join('\n')}`);
          await ctx.close();
        }
      } finally {
        const [tpl, ...rest] = was.split('|');
        psql(`set session_replication_role = replica;
              update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}';
              set session_replication_role = origin;`);
        await refreshAll();
      }
    });

    // 2.133: the header "transparent-overlay" over the home page's full-image hero (sagitperez.com) scrolled away with the hero —
    // no header further down. Now: see-through at the top as before (white words and logo, the hero under it, the announcement
    // above), and after scrolling in view at the top of the screen with the surface's colour; light and dark, 390 and 1280,
    // the menu / search / cart there, axe clean; reduced motion without the slide; without a script as before
    await step('2.133 — the see-through header sticks once scrolled: top 0, opaque, normal logo; see-through at scroll 0; light / dark, 390 / 1280, axe', async () => {
      const DRAFT = 'aaaaaaaa-0000-4000-8000-000000000142';
      const sqlq = (v: unknown) => JSON.stringify(v).replace(/'/g, "''");
      const was = psql(`select template || '|' || settings::text from public.store_theme_versions where id = '${DRAFT}'`);
      const logoBefore = psql(`select logo_url from public.stores where id = '${FOLLOWME_STORE}'`);
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const OUT = process.env.STICKY_SHOTS || SHOTS;
      mkdirSync(OUT, { recursive: true });
      const DARK = { background: '#000000', surface: '#141414', text: '#ffffff', muted: '#bdbdbd', primary: '#c4a194', accent: '#c4a194', accentSoft: '#2a211e', border: '#3a3a3a' };
      const kit = JSON.parse(readFileSync(path.resolve(ROOT, '../dream-promotion/kits/fashion.json'), 'utf8'));
      const { design: _d, chrome: _c, commerceDesign: _m, ...kitTheme } = kit.theme;
      const fashion = JSON.parse(JSON.stringify({ kit: kit.id, ...kitTheme }).split('{{name}}').join('FollowMe').split('"booking"').join('"whatsapp"'));
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const home = url('followme.test', `/?preview=${encodeURIComponent(token)}`);
      const context = async (width: number, more: Record<string, unknown> = {}) => {
        const ctx = await browser.newContext(width < 700
          ? { viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'he-IL', ...more }
          : { viewport: { width, height: 860 }, locale: 'he-IL', ...more });
        await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
        return ctx;
      };
      // the header, the announcement and the hero where they are on the screen, and how the header looks
      const look = (page: any) => page.evaluate(() => {
        const h = document.querySelector('.site-header')!, cs = getComputedStyle(h), r = h.getBoundingClientRect();
        const logo = document.querySelector('.site-header .brand-logo');
        return { y: window.scrollY, top: r.top, bottom: r.bottom, height: r.height, pos: cs.position, bg: cs.backgroundColor, image: cs.backgroundImage, color: cs.color,
          stuck: h.classList.contains('is-stuck'), anim: cs.animationName, logo: logo ? getComputedStyle(logo).filter : '',
          announce: document.querySelector('.announce')!.getBoundingClientRect().bottom, hero: document.querySelector('main section.hero')!.getBoundingClientRect().top,
          main: document.querySelector('main')!.getBoundingClientRect().top + window.scrollY,
          surface: getComputedStyle(document.documentElement).getPropertyValue('--c-surface').trim(), text: getComputedStyle(document.documentElement).getPropertyValue('--c-text').trim() };
      });
      const rgb = (hex: string) => { const n = parseInt(hex.slice(1), 16); return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`; };
      const axe = async (page: any, what: string) => {
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help} — ${v.nodes.map((n: any) => n.target.join(' ')).slice(0, 3).join(', ')}`));
        assert.deepEqual(bad, [], `axe ${what}: ${bad.join('\n')}`);
      };
      const settle = (page: any) => page.evaluate(async () => { await Promise.all(document.querySelector('.site-header')!.getAnimations().map((a) => a.finished)); });
      try {
        psql(`update public.stores set logo_url = 'https://cdn.test/logo-dark.png' where id = '${FOLLOWME_STORE}'`);
        for (const dark of [false, true]) {
          psql(`update public.store_theme_versions set template = 'kit', settings = '${sqlq({ ...fashion, ...(dark ? { colors: DARK } : {}),
            announcement: { enabled: true, text: 'משלוח חינם מעל 300 ₪', href: '' }, chrome: { logoOnDark: 'white' } })}' where id = '${DRAFT}'`);
          await refreshAll();
          for (const width of [390, 1280]) {
            const what = `${dark ? 'dark' : 'light'} ${width}`;
            const ctx = await context(width);
            const page = await ctx.newPage();
            page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
            await page.goto(home);
            await page.locator('main section.hero--full-image').waitFor();
            assert.ok((await page.locator('body').getAttribute('class'))!.split(' ').includes('v-h-transparent-overlay'), `${what}: the kit's header`);
            // ---- at the top: exactly as before — see-through, white, under the announcement, the hero under the header
            const top = await look(page);
            assert.equal(top.stuck, false, `${what}: not stuck at the top`);
            assert.equal(top.pos, 'absolute', `${what}: over the hero (${JSON.stringify(top)})`);
            assert.equal(top.bg, 'rgba(0, 0, 0, 0)', `${what}: see-through`); assert.match(top.image, /linear-gradient/, `${what}: the shade`);
            assert.equal(top.color, 'rgb(255, 255, 255)', `${what}: white words`);
            assert.equal(top.logo, 'brightness(0) invert(1)', `${what}: a white logo over the hero`);
            assert.ok(top.announce > 0 && Math.abs(top.top - top.announce) < 1, `${what}: the announcement above the header (${JSON.stringify(top)})`);
            assert.ok(Math.abs(top.hero - top.announce) < 1, `${what}: the hero starts right under the announcement, under the header`);
            assert.ok(top.height <= 80, `${what}: the focus clears the header (scroll-padding 80px; ${top.height})`);
            if (width === 390) await page.screenshot({ path: path.join(OUT, `sticky-top-${dark ? 'dark' : 'light'}-390.png`) });
            // the menu (or the wide menu), the search and the cart at the top
            if (width === 390) {
              await page.locator('details.menu > summary').click();
              assert.ok(await page.locator('.menu-panel').isVisible(), `${what}: the menu opens at the top`);
              await page.locator('details.menu > summary').click();
            } else assert.ok(await page.locator('.nav-wide').isVisible(), `${what}: the wide menu`);
            // ---- scrolled 1500px: in view at the top of the screen, opaque, the text colour, the logo as uploaded (white on a dark site)
            await page.evaluate(() => window.scrollTo({ top: 1500, behavior: 'instant' as ScrollBehavior }));
            await page.waitForFunction(() => document.querySelector('.site-header')!.classList.contains('is-stuck'));
            await settle(page);
            const down = await look(page);
            assert.equal(down.y, 1500, `${what}: scrolled 1500px`);
            assert.equal(down.pos, 'fixed', `${what}: fixed (${JSON.stringify(down)})`);
            assert.equal(down.top, 0, `${what}: at the top of the screen`);
            assert.equal(down.bg, rgb(down.surface), `${what}: the surface, opaque (${down.bg})`);
            assert.equal(down.image, 'none', `${what}: no shade`);
            assert.equal(down.color, rgb(down.text), `${what}: the text colour`);
            assert.equal(down.logo, dark ? 'brightness(0) invert(1)' : 'none', `${what}: the logo as on a ${dark ? 'dark' : 'light'} header`);
            assert.equal(down.main, top.main, `${what}: nothing on the page moved`);
            assert.equal(await page.evaluate(() => document.elementFromPoint(window.innerWidth / 2, 20)?.closest('.site-header') != null), true, `${what}: nothing over the header`);
            if (width === 390) await page.screenshot({ path: path.join(OUT, `sticky-scrolled-${dark ? 'dark' : 'light'}-390.png`) });
            await axe(page, `sticky header ${what}`);
            // the menu, the search and the cart while stuck: the menu's panel right under the header, within the screen
            if (width === 390) {
              await page.locator('details.menu > summary').click();
              const panel = await page.locator('.menu-panel').boundingBox();
              assert.ok(panel && Math.abs(panel.y - down.bottom) < 2 && panel.y + panel.height <= 844, `${what}: the menu under the stuck header (${JSON.stringify(panel)})`);
              await axe(page, `sticky header, menu open ${what}`);
              await page.locator('details.menu > summary').click();
            } else assert.ok(await page.locator('.nav-wide').isVisible(), `${what}: the wide menu while stuck`);
            assert.ok(await page.locator('.site-header a[href="/search"]').isVisible(), `${what}: the search`);
            // ---- back at the top: see-through again
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior }));
            await page.waitForFunction(() => !document.querySelector('.site-header')!.classList.contains('is-stuck'));
            const again = await look(page);
            assert.deepEqual([again.pos, again.bg, again.color, again.top], [top.pos, top.bg, top.color, top.top], `${what}: see-through again at the top`);
            // the search opens from the stuck header (last: it leaves the page)
            await page.evaluate(() => window.scrollTo({ top: 1500, behavior: 'instant' as ScrollBehavior }));
            await page.waitForFunction(() => document.querySelector('.site-header')!.classList.contains('is-stuck'));
            await settle(page);
            await page.locator('.site-header a[href="/search"]').click();
            await page.waitForURL(/\/search/);
            await ctx.close();
          }
        }
        // reduced motion: stuck without the slide
        {
          const ctx = await context(390, { reducedMotion: 'reduce' });
          const page = await ctx.newPage();
          await page.goto(home);
          await page.locator('main section.hero--full-image').waitFor();
          await page.evaluate(() => window.scrollTo({ top: 1500, behavior: 'instant' as ScrollBehavior }));
          await page.waitForFunction(() => document.querySelector('.site-header')!.classList.contains('is-stuck'));
          assert.equal((await look(page)).anim, 'none', 'reduced motion: no slide');
          await ctx.close();
        }
        // without a script: as before — over the hero at the top of the page, scrolling away with it
        {
          const ctx = await context(390, { javaScriptEnabled: false });
          const page = await ctx.newPage();
          await page.goto(home);
          await page.evaluate(() => window.scrollTo(0, 1500)).catch(() => {});
          const h = await page.locator('.site-header').evaluate((el: Element) => [getComputedStyle(el).position, el.classList.contains('is-stuck')]);
          assert.deepEqual(h, ['absolute', false], 'without a script: as before');
          await ctx.close();
        }
      } finally {
        const [tpl, ...rest] = was.split('|');
        psql(`set session_replication_role = replica;
              update public.store_theme_versions set template = '${tpl}', settings = '${rest.join('|').replace(/'/g, "''")}' where id = '${DRAFT}';
              set session_replication_role = origin;`);
        psql(`update public.stores set logo_url = '${logoBefore.replace(/'/g, "''")}' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
      }
      // any other header: no sentinel at all (the published version of FollowMe, and Shoes)
      for (const host of ['followme.test', 'shoes.test']) {
        const body = (await raw(host, '/')).body;
        assert.equal(/hdr-sentinel/.test(body), /v-h-transparent-overlay/.test(body), `${host}: the sentinel only with the see-through header`);
      }
    });

    // the kits' gallery pictures (2.66, `npm run kit-shots`): each kit in full, on a store named "החנות שלכם" with no product —
    // the real renderer, the kit's own pictures, where products will be — saved small for the dashboard's gallery
    if (process.env.KIT_SHOTS) await step('the kits\' gallery pictures, from the real renderer', async () => {
      const name = psql(`select name from public.stores where id = '${DRAFT_STORE}'`);
      const menus = psql(`select coalesce(json_agg(json_build_object('kind', kind, 'items', items)), '[]') from public.store_menus where store_id = '${DRAFT_STORE}'`);
      const setMenus = (rows: { kind: string; items: unknown }[]) => psql(`delete from public.store_menus where store_id = '${DRAFT_STORE}';`
        + rows.map((m) => `insert into public.store_menus (store_id, kind, items) values ('${DRAFT_STORE}', '${m.kind}', '${JSON.stringify(m.items).replace(/'/g, "''")}');`).join(''));
      const out = path.resolve(ROOT, '../dream-promotion/public/kit-previews');
      mkdirSync(out, { recursive: true });
      psql(`update public.stores set name = 'החנות שלכם' where id = '${DRAFT_STORE}'`);
      try {
        const token = makePreviewToken(DRAFT_STORE, SECRET, Date.now() / 1000 + 3600);
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 0.5, locale: 'he-IL' });
        const page = await ctx.newPage();
        await page.goto(url('draft.test', `/?preview=${encodeURIComponent(token)}`));
        // 2.71: every kit in the dashboard's kits/ — a new kit gets its picture with no change here
        const kitIds = readdirSync(path.resolve(ROOT, '../dream-promotion/kits')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
        // KIT_SHOTS=1: every kit; KIT_SHOTS=<kit> (2.101): that kit's picture only
        for (const kit of kitIds.filter((k) => process.env.KIT_SHOTS === '1' || k === process.env.KIT_SHOTS)) {
          // the kit's own menus (a booking link → the contact page, as a kit applied with no booking page)
          const k = JSON.parse(readFileSync(path.resolve(ROOT, `../dream-promotion/kits/${kit}.json`), 'utf8'));
          const fix = (items: { label: string; href: string }[]) => items.map((l) => ({ ...l, href: l.href === 'booking' ? '/pages/contact' : l.href }));
          setMenus([{ kind: 'main', items: fix(k.menus.main) }, { kind: 'footer', items: fix(k.menus.footer) }]);
          await page.goto(url('draft.test', `/?kit=${kit}&kitmode=full`));
          await page.locator('.preview-bar').waitFor();
          await page.evaluate(() => document.querySelector('.preview-bar')?.remove());   // the picture is of the site, not of the preview
          await page.waitForFunction(() => Array.from(document.images).filter((i) => i.loading !== 'lazy').every((i) => i.complete));
          await page.screenshot({ path: path.join(out, `${kit}.jpg`), type: 'jpeg', quality: 72 });
        }
        await ctx.close();
      } finally {
        psql(`update public.stores set name = '${name.replace(/'/g, "''")}' where id = '${DRAFT_STORE}'`);
        setMenus(JSON.parse(menus));
      }
    });

    // 2.69: the pictures of "+ הוספה" — one per kind of section, with its starting words, on the neutral kit
    if (process.env.KIT_SHOTS === '1') await step('the section library\'s pictures, from the real renderer', async () => {
      const rows = psql(`select coalesce(json_agg(json_build_object('id', id, 'template', template, 'settings', settings)), '[]') from public.store_theme_versions where store_id = '${DRAFT_STORE}'`);
      const out = path.resolve(ROOT, '../dream-promotion/public/section-previews');
      mkdirSync(out, { recursive: true });
      const settings = { kit: 'general', sections: LIBRARY.map((x) => ({ id: `t-${x.type.toLowerCase()}`, type: x.type, settings: x.starter, ...(x.columns ? { columns: x.columns } : {}) })) };
      psql(`update public.store_theme_versions set template = 'kit', settings = '${JSON.stringify(settings).replace(/'/g, "''")}' where store_id = '${DRAFT_STORE}'`);
      try {
        const token = makePreviewToken(DRAFT_STORE, SECRET, Date.now() / 1000 + 3600);
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 0.5, locale: 'he-IL' });
        const page = await ctx.newPage();
        await page.goto(url('draft.test', `/?edit=${encodeURIComponent(token)}`));
        await page.locator('[data-edit-section="t-hero"]').waitFor();
        // the site, not the editor's marks; nor the header that stays at the top of the window
        await page.evaluate(() => { document.documentElement.classList.remove('edit-mode'); document.querySelector('header.site-header')?.remove(); document.querySelector('.announcement')?.remove(); });
        // 2.132: a lazy picture far below never loads — every one at once, and then only the section's own are waited for
        await page.evaluate(() => document.querySelectorAll<HTMLImageElement>('img[loading="lazy"]').forEach((i) => { i.loading = 'eager'; }));
        for (const x of LIBRARY) {
          const el = page.locator(`[data-edit-section="t-${x.type.toLowerCase()}"]`);
          await el.scrollIntoViewIfNeeded();
          await page.waitForFunction((sel: string) => Array.from(document.querySelectorAll<HTMLImageElement>(`${sel} img`)).every((i) => i.complete), `[data-edit-section="t-${x.type.toLowerCase()}"]`);
          const box = (await el.boundingBox())!;
          assert.ok(box.height > 40, `${x.type} is shown`);
          await page.screenshot({ path: path.join(out, `${x.type}.jpg`), type: 'jpeg', quality: 70,
            clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 800) } });
        }
        await ctx.close();
      } finally {
        for (const r of JSON.parse(rows) as { id: string; template: string; settings: unknown }[]) {
          psql(`update public.store_theme_versions set template = '${r.template}', settings = '${JSON.stringify(r.settings).replace(/'/g, "''")}' where id = '${r.id}'`);
        }
      }
    });

    await step('a domain is "active" in the dashboard only after the storefront served it', async () => {
      await new Promise((r) => setTimeout(r, 500));
      const rows = psql(`select domain || ':' || status || ':' || (last_seen_at is not null) from public.store_domains order by domain`);
      assert.match(rows, /^draft\.test:active:true$/m, 'draft.test was served: active');
      assert.match(rows, /^followme\.test:active:true$/m);
    });

    // ---- stage 3: buying (test) ----------------------------------------------------------------------------------------------
    const TOTE = 'aaaaaaaa-0000-4000-8000-000000000101', S_BLACK = 'aaaaaaaa-0000-4000-8000-000000000111', M_BLACK = 'aaaaaaaa-0000-4000-8000-000000000113';
    const setCart = (page: any, variant: string, qty: number) => page.evaluate(([item, v, q]: [string, string, number]) =>
      fetch('/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'set', item, variant: v, qty: q }) }).then((r) => r.json()),
      [TOTE, variant, qty]);
    async function payPage(page: any, how: 'pickup' | 'delivery' = 'pickup') {
      await page.goto(url('followme.test', '/checkout'));
      await page.getByRole('heading', { level: 1, name: 'פרטים ותשלום' }).waitFor();
      await page.getByLabel('שם מלא').fill('דנה כהן');
      await page.getByLabel('טלפון').fill('050-1234567');
      await page.getByLabel('אימייל').fill('dana@example.com');
      await page.getByRole('radio', { name: how === 'pickup' ? /איסוף עצמי/ : /משלוח/ }).check();
      if (how === 'delivery') {
        await page.getByLabel('עיר').fill('תל אביב'); await page.getByLabel('רחוב').fill('הרצל'); await page.getByLabel('מספר בית').fill('5');
      }
      await page.getByRole('checkbox', { name: /קראתי ואני מאשר/ }).check();
      await page.getByRole('button', { name: /לתשלום מאובטח/ }).click();
      await page.waitForURL(/\/pay-mock\/mp_/);
      return new URL(page.url()).pathname.split('/').pop() as string;
    }
    const lastOrder = () => psql(`select id || '|' || provider_page || '|' || payment_status from public.orders where store_id = '${FOLLOWME_STORE}' order by created_at desc limit 1`).split('|');

    await step('buying (test): to the cart, a coupon, the details, the provider\'s page, back — "ההזמנה התקבלה", and no sale', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/products/tote-bag'));
      await page.getByRole('button', { name: 'S', exact: true }).click();
      await page.getByRole('button', { name: 'שחור', exact: true }).click();
      await page.getByRole('button', { name: 'הוספה לסל' }).click();
      await page.getByRole('status').filter({ hasText: 'נוסף לסל' }).waitFor();
      await page.getByRole('link', { name: 'סל הקניות, 1 פריטים' }).waitFor();
      // a price sent by the browser is ignored: the cart's sums are the database's
      const forged = await page.evaluate(([item, v]: [string, string]) => fetch('/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', item, variant: v, qty: 1, price: 1, total: 1 }) }).then((r) => r.json()), [TOTE, S_BLACK]);
      assert.equal(forged.cart.subtotal, 40, '2 × 20, whatever the browser said');
      await page.goto(url('followme.test', '/cart'));
      await page.getByRole('heading', { level: 1, name: 'סל הקניות' }).waitFor();
      assert.equal(await page.locator('.cart-line').count(), 1);
      assert.equal(await page.locator('.stepper output').innerText(), '2');
      await page.getByLabel('קוד קופון').fill('nope');
      await page.getByRole('button', { name: 'החלה' }).click();
      await page.getByText('הקופון הזה לא קיים.').first().waitFor();
      await page.getByLabel('קוד קופון').fill('welcome10');
      await page.getByRole('button', { name: 'החלה' }).click();
      await page.getByText('הקופון WELCOME10 הוחל').waitFor();
      assert.match(await page.locator('.sums').innerText(), /הנחה\s*−\D*4\D/);
      await page.screenshot({ path: path.join(SHOTS, 'cart-390.png'), fullPage: true });
      await page.getByRole('link', { name: 'להמשך לתשלום' }).click();
      await page.getByRole('heading', { level: 1, name: 'פרטים ותשלום' }).waitFor();
      // nothing filled in: every field says what to fix, and nothing is held
      await page.getByRole('button', { name: /לתשלום מאובטח/ }).click();
      await page.getByRole('alert').filter({ hasText: 'יש פרטים שצריך לתקן.' }).waitFor();
      assert.ok((await page.locator('[aria-invalid="true"]').count()) >= 4, 'name, phone, email, terms');
      assert.equal(psql(`select count(*) from public.orders where store_id = '${FOLLOWME_STORE}'`), '0');
      await page.screenshot({ path: path.join(SHOTS, 'checkout-errors-390.png'), fullPage: true });
      await page.getByLabel('שם מלא').fill('דנה כהן');
      await page.getByLabel('טלפון').fill('050-1234567');
      await page.getByLabel('אימייל').fill('dana@example.com');
      await page.getByRole('radio', { name: /משלוח/ }).check();
      await page.getByLabel('עיר').fill('תל אביב'); await page.getByLabel('רחוב').fill('הרצל'); await page.getByLabel('מספר בית').fill('5');
      await page.getByRole('checkbox', { name: /קראתי ואני מאשר/ }).check();
      assert.match(await page.locator('.sum-total').innerText(), /66/, '40 − 4 + 30 for delivery (free only above 100)');
      await page.getByRole('button', { name: /לתשלום מאובטח/ }).click();
      await page.waitForURL(/\/pay-mock\/mp_/);
      await page.getByRole('heading', { level: 1, name: 'תשלום לבדיקה' }).waitFor();
      assert.match(await text(page), /66/);
      assert.equal(psql(`select sum(qty) || ':' || min(status) from public.stock_reservations where variant_id = '${S_BLACK}'`), '2:held', 'the two are held while paying');
      await page.getByRole('button', { name: 'אישור התשלום' }).click();
      await page.waitForURL(/\/checkout\/return\?o=/);
      await page.getByRole('heading', { level: 1, name: 'ההזמנה התקבלה' }).waitFor();
      assert.match(await text(page), /זו הזמנת בדיקה: לא חויב כסף/);
      await page.screenshot({ path: path.join(SHOTS, 'order-390.png'), fullPage: true });
      assert.equal(psql(`select payment_status || ':' || total || ':' || discount || ':' || shipping || ':' || is_test from public.orders where store_id = '${FOLLOWME_STORE}'`),
        'test_paid:66.00:4.00:30.00:true');
      assert.equal(psql(`select count(*) from public.sales`), '0', 'a test order makes no sale');
      assert.equal(psql(`select count(*) from public.stock_movements`), '0', 'and moves no stock');
      assert.equal(psql(`select stock_qty from public.catalog_variants where id = '${S_BLACK}'`), '5');
      assert.equal(psql(`select count(*) from public.stock_reservations where status = 'held'`), '0', 'the hold is released');
      await page.goto(url('followme.test', '/cart'));
      await page.getByText('הסל ריק.').waitFor();
      await page.getByRole('link', { name: 'סל הקניות' }).waitFor();
      await ctx.close();
    });

    await step('the last units: held for the one who pays; the other is told — and gets them when that payment fails', async () => {
      const a = await phone(), b = await phone();
      for (const p of [a.page, b.page]) await p.goto(url('followme.test', `/products/tote-bag?variant=${M_BLACK}`));
      assert.equal((await setCart(a.page, M_BLACK, 2)).ok, true, 'A: both M / שחור');
      await b.page.getByRole('button', { name: 'הוספה לסל' }).click();
      await b.page.getByRole('status').filter({ hasText: 'נוסף לסל' }).waitFor();
      await payPage(a.page);                                      // A is on the payment page: the two are held for A
      await b.page.reload();
      assert.equal(await b.page.getByRole('button', { name: 'אזל המלאי' }).isDisabled(), true, 'the site shows them sold out');
      await b.page.goto(url('followme.test', '/cart'));
      await b.page.getByText('אזל מהמלאי — הסירו אותו מהסל.').waitFor();
      assert.equal(await b.page.getByRole('button', { name: 'יש בסל מוצרים שצריך לעדכן' }).isDisabled(), true);
      const blocked = await b.page.evaluate(() => fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'בני', phone: '0521111111', email: 'b@example.com', method: 'pickup', terms: true }) }).then((r) => r.json()));
      assert.equal(blocked.error, 'stock', 'B cannot pay for them either');
      await a.page.getByRole('button', { name: 'סירוב' }).click();
      await a.page.getByRole('heading', { level: 1, name: 'התשלום לא הושלם' }).waitFor();
      await b.page.reload();
      await b.page.getByRole('link', { name: 'להמשך לתשלום' }).waitFor();
      assert.equal(await b.page.getByText('אזל מהמלאי').count(), 0, 'released: B can have them');
      assert.equal(psql(`select payment_status from public.orders where store_id = '${FOLLOWME_STORE}' order by created_at desc limit 1`), 'failed');
      await a.ctx.close(); await b.ctx.close();
    });

    await step('payment notices: a forged one is refused, a repeat changes nothing, only the provider\'s answer marks paid', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/products/tote-bag'));
      assert.equal((await setCart(page, S_BLACK, 1)).ok, true);
      const mockPage = await payPage(page);
      const [id, pageId, status] = lastOrder();
      assert.equal(pageId, mockPage); assert.equal(status, 'pending');
      const notice = (extra: Record<string, unknown> = {}) => JSON.stringify({ transaction: { payment_page_request_uid: pageId, more_info: id, status_code: '000', ...extra } });
      const sign = (b: string) => createHmac('sha256', MOCK_KEYS.secret_key).update(b).digest('base64');
      const forged = notice();
      assert.equal((await rawPost('followme.test', '/api/pay/mock/webhook', forged, { hash: 'AAAA', 'user-agent': 'PayPlus' })).status, 401);
      assert.equal(lastOrder()[2], 'pending', 'a forged notice changes nothing');
      const early = notice({ n: 1 });
      assert.equal((await rawPost('followme.test', '/api/pay/mock/webhook', early, { hash: sign(early), 'user-agent': 'PayPlus' })).status, 200);
      assert.equal(lastOrder()[2], 'pending', 'a signed notice, but the provider says it is not paid: nothing changes');
      // the shopper pays on the provider's page (its own notice cannot reach this machine's test names: sent here by hand)
      assert.equal((await rawPost('followme.test', `/api/pay-mock/${pageId}?a=approve`, '')).status, 303);
      const paid = notice({ n: 2 });
      for (let i = 0; i < 3; i++) {
        assert.equal((await rawPost('followme.test', '/api/pay/mock/webhook', paid, { hash: sign(paid), 'user-agent': 'PayPlus' })).status, 200);
      }
      assert.equal(lastOrder()[2], 'test_paid');
      assert.equal(psql(`select count(*) from public.order_events where order_id = '${id}' and kind = 'test_paid'`), '1', 'three copies, one payment');
      assert.equal(psql(`select count(*) from public.payment_events where order_id = '${id}' and kind = 'callback'`), '3', 'forged, early, paid — each logged once');
      assert.equal((await rawPost('shoes.test', '/api/pay/mock/webhook', paid, { hash: sign(paid), 'user-agent': 'PayPlus' })).status, 404, 'another store\'s address');
      const cross = await rawPost('followme.test', '/api/cart', JSON.stringify({ action: 'add', item: TOTE, variant: S_BLACK, qty: 1 }), { origin: 'https://evil.test' });
      assert.equal(cross.status, 403, 'a form of another site cannot fill a cart');
      await ctx.close();
    });

    await step('the cron asks the provider about an order nobody confirmed (the shopper closed the tab)', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/products/tote-bag'));
      assert.equal((await setCart(page, S_BLACK, 1)).ok, true);
      const pageId = await payPage(page);
      await ctx.close();                                          // paid on the provider's page, never came back
      assert.equal((await rawPost('followme.test', `/api/pay-mock/${pageId}?a=approve`, '')).status, 303);
      const [id] = lastOrder();
      psql(`update public.orders set created_at = now() - interval '11 minutes' where id = '${id}'`);
      assert.equal((await rawPost('platform.test', '/api/cron/payments', '{}', { 'x-cron-secret': 'wrong-secret-0123456789' })).status, 401);
      const r = await rawPost('platform.test', '/api/cron/payments', '{}', { 'x-cron-secret': CRON });
      assert.equal(r.status, 200);
      assert.ok(JSON.parse(r.body).asked >= 1);
      assert.equal(psql(`select payment_status from public.orders where id = '${id}'`), 'test_paid');
      assert.equal(psql(`select count(*) from public.payment_events where order_id = '${id}' and kind = 'poll'`), '1');
    });

    await step('a real order (the platform\'s switch on): the dashboard is told, the sale recorded; the order page, its PDF, a request, /cancel', async () => {
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', OWNER = 'aaaaaaaa-0000-4000-8000-0000000000f1';
      psql(`update public.platform_flags set enabled = true where key = 'commerce_live';
            update public.payment_accounts set mode = 'live' where business_id = '${BIZ}';`);
      try {
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', '/products/tote-bag'));
        const before = Number(psql(`select stock_qty from public.catalog_variants where id = '${M_BLACK}'`));
        assert.equal((await setCart(page, M_BLACK, 1)).ok, true);
        await payPage(page);
        await page.getByRole('button', { name: 'אישור התשלום' }).click();
        await page.waitForURL(/\/checkout\/return\?o=/);
        await page.getByRole('heading', { level: 1, name: 'ההזמנה התקבלה' }).waitFor();
        assert.doesNotMatch(await text(page), /הזמנת בדיקה/, 'a real order says nothing of a test');
        const token = new URL(page.url()).searchParams.get('o')!;
        const [id] = lastOrder();
        assert.equal(psql(`select is_test || ':' || payment_status from public.orders where id = '${id}'`), 'false:paid');
        // told after the answer went out: the "dashboard" recorded the sale (stock down, a customer)
        for (let i = 0; i < 100 && !finalized.includes(id); i++) await new Promise((r) => setTimeout(r, 100));
        assert.ok(finalized.includes(id), 'the dashboard was told');
        assert.equal(psql(`select channel || ':' || status || ':' || (lead_id is not null) from public.sales where id = '${id}'`), 'online:paid:true');
        assert.equal(Number(psql(`select stock_qty from public.catalog_variants where id = '${M_BLACK}'`)), before - 1, 'the sale took the unit');
        // the customer's page: what happens now; the document comes later
        await page.getByRole('link', { name: 'לעמוד ההזמנה' }).click();
        await page.waitForURL(/\/orders\//);
        await page.getByText('ההזמנה התקבלה ומחכה לטיפול.').waitFor();
        await page.getByText('החשבונית תופיע כאן בקרוב.').waitFor();
        await page.screenshot({ path: path.join(SHOTS, 'order-page-390.png'), fullPage: true });
        // the dashboard issued it (a fixture: the document's own checks are the SQL tests'), shipped it with tracking
        psql(`set session_replication_role = replica;
              insert into public.documents (id, user_id, business_id, doc_type, doc_number, doc_date, before_discount, after_discount, vat_amount, total, vat_rate, sale_id, share_token)
              values ('aaaaaaaa-0000-4000-8000-0000000d0c01', '${OWNER}', '${BIZ}', 320, 1, current_date, 21.19, 21.19, 3.81, 25, 18, '${id}', '${'ab'.repeat(32)}');
              set session_replication_role = origin;
              update public.orders set document_status = 'issued', document_id = 'aaaaaaaa-0000-4000-8000-0000000d0c01', fulfillment_status = 'shipped',
                tracking_number = 'RR123IL', tracking_url = 'https://track.example/RR123IL' where id = '${id}';`);
        await page.reload();
        await page.getByText('ההזמנה נשלחה.').waitFor();
        await page.getByText('RR123IL').first().waitFor();
        assert.equal(await page.getByRole('link', { name: 'המסמך של ההזמנה (PDF)' }).getAttribute('href'), `/orders/${token}/document`);
        const pdf = await raw('followme.test', `/orders/${token}/document`);
        assert.equal(pdf.status, 200);
        assert.match(String(pdf.headers['content-type']), /application\/pdf/);
        assert.match(pdf.body, /^%PDF/);
        assert.ok(!pdf.headers['x-served-by'] && !/127\.0\.0\.1/.test(JSON.stringify(pdf.headers)), 'nothing of the dashboard reaches the customer');
        assert.equal((await raw('followme.test', '/orders/nope/document')).status, 404);
        // the signed link of an email opens the same page; one wrong character does not
        const ref = orderRef(id, LINK)!;
        assert.equal((await raw('followme.test', `/orders/${ref}`)).status, 200);
        assert.equal((await raw('followme.test', `/orders/${ref.slice(0, -1)}${ref.endsWith('x') ? 'y' : 'x'}`)).status, 404);
        assert.equal((await raw('shoes.test', `/orders/${ref}`)).status, 404, 'never through another store');
        // a request to cancel: recorded, told to the owner, no money moved
        await page.getByRole('radio', { name: 'ביטול ההזמנה' }).check();
        await page.getByLabel('פרטים (לא חובה)').fill('הזמנתי בטעות');
        await page.getByRole('button', { name: 'שליחת הבקשה' }).click();
        await page.getByText('בקשת הביטול התקבלה').waitFor();
        assert.equal(psql(`select request_kind || ':' || payment_status from public.orders where id = '${id}'`), 'cancel:paid');
        assert.equal(psql(`select count(*) from public.store_alerts where order_id = '${id}' and kind = 'request'`), '1');
        // /cancel from the footer: the number and the email of the order
        const num = psql(`select number from public.orders where id = '${id}'`);
        await page.goto(url('followme.test', '/'));
        await page.getByRole('contentinfo').getByRole('link', { name: 'ביטול עסקה' }).click();
        await page.getByRole('heading', { level: 1, name: 'ביטול עסקה' }).waitFor();
        await page.getByLabel('מספר הזמנה').fill(num);
        await page.getByLabel('האימייל שאיתו הזמנתם').fill('someone@example.com');
        await page.getByRole('button', { name: 'שליחת הבקשה' }).click();
        await page.getByRole('alert').filter({ hasText: 'לא מצאנו הזמנה' }).waitFor();
        await page.getByLabel('האימייל שאיתו הזמנתם').fill('Dana@Example.com');
        await page.getByRole('button', { name: 'שליחת הבקשה' }).click();
        await page.getByRole('alert').filter({ hasText: 'כבר התקבלה בקשה' }).waitFor();
        await page.screenshot({ path: path.join(SHOTS, 'cancel-390.png'), fullPage: true });
        await ctx.close();
      } finally {
        psql(`update public.platform_flags set enabled = false where key = 'commerce_live';
              update public.payment_accounts set mode = 'test' where business_id = '${BIZ}';`);
      }
    });

    // 2.128 (migration 20261214007700): a store whose invoices are issued in יש חשבונית — the order is recorded (the sale, the stock,
    // the customer) and never gets a document here; the business's copy is queued; the customer's pages say the invoice comes by email
    await step('2.128 — יש חשבונית: a real order is recorded with no document, the business\'s copy queued, the customer told the invoice comes by email', async () => {
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', OWNER = 'aaaaaaaa-0000-4000-8000-0000000000f1';
      const email = psql(`select coalesce(email, '') from public.stores where id = '${FOLLOWME_STORE}'`);
      psql(`update public.platform_flags set enabled = true where key = 'commerce_live';
            update public.payment_accounts set mode = 'live' where business_id = '${BIZ}';
            update public.stores set email = 'owner-copy@followme.test' where id = '${FOLLOWME_STORE}';
            insert into public.store_invoicing (store_id, business_id, invoice_external, external_set_at) values ('${FOLLOWME_STORE}', '${BIZ}', true, now());`);
      try {
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', '/products/tote-bag'));
        const before = Number(psql(`select stock_qty from public.catalog_variants where id = '${S_BLACK}'`));
        assert.equal((await setCart(page, S_BLACK, 1)).ok, true);
        await payPage(page, 'delivery');
        await page.getByRole('button', { name: 'אישור התשלום' }).click();
        await page.waitForURL(/\/checkout\/return\?o=/);
        await page.getByRole('heading', { level: 1, name: 'ההזמנה התקבלה' }).waitFor();
        const back = await text(page);
        assert.ok(back.includes(EXTERNAL_INVOICE_TEXT), 'the owner\'s sentence');
        assert.doesNotMatch(back, /המסמך|הזמנת בדיקה/);
        const [id] = lastOrder();
        assert.equal(psql(`select is_test || ':' || payment_status || ':' || invoice_external || ':' || document_status || ':' || live_account from public.orders where id = '${id}'`),
          'false:paid:true:not_required:false');
        assert.notEqual(psql(`select provider_txn from public.orders where id = '${id}'`), '', 'the payment company\'s transaction is kept');
        for (let i = 0; i < 100 && !finalized.includes(id); i++) await new Promise((r) => setTimeout(r, 100));
        assert.ok(finalized.includes(id), 'the dashboard was told');
        assert.equal(psql(`select channel || ':' || status || ':' || (lead_id is not null) from public.sales where id = '${id}'`), 'online:paid:true', 'the sale and the customer');
        assert.equal(Number(psql(`select stock_qty from public.catalog_variants where id = '${S_BLACK}'`)), before - 1, 'the stock went down');
        assert.equal(psql(`select count(*) from public.documents where sale_id = '${id}'`), '0', 'no document');
        assert.equal(psql(`select string_agg(kind || '>' || to_email, ',' order by kind) from public.email_outbox where order_id = '${id}'`),
          'order_confirmation>dana@example.com,order_owner_copy>owner-copy@followme.test', 'the customer\'s "תודה שקנית" and the business\'s copy — once each');
        // the database refuses a document for it (the last lock) — before a number is used
        const counter = psql(`select coalesce(string_agg(t::text, ',' order by t::text), '') from public.document_counters t`);
        assert.throws(() => psql(`insert into public.documents (user_id, business_id, doc_type, doc_date, before_discount, after_discount, vat_amount, total, vat_rate, sale_id, idempotency_key)
          values ('${OWNER}', '${BIZ}', 320, current_date, 21.19, 21.19, 3.81, 25, 18, '${id}', 'sale:${id}');`), /sale_invoiced_externally/);
        assert.equal(psql(`select coalesce(string_agg(t::text, ',' order by t::text), '') from public.document_counters t`), counter, 'no number was used');
        // the order page: the sentence, never a document link
        await page.getByRole('link', { name: 'לעמוד ההזמנה' }).click();
        await page.waitForURL(/\/orders\//);
        await page.getByText(EXTERNAL_INVOICE_TEXT).waitFor();
        assert.equal(await page.getByText('החשבונית תופיע כאן בקרוב.').count(), 0);
        assert.equal(await page.getByRole('link', { name: /המסמך של ההזמנה/ }).count(), 0);
        await page.screenshot({ path: path.join(SHOTS, 'order-page-external-390.png'), fullPage: true });
        assert.doesNotMatch(await text(page), /Dream/i);
        await ctx.close();
      } finally {
        psql(`update public.platform_flags set enabled = false where key = 'commerce_live';
              update public.payment_accounts set mode = 'test' where business_id = '${BIZ}';
              delete from public.store_invoicing where store_id = '${FOLLOWME_STORE}';
              update public.stores set email = '${email.replace(/'/g, "''")}' where id = '${FOLLOWME_STORE}';`);
      }
    });

    await step('2.128 — a store confirmed for real selling: an order begun on the test terminal is still checked there; an unverified production terminal — "live_not_ready", never a quiet test', async () => {
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', OWNER = 'aaaaaaaa-0000-4000-8000-0000000000f1';
      const email = psql(`select coalesce(email, '') from public.stores where id = '${FOLLOWME_STORE}'`);
      psql(`update public.stores set email = 'owner-copy@followme.test' where id = '${FOLLOWME_STORE}';
            insert into public.store_invoicing (store_id, business_id, invoice_external, external_set_at) values ('${FOLLOWME_STORE}', '${BIZ}', true, now());`);
      try {
        const { ctx, page } = await phone();
        await page.goto(url('followme.test', '/products/tote-bag'));
        assert.equal((await setCart(page, S_BLACK, 1)).ok, true);
        await payPage(page);                                  // a test order, on the test terminal (the store is not confirmed yet)
        const [id] = lastOrder();
        // meanwhile the platform opens the store and its owner confirms — its production terminal not checked yet
        psql(`insert into public.commerce_live_stores (store_id, note) values ('${FOLLOWME_STORE}', 'e2e');
              insert into public.payment_accounts_live (business_id, provider, sealed, page_uid, hint) values ('${BIZ}', 'payplus', 'v1.not-a-real-key', 'live-page', 'live');
              update public.store_invoicing set live_confirmed_at = now(), live_confirmed_by = '${OWNER}', live_ack = public.store_live_ack_text() where store_id = '${FOLLOWME_STORE}';`);
        await page.getByRole('button', { name: 'אישור התשלום' }).click();
        await page.waitForURL(/\/checkout\/return\?o=/);
        await page.getByRole('heading', { level: 1, name: 'ההזמנה התקבלה' }).waitFor();
        assert.match(await text(page), /זו הזמנת בדיקה: לא חויב כסף/);
        assert.equal(psql(`select payment_status || ':' || is_test || ':' || invoice_external || ':' || live_account from public.orders where id = '${id}'`), 'test_paid:true:false:false',
          'asked on the terminal it was made on (sf_order_account) — the test one');
        assert.equal(psql(`select count(*) from public.email_outbox where order_id = '${id}' and kind = 'order_owner_copy'`), '0', 'a test order by a visitor (not the preview): no copy to the business\'s inbox — only a preview order sends one');
        // a new order now: the production terminal is not checked ("בדיקת חיבור") — refused, in Hebrew; nothing held
        const orders = psql(`select count(*) from public.orders where store_id = '${FOLLOWME_STORE}'`);
        assert.equal((await setCart(page, S_BLACK, 1)).ok, true);
        // a confirmed store never tells the shopper "לא יחויב כסף" (sf_cart_view_at) — before the charge that would be a lie
        await page.goto(url('followme.test', '/cart'));
        await page.getByRole('heading', { level: 1 }).waitFor();
        assert.doesNotMatch(await text(page), /חנות בבדיקה|לא יחויב כסף/, 'the cart of a confirmed store');
        psql(`update public.payment_accounts_live set verified_at = now() where business_id = '${BIZ}';`);
        await page.goto(url('followme.test', '/checkout'));
        await page.getByLabel('שם מלא').waitFor();
        assert.doesNotMatch(await text(page), /חנות בבדיקה|לא יחויב כסף/, 'the checkout of a confirmed, open store');
        psql(`update public.payment_accounts_live set verified_at = null where business_id = '${BIZ}';`);
        await page.goto(url('followme.test', '/checkout'));
        await page.getByLabel('שם מלא').fill('דנה כהן');
        await page.getByLabel('טלפון').fill('050-0000001');
        await page.getByLabel('אימייל').fill('dana@example.test');
        await page.getByRole('radio', { name: /איסוף עצמי/ }).check();
        await page.getByRole('checkbox', { name: /קראתי ואני מאשר/ }).check();
        await page.getByRole('button', { name: /לתשלום מאובטח/ }).click();
        await page.getByRole('alert').filter({ hasText: CHECKOUT_ERRORS.live_not_ready }).waitFor();
        assert.equal(psql(`select count(*) from public.orders where store_id = '${FOLLOWME_STORE}'`), orders, 'no order');
        assert.doesNotMatch(CHECKOUT_ERRORS.live_not_ready, /dream|live_not_ready/i);
        await page.screenshot({ path: path.join(SHOTS, 'checkout-live-not-ready-390.png'), fullPage: true });
        await ctx.close();
      } finally {
        psql(`delete from public.commerce_live_stores where store_id = '${FOLLOWME_STORE}';
              delete from public.payment_accounts_live where business_id = '${BIZ}';
              update public.store_invoicing set live_confirmed_at = null, live_confirmed_by = null, live_ack = '' where store_id = '${FOLLOWME_STORE}';
              delete from public.store_invoicing where store_id = '${FOLLOWME_STORE}';
              update public.stores set email = '${email.replace(/'/g, "''")}' where id = '${FOLLOWME_STORE}';`);
      }
    });

    await step('payment links (2.88): a page for the dashboard only, the notice signed and once — THE SAME WEBHOOK TWICE PAYS ONCE —, a decline, the cron, "בדיקת חיבור", a real one', async () => {
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', OWNER = 'aaaaaaaa-0000-4000-8000-0000000000f1';
      const INV = 'aaaaaaaa-0000-4000-8000-0000000d0c05';
      const DASH = `http://127.0.0.1:${DASH_PORT}`;
      // an open tax invoice of FollowMe (a fixture: the document's own checks are the SQL tests'), and its terminal checked
      psql(`set session_replication_role = replica;
            insert into public.documents (id, user_id, business_id, doc_type, doc_number, doc_date, before_discount, after_discount, vat_amount, total, vat_rate, customer_name,
              customer_phone, customer_email, lines, payments)
            values ('${INV}', '${OWNER}', '${BIZ}', 305, 9, current_date, 100, 100, 18, 118, 18, 'דנה כהן', '0501234567', 'dana@example.com',
              '[{"name": "הדפסה על שקיות", "qty": 1, "totalExVat": 100}]', '[]');
            set session_replication_role = origin;
            update public.payment_accounts set verified_at = now() where business_id = '${BIZ}';`);
      const link = (amount: number) => psql(`select public.paylink_create('${BIZ}', '${OWNER}', 'document', '${INV}', ${amount}, 7, '${DASH}', 'link')->>'id'`);
      const ask = (body: unknown, secret = COMMERCE) => rawPost('platform.test', '/api/paylink', JSON.stringify(body), { 'x-commerce-secret': secret });
      const status = (id: string) => psql(`select status || ':' || is_test || ':' || receipt_status from public.payment_requests where id = '${id}'`);
      const sign = (b: string) => createHmac('sha256', MOCK_KEYS.secret_key).update(b).digest('base64');
      const notice = (id: string, pageId: string, extra: Record<string, unknown> = {}) =>
        JSON.stringify({ transaction: { payment_page_request_uid: pageId, more_info: id, status_code: '000', ...extra } });

      // 1. only the dashboard's server asks for a page (the shared secret); the page is the link's: its amount, its label
      const a = link(30);
      assert.equal((await ask({ action: 'page', request: a, returnUrl: `${DASH}/pay/x` }, 'wrong-secret-0123456789')).status, 401);
      assert.equal((await ask({ action: 'page', request: a, returnUrl: 'javascript:alert(1)' })).status, 400);
      const p1 = JSON.parse((await ask({ action: 'page', request: a, returnUrl: `${DASH}/pay/ref-a` })).body);
      assert.equal(p1.ok, true);
      assert.match(p1.url, /\/pay-mock\/mp_/);
      const p2 = JSON.parse((await ask({ action: 'page', request: a, returnUrl: `${DASH}/pay/ref-a` })).body);
      assert.equal(p2.url, p1.url, 'an open page of the last minutes is given again');
      const pageA = psql(`select pages->0->>'page' from public.payment_requests where id = '${a}'`);
      const { ctx, page } = await phone();
      await page.goto(p1.url);
      await page.getByRole('heading', { level: 1, name: 'תשלום לבדיקה' }).waitFor();
      assert.match(await text(page), /חשבונית מס מס׳ 9 — /);
      assert.match(await text(page), /30/);
      await page.screenshot({ path: path.join(SHOTS, 'paylink-mock-390.png'), fullPage: true });
      await ctx.close();
      // 2. the notice: forged → refused; signed but not paid yet → nothing; paid → once, however many copies
      const forged = notice(a, pageA);
      assert.equal((await rawPost('platform.test', '/api/paylink/mock/webhook', forged, { hash: 'AAAA', 'user-agent': 'PayPlus' })).status, 401);
      const early = notice(a, pageA, { n: 1 });
      assert.equal((await rawPost('platform.test', '/api/paylink/mock/webhook', early, { hash: sign(early), 'user-agent': 'PayPlus' })).status, 200);
      assert.equal(status(a), 'sent:true:none', 'the provider says not paid yet: nothing changes');
      assert.equal((await rawPost('platform.test', `/api/pay-mock/${pageA}?a=approve`, '')).status, 303);
      const paid = notice(a, pageA, { n: 2 });
      for (let i = 0; i < 2; i++) {
        assert.equal((await rawPost('followme.test', '/api/paylink/mock/webhook', paid, { hash: sign(paid), 'user-agent': 'PayPlus' })).status, 200, 'on any host');
      }
      assert.equal(status(a), 'paid:true:none', 'paid (test): no receipt');
      assert.equal(psql(`select count(*) from public.finance_audit_log where entity_id = '${a}' and action = 'paylink.test_paid'`), '1', 'THE SAME WEBHOOK TWICE: paid once');
      assert.equal(psql(`select count(*) from public.payment_events where request_id = '${a}' and kind = 'callback'`), '3', 'forged, early, paid — each logged once');
      assert.equal(psql(`select count(*) from public.payments where applies_to = '${INV}'`), '0', 'a test payment: nothing in the ledger');
      for (let i = 0; i < 50 && !paylinksTold.includes(a); i++) await new Promise((r) => setTimeout(r, 100));
      assert.equal(paylinksTold.filter((x) => x === a).length, 1, 'the dashboard was told once (the owner\'s alert)');
      assert.equal(JSON.parse((await ask({ action: 'page', request: a, returnUrl: `${DASH}/pay/ref-a` })).body).error, 'paid', 'a paid link opens no page');
      // 3. declined → failed (never paid); the customer tries again with the same link
      const b = link(20);
      const pb = JSON.parse((await ask({ action: 'page', request: b, returnUrl: `${DASH}/pay/ref-b` })).body);
      const pageB = pb.url.split('/pay-mock/')[1];
      assert.equal((await rawPost('platform.test', `/api/pay-mock/${pageB}?a=decline`, '')).status, 303);
      const declined = notice(b, pageB, { status_code: '001' });
      assert.equal((await rawPost('platform.test', '/api/paylink/mock/webhook', declined, { hash: sign(declined), 'user-agent': 'PayPlus' })).status, 200);
      assert.equal(status(b), 'failed:true:none', 'a failed payment shows as failed');
      const again = JSON.parse((await ask({ action: 'page', request: b, returnUrl: `${DASH}/pay/ref-b` })).body);
      assert.equal(again.ok, true); assert.notEqual(again.url, pb.url, 'a new page');
      assert.equal(status(b), 'sent:true:none', 'open again');
      // 4. nobody came back and no notice arrived: the cron asks the provider (also about a link)
      const pageB2 = again.url.split('/pay-mock/')[1];
      assert.equal((await rawPost('platform.test', `/api/pay-mock/${pageB2}?a=approve`, '')).status, 303);
      psql(`update public.payment_requests set pages = jsonb_set(pages, '{1,at}', to_jsonb(now() - interval '11 minutes')) where id = '${b}'`);
      const cron = await rawPost('platform.test', '/api/cron/payments', '{}', { 'x-cron-secret': CRON });
      assert.equal(cron.status, 200);
      assert.ok(JSON.parse(cron.body).links.asked >= 1);
      assert.equal(status(b), 'paid:true:none');
      // 5. back on the dashboard's page: it asks the storefront to confirm (nothing open: the status as it is)
      assert.equal(JSON.parse((await ask({ action: 'confirm', request: b })).body).status, 'paid');
      // 6. "בדיקת חיבור": a page with the terminal's keys → verified
      psql(`update public.payment_accounts set verified_at = null where business_id = '${BIZ}'`);
      assert.deepEqual(JSON.parse((await ask({ action: 'check', business: BIZ })).body), { ok: true });
      assert.equal(psql(`select verified_at is not null from public.payment_accounts where business_id = '${BIZ}'`), 't');
      // 7. a real link (the platform's switch of links on, a live terminal — here only): paid → the receipt waits for the dashboard
      psql(`update public.platform_flags set enabled = true where key = 'payment_links_live';
            update public.payment_accounts set mode = 'live' where business_id = '${BIZ}';
            update public.payment_accounts set verified_at = now() where business_id = '${BIZ}';`);
      try {
        const c = link(50);
        const pc = JSON.parse((await ask({ action: 'page', request: c, returnUrl: `${DASH}/pay/ref-c` })).body);
        const pageC = pc.url.split('/pay-mock/')[1];
        assert.equal((await rawPost('platform.test', `/api/pay-mock/${pageC}?a=approve`, '')).status, 303);
        const real = notice(c, pageC);
        for (let i = 0; i < 2; i++) await rawPost('platform.test', '/api/paylink/mock/webhook', real, { hash: sign(real), 'user-agent': 'PayPlus' });
        assert.equal(status(c), 'paid:false:pending', 'a real payment: its receipt is the dashboard\'s to issue, now');
        for (let i = 0; i < 50 && !paylinksTold.includes(c); i++) await new Promise((r) => setTimeout(r, 100));
        assert.equal(paylinksTold.filter((x) => x === c).length, 1, 'told once — the receipt is issued once');
        assert.equal(psql(`select count(*) from public.finance_audit_log where entity_id = '${c}' and action = 'paylink.paid'`), '1');
      } finally {
        psql(`update public.platform_flags set enabled = false where key = 'payment_links_live';
              update public.payment_accounts set mode = 'test' where business_id = '${BIZ}';`);
      }
    });

    await step('every store\'s own address: <slug>.stores.test — routing, isolation, and a 308 to its own domain once that works', async () => {
      assert.equal(psql(`select string_agg(slug, ',' order by slug) from public.stores`), LANGS ? 'draft,followme,langs,shoes' : 'draft,followme,shoes', 'made from the businesses\' names');
      // FollowMe's own domain works (followme.test is active): the subdomain redirects there, with the path, permanently
      const moved = await raw('followme.stores.test', '/products/tote-bag?variant=x');
      assert.equal(moved.status, 308);
      assert.equal(moved.headers.location, 'https://followme.test/products/tote-bag?variant=x');
      // before its own domain works, the subdomain is the store's address: served, canonical to itself, open to crawlers
      psql(`update public.store_domains set status = 'pending' where domain in ('followme.test', 'www.followme.test')`);
      try {
        const home = await raw('followme.stores.test', '/');
        assert.equal(home.status, 200);
        assert.match(home.body, /FollowMe Collection/);
        assert.match(home.body, new RegExp(`<link rel="canonical" href="http://followme\\.stores\\.test:${PORT}"`));
        assert.doesNotMatch(home.body, /noindex/);
        assert.match((await raw('followme.stores.test', '/robots.txt')).body, /Allow: \/\n/);
        assert.equal(psql(`select subdomain_seen_at is not null from public.stores where slug = 'followme'`), 't', 'served: a working address');
      } finally {
        psql(`update public.store_domains set status = 'active' where domain in ('followme.test', 'www.followme.test')`);
      }
      // each address its own store; an unknown one, the root and www are nobody's
      const shoes = await raw('shoes.stores.test', '/');
      assert.equal(shoes.status, 308, 'Shoes has its own working domain too');
      assert.equal(shoes.headers.location, 'https://shoes.test/');
      assert.equal((await raw('nobody.stores.test', '/')).status, 404);
      assert.doesNotMatch((await raw('nobody.stores.test', '/')).body, /FollowMe|Shoes/);
      assert.equal((await raw('stores.test', '/')).status, 404);
      assert.equal((await raw('www.stores.test', '/')).status, 404);
      assert.equal((await raw('a.b.stores.test', '/')).status, 404);
    });

    await step('a password: "בקרוב" for everyone, the store for whoever has the link and the password — never indexed', async () => {
      // the draft's own domain was served earlier (so its subdomain would redirect there): here, before it works
      const draftDomains = psql(`select string_agg(domain || '=' || status, ',') from public.store_domains where store_id = '${DRAFT_STORE}'`);
      psql(`update public.store_domains set status = 'pending' where store_id = '${DRAFT_STORE}'`);
      await refreshAll();
      try {
      const password = psql(`select storefront_password from public.stores where id = '${DRAFT_STORE}'`);
      assert.match(password, /^[0-9a-z]{10}$/, 'a new store gets a password');
      const soon = await raw('draft.stores.test', '/');
      assert.equal(soon.status, 200);
      assert.match(soon.body, /בקרוב/);
      assert.match(soon.body, /noindex/);
      assert.doesNotMatch(soon.body, /מוצר טיוטה/);
      assert.match((await raw('draft.stores.test', '/robots.txt')).body, /Disallow: \/\n/);
      assert.equal((await raw('draft.stores.test', '/sitemap.xml')).status, 404);
      const { ctx, page } = await phone();
      await page.goto(url('draft.stores.test', '/collections/all'));
      await page.getByRole('heading', { level: 1, name: 'בקרוב' }).waitFor();
      await page.getByLabel('יש לכם סיסמה? כניסה לאתר').fill('wrong-password');
      await page.getByRole('button', { name: 'כניסה' }).click();
      await page.getByRole('alert').filter({ hasText: 'הסיסמה לא נכונה.' }).waitFor();
      await page.getByLabel('יש לכם סיסמה? כניסה לאתר').fill(password);
      await page.getByRole('button', { name: 'כניסה' }).click();
      await page.getByRole('status').filter({ hasText: 'נכנסתם עם סיסמה' }).waitFor();
      assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['מוצר טיוטה'], 'the draft opens behind the password');
      assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex, nofollow', 'and is still not indexed');
      assert.equal(await page.getByRole('status').filter({ hasText: 'תצוגה מקדימה' }).count(), 0, 'not the owner\'s preview');
      const cookie = (await ctx.cookies()).find((c: any) => c.name === 'sf_access');
      assert.ok(cookie && cookie.httpOnly && cookie.domain.includes('draft.stores.test'), 'an httpOnly cookie of this address only');
      await page.screenshot({ path: path.join(SHOTS, 'password-unlocked-390.png'), fullPage: true });
      // the cookie of one store opens no other, even with its value copied
      const other = await raw('shoes.test', '/', { cookie: `sf_access=${cookie.value}` });
      assert.equal(other.status, 200);
      // a new password signs everyone out
      psql(`update public.stores set storefront_password = 'brand-new-1' where id = '${DRAFT_STORE}'`);
      await refreshAll();
      await page.reload();
      await page.getByRole('heading', { level: 1, name: 'בקרוב' }).waitFor();
      // ten wrong tries, then a pause (the database counts)
      let limited = 0;
      for (let i = 0; i < 12; i++) {
        const r = await rawPost('draft.stores.test', '/api/unlock', JSON.stringify({ password: 'nope' }), { origin: `http://draft.stores.test:${PORT}` });
        if (r.status === 429) limited++;
      }
      assert.ok(limited >= 1, 'too many tries are refused');
      await ctx.close();
      // no password: closed to everyone (the owner's preview link still opens it — the step of "בקרוב" above)
      psql(`update public.stores set storefront_password = '' where id = '${DRAFT_STORE}'`);
      await refreshAll();
      const closed = await raw('draft.stores.test', '/');
      assert.match(closed.body, /בקרוב/);
      assert.doesNotMatch(closed.body, /יש לכם סיסמה/);
      psql(`update public.stores set storefront_password = 'brand-new-1' where id = '${DRAFT_STORE}'`);
      await refreshAll();
      // a published store its owner locked: "בקרוב" and noindex at its own domain too, until the password
      psql(`update public.stores set password_lock = true where slug = 'shoes'`);
      await refreshAll();
      try {
        const locked = await raw('shoes.test', '/');
        assert.match(locked.body, /בקרוב/);
        assert.match(locked.body, /noindex/);
        assert.match((await raw('shoes.test', '/robots.txt')).body, /Disallow: \/\n/);
      } finally {
        psql(`update public.stores set password_lock = false where slug = 'shoes'`);
        await refreshAll();
      }
      assert.doesNotMatch((await raw('shoes.test', '/')).body, /noindex/, 'unlocked: open again');
      } finally {
        for (const x of (draftDomains || '').split(',').filter(Boolean)) {
          const [d, st] = x.split('=');
          psql(`update public.store_domains set status = '${st}' where domain = '${d}'`);
          await refreshAll();
        }
      }
    });

    await step('no domain at all: the storefront\'s own address + /s/<slug> opens the store (password before publishing, 308 once its domain works)', async () => {
      // the draft (its own domain not working): "בקרוב" with the password, then the store — noindex, robots closed
      psql(`update public.store_domains set status = 'pending' where store_id = '${DRAFT_STORE}'`);
      await refreshAll();
      psql(`update public.stores set storefront_password = 'platform-pass' where id = '${DRAFT_STORE}'`);
      await refreshAll();
      psql(`delete from public.rate_limits where key like 'unlock:%'`);   // the step above used up this visitor's tries
      try {
        const { ctx, page } = await phone();
        await page.goto(url('platform.test', '/s/draft'));
        assert.equal(new URL(page.url()).pathname, '/', 'the address chose the store, every link stays plain');
        await page.getByRole('heading', { level: 1, name: 'בקרוב' }).waitFor();
        await page.getByLabel('יש לכם סיסמה? כניסה לאתר').fill('platform-pass');
        await page.getByRole('button', { name: 'כניסה' }).click();
        await page.getByRole('status').filter({ hasText: 'נכנסתם עם סיסמה' }).waitFor();
        await page.goto(url('platform.test', '/collections/all'));
        assert.deepEqual(await page.locator('.grid .card-name').allInnerTexts(), ['מוצר טיוטה']);
        assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex, nofollow');
        assert.match(await page.evaluate(() => fetch('/robots.txt').then((r) => r.text())), /Disallow: \/\n/);
        await page.screenshot({ path: path.join(SHOTS, 'platform-address-390.png'), fullPage: true });
        // another /s/… switches the store; FollowMe's own domain works → it goes there (308)
        const moved = await raw('platform.test', '/', { cookie: 'sf_store=followme' });
        assert.equal(moved.status, 308);
        assert.equal(moved.headers.location, 'https://followme.test/');
        await ctx.close();
      } finally {
        psql(`update public.store_domains set status = 'active' where store_id = '${DRAFT_STORE}'`);
        await refreshAll();
      }
      // only the storefront's own address; an unknown address or a store's domain: 404
      assert.equal((await raw('platform.test', '/s/nobody-here')).status, 404);
      assert.equal((await raw('followme.test', '/s/draft')).status, 404);
      assert.equal((await raw('platform.test', '/s/ab')).status, 404);
    });

    // 2.104: the accessibility menu of every site — a button at the bottom left, one Tab after "דלגו לתוכן"; its panel by keyboard
    // (Esc closes it and gives the focus back); each choice on <html>, kept in this browser and on the next page before it paints;
    // "איפוס הכול"; above the cookie banner; off when the owner turns it off (5600); never in the dashboard's editor
    await step('2.104 — the accessibility menu: the button, the panel by keyboard, every choice kept from page to page, reset, the cookie banner, off when the owner turns it off', async () => {
      const { ctx, page } = await phone(375);
      await ctx.addInitScript('window.__name = (f) => f');   // tsx names the functions it hands the page with a helper of its own
      await page.goto(url('followme.test', '/'));
      const fab = page.getByRole('button', { name: 'תפריט נגישות' });
      await fab.waitFor();
      const box = (await fab.boundingBox())!;
      assert.ok(box.width >= 44 && box.height >= 44, `44px at least: ${box.width}x${box.height}`);
      assert.ok(box.x < 40, `at the left: x=${box.x}`);
      // the cookie banner is open (a first visit): the button sits above it, not on its buttons
      const banner = (await page.locator('.consent').boundingBox())!;
      assert.ok(box.y + box.height <= banner.y, `above the cookie banner: ${box.y + box.height} > ${banner.y}`);
      await page.getByRole('button', { name: 'דחייה' }).click();
      await page.waitForFunction(() => !document.documentElement.classList.contains('a11y-lift'));
      const down = (await fab.boundingBox())!;
      assert.ok(down.y > box.y, 'back at the bottom once the banner is gone');
      await page.screenshot({ path: path.join(SHOTS, 'a11y-button-375.png') });

      // the keyboard: "דלגו לתוכן", then the button; Enter opens the panel with the focus in it, Esc closes it and gives it back
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'דלגו לתוכן');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-controls')?.endsWith('-panel')), true, 'the second Tab: the accessibility button');
      assert.equal(await fab.getAttribute('aria-expanded'), 'false');
      await page.keyboard.press('Enter');
      const panel = page.getByRole('dialog', { name: 'נגישות' });
      await panel.waitFor();
      assert.equal(await fab.getAttribute('aria-expanded'), 'true');
      assert.equal(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.type), 'radio', 'the focus moved into the panel (the text size)');
      await page.screenshot({ path: path.join(SHOTS, 'a11y-panel-375.png') });
      await page.keyboard.press('Escape');
      await panel.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-expanded')), 'false', 'Esc: the focus is back on the button');

      // every choice: on <html> at once, kept in this browser
      await fab.click();
      await panel.getByRole('radio', { name: 'גדול מאוד' }).check();
      for (const name of ['ניגודיות גבוהה', 'הדגשת קישורים', 'פונט קריא', 'עצירת אנימציות', 'ריווח שורות מוגדל']) await panel.getByRole('checkbox', { name }).check();
      const want = ['a11y-contrast', 'a11y-font', 'a11y-links', 'a11y-spacing', 'a11y-still', 'a11y-text-3'];
      const classes = () => page.evaluate(() => [...document.documentElement.classList].filter((c) => c.startsWith('a11y-') && c !== 'a11y-lift').sort());
      assert.deepEqual(await classes(), want);
      assert.deepEqual(JSON.parse((await page.evaluate(() => localStorage.getItem('sf-a11y')))!),
        { text: 3, contrast: true, links: true, font: true, still: true, spacing: true });
      const look = await page.evaluate(() => {
        const css = (e: Element | null) => getComputedStyle(e!);
        const a = document.querySelector('footer a');
        const p = document.querySelector('main p');
        return { root: css(document.documentElement).fontSize, bg: css(document.body).backgroundColor, link: css(a).color, line: css(a).textDecorationLine,
          font: css(document.body).fontFamily, still: [...document.querySelectorAll('body *')].every((e) => css(e).animationName === 'none'),
          lh: parseFloat(css(p).lineHeight) / parseFloat(css(p).fontSize) };
      });
      assert.equal(look.root, '24px', 'the text: 150%');
      assert.equal(look.bg, 'rgb(0, 0, 0)', 'high contrast: black');
      assert.equal(look.link, 'rgb(255, 225, 77)', 'high contrast: the links yellow');
      assert.match(look.line, /underline/, 'links marked');
      assert.match(look.font, /^Arial/, 'a readable font');
      assert.ok(look.still, 'no animation anywhere');
      assert.ok(Math.abs(look.lh - 1.9) < 0.02, `more space between lines: ${look.lh}`);
      await page.screenshot({ path: path.join(SHOTS, 'a11y-all-on-375.png') });
      // a click outside closes the panel (on the page's title — nothing there to follow)
      await page.locator('main h1, main h2').first().click();
      await panel.waitFor({ state: 'hidden' });

      // the next page: the choices are there before it paints (the boot script in <head>, with the page's nonce)
      const html = await raw('followme.test', '/collections/all');
      assert.match(html.body, /<script nonce="[^"]+">\(function\(\)\{try\{var p=JSON\.parse\(localStorage\.getItem\("sf-a11y"\)/);
      await page.goto(url('followme.test', '/collections/all'), { waitUntil: 'domcontentloaded' });
      assert.deepEqual(await classes(), want, 'on the next page at once');
      await fab.click();
      assert.ok(await panel.getByRole('checkbox', { name: 'ניגודיות גבוהה' }).isChecked(), 'the panel shows what is chosen');
      assert.ok(await panel.getByRole('radio', { name: 'גדול מאוד' }).isChecked());
      await page.keyboard.press('Escape');
      // the largest text on the smallest phone: nothing sideways
      for (const p of ['/', '/products/tote-bag', '/collections/all', '/policies/returns', '/cart', '/policies/accessibility']) {
        await page.goto(url('followme.test', p));
        const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
        assert.ok(sw <= iw, `${p} at 375 with the largest text: ${sw} > ${iw}`);
      }
      await page.goto(url('followme.test', '/products/tote-bag'));
      await page.screenshot({ path: path.join(SHOTS, 'a11y-product-large-375.png'), fullPage: true });

      // "איפוס הכול": nothing on <html>, nothing kept, and a screen reader is told
      await fab.click();
      await panel.getByRole('button', { name: 'איפוס הכול' }).click();
      assert.deepEqual(await classes(), []);
      assert.equal(await page.evaluate(() => localStorage.getItem('sf-a11y')), null);
      await panel.getByRole('status').getByText('כל הבחירות בוטלו — האתר חזר לרגיל.').waitFor();
      assert.equal(await panel.getByRole('button', { name: 'איפוס הכול' }).isDisabled(), true);
      assert.equal(await panel.getByRole('link', { name: 'הצהרת נגישות' }).getAttribute('href'), '/policies/accessibility');
      await ctx.close();

      // never in the dashboard's editor; a shopper's page has it
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const edit = await raw('followme.test', `/?edit=${encodeURIComponent(token)}`);
      assert.doesNotMatch(edit.body, /a11y-fab|sf-a11y/, 'not in the editor');
      assert.match((await raw('followme.test', '/')).body, /a11y-fab/);

      // the owner turns it off (5600): no button, no boot script — and a choice kept earlier is not applied either
      psql(`update public.stores set a11y_widget = false where id = '${FOLLOWME_STORE}'`);
      await refreshAll();
      try {
        const off = await raw('followme.test', '/');
        assert.doesNotMatch(off.body, /a11y-fab|sf-a11y/);
        const o = await phone();
        await o.ctx.addInitScript(() => localStorage.setItem('sf-a11y', '{"text":3,"contrast":true}'));
        await o.page.goto(url('followme.test', '/'));
        assert.equal(await o.page.locator('.a11y-fab').count(), 0);
        assert.equal(await o.page.evaluate(() => document.documentElement.className.includes('a11y-')), false);
        await o.ctx.close();
      } finally {
        psql(`update public.stores set a11y_widget = true where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
      }
    });

    // 2.104: the statement — "נגישות" at the bottom of every page; the business's own when published, else the automatic one
    // (the store's name, the menu as it is, its contact — no claim); in the sitemap either way
    await step('2.104 — the accessibility statement: "נגישות" in every footer; the business\'s own, else the automatic one — its name, the menu, its contact, no claim', async () => {
      const { ctx, page } = await phone();
      await ctx.addCookies([{ name: 'sf_consent', value: 'none', domain: 'followme.test', path: '/' }]);
      for (const p of ['/', '/products/tote-bag', '/collections/all', '/pages/about']) {
        await page.goto(url('followme.test', p));
        assert.equal(await page.locator('footer').getByRole('link', { name: 'נגישות', exact: true }).getAttribute('href'), '/policies/accessibility', p);
        assert.equal(await page.locator('footer').getByRole('link', { name: 'הצהרת נגישות' }).count(), 0, `${p}: once, as "נגישות"`);
      }
      // the business's own (the seed publishes one)
      await page.goto(url('followme.test', '/policies/accessibility'));
      await page.getByText('פנו אלינו בכל בעיה של נגישות.').waitFor();
      // not published: the automatic statement
      psql(`update public.store_pages set published = false where store_id = '${FOLLOWME_STORE}' and policy = 'accessibility'`);
      await refreshAll();
      try {
        const r = await raw('followme.test', '/policies/accessibility');
        assert.equal(r.status, 200);
        await page.goto(url('followme.test', '/policies/accessibility'));
        await page.getByRole('heading', { level: 1, name: 'הצהרת נגישות' }).waitFor();
        const body = await text(page);
        const name = psql(`select name from public.stores where id = '${FOLLOWME_STORE}'`);
        assert.ok(body.includes(`ב-${name} אנחנו רוצים שכל אחד ואחת יוכלו להשתמש באתר`), 'the store\'s name');
        for (const o of ['הגדלת טקסט (שלוש רמות)', 'ניגודיות גבוהה', 'הדגשת קישורים', 'פונט קריא', 'עצירת אנימציות', 'ריווח שורות מוגדל']) assert.ok(body.includes(o), o);
        assert.match(body, /עודכן: 17\.10\.2026/);
        const phoneNo = psql(`select phone from public.stores where id = '${FOLLOWME_STORE}'`);
        if (phoneNo) assert.ok(body.includes(phoneNo), 'its phone');
        for (const claim of ['האתר נגיש', 'עומד בתקן', 'מונגש', '5568']) assert.ok(!body.includes(claim), claim);
        assert.match((await raw('followme.test', '/sitemap.xml')).body, /\/policies\/accessibility<\/loc>/, 'in the sitemap');
        await page.screenshot({ path: path.join(SHOTS, 'a11y-statement-390.png'), fullPage: true });
      } finally {
        psql(`update public.store_pages set published = true where store_id = '${FOLLOWME_STORE}' and policy = 'accessibility'`);
        await refreshAll();
      }
      await ctx.close();
    });

    // 2.104: axe (the engine of Lighthouse's accessibility audit) on the main pages — every kit's home, a product, a product sold by
    // a quote with its form open, a collection, a page, the policies, the statement, search, the cart and checkout, "ביטול עסקה",
    // a page that is not there, and the accessibility menu open — on a phone and a computer. WCAG 2.2 A/AA rules decide;
    // best practices are reported only. The report: tests/e2e/shots/a11y-report.json and .md (A11Y_REPORT=only skips the asserts).
    await step('2.104 — axe on the main pages of every kit, phone and computer: no WCAG A/AA violation', async () => {
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', ITEM = 'aaaaaaaa-0000-4000-8000-000000000198';
      // 2.126: with price tiers — their table is checked too
      psql(`insert into public.catalog_items (id, user_id, business_id, name, price, kind, slug, publish_online, active, sku, description, quote_mode, quote_from, quote_currency, quote_min_qty, quote_tiers)
            values ('${ITEM}', 'aaaaaaaa-0000-4000-8000-0000000000f1', '${BIZ}', 'שקית נייר – דגם 077', 0, 'product', 'bag-077', true, true, 'bag-077', 'נייר ממוחזר.', true, 3.5, 'USD', 500,
                    '[{"min": 1000, "price": 2.9}, {"min": 5000, "price": 2.5}]')`);
      await refreshAll();
      type Hit = { page: string; rule: string; impact: string; help: string; tags: string[]; nodes: { target: string; html: string; summary: string }[] };
      const hits: Hit[] = [];
      const seen: string[] = [];
      const audit = async (page: any, label: string) => {
        await page.waitForLoadState('networkidle');
        if (!(await page.evaluate(() => Boolean((window as any).axe)))) await page.evaluate(AXE);
        const r = await page.evaluate(async () => {
          const res = await (window as any).axe.run(document, { resultTypes: ['violations'],
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa', 'best-practice'] } });
          return res.violations.map((v: any) => ({ rule: v.id, impact: v.impact ?? '', help: v.help, tags: v.tags,
            nodes: v.nodes.slice(0, 6).map((n: any) => ({ target: String(n.target.join(' ')), html: String(n.html).slice(0, 220), summary: String(n.failureSummary ?? '').slice(0, 300) })) }));
        });
        seen.push(label);
        for (const v of r) hits.push({ page: label, ...v });
      };
      const token = makePreviewToken(FOLLOWME_STORE, SECRET, Date.now() / 1000 + 3600);
      const kits = readdirSync(path.resolve(ROOT, '../dream-promotion/kits')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
      try {
        for (const [device, width] of [['phone', 390], ['computer', 1280]] as const) {
          const ctx = await browser.newContext(device === 'phone'
            ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, locale: 'he-IL' }
            : { viewport: { width, height: 860 }, locale: 'he-IL' });
          await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
          const page = await ctx.newPage();
          // the store on the air, as a shopper sees it (the cookie banner answered first — it is checked on its own below)
          await page.goto(url('followme.test', '/'));
          await audit(page, `followme home + cookie banner (${device})`);
          await page.getByRole('button', { name: 'דחייה' }).click();
          for (const [name, p] of [['home', '/'], ['product', '/products/tote-bag'], ['collection', '/collections/all'], ['page', '/pages/about'], ['rich page (2.129)', '/pages/laser'],
            ['returns policy', '/policies/returns'], ['statement', '/policies/accessibility'], ['search', `/search?q=${encodeURIComponent('שקית')}`],
            ['cancel', '/cancel'], ['not found', '/products/nope'], ['empty cart', '/cart']] as const) {
            await page.goto(url('followme.test', p));
            await audit(page, `followme ${name} (${device})`);
          }
          await page.goto(url('followme.test', '/products/bag-077'));
          await page.locator('.buy-quote').getByRole('button', { name: 'בקשת הצעת מחיר' }).click();
          await page.locator('form.lead-form').waitFor();
          await audit(page, `followme quote product + its form (${device})`);
          await page.goto(url('followme.test', '/products/tote-bag'));
          await page.getByRole('button', { name: 'S', exact: true }).click();
          await page.getByRole('button', { name: 'שחור', exact: true }).click();
          await page.getByRole('button', { name: 'הוספה לסל' }).click();
          await page.getByRole('status').filter({ hasText: 'נוסף לסל' }).waitFor();
          await page.goto(url('followme.test', '/cart'));
          await audit(page, `followme cart (${device})`);
          await page.goto(url('followme.test', '/checkout'));
          await audit(page, `followme checkout (${device})`);
          await page.goto(url('followme.test', '/'));
          await page.getByRole('button', { name: 'תפריט נגישות' }).click();
          await page.getByRole('dialog', { name: 'נגישות' }).waitFor();
          await audit(page, `followme accessibility menu open (${device})`);
          if (device === 'phone') {
            await page.keyboard.press('Escape');
            await page.locator('summary[aria-label="פתיחת התפריט"]').click();
            await audit(page, `followme the menu open (${device})`);
          }
          // every kit, in full (the owner's preview of a kit — its own texts, sections and colours)
          await page.goto(url('followme.test', `/?preview=${encodeURIComponent(token)}`));
          for (const kit of kits) {
            await page.goto(url('followme.test', `/?kit=${kit}&kitmode=full`));
            await page.locator('.preview-bar').waitFor();
            await audit(page, `kit ${kit} home (${device})`);
          }
          await ctx.close();
        }
      } finally {
        psql(`delete from public.catalog_items where id = '${ITEM}'`);
        await refreshAll();
      }
      const wcag = (h: Hit) => h.tags.some((t) => /^wcag\d+a+$/.test(t));
      const rules = new Map<string, { impact: string; help: string; wcag: boolean; pages: string[]; nodes: Hit['nodes'] }>();
      for (const h of hits) {
        const r = rules.get(h.rule) ?? { impact: h.impact, help: h.help, wcag: wcag(h), pages: [], nodes: [] };
        r.pages.push(h.page);
        if (r.nodes.length < 8) r.nodes.push(...h.nodes.slice(0, 8 - r.nodes.length));
        rules.set(h.rule, r);
      }
      writeFileSync(path.join(SHOTS, 'a11y-report.json'), JSON.stringify({ pages: seen, rules: Object.fromEntries(rules) }, null, 2));
      const md = [`# axe — ${seen.length} pages`, '', ...[...rules].map(([id, r]) => [`## ${id} (${r.impact}${r.wcag ? ', WCAG' : ', best practice'}) — ${r.pages.length} pages`, r.help, '',
        ...r.pages.map((x) => `- ${x}`), '', ...r.nodes.map((n) => `  - \`${n.target}\` ${n.html.replace(/\n/g, ' ')}\n    ${n.summary.replace(/\n/g, ' ')}`), ''].join('\n'))].join('\n');
      writeFileSync(path.join(SHOTS, 'a11y-report.md'), md);
      console.log(`# axe: ${seen.length} pages; WCAG: ${[...rules].filter(([, r]) => r.wcag).map(([id, r]) => `${id} ×${r.pages.length}`).join(', ') || 'none'}; best practice: ${[...rules].filter(([, r]) => !r.wcag).map(([id, r]) => `${id} ×${r.pages.length}`).join(', ') || 'none'}`);
      if (process.env.A11Y_REPORT !== 'only') {
        const bad = [...rules].filter(([, r]) => r.wcag).map(([id, r]) => `${id}: ${r.help} — ${r.pages.join('; ')}`);
        assert.deepEqual(bad, [], bad.join('\n'));
      }
    });

    // 2.104: the keyboard on the main pages, a computer and a phone — Tab after Tab from the top: every stop a real control, seen
    // (a size, in the page), with its focus visible (an outline or a ring), each once, and the last one lets go (no trap)
    await step('2.104 — the keyboard: every Tab stop on the main pages is visible, with its focus seen, once — and nothing traps it', async () => {
      const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', ITEM = 'aaaaaaaa-0000-4000-8000-000000000197';
      psql(`insert into public.catalog_items (id, user_id, business_id, name, price, kind, slug, publish_online, active, sku, description, quote_mode, quote_from, quote_currency, quote_min_qty)
            values ('${ITEM}', 'aaaaaaaa-0000-4000-8000-0000000000f1', '${BIZ}', 'שקית נייר – דגם 078', 0, 'product', 'bag-078', true, true, 'bag-078', 'נייר ממוחזר.', true, 3.5, 'USD', 500)`);
      await refreshAll();
      const issues: string[] = [];
      // after each Tab: the scrolling done (the page scrolls smoothly), then the focused element — itself (by its place in the page),
      // seen, with a visible ring, and not covered (the sticky header, the accessibility button: what is on top at its middle)
      const settle = (page: any) => page.evaluate(() => new Promise<void>((done) => {
        // a smooth scroll may start a few frames after the Tab — and a phone scrolls to a text field a moment later (as for its
        // keyboard): still for 10 frames with the focused element in view, or 2 seconds at most (then it is judged as it is)
        let last = -1, still = 0, n = 0;
        const tick = () => {
          const y = window.scrollY; still = y === last ? still + 1 : 0; last = y;
          const e = document.activeElement; const r = e && e !== document.body ? e.getBoundingClientRect() : null;
          if ((still >= 10 && (!r || (r.bottom > 0 && r.top < innerHeight))) || ++n > 120) done(); else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }));
      const probe = (page: any) => page.evaluate(() => {
        const e = document.activeElement as HTMLElement | null;
        if (!e || e === document.body) return null;
        const r = e.getBoundingClientRect();
        const css = getComputedStyle(e);
        const ring = (css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) >= 2) || (css.boxShadow !== 'none' && css.boxShadow !== '');
        const label = (e.getAttribute('aria-label') || e.textContent || (e as HTMLInputElement).name || e.id || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        const tag = [e.tagName.toLowerCase(), typeof e.className === 'string' && e.className.trim() ? `.${e.className.trim().split(/\s+/).join('.')}` : ''].join('');
        const seen = r.width >= 2 && r.height >= 2 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && css.visibility !== 'hidden';
        const on = seen ? document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1)) : null;
        const cover = on && !e.contains(on) && !on.contains(e) ? `${on.tagName.toLowerCase()}${typeof on.className === 'string' && on.className.trim() ? `.${on.className.trim().split(/\s+/)[0]}` : ''}` : '';
        const vv = window.visualViewport;
        return { id: Array.prototype.indexOf.call(document.querySelectorAll('*'), e) as number, key: `${tag} «${label}»`, seen, cover, ring, tabindex: e.tabIndex,
          where: `${Math.round(r.top)}..${Math.round(r.bottom)} of ${innerHeight}; scrollY ${Math.round(scrollY)} of ${document.documentElement.scrollHeight}; `
            + `visual ${vv ? `${Math.round(vv.height)}@${Math.round(vv.offsetTop)} ×${vv.scale}` : '-'}; width ${document.documentElement.scrollWidth}/${innerWidth}` };
      });
      // from the top of the page — or (here = true) from where the focus is, as a shopper goes on from a field they are in
      const walk = async (page: any, label: string, here = false) => {
        await page.waitForLoadState('networkidle');
        if (!here) await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
        const ids: number[] = [];
        const look = async (dir: string) => {
          await settle(page);
          const f = await probe(page);
          if (!f) return null;
          if (!f.seen) issues.push(`${label}: ${dir} focus on something not seen — ${f.key} (${f.where})`);
          else if (f.cover) issues.push(`${label}: ${dir} the focus is under ${f.cover} — ${f.key} (${f.where})`);
          if (!f.ring) issues.push(`${label}: no visible focus on ${f.key}`);
          if (f.tabindex > 0) issues.push(`${label}: tabindex ${f.tabindex} (out of order) on ${f.key}`);
          return f;
        };
        if (here) { const f = await look('the start:'); if (f) ids.push(f.id); }
        for (let i = 0; i < 160; i++) {
          await page.keyboard.press('Tab');
          const f = await look('Tab:');
          if (!f) break;
          if (ids.length && ids[ids.length - 1] === f.id) { issues.push(`${label}: Tab does not move from ${f.key} (a trap)`); break; }
          if (ids.includes(f.id)) issues.push(`${label}: reached twice — ${f.key}`);
          ids.push(f.id);
          if (i === 159) issues.push(`${label}: still inside after 160 Tabs (a trap?) at ${f.key}`);
        }
        // and back up the page (Shift+Tab): what scrolls in from the top is not under the sticky header
        await page.keyboard.press('Shift+Tab');
        for (let i = 0; i < 25; i++) { await page.keyboard.press('Shift+Tab'); if (!(await look('Shift+Tab:'))) break; }
        return ids.length;
      };
      const counts: string[] = [];
      try {
        for (const [device, width] of [['computer', 1280], ['phone', 390]] as const) {
          const ctx = await browser.newContext(device === 'phone'
            ? { viewport: { width, height: 844 }, isMobile: true, hasTouch: true, locale: 'he-IL' }
            : { viewport: { width, height: 860 }, locale: 'he-IL' });
          await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
          await ctx.addCookies([{ name: 'sf_consent', value: 'none', domain: 'followme.test', path: '/' }]);
          await ctx.addInitScript('window.__name = (f) => f');
          const page = await ctx.newPage();
          for (const [name, p] of [['home', '/'], ['product', '/products/tote-bag'], ['collection', '/collections/all'], ['statement', '/policies/accessibility'], ['quote product', '/products/bag-078']] as const) {
            await page.goto(url('followme.test', p));
            counts.push(`${name} ${device}: ${await walk(page, `${name} (${device})`)}`);
          }
          // the quote form open, the accessibility menu open: their controls in order, and out again
          await page.goto(url('followme.test', '/products/bag-078'));
          await page.locator('.buy-quote').getByRole('button', { name: 'בקשת הצעת מחיר' }).click();
          await page.locator('form.lead-form').waitFor();
          // the form opens with the focus in its first field (the name): the walk goes on from there
          counts.push(`quote form ${device}: ${await walk(page, `quote form open (${device})`, true)}`);
          await page.goto(url('followme.test', '/'));
          await page.getByRole('button', { name: 'תפריט נגישות' }).click();
          await page.getByRole('dialog', { name: 'נגישות' }).waitFor();
          // Tab through the panel — the size, the five choices, the statement — and out of it: it closes, the page goes on
          const dialog = page.getByRole('dialog', { name: 'נגישות' });
          let tabs = 0;
          while (tabs < 12 && (await dialog.isVisible())) { await page.keyboard.press('Tab'); tabs++; }
          assert.equal(await dialog.isVisible(), false, `${device}: the panel closes when the focus leaves it`);
          assert.equal(tabs, 7, `${device}: 6 stops in the panel, then out (${tabs})`);
          assert.ok(await page.evaluate(() => { const e = document.activeElement; return Boolean(e && e !== document.body && !e.closest('.a11y')); }), `${device}: the focus went on to the page`);
          await ctx.close();
        }
      } finally {
        psql(`delete from public.catalog_items where id = '${ITEM}'`);
        await refreshAll();
      }
      writeFileSync(path.join(SHOTS, 'a11y-keyboard.txt'), [...counts, '', ...issues].join('\n'));
      console.log(`# keyboard: ${counts.join(', ')}; ${issues.length} issues`);
      if (process.env.A11Y_REPORT !== 'only') assert.deepEqual(issues, [], issues.join('\n'));
    });

    await step('phones 375 / 390 / 430 and a desktop: nothing sideways', async () => {
      for (const width of [375, 390, 430, 1280]) {
        const { ctx, page } = await phone(width);
        for (const p of ['/', '/products/tote-bag', '/collections/all', '/policies/returns', '/cart']) {
          await page.goto(url('followme.test', p));
          const [sw, iw] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
          assert.ok(sw <= iw, `${p} at ${width}: ${sw} > ${iw}`);
        }
        if (width === 1280) await page.goto(url('followme.test', '/')).then(() => page.screenshot({ path: path.join(SHOTS, 'home-1280.png'), fullPage: true }));
        await ctx.close();
      }
    });

    await step('keyboard: "דלגו לתוכן" first, the menu opens, focus is visible', async () => {
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/'));
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'דלגו לתוכן');
      await page.locator('summary[aria-label="פתיחת התפריט"]').click();
      await page.getByRole('navigation', { name: 'תפריט ראשי' }).getByRole('link', { name: 'כל השקיות' }).waitFor();
      await ctx.close();
    });

    // 2.134: the site's own words in the store's language — a store in English (stores.lang = 'en'; Arabic needs migration 7900,
    // 2.136): <html lang="en" dir="ltr">, the frame, the catalog and the automatic accessibility statement in English, axe clean
    // at 390 and 1280; back to Hebrew, the store is exactly as it was
    await step('2.134 — a store in English: lang/dir, the site\'s words in English (the business\'s content as written), axe clean at 390 and 1280', async () => {
      const SHOES = 'bbbbbbbb-0000-4000-8000-0000000000b1';
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const axe = async (page: any, what: string) => {
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help}`));
        assert.deepEqual(bad, [], `${what}: ${bad.join('\n')}`);
      };
      const HEBREW = /[\u0590-\u05FF]/;
      try {
        psql(`update public.stores set lang = 'en' where id = '${SHOES}'`);
        // its own statement (seeded, in Hebrew) unpublished for the step: the automatic one, in the store's language
        psql(`update public.store_pages set published = false where store_id = '${SHOES}' and policy = 'accessibility'`);
        await refreshAll();
        for (const width of [390, 1280]) {
          const { ctx, page } = await phone(width);
          const res = await page.goto(url('shoes.test', '/'));
          assert.equal(res.status(), 200);
          assert.equal(await page.getAttribute('html', 'lang'), 'en');
          assert.equal(await page.getAttribute('html', 'dir'), 'ltr');
          assert.equal((await page.locator('a.skip').textContent())?.trim(), 'Skip to content');
          assert.ok(await page.locator('nav[aria-label="Main menu"]').count() >= 1, 'the main menu is named in English');
          await page.locator('footer').getByRole('link', { name: 'Accessibility', exact: true }).waitFor();
          // the frame's own words: none in Hebrew (the store's name, menus and products are the business's)
          const frame = await page.evaluate(() => [
            ...Array.from(document.querySelectorAll('a.skip, footer .footer-title:not(#f-store), .a11y-fab .sr-only, .a11y-panel h2, .a11y-panel legend, .a11y-panel label span, .a11y-foot a, .a11y-foot button')).map((e) => e.textContent ?? ''),
            ...Array.from(document.querySelectorAll('[aria-label]')).map((e) => e.getAttribute('aria-label') ?? '').filter((l) => !/Shoes/.test(l)),
          ]);
          assert.ok(frame.length > 8, 'the frame was read');
          assert.deepEqual(frame.filter((x: string) => HEBREW.test(x)), [], 'the site\'s own words are English');
          await axe(page, `en home ${width}`);
          await page.screenshot({ path: path.join(SHOTS, `en-home-${width}.png`), fullPage: true });
          const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
          assert.ok(sw <= cw, `en home ${width}: nothing sideways (${sw} > ${cw})`);
          // the catalog and a product
          await page.goto(url('shoes.test', '/collections/all'));
          await page.getByRole('heading', { level: 1, name: 'All products' }).waitFor();
          await page.locator('summary', { hasText: 'Filter and sort' }).waitFor();
          assert.match(await page.locator('p.count').innerText(), /^(One product|\d+ products)$/);
          await axe(page, `en catalog ${width}`);
          await page.goto(url('shoes.test', '/products/tote-bag'));
          await page.locator('.buy').waitFor();
          assert.doesNotMatch(await page.locator('.buy').innerText(), HEBREW, 'the buy box speaks English');
          await axe(page, `en product ${width}`);
          if (width === 390) await page.screenshot({ path: path.join(SHOTS, 'en-product-390.png'), fullPage: true });
          // the automatic accessibility statement, in English
          await page.goto(url('shoes.test', '/policies/accessibility'));
          await page.getByRole('heading', { level: 1, name: 'Accessibility statement' }).waitFor();
          await page.getByRole('heading', { level: 2, name: 'Accessibility on this site' }).waitFor();
          assert.doesNotMatch(await page.locator('main').innerText(), HEBREW, 'the statement in English');
          await axe(page, `en statement ${width}`);
          // 404 in English (its title too)
          await page.goto(url('shoes.test', '/no-such-page'));
          await page.getByRole('heading', { level: 1, name: 'Page not found' }).waitFor();
          assert.match(await page.title(), /^Page not found/);
          await ctx.close();
        }
        assert.match((await raw('shoes.test', '/')).body, /<meta property="og:locale" content="en_US"/);
      } finally {
        psql(`update public.stores set lang = 'he' where id = '${SHOES}'`);
        psql(`update public.store_pages set published = true where store_id = '${SHOES}' and policy = 'accessibility'`);
        await refreshAll();
      }
      // back in Hebrew: as before
      const { ctx, page } = await phone();
      await page.goto(url('shoes.test', '/'));
      assert.equal(await page.getAttribute('html', 'lang'), 'he');
      assert.equal(await page.getAttribute('html', 'dir'), 'rtl');
      assert.equal((await page.locator('a.skip').textContent())?.trim(), 'דלגו לתוכן');
      await ctx.close();
    });

    // 2.135: the cart, the checkout and the orders in the store's language — a store in English buys (the pretend provider):
    // the cart, a coupon refused, the checkout's refusal and its fields, the way back, the order's page and a request, /cancel;
    // the servers' codes in English, the tabs' titles, axe clean at 390 and 1280; back in Hebrew — the steps above, unchanged
    await step('2.135 — buying in English: cart, coupon, checkout (pretend provider), the way back, the order page, /cancel — the site\'s words in English, axe clean at 390 and 1280', async () => {
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const axe = async (page: any, what: string) => {
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help}`));
        assert.deepEqual(bad, [], `${what}: ${bad.join('\n')}`);
      };
      const HEBREW = /[\u0590-\u05FF]/;
      // the site's own words on a page: headings, labels, buttons, sums, notes, alerts — the products' names and options are the business's
      const ownWords = (page: any) => page.evaluate(() => Array.from(document.querySelectorAll(
        'main h1, main h2, main label, main legend, main button, main dt, main dd, main .note, main [role="alert"], main [role="status"], main summary, main .muted, main a.btn, .cart-link'))
        .filter((e) => !e.matches('.cart-info .muted, .choice .muted'))   // a variant's options, the store's pickup / shipping note
        .map((e) => { const c = e.cloneNode(true) as Element; c.querySelectorAll('.muted').forEach((m) => m.remove()); return (e.getAttribute('aria-label') ?? '') + ' ' + (c.textContent ?? ''); })
        .map((x) => x.replace(/\d+ × [^·\n]*/g, '').trim()).filter(Boolean));
      const noHebrew = async (page: any, what: string) => {
        const words = await ownWords(page);
        assert.ok(words.length > 2, `${what}: the words were read`);
        assert.deepEqual(words.filter((x: string) => HEBREW.test(x)), [], `${what}: the site's words in English`);
      };
      try {
        psql(`update public.stores set lang = 'en' where id = '${FOLLOWME_STORE}';
              delete from public.rate_limits where key like 'checkout:%' or key like 'cart:%' or key like 'coupon:%' or key like 'order-request:%';`);
        await refreshAll();
        for (const width of [390, 1280]) {
          const { ctx, page } = await phone(width);
          // the product's "Add to cart": the server's code in English (more than the stock — "Only … left")
          await page.goto(url('followme.test', '/products/tote-bag'));
          assert.equal(await page.getAttribute('html', 'lang'), 'en');
          assert.equal((await setCart(page, S_BLACK, 0)).ok, true);
          const many = await setCart(page, S_BLACK, 20);
          assert.equal(many.ok, false);
          assert.ok(many.error, 'a code');
          assert.match(String(many.message ?? ''), HEBREW, 'the Hebrew `message` kept for a tab loaded before the deploy');
          assert.equal((await setCart(page, S_BLACK, 2)).ok, true);
          // the cart
          await page.goto(url('followme.test', '/cart'));
          await page.getByRole('heading', { level: 1, name: 'Shopping cart' }).waitFor();
          assert.match(await page.title(), /^Shopping cart \| /);
          await page.getByRole('link', { name: 'Shopping cart, 2 items' }).waitFor();
          await page.getByRole('group', { name: /^Quantity: / }).waitFor();
          await page.getByLabel('Coupon code').fill('nope');
          await page.getByRole('button', { name: 'Apply' }).click();
          await page.getByRole('status').filter({ hasText: 'This coupon does not exist.' }).waitFor();
          await page.getByText('Store in test mode: this is a test payment, and no money will be charged.').waitFor();
          await noHebrew(page, `en cart ${width}`);
          await axe(page, `en cart ${width}`);
          await page.screenshot({ path: path.join(SHOTS, `en-cart-${width}.png`), fullPage: true });
          // the checkout: nothing filled in — the server's code in English, each field what to fix
          await page.getByRole('link', { name: 'Continue to checkout' }).click();
          await page.getByRole('heading', { level: 1, name: 'Details and payment' }).waitFor();
          assert.match(await page.title(), /^Checkout \| /);
          await page.getByRole('button', { name: /^Secure payment · / }).click();
          await page.getByRole('alert').filter({ hasText: 'Some details need to be corrected.' }).waitFor();
          await page.getByText('Your full name, 2 to 80 characters.').waitFor();
          await noHebrew(page, `en checkout ${width}`);
          await axe(page, `en checkout errors ${width}`);
          await page.screenshot({ path: path.join(SHOTS, `en-checkout-${width}.png`), fullPage: true });
          await page.getByLabel('Full name').fill('Dana Cohen');
          await page.getByLabel('Phone').fill('050-1234567');
          await page.getByLabel('Email', { exact: true }).fill('dana@example.com');
          await page.getByRole('radio', { name: /Pickup/ }).check();
          await page.getByRole('checkbox', { name: /I have read and accept/ }).check();
          await page.getByRole('button', { name: /^Secure payment · / }).click();
          await page.waitForURL(/\/pay-mock\/mp_/);
          // (the provider's line in the store's language: tests/unit/checkout.test.ts — the mock page does not show it)
          const [orderId] = lastOrder();
          await page.getByRole('button', { name: 'אישור התשלום' }).click();
          await page.waitForURL(/\/checkout\/return\?o=/);
          // back from paying
          await page.getByRole('heading', { level: 1, name: 'Order received' }).waitFor();
          assert.match(await page.title(), /^Your order \| /);
          await page.getByText(/^Thank you, Dana Cohen! Order number: \d+\.$/).waitFor();
          await page.getByText('This is a test order: no money was charged, no sale was recorded and no document was issued.').waitFor();
          await noHebrew(page, `en return ${width}`);
          await axe(page, `en return ${width}`);
          assert.equal(psql(`select payment_status from public.orders where id = '${orderId}'`), 'test_paid');
          // the order's page, and a request in English
          await page.getByRole('link', { name: 'Go to your order page' }).click();
          await page.waitForURL(/\/orders\//);
          await page.getByRole('heading', { level: 1, name: /^Order \d+$/ }).waitFor();
          assert.match(await page.title(), /^Your order \| /);
          await page.getByText('Your order was received and is waiting to be handled.').waitFor();
          await page.getByRole('heading', { level: 2, name: 'Cancellation or return' }).waitFor();
          await noHebrew(page, `en order ${width}`);
          await axe(page, `en order ${width}`);
          await page.screenshot({ path: path.join(SHOTS, `en-order-${width}.png`), fullPage: true });
          await page.getByRole('radio', { name: 'Return a product' }).check();
          await page.getByRole('button', { name: 'Send request' }).click();
          await page.getByRole('status').filter({ hasText: 'Your return request was received. We will get back to you with the details.' }).waitFor();
          // /cancel: the store's footer link, the form, the server's code in English
          await page.goto(url('followme.test', '/cancel'));
          await page.getByRole('heading', { level: 1, name: 'Cancel a purchase' }).waitFor();
          assert.match(await page.title(), /^Cancel a purchase \| /);
          await page.getByLabel('Order number').fill('999999');
          await page.getByLabel('The email you ordered with').fill('nobody@example.com');
          await page.getByRole('button', { name: 'Send request' }).click();
          await page.getByRole('alert').filter({ hasText: 'We could not find an order with these details.' }).waitFor();
          await noHebrew(page, `en cancel ${width}`);
          await axe(page, `en cancel ${width}`);
          // the empty cart
          await page.goto(url('followme.test', '/cart'));
          await page.getByText('Your cart is empty.').waitFor();
          await page.getByRole('link', { name: 'Shopping cart', exact: true }).waitFor();
          await ctx.close();
        }
        // the document's address answers in the store's language too
        assert.equal((await raw('followme.test', '/orders/nope/document')).body, 'The document was not found.');
      } finally {
        psql(`update public.stores set lang = 'he' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
      }
      // back in Hebrew: the cart as before
      const { ctx, page } = await phone();
      await page.goto(url('followme.test', '/cart'));
      await page.getByRole('heading', { level: 1, name: 'סל הקניות' }).waitFor();
      assert.match(await page.title(), /^סל הקניות \| /);
      assert.equal((await raw('followme.test', '/orders/nope/document')).body, 'המסמך לא נמצא.');
      await ctx.close();
    });

    // QA 2.135: the coupon refusals (minimum, ended, used up, not started) and a coupon that fails at "pay" — in English,
    // the answer keeps a Hebrew `message` for an old tab; a screenshot of each at 390 / 1280 (QA_SHOTS=<dir>)
    await step('2.135 QA — coupon refusals and a coupon that fails at the checkout, in English; the old tab still gets Hebrew', async () => {
      const HEBREW = /[\u0590-\u05FF]/;
      const out = process.env.QA_SHOTS;
      const coupon = (page: any, code: string) => page.evaluate((c: string) =>
        fetch('/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'coupon', code: c }) }).then((r) => r.json()), code);
      try {
        psql(`delete from public.rate_limits where key like 'checkout:%' or key like 'cart:%' or key like 'coupon:%';
              insert into public.store_coupons (store_id, code, kind, value, min_subtotal) values ('${FOLLOWME_STORE}', 'QAMIN', 'amount', 5, 9999.5);
              insert into public.store_coupons (store_id, code, kind, value, ends_at) values ('${FOLLOWME_STORE}', 'QAENDED', 'percent', 5, now() - interval '1 day');
              insert into public.store_coupons (store_id, code, kind, value, starts_at) values ('${FOLLOWME_STORE}', 'QASOON', 'percent', 5, now() + interval '5 days');
              insert into public.store_coupons (store_id, code, kind, value, max_uses, used_count) values ('${FOLLOWME_STORE}', 'QAUSED', 'percent', 5, 1, 1);
              insert into public.store_coupons (store_id, code, kind, value) values ('${FOLLOWME_STORE}', 'QALATE', 'percent', 5);`);
        for (const lang of ['he', 'en'] as const) {   // stores.lang allows only he / en (check constraint): Arabic cannot be set on a store yet
          psql(`update public.stores set lang = '${lang}' where id = '${FOLLOWME_STORE}'`);
          await refreshAll();
          for (const width of [390, 1280]) {
            psql(`delete from public.rate_limits where key like 'checkout:%' or key like 'cart:%' or key like 'coupon:%'`);
            const { ctx, page } = await phone(width);
            await page.goto(url('followme.test', '/products/tote-bag'));
            assert.equal((await setCart(page, S_BLACK, 2)).ok, true);
            // the raw answers: a code + the Hebrew message, whatever the store's language
            const min = await coupon(page, 'QAMIN');
            assert.equal(min.ok, false); assert.equal(min.error, 'min_subtotal'); assert.equal(min.min, 9999.5);
            assert.match(min.message, /^הקופון תקף מסכום מינימלי של 9999\.5 ₪\.$/, 'old tab: the Hebrew message, with the shekel');
            for (const [c, e] of [['QAENDED', 'ended'], ['QASOON', 'not_started'], ['QAUSED', 'used_up'], ['NOPE', 'not_found']]) {
              const r = await coupon(page, c); assert.equal(r.error, e); assert.match(r.message, HEBREW);
            }
            await page.goto(url('followme.test', '/cart'));
            for (const c of ['QAMIN', 'QAENDED', 'QAUSED']) {
              await page.locator('#coupon').fill(c);
              await page.locator('form.coupon button[type="submit"]').click();
              await page.waitForTimeout(700);
              const txt = ((await page.locator('form.coupon').innerText()) + ' | ' + (await page.locator('p[role="status"].note').innerText().catch(() => ''))).replace(/\s+/g, ' ').trim();
              console.log(`# QA ${lang} ${width} ${c}: ${txt}`);
              if (lang !== 'he') assert.doesNotMatch(txt, HEBREW, `${lang} ${c}`);
              if (out && c === 'QAMIN') await page.screenshot({ path: path.join(out, `coupon-min-${lang}-${width}.png`), fullPage: true });
            }
            const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
            assert.ok(sw <= cw, `${lang} cart ${width}: nothing sideways`);
            // a coupon valid in the cart that is gone by "pay"
            await page.locator('#coupon').fill('QALATE');
            await page.locator('form.coupon button[type="submit"]').click();
            await page.waitForTimeout(800);
            psql(`update public.store_coupons set ends_at = now() - interval '1 minute', starts_at = now() - interval '2 days' where store_id = '${FOLLOWME_STORE}' and code = 'QALATE'`);
            await page.goto(url('followme.test', '/checkout'));
            const fill = async (sel: string, v: string) => page.locator(sel).first().fill(v);
            await fill('#f-name', lang === 'he' ? 'דנה כהן' : 'Dana Cohen');
            await fill('#f-phone', '050-1234567');
            await fill('#f-email', 'dana@example.com');
            await page.locator('form.checkout input[type="radio"]').first().check();
            await page.locator('#f-terms').check();
            await page.locator('form.checkout button[type="submit"]').click();
            const al = page.getByRole('alert').filter({ hasText: /\S/ }).first();
            await al.waitFor();
            const at = (await al.innerText()).trim();
            console.log(`# QA ${lang} ${width} checkout-coupon: ${at}`);
            if (lang !== 'he') assert.doesNotMatch(at, HEBREW);
            if (out) await page.screenshot({ path: path.join(out, `checkout-coupon-${lang}-${width}.png`), fullPage: true });
            psql(`update public.store_coupons set ends_at = null, starts_at = null where store_id = '${FOLLOWME_STORE}' and code = 'QALATE'`);
            await ctx.close();
          }
        }
      } finally {
        psql(`delete from public.store_coupons where store_id = '${FOLLOWME_STORE}' and code like 'QA%'; update public.stores set lang = 'he' where id = '${FOLLOWME_STORE}'`);
        await refreshAll();
      }
    });

    // 2.136: a store in three languages (tests/e2e/seed-langs.sql) — the prefix, the 308s and the old behaviour elsewhere,
    // hreflang / canonical, the sitemap, every page at 390 and 1280 in each language (lang / dir, axe, nothing sideways),
    // the switcher by keyboard with its names, the suggestion bar, the untranslated page, and buying in English
    if (!LANGS) console.log('# skipped: 2.136 steps — migration 20261216007900 is not in the repository');
    if (LANGS) await step('2.136 — a store in three languages: routing, 308s, hreflang / canonical, sitemap; every page at 390 / 1280 in he / en / ar; the switcher; axe clean', async () => {
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const axe = async (page: any, what: string) => {
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help}`));
        assert.deepEqual(bad, [], `${what}: ${bad.join('\n')}`);
      };
      const H = 'langs.test';
      const loc = (r: { headers: http.IncomingHttpHeaders }) => decodeURI(new URL(String(r.headers.location ?? ''), 'http://x').pathname);
      /** the page's <link rel="alternate" hreflang> and canonical, as paths */
      const heads = (body: string) => {
        const head = body.slice(0, body.indexOf('</head>'));
        const alt: Record<string, string> = {};
        for (const m of head.matchAll(/<link rel="alternate" hrefLang="([^"]+)" href="([^"]+)"/gi)) alt[m[1]] = new URL(m[2]).pathname;
        const c = /<link rel="canonical" href="([^"]+)"/.exec(head);
        const robots = /<meta name="robots" content="([^"]+)"/.exec(head)?.[1] ?? '';
        return { alt, canonical: c ? new URL(c[1]).pathname : null, robots };
      };

      // ---- the addresses (Node, no browser) ----
      for (const [p, to] of [['/he', '/'], ['/he/products/mug', '/products/mug'], ['/he/collections/ceramics?page=2', '/collections/ceramics']] as const) {
        const r = await raw(H, encodeURI(p));
        assert.equal(r.status, 308, `${p}: the store's own language has no prefix`);
        assert.equal(loc(r), to, p);
      }
      const old = await raw(H, '/en/old-mug');
      assert.equal(old.status, 308);
      assert.equal(loc(old), '/en/products/mug', 'a move of the store\'s address, kept in the page\'s language');
      const special = await raw(H, '/en/special');
      assert.equal(special.status, 308);
      assert.equal(loc(special), '/en/pages/about', 'a move written for /en itself first');
      const heb = await raw(H, encodeURI('/כוס'));
      assert.equal(heb.status, 308, 'a Hebrew address\'s move: still 308');
      assert.equal(loc(heb), '/products/mug');
      assert.equal(loc(await raw(H, encodeURI('/en/כוס'))), '/en/products/mug');
      // 2.136 review: /he/… of an old site (store_redirects) — its own move first, then the 308 without the prefix
      const heOld = await raw(H, '/he/old-about');
      assert.equal(heOld.status, 308);
      assert.equal(loc(heOld), '/pages/about', 'the old site\'s /he/ address moved where the owner said');
      // 2.136 review: never a Location to another site, never a link to one (the switcher's links of the address asked)
      for (const p of ['/he//evil.test', '/en//evil.test', '/en/%2F%2Fevil.test', '/he/%5Cevil.test', '/en/%2f/evil.test', '//evil.test']) {
        const r = await raw(H, p);
        // Next itself may answer "//" with a 308 to the same address with one slash — on this site; never to another one
        const where = String(r.headers.location ?? '');
        if (where) assert.equal(new URL(where, `http://${H}:${PORT}`).host, `${H}:${PORT}`, `${p}: Location ${where} — another site`);
        assert.ok(!/^(?:[/\\]{2}|https?:)/i.test(where) || where.includes(`//${H}`), `${p}: Location ${where}`);
        const hrefs = [...r.body.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
        assert.ok(hrefs.every((h) => !/^(?:[/\\]{2}|\/%2f|\/%5c)/i.test(h)), `${p}: a link to another site: ${hrefs.filter((h) => /^[/\\]{2}/.test(h)).join(' ')}`);
      }
      // 2.136 review: the footer's room under the accessibility button — a site with more than one language only
      assert.match((await raw(H, '/en')).body, /<body class="[^"]*\bmulti-lang\b/);
      assert.doesNotMatch((await raw('followme.test', '/')).body, /multi-lang/, 'a single-language store: its body as before');
      const fm = await raw('followme.test', encodeURI('/שקיות-ישנות'));
      assert.equal(fm.status, 308, 'FollowMe\'s Hebrew move: as before');
      // a language the store has not: today's behaviour (a 404 — or its own move)
      for (const [host, p] of [['shoes.test', '/ar/products/tote-bag'], ['followme.test', '/en'], ['followme.test', '/en/products/tote-bag'], ['followme.test', '/ar/products/old-tote']] as const) {
        assert.equal((await raw(host, p)).status, 404, `${host}${p}: not a language of the store`);
      }
      assert.equal((await raw('followme.test', '/products/old-tote')).status, 308, 'the store\'s own move: as before');
      assert.equal((await raw(H, '/en/products/no-such')).status, 404);
      // hreflang / canonical
      const mugEn = heads((await raw(H, '/en/products/mug')).body);
      assert.equal(mugEn.canonical, '/en/products/mug');
      assert.deepEqual(mugEn.alt, { 'he-IL': '/products/mug', en: '/en/products/mug', ar: '/ar/products/mug', 'x-default': '/products/mug' });
      assert.doesNotMatch(mugEn.robots, /noindex/);
      const plateAr = await raw(H, '/ar/products/plate');
      assert.equal(plateAr.status, 200, 'not translated: the store\'s own words, not a 404');
      const pa = heads(plateAr.body);
      assert.equal(pa.canonical, '/products/plate', 'not translated: its canonical is the store\'s own language');
      assert.deepEqual(pa.alt, {}, 'and no hreflang');
      assert.match(pa.robots, /noindex/);
      assert.match(pa.robots, /follow/);
      assert.deepEqual(heads((await raw(H, '/products/plate')).body).alt, { 'he-IL': '/products/plate', en: '/en/products/plate', 'x-default': '/products/plate' }, 'Arabic left out');
      const homeAr = heads((await raw(H, '/ar')).body);
      assert.equal(homeAr.canonical, '/ar', 'the home page: always indexable in every language');
      assert.doesNotMatch(homeAr.robots, /noindex/);
      assert.equal(heads((await raw(H, '/ar/pages/about')).body).canonical, '/pages/about', 'the Arabic page is written but not published');
      const fmHome = heads((await raw('followme.test', '/')).body);
      assert.deepEqual(fmHome.alt, {}, 'a single-language store: no hreflang, as before');
      const homeEnBody = (await raw(H, '/en')).body;
      assert.match(homeEnBody, /<meta property="og:locale" content="en_US"/);
      assert.match(homeEnBody, /<meta property="og:locale:alternate" content="he_IL"/);
      assert.match((await raw(H, '/en/products/mug')).body, /"inLanguage":"en"/);
      // the sitemap: every address in the languages it has
      const sm = (await raw(H, '/sitemap.xml')).body;
      assert.match(sm, /xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml"/);
      for (const p of ['/en/products/mug', '/ar/products/mug', '/en/products/plate', '/en/pages/about', '/en/policies/returns', '/ar/collections/ceramics', '/ar'])
        assert.ok(sm.includes(`${p}</loc>`), `${p} in the sitemap`);
      for (const p of ['/ar/products/plate', '/ar/pages/about', '/ar/policies/returns', '/en/policies/privacy', '/en/policies/accessibility'])
        assert.ok(!sm.includes(`${p}</loc>`), `${p}: not translated, not in the sitemap`);
      assert.doesNotMatch((await raw('followme.test', '/sitemap.xml')).body, /xhtml/, 'a single-language store\'s sitemap: as before');
      // the forms post to the servers without a prefix
      assert.equal((await raw(H, '/en/api/cart')).status, 404, '/en/api/… is no address');

      // ---- every page, each language, phone and computer ----
      const LANG_DIR = { he: 'rtl', en: 'ltr', ar: 'rtl' } as const;
      const NAMES = { he: 'עברית', en: 'English', ar: 'العربية' } as const;
      const PREFIX = { he: '', en: '/en', ar: '/ar' } as const;
      const H1 = {
        he: { home: 'כלים לבית', product: 'ספל', collection: 'קרמיקה', page: 'אודות', policy: 'החזרות' },
        en: { home: 'Dishes for the home', product: 'Mug', collection: 'Ceramics', page: 'About', policy: 'Returns' },
        ar: { home: 'أواني للبيت', product: 'كوب', collection: 'خزف', page: 'אודות', policy: 'החזרות' },
      } as const;
      for (const lang of ['he', 'en', 'ar'] as const) {
        for (const width of [390, 1280]) {
          const { ctx, page } = await phone(width);
          const pre = PREFIX[lang];
          const check = async (p: string, what: string, h1?: string) => {
            const res = await page.goto(url(H, `${pre}${p}`));
            assert.ok([200, 404].includes(res.status()), `${lang} ${what}: ${res.status()}`);
            assert.equal(await page.getAttribute('html', 'lang'), lang, `${lang} ${what}: lang`);
            assert.equal(await page.getAttribute('html', 'dir'), LANG_DIR[lang], `${lang} ${what}: dir`);
            if (h1) await page.getByRole('heading', { level: 1, name: h1 }).waitFor();
            await axe(page, `${lang} ${what} ${width}`);
            const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
            assert.ok(sw <= cw, `${lang} ${what} ${width}: nothing sideways (${sw} > ${cw})`);
            // every link of the store's own pages keeps the page's language
            const own = await page.evaluate(() => Array.from(document.querySelectorAll('a[href^="/"]')).filter((a) => !a.closest('.lang-switch')).map((a) => a.getAttribute('href')!));
            if (pre) assert.deepEqual(own.filter((h: string) => !(h === pre || h.startsWith(`${pre}/`) || h.startsWith(`${pre}?`) || h.startsWith(`${pre}#`))), [], `${lang} ${what}: links in the page's language`);
            return res;
          };
          await check('/', 'home', H1[lang].home);
          if (width === 1280 || lang !== 'he') await page.screenshot({ path: path.join(SHOTS, `langs-${lang}-home-${width}.png`), fullPage: true });
          // the switcher: in the computer's header short codes, by its own name in the phone's menu and the footer
          const footer = page.locator('footer .lang-switch');
          assert.equal(await footer.getAttribute('aria-label'), { he: 'שפת האתר', en: 'Site language', ar: 'لغة الموقع' }[lang]);
          for (const l of ['he', 'en', 'ar'] as const) {
            const a = footer.getByRole('link', { name: NAMES[l], exact: true });
            assert.equal(await a.getAttribute('href'), l === 'he' ? '/' : `/${l}`);
            assert.equal(await a.getAttribute('aria-current'), l === lang ? 'true' : null);
            assert.equal(await a.getAttribute('lang'), l);
          }
          const compact = page.locator('header nav.lang-switch--compact');
          if (width === 1280) {
            assert.ok(await compact.isVisible(), 'the computer\'s header: the short codes');
            const other = lang === 'en' ? 'ar' : 'en';
            const link = compact.getByRole('link', { name: NAMES[other], exact: true });
            assert.equal((await link.locator('[aria-hidden="true"]').innerText()).trim(), { he: 'עב', en: 'EN', ar: 'ع' }[other], 'shown short, named in full');
            const box = await link.boundingBox();
            assert.ok(box && box.width >= 44 && box.height >= 44, `a target of 44px at least (${box?.width}×${box?.height})`);
            // by keyboard: focus, Enter — the same page in the other language
            await link.focus();
            assert.ok(await link.evaluate((e: Element) => e === document.activeElement && getComputedStyle(e).outlineStyle !== 'none'), 'focus is seen');
            await page.keyboard.press('Enter');
            await page.waitForURL(url(H, PREFIX[other] || '/'));
            assert.equal(await page.getAttribute('html', 'lang'), other);
            await page.goBack();
          } else {
            assert.ok(!(await compact.isVisible()), 'a phone: not in the header');
            await page.locator(`summary[aria-label="${{ he: 'פתיחת התפריט', en: 'Open the menu', ar: 'فتح القائمة' }[lang]}"]`).first().click();
            const menu = page.locator('nav.lang-switch--menu');
            await menu.getByRole('link', { name: NAMES[lang === 'en' ? 'ar' : 'en'], exact: true }).waitFor();
            const box = await menu.getByRole('link').first().boundingBox();
            assert.ok(box && box.height >= 44, 'the menu\'s languages: 44px high');
            await axe(page, `${lang} menu open ${width}`);
          }
          await check('/collections/ceramics', 'collection', H1[lang].collection);
          await check('/collections/all', 'all products');
          await check('/products/mug', 'product', H1[lang].product);
          if (lang !== 'he') {
            // the option and its values through the glossary
            await page.getByRole('button', { name: lang === 'en' ? 'White' : 'أبيض', exact: true }).waitFor();
          }
          const plate = await check('/products/plate', 'product (en only)');
          assert.equal(plate.status(), 200);
          if (lang === 'ar') {
            await page.locator('.lang-note').first().waitFor();
            assert.equal(await page.locator('h1').getAttribute('lang'), 'he', 'its name in Hebrew, marked');
          } else assert.equal(await page.locator('.lang-note').count(), 0);
          await check('/pages/about', 'page', H1[lang].page);
          if (lang === 'ar') assert.equal(await page.locator('.lang-fallback[lang="he"]').count(), 1, 'the Hebrew page, marked');
          await check('/policies/returns', 'policy', H1[lang].policy);
          const main = await page.locator('main').innerText();
          assert.equal((main.match(lang === 'he' || lang === 'ar' ? /עודכן/g : /Updated/g) ?? []).length, 1, `${lang} policy: its own "updated" line, once`);
          await check('/policies/accessibility', 'statement');
          await check(`/search?q=${encodeURIComponent(lang === 'en' ? 'Mug' : lang === 'ar' ? 'كوب' : 'ספל')}`, 'search');
          if (lang !== 'he') {
            const a = page.locator('main a[href*="/products/mug"]').first();
            assert.equal(await a.getAttribute('href'), `${pre}/products/mug`);
          }
          await check('/cart', 'cart (empty)');
          const nf = await check('/no-such-page', '404', { he: 'העמוד לא נמצא', en: 'Page not found', ar: undefined }[lang]);
          assert.equal(nf.status(), 404);
          if (lang === 'ar') {
            // the home page's sections with no Arabic words: in Hebrew, marked; the announcement too
            await page.goto(url(H, '/ar'));
            assert.ok(await page.locator('.lang-fallback[lang="he"][dir="rtl"]').count() >= 1, 'untranslated sections marked');
            assert.equal(await page.locator('.announce [lang="he"]').count(), 1, 'the announcement bar marked');
          }
          await ctx.close();
        }
      }
    });

    if (LANGS) await step('2.136 — the language suggestion bar: from the browser\'s languages, never a redirect, closed for good; not for robots', async () => {
      const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
      const H = 'langs.test';
      const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
      const shopper = async (locale: string) => {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale, userAgent: SAFARI });
        await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: picture }));
        const page = await ctx.newPage();
        page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
        return { ctx, page };
      };
      {
        const { ctx, page } = await shopper('en-US');
        await page.goto(url(H, '/products/mug'));
        const bar = page.getByRole('region', { name: 'Language suggestion' });
        await bar.waitFor();
        assert.equal(await bar.getAttribute('lang'), 'en');
        assert.equal(await bar.getAttribute('dir'), 'ltr');
        await bar.getByText('This site is also available in English').waitFor();
        assert.equal(await bar.getByRole('link', { name: 'Switch to English' }).getAttribute('href'), '/en/products/mug');
        assert.equal(new URL(page.url()).pathname, '/products/mug', 'never moves anyone');
        await page.evaluate(AXE);
        const bad = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.help}`));
        assert.deepEqual(bad, []);
        await page.screenshot({ path: path.join(SHOTS, 'langs-suggest-390.png') });
        const close = bar.getByRole('button', { name: 'Close' });
        const box = await close.boundingBox();
        assert.ok(box && box.width >= 44 && box.height >= 44, 'close: 44px');
        await close.click();
        await bar.waitFor({ state: 'detached' });
        await page.reload();
        await page.waitForTimeout(400);
        assert.equal(await page.getByRole('region', { name: 'Language suggestion' }).count(), 0, 'closed for good on this site');
        // the switch: to the page in English — no bar there (its own language)
        await page.goto(url(H, '/en/products/mug'));
        await page.waitForTimeout(400);
        assert.equal(await page.locator('.lang-suggest').count(), 0);
        await ctx.close();
      }
      {
        const { ctx, page } = await shopper('ar-EG');
        await page.goto(url(H, '/en'));
        const bar = page.getByRole('region', { name: 'اقتراح لغة' });
        await bar.waitFor();
        assert.equal(await bar.getAttribute('dir'), 'rtl');
        assert.equal(await bar.getByRole('link').getAttribute('href'), '/ar');
        await ctx.close();
      }
      {
        // a Hebrew browser on the Hebrew page; a robot; a single-language store — nothing
        const { ctx, page } = await shopper('he-IL');
        await page.goto(url(H, '/'));
        await page.waitForTimeout(400);
        assert.equal(await page.locator('.lang-suggest').count(), 0);
        await page.goto(url('followme.test', '/'));
        await page.waitForTimeout(400);
        assert.equal(await page.locator('.lang-suggest').count(), 0);
        await ctx.close();
        const bot = await phone();
        await bot.page.goto(url(H, '/'));
        await bot.page.waitForTimeout(400);
        assert.equal(await bot.page.locator('.lang-suggest').count(), 0, 'HeadlessChrome: a robot');
        await bot.ctx.close();
      }
      assert.doesNotMatch((await raw(H, '/')).body, /lang-suggest"/, 'nothing on the server\'s page');
    });

    if (LANGS) await step('2.136 — buying in English on a three-language store: the cart, the checkout and the way back keep /en', async () => {
      const MUG = 'dddddddd-0000-4000-8000-000000000401', WHITE = 'dddddddd-0000-4000-8000-000000000411';
      psql(`delete from public.rate_limits where key like 'checkout:%' or key like 'cart:%';`);
      for (const width of [390, 1280]) {
        const { ctx, page } = await phone(width);
        await page.goto(url('langs.test', '/en/products/mug'));
        const r = await page.evaluate(([item, v]: [string, string]) => fetch('/api/cart', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'set', item, variant: v, qty: 1 }) }).then((x) => x.json()), [MUG, WHITE]);
        assert.equal(r.ok, true);
        await page.goto(url('langs.test', '/en/cart'));
        await page.getByRole('heading', { level: 1, name: 'Shopping cart' }).waitFor();
        assert.equal(await page.getAttribute('html', 'lang'), 'en');
        // 2.139: the product's name in the page's language (sf_item_names) — no marking; the variant's label is the store's own
        // words, still marked in its language (2.136 review)
        assert.equal((await page.locator('.cart-name').first().textContent())?.trim(), 'Mug');
        assert.equal(await page.locator('.cart-name').first().getAttribute('lang'), null);
        assert.equal(await page.locator('.cart-info .muted[lang="he"][dir="rtl"]').first().textContent(), 'לבן');
        assert.ok(await page.getByRole('group', { name: /Mug/ }).count() >= 1, 'the quantity\'s name: the translated one');
        await page.getByRole('link', { name: 'Continue to checkout' }).click();
        await page.waitForURL(/\/en\/checkout$/);
        await page.getByRole('heading', { level: 1, name: 'Details and payment' }).waitFor();
        assert.match((await page.locator('.order-peek li').first().textContent()) ?? '', /^1 × Mug — לבן · /, 'the checkout\'s line: the translated name');
        assert.equal(await page.locator('.order-peek li [lang="he"][dir="rtl"]').first().textContent(), 'לבן', 'only the variant\'s label marked');
        await page.getByLabel('Full name').fill('Dana Cohen');
        await page.getByLabel('Phone').fill('050-1234567');
        await page.getByLabel('Email', { exact: true }).fill('dana@example.com');
        await page.getByRole('checkbox', { name: /I have read and accept/ }).check();
        await page.getByRole('button', { name: /^Secure payment · / }).click();
        await page.waitForURL(/\/pay-mock\/mp_/);
        await page.getByRole('button', { name: 'אישור התשלום' }).click();
        await page.waitForURL(/\/en\/checkout\/return\?o=/);
        await page.getByRole('heading', { level: 1, name: 'Order received' }).waitFor();
        assert.equal(await page.getAttribute('html', 'lang'), 'en');
        const links = await page.evaluate(() => Array.from(document.querySelectorAll('main a[href^="/"]')).map((a) => a.getAttribute('href')!));
        assert.ok(links.length && links.every((h: string) => h.startsWith('/en')), `the way on in English: ${links.join(' ')}`);
        // 2.139 (migration 20261217008000, intended change): the order's line in English (shopper_name) — unmarked; only the
        // variant's label is the store's own words, marked
        assert.match((await page.locator('.order-lines li').first().textContent()) ?? '', /^1 × Mug — לבן/, 'the order\'s line: the translated name');
        assert.equal(await page.locator('.order-lines li [lang="he"][dir="rtl"]').first().textContent(), 'לבן', 'only the variant\'s label marked');
        // 2.139: the order remembers its language (sf_order_lang) and its line's name in it — for the emails
        const ref = new URL(page.url()).searchParams.get('o')!;
        assert.equal(psql(`select o.lang || '|' || coalesce(string_agg(l.shopper_name, ','), '') from public.orders o join public.order_lines l on l.order_id = o.id
                            where o.store_id = '${LANGS_STORE}' and o.token_hash = encode(sha256(convert_to('${ref}', 'UTF8')), 'hex') group by o.lang`), 'en|Mug');
        // 2.136 review: the owner turned English off while the customer paid — the way back and the order page are no 404:
        // the store's own language
        if (width === 390) {
          const back = page.url();
          const order = await page.locator('main a[href^="/en/orders/"]').first().getAttribute('href');
          psql(`update public.stores set languages = '{ar}' where id = '${LANGS_STORE}';`);
          await refreshAll();
          try {
            for (const p of [back, url('langs.test', order!)]) {
              const res = await page.goto(p);
              assert.equal(res?.status(), 200, `${p}: shown, not 404`);
              assert.equal(await page.getAttribute('html', 'lang'), 'he', `${p}: in the store's own language`);
              assert.equal(await page.locator('.order-lines li [lang]').count(), 0, 'the store\'s own language: the names as before');
            }
            assert.equal((await raw('langs.test', '/en/cart')).status, 404, 'any other page: the old behaviour (404)');
          } finally {
            psql(`update public.stores set languages = '{en,ar}' where id = '${LANGS_STORE}';`);
            await refreshAll();
          }
        }
        await ctx.close();
      }
    });

    await step('no errors in the browser (CSP included)', async () => {
      assert.deepEqual(errors, []);
    });
  } finally {
    await browser.close();
    dashboard.close();
    try { process.kill(-server.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`# e2e storefront: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
