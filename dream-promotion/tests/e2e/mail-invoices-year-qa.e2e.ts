/**
 * 2.170.0 QA — "סיכום שנתי" (the year card) and the category "פרסום", phone 390 and desktop: files of 'advertising' across the
 * months of past years, with a duplicate, a hidden file, a private purchase, a file still being read and one in another currency.
 * The default category and year, the rows and the year total, switching, RTL, no sideways scroll, axe on the card, and moving a
 * file to "פרסום" in the edit form. The harness of mail-body-pdf.e2e.ts (`next dev`, the real routes in-process on the fake).
 * Every value invented. The years are relative to today (last year and the one before), so the test does not age.
 *
 * Run: npx -y tsx tests/e2e/mail-invoices-year-qa.e2e.ts   (port 3294; screenshots: E2E_SHOTS, mail-year-*)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { mailServerDb, type Bucket } from '../mail-invoices-model';
import { ilsAgorot, monthLabel } from '../../src/features/mail-invoices/mail-invoices';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MAIL_YEAR_PORT ?? 3294);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000e9';
const OWNER = 'a0000000-0000-4000-8000-0000000000e1';
const EDITOR = 'a0000000-0000-4000-8000-0000000000e2';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const DOMAIN = 'invoices.example.test';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const THIS = Number(TODAY.slice(0, 4));
const Y = THIS - 1, OLD = THIS - 2;
const m2 = (n: number) => String(n).padStart(2, '0');


let seq = 0;
const fileId = (n: number) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function file(month: string, category: string | null, supplier: string, agorot: number | null, o: Record<string, unknown> = {}) {
  const n = ++seq;
  return { id: fileId(n), business_id: BIZ, message_id: MSG, storage_path: `${BIZ}/${month}/${fileId(n)}.pdf`, filename: `demo-${n}.pdf`, content_type: 'application/pdf',
    size: 100, sha256: String(n).padStart(64, '0'), provider_attachment_id: `att_${n}`, month, category, supplier, doc_date: `${month}-10`, total_agorot: agorot, currency: 'ILS',
    ai_status: 'done', ai_at: `${month}-10T08:00:00Z`, ai_lease_until: null, ai_attempts: 1, ai_error: null, edited_by: OWNER, edited_at: `${month}-11T08:00:00Z`,
    edited_fields: ['category', 'supplier', 'doc_date', 'total_agorot', 'currency'], hidden: false, source: 'attachment', supplier_tax_id: null, invoice_number: null,
    doc_type: null, amount_before_vat_agorot: null, vat_agorot: null, duplicate_of: null, review_reason: null, created_at: `${month}-10T07:${m2(n)}:00Z`, ...o };
}
const MSG = 'e0000000-0000-4000-8000-000000000001';
function mailSeed(): Tables {
  const mar1 = file(`${Y}-03`, 'advertising', 'רשת פרסום (בדוי)', 100000);
  const files = [
    mar1,
    file(`${Y}-03`, 'advertising', 'מנוע פרסום (בדוי)', 25050),
    file(`${Y}-03`, 'utilities', 'סוכנות מודעות (בדוי)', 10000),                       // moved to "פרסום" in the edit form
    file(`${Y}-05`, 'advertising', 'רשת פרסום (בדוי)', 50000),
    file(`${Y}-05`, 'advertising', 'חשבונית בקריאה (בדוי)', null, { ai_status: 'pending', ai_at: null, edited_by: null, edited_at: null, edited_fields: [] }),
    file(`${Y}-05`, 'advertising', 'Foreign Ads (demo)', 9900, { currency: 'USD' }),
    file(`${Y}-07`, 'advertising', 'עותק כפול (בדוי)', 100000, { duplicate_of: mar1.id }),
    file(`${Y}-08`, 'advertising', 'מוסתר (בדוי)', 88800, { hidden: true }),
    file(`${Y}-09`, 'private', 'קנייה פרטית (בדוי)', 70000),
    file(`${Y}-12`, 'advertising', 'רשת פרסום (בדוי)', 300000),
    // read automatically and not checked yet — an estimate
    file(`${Y}-12`, 'advertising', 'רשת פרסום (בדוי)', 300000, { edited_by: null, edited_at: null, edited_fields: [] }),
    file(`${OLD}-11`, 'advertising', 'רשת פרסום (בדוי)', 57850),
  ];
  return { mail_invoice_messages: [{ id: MSG, business_id: BIZ, inbox_id: null, provider_email_id: 'year-demo', status: 'received', reason: null, received_at: `${Y}-03-10T07:00:00Z`,
      from_addr: 'billing@supplier.example.test', subject: 'חשבונית', files: files.length, duplicate_file_ids: [], skipped: [], retry_attempts: 0, processing_until: null,
      created_at: `${Y}-03-10T07:00:00Z`, updated_at: `${Y}-03-10T07:00:00Z` }], mail_invoice_files: files } as unknown as Tables;
}

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    businesses: [{ id: BIZ, name: 'סטודיו דמו', status: 'active', paid_until: null, grace_days: 0 }],
    brands: [{ ...base, name: 'סטודיו דמו', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', entity_type: 'company', vat_rate: 18, pay_link: '', dealer_number: '000000018', legal_name: 'סטודיו דמו',
      street: 'בדיקה', house_no: '1', city: 'עיר', zip: '' }],
    business_finance_profile: [],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: EDITOR, role: 'editor', access: 'full' }],
    profiles: [{ id: OWNER, full_name: 'בעלת העסק', email: 'owner@example.test', current_business_id: BIZ }, { id: EDITOR, full_name: 'עורכת', email: 'editor@example.test', current_business_id: BIZ }],
    business_locations: [{ id: BIZ, business_id: BIZ, name: 'ראשי', kind: 'clinic', address: '', phone: '', hours: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
    registers: [{ id: BIZ, business_id: BIZ, location_id: BIZ, name: 'קופה 1', device: '', active: true, sort: 0, created_at: '2026-01-01T00:00:00Z' }],
    documents: [], payments: [], expenses: [], journal_entries: [], leads: [], catalog_items: [], catalog_variants: [], stock_levels: [],
    stores: [], store_domains: [], employees: [], sales: [], register_shifts: [], booking_services: [], appointments: [], content: [], media: [],
    push_subscriptions: [], quotes: [], document_drafts: [], finance_audit_log: [], finance_access_grants: [], payment_requests: [], payment_plans: [],
    payment_plan_items: [], client_packages: [], recurring_plans: [], recurring_charges: [], tax_allocations: [], document_cancellations: [],
    tax_allocation_rules: [{ version: 4, effective_from: '2026-06-01', threshold_before_vat: 5000, doc_types: [305, 320], requires_customer_dealer: true, verified: false, source_note: 'מקורות משניים' }],
  } as Tables;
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
  const axeFile = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  assert.ok(axeFile, 'axe-core is missing');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  process.env.MAIL_INVOICES_DOMAIN = DOMAIN;
  process.env.RESEND_INBOUND_WEBHOOK_SECRET = `whsec_${Buffer.from('e2e-made-up-key').toString('base64')}`;
  process.env.RESEND_API_KEY = 're_e2e_not_real';

  const tables = { ...seed(), ...mailSeed() } as Tables;
  const server = new FakeSupabase(tables, { businessId: BIZ, userId: OWNER, email: 'owner@example.test', today: TODAY });
  const bucket: Bucket = new Map();
  const db = mailServerDb(server as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  server.mailInvoices9600 = true;
  const route = await import('../../src/app/api/mail-invoices/route') as Record<string, any>;
  const zipRoute = await import('../../src/app/api/mail-invoices/zip/route') as Record<string, any>;
    const routeLog: string[] = [];
  const zipDisposition: string[] = [];

  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const errors: string[] = [];
  const axeFound: string[] = [];
  const contexts: any[] = [];
  let browser: any;
  let current: any = null;
  try {
    await waitForServer(dev);
    // a UTF-8 locale for the browser: without one Chromium names a download with a Hebrew name "download" (a phone does not)
    browser = await chromium.launch({ env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } });
    for (const p of ['/invoices']) for (let i = 0; i < 3; i++) { if (await fetch(`${BASE}${p}`).then((r) => r.ok, () => false)) break; }

    async function open(who: 'owner' | 'editor', viewport: { width: number; height: number }) {
      const userId = who === 'owner' ? OWNER : EDITOR, email = `${who}@example.test`;
      const fake = new FakeSupabase(tables, { businessId: BIZ, userId, email, today: TODAY });
      fake.mailInvoices9600 = server.mailInvoices9600;
      const phone = viewport.width < 600;
      const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', acceptDownloads: true,
        ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
      contexts.push(ctx);
      await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(userId, email))]);
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
      await ctx.route('http://sb.test/**', async (r: any) => {
        const req = r.request();
        if (req.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors });
        try {
          const x = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
          return r.fulfill({ status: x.status, body: x.body ?? '', headers: { ...(x.headers ?? {}), ...cors } });
        } catch (e: any) { return r.fulfill({ status: 500, json: { message: `fake: ${e?.message}` }, headers: cors }); }
      });
      const biz = { id: BIZ, name: 'סטודיו דמו', state: 'active' };
      await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: biz, businesses: [biz], superAdmin: false, access: 'full', role: who === 'owner' ? 'owner' : 'editor' } }));
      await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
      await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
      await ctx.route(`${BASE}/api/notify/sale`, (r: any) => r.fulfill({ json: { sent: 0 } }));
      await ctx.route(`${BASE}/api/finance/tax/status`, (r: any) => r.fulfill({ json: { mode: 'unconfigured', configured: false, connection: null, message: 'החיבור לרשות המסים לא הוגדר.' } }));
      await ctx.route(`${BASE}/api/client-file/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
      await ctx.route(`${BASE}/api/store/**`, (r: any) => r.fulfill({ json: { ok: true, domains: [], vercel: 'not_configured', connected: false } }));
      await ctx.route(`${BASE}/api/mail-invoices**`, async (r: any) => {
        const req = r.request();
        const h = await req.allHeaders();
        const zip = new URL(req.url()).pathname === '/api/mail-invoices/zip';
        (server as any).opts.businessId = BIZ;
        const res: Response = await (zip ? zipRoute : route)[req.method()](new Request(req.url(), { method: req.method(),
          headers: { authorization: h.authorization ?? '', 'content-type': 'application/json', 'x-forwarded-for': who === 'owner' ? '192.0.2.1' : '192.0.2.2' },
          body: req.method() === 'GET' ? undefined : req.postData() }));
        const body = Buffer.from(await res.arrayBuffer());
        routeLog.push(`${res.status} ${req.method()} ${req.url().replace(BASE, '')}`); routeLog.splice(0, routeLog.length - 8);
        const headers: Record<string, string> = {};
        res.headers.forEach((v, k) => { headers[k] = v; });
        // the route's Content-Disposition is checked here (Playwright would take a fulfilled "attachment" as a download of its own —
        // the screen downloads through a blob link)
        if (zip && res.status === 200) { zipDisposition.push(headers['content-disposition'] ?? ''); delete headers['content-disposition']; }
        return r.fulfill({ status: res.status, body, headers });
      });
      ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
      const page = await ctx.newPage();
      page.on('pageerror', (e: Error) => errors.push(e.message));
      page.on('dialog', (d: any) => d.accept());
      current = page;
      return page;
    }
    const goto = async (p: any, to: string) => {
      try { return await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
      catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; return p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    };
    const step = async (name: string, fn: () => Promise<void>) => {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('the step did not end in 180s')), 180_000); });
      try { await Promise.race([fn(), late]); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
      catch (e: any) {
        results.push({ name, ok: false, error: e.message });
        console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}\n  routes:\n    ${routeLog.join('\n    ')}`);
        if (current) await current.screenshot({ path: path.join(SHOTS, `mail-year-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
      } finally { clearTimeout(timer); }
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, `mail-year-${name}.png`), fullPage: true }); };
    const fits = async (p: any, what: string) => {
      await p.waitForTimeout(300);
      const bad: string[] = await p.evaluate(`(() => {
        const w = window.innerWidth, out = [];
        if (document.documentElement.scrollWidth > w + 1) out.push('the page scrolls sideways: ' + document.documentElement.scrollWidth);
        if (document.documentElement.dir !== 'rtl') out.push('not rtl');
        const shown = function (e) { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(e).visibility !== 'hidden'; };
        const inScroller = function (e) { for (let q = e.parentElement; q; q = q.parentElement) { const cs = getComputedStyle(q); if (/(auto|scroll)/.test(cs.overflowX) && q.scrollWidth > q.clientWidth + 1) return true; } return false; };
        Array.from(document.querySelectorAll('button, a, input, select, textarea')).filter(function (e) { return shown(e) && !inScroller(e); })
          .filter(function (e) { const b = e.getBoundingClientRect(); return b.left < -1 || b.right > w + 1; })
          .forEach(function (e) { out.push('off screen: "' + (e.getAttribute('aria-label') || e.textContent || '').trim().slice(0, 30) + '"'); });
        return out.slice(0, 8);
      })()`);
      assert.deepEqual(bad, [], `${what}: ${bad.join(' · ')}`);
    };
    const axe = async (p: any, what: string) => {
      if (!(await p.evaluate('Boolean(window.axe)'))) await p.addScriptTag({ content: axeSrc });
      const found: string[] = await p.evaluate(async () => {
        const el = document.querySelector('[data-testid="mail-year"]');
        if (!el) throw new Error('no year card');
        const r = await (window as any).axe.run(el, { resultTypes: ['violations'] });
        return r.violations.map((v: any) => `${v.id}: ${v.nodes.slice(0, 2).map((n: any) => n.html.slice(0, 90)).join(' | ')}`);
      });
      axeFound.push(...found.map((f) => `${what}: ${f}`));
    };
    const screen = async (p: any, to = '/invoices') => { await goto(p, to); await p.getByTestId('mail-archive-line').waitFor({ timeout: 120_000 }); };

    const card = (p: any) => p.getByTestId('mail-year');
    // 2.171.0 — a row of a month: [the month, the count (data-count), the count AS SHOWN, the sum] (the bar in between; the count
    // is a muted word after the sum — its visible text compared to the wording, exactly)
    const table = async (p: any): Promise<string[][]> => card(p).getByTestId('mail-year-row').evaluateAll((rows: any[]) => rows.map((r) => {
      const [month, , sum] = Array.from(r.children as any[]);
      const x = (sum as any).cloneNode(true); x.querySelectorAll('.sr-only, [data-testid="mail-year-count"]').forEach((e: any) => e.remove());
      const shownCount = (sum as any).querySelector('[data-testid="mail-year-count"]');
      return [String((month as any).textContent).trim(), r.dataset.count || '—', shownCount ? String(shownCount.innerText).trim() : '—', String(x.textContent).trim()]; }));
    type Sums = Record<number, [number, number, boolean?]>;
    const expectTable = async (p: any, year: number, months: Sums, total: [number, number, boolean?], what: string) => {
      const money = (a: number, e?: boolean) => `${ilsAgorot(a)}${e ? '*' : ''}`;
      const words = (n: number) => (n === 1 ? 'חשבונית אחת' : `${n} חשבוניות`);
      const rows = Array.from({ length: 12 }, (_, i) => { const m = months[i + 1];
        return [monthLabel(`${year}-${m2(i + 1)}`).split(' ')[0], m ? String(m[0]) : '—', m ? words(m[0]) : '—', m ? money(m[1], m[2]) : '—']; });
      assert.deepEqual(await table(p), rows, what);
      // the year's total — on top: the year in its label, the sum and the count line — each exactly ("7 חשבוניות" ≠ "17 חשבוניות")
      const text = (id: string) => card(p).getByTestId(id).evaluate((e: any) => { const x = e.cloneNode(true); x.querySelectorAll('.sr-only').forEach((s: any) => s.remove()); return String(x.textContent).trim(); });
      const tot = await text('mail-year-total');
      assert.ok(tot.includes(`${year}`), `${what}: the year in the total (${tot})`);
      assert.equal(await text('mail-year-total-sum'), money(total[1], total[2]), `${what}: the total's sum`);
      assert.equal(await text('mail-year-total-count'), words(total[0]), `${what}: the total's count line`);
    };
    const AD: Sums = { 3: [2, 125050], 5: [3, 50000], 12: [2, 600000, true] };
    const category = (p: any) => p.getByTestId('mail-year-category');
    const year = (p: any) => p.getByTestId('mail-year-year');

    for (const [size, viewport] of [['phone', PHONE], ['desktop', DESK]] as const) {
      let p: any;
      await step(`${size}: the card opens on "פרסום" and the newest year that has it; the 12 rows and the total`, async () => {
        p = await open('owner', viewport);
        await screen(p);
        // 2.171.0 — the year is a tab of the summaries card
        await p.getByRole('tab', { name: 'שנתי' }).click();
        await card(p).waitFor();
        assert.equal(await category(p).inputValue(), 'advertising');
        assert.equal(await year(p).inputValue(), String(Y));
        assert.deepEqual(await year(p).locator('option').allTextContents(), [String(THIS), String(Y), String(OLD)]);
        await expectTable(p, Y, AD, [7, 775050, true], 'advertising, last year: no duplicate (July), no hidden file (August), no private purchase');
        assert.equal(await card(p).getByTestId('mail-year-row').count(), 12);
        assert.match(await card(p).getByTestId('mail-year-total').innerText(), new RegExp(`סה״כ פרסום ${Y}`));
      });
      await step(`${size}: the note of what is not in the sum, and the estimate mark (seen as "*", read as "כולל הערכה")`, async () => {
        assert.equal((await card(p).getByTestId('mail-year-left-out').innerText()).trim(), `לא בסכום (בכל החודש): ${monthLabel(`${Y}-05`).split(' ')[0]} — 1 בקריאה, 1 במטבע אחר`);
        const dec = card(p).getByTestId('mail-year-row').nth(11);
        assert.equal(await dec.locator('[aria-hidden="true"][title="כולל הערכה"]').textContent(), '*');
        assert.equal(await dec.locator('.sr-only').textContent(), 'כולל הערכה');
        assert.match(await card(p).textContent(), /\* — כולל ערכים שנקראו אוטומטית/, 'in "מה נספר?"');
      });
      await step(`${size}: right to left — the month on the right, then the count, then the sum; no sideways scroll; screenshot`, async () => {
        const x: number[] = await card(p).getByTestId('mail-year-row').nth(2).evaluate((r: any) => Array.from(r.children as any[]).map((c: any) => c.getBoundingClientRect().x));
        assert.ok(x[0] > x[1] && x[1] > x[2], `columns right to left: ${x}`);
        const inside: boolean = await card(p).evaluate((el: any) => Array.from(el.querySelectorAll('*:not(.sr-only)')).every((e: any) => {
          const b = e.getBoundingClientRect(), c = el.getBoundingClientRect(); return !b.width || (b.left >= c.left - 1 && b.right <= c.right + 1); }));
        assert.ok(inside, 'something sticks out of the year card');
        await fits(p, `${size} months screen`);
        await shot(p, `${size}-months`);
        await card(p).screenshot({ path: path.join(SHOTS, `mail-year-${size}-card.png`) });
      });
      await step(`${size}: axe (WCAG A/AA, every impact) on the year card`, async () => {
        const before = axeFound.length;
        await axe(p, `${size} year card`);
        assert.deepEqual(axeFound.slice(before), []);
      });
      await step(`${size}: switching the year and the category`, async () => {
        await year(p).selectOption(String(OLD));
        await expectTable(p, OLD, { 11: [1, 57850] }, [1, 57850], 'the year before');
        assert.equal(await card(p).getByTestId('mail-year-left-out').count(), 0);
        await year(p).selectOption(String(THIS));
        await expectTable(p, THIS, {}, [0, 0], 'this year: nothing');
        await year(p).selectOption(String(Y));
        await category(p).selectOption('');
        await expectTable(p, Y, { ...AD, 3: [3, 135050] }, [8, 785050, true], 'all: with utilities, without the private purchase');
        assert.match(await card(p).textContent(), /קניות פרטיות — לא ב"כל הקטגוריות"/);
        await category(p).selectOption('private');
        await expectTable(p, Y, { 9: [1, 70000] }, [1, 70000], 'private purchases, when chosen');
        await category(p).selectOption('utilities');
        await expectTable(p, Y, { 3: [1, 10000] }, [1, 10000], 'utilities');
        await category(p).selectOption('none');
        await expectTable(p, Y, {}, [0, 0], 'no category: nothing');
        await category(p).selectOption('advertising');
        await expectTable(p, Y, AD, [7, 775050, true], 'back');
        await fits(p, `${size} after switching`);
      });
    }

    await step('phone: a file is moved to "פרסום" in the edit form; the year card then counts it', async () => {
      const p = await open('owner', PHONE);
      await screen(p, `/invoices?month=${Y}-03`);
      const utilities = p.locator('details', { hasText: 'חשבונות שוטפים' }).first();
      await utilities.waitFor();
      if (!(await utilities.evaluate((d: any) => d.open))) await utilities.locator('summary').click();
      await utilities.getByTestId('mail-file').getByRole('button', { name: 'עריכה' }).click();
      const dialog = p.getByRole('dialog');
      const sel = dialog.getByLabel('קטגוריה');
      assert.deepEqual(await sel.locator('option').allTextContents(),
        ['ללא קטגוריה', 'קניות לעסק', 'ניקיון', 'ציוד', 'שיפוץ', 'חשבונות שוטפים', 'פרסום', 'קניות פרטיות', 'אחר']);
      await sel.selectOption('advertising');
      // a native list does not open in headless Chromium: shown as a list box for the screenshot only
      await sel.evaluate((s: any) => { s.setAttribute('size', String(s.options.length)); s.style.height = 'auto'; });
      await fits(p, 'phone edit form');
      await p.screenshot({ path: path.join(SHOTS, 'mail-year-phone-edit-categories.png') });
      await sel.evaluate((s: any) => { s.removeAttribute('size'); s.style.height = ''; });
      await dialog.getByRole('button', { name: 'שמירה' }).click();
      await dialog.waitFor({ state: 'hidden' });
      await p.locator('details', { hasText: 'פרסום' }).first().waitFor();
      const saved = (tables as any).mail_invoice_files.find((f: any) => f.supplier === 'סוכנות מודעות (בדוי)');
      assert.equal(saved.category, 'advertising');
      await screen(p);
      await p.getByRole('tab', { name: 'שנתי' }).click();
      await expectTable(p, Y, { ...AD, 3: [3, 135050] }, [8, 785050, true], 'after the edit');
    });

    await step('desktop: the edit form lists "פרסום" (screenshot)', async () => {
      const p = await open('owner', DESK);
      await screen(p, `/invoices?month=${Y}-03`);
      const ads = p.locator('details', { hasText: 'פרסום' }).first();
      await ads.waitFor();
      if (!(await ads.evaluate((d: any) => d.open))) await ads.locator('summary').click();
      await ads.getByRole('button', { name: 'עריכה' }).first().click();
      const sel = p.getByRole('dialog').getByLabel('קטגוריה');
      assert.equal(await sel.inputValue(), 'advertising');
      await sel.evaluate((s: any) => { s.setAttribute('size', String(s.options.length)); s.style.height = 'auto'; });
      await fits(p, 'desktop edit form');
      await p.screenshot({ path: path.join(SHOTS, 'mail-year-desktop-edit-categories.png') });
    });

    await step('no page error', async () => { assert.deepEqual(errors, []); });
  } finally {
    for (const c of contexts) await c.close().catch(() => null);
    await browser?.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { /* gone */ }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length || results.length === 0 ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
