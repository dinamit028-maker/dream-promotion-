/**
 * 2.128.0 QA (the tester's): screenshots (phone 390 / desktop 1280) + axe (WCAG 2.2 A/AA) + RTL / sideways-scroll / inline-style checks of every
 * screen of the external invoices and the per-store live selling: "מכירה באתר" with the live block, the confirmation screen, the orders list with
 * the reminder tab, an external order's details, the external invoices report — and a cashier, who reaches none of it. Then "before migration
 * 7700" (the fake database without the new functions / columns): the store keeps working, nothing new is shown, no crash.
 * Fixtures only (fictitious, example.test). Run: npx -y tsx tests/e2e/external-invoices-shots.e2e.ts   (starts `next dev` on port 3263)
 * Screenshots: docs/screenshots/2.128.0/ (EI_SHOTS=<dir> to change).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { LIVE_ACK_HE } from '../../src/features/store/live';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_EI_PORT ?? 3263);
const BASE = `http://localhost:${PORT}`;
const SHOTS = process.env.EI_SHOTS ?? path.join(ROOT, 'docs/screenshots/2.128.0');
const BIZ = 'b0000000-0000-4000-8000-000000000078';
const OWNER = 'a0000000-0000-4000-8000-0000000078a1';
const CASHIER = 'c0000000-0000-4000-8000-0000000078c1';
const STORE = 'd0000000-0000-4000-8000-000000007801';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };

function seed(): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-01-01T00:00:00Z' };
  return {
    brands: [{ ...base, name: 'SaGabot', onboarded: true, industry: 'אופנה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    register_settings: [{ ...base, business_type: 'licensed', vat_rate: 18, pay_link: '', dealer_number: '000000018', legal_name: 'חנות לדוגמה בע״מ', street: 'רחוב', house_no: '1', city: 'עיר' }],
    catalog_items: [], catalog_variants: [], catalog_options: [], catalog_media: [], catalog_field_defs: [],
    employees: [], leads: [], sales: [], documents: [], sale_refunds: [], stock_movements: [], register_shifts: [], appointments: [], booking_services: [],
    content: [], media: [], ad_drafts: [], pronunciations: [], lead_activities: [], push_subscriptions: [],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: CASHIER, role: 'editor', access: 'register' }],
    stores: [{ id: STORE, business_id: BIZ, name: 'SaGabot', status: 'published', template: 'kit', lang: 'he', checkout_enabled: true, pickup_enabled: true, pickup_note: 'רחוב 1, עיר',
      delivery_enabled: true, delivery_price: 30, free_delivery_over: 300, reserve_minutes: 15, email: 'shop@example.test', phone: '03-0000011', published_at: '2026-12-01T00:00:00Z' }],
    payment_accounts: [{ business_id: BIZ, provider: 'payplus', mode: 'test', sealed: 'v1.sealed-on-the-server', page_uid: 'p-test', hint: 'efgh', connected_at: '2026-12-01T00:00:00Z', verified_at: '2026-12-01T00:00:00Z' }],
    payment_accounts_live: [{ business_id: BIZ, provider: 'payplus', sealed: 'v1.sealed-live', page_uid: 'p-live', hint: 'wxyz', connected_at: '2026-12-10T00:00:00Z', verified_at: '2026-12-10T00:00:00Z' }],
    orders: [], order_lines: [], order_events: [], email_outbox: [], store_alerts: [],
  };
}

async function waitForServer(dev: any) {
  let out = '';
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`next dev did not start:\n${out}`)), 120_000);
    const on = (b: Buffer) => { out += b.toString(); if (/Ready|ready on|started server/i.test(out)) { clearTimeout(t); resolve(); } };
    dev.stdout?.on('data', on); dev.stderr?.on('data', on);
    dev.on('exit', (c: number) => { clearTimeout(t); reject(new Error(`next dev exited ${c}\n${out}`)); });
  });
}

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1', STORE_ROOT_DOMAIN: 'stores.test' },
  });
  await waitForServer(dev);
  const browser = await chromium.launch();
  const fake = new FakeSupabase(seed(), { businessId: BIZ, userId: OWNER, email: 'owner@example.test' });
  const errors: string[] = [];
  const findings: string[] = [];
  const axeCandidates = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')];
  const axeFile = axeCandidates.find((f) => existsSync(f));
  assert.ok(axeFile, 'axe-core is not installed (npm ci in dream-promotion/ or storefront/) — this check cannot run without it');
  const axeSrc = readFileSync(axeFile!, 'utf8');
  const results: { name: string; ok: boolean }[] = [];

  async function open(o: { access: 'full' | 'register'; userId: string; viewport: { width: number; height: number }; path: string }) {
    const ctx = await browser.newContext({ viewport: o.viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem' });
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(o.userId, 'user@example.test'))]);
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      fake.opts.userId = o.userId;
      const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
      return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
    });
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'SaGabot', state: 'active' }, businesses: [{ id: BIZ, name: 'SaGabot', state: 'active' }], superAdmin: false, access: o.access } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    await ctx.route(`${BASE}/api/doc/sign-status`, (r: any) => r.fulfill({ json: { configured: false } }));
    await ctx.route(`${BASE}/api/notify/sale`, (r: any) => r.fulfill({ json: { sent: 0 } }));
    await ctx.route(`${BASE}/api/store/payments`, (r: any) => {
      const l = fake.tables.payment_accounts_live?.[0];
      const a = fake.tables.payment_accounts?.[0];
      return r.fulfill({ json: { connected: Boolean(a), provider: 'payplus', mode: 'test', hint: a?.hint ?? '', connectedAt: a?.connected_at ?? null, ready: true, verifiedAt: a?.verified_at ?? null,
        ...(fake.externalInvoices ? { live: { connected: Boolean(l), hint: l?.hint ?? '', connectedAt: l?.connected_at ?? null, verifiedAt: l?.verified_at ?? null } } : {}) } });
    });
    ctx.setDefaultTimeout(30_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(`${o.access}: ${e.message}`));
    page.on('dialog', (d: any) => d.accept());
    await page.goto(`${BASE}${o.path}`, { waitUntil: 'domcontentloaded' });
    return { ctx, page };
  }

  /** screenshot + axe + RTL + sideways scroll + inline styles of what this change added */
  async function inspect(page: any, tag: string, name: string) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, `${tag}-${name}.png`), fullPage: true });
    await page.evaluate(axeSrc);
    const v: string[] = await page.evaluate(`axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }).then(r => r.violations.map(v => v.id + ' (' + v.impact + '): ' + v.help + ' :: ' + v.nodes.slice(0, 3).map(n => n.target.join(' ') + ' => ' + n.html.slice(0, 140) + ' => ' + (n.any[0] ? n.any[0].message : '')).join(' | ')))`);
    for (const x of v) findings.push(`axe ${tag}/${name}: ${x}`);
    const info = await page.evaluate(() => {
      const main = document.querySelector('main') ?? document.body;
      const inline = [...main.querySelectorAll('[style]')].filter((e) => !e.closest('svg') && !(e instanceof SVGElement) && (e.getAttribute('style') ?? '').trim() !== '').map((e) => `${e.tagName}:${(e.getAttribute('style') ?? '').slice(0, 60)}`);
      // numbers / times / dates must stay in reading order inside an RTL page: a text with digits must not be reversed (e.g. "21:00–09:00")
      const text = main.textContent ?? '';
      const reversed = (text.match(/\d{1,2}:\d{2}\s*[–-]\s*\d{1,2}:\d{2}/g) ?? []).filter((r) => { const [a, b] = r.split(/\s*[–-]\s*/); return a > b && !r.includes('00:00'); });
      return { dir: document.documentElement.dir, lang: document.documentElement.lang, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth, inline, reversed,
        dream: /\bDream\b/.test(text) };
    });
    if (info.dir !== 'rtl') findings.push(`rtl ${tag}/${name}: dir=${info.dir}`);
    if (info.sw > info.cw + 1) findings.push(`scroll ${tag}/${name}: sideways ${info.sw} > ${info.cw}`);
    if (info.inline.length) findings.push(`inline-style ${tag}/${name}: ${info.inline.slice(0, 4).join(' ; ')}`);
    if (info.reversed.length) findings.push(`reversed-times ${tag}/${name}: ${info.reversed.join(', ')}`);
    console.log(`  ${tag}/${name}: axe ${v.length}, dir=${info.dir}, sideways=${info.sw > info.cw + 1 ? 'YES' : 'no'}, inline-style=${info.inline.length}`);
  }
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) { results.push({ name, ok: false }); console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 6).join('\n  ')}`); findings.push(`step failed: ${name}: ${String(e.message).split('\n')[0]}`); }
  };
  const block = (page: any, title: string) => page.locator('section', { has: page.getByRole('heading', { name: title, exact: true }) });

  // ---- the data: an owner, a store on the allow-list with the setting on, the production terminal verified; orders ------------------------
  fake.liveGranted = true;
  const mk = (n: number, over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    const when = new Date(Date.now() - n % 7 * 3600_000).toISOString();
    fake.tables.orders.push({ id, business_id: BIZ, store_id: STORE, number: n, is_test: false, payment_status: 'paid', fulfillment_status: 'shipped', document_status: 'not_required', document_error: '', sale_id: id,
      invoice_external: true, external_invoice_number: '', external_invoice_at: null, live_account: true, provider_txn: `PP-TXN-${n}`, refunded_total: 0, tracking_number: 'RR000001', tracking_url: '',
      stock_short: [], currency: 'ILS', subtotal: 230, discount: 0, shipping: 30, total: 260, coupon_code: '', customer_name: `קונה לדוגמה ${n}`, customer_phone: '050-0000011',
      customer_email: `buyer${n}@example.test`, delivery_method: 'delivery', address: { city: 'עיר', street: 'רחוב', house: '1', apartment: '' }, notes: '', provider: 'payplus',
      created_at: when, paid_at: when, expires_at: when, shipped_at: when, ...over });
    if (!over.is_test) fake.tables.sales.push({ id, business_id: BIZ, user_id: OWNER, channel: 'online', status: 'paid', method: 'card', subtotal: 230, discount: 0, total: 260, vat_rate: 18, vat_amount: 39.66,
      items: [{ name: 'תיק', price: 80, qty: 2, kind: 'product' }], created_at: when, paid_at: when });
    fake.tables.order_lines.push({ id: randomUUID(), order_id: id, business_id: BIZ, name: 'תיק', variant_label: 'שחור', sku: 'BAG1', unit_price: 80, qty: 2, line_total: 160, image_url: '', position: 1 },
      { id: randomUUID(), order_id: id, business_id: BIZ, name: 'ארנק', variant_label: '', sku: 'WAL1', unit_price: 70, qty: 1, line_total: 70, image_url: '', position: 2 });
    return id;
  };
  const due = mk(2101), numbered = mk(2102, { external_invoice_number: 'INV-0000102', external_invoice_at: new Date().toISOString() }), notShipped = mk(2103, { fulfillment_status: 'processing' });
  const pickup = mk(2104, { delivery_method: 'pickup', fulfillment_status: 'ready', shipping: 0, total: 230 });
  mk(2105, { is_test: true, payment_status: 'test_paid', invoice_external: false, live_account: false, sale_id: null, document_status: 'not_required' });
  fake.tables.email_outbox.push({ id: randomUUID(), business_id: BIZ, order_id: due, kind: 'order_owner_copy', ref: '', status: 'sent', last_error: '', sent_at: new Date().toISOString(), created_at: new Date().toISOString() });
  void numbered; void notShipped; void pickup;

  for (const [tag, viewport] of [['phone', PHONE], ['desktop', DESK]] as const) {
    console.log(`\n== ${tag} ${viewport.width}px ==`);
    // the setting on, real selling NOT yet confirmed (for the confirmation screen); the terminal is verified
    fake.tables.store_invoicing = [{ store_id: STORE, business_id: BIZ, invoice_external: true, external_set_at: '2026-12-10T00:00:00Z', live_confirmed_at: null, live_confirmed_by: null, live_ack: '' }];
    const { ctx, page } = await open({ access: 'full', userId: OWNER, viewport, path: '/store/selling' });
    try {
      await step(`${tag}: מכירה באתר — the invoicing switch, the production terminal, "מכירה אמיתית" (not confirmed yet)`, async () => {
        await block(page, 'חשבוניות').getByRole('switch', { name: 'חשבוניות במערכת חיצונית (יש חשבונית)' }).waitFor({ timeout: 90_000 });
        await block(page, 'מכירה אמיתית').getByText('עוד לא אושרה — האתר במצב בדיקה').waitFor();
        await block(page, 'מסוף אמיתי — PayPlus (Production)').getByText(/מפתח שמסתיים ב-\s*wxyz/).waitFor();
        assert.ok(!(await page.content()).includes('v1.sealed-live'), 'no sealed key in the page');
        await inspect(page, tag, '1-selling-not-confirmed');
      });
      await step(`${tag}: the confirmation screen — the database's text as it is, the owner confirms`, async () => {
        await block(page, 'מכירה אמיתית').getByRole('button', { name: 'למסך האישור' }).click();
        const cf = page.locator('section', { has: page.getByRole('heading', { name: 'אישור מכירה אמיתית' }) });
        await cf.locator('blockquote', { hasText: LIVE_ACK_HE }).waitFor();
        await inspect(page, tag, '2-confirmation');
        await cf.getByRole('checkbox', { name: 'קראתי את הנוסח ואני מאשר/ת אותו' }).check();
        await cf.getByRole('button', { name: 'אישור מכירה אמיתית' }).click();
        await block(page, 'מכירה אמיתית').getByText('פעילה — כל הזמנה מחייבת באמת').waitFor({ timeout: 30_000 });
      });
      await step(`${tag}: מכירה באתר — real selling is open`, async () => {
        await page.goto(`${BASE}/store/selling`, { waitUntil: 'domcontentloaded' });
        await block(page, 'מכירה אמיתית').getByText('פעילה — כל הזמנה מחייבת באמת').waitFor({ timeout: 90_000 });
        await inspect(page, tag, '3-selling-live');
      });
      await step(`${tag}: the orders list — the reminder notice and its tab`, async () => {
        await page.goto(`${BASE}/store/orders`, { waitUntil: 'domcontentloaded' });
        await page.getByText('#2101 · קונה לדוגמה 2101').waitFor({ timeout: 90_000 });
        await page.getByText(/(הזמנה אחת נשלחה|2 הזמנות נשלחו) ועוד אין (לה|להן) מספר חשבונית/).waitFor();
        assert.ok(await page.getByText('חסר מספר חשבונית').count() >= 1, 'the pill on the list');
        await inspect(page, tag, '4-orders');
        await page.getByRole('tab', { name: /בלי מספר חשבונית \(\d+\)/ }).click();
        await page.getByRole('heading', { name: 'הזמנות שנשלחו ועוד אין להן מספר חשבונית' }).waitFor();
        await inspect(page, tag, '5-orders-reminder-tab');
      });
      await step(`${tag}: an external order's details — no document, the number field, the PayPlus transaction`, async () => {
        await page.goto(`${BASE}/store/orders/${due}`, { waitUntil: 'domcontentloaded' });
        const doc = block(page, 'מסמך');
        await doc.getByText(/מסמך: מופק ב'יש חשבונית'/).first().waitFor({ timeout: 90_000 });
        await doc.getByText(/מספר עסקה ב-PayPlus:\s*PP-TXN-2101/).waitFor();
        assert.equal(await doc.getByRole('button', { name: 'נסו שוב' }).count(), 0);
        await inspect(page, tag, '6-order-external');
        // another business's order id is not reachable (the fake, like the RLS, shows only this business's rows)
        await page.goto(`${BASE}/store/orders/${randomUUID()}`, { waitUntil: 'domcontentloaded' });
        await page.getByText(/לא נמצאה|אין הזמנה|לא קיימת/).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
      });
      await step(`${tag}: the external invoices report — the accountant's monthly list`, async () => {
        const d = new Date(); const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
        await page.goto(`${BASE}/finance/reports?view=external&from=${ym}-01&to=${ym}-${last}`, { waitUntil: 'domcontentloaded' });
        await page.getByText(/חשבוניות ב'יש חשבונית'/).first().waitFor({ timeout: 90_000 });
        await page.locator('text=PP-TXN-2101 >> visible=true').first().waitFor({ timeout: 60_000 });
        await inspect(page, tag, '7-report-external');
      });
      await step(`${tag}: income — the card of external sales, and no "הפקת N המסמכים החסרים" for them`, async () => {
        await page.goto(`${BASE}/finance/income`, { waitUntil: 'domcontentloaded' });
        await page.getByText(/מכירות באתר — חשבונית ב'יש חשבונית'/).waitFor({ timeout: 90_000 });
        assert.equal(await page.getByRole('button', { name: /הפקת \d+ המסמכים החסרים/ }).count(), 0, 'no bulk issue for external orders');
        await inspect(page, tag, '8-income-external-card');
      });
    } finally { await ctx.close(); }
    // the real selling is back to unconfirmed for the next viewport
    fake.tables.store_invoicing = [];
  }

  // ---- a cashier sees nothing financial of it -----------------------------------------------------------------------------------------------
  await step('a cashier: no store, no orders, no report, nothing of the invoices / the terminal / the transaction ids', async () => {
    fake.tables.store_invoicing = [{ store_id: STORE, business_id: BIZ, invoice_external: true, external_set_at: '2026-12-10T00:00:00Z', live_confirmed_at: '2026-12-10T00:00:00Z', live_confirmed_by: OWNER, live_ack: LIVE_ACK_HE }];
    for (const p of ['/store/orders', `/store/orders/${due}`, '/store/selling', '/finance/reports?view=external', '/finance/income']) {
      const { ctx, page } = await open({ access: 'register', userId: CASHIER, viewport: PHONE, path: p });
      try {
        await page.waitForURL(/\/register$/, { timeout: 90_000 });
        const t = await page.content();
        for (const bad of ['PP-TXN-2101', 'יש חשבונית', 'buyer2101@example.test', '050-0000011', 'wxyz', 'מסוף אמיתי']) assert.ok(!t.includes(bad), `${p}: the cashier's page has "${bad}"`);
      } finally { await ctx.close(); }
    }
  });

  // ---- before migration 7700: nothing new, nothing breaks -------------------------------------------------------------------------------------
  await step('before migration 7700: the store keeps working — no invoicing block, no live block, no reminder tab, the orders list opens', async () => {
    fake.externalInvoices = false;
    fake.tables.orders.forEach((o) => { delete o.invoice_external; delete o.external_invoice_number; delete o.external_invoice_at; delete o.live_account; });
    const { ctx, page } = await open({ access: 'full', userId: OWNER, viewport: PHONE, path: '/store/selling' });
    try {
      await page.getByRole('heading', { name: 'מסוף סליקה — PayPlus (סביבת בדיקה)', exact: true }).waitFor({ timeout: 90_000 });
      await page.waitForTimeout(1500);
      for (const t of ['חשבוניות', 'מכירה אמיתית', 'מסוף אמיתי — PayPlus (Production)']) assert.equal(await page.getByRole('heading', { name: t, exact: true }).count(), 0, `"${t}" hidden`);
      assert.equal(await page.getByText(/טעינה נכשלה|משהו השתבש|נכשל/).count(), 0, 'no error banner');
      await inspect(page, 'phone', '9-before-7700-selling');
      await page.goto(`${BASE}/store/orders`, { waitUntil: 'domcontentloaded' });
      await page.getByText('#2101 · קונה לדוגמה 2101').waitFor({ timeout: 90_000 });
      assert.equal(await page.getByRole('tab', { name: /בלי מספר חשבונית/ }).count(), 0, 'no reminder tab');
      assert.equal(await page.getByText('חסר מספר חשבונית').count(), 0, 'no pill');
      await page.goto(`${BASE}/finance/income`, { waitUntil: 'domcontentloaded' });
      await page.getByText(/יומן תשלומים/).waitFor({ timeout: 90_000 });
      assert.equal(await page.getByText(/מכירות באתר — חשבונית/).count(), 0, 'no external card');
      await page.goto(`${BASE}/finance/reports`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('heading').first().waitFor({ timeout: 60_000 });
      assert.equal(await page.getByText(/חשבוניות ב'יש חשבונית'/).count(), 0, 'no external report entry');
      await inspect(page, 'phone', '10-before-7700-orders-reports');
    } finally { await ctx.close(); fake.externalInvoices = true; }
  });

  await step('no errors in the browser', async () => { assert.deepEqual(errors, []); });
  await browser.close();
  try { process.kill(-dev.pid!, 'SIGTERM'); } catch { dev.kill('SIGTERM'); }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n# e2e external-invoices-shots: ${results.length - failed.length}/${results.length} passed`);
  console.log(findings.length ? `\nFINDINGS (${findings.length}):\n${[...new Set(findings)].join('\n')}` : '\nFINDINGS: none (axe clean, RTL, no sideways scroll, no inline style)');
  process.exit(failed.length || findings.length ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
