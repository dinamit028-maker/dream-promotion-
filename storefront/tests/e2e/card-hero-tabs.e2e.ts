/**
 * 2.146 QA — the hero's focus point (hero-focus-left / -right → object-position 20% / 80% on a phone), the product card's second picture
 * (.card-img2: seen under a mouse hover only, never on a touch screen, no fade for reduced motion, axe clean) and the looks tabs (an
 * audience tab only when it has a look; the open tab always). REAL Postgres (every migration incl. 8800 + seed.sql).
 * Standalone (database sf_e2e_146, port 3243): it does not touch storefront.e2e.ts.
 *
 * Run: npm run build && npx tsx tests/e2e/card-hero-tabs.e2e.ts   Screenshots: CARD_HERO_SHOTS=<dir> (default tests/e2e/shots)   (needs the local Postgres 16 and the preinstalled Chromium)
 * Screenshots: CARD_HERO_SHOTS=<dir> (default tests/e2e/shots, not committed).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import { makeRevalidateToken } from '../../src/lib/preview';

const ROOT = path.resolve(__dirname, '../..');
const MIGRATIONS = path.resolve(ROOT, '../dream-promotion/supabase/migrations');
const SHIM = path.resolve(ROOT, '../dream-promotion/tests/sql/supabase-shim.sql');
const PORT = Number(process.env.CARD_HERO_PORT ?? 3243);
const DB = 'sf_e2e_146';
const SHOTS = process.env.CARD_HERO_SHOTS ?? path.join(__dirname, 'shots');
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

  const SECRET = 'e2e-preview-secret-0123456789abcdef';
  const refresh = () => new Promise<void>((resolve, reject) => {
    const body = JSON.stringify({ token: makeRevalidateToken(STORE, SECRET, Date.now() / 1000 + 60) });
    const rq = http.request({ host: '127.0.0.1', port: PORT, path: '/api/revalidate', method: 'POST',
      headers: { host: `platform.test:${PORT}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      res.resume(); res.on('end', () => (res.statusCode === 200 ? resolve() : reject(new Error(`revalidate ${res.statusCode}`))));
    });
    rq.on('error', reject); rq.end(body);
  });
  let versions = 0;
  const setHero = async (settings: Record<string, unknown>) => {
    const theme = { colors: { primary: '#0a3d62' }, sections: [{ id: 'hero', variant: 'full-image', settings: { title: 'שקיות FollowMe', image: IMG('hero'), alt: 'באנר', ...settings } }] };
    // a published version is never edited: each state is a new version, published (as the dashboard does)
    const id = `aaaaaaaa-0000-4000-8000-0000000014${String(++versions).padStart(2, '0')}`;
    psql(`delete from public.store_theme_versions where store_id = '${STORE}' and status = 'draft';
          insert into public.store_theme_versions (id, store_id, template, settings) values ('${id}', '${STORE}', 'bags', '${JSON.stringify(theme).replace(/'/g, "''")}');
          select public.store_publish_theme('${id}');`);
    await refresh();
  };
  const pos = (page: any) => page.locator('section.hero .hero-img').evaluate((el: HTMLElement) => getComputedStyle(el).objectPosition);

  try {
    await step('2.146 — hero focus: left → 20%, right → 80%, none → the same as before (no class); the class only with the business\'s own picture; at 390', async () => {
      const { ctx, page } = await open(390);
      try {
        await setHero({});
        await page.goto(url('/'));
        await page.locator('section.hero .hero-img').waitFor();
        const base = await pos(page);
        assert.equal(await page.locator('section.hero').evaluate((e: HTMLElement) => /hero-focus/.test(e.className)), false, 'no focus → no class');
        await page.screenshot({ path: path.join(SHOTS, 'hero-focus-none-390.png') });
        for (const [focus, want] of [['left', '20%'], ['right', '80%']] as const) {
          await setHero({ focus });
          await page.goto(url('/'));
          await page.locator(`section.hero.hero-focus-${focus} .hero-img`).waitFor();
          assert.ok((await pos(page)).startsWith(want), `${focus}: ${await pos(page)}`);
          await page.screenshot({ path: path.join(SHOTS, `hero-focus-${focus}-390.png`) });
        }
        await setHero({ focus: 'center' });
        await page.goto(url('/'));
        await page.locator('section.hero .hero-img').waitFor();
        assert.equal(await pos(page), base, 'center is the look of before');
        assert.equal(await page.locator('section.hero').evaluate((e: HTMLElement) => /hero-focus/.test(e.className)), false);
        await setHero({ focus: 'diagonal' });
        await page.goto(url('/'));
        await page.locator('section.hero .hero-img').waitFor();
        assert.equal(await pos(page), base, 'a value that is not in the list is ignored');
        await setHero({ focus: 'left', image: '' });                      // no picture of its own: the kit's — the focus does nothing
        await page.goto(url('/'));
        await page.locator('section.hero').waitFor();
        assert.equal(await page.locator('section.hero').evaluate((e: HTMLElement) => /hero-focus/.test(e.className)), false, 'no class without the business\'s picture');
        await setHero({ focus: 'left' });
        await page.goto(url('/'));
        await noSideways(page, 'hero focus');
        await axe(page, 'hero focus 390');
      } finally { await ctx.close(); }
    });

    const card = (page: any) => page.locator('a.card-link', { hasText: 'שקית בד' }).first();
    await step('2.146 — card second picture, computer: hidden by default (opacity 0), seen on hover and on keyboard focus, a fade; the markup is a decoration (alt=""); axe clean', async () => {
      const { ctx, page } = await open(1280);
      try {
        await page.goto(url('/collections/all'));
        const c = card(page);
        await c.waitFor();
        const img2 = c.locator('img.card-img2');
        assert.equal(await img2.count(), 1, 'a card with two pictures has one second picture');
        assert.equal(await img2.getAttribute('alt'), '');
        assert.equal(await img2.getAttribute('loading'), 'lazy');
        assert.equal(await c.locator('img.card-img2').evaluate((e: HTMLElement) => getComputedStyle(e).opacity), '0');
        await page.locator('a.card-link', { hasText: 'שקית קרפט' }).first().waitFor();
        assert.equal(await page.locator('a.card-link', { hasText: 'שקית קרפט' }).locator('img.card-img2').count(), 0, 'a card with one picture has no second one');
        await c.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOTS, 'card-before-hover-1280.png') });
        await axe(page, 'card list 1280');
        await c.hover();
        await page.waitForFunction(() => getComputedStyle(document.querySelector('a.card-link:hover img.card-img2')!).opacity === '1');
        assert.equal(await img2.evaluate((e: HTMLElement) => getComputedStyle(e).visibility), 'visible');
        await page.screenshot({ path: path.join(SHOTS, 'card-hover-1280.png') });
        await page.mouse.move(2, 2);
        await page.waitForFunction(() => getComputedStyle(document.querySelector('a.card-link img.card-img2')!).opacity === '0');
        await c.focus();
        await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
        const focused = await c.evaluate((e: HTMLElement) => e.matches(':focus-visible'));
        if (focused) await page.waitForFunction(() => getComputedStyle(document.querySelector('a.card-link:focus-visible img.card-img2')!).opacity === '1');
        assert.ok(focused, 'the card took keyboard focus');
      } finally { await ctx.close(); }
    });

    await step('2.146 — card second picture, reduced motion: no transition (a change at once)', async () => {
      const { ctx, page } = await open(1280);
      try {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(url('/collections/all'));
        const d = await card(page).locator('img.card-img2').evaluate((e: HTMLElement) => getComputedStyle(e).transitionDuration);
        assert.ok(/^0s(, 0s)*$/.test(d), `transition-duration ${d}`);
      } finally { await ctx.close(); }
    });

    await step('2.146 — card second picture, a phone (touch): display none, never fetched; the card as before; axe clean at 390', async () => {
      const { ctx, page } = await open(390);
      const fetched: string[] = [];
      page.on('request', (r: any) => { if (/tote-2/.test(r.url())) fetched.push(r.url()); });
      try {
        await page.goto(url('/collections/all'));
        const c = card(page);
        await c.waitFor();
        assert.equal(await c.locator('img.card-img2').evaluate((e: HTMLElement) => getComputedStyle(e).display), 'none');
        await c.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
        assert.deepEqual(fetched, [], 'a picture nobody sees is not loaded');
        await noSideways(page, 'cards 390');
        await axe(page, 'card list 390');
        await page.screenshot({ path: path.join(SHOTS, 'card-phone-390.png'), fullPage: true });
      } finally { await ctx.close(); }
    });

    await step('2.146 — looks tabs: only men\'s looks → "הכול" + "גברים"; ?a=women also shows "נשים" (the open one) with the empty message; all tabs when there are looks for both', async () => {
      const { ctx, page } = await open(390);
      const tabs = async () => (await page.locator('.looks-tab').allInnerTexts()).map((x: string) => x.trim());
      try {
        psql(`update public.store_looks set published = false where id = 'aaaaaaaa-0000-4000-8000-0000000001a1'`);   // the women's look
        await refresh();
        await page.goto(url('/looks'));
        await page.locator('.looks-tab').first().waitFor();
        assert.deepEqual(await tabs(), ['הכול', 'גברים']);
        await page.screenshot({ path: path.join(SHOTS, 'looks-tabs-men-only-390.png'), fullPage: true });
        await page.goto(url('/looks?a=women'));
        await page.locator('.looks-tab-on').waitFor();
        assert.deepEqual(await tabs(), ['הכול', 'נשים', 'גברים']);
        assert.equal((await page.locator('.looks-tab-on').innerText()).trim(), 'נשים');
        assert.equal(await page.locator('p.empty').count(), 1, 'the empty message');
        await page.screenshot({ path: path.join(SHOTS, 'looks-tabs-women-empty-390.png'), fullPage: true });
        await axe(page, 'looks tabs women empty');
        await page.goto(url('/looks?a=men'));
        await page.locator('.looks-tab-on').waitFor();
        assert.deepEqual(await tabs(), ['הכול', 'גברים']);
        await page.getByText('הלוק של העיר').first().waitFor();
      } finally {
        psql(`update public.store_looks set published = true`); await refresh();
        await ctx.close();
      }
      const { ctx: c2, page: p2 } = await open(1280);
      try {
        await p2.goto(url('/looks'));
        await p2.locator('.looks-tab').first().waitFor();
        assert.deepEqual((await p2.locator('.looks-tab').allInnerTexts()).map((x: string) => x.trim()), ['הכול', 'נשים', 'גברים']);
        await axe(p2, 'looks tabs 1280');
        await p2.screenshot({ path: path.join(SHOTS, 'looks-tabs-1280.png'), fullPage: true });
      } finally { await c2.close(); }
    });

    await step('2.146 — no errors in the browser (CSP included)', async () => { assert.deepEqual(errors, []); });
  } finally {
    await browser.close().catch(() => undefined);
    try { process.kill(-server.pid!, 'SIGTERM'); } catch { /* gone */ }
    try { psql(`drop database if exists ${DB} with (force);`, 'postgres'); } catch { /* ignore */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`# card-hero-tabs e2e: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
