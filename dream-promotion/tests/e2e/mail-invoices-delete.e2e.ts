/**
 * 2.164.0 — "חשבוניות מהמייל": the owner's "מחיקה" and the possible duplicates, end to end on the screen (migration 9900 —
 * tests/mail-invoices-model.ts, mailModel.v9900). The same set-up as mail-invoices-links.e2e.ts (`next dev` for the screens; the
 * real routes in-process; the mails through receive() with a fake Resend; the AI faked). Clicked through on a phone and a desktop:
 * an editor sees no "מחיקה" and, on "ייתכן שזו כפילות", "זו כפילות — הסתרה" / "זו חשבונית אחרת"; the owner sees "מחיקה" on every
 * file row, the question ("למחוק את החשבונית לצמיתות?…", "ביטול" changes nothing), deletes from the card ("זו כפילות — מחיקה" →
 * "נמחק": gone from the screen, the sums and the bucket); and "קריאה מחדש של חשבוניות ישנות" (the owner only, once in 24 hours) with its question. RTL, nothing off
 * the screen, axe. A demo business; every value invented.
 *
 * Run: npx -y tsx tests/e2e/mail-invoices-delete.e2e.ts   (starts `next dev` on port 3277; needs Chromium and axe-core)
 * Screenshots: E2E_SHOTS (default tests/e2e/shots, mail-delete-*).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { mailServerDb, type Bucket } from '../mail-invoices-model';
import { PDF } from '../mail-eml-fixture';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_MAIL_DELETE_PORT ?? 3277);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.E2E_SHOTS ?? path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000f9';
const OWNER = 'a0000000-0000-4000-8000-0000000000f1';
const EDITOR = 'a0000000-0000-4000-8000-0000000000f2';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const DOMAIN = 'invoices.example.test';
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const MONTH = TODAY.slice(0, 7);
const PREV = (([y, m]) => (m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`))(MONTH.split('-').map(Number));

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

  const tables = seed();
  const server = new FakeSupabase(tables, { businessId: BIZ, userId: OWNER, email: 'owner@example.test', today: TODAY });
  const bucket: Bucket = new Map();
  const db = mailServerDb(server as any, bucket);
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
  const route = await import('../../src/app/api/mail-invoices/route') as Record<string, any>;
  const zipRoute = await import('../../src/app/api/mail-invoices/zip/route') as Record<string, any>;
  const { receive, runAi } = await import('../../src/lib/server/mail-invoices');
  const routeLog: string[] = [];
  const zipDisposition: string[] = [];
  void zipDisposition;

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
        if (current) await current.screenshot({ path: path.join(SHOTS, `mail-delete-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
      } finally { clearTimeout(timer); }
    };
    const shot = async (p: any, name: string) => { await p.waitForTimeout(400); await p.screenshot({ path: path.join(SHOTS, `mail-delete-${name}.png`), fullPage: true }); };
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
        const el = document.querySelector('main') ?? document.body;
        const r = await (window as any).axe.run(el, { resultTypes: ['violations'] });
        return r.violations.filter((v: any) => v.impact === 'serious' || v.impact === 'critical').map((v: any) => `${v.id}: ${v.nodes.slice(0, 2).map((n: any) => n.html.slice(0, 90)).join(' | ')}`);
      });
      axeFound.push(...found.map((f) => `${what}: ${f}`));
    };
    const screen = async (p: any, to = '/invoices') => { await goto(p, to); await p.getByTestId('mail-archive-line').waitFor({ timeout: 120_000 }); };
    const files = new Map<string, Uint8Array>();
    let address = '';
    server.mailInvoices9600 = true;
    /** a mail with attachments, received two hours ago */
    const mail = async (id: string, atts: { filename: string; bytes: Uint8Array }[]) => {
      const get = async (p: string) => {
        if (!p.includes('/attachments')) return { status: 200, json: { html: null, text: null, headers: { 'content-type': 'multipart/mixed' } } };
        return { status: 200, json: { has_more: false, data: atts.map((a, i) => { const url = `https://files.resend.example/${id}/${i}`; files.set(url, a.bytes);
          return { id: `att_${i}`, filename: a.filename, content_type: 'application/pdf', size: a.bytes.length, content_disposition: 'attachment', download_url: url }; }) } };
      };
      const r = await receive({ type: 'email.received', data: { email_id: id, created_at: new Date(Date.now() - 2 * 3_600_000).toISOString(), from: 'ספק דמו <billing@supplier.example>',
        to: [address], subject: `חשבונית ${id}` } }, { db, env: { domain: DOMAIN, secret: 'x', apiKey: 'x', authservId: 'mx.example.test' }, get, download: async (u) => files.get(u)!, until: Date.now() + 40_000 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    };
    const byName = (n: string) => tables.mail_invoice_files!.find((f: any) => f.filename === n);

    await step('the owner opens the address; the mails arrive; the AI reads two pairs of the same supplier and total, a day apart', async () => {
      const p = await open('owner', PHONE);
      await screen(p);
      await p.getByRole('button', { name: 'יצירת כתובת' }).click();
      address = (await p.getByTestId('mail-address').innerText()).trim();
      await mail('taxi1', [{ filename: 'taxi-invoice.pdf', bytes: PDF('taxi invoice e2e') }]);
      await mail('taxi2', [{ filename: 'taxi-receipt.pdf', bytes: PDF('taxi receipt e2e') }]);
      await mail('cafe1', [{ filename: 'cafe-1.pdf', bytes: PDF('cafe one e2e') }, { filename: 'cafe-2.pdf', bytes: PDF('cafe two e2e') }]);
      const said: Record<string, Record<string, unknown>> = {
        'taxi-invoice.pdf': { supplierName: 'מוניות דמו', supplierDocType: 'tax_invoice', supplierDocNumber: '501', docDate: `${PREV}-08`, total: 42.5, mailCategory: 'business' },
        'taxi-receipt.pdf': { supplierName: 'מוניות דמו', supplierDocType: 'receipt', supplierDocNumber: 'R-77', docDate: `${PREV}-09`, total: 42.5, mailCategory: 'business' },
        'cafe-1.pdf': { supplierName: 'קפה דמו', supplierDocNumber: '11', docDate: `${PREV}-05`, total: 30, mailCategory: 'business' },
        'cafe-2.pdf': { supplierName: 'קפה דמו', supplierDocNumber: '12', docDate: `${PREV}-05`, total: 30, mailCategory: 'business' },
      };
      const order = tables.mail_invoice_files!.map((f: any) => f.filename);
      let k = 0;
      (globalThis as any).__DP_TEST_AI_FETCH__ = async () => new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-test',
        content: [{ type: 'text', text: JSON.stringify(said[order[k++]] ?? {}) }], stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { 'content-type': 'application/json' } });
      await runAi(db, { key: 'sk-test-not-real', until: Date.now() + 60_000 });
      assert.deepEqual(['taxi-invoice.pdf', 'taxi-receipt.pdf', 'cafe-1.pdf', 'cafe-2.pdf'].map((n) => byName(n)!.review_reason), [null, 'possible_duplicate', null, 'possible_duplicate']);
    });

    for (const [vp, name] of [[PHONE, 'phone'], [DESK, 'desktop']] as const) {
      await step(`an editor (${name}): no "מחיקה" anywhere; "ייתכן שזו כפילות" with the other invoice, "זו כפילות — הסתרה" and "זו חשבונית אחרת"`, async () => {
        const p = await open('editor', vp);
        await screen(p, `/invoices?month=${PREV}`);
        const card = p.getByTestId('mail-possible');
        await card.waitFor();
        assert.match(await card.innerText(), /ייתכן שזו כפילות \(2\)/);
        const taxi = card.getByTestId('mail-possible-file').filter({ hasText: 'מוניות דמו' });
        assert.match(await taxi.getByTestId('mail-possible-other').innerText(), /ואולי אותה חשבונית כמו: מוניות דמו · 08\//);
        assert.equal(await taxi.getByRole('button', { name: 'זו כפילות — הסתרה' }).count(), 1);
        assert.equal(await taxi.getByRole('button', { name: 'זו חשבונית אחרת' }).count(), 1);
        await p.getByTestId('mail-file').first().waitFor();
        assert.equal(await p.getByRole('button', { name: /מחיקה/ }).count(), 0, 'an editor never sees "מחיקה"');
        if (name === 'phone') {
          await screen(p);
          await p.getByRole('list', { name: 'חודשים' }).waitFor();
          assert.equal(await p.getByTestId('mail-reread-all').count(), 0, 'the re-read is the owner\'s');
          await screen(p, `/invoices?month=${PREV}`);
          await p.getByTestId('mail-possible').waitFor();
        }
        await fits(p, `the month — an editor (${name})`);
        await axe(p, `the month — an editor (${name})`);
        await shot(p, `editor-${name}`);
        if (name === 'desktop') {
          // "זו חשבונית אחרת" on the cafe pair: cleared (and never flagged again); the card has one left
          await card.getByTestId('mail-possible-file').filter({ hasText: 'קפה דמו' }).getByRole('button', { name: 'זו חשבונית אחרת' }).click();
          await p.getByText('סומן "חשבונית אחרת"').waitFor();
          assert.equal(byName('cafe-2.pdf')!.review_reason, null);
          assert.ok(byName('cafe-2.pdf')!.edited_fields.includes('not_possible_duplicate'), 'the marker — never flagged again');
          assert.ok(!byName('cafe-2.pdf')!.edited_fields.includes('duplicate_of'), 'not a duplicate — only the marker');
          await p.getByText('ייתכן שזו כפילות (1)').waitFor();
        }
      });
    }

    await step('the owner (phone): "מחיקה" on every file row; the question, and "ביטול" changes nothing', async () => {
      const p = await open('owner', PHONE);
      await screen(p, `/invoices?month=${PREV}`);
      await p.getByTestId('mail-file').first().waitFor();
      const rows = p.getByTestId('mail-file');
      const n = await rows.count();
      assert.equal(n, 4);
      for (let i = 0; i < n; i++) assert.equal(await rows.nth(i).getByRole('button', { name: 'מחיקה', exact: true }).count(), 1, `row ${i}`);
      const card = p.getByTestId('mail-possible');
      assert.equal(await card.getByRole('button', { name: 'זו כפילות — מחיקה' }).count(), 1);
      assert.equal(await card.getByRole('button', { name: 'זו כפילות — הסתרה' }).count(), 0, 'the owner deletes — not hides');
      await rows.first().getByRole('button', { name: 'מחיקה', exact: true }).click();
      const dialog = p.getByRole('dialog');
      await dialog.waitFor();
      assert.match(await dialog.innerText(), /למחוק את החשבונית לצמיתות\?[\s\S]*הקובץ יימחק מהארכיון ומהסיכומים\. אם אותו קובץ יגיע שוב במייל — הוא לא ייקלט\./);
      assert.equal(await dialog.getByRole('button', { name: 'מחיקה' }).count(), 1);
      // which one: the supplier, the amount, the date, the number and the file's name (two lookalikes told apart)
      const which = await dialog.getByTestId('mail-delete-which').innerText();
      const first = tables.mail_invoice_files!.find((f: any) => which.includes(f.filename))!;
      assert.ok(first, 'the file name is shown');
      assert.ok(which.includes(first.supplier) && which.includes(first.invoice_number), which);
      assert.match(which, /תאריך[\s\S]*\d{2}\/\d{2}\/\d{4}/);
      await fits(p, 'the question (phone)');
      await axe(p, 'the question (phone)');
      await shot(p, 'question-phone');
      await dialog.getByRole('button', { name: 'ביטול' }).click();
      await dialog.waitFor({ state: 'detached' });
      assert.equal(tables.mail_invoice_files!.length, 4, 'nothing deleted');
      await fits(p, 'the month — the owner (phone)');
      await axe(p, 'the month — the owner (phone)');
      await shot(p, 'owner-phone');
    });

    await step('the owner (desktop): "זו כפילות — מחיקה" → the question → "נמחק": gone from the screen, the sums, the bucket; the same file again — not kept', async () => {
      const p = await open('owner', DESK);
      await screen(p, `/invoices?month=${PREV}`);
      const card = p.getByTestId('mail-possible');
      await card.waitFor();
      const receipt = byName('taxi-receipt.pdf')!;
      const path0 = receipt.storage_path;
      assert.ok(bucket.has(path0));
      assert.match(await p.getByText('📁').first().locator('xpath=ancestor::summary').innerText(), /₪145/, 'before: 42.50 × 2 + 30 × 2');
      await card.getByRole('button', { name: 'זו כפילות — מחיקה' }).click();
      const dialog = p.getByRole('dialog');
      await dialog.getByRole('button', { name: 'מחיקה' }).click();
      await p.getByText('נמחק', { exact: true }).waitFor();
      await card.waitFor({ state: 'detached' });
      assert.equal(byName('taxi-receipt.pdf'), undefined, 'the row is gone');
      assert.ok(!bucket.has(path0), 'the object is gone');
      assert.equal(await p.getByTestId('mail-file').count(), 3);
      // the sums without it (the month read again after the delete)
      await p.getByText('📁').first().locator('xpath=ancestor::summary').filter({ hasText: '₪102.50' }).waitFor({ timeout: 15_000 });
      await fits(p, 'after the delete (desktop)');
      await axe(p, 'after the delete (desktop)');
      await shot(p, 'deleted-desktop');
      // the same file forwarded again: never kept again (the database remembers it)
      await mail('taxi2-again', [{ filename: 'taxi-receipt.pdf', bytes: PDF('taxi receipt e2e') }]);
      assert.equal(byName('taxi-receipt.pdf'), undefined);
      assert.notEqual(tables.mail_invoice_messages!.find((m: any) => m.provider_email_id === 'taxi2-again')!.status, 'failed');
    });

    await step('"קריאה מחדש של חשבוניות ישנות" (the owner): its question, "נשלחו 3 חשבוניות לקריאה מחדש", the reading note; again — once in 24 hours', async () => {
      // the three left were read "before the update" (no number, no type)
      for (const f of tables.mail_invoice_files!) Object.assign(f, { invoice_number: null, doc_type: null });
      const p = await open('owner', PHONE);
      await screen(p);
      const box = p.getByTestId('mail-reread-all');
      await box.waitFor();
      await box.getByRole('button', { name: 'קריאה מחדש של חשבוניות ישנות' }).click();
      const dialog = p.getByRole('dialog');
      assert.match(await dialog.innerText(), /הקריאה האוטומטית תקרא שוב חשבוניות שנקראו לפני העדכון, כדי למלא מספר חשבונית וסוג מסמך ולזהות כפילויות\. זה לוקח זמן — כ-4 חשבוניות כל 2 דקות\. ערכים שמילאת ביד לא ישתנו\./);
      await axe(p, 'the re-read question (phone)');
      await dialog.getByRole('button', { name: 'קריאה מחדש' }).click();
      await p.getByText('נשלחו 3 חשבוניות לקריאה מחדש').waitFor();
      assert.ok(tables.mail_invoice_files!.every((f: any) => f.ai_status === 'pending'));
      await fits(p, 'the months (phone)');
      await shot(p, 'reread-phone');
      // again the same day: refused, with when (Israel time)
      await box.getByRole('button', { name: 'קריאה מחדש של חשבוניות ישנות' }).click();
      await dialog.getByRole('button', { name: 'קריאה מחדש' }).click();
      await p.getByText(/אפשר להפעיל קריאה מחדש פעם ב-24 שעות\. אפשר שוב ב-\d{1,2}\.\d{1,2} בשעה \d{2}:\d{2}/).waitFor();
      // the month: the files read again wait in "בקריאה…", and it says why the folders are empty for now
      const files0 = tables.mail_invoice_files!.map((f: any) => f.month);
      await screen(p, `/invoices?month=${files0[0]}`);
      await p.getByTestId('mail-reading-again').waitFor();
      assert.match(await p.getByTestId('mail-reading-again').innerText(), /נקראות שוב/);
      await fits(p, 'the reading note (phone)');
      await axe(p, 'the reading note (phone)');
      await shot(p, 'reading-again-phone');
    });

    await step('axe: no serious or critical violation', async () => { assert.deepEqual(axeFound, []); });
    await step('no page errors', async () => { assert.deepEqual(errors, []); });
  } finally {
    for (const c of contexts) await c.close().catch(() => null);
    await browser?.close().catch(() => null);
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { dev.kill(); }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
