import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
const ROOT = path.resolve(__dirname, '../..');
const MIGRATIONS = path.resolve(ROOT, '../dream-promotion/supabase/migrations');
const SHIM = path.resolve(ROOT, '../dream-promotion/tests/sql/supabase-shim.sql');
const PORT = 3241, DB = 'sf_qa', OUT = process.env.OUT!;
function psql(sql: string, db = DB) {
  const r = spawnSync('su', ['postgres', '-c', `psql -X -q -v ON_ERROR_STOP=1 -At -d ${db}`], { input: sql, encoding: 'utf8', env: { ...process.env, PGOPTIONS: '-c client_min_messages=warning' } });
  if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim();
}
(async () => {
  mkdirSync(OUT, { recursive: true });
  psql(`drop database if exists ${DB} with (force);`, 'postgres'); psql(`create database ${DB};`, 'postgres');
  psql(readFileSync(SHIM, 'utf8'));
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) psql(readFileSync(path.join(MIGRATIONS, f), 'utf8'));
  psql(readFileSync(path.join(__dirname, 'seed.sql'), 'utf8'));
  psql(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'sf_e2e') then create role sf_e2e login password 'sf_e2e'; end if; end $$; grant service_role to sf_e2e;`, 'postgres');
  const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a', ITEM = 'aaaaaaaa-0000-4000-8000-000000000199', STORE = 'aaaaaaaa-0000-4000-8000-0000000000a1';
  psql(`insert into public.catalog_items (id, user_id, business_id, name, price, kind, slug, publish_online, active, sku, description, tags, quote_mode, quote_from, quote_currency, quote_min_qty, quote_tiers)
     values ('${ITEM}', 'aaaaaaaa-0000-4000-8000-0000000000f1', '${BIZ}', 'שקית נייר עם ידית חבל – דגם 001', 0, 'product', 'bag-001', true, true, 'bag-001', 'נייר שחור מט וחבל שזור.', '{חבל וסרט}', true, 3.5, 'USD', 500, '[{"min": 1000, "price": 2.9}, {"min": 5000, "price": 2.5}]');
     update public.stores set seo_title='שקיות ממותגות | FollowMe', favicon_url='https://cdn.test/f.png', og_image_url='https://cdn.test/og.png' where id='${STORE}';`);
  const server = spawn('npx', ['next', 'start', '-p', String(PORT)], { cwd: ROOT, detached: true, stdio: 'ignore', env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1',
    SF_DATA: 'pg', SF_DATABASE_URL: `postgres://sf_e2e:sf_e2e@127.0.0.1:5432/${DB}`, STOREFRONT_PREVIEW_SECRET: 'e2e-preview-secret-0123456789abcdef', STOREFRONT_PLATFORM_HOSTS: 'platform.test',
    PAYMENT_MOCK: '1', PAYMENT_SEAL_KEY: 'e2e-payment-seal-key-0123456789abcdef', STORE_ROOT_DOMAIN: 'stores.test' } });
  try {
    await new Promise((r) => setTimeout(r, 8000));
    const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
    const { chromium } = pw.default ?? pw;
    const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] });
    const u = (p: string) => `http://followme.test:${PORT}${p}`;
    for (const [tag, w, mobile] of [['390', 390, true], ['1280', 1280, false]] as const) {
      const ctx = await browser.newContext({ viewport: { width: w, height: 844 }, deviceScaleFactor: 1, isMobile: mobile, hasTouch: mobile, locale: 'he-IL' });
      await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') }));
      const page = await ctx.newPage();
      const over = async (n: string) => console.log(n, 'scrollW', await page.evaluate(() => document.documentElement.scrollWidth), 'clientW', await page.evaluate(() => document.documentElement.clientWidth));
      await page.goto(u('/products/bag-001')); await page.waitForSelector('table.quote-tiers');
      console.log('title', await page.title()); console.log('tiers', JSON.stringify(await page.locator('.quote-tiers').innerText()), 'price', JSON.stringify(await page.locator('.buy-price').innerText()));
      await over('quote'); await page.screenshot({ path: `${OUT}/quote-product-${tag}.png`, fullPage: true });
      const head = await page.evaluate(() => ({ og: document.querySelector('meta[property="og:image"]')?.getAttribute('content'), icon: [...document.querySelectorAll('link[rel~=icon]')].map((l) => l.getAttribute('href')), robots: document.querySelector('meta[name=robots]')?.getAttribute('content') }));
      console.log('head', JSON.stringify(head));
      await page.goto(u('/')); console.log('home title', await page.title());
      const res = await page.goto(u('/pages/no-such-page')); console.log('404 status', res.status(), 'title', await page.title(), 'robots', await page.evaluate(() => document.querySelector('meta[name=robots]')?.getAttribute('content')),
        'links', JSON.stringify(await page.locator('.not-found a').evaluateAll((a: any[]) => a.map((x) => x.getAttribute('href')))));
      await over('404'); await page.screenshot({ path: `${OUT}/404-${tag}.png`, fullPage: true });
      const c = await page.goto(u('/collections')); console.log('/collections status', c.status());
      await page.goto(u('/?kit=combined-business&kitmode=full&model=bag-032'));
      const { createHmac } = await import('node:crypto');
      await ctx.close();
    }
    await browser.close();
  } finally { try { process.kill(-server.pid!); } catch {} }
})().catch((e) => { console.error(e); process.exit(1); });
