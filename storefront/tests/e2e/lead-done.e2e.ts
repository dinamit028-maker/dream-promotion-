/**
 * 2.157.1 — after a lead is sent the form is replaced by a short note: the note must be on the screen and have the focus
 * (not left above a shopper who now looks at the footer). A rich page that ends with ":::form" and the contact section of the
 * home page, on a phone (390x844) and a narrow computer window (890x700). The real /api/lead of a local build against a local
 * Postgres (every migration + tests/e2e/seed.sql) — no network, no real store.
 * Standalone (its own database sf_e2e_leaddone and port 3243).
 *
 * Run: npm run build && npx tsx tests/e2e/lead-done.e2e.ts   (needs the local Postgres 16 and the preinstalled Chromium)
 * Screenshots: LEAD_DONE_SHOTS=<dir> (default tests/e2e/shots, not committed).
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { makePreviewToken } from '../../src/lib/preview';

const ROOT = path.resolve(__dirname, '../..');
const MIGRATIONS = path.resolve(ROOT, '../dream-promotion/supabase/migrations');
const SHIM = path.resolve(ROOT, '../dream-promotion/tests/sql/supabase-shim.sql');
const PORT = Number(process.env.LEAD_DONE_PORT ?? 3243);
const DB = 'sf_e2e_leaddone';
const SHOTS = process.env.LEAD_DONE_SHOTS ?? path.join(__dirname, 'shots');
const SECRET = 'e2e-preview-secret-0123456789abcdef';
const STORE = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const SENT = 'הפנייה התקבלה. נחזור אליכם בהקדם.';
const url = (p = '/') => `http://followme.test:${PORT}${p}`;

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
  // a page whose form is its last part: nothing but the footer under it
  const body = [...Array.from({ length: 12 }, (_, i) => `פסקה ${i + 1} על הטיפול, כדי שהעמוד יהיה ארוך מהמסך.`), ':::form לייזר'].join('\n\n');
  psql(`insert into public.store_pages (store_id, kind, slug, title, body, published) values ('${STORE}', 'page', 'laser', 'לייזר', '${body}', true)`);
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
    STOREFRONT_PREVIEW_SECRET: SECRET, STOREFRONT_PLATFORM_HOSTS: 'platform.test',
    STORE_ROOT_DOMAIN: 'stores.test', STORE_MEDIA_BASE: 'https://cdn.test/storage/v1/object/public/store-media/',
  });
  await waitFor(server, /Ready|started server|Local:/i, 'next start');
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const browser = await chromium.launch({ args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
  const results: boolean[] = [];
  let ip = 0;

  try {
    const pages = [
      { what: 'rich-page', open: async (page: any) => { await page.goto(url('/pages/laser')); } },
      { what: 'home-contact', open: async (page: any) => {
        await page.goto(url(`/?preview=${encodeURIComponent(makePreviewToken(STORE, SECRET, Date.now() / 1000 + 3600))}`));
        await page.goto(url('/?kit=combined-business&kitmode=full'));
      } },
    ];
    for (const { what, open } of pages) {
      for (const [width, height] of [[390, 844], [890, 700]]) {
        const name = `2.157.1 — ${what} ${width}x${height}: the sent note is on the screen and focused`;
        const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, isMobile: width < 700, hasTouch: width < 700, locale: 'he-IL',
          extraHTTPHeaders: { 'x-forwarded-for': `203.0.113.${++ip}` } });
        try {
          await ctx.route('https://cdn.test/**', (r: any) => r.fulfill({ status: 200, contentType: 'image/png', body: png }));
          const page = await ctx.newPage();
          const errors: string[] = [];
          page.on('pageerror', (e: Error) => errors.push(e.message));
          await open(page);
          await page.waitForLoadState('networkidle');
          await page.getByRole('button', { name: 'דחייה' }).click({ timeout: 3000 }).catch(() => {});   // the cookies dialog, if shown
          const form = page.locator('form.lead-form');
          await form.getByLabel('שם').fill('בדיקה');
          await form.getByLabel('טלפון').fill('0500000001');
          await form.getByRole('button', { name: 'שליחה' }).click();
          const note = page.locator('.lead-done');
          await note.waitFor();
          assert.equal((await note.innerText()).trim(), SENT);
          // the scroll may be animated: first wait until the page stands still (the same position for 20 frames)
          await page.evaluate(async () => {
            let last = -1, still = 0;
            for (let i = 0; i < 600 && still < 20; i++) {
              await new Promise((r) => requestAnimationFrame(r));
              still = window.scrollY === last ? still + 1 : 0;
              last = window.scrollY;
            }
          });
          // then: the whole note in the window, its top and bottom not covered (the sticky header), and focused
          await page.waitForFunction(() => {
            const el = document.querySelector('.lead-done') as HTMLElement;
            const r = el.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth
              && [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y))) && document.activeElement === el;
          }, undefined, { timeout: 5000 }).catch(async () => {
            const at = await note.evaluate((el: HTMLElement) => ({ top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, window: innerHeight, focused: document.activeElement === el }));
            assert.fail(`the note is off screen or not focused: ${JSON.stringify(at)}`);
          });
          const [sw, cw] = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
          assert.ok(sw <= cw + 1, `sideways scroll (${sw} > ${cw})`);
          assert.deepEqual(errors, []);
          await page.screenshot({ path: path.join(SHOTS, `lead-done-${what}-${width}.png`) });
          results.push(true); console.log(`ok - ${name}`);
        } catch (e) {
          results.push(false); console.log(`not ok - ${name}\n  ${(e as Error).message.split('\n').join('\n  ')}`);
          await ctx.pages()[0]?.screenshot({ path: path.join(SHOTS, `lead-done-FAIL-${what}-${width}.png`) });
        } finally { await ctx.close(); }
      }
    }
  } finally {
    await browser.close();
    try { process.kill(-server.pid!); } catch { server.kill(); }
    psql(`drop database if exists ${DB} with (force);`, 'postgres');
  }
  const ok = results.filter(Boolean).length;
  console.log(`# ${ok}/${results.length} passed`);
  process.exit(ok === results.length && results.length === 4 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
