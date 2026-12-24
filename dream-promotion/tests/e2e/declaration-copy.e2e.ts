/**
 * 2.147 in a real browser (Chromium via Playwright), against the in-memory Supabase of fake-supabase.ts: from the client card
 * "fill here, on the tablet" (a new tab, /h/<token>?here=1) → signing → the card shows it → "a copy on WhatsApp" → the
 * customer (not signed in) opens /hc/<token>, saves the file; a customer without a phone; an expired link. The server routes
 * are the real ones, run here in the test's process on the same in-memory tables. axe (WCAG A/AA) on /hc and /h.
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/declaration-copy.e2e.ts  (a UTF-8 locale, else Chromium names a Hebrew file "download"; starts `next dev` on port 3251)   Screenshots: COPY_SHOTS=<dir>.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { fakeDb } from '../fakedb';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_COPY_PORT ?? 3251);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.COPY_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000002c1';
const OWNER = 'a0000000-0000-4000-8000-0000000002c1';
const NOA = 'd0000000-0000-4000-8000-0000000002c1';
const DANA = 'd0000000-0000-4000-8000-0000000002c2';
const LASER = 'e0000000-0000-4000-8000-0000000002c1';
const TPL = 'f0000000-0000-4000-8000-0000000002c1';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  const lead = (id: string, name: string, phone: string) => ({ ...base, id, name, phone, source: 'ידני', status: 'נסגר', date: '2026-01-01', tags: [], value: 0, notes: '' });
  return {
    brands: [{ ...base, name: 'קליניקת בדיקה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    businesses: [{ id: BIZ, name: 'קליניקת בדיקה', status: 'active', paid_until: null, grace_days: 0 }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    profiles: [{ id: OWNER, is_super_admin: false }],
    leads: [lead(NOA, 'נועה בדיקה', '050-0000011'), lead(DANA, 'דנה בדיקה', '')],
    treatment_types: [{ id: LASER, business_id: BIZ, name: 'לייזר', active: true, sort: 0 }],
    client_treatments: [],
    declaration_templates: [{ id: TPL, family_id: TPL, business_id: BIZ, title: 'הצהרת בריאות ללייזר', treatment_type_ids: [LASER], version: 1, status: 'approved', valid_days: 365,
      fields: [{ key: 'chronic', type: 'yesno', label: 'האם את/ה סובל/ת ממחלה כרונית?', required: true }], acks: ['ידוע לי שהתוצאות אינן מובטחות'], created_at: '2026-01-01T00:00:00Z' }],
    declaration_requests: [], declarations: [], declaration_copy_links: [],
    lead_activities: [], appointments: [], booking_services: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [],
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

async function main() {
  const axePath = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axePath, 'axe-core is missing — run `npm ci` in storefront/');
  const axeSrc = readFileSync(axePath!, 'utf8');
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  assert.ok(/utf-?8/i.test(process.env.LC_ALL || process.env.LANG || ''), 'run with LC_ALL=C.UTF-8 — Chromium needs it for Hebrew file names');
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean }[] = [];
  const notes: string[] = [];
  let browser: any;
  try {
    await waitForServer(dev);
    browser = await chromium.launch();
    for (const p of ['/leads', '/h/x', '/hc/x']) for (let i = 0; i < 3; i++) if (await fetch(`${BASE}${p}`).then((r) => r.ok, () => false)) break;
    const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@clinic.example.test' });

    // ---- the real routes, here, on a service-role client of the same tables ----
    const files = new Map<string, Buffer>();
    (globalThis as any).__DP_TEST_ADMIN_DB__ = {
      // signed_at / valid_until are set by the database's trigger (migration 4100) — stood in for here
      from: (t: string) => fakeDb(fake.tables, { onInsert: (table, row) => {
        if (table === 'declarations') { row.signed_at = new Date().toISOString(); row.valid_until = new Date(Date.now() + 365 * 86_400_000).toISOString().slice(0, 10); }
        return null;
      } }).from(t),
      auth: { getUser: async () => ({ data: { user: { id: OWNER } } }) },
      // 2.157.0: before migration 9200 — no second factor on /hc (link_factor_check missing, as the database answers then)
      rpc: async (fn: string) => (fn.startsWith('link_factor') ? { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fn}` } }
        : { data: fn === 'business_for_user' ? BIZ : fn === 'client_files_allowed_for' || fn === 'client_file_owner_for' ? true : null, error: null }),
      storage: { from: () => ({
        upload: async (p: string, b: Uint8Array) => { files.set(p, Buffer.from(b)); return { data: { path: p }, error: null }; },
        remove: async (ps: string[]) => { ps.forEach((p) => files.delete(p)); return { data: [], error: null }; },
        download: async (p: string) => { const f = files.get(p); return f ? { data: new Blob([new Uint8Array(f)]), error: null } : { data: null, error: { message: 'no' } }; },
      }) },
    };
    const card = await import('../../src/app/api/client-file/declarations/route');
    const pub = await import('../../src/app/api/h/[token]/route');
    const copy = await import('../../src/app/api/hc/[token]/route');
    const serve = async (route: any, handler: (req: Request, token: string) => Promise<Response>) => {
      const req = route.request();
      const r = await handler(new Request(req.url(), { method: req.method(), headers: await req.allHeaders(), body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer() }), new URL(req.url()).pathname.split('/')[3]);
      return route.fulfill({ status: r.status, body: Buffer.from(await r.arrayBuffer()), headers: Object.fromEntries(r.headers) });
    };

    const errors: string[] = [];
    const whatsapp: string[] = [];
    async function context(viewport: { width: number; height: number }, signedIn: boolean) {
      const phone = viewport.width < 600;
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: true, ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      if (signedIn) await ctx.addInitScript(([k, v]: string[]) => { try { if (!localStorage.getItem(k)) localStorage.setItem(k, v); } catch { /* about:blank / wa.me */ } }, ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@clinic.example.test'))]);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route('http://sb.test/**', async (route: any) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      });
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'קליניקת בדיקה', state: 'active' }, businesses: [{ id: BIZ, name: 'קליניקת בדיקה', state: 'active' }], superAdmin: false, access: 'full' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה (בדיקה)' } }));
      await ctx.route(`${BASE}/api/client-file/declarations`, (r: any) => serve(r, (req) => card.POST(req)));
      await ctx.route(`${BASE}/api/h/**`, (r: any) => serve(r, (req, token) => (req.method === 'GET' ? pub.GET : pub.POST)(req, { params: Promise.resolve({ token }) })));
      await ctx.route(`${BASE}/api/hc/**`, (r: any) => serve(r, (req, token) => (req.method === 'GET' ? copy.GET : copy.POST)(req, { params: Promise.resolve({ token }) })));
      await ctx.route('https://wa.me/**', (r: any) => { whatsapp.push(r.request().url()); return r.fulfill({ status: 200, body: 'wa', headers: { 'content-type': 'text/plain' } }); });
      ctx.setDefaultTimeout(40_000); ctx.setDefaultNavigationTimeout(180_000);
      ctx.on('page', (p: any) => { p.on('pageerror', (e: Error) => errors.push(e.message)); p.on('dialog', (d: any) => d.accept()); });
      return ctx;
    }

    const step = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
      catch (e: any) { results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}`); }
    };
    const fits = async (p: any, what: string) => {
      const w = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
      assert.ok(w.doc <= w.view + 1, `${what}: sideways scroll ${w.doc} > ${w.view}`);
    };
    const shot = async (p: any, name: string, el?: any) => {
      await p.waitForTimeout(500); await fits(p, name);
      if (el) await el.screenshot({ path: path.join(SHOTS, `${name}.png`) });
      else await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
    };
    const axe = async (p: any, name: string) => {
      await p.evaluate(axeSrc);
      const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.slice(0,3).map(n => n.target.join(' ')).join(' | ')))`);
      console.log(`axe ${name}: ${v.length} violation(s) ${v.join(' ;; ')}`);
      assert.deepEqual(v, [], `axe ${name}`);
    };

    const tablet = await context(DESK, true);
    const page = await tablet.newPage();
    const section = (p: any) => p.locator('div.rounded-2xl', { hasText: '📝 הצהרות בריאות' }).last();
    const openCard = async (p: any, name: string) => {
      await p.goto(`${BASE}/leads`, { waitUntil: 'domcontentloaded' });
      await p.getByRole('button', { name: new RegExp(name) }).first().click({ timeout: 150_000 });
      await section(p).getByRole('button', { name: '📝 שלח הצהרת בריאות' }).waitFor();
    };

    let hPath = '';
    await step('the card: the picker has "fill here, on the tablet"; it opens /h/<token>?here=1 in a new tab', async () => {
      await openCard(page, 'נועה בדיקה');
      await section(page).getByRole('button', { name: '📝 שלח הצהרת בריאות' }).click();
      const chip = section(page).getByRole('button', { name: /הצהרת בריאות ללייזר/ });
      if ((await chip.getAttribute('aria-pressed')) !== 'true') await chip.click();
      await section(page).scrollIntoViewIfNeeded();
      await shot(page, 'card-picker-1280', section(page));
      const [tab] = await Promise.all([tablet.waitForEvent('page'), section(page).getByRole('button', { name: '📝 מילוי כאן, בטאבלט' }).click()]);
      await tab.waitForURL(/\/h\/[0-9a-f]{64}\?here=1$/);
      hPath = new URL(tab.url()).pathname;
      await tab.setViewportSize(PHONE);
      await tab.getByRole('radio', { name: 'לא' }).click({ timeout: 150_000 });
      await tab.getByRole('checkbox', { name: 'ידוע לי שהתוצאות אינן מובטחות' }).check();
      await tab.getByLabel('שם מלא').fill('נועה בדיקה');
      const c = tab.getByRole('img', { name: /משטח חתימה/ });
      await c.scrollIntoViewIfNeeded();
      const b = await c.boundingBox();
      await tab.mouse.move(b.x + 30, b.y + b.height * 0.7); await tab.mouse.down();
      for (let i = 1; i <= 12; i++) await tab.mouse.move(b.x + 30 + i * (b.width - 60) / 12, b.y + b.height * (0.7 - 0.4 * Math.sin(i / 2)), { steps: 2 });
      await tab.mouse.up();
      await tab.getByRole('checkbox').last().check();
      await tab.getByRole('button', { name: 'חתום/י ושלח/י' }).click();
      await tab.getByText('תודה, ההצהרה נחתמה ונשמרה').waitFor();
      assert.equal(await tab.getByRole('button', { name: /הורדת עותק/ }).count(), 0, 'no copy is saved on the tablet');
      await shot(tab, 'h-here-signed-390');
      await axe(tab, 'h?here=1 signed');
      await tab.setViewportSize(DESK);
      await shot(tab, 'h-here-signed-1280');
      await tab.close();
      assert.equal(fake.tables.declarations.length, 1);
    });

    let hcPath = '';
    await step('back on the card (focus) the signed one shows; "a copy on WhatsApp" opens wa.me with the link', async () => {
      await page.bringToFront();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      const send = section(page).getByRole('button', { name: '📲 העתק בוואטסאפ' });
      await send.waitFor();
      const [tab] = await Promise.all([tablet.waitForEvent('page'), send.click()]);
      await section(page).getByText('נפתח וואטסאפ עם ההעתק').waitFor();
      for (let i = 0; i < 40 && !whatsapp.length; i++) await page.waitForTimeout(250);
      assert.ok(whatsapp.length, 'wa.me was opened');
      const u = new URL(whatsapp.at(-1)!);
      assert.equal(u.pathname, '/972500000011');
      const text = u.searchParams.get('text')!;
      console.log(`  message: ${JSON.stringify(text)}`);
      hcPath = /\/hc\/[0-9a-f]{64}/.exec(text)![0];
      await tab.close();
      await section(page).scrollIntoViewIfNeeded();
      await shot(page, 'card-signed-1280', section(page));
    });

    await step('the card on a phone: the picker and the signed row fit 390px', async () => {
      const m = await context(PHONE, true);
      const p = await m.newPage();
      await openCard(p, 'נועה בדיקה');
      await section(p).scrollIntoViewIfNeeded();
      await shot(p, 'card-signed-390', section(p));
      // the signed row on a phone: how much width is left for its name, with the new button and without it
      const row = section(p).locator('li', { hasText: 'גרסה' }).first();
      const measure = () => row.evaluate((li: HTMLElement) => {
        const [text, ...buttons] = Array.from(li.children) as HTMLElement[];
        const t = text.getBoundingClientRect();
        return { row: Math.round(li.getBoundingClientRect().width), text: Math.round(t.width), height: Math.round(li.getBoundingClientRect().height),
          overlap: buttons.some((b) => { const r = b.getBoundingClientRect(); return r.right > t.left + 1 && r.left < t.right - 1 && r.bottom > t.top && r.top < t.bottom; }),
          spills: text.scrollWidth > text.clientWidth + 1 };
      });
      const withCopy = await measure();
      notes.push(`signed row at 390, with the copy button: ${JSON.stringify(withCopy)}`);
      await row.evaluate((li: HTMLElement) => (li.lastElementChild as HTMLElement).remove());
      notes.push(`signed row at 390, without it (as before 2.147): ${JSON.stringify(await measure())}`);
      if (process.env.COPY_BEFORE) await row.screenshot({ path: process.env.COPY_BEFORE });
      await section(p).getByRole('button', { name: '📝 שלח הצהרת בריאות' }).click();
      await section(p).scrollIntoViewIfNeeded();
      await shot(p, 'card-picker-390', section(p));
      await m.close();
      assert.ok(!withCopy.spills && withCopy.text >= 100, `the signed declaration's name has room on a phone (it got ${withCopy.text}px, the row ${withCopy.height}px high)`);
    });

    await step('the customer, not signed in: /hc/<token> on a phone and a desktop — axe, save the file, open it', async () => {
      for (const [vp, tag] of [[PHONE, '390'], [DESK, '1280']] as const) {
        const c = await context(vp, false);
        const p = await c.newPage();
        const res = await p.goto(`${BASE}${hcPath}`);
        notes.push(`/hc page headers: x-frame-options=${res.headers()['x-frame-options'] ?? '-'} csp=${res.headers()['content-security-policy'] ? 'yes' : '-'} x-robots-tag=${res.headers()['x-robots-tag'] ?? '-'} referrer-policy=${res.headers()['referrer-policy'] ?? '-'}`);
        const h = await fetch(`${BASE}${hPath}`);
        notes.push(`/h page headers (compare): x-frame-options=${h.headers.get('x-frame-options') ?? '-'} csp=${h.headers.get('content-security-policy') ? 'yes' : '-'} x-robots-tag=${h.headers.get('x-robots-tag') ?? '-'} referrer-policy=${h.headers.get('referrer-policy') ?? '-'}`);
        await p.getByRole('heading', { name: 'העתק: הצהרת בריאות ללייזר' }).waitFor({ timeout: 150_000 });
        assert.equal(new URL(p.url()).pathname, hcPath, 'no redirect to a sign-in');
        assert.equal(await p.getByText('נועה').count(), 0, 'the page does not name the customer');
        await shot(p, `hc-${tag}`);
        await axe(p, `hc ${tag}`);
        // 2.147 after review: one button, a download (a blob: navigation fails in WhatsApp's in-app browsers) — twice, each counted
        for (let k = 0; k < 2; k++) {
          const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'הורדת ההעתק (PDF)' }).click()]);
          assert.equal(dl.suggestedFilename(), 'הצהרת בריאות ללייזר.pdf');
          assert.equal(readFileSync(await dl.path()).subarray(0, 5).toString(), '%PDF-');
        }
        await c.close();
      }
      assert.equal(fake.tables.declaration_copy_links[0].open_count, 4);
    });

    await step('an expired link and an unknown one: a Hebrew message, no buttons', async () => {
      const c = await context(PHONE, false);
      const p = await c.newPage();
      fake.tables.declaration_copy_links[0].expires_at = new Date(Date.now() - 1000).toISOString();
      await p.goto(`${BASE}${hcPath}`);
      await p.getByText('הקישור להעתק פג').waitFor();
      assert.equal(await p.getByRole('button', { name: 'הורדת ההעתק (PDF)' }).count(), 0);
      await shot(p, 'hc-expired-390');
      await axe(p, 'hc expired');
      await p.goto(`${BASE}/hc/${'0'.repeat(64)}`);
      await p.getByText('הקישור לא נמצא').waitFor();
      await c.close();
    });

    await step('a customer without a phone: "to which number?" first (no window, no link); then WhatsApp to the number typed', async () => {
      const d: Record<string, any> = { ...fake.tables.declarations[0], id: crypto.randomUUID(), lead_id: DANA };
      d.pdf_path = `${BIZ}/${DANA}/declarations/x.pdf`;
      files.set(d.pdf_path, Buffer.from('%PDF-x'));
      fake.tables.declarations.push(d);
      await openCard(page, 'דנה בדיקה');
      const before = tablet.pages().length, links = fake.tables.declaration_copy_links.length;
      await section(page).getByRole('button', { name: '📲 העתק בוואטסאפ' }).click();
      // 2.157.0: the copy opens only with the last 4 digits of the phone it was sent to — so the number is asked first
      const ask = page.getByTestId('phone-ask');
      await ask.getByRole('heading', { name: 'לאיזה מספר נשלח הקישור?' }).waitFor();
      assert.equal(tablet.pages().length, before, 'no window before the number');
      assert.equal(fake.tables.declaration_copy_links.length, links, 'no link before the number');
      await shot(page, 'card-no-phone-ask-1280');
      await ask.getByLabel('מספר הטלפון').fill('050-0000019');
      const [tab] = await Promise.all([tablet.waitForEvent('page'), ask.getByRole('button', { name: 'שליחת הקישור' }).click()]);
      await section(page).getByText('נפתח וואטסאפ עם ההעתק').waitFor();
      for (let i = 0; i < 40 && !whatsapp.some((w) => w.includes('/972500000019')); i++) await page.waitForTimeout(250);
      assert.equal(new URL(whatsapp.at(-1)!).pathname, '/972500000019', 'WhatsApp to the number typed');
      assert.equal(await ask.count(), 0, 'the question is closed');
      await tab.close();
      await section(page).scrollIntoViewIfNeeded();
      await shot(page, 'card-no-phone-1280', section(page));
      await page.waitForTimeout(1500);
      notes.push(`activities of the customer without a phone: ${JSON.stringify(fake.tables.lead_activities.filter((a) => a.lead_id === DANA).map((a) => [a.type ?? a.kind, a.text ?? a.note ?? a.body]))}`);
    });

    if (errors.length) { results.push({ name: 'page errors', ok: false }); console.log(`page errors:\n${[...new Set(errors)].join('\n')}`); }
  } finally {
    await browser?.close();
    try { process.kill(-dev.pid!); } catch { /* gone */ }
  }
  console.log(notes.join('\n'));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
