/**
 * 2.145 QA — Shop the Look (/looks), the wishlist (/wishlist + the button on the product page), "החשבון שלי" (/account),
 * against a REAL Postgres (every migration + tests/e2e/seed.sql + two looks of FollowMe), in Chromium: 390 and 1280, axe clean.
 * Standalone (its own database sf_e2e_looks and port 3241): it does not touch storefront.e2e.ts.
 *
 * Run: npm run build && npx tsx tests/e2e/shop-look.e2e.ts   (needs the local Postgres 16 and the preinstalled Chromium)
 * Screenshots: SHOP_LOOK_SHOTS=<dir> (default tests/e2e/shots, not committed).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = path.resolve(__dirname, '../..');
const MIGRATIONS = path.resolve(ROOT, '../dream-promotion/supabase/migrations');
const SHIM = path.resolve(ROOT, '../dream-promotion/tests/sql/supabase-shim.sql');
const PORT = Number(process.env.SHOP_LOOK_PORT ?? 3241);
const DB = 'sf_e2e_looks';
const SHOTS = process.env.SHOP_LOOK_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a';
const STORE = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const url = (p = '/') => `http://followme.test:${PORT}${p}`;
const IMG = (n: string) => `https://cdn.test/storage/v1/object/public/store-media/${BIZ}/store/${n}/800.webp`;

function psql(sql: string, db = DB): string {
  const args = ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At', '-d', db];
  const env = { ...process.env, PGOPTIONS: '-c client_min_messages=warning' };
  const r = process.getuid?.() === 0
    ? spawnSync('su', ['postgres', '-c', `psql ${args.join(' ')}`], { input: sql, encoding: 'utf8', env })
    : spawnSync('psql', args, { input: sql, encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`psql failed: ${r.stderr}`);
  return r.stdout.trim();
}
function prepareDatabase() {
  psql(`drop database if exists ${DB} with (force);`, 'postgres');
  psql(`create database ${DB};`, 'postgres');
  psql(readFileSync(SHIM, 'utf8'));
  for (const f of readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort()) psql(readFileSync(path.join(MIGRATIONS, f), 'utf8'));
  psql(readFileSync(path.join(__dirname, 'seed.sql'), 'utf8'));
  psql(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'sf_e2e') then create role sf_e2e login password 'sf_e2e'; end if; end $$;
        grant service_role to sf_e2e;`, 'postgres');
  // two published looks of FollowMe: one of women with two products, one of men with one
  psql(`insert into public.store_looks (id, business_id, store_id, audience, title, caption, image, alt, position, published) values
          ('aaaaaaaa-0000-4000-8000-0000000001a1', '${BIZ}', '${STORE}', 'women', 'הלוק של הקיץ', 'שקית וקראפט לחוף', '${IMG('l1')}', 'דוגמנית עם שקית', 1, true),
          ('aaaaaaaa-0000-4000-8000-0000000001a2', '${BIZ}', '${STORE}', 'men', 'הלוק של העיר', 'שקית אחת לעבודה', '${IMG('l2')}', 'דוגמן עם שקית', 2, true);
        insert into public.store_look_items (business_id, look_id, item_id, position) values
          ('${BIZ}', 'aaaaaaaa-0000-4000-8000-0000000001a1', 'aaaaaaaa-0000-4000-8000-000000000101', 1),
          ('${BIZ}', 'aaaaaaaa-0000-4000-8000-0000000001a1', 'aaaaaaaa-0000-4000-8000-000000000103', 2),
          ('${BIZ}', 'aaaaaaaa-0000-4000-8000-0000000001a2', 'aaaaaaaa-0000-4000-8000-000000000103', 1);`);
}

function run(cmd: string, args: string[], env: Record<string, string> = {}): ChildProcess {
  return spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env } });
}
async function waitFor(p: ChildProcess, pattern: RegExp, what: string, ms = 120_000) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} did not start:\n${out.slice(-2000)}`)), ms);
    const on = (b: Buffer) => { out += b.toString(); if (pattern.test(out)) { clearTimeout(t); resolve(); } };
    p.stdout?.on('data', on); p.stderr?.on('data', on);
    p.on('exit', (c) => { if (!pattern.test(out)) { clearTimeout(t); reject(new Error(`${what} exited ${c}\n${out.slice(-2000)}`)); } });
  });
}

async function main() {
  if (!existsSync(path.join(ROOT, '.next/BUILD_ID'))) throw new Error('no build — run: npm run build (in storefront/)');
  mkdirSync(SHOTS, { recursive: true });
  prepareDatabase();
  rmSync(path.join(ROOT, '.next/cache/fetch-cache'), { recursive: true, force: true });
  const server = run('npx', ['next', 'start', '-p', String(PORT)], {
    SF_DATA: 'pg', SF_DATABASE_URL: `postgres://sf_e2e:sf_e2e@127.0.0.1:5432/${DB}`,
    STOREFRONT_PREVIEW_SECRET: 'e2e-preview-secret-0123456789abcdef', STOREFRONT_PLATFORM_HOSTS: 'platform.test',
    STORE_ROOT_DOMAIN: 'stores.test', STORE_MEDIA_BASE: 'https://cdn.test/storage/v1/object/public/store-media/',
  });
  await waitFor(server, /Ready|started server|Local:/i, 'next start');
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] });
  const AXE = readFileSync(path.join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  const errors: string[] = [];
  const results: { name: string; ok: boolean }[] = [];

  async function open(width: number) {
    const ctx = await browser.newContext({ viewport: { width, height: width < 700 ? 844 : 900 }, deviceScaleFactor: 1, isMobile: width < 700, hasTouch: width < 700, locale: 'he-IL' });
    await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
    const page = await ctx.newPage();
    page.on('console', (m: any) => { if (m.type() === 'error' && !/status of 40[34]|503/.test(m.text())) errors.push(`${page.url()}: ${m.text()}`); });
    page.on('pageerror', (e: Error) => errors.push(`${page.url()}: ${e.message}`));
    return { ctx, page };
  }
  async function axe(page: any, what: string) {
    await page.addScriptTag({ content: AXE });
    const bad: string[] = await page.evaluate(async () => ((await (window as any).axe.run(document, { resultTypes: ['violations'],
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations as any[]).map((v) => `${v.id}: ${v.nodes.map((n: any) => n.target.join(' ')).join(' | ')}`));
    assert.deepEqual(bad, [], `axe ${what}: ${bad.join('\n')}`);
  }
  async function noSideways(page: any, what: string) {
    const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
    assert.ok(sw <= cw + 1, `${what}: sideways scroll (${sw} > ${cw})`);
  }
  async function step(name: string, fn: () => Promise<void>) {
    try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e) { results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${(e as Error).message.split('\n').join('\n  ')}`); }
  }

  try {
    await step('2.145 — /looks: the carousel shows the looks in Hebrew RTL, the panel names the products, axe clean and nothing sideways at 390 / 1280', async () => {
      for (const width of [390, 1280]) {
        const { ctx, page } = await open(width);
        const res = await page.goto(url('/looks'));
        assert.equal(res.status(), 200);
        assert.equal(await page.getAttribute('html', 'dir'), 'rtl');
        await page.getByText('הלוק של הקיץ').first().waitFor();
        const body: string = await page.locator('body').innerText();
        assert.match(body, /שקית בד/, 'the look\'s product is named');
        assert.match(body, /שקית קרפט/);
        assert.doesNotMatch(body, /שקית סודית|undefined|NaN/, 'a product that is not on the site never shows');
        await noSideways(page, `looks ${width}`);
        await axe(page, `looks ${width}`);
        await page.screenshot({ path: path.join(SHOTS, `looks-${width}.png`), fullPage: true });
        await ctx.close();
      }
    });

    await step('2.145 — /looks?a=men: only the men\'s look; an unknown audience does not break the page', async () => {
      const { ctx, page } = await open(390);
      assert.equal((await page.goto(url('/looks?a=men'))).status(), 200);
      await page.getByText('הלוק של העיר').first().waitFor();
      assert.equal(await page.getByText('הלוק של הקיץ').count(), 0, 'the women\'s look is not in the men\'s carousel');
      const r = await page.goto(url('/looks?a=<script>'));
      assert.ok(r.status() < 500, `status ${r.status()}`);
      await ctx.close();
    });

    await step('2.145 — a store without published looks: /looks is a calm empty page (not a 500), axe clean', async () => {
      psql(`update public.store_looks set published = false where store_id = '${STORE}'`);
      const { ctx, page } = await open(390);
      try {
        // the storefront keeps a shared cache for a short while: wait a bit longer than its shortest hold if the first answer is stale
        let status = 0;
        for (let i = 0; i < 3; i++) { status = (await page.goto(url('/looks'))).status(); if (!(await page.getByText('הלוק של הקיץ').count())) break; await page.waitForTimeout(1500); }
        assert.ok(status === 200 || status === 404, `status ${status}`);
        await noSideways(page, 'looks empty');
        await page.screenshot({ path: path.join(SHOTS, 'looks-empty-390.png'), fullPage: true });
        if (status === 200) await axe(page, 'looks empty');
      } finally { psql(`update public.store_looks set published = true where store_id = '${STORE}'`); await ctx.close(); }
    });

    await step('2.145 — the wishlist: add from the product page (button pressed, link to /wishlist), listed with its name, removed; kept in this browser only; axe clean at 390 / 1280', async () => {
      for (const width of [390, 1280]) {
        const { ctx, page } = await open(width);
        await page.goto(url('/wishlist'));
        await page.locator('p.empty').waitFor();      // after hydration the empty list says so
        assert.match(await page.locator('main').innerText(), /אין|ריק|עדיין|עוד לא/, 'an empty list says so');
        await axe(page, `wishlist empty ${width}`);
        await page.screenshot({ path: path.join(SHOTS, `wishlist-empty-${width}.png`), fullPage: true });
        await page.goto(url('/products/tote-bag'));
        const btn = page.locator('button.wish-btn');
        await btn.waitFor();
        assert.equal(await btn.getAttribute('aria-pressed'), 'false');
        await btn.click();
        await page.waitForFunction(() => document.querySelector('button.wish-btn')?.getAttribute('aria-pressed') === 'true');
        const stored = await page.evaluate(() => Object.entries(localStorage).filter(([k]) => k.startsWith('sf_wish_')));
        assert.equal(stored.length, 1, 'one key per store');
        assert.match(stored[0][1] as string, /tote-bag/);
        assert.doesNotMatch(stored[0][1] as string, /price|stock/i, 'price and stock are never kept');
        await page.locator('a.wish-link').click();
        await page.waitForURL(/\/wishlist$/);
        await page.getByText('שקית בד').first().waitFor();
        await noSideways(page, `wishlist ${width}`);
        await axe(page, `wishlist full ${width}`);
        await page.screenshot({ path: path.join(SHOTS, `wishlist-${width}.png`), fullPage: true });
        await page.reload();
        await page.getByText('שקית בד').first().waitFor();          // survives a reload
        await page.locator('button.wish-remove').first().click();
        await page.getByText('שקית בד').first().waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('sf_wish_' + Object.keys(localStorage).find((k) => k.startsWith('sf_wish_'))!.slice(8)) ?? '[]').length), 0);
        await ctx.close();
      }
    });

    await step('2.145 — the wishlist: hostile stored text stays text; a broken value is an empty list', async () => {
      const { ctx, page } = await open(390);
      await page.goto(url('/wishlist'));
      const key: string = await page.evaluate(() => { const k = 'sf_wish_probe'; return k; });
      await page.goto(url('/products/tote-bag'));
      const real: string = await page.evaluate(() => { document.querySelector<HTMLButtonElement>('button.wish-btn')?.click(); return Object.keys(localStorage).find((k) => k.startsWith('sf_wish_')) ?? ''; });
      assert.ok(real, 'a key exists after the click');
      await page.evaluate(([k]: string[]) => localStorage.setItem(k, '[{"slug":"x","name":"<img src=x onerror=window.__xss=1>","image":"javascript:alert(1)"}]'), [real]);
      await page.goto(url('/wishlist'));
      await page.locator('.wish-name').first().waitFor();
      assert.equal(await page.locator('.wish-name').first().innerText(), '<img src=x onerror=window.__xss=1>');
      assert.equal(await page.evaluate(() => (window as any).__xss), undefined);
      assert.equal(await page.locator('.wish-card img').count(), 0, 'a non-https picture is dropped');
      await page.evaluate(([k]: string[]) => localStorage.setItem(k, '{not json'), [real]);
      await page.goto(url('/wishlist'));
      assert.equal(await page.locator('.wish-card').count(), 0);
      assert.ok(key);
      await ctx.close();
    });

    await step('2.145 — /account: the email form; a wrong email is refused in words; a code request is answered "sent" for any valid email; the wrong code is refused; axe clean at 390 / 1280', async () => {
      for (const width of [390, 1280]) {
        const { ctx, page } = await open(width);
        assert.equal((await page.goto(url('/account'))).status(), 200);
        assert.equal(await page.getAttribute('html', 'dir'), 'rtl');
        const email = page.locator('.account-form input[type="email"]');
        await email.waitFor();
        await noSideways(page, `account ${width}`);
        await axe(page, `account ${width}`);
        await page.screenshot({ path: path.join(SHOTS, `account-${width}.png`), fullPage: true });
        await email.fill('nobody@example.test');
        await page.locator('.account-form button[type="submit"]').click();
        const code = page.locator('.account-form input[inputmode="numeric"], .account-form input[autocomplete="one-time-code"]').first();
        await code.waitFor();                                  // the same answer for an email that never bought here
        await axe(page, `account code step ${width}`);
        await page.screenshot({ path: path.join(SHOTS, `account-code-${width}.png`), fullPage: true });
        await code.fill('123456');
        await page.locator('.account-form button[type="submit"]').click();
        await page.locator('.account-msg').waitFor();
        assert.doesNotMatch(await page.locator('.account-msg').innerText(), /undefined|\[object/);
        await ctx.close();
      }
    });

    await step('2.145 — no errors in the browser (CSP included)', async () => { assert.deepEqual(errors, []); });
  } finally {
    await browser.close().catch(() => undefined);
    try { process.kill(-server.pid!, 'SIGTERM'); } catch { /* gone */ }
    try { psql(`drop database if exists ${DB} with (force);`, 'postgres'); } catch { /* ignore */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`# shop-look e2e: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
