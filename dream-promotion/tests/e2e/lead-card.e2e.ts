/**
 * The lead's card on "לידים" (2.151 — ContactSheet with leadView) in a real browser, on a phone and a computer, against the
 * in-memory Supabase of fake-supabase.ts. /api/leads/departments and /api/leads/assignment are stand-ins here with the answers
 * the real routes give (the real 'department' action is tested in tests/lead-department-move.test.ts). Synthetic data only.
 *
 * Run: LC_ALL=C.UTF-8 npx -y tsx tests/e2e/lead-card.e2e.ts   (starts `next dev` on port 3273; needs the preinstalled Chromium
 * and axe-core — `npm ci` in storefront/)
 * Screenshots: tests/e2e/shots/lead-card-* (not committed; LEAD_CARD_SHOTS=<dir>).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { STAGES } from '../../src/features/crm/crm';
import { FakeSupabase, session, type Tables } from './fake-supabase';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_CARD_PORT ?? 3273);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.LEAD_CARD_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000e1';
const OWNER = 'a0000000-0000-4000-8000-0000000000e1';
const id = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const NEW = id(1), CUSTOMER = id(2), VALUED = id(3);
const NEW_NAME = 'בדיקה חדשה', CUSTOMER_NAME = 'בדיקה לקוחה', VALUED_NAME = 'בדיקה עם סכום';

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: ago(40 * DAY) };
  const lead = (n: number, name: string, status: string, more: Record<string, unknown> = {}) => ({
    ...base, id: id(n), name, phone: `050-00000${String(n).padStart(2, '0')}`, email: `lead${n}@example.test`, source: 'טופס בדיקה', status,
    created_at: ago(n * DAY / 10), date: ago(DAY).slice(0, 10), tags: [], value: 0, notes: '', external_source: 'meta_lead_ads',
    department_id: 'men', assigned_staff_id: 's1', routed_at: ago(DAY), routed_by: 'טופס: טופס בדיקה', next_followup_at: null, last_contact_at: null, ...more,
  });
  return {
    brands: [{ ...base, name: 'סטודיו בדיקה', onboarded: true, industry: 'יופי', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }],
    leads: [
      lead(1, NEW_NAME, 'חדש', { notes: 'איזה_טיפול?: לייזר גב\nמתי_נוח?: בערב אחרי 18:00\nטווח_שעות?: 10:00-12:00\nתקציב?: ₪1,200' }),
      lead(2, CUSTOMER_NAME, 'נסגר', { value: 1200, department_id: 'women', assigned_staff_id: 's2' }),
      lead(3, VALUED_NAME, 'נוצר קשר', { value: 350 }),
    ],
    lead_activities: [{ ...base, id: 'f0000000-0000-4000-8000-000000000001', lead_id: NEW, kind: 'note', body: 'הגיע מהטופס', created_at: ago(DAY) }],
    content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [], social_messages: [],
    register_settings: [], employees: [], catalog_items: [], sales: [], documents: [], payments: [], quotes: [], document_drafts: [],
    client_packages: [], client_package_uses: [], client_sessions: [], client_treatments: [], treatment_types: [], recurring_plans: [], recurring_charges: [],
    payment_plans: [], payment_plan_items: [], payment_requests: [], expenses: [], appointments: [], booking_services: [],
  };
}

const view = (owner: boolean) => ({
  ready: true, connected: true, owner, me: ['s1'], defaultStaffId: null,
  staff: [{ id: 's1', name: 'אחראית א', active: true, memberUserId: OWNER }, { id: 's2', name: 'אחראית ב', active: true, memberUserId: null }],
  departments: [
    { id: 'men', name: 'לייזר גברים', staffId: 's1', position: 0, active: true, rules: [] },
    { id: 'women', name: 'לייזר נשים', staffId: 's2', position: 1, active: true, rules: [] },
    { id: 'old', name: 'מחלקה כבויה', staffId: 's2', position: 2, active: false, rules: [] },
  ],
});

async function waitForServer(dev: ChildProcess) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`next dev did not start:\n${out}`)), 120_000);
    const on = (b: Buffer) => { out += b.toString(); if (/Ready|ready on|started server/i.test(out)) { clearTimeout(t); resolve(); } };
    dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    dev.on('exit', (c) => { clearTimeout(t); reject(new Error(`next dev exited ${c}\n${out}`)); });
  });
}

type Opts = { phone?: boolean; theme?: 'light' | 'dark'; access?: 'full' | 'calendar'; owner?: boolean; tall?: boolean };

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
  let browser: any;
  const open: any[] = [];

  async function context(o: Opts = {}) {
    const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@studio.test' });
    const access = o.access ?? 'full', owner = o.owner ?? true;
    const posts: any[] = [];
    const asked: { message: string }[] = [];
    const answer = { confirm: true };
    const phone = o.phone ? (({ defaultBrowserType: _, ...d }) => d)(devices['iPhone 13']) : { viewport: { width: 1280, height: 900 } };
    if (o.tall) (phone as any).viewport = { width: (phone as any).viewport.width, height: 2600 };
    const ctx = await browser.newContext({ ...phone, deviceScaleFactor: 2, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
    await ctx.addInitScript(([k, v, theme]: string[]) => {
      if (!localStorage.getItem(k)) localStorage.setItem(k, v);
      localStorage.setItem('dp-theme', theme);
    }, ['sb-sb-auth-token', JSON.stringify(session(OWNER, 'owner@studio.test')), o.theme ?? 'light']);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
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
    await ctx.route(`${BASE}/api/leads/departments**`, (r: any) => (access !== 'full'
      ? r.fulfill({ status: 403, json: { code: 'calendar_only', message: 'אין גישה למסך הזה.' } })
      : r.fulfill({ json: view(owner) })));
    // as the real route answers: the card (GET), and 'department' (POST) — the department, its person, a note
    await ctx.route(`${BASE}/api/leads/assignment**`, (r: any) => {
      if (access !== 'full') return r.fulfill({ status: 403, json: { code: 'calendar_only', message: 'אין גישה למסך הזה.' } });
      const req = r.request();
      const body = req.method() === 'POST' ? JSON.parse(req.postData() ?? '{}') : null;
      const leadId = body ? body.leadId : new URL(req.url()).searchParams.get('lead');
      const l = (fake.tables.leads as any[]).find((x) => x.id === leadId);
      let noteBack: { id: string; at: string; body: string } | null = null;
      if (body) {
        posts.push(body);
        if (!owner) return r.fulfill({ status: 403, json: { code: 'owner_only', message: 'רק בעלי העסק יכולים לשנות את זה.' } });
        let note = '';
        if (body.action === 'assign') {
          const to = view(true).staff.find((x) => x.id === body.staffId);
          l.assigned_staff_id = to?.id ?? null; note = `👤 הליד הועבר ל${to?.name ?? ''}`;
        } else {
          const d = view(true).departments.find((x) => x.id === body.departmentId && x.active);
          if (body.action !== 'department' || !d) return r.fulfill({ status: 400, json: { code: 'invalid', message: 'צריך לבחור מחלקה פעילה.' } });
          l.department_id = d.id; l.assigned_staff_id = d.staffId; note = '🏷️ הליד הועבר למחלקה אחרת';
        }
        const row = { id: `f0000000-0000-4000-8000-0000000000${90 + posts.length}`, user_id: OWNER, business_id: BIZ, lead_id: l.id, kind: 'note',
          body: note, created_at: new Date().toISOString() };
        fake.tables.lead_activities.push(row);
        noteBack = { id: row.id, at: row.created_at, body: note }; // 2.151: the real route sends the note back
      }
      return r.fulfill({ json: { ready: true, ok: true, sent: null, note: noteBack, connected: true, owner, notifications: [],
        lead: { id: l.id, departmentId: l.department_id, assignedStaffId: l.assigned_staff_id, routedAt: l.routed_at, routedBy: l.routed_by } } });
    });
    ctx.setDefaultTimeout(20_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => { asked.push({ message: d.message() }); void (answer.confirm ? d.accept() : d.dismiss()); });
    open.push(ctx);
    return { ctx, page, fake, posts, asked, answer };
  }

  const goto = async (p: any, to: string) => {
    try { await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
  };
  const dlg = (p: any) => p.getByRole('dialog').last();
  /** the lead's card, opened by its address */
  const openCard = async (p: any, leadId: string, name: string, departments = true) => {
    await goto(p, `/leads/inbox?lead=${leadId}`);
    await dlg(p).getByRole('heading', { name }).waitFor({ timeout: 120_000 });
    if (departments) await dlg(p).getByRole('region', { name: 'מחלקה ואחראי' }).waitFor();
    await p.waitForTimeout(500);
  };
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) {
      results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 30).join('\n  ')}`);
      await open.at(-1)?.pages()[0]?.screenshot({ path: path.join(SHOTS, `lead-card-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    } finally { while (open.length) await open.pop().close().catch(() => null); }
  };
  const noSideways = async (p: any, what: string) => {
    const w: number[] = await p.evaluate(`[document.documentElement.scrollWidth, document.documentElement.clientWidth]`);
    assert.ok(w[0] <= w[1] + 1, `${what}: the page scrolls sideways (${w[0]} > ${w[1]})`);
    const d: number[] = await p.evaluate(`(() => { const e = Array.from(document.querySelectorAll('[role=dialog]')).pop(); return [e.scrollWidth, e.clientWidth]; })()`);
    assert.ok(d[0] <= d[1] + 1, `${what}: the card scrolls sideways (${d[0]} > ${d[1]})`);
  };
  const axe = async (p: any, what: string) => {
    await p.waitForTimeout(500);
    await p.evaluate(axeSrc);
    const v: string[] = await p.evaluate(`axe.run(Array.from(document.querySelectorAll('[role=dialog]')).pop(), { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.slice(0,4).map(n => n.target.join(' ')).join(' | ')))`);
    console.log(`axe ${what}: ${v.length} violation(s)${v.length ? `\n    ${v.join('\n    ')}` : ''}`);
    return v;
  };
  const status = (fake: FakeSupabase, leadId: string) => (fake.tables.leads as any[]).find((l) => l.id === leadId);
  const acts = (fake: FakeSupabase, leadId: string) => (fake.tables.lead_activities as any[]).filter((a) => a.lead_id === leadId && a.body !== 'הגיע מהטופס').map((a) => [a.kind, a.body]);
  const outcome = (p: any, label: string) => dlg(p).getByRole('button', { name: label, exact: true });

  try {
    await waitForServer(dev);
    browser = await chromium.launch();
    for (let i = 0; i < 3; i++) { if (await fetch(`${BASE}/leads/inbox`).then((r) => r.ok, () => false)) break; }

    for (const phone of [true, false]) {
      await step(`order of the card's parts, RTL, no sideways scroll (${phone ? 'phone' : 'desktop'})`, async () => {
        const { page } = await context({ phone });
        await openCard(page, NEW, NEW_NAME);
        const d = dlg(page);
        assert.equal(await page.evaluate(`document.documentElement.dir`), 'rtl');
        const parts: [string, any][] = [
          ['name', d.getByRole('heading', { name: NEW_NAME })],
          ['department', d.locator('p').filter({ hasText: /^🏷️ לייזר גברים$/ })],
          ['call', d.getByRole('link', { name: '📞 התקשרות' })],
          ['answers', d.getByRole('region', { name: 'תשובות בטופס' })],
          ['outcomes', d.getByText('מה קרה בשיחה?', { exact: true })],
          ['reminder', d.getByText('תזכורת לחזור אליו/ה')],
          ['stage', d.locator('summary', { hasText: /^שלב: / })],
          ['routing', d.getByRole('region', { name: 'מחלקה ואחראי' })],
          ['history', d.getByText('היסטוריה', { exact: true })],
          ['log', d.getByRole('textbox', { name: 'תיעוד' })],
          ['client file', d.locator('summary', { hasText: 'תיק לקוח וכספים' })],
          ['details', d.locator('summary', { hasText: 'פרטים' })],
        ];
        const tops: number[] = [];
        for (const [, l] of parts) tops.push(Math.round((await l.boundingBox()).y));
        console.log(`    ${parts.map(([n], i) => `${n}=${tops[i]}`).join(' ')}`);
        assert.deepEqual([...tops].sort((a, b) => a - b), tops, 'the parts are not in the order of a call');
        const answers = (await d.getByRole('region', { name: 'תשובות בטופס' }).innerText()).replace(/\s+/g, ' ');
        for (const s of ['לייזר גב', 'בערב אחרי 18:00', '10:00-12:00', '₪1,200']) assert.ok(answers.includes(s), `answers: ${answers}`);
        const boxes = await d.getByRole('button', { name: /דיברנו|לא ענתה|נקבע תור|לא רלוונטי/ }).evaluateAll((els: Element[]) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.top)]; }));
        assert.ok(boxes[0][0] > boxes[1][0] && boxes[0][1] === boxes[1][1], `RTL: "דיברנו" is right of "לא ענתה" (${JSON.stringify(boxes)})`);
        // the answers — digits and ₪ too — sit on the right edge like the rest
        const gaps: number[] = await d.getByRole('region', { name: 'תשובות בטופס' }).locator('dt, dd').evaluateAll((els: Element[]) => els.map((e) => {
          const r = document.createRange(); r.selectNodeContents(e); return Math.round(e.getBoundingClientRect().right - r.getBoundingClientRect().right); }));
        assert.ok(gaps.every((g) => Math.abs(g) <= 1), `answers not right-aligned: ${gaps}`);
        await noSideways(page, phone ? 'phone' : 'desktop');
      });
    }

    await step('"לא ענתה": a note is logged, the status stays, the lead stays in "ממתינים"; a double tap is one', async () => {
      const { page, fake } = await context({ phone: true });
      await openCard(page, NEW, NEW_NAME);
      await outcome(page, '📵 לא ענתה').dblclick();
      await page.waitForTimeout(900);
      assert.deepEqual(acts(fake, NEW), [['note', '📵 התקשרתי — לא ענתה']]);
      assert.equal(status(fake, NEW).status, 'חדש');
      assert.ok(!status(fake, NEW).last_contact_at, '2.151: nobody talked — "קשר אחרון" does not move');
      await dlg(page).getByText('📵 התקשרתי — לא ענתה').waitFor();
      await page.keyboard.press('Escape');
      assert.match(await page.getByRole('tab', { name: /^ממתינים/ }).innerText(), /ממתינים\s*1/);
      await page.locator('button strong:visible', { hasText: NEW_NAME }).waitFor();
    });

    await step('"דיברנו" moves to "דיברנו", logged once however often it is pressed', async () => {
      const { page, fake } = await context({ phone: true });
      await openCard(page, NEW, NEW_NAME);
      await outcome(page, '✓ דיברנו').click();
      await page.waitForTimeout(900);
      await outcome(page, '✓ דיברנו').click();
      await page.waitForTimeout(900);
      assert.equal(status(fake, NEW).status, 'נוצר קשר');
      assert.ok(status(fake, NEW).last_contact_at, '"דיברנו" updates the last contact');
      assert.deepEqual(acts(fake, NEW), [['status', 'דיברנו — עבר ל"נוצר קשר"']]);
      assert.equal(await outcome(page, '✓ דיברנו').getAttribute('aria-pressed'), 'true');
      await page.keyboard.press('Escape');
      assert.match(await page.getByRole('tab', { name: /^ממתינים/ }).innerText(), /ממתינים\s*0/);
      assert.match(await page.getByRole('tab', { name: /^דיברנו/ }).innerText(), /דיברנו\s*2/);
    });

    await step('"נקבע תור" and "לא רלוונטי" move the lead to their stage', async () => {
      const { page, fake } = await context();
      await openCard(page, NEW, NEW_NAME);
      await outcome(page, '📅 נקבע תור').click();
      await page.waitForTimeout(900);
      assert.equal(status(fake, NEW).status, 'נקבע תור');
      assert.ok(status(fake, NEW).last_contact_at, '"נקבע תור" updates the last contact');
      // 2.151 review: with an appointment only "נקבע תור" is shown as chosen; "דיברנו" is logged as a call and keeps the stage
      assert.equal(await outcome(page, '✓ דיברנו').getAttribute('aria-pressed'), 'false');
      assert.equal(await outcome(page, '📅 נקבע תור').getAttribute('aria-pressed'), 'true');
      await outcome(page, '✓ דיברנו').click();
      await page.waitForTimeout(900);
      assert.equal(status(fake, NEW).status, 'נקבע תור');
      assert.deepEqual(acts(fake, NEW).at(-1), ['call', '✓ דיברנו — התור נשאר']);
      await page.waitForTimeout(800);
      await outcome(page, '✕ לא רלוונטי').click();
      await page.waitForTimeout(900);
      assert.equal(status(fake, NEW).status, 'לא רלוונטי');
      assert.equal(acts(fake, NEW).length, 3);
    });

    await step('"שלב": folded, names the stage; every stage is there — "מעוניין", "לקוח" and back to "חדש"', async () => {
      const { page, fake, asked } = await context({ phone: true });
      await openCard(page, NEW, NEW_NAME);
      const fold = dlg(page).locator('details').filter({ has: page.locator('summary', { hasText: /^שלב: / }) });
      assert.equal(await fold.evaluate((e: any) => e.open), false);
      assert.equal((await fold.locator('summary').innerText()).trim(), `שלב: ${STAGES.find((x) => x.id === 'חדש')!.label}`);
      await fold.locator('summary').click();
      assert.deepEqual((await fold.getByRole('button').allInnerTexts()).map((x: string) => x.trim()), STAGES.map((x) => x.label));
      for (const stage of ['מעוניין', 'נסגר', 'חדש']) {
        const label = STAGES.find((x) => x.id === stage)!.label;
        await fold.getByRole('button', { name: label, exact: true }).click();
        await page.waitForTimeout(600);
        assert.equal(status(fake, NEW).status, stage);
        assert.equal((await fold.locator('summary').innerText()).trim(), `שלב: ${label}`);
      }
      assert.equal(acts(fake, NEW).length, 3, 'every change is in the history');
      assert.equal(asked.length, 0);
    });

    await step('"דיברנו" on "מעוניין" is the same answer: pressed already, nothing logged, the lead stays', async () => {
      const { page, fake } = await context({ phone: true });
      (fake.tables.leads as any[]).find((l) => l.id === NEW).status = 'מעוניין';
      await openCard(page, NEW, NEW_NAME);
      assert.equal(await outcome(page, '✓ דיברנו').getAttribute('aria-pressed'), 'true');
      await outcome(page, '✓ דיברנו').click();
      await page.waitForTimeout(900);
      assert.equal(status(fake, NEW).status, 'מעוניין');
      assert.deepEqual(acts(fake, NEW), []);
    });

    await step('a customer: every answer that moves asks first — "cancel" changes nothing, "ok" moves; "לא ענתה" does not ask', async () => {
      const { page, fake, asked, answer } = await context({ phone: true });
      await openCard(page, CUSTOMER, CUSTOMER_NAME);
      answer.confirm = false;
      for (const b of ['✓ דיברנו', '📅 נקבע תור', '✕ לא רלוונטי']) {
        await outcome(page, b).click();
        await page.waitForTimeout(900);
        assert.equal(status(fake, CUSTOMER).status, 'נסגר', b);
      }
      assert.equal(asked.length, 3, JSON.stringify(asked));
      assert.ok(asked[0].message.startsWith(`${CUSTOMER_NAME} כבר לקוח/ה. להעביר ל`), asked[0].message);
      assert.deepEqual(acts(fake, CUSTOMER), []);
      assert.equal(status(fake, CUSTOMER).last_contact_at, null);
      await outcome(page, '📵 לא ענתה').click();
      await page.waitForTimeout(900);
      assert.equal(asked.length, 3, '"לא ענתה" asks nothing');
      assert.equal(status(fake, CUSTOMER).status, 'נסגר');
      answer.confirm = true;
      await outcome(page, '✓ דיברנו').click();
      await page.waitForTimeout(900);
      assert.equal(asked.length, 4);
      assert.equal(status(fake, CUSTOMER).status, 'נוצר קשר');
    });

    await step('follow-up: "מחר" / "בעוד 3 ימים" / a date set the reminder; "ביטול" removes it', async () => {
      const { page, fake } = await context({ phone: true });
      await openCard(page, NEW, NEW_NAME);
      for (const [label, days] of [['מחר', 1], ['בעוד 3 ימים', 3], ['בעוד שבוע', 7]] as const) {
        await dlg(page).getByRole('button', { name: label, exact: true }).click();
        await page.waitForTimeout(500);
        const want = new Date(Date.now() + days * DAY).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
        assert.equal(new Date(status(fake, NEW).next_followup_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), want, label);
        assert.equal(await dlg(page).getByLabel('תאריך').inputValue(), want);
      }
      await dlg(page).getByLabel('תאריך').fill('2031-03-05');
      await page.waitForTimeout(500);
      assert.equal(new Date(status(fake, NEW).next_followup_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }), '2031-03-05');
      await dlg(page).getByRole('button', { name: 'ביטול', exact: true }).click();
      await page.waitForTimeout(500);
      assert.equal(status(fake, NEW).next_followup_at, null);
    });

    await step('client file: folded for a new lead, shown for a customer ("נסגר") and for value > 0', async () => {
      const { page } = await context({ phone: true });
      await openCard(page, NEW, NEW_NAME);
      const fold = dlg(page).locator('details').filter({ has: page.locator('summary', { hasText: 'תיק לקוח' }) });
      assert.equal(await fold.evaluate((e: any) => e.open), false);
      assert.equal(await dlg(page).getByRole('button', { name: /כספים/ }).filter({ visible: true }).count(), 0, 'money is not visible');
      await fold.locator('summary').click();
      await dlg(page).getByRole('button', { name: /כספים/ }).first().waitFor();
      for (const [lid, name] of [[CUSTOMER, CUSTOMER_NAME], [VALUED, VALUED_NAME]]) {
        await openCard(page, lid, name);
        assert.equal(await dlg(page).locator('summary', { hasText: 'תיק לקוח' }).count(), 0, `${name}: not folded`);
        await dlg(page).getByRole('button', { name: /כספים/ }).first().waitFor();
      }
    });

    await step('the owner moves the lead to another department: only active others offered, the card and the board follow', async () => {
      const { page, posts } = await context({ phone: true });
      await openCard(page, NEW, NEW_NAME);
      const sel = dlg(page).getByLabel('מחלקה אחרת');
      assert.deepEqual(await sel.locator('option').allInnerTexts(), ['בחירה…', 'לייזר נשים']);
      const go = dlg(page).getByRole('button', { name: 'שינוי מחלקה', exact: true });
      assert.equal(await go.isDisabled(), true);
      await sel.selectOption('women');
      await go.click();
      await dlg(page).getByText('נשמר ✓').waitFor();
      assert.deepEqual(posts[0], { action: 'department', leadId: NEW, departmentId: 'women' });
      await dlg(page).locator('p').filter({ hasText: /^🏷️ לייזר נשים$/ }).waitFor();
      await dlg(page).getByText('👤 אחראי: אחראית ב').waitFor();
      await dlg(page).getByText('🏷️ הליד הועבר למחלקה אחרת').waitFor();
      // the person responsible now is offered too — only to send them the lead; no box ticked = nothing to do
      const who = dlg(page).getByLabel('העברה לאחראי אחר');
      await who.selectOption('s2');
      const send = dlg(page).getByRole('button', { name: 'שליחה בוואטסאפ', exact: true });
      await dlg(page).getByLabel('לשלוח את הליד בוואטסאפ').uncheck();
      assert.equal(await send.isDisabled(), true);
      await dlg(page).getByLabel('לשלוח את הליד בוואטסאפ').check();
      await send.click();
      await dlg(page).getByText('נשמר ✓').waitFor();
      assert.deepEqual(posts[1], { action: 'assign', leadId: NEW, staffId: 's2', send: true });
      await dlg(page).getByLabel('העברה לאחראי אחר').selectOption('s1');
      await dlg(page).getByRole('button', { name: 'העברה', exact: true }).click();
      await dlg(page).getByText('👤 הליד הועבר לאחראית א').waitFor();
      await dlg(page).getByRole('heading', { name: NEW_NAME }).waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: /^לייזר נשים\s*\d/ }).click();
      await page.locator('button strong:visible', { hasText: NEW_NAME }).waitFor();
    });

    await step('a member who is not the owner: no department transfer', async () => {
      const { page } = await context({ phone: true, owner: false });
      await openCard(page, NEW, NEW_NAME);
      assert.equal(await dlg(page).getByLabel('מחלקה אחרת').count(), 0);
      assert.equal(await dlg(page).getByRole('button', { name: 'שינוי מחלקה', exact: true }).count(), 0);
    });

    await step('Karin ("calendar"): no money, no departments, no delete — the card works', async () => {
      const { page, fake, posts } = await context({ phone: true, access: 'calendar' });
      await openCard(page, NEW, NEW_NAME, false);
      const d = dlg(page);
      assert.equal(await d.getByRole('region', { name: 'מחלקה ואחראי' }).count(), 0);
      assert.equal(await d.getByText(/🏷️/).count(), 0);
      assert.equal(await d.getByText(/כספים/).count(), 0);
      assert.equal(await d.getByRole('button', { name: /רכישה/ }).count(), 0);
      await d.locator('summary', { hasText: 'פרטים' }).click();
      assert.equal(await d.getByRole('button', { name: 'מחיקת איש הקשר' }).count(), 0);
      assert.equal(await d.getByLabel('ערך לקוח ₪').count(), 0);
      assert.equal(await d.locator('summary', { hasText: /^תיק לקוח$/ }).count(), 1);
      await outcome(page, '✓ דיברנו').click();
      await page.waitForTimeout(900);
      assert.equal(status(fake, NEW).status, 'נוצר קשר');
      assert.equal(posts.length, 0);
      await noSideways(page, 'calendar');
      await page.screenshot({ path: path.join(SHOTS, 'lead-card-calendar-phone.png') });
      await openCard(page, CUSTOMER, CUSTOMER_NAME, false);
      assert.ok(!(await dlg(page).innerText()).includes('₪1,200'), 'no amount in the header of a calendar member');
      await goto(page, '/leads');
      await page.getByText(CUSTOMER_NAME).first().click({ timeout: 120_000 });
      await dlg(page).getByRole('heading', { name: CUSTOMER_NAME }).waitFor();
      assert.ok(!(await dlg(page).innerText()).includes('₪1,200'), 'no amount on the "/leads" card either');
    });

    await step('the owner sees the amount in a customer\'s header', async () => {
      const { page } = await context({ phone: true });
      await openCard(page, CUSTOMER, CUSTOMER_NAME);
      assert.ok((await dlg(page).innerText()).includes('₪1,200'));
    });

    await step('"/leads" (no leadView): the card as before — stages, no "מה קרה בשיחה", no answers block', async () => {
      const { page } = await context();
      await goto(page, '/leads');
      await page.getByText(NEW_NAME).first().click({ timeout: 120_000 });
      const d = dlg(page);
      await d.getByRole('heading', { name: NEW_NAME }).waitFor();
      await d.getByText('שלב', { exact: true }).waitFor();
      assert.equal(await d.getByText('מה קרה בשיחה?').count(), 0);
      assert.equal(await d.getByRole('region', { name: 'תשובות בטופס' }).count(), 0);
      assert.equal(await d.locator('summary', { hasText: 'תיק לקוח' }).count(), 0);
      await d.getByRole('region', { name: 'מחלקה ואחראי' }).waitFor();
      assert.equal(await d.locator('summary', { hasText: /^שלב: / }).count(), 0, 'no stage fold here: the stages are open as before');
      assert.equal(await d.getByLabel('מחלקה אחרת').count(), 1, 'the department change is on this card too (on purpose)');
    });

    for (const [lid, name] of [[NEW, NEW_NAME], [CUSTOMER, CUSTOMER_NAME]]) {
      await step(`phone: every control of the card is at least 44px high (${name})`, async () => {
        const { page } = await context({ phone: true });
        await openCard(page, lid, name);
        for (const t of [/^שלב: /, /^פרטים$/]) await dlg(page).locator('summary', { hasText: t }).click();
        const small: string[] = await dlg(page).locator('a, button, select, summary, input, textarea').evaluateAll((els: Element[]) => els
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 43.5; })
          .map((e) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') || e.textContent || e.getAttribute('type') || '').trim().slice(0, 30)}" ${Math.round(e.getBoundingClientRect().height)}px`));
        assert.deepEqual(small, []);
      });
    }

    for (const theme of ['light', 'dark'] as const) {
      for (const phone of [true, false]) {
        for (const [lid, name, kind] of [[NEW, NEW_NAME, 'new'], [CUSTOMER, CUSTOMER_NAME, 'customer']]) {
          const tag = `${kind}-${phone ? 'phone' : 'desktop'}-${theme}`;
          await step(`screenshot + axe: ${tag}`, async () => {
            const { page } = await context({ phone, theme });
            await openCard(page, lid, name);
            assert.equal(await page.evaluate(`document.documentElement.dataset.theme`), theme);
            await page.screenshot({ path: path.join(SHOTS, `lead-card-${tag}-fold.png`) });
            await noSideways(page, tag);
            const v = await axe(page, tag);
            // the whole card: a tall window, so the dialog does not scroll inside itself
            await page.setViewportSize({ width: phone ? 390 : 1280, height: 2400 });
            await page.waitForTimeout(400);
            await dlg(page).screenshot({ path: path.join(SHOTS, `lead-card-${tag}.png`) });
            assert.deepEqual(v, [], 'axe');
          });
        }
      }
    }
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
