/**
 * "לידים" (2.150, /leads/inbox) in a real browser (Chromium via Playwright), on a computer and a phone, against the in-memory
 * Supabase of fake-supabase.ts. /api/leads/departments is faked here with the answers the real route gives (a view, "not ready",
 * and the 403 of a calendar member — src/lib/server/lead-departments.ts). Synthetic data only.
 * Clicked through: only real leads; the department cards and the stage counts against the rendered cards; a column per
 * department / one list on a phone; the order in "ממתינים"; a card's lines and buttons; "✓ דיברתי" and "ביטול"; "+ ליד חדש";
 * the choice in the address; ContactSheet and ?lead=; the calendar member; no jump while the departments load; before the
 * migration; axe (WCAG 2.2 A/AA), light and dark.
 *
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/leads-inbox.e2e.ts   (starts `next dev` on port 3271; needs the preinstalled Chromium
 * and axe-core — `npm ci` in storefront/)
 * Screenshots: tests/e2e/shots/leads-inbox-* (not committed; LEADS_INBOX_SHOTS=<dir>).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_INBOX_PORT ?? 3271);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.LEADS_INBOX_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000e1';
const OWNER = 'a0000000-0000-4000-8000-0000000000e1';
const id = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DESK = { width: 1280, height: 900 };
const H = 3_600_000, D = 24 * H;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

type Seed = { n: number; name: string; dept: string | null; status: string; age: number; src?: string | null; tags?: string[]; phone?: string; notes?: string; followup?: string };
const ROWS: Seed[] = [
  { n: 1, name: 'בדיקה אלף', dept: 'men', status: 'חדש', age: 2 * H + 60_000, notes: 'איזה_טיפול?: לייזר גב\nמתי נוח?: בערב\nשאלה שלישית: לא אמורה להופיע' },
  { n: 2, name: 'בדיקה בית', dept: 'men', status: 'פנייה', age: D + 60_000, src: 'site' },
  { n: 3, name: 'בדיקה גימל', dept: 'men', status: 'חדש', age: 10 * D },
  { n: 4, name: 'בדיקה דלת', dept: 'men', status: 'חדש', age: 5 * D },
  { n: 5, name: 'בדיקה תזכורת', dept: 'men', status: 'חדש', age: 20 * D, followup: ago(D) },
  { n: 6, name: 'בדיקה דיברנו', dept: 'men', status: 'נוצר קשר', age: 2 * D },
  { n: 7, name: 'בדיקה מעוניינת', dept: 'women', status: 'מעוניין', age: 3 * D },
  { n: 8, name: 'בדיקה תור', dept: 'women', status: 'נקבע תור', age: 4 * D },
  { n: 9, name: 'בדיקה לקוחה', dept: 'women', status: 'נסגר', age: 30 * D },
  { n: 10, name: 'בדיקה ירדה', dept: 'men', status: 'לא רלוונטי', age: 6 * D },
  { n: 11, name: 'בדיקה בלי טלפון', dept: 'women', status: 'חדש', age: 3 * H + 60_000, phone: '' },
  { n: 12, name: 'בדיקה ותיקה', dept: 'women', status: 'חדש', age: 8 * D, src: 'site' },
  { n: 13, name: 'בדיקה ללא שיוך', dept: null, status: 'חדש', age: 5 * H },
  { n: 14, name: 'בדיקה מחלקה כבויה', dept: 'old', status: 'מעוניין', age: 2 * D },
  { n: 15, name: 'בדיקה ידנית מתויגת', dept: 'women', status: 'חדש', age: D + 2 * H, src: null, tags: ['ליד'] },
  // not leads: a person from the calendar, and a comment
  { n: 16, name: 'אדם מהיומן', dept: null, status: 'חדש', age: H, src: null, tags: [] },
  { n: 17, name: 'תגובה ברשת', dept: null, status: 'חדש', age: H, src: 'meta_social', tags: [] },
];
const nm = (n: number) => ROWS.find((r) => r.n === n)!.name;
// men: 5 waiting of 7 · women: 3 waiting of 6 · none: 1 waiting of 2 · all: 9 of 15
const WAIT_MEN = [5, 1, 2, 3, 4].map(nm), WAIT_WOMEN = [11, 15, 12].map(nm), WAIT_NONE = [13].map(nm);

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: ago(40 * D) };
  return {
    brands: [{ ...base, name: 'סטודיו בדיקה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    leads: ROWS.map((r) => ({
      ...base, id: id(r.n), name: r.name, phone: r.phone ?? `050-00000${String(r.n).padStart(2, '0')}`, email: '', source: 'טופס בדיקה',
      status: r.status, created_at: ago(r.age), date: ago(r.age).slice(0, 10), tags: r.tags ?? [], value: 0, notes: r.notes ?? '',
      external_source: r.src === undefined ? 'meta_lead_ads' : r.src, department_id: r.dept, assigned_staff_id: null,
      routed_at: ago(r.age), routed_by: '', next_followup_at: r.followup ?? null, last_contact_at: null,
    })),
    lead_activities: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [], social_messages: [],
    register_settings: [], employees: [], catalog_items: [], sales: [], documents: [], payments: [], quotes: [], document_drafts: [],
    client_packages: [], client_package_uses: [], client_sessions: [], client_treatments: [], treatment_types: [], recurring_plans: [], recurring_charges: [],
    payment_plans: [], payment_plan_items: [], payment_requests: [], expenses: [], appointments: [], booking_services: [],
  };
}

const VIEW = {
  ready: true, connected: false, owner: true, me: ['s1'], defaultStaffId: null,
  staff: [{ id: 's1', name: 'אחראית א', active: true, memberUserId: OWNER }, { id: 's2', name: 'אחראית ב', active: true, memberUserId: null }],
  departments: [
    { id: 'men', name: 'לייזר גברים', staffId: 's1', position: 0, active: true, rules: [] },
    { id: 'women', name: 'לייזר נשים', staffId: 's2', position: 1, active: true, rules: [] },
    { id: 'old', name: 'מחלקה כבויה', staffId: 's2', position: 2, active: false, rules: [] },
  ],
};

async function waitForServer(dev: ChildProcess) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`next dev did not start:\n${out}`)), 120_000);
    const on = (b: Buffer) => { out += b.toString(); if (/Ready|ready on|started server/i.test(out)) { clearTimeout(t); resolve(); } };
    dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    dev.on('exit', (c) => { clearTimeout(t); reject(new Error(`next dev exited ${c}\n${out}`)); });
  });
}

type Opts = { viewport?: { width: number; height: number }; phone?: boolean; theme?: 'light' | 'dark'; access?: 'full' | 'calendar' | 'agenda'; routing?: 'ok' | 'not_ready' | 'no_departments' | 'four_departments' | 'fails_once'; delay?: number; scale?: number; slowActivity?: number };

async function main() {
  const axePath = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axePath, 'axe-core is missing — run `npm ci` in storefront/');
  const axeSrc = readFileSync(axePath!, 'utf8');
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium, devices } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean }[] = [];
  const errors: string[] = [];
  let down = true;
  /** the writes to leads / lead_activities, in the order the database got them */
  const writes: string[] = [];
  let browser: any;
  const open: any[] = [];

  async function context(o: Opts = {}) {
    const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@studio.test' });
    const access = o.access ?? 'full';
    const phone = o.phone ? (({ defaultBrowserType: _, ...d }) => d)(devices['iPhone 13']) : { viewport: o.viewport ?? DESK };
    const ctx = await browser.newContext({ ...phone, deviceScaleFactor: o.scale ?? 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
    await ctx.addInitScript(([k, v, theme]: string[]) => {
      if (!localStorage.getItem(k)) localStorage.setItem(k, v);
      localStorage.setItem('dp-theme', theme);
    }, ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@studio.test')), o.theme ?? 'dark']);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      // a slow phone: the activity's insert arrives late
      if (o.slowActivity && req.method() === 'POST' && req.url().includes('/rest/v1/lead_activities')) await new Promise((ok) => setTimeout(ok, o.slowActivity));
      if (req.method() !== 'GET' && /\/rest\/v1\/(leads|lead_activities)/.test(req.url())) writes.push(`${req.method()} ${req.url().split('/rest/v1/')[1].split('?')[0]}`);
      try {
        const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
        return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
      } catch (e: any) { return route.fulfill({ status: 500, json: { message: `fake: ${e?.message}` }, headers: cors }); }
    });
    await ctx.route(`${BASE}/api/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'סטודיו בדיקה', state: 'active' },
      businesses: [{ id: BIZ, name: 'סטודיו בדיקה', state: 'active' }], superAdmin: false, access } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    await ctx.route(`${BASE}/api/meta/**`, (r: any) => r.fulfill({ json: { pages: [], connected: false } }));
    await ctx.route(`${BASE}/api/leads/departments**`, async (r: any) => {
      if (o.delay) await new Promise((ok) => setTimeout(ok, o.delay));
      // leadsCaller: a member who is not 'full' is refused (403) — the real route's answer
      if (access !== 'full') return r.fulfill({ status: 403, json: { code: 'calendar_only', message: 'אין גישה למסך הזה.' } });
      // fails until the test says the server is back
      if (o.routing === 'fails_once' && down) return r.fulfill({ status: 500, json: { message: 'תקלה בשרת' } });
      if (o.routing === 'not_ready') return r.fulfill({ json: { ready: false, connected: false, owner: true, code: 'not_ready', message: 'מחלקות הלידים עוד לא זמינות.' } });
      if (o.routing === 'no_departments') return r.fulfill({ json: { ...VIEW, departments: [] } });
      if (o.routing === 'four_departments') return r.fulfill({ json: { ...VIEW, departments: [...VIEW.departments,
        { id: 'c', name: 'מחלקה ג', staffId: 's1', position: 3, active: true, rules: [] }, { id: 'd', name: 'מחלקה ד', staffId: 's2', position: 4, active: true, rules: [] }] } });
      return r.fulfill({ json: VIEW });
    });
    ctx.setDefaultTimeout(20_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => d.accept());
    open.push(ctx);
    return { ctx, page, fake };
  }

  const goto = async (p: any, to = '/leads/inbox') => {
    try { await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
  };
  const ready = async (p: any) => { await p.getByRole('button', { name: /^כל המחלקות/ }).waitFor({ timeout: 120_000 }); await p.getByRole('tab', { name: /^ממתינים/ }).waitFor(); };
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) {
      results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 14).join('\n  ')}`);
      const last = open.at(-1)?.pages()[0];
      await last?.screenshot({ path: path.join(SHOTS, `leads-inbox-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    } finally { while (open.length) await open.pop().close().catch(() => null); }
  };
  /** the names on the visible cards, top to bottom (of one column, or of the whole screen) */
  const names = (scope: any): Promise<string[]> => scope.locator('button strong:visible').evaluateAll((els: Element[]) =>
    els.map((e) => e.textContent!.trim()).filter((t) => t.startsWith('בדיקה') || t.startsWith('אדם') || t.startsWith('תגובה') || t.startsWith('חדשה')));
  const card = (p: any, name: string) => p.locator('div.rounded-2xl:visible').filter({ has: p.locator('button strong', { hasText: new RegExp(`^${name}$`) }) }).filter({ has: p.locator('a, button') }).last();
  const column = (p: any, title: string) => p.locator('section').filter({ has: p.getByRole('heading', { name: new RegExp(title) }) });
  const deptBtn = (p: any, label: string) => p.getByRole('button', { name: new RegExp(`^(⚠️ )?${label} ?\\d`) });
  const tab = (p: any, label: string) => p.getByRole('tab', { name: new RegExp(`^${label}`) });
  const texts = async (loc: any) => (await loc.allInnerTexts()).map((t: string) => t.replace(/\s+/g, ' ').trim());
  const noSideways = async (p: any, what: string) => {
    const w: number[] = await p.evaluate(`[document.documentElement.scrollWidth, document.documentElement.clientWidth]`);
    assert.ok(w[0] <= w[1] + 1, `${what}: the page scrolls sideways (${w[0]} > ${w[1]})`);
  };
  const axe = async (p: any, what: string) => {
    await p.waitForTimeout(500);
    await p.evaluate(axeSrc);
    const v: string[] = await p.evaluate(`axe.run(document, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.length + ' nodes :: ' + v.nodes.slice(0,3).map(n => n.target.join(' ') + ' ' + (n.any[0] ? n.any[0].message : '')).join(' | ')))`);
    console.log(`axe ${what}: ${v.length} violation(s)${v.length ? `\n    ${v.join('\n    ')}` : ''}`);
    return v;
  };

  try {
    await waitForServer(dev);
    browser = await chromium.launch();
    for (let i = 0; i < 3; i++) { if (await fetch(`${BASE}/leads/inbox`).then((r) => r.ok, () => false)) break; }

    await step('1+3+4: only real leads; department totals add up; every count equals the rendered cards', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      assert.deepEqual(await texts(page.locator('div.mb-3.min-h-16 button')),
        ['כל המחלקות 9 ממתינים מתוך 15', 'לייזר גברים 5 ממתינים מתוך 7', 'לייזר נשים 3 ממתינים מתוך 6', '⚠️ לא משויך 1 ממתינים מתוך 2']);
      assert.deepEqual(await texts(page.getByRole('tab')), ['ממתינים 9', 'דיברנו 3', 'נקבע תור 1', 'לקוחות 1', 'לא רלוונטי 1']);
      const stages = ['ממתינים', 'דיברנו', 'נקבע תור', 'לקוחות', 'לא רלוונטי'];
      const expected: Record<string, number[]> = { 'כל המחלקות': [9, 3, 1, 1, 1], 'לייזר גברים': [5, 1, 0, 0, 1], 'לייזר נשים': [3, 1, 1, 1, 0], 'לא משויך': [1, 1, 0, 0, 0] };
      const seen = new Set<string>();
      for (const [dept, counts] of Object.entries(expected)) {
        await deptBtn(page, dept).click();
        assert.equal(await deptBtn(page, dept).getAttribute('aria-pressed'), 'true');
        for (let i = 0; i < stages.length; i++) {
          await tab(page, stages[i]).click();
          assert.equal((await texts(tab(page, stages[i])))[0], `${stages[i]} ${counts[i]}`, `${dept} / ${stages[i]}: the count`);
          const shown = await names(page);
          assert.equal(shown.length, counts[i], `${dept} / ${stages[i]}: cards ${shown.join(', ')}`);
          shown.forEach((n) => seen.add(n));
        }
      }
      assert.equal(seen.size, 15);
      assert.ok(!seen.has('אדם מהיומן') && !seen.has('תגובה ברשת'), 'appointment-only people and comments are not leads');
      await page.getByLabel('חיפוש לידים').fill('אדם מהיומן');
      assert.equal((await names(page)).length, 0);
    });

    await step('5: desktop — a column per department with the person in charge; one department takes the whole width', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      assert.deepEqual(await texts(page.locator('section h2')), ['לייזר גברים אחראי/ת: אחראית א', 'לייזר נשים אחראי/ת: אחראית ב', '⚠️ לא משויך']);
      const xs = await page.locator('section').evaluateAll((s: Element[]) => s.map((e) => Math.round(e.getBoundingClientRect().right)));
      assert.ok(xs[0] > xs[1], `RTL: the first department is on the right (${xs})`);
      await noSideways(page, '1280');
      await deptBtn(page, 'לייזר נשים').click();
      assert.equal(await page.locator('section').count(), 1);
      const [sw, gw] = await page.locator('section').evaluate((e: Element) => [e.getBoundingClientRect().width, e.parentElement!.getBoundingClientRect().width]);
      assert.ok(Math.abs(sw - gw) < 2, `full width: ${sw} of ${gw}`);
    });

    await step('5: phone (iPhone 13) — one list with a department badge, no sideways scroll, buttons at least 44px', async () => {
      const { page } = await context({ phone: true });
      await goto(page); await ready(page);
      assert.equal(await page.locator('section:visible').count(), 0, 'no columns on a phone');
      assert.equal((await names(page)).length, 9);
      await card(page, nm(1)).getByText('לייזר גברים', { exact: true }).waitFor();
      await card(page, nm(11)).getByText('לייזר נשים', { exact: true }).waitFor();
      await card(page, nm(13)).getByText(/לא משויך/).waitFor();
      await noSideways(page, 'phone, all departments');
      const small = await page.locator('a:visible, button:visible').evaluateAll((els: Element[]) => els
        .filter((e) => /חיוג|וואטסאפ|דיברתי/.test(e.textContent ?? '') && e.getBoundingClientRect().height < 43.5).map((e) => `${e.textContent} ${e.getBoundingClientRect().height}`));
      assert.deepEqual(small, []);
      await deptBtn(page, 'לייזר גברים').click();
      assert.deepEqual(await names(page), WAIT_MEN);
      assert.equal(await card(page, nm(1)).getByText('לייזר גברים', { exact: true }).count(), 0, 'no badge inside one department');
      await noSideways(page, 'phone, one department');
    });

    await step('6: the order in "ממתינים" — due reminders, new (newest first), older (longest wait first)', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      assert.deepEqual(await names(column(page, 'לייזר גברים')), WAIT_MEN);
      assert.deepEqual(await names(column(page, 'לייזר נשים')), WAIT_WOMEN);
      assert.deepEqual(await names(column(page, 'לא משויך')), WAIT_NONE);
      assert.deepEqual(await texts(column(page, 'לייזר גברים').locator('p.font-bold')), ['לחזור עכשיו · 1', 'חדשים, עד 3 ימים · 2', 'ממתינים מעל 3 ימים · 2']);
    });

    await step('6 (phone, all departments): one merged list keeps the order — reminders, new, older', async () => {
      const { page } = await context({ phone: true });
      await goto(page); await ready(page);
      assert.deepEqual(await names(page), [5, 1, 11, 13, 2, 15, 3, 12, 4].map(nm));
    });

    await step('7: a card — waiting time, up to 2 answers, call and WhatsApp (hidden without a phone)', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      const c = card(page, nm(1));
      await c.getByText('מחכה שעתיים', { exact: true }).waitFor();
      await c.getByText('לייזר גב').waitFor();
      await c.getByText('בערב').waitFor();
      assert.equal(await c.getByText('לא אמורה להופיע').count(), 0);
      assert.equal(await c.getByRole('link', { name: `חיוג ל${nm(1)}` }).getAttribute('href'), 'tel:0500000001');
      assert.equal(await c.getByRole('link', { name: `וואטסאפ ל${nm(1)}` }).getAttribute('href'), 'https://wa.me/972500000001');
      await card(page, nm(3)).getByText('מחכה 10 ימים', { exact: true }).waitFor();
      const no = card(page, nm(11));
      assert.equal(await no.getByRole('link').count(), 0, 'no phone: no call / WhatsApp');
      await no.getByRole('button', { name: '✓ דיברתי' }).waitFor();
      await tab(page, 'דיברנו').click();
      assert.equal(await page.getByRole('button', { name: '✓ דיברתי' }).count(), 0, 'only in ממתינים');
    });

    await step('7: "✓ דיברתי" saves status, last contact and a status activity; "ביטול" restores and deletes it', async () => {
      const { page, fake } = await context();
      await goto(page); await ready(page);
      const row = () => fake.tables.leads.find((l: any) => l.id === id(3)) as any;
      await card(page, nm(3)).getByRole('button', { name: '✓ דיברתי' }).click();
      await page.getByRole('status').filter({ hasText: nm(3) }).waitFor();
      await page.waitForTimeout(800);
      assert.equal(row().status, 'נוצר קשר'); assert.ok(row().last_contact_at, 'last contact saved');
      assert.deepEqual(fake.tables.lead_activities.map((a: any) => [a.lead_id, a.kind]), [[id(3), 'status']]);
      assert.equal((await texts(tab(page, 'ממתינים')))[0], 'ממתינים 8');
      assert.equal((await texts(tab(page, 'דיברנו')))[0], 'דיברנו 4');
      await page.getByRole('status').getByRole('button', { name: 'ביטול' }).click();
      await page.waitForTimeout(800);
      assert.equal(row().status, 'חדש'); assert.equal(row().last_contact_at, null);
      assert.equal(fake.tables.lead_activities.length, 0, 'the activity was deleted');
      assert.equal((await texts(tab(page, 'ממתינים')))[0], 'ממתינים 9');
      // the toast goes away by itself after about 6 seconds, and the change stays
      await card(page, nm(4)).getByRole('button', { name: '✓ דיברתי' }).click();
      const t0 = Date.now();
      await page.getByRole('status').filter({ hasText: nm(4) }).waitFor({ state: 'hidden', timeout: 12_000 });
      const took = Date.now() - t0;
      assert.ok(took > 4500 && took < 9000, `toast lasted ${took}ms`);
      assert.equal((fake.tables.leads.find((l: any) => l.id === id(4)) as any).status, 'נוצר קשר');
    });

    await step('2: "+ ליד חדש" — saved with tag "ליד" and status "חדש", appears in "ממתינים"', async () => {
      const { page, fake } = await context();
      await goto(page); await ready(page);
      await page.getByRole('button', { name: '+ ליד חדש' }).click();
      const d = page.getByRole('dialog').last();
      await d.getByLabel('שם').fill('חדשה מהמסך');
      await d.getByLabel('טלפון').fill('050-0000099');
      await d.getByRole('button', { name: 'הוספה' }).click();
      await page.getByRole('dialog').last().getByRole('heading', { name: 'חדשה מהמסך' }).waitFor();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(800);
      const saved = fake.tables.leads.find((l: any) => l.name === 'חדשה מהמסך') as any;
      assert.ok(saved, 'saved'); assert.deepEqual([saved.status, saved.tags], ['חדש', ['ליד']]);
      assert.equal((await texts(tab(page, 'ממתינים')))[0], 'ממתינים 10');
      await card(page, 'חדשה מהמסך').waitFor();
    });

    await step('2+7: a lead just added says it has only just arrived ("מחכה עכשיו") and is first among the new ones', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      await page.getByRole('button', { name: '+ ליד חדש' }).click();
      const d = page.getByRole('dialog').last();
      await d.getByLabel('שם').fill('חדשה עכשיו');
      await d.getByLabel('טלפון').fill('050-0000098');
      await d.getByRole('button', { name: 'הוספה' }).click();
      await page.getByRole('dialog').last().getByRole('heading', { name: 'חדשה עכשיו' }).waitFor();
      await page.keyboard.press('Escape');
      const col = column(page, 'לא משויך');
      const text = (await card(page, 'חדשה עכשיו').innerText()).replace(/\s+/g, ' ');
      assert.match(text, /מחכה (עכשיו|\d דק׳)/, `the card says: ${text}`);
      assert.equal((await names(col))[0], 'חדשה עכשיו');
    });

    await step('8: the choice stays in the address — a reload keeps department, stage and search', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      await deptBtn(page, 'לייזר נשים').click();
      await tab(page, 'דיברנו').click();
      await page.getByLabel('חיפוש לידים').fill('בדיקה');
      const u = new URL(page.url());
      assert.deepEqual([u.searchParams.get('dept'), u.searchParams.get('stage'), u.searchParams.get('q')], ['women', 'talked', 'בדיקה']);
      await page.reload(); await ready(page);
      assert.equal(await deptBtn(page, 'לייזר נשים').getAttribute('aria-pressed'), 'true');
      assert.equal(await tab(page, 'דיברנו').getAttribute('aria-selected'), 'true');
      assert.equal(await page.getByLabel('חיפוש לידים').inputValue(), 'בדיקה');
      assert.deepEqual(await names(page), [nm(7)]);
    });

    await step('9: a name opens the card (ContactSheet); ?lead=<id> opens it on load', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      await card(page, nm(4)).locator('button').first().click();
      await page.getByRole('dialog').last().getByRole('heading', { name: nm(4) }).waitFor();
      await page.keyboard.press('Escape');
      await goto(page, `/leads/inbox?lead=${id(8)}`);
      await page.getByRole('dialog').last().getByRole('heading', { name: nm(8) }).waitFor({ timeout: 60_000 });
    });

    await step('menu: "לידים" sits right after "לקוחות" and only it is marked on this screen', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      const nav = page.getByRole('complementary', { name: 'ניווט ראשי' });
      const all = await texts(nav.getByRole('link'));
      assert.ok(all.indexOf('לקוחות') >= 0 && all.indexOf('לידים') === all.indexOf('לקוחות') + 1, all.join(' | '));
      assert.deepEqual(await texts(nav.locator('a[aria-current="page"]')), ['לידים']);
    });

    await step('10: a calendar member — one card "כל הלידים", one list, no warning, no badges, no "מחלקות" link', async () => {
      const { page } = await context({ access: 'calendar' });
      await goto(page);
      await page.getByRole('tab', { name: /^ממתינים/ }).waitFor({ timeout: 120_000 });
      await page.getByRole('button', { name: /^כל הלידים/ }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/leads/inbox');
      assert.equal(await page.getByRole('link', { name: '🏷️ מחלקות' }).count(), 0);
      assert.deepEqual(await texts(page.locator('section h2')), ['כל הלידים']);
      assert.equal((await names(page)).length, 9);
      assert.equal(await page.getByText(/לא משויך/).filter({ visible: true }).count(), 0, 'no "לא משויך" on a card or a heading');
      assert.deepEqual(await texts(page.locator('div.mb-3.min-h-16 button')), ['כל הלידים 9 ממתינים מתוך 15']);
    });

    await step('10: a calendar member on a phone — no badge on the cards; "לידים" in the bottom menu; the big + opens a new appointment', async () => {
      const { page } = await context({ access: 'calendar', phone: true });
      await goto(page);
      await page.getByRole('tab', { name: /^ממתינים/ }).waitFor({ timeout: 120_000 });
      await card(page, nm(1)).waitFor();
      const bar = page.getByRole('navigation', { name: 'ניווט' });
      assert.deepEqual((await bar.locator('a').allInnerTexts()).map((x: string) => x.trim()).filter(Boolean), ['לקוחות', 'לידים', 'תורים']);
      assert.equal(await bar.locator('a[aria-current="page"]').innerText().then((x: string) => x.trim()), 'לידים');
      await noSideways(page, 'calendar member phone');
      const plus = bar.getByRole('link', { name: 'תור חדש', exact: true });
      assert.equal(await plus.getAttribute('href'), '/appointments?new=1');
      // what else a limited member never gets (calendar.e2e.ts checks these after its tabs line)
      assert.equal(await page.getByRole('button', { name: 'עוד' }).count(), 0, 'no "עוד"');
      assert.equal(await page.getByRole('link', { name: 'יצירת תוכן חדש' }).count(), 0, 'no "יצירה"');
      assert.equal(await page.getByText(/AI פעיל|AI לא מוגדר/).count(), 0, 'no AI');
      console.log('    bottom menu, +, no "עוד" / "יצירה" / AI: ok');
      assert.equal(await page.getByText(/לא משויך/).filter({ visible: true }).count(), 0, 'no "לא משויך" on a phone');
      for (const to of ['/finance', '/register', '/settings', '/attendance', '/media']) {
        await goto(page, to);
        await page.waitForURL(/\/appointments$/, { timeout: 120_000 });
      }
    });

    await step('menu: "יומן בלבד" has no "לידים" and /leads/inbox sends them to the appointments', async () => {
      const { page } = await context({ access: 'agenda' });
      await goto(page);
      await page.waitForURL(/\/appointments/, { timeout: 120_000 });
      await page.waitForTimeout(800);
      assert.equal(await page.locator('a[href="/leads/inbox"]').count(), 0);
    });

    await step('3: an owner with no departments — the same single card and list, no "לא משויך" warning', async () => {
      const { page } = await context({ routing: 'no_departments' });
      await goto(page);
      await page.getByRole('button', { name: /^כל הלידים/ }).waitFor({ timeout: 120_000 });
      assert.deepEqual(await texts(page.locator('section h2')), ['כל הלידים']);
      assert.deepEqual(await texts(page.locator('div.mb-3.min-h-16 button')), ['כל הלידים 9 ממתינים מתוך 15']);
    });

    const LAYOUTS: { name: string; o: Opts }[] = [
      { name: 'desktop, two departments', o: {} }, { name: 'phone, two departments', o: { phone: true } },
      { name: 'phone, four departments', o: { phone: true, routing: 'four_departments' } },
      { name: 'phone, no departments', o: { phone: true, routing: 'no_departments' } },
      { name: 'phone, calendar member', o: { phone: true, access: 'calendar' } },
      { name: 'desktop, four departments', o: { routing: 'four_departments' } },
      { name: 'desktop, no departments', o: { routing: 'no_departments' } },
    ];
    for (const L of LAYOUTS) {
      await step(`layout: no jump when the departments arrive (${L.name})`, async () => {
        const { page } = await context({ ...L.o, delay: 6000 });
        await goto(page);
        await page.locator('div.mb-3.min-h-16 > div.animate-pulse').first().waitFor({ timeout: 120_000 });
        await page.waitForTimeout(1200);
        const measure = () => page.evaluate(`(() => { const g = document.querySelector('div.mb-3.min-h-16'), t = document.querySelector('[role=tablist]'); return [g.getBoundingClientRect().height, t.getBoundingClientRect().top]; })()`);
        const before = await measure();
        await page.locator('div.mb-3.min-h-16 > button').first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(300);
        const after = await measure();
        console.log(`    [departments height, stage row top] before ${before} after ${after}`);
        assert.deepEqual(after, before);
        await noSideways(page, L.name);
      });
    }

    await step('phone, four departments: the department row scrolls in itself, every card can be reached and chosen', async () => {
      const { page } = await context({ phone: true, routing: 'four_departments' });
      await goto(page); await ready(page);
      await noSideways(page, 'four departments');
      await deptBtn(page, 'מחלקה ד').click();
      assert.equal(await deptBtn(page, 'מחלקה ד').getAttribute('aria-pressed'), 'true');
      await deptBtn(page, 'לא משויך').click();
      assert.equal((await names(page)).length, 1);
      await noSideways(page, 'four departments, last card');
      await page.screenshot({ path: path.join(SHOTS, 'leads-inbox-phone-four-departments.png') });
      // after a reload the chosen card is brought into view
      await page.reload(); await ready(page);
      await page.waitForTimeout(500);
      const box = await deptBtn(page, 'לא משויך').boundingBox();
      console.log(`    after a reload with ?dept=none the chosen card is at x=${Math.round(box!.x)}..${Math.round(box!.x + box!.width)} of 390`);
      assert.ok(box!.x >= -1 && box!.x + box!.width <= 391, 'the chosen card is inside the screen');
      assert.equal(await page.evaluate('window.scrollY'), 0, 'the page itself did not scroll down');
      await noSideways(page, 'after the scroll into view');
    });

    await step('desktop 1280, four departments, ?dept=none: the chosen card is inside its row', async () => {
      const { page } = await context({ routing: 'four_departments' });
      await goto(page, '/leads/inbox?dept=none'); await ready(page);
      await page.waitForTimeout(500);
      const box = await deptBtn(page, 'לא משויך').boundingBox(), row = await page.locator('div.mb-3.min-h-16').boundingBox();
      assert.ok(box!.x >= row!.x - 1 && box!.x + box!.width <= row!.x + row!.width + 1, `card ${box!.x}+${box!.width}, row ${row!.x}+${row!.width}`);
      assert.equal(await deptBtn(page, 'לא משויך').getAttribute('aria-pressed'), 'true');
      await page.screenshot({ path: path.join(SHOTS, 'leads-inbox-desktop-four-departments.png') });
    });

    await step('an existing contact the server routed by a rule appears; routed without a rule (moved by the owner) does not', async () => {
      const { page, fake } = await context();
      const base = fake.tables.leads.find((l: any) => l.id === id(16)) as any;
      fake.tables.leads.push({ ...base, id: id(30), name: 'בדיקה מוכרת שמילאה טופס', external_source: null, tags: [], department_id: 'women', routed_at: ago(H), routed_by: 'טופס: טופס בדיקה' });
      fake.tables.leads.push({ ...base, id: id(31), name: 'בדיקה הועברה ביד', external_source: null, tags: [], department_id: 'women', routed_at: ago(H), routed_by: '' });
      await goto(page); await ready(page);
      await card(page, 'בדיקה מוכרת שמילאה טופס').waitFor();
      assert.equal(await page.getByText('בדיקה הועברה ביד').count(), 0);
      assert.equal((await texts(tab(page, 'ממתינים')))[0], 'ממתינים 10');
    });

    await step('a second tap within 700ms marks only one; later taps count in the toast; "ביטול" has the focus', async () => {
      const { page, fake } = await context();
      await goto(page); await ready(page);
      const talked = () => (fake.tables.leads as any[]).filter((l) => l.status === 'נוצר קשר' && l.last_contact_at).map((l) => l.name);
      // as a string: tsx wraps a named arrow inside a function with a helper the page does not have
      const two = async (a: string, b: string, gap: number) => page.evaluate(`(async () => {
        function find(n) { return Array.from(document.querySelectorAll('strong')).filter(function (x) { return x.textContent === n && x.offsetParent; })
          .map(function (x) { return Array.from(x.closest('div.rounded-2xl').querySelectorAll('button')).find(function (y) { return y.textContent.indexOf('דיברתי') >= 0; }); })[0]; }
        find(${JSON.stringify(a)}).click(); await new Promise(function (ok) { setTimeout(ok, ${gap}); }); find(${JSON.stringify(b)}).click();
      })()`);
      await two(nm(3), nm(4), 150);
      await page.waitForTimeout(800);
      assert.deepEqual(talked(), [nm(3)], 'only the first');
      assert.equal(fake.tables.lead_activities.length, 1);
      assert.equal(await page.evaluate('document.activeElement.textContent'), 'ביטול');
      await two(nm(4), nm(1), 800);
      await page.getByRole('status').filter({ hasText: `3 לידים עברו ל"דיברנו" — הביטול מחזיר את ${nm(1)}` }).waitFor();
      await page.getByRole('status').getByRole('button', { name: 'ביטול' }).click();
      await page.waitForTimeout(800);
      assert.deepEqual(talked().sort(), [nm(3), nm(4)].sort(), 'only the last one came back');
      assert.equal(fake.tables.lead_activities.length, 2);
    });

    await step('"ביטול" while the activity\'s insert is still on its way (1.5s): no activity row is left, the old status is back', async () => {
      const { page, fake } = await context({ slowActivity: 1500 });
      await goto(page); await ready(page);
      writes.length = 0;
      await card(page, nm(3)).getByRole('button', { name: '✓ דיברתי' }).click();
      await page.getByRole('status').getByRole('button', { name: 'ביטול' }).click();
      assert.equal(fake.tables.lead_activities.length, 0, 'the insert had not arrived when "ביטול" was pressed');
      await page.waitForTimeout(4000);
      const l = fake.tables.leads.find((x: any) => x.id === id(3)) as any;
      console.log(`    writes: ${writes.join(' → ')}`);
      assert.deepEqual([l.status, l.last_contact_at, fake.tables.lead_activities.length], ['חדש', null, 0]);
      assert.deepEqual(writes, ['PATCH leads', 'POST lead_activities', 'PATCH leads', 'DELETE lead_activities']);
      await page.reload(); await ready(page);
      assert.equal((await texts(tab(page, 'ממתינים')))[0], 'ממתינים 9');
    });

    await step('"+ ליד חדש": a double click on "הוספה" adds one lead', async () => {
      const { page, fake } = await context();
      await goto(page); await ready(page);
      await page.getByRole('button', { name: '+ ליד חדש' }).click();
      const d = page.getByRole('dialog').last();
      await d.getByLabel('שם').fill('חדשה פעמיים');
      await d.getByLabel('טלפון').fill('050-0000097');
      await d.getByRole('button', { name: 'הוספה' }).dblclick();
      await page.waitForTimeout(1200);
      assert.equal((fake.tables.leads as any[]).filter((l) => l.name === 'חדשה פעמיים').length, 1);
    });

    await step('?dept=none with no departments falls back to "כל הלידים"', async () => {
      const { page } = await context({ routing: 'no_departments' });
      await goto(page, '/leads/inbox?dept=none');
      await page.getByRole('button', { name: /^כל הלידים/ }).waitFor({ timeout: 120_000 });
      assert.equal(await page.getByRole('button', { name: /^כל הלידים/ }).getAttribute('aria-pressed'), 'true');
      assert.equal((await names(page)).length, 9);
    });

    await step('the departments fail (500): the leads in one list, a message and "נסו שוב"; a calendar member (403) gets no message', async () => {
      down = true;
      const { page } = await context({ routing: 'fails_once' });
      await goto(page);
      const alert = page.getByRole('alert').filter({ hasText: 'לא הצלחנו לטעון את המחלקות' });
      await alert.waitFor({ timeout: 120_000 });
      assert.deepEqual(await texts(page.locator('div.mb-3.min-h-16 button')), ['כל הלידים 9 ממתינים מתוך 15']);
      await card(page, nm(1)).waitFor();
      await page.screenshot({ path: path.join(SHOTS, 'leads-inbox-desktop-departments-error.png') });
      assert.deepEqual(await axe(page, 'departments error'), [], 'axe');
      down = false;
      await alert.getByRole('button', { name: 'נסו שוב' }).click();
      await deptBtn(page, 'לייזר גברים').waitFor();
      assert.equal(await alert.count(), 0, 'the message is gone');
      const member = await context({ access: 'calendar' });
      await goto(member.page);
      await member.page.getByRole('button', { name: /^כל הלידים/ }).waitFor({ timeout: 120_000 });
      assert.equal(await member.page.getByText('לא הצלחנו לטעון את המחלקות').count(), 0);
    });

    await step('before migration 5300 (the route answers ready:false): the leads are still listed', async () => {
      const { page } = await context({ routing: 'not_ready' });
      await goto(page);
      await page.getByRole('tab', { name: /^ממתינים/ }).waitFor({ timeout: 120_000 });
      await card(page, nm(1)).waitFor({ timeout: 15_000 });
      assert.equal(await page.locator('div.animate-pulse:visible').count(), 0, 'no skeleton left');
    });

    for (const theme of ['dark', 'light'] as const) {
      for (const phone of [false, true]) {
        const tag = `${phone ? 'phone' : 'desktop'}-${theme}`;
        await step(`screenshot + axe: ${tag}`, async () => {
          const { page } = await context({ phone, theme });
          await goto(page); await ready(page);
          assert.equal(await page.evaluate(`document.documentElement.dataset.theme`), theme);
          await page.waitForTimeout(800);
          await page.screenshot({ path: path.join(SHOTS, `leads-inbox-${tag}.png`), fullPage: true });
          await page.screenshot({ path: path.join(SHOTS, `leads-inbox-${tag}-fold.png`) });
          await noSideways(page, tag);
          const v = await axe(page, tag);
          await card(page, nm(3)).getByRole('button', { name: '✓ דיברתי' }).click();
          await page.getByRole('status').filter({ hasText: nm(3) }).waitFor();
          await page.screenshot({ path: path.join(SHOTS, `leads-inbox-${tag}-toast.png`) });
          v.push(...await axe(page, `${tag} with toast`));
          assert.deepEqual(v, [], 'axe');
        });
      }
    }

    for (const theme of ['dark', 'light'] as const) {
      await step(`axe: calendar member, phone ${theme}`, async () => {
        const { page } = await context({ phone: true, theme, access: 'calendar' });
        await goto(page);
        await page.getByRole('tab', { name: /^ממתינים/ }).waitFor({ timeout: 120_000 });
        await card(page, nm(1)).waitFor();
        await page.screenshot({ path: path.join(SHOTS, `leads-inbox-calendar-phone-${theme}.png`), fullPage: true });
        assert.deepEqual(await axe(page, `calendar member ${theme}`), [], 'axe');
      });
    }

    // not a requirement, information for the report: are the cards kept, or built again, when the screen re-renders?
    await step('info: a focused button keeps focus when the screen re-renders (the clock ticks every minute)', async () => {
      const { page } = await context();
      await goto(page); await ready(page);
      const b = card(page, nm(1)).getByRole('button', { name: '✓ דיברתי' });
      await b.focus();
      await page.waitForTimeout(62_000);
      const now = await page.evaluate(`document.activeElement === document.body ? 'body' : (document.activeElement.textContent || '').slice(0, 40)`);
      assert.equal(now, '✓ דיברתי', 'focus was lost: the card was mounted again');
    });
  } finally {
    await browser?.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (errors.length) console.log(`page errors: ${errors.join(' · ')}`);
  process.exit(failed.length || errors.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
