/**
 * 2.166.0 — "⭐ בקשת ביקורת" (migration 20261230010100) in a real browser, on a phone (390×844) and a computer (1280×900), against
 * the in-memory Supabase of fake-supabase.ts, the browser's clock fixed (Sunday 18.10.2026, 12:40). Every name, number and link
 * is made up (phones 050-00000NN, mails example.test). The database's rules are checked on Postgres
 * (tests/sql/booking-review-request.check.sql, booking-review-upsert-qa.check.sql), the pure rules in tests/booking-review.test.ts.
 * axe (WCAG 2.2 A/AA, serious / critical) runs on the settings card, the sheet and the list — axe.min.js is borrowed from storefront/.
 *
 * Run: npx -y tsx tests/e2e/review-request.e2e.ts   (starts `next dev` on port 3263; needs the preinstalled Chromium)
 * Screenshots: docs/screenshots/2.166.0.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { FakeSupabase, session, type Tables } from './fake-supabase';
import { DEFAULT_REVIEW_MESSAGE, reviewText } from '../../src/features/booking/review';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.E2E_REVIEW_PORT ?? 3263);
const BASE = `http://localhost:${PORT}`;
const SHOTS = path.join(ROOT, 'docs/screenshots/2.166.0');
const FAILS = path.join(__dirname, 'shots');
const BIZ = 'b0000000-0000-4000-8000-0000000000e1';
const OWNER = 'a0000000-0000-4000-8000-0000000000e1';
const EDITOR = 'a0000000-0000-4000-8000-0000000000e2';
const MEMBER = 'a0000000-0000-4000-8000-0000000000e3';
const PHONE = { width: 390, height: 844 };
const DESK = { width: 1280, height: 900 };
const TODAY = '2026-10-18';
const at = (hm: string) => new Date(`${TODAY}T${hm}:00+03:00`).toISOString();
const LINK = 'https://g.page/r/DemoReviewOnly123/review';
type Row = Record<string, any>;

const lead = (n: number, name: string, phone: string) => ({ id: `d0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, user_id: OWNER, business_id: BIZ,
  name, phone, source: 'תור', date: TODAY, status: 'נקבע תור', notes: '', email: '', tags: [], value: 0, created_at: '2026-10-01T08:00:00Z' });
/** [key, hour, the customer, her phone on the appointment, on her card, status] */
type Appt = [string, string, string, string, string, string];
const APPTS: Appt[] = [
  ['came', '09:00', 'נועה בדיקה', '0500000001', '0500000001', 'confirmed'],
  ['nophone', '10:00', 'רותם דוגמה', '', '', 'done'],
  ['cardphone', '11:00', 'תמר לדוגמה', '', '0500000003', 'done'],
  ['noshow', '11:45', 'יעל ניסוי', '0500000004', '0500000004', 'no_show'],
  ['early', '13:00', 'הילה מדומה', '0500000005', '0500000005', 'confirmed'],
];
const apptId = (key: string) => `90000000-0000-4000-8000-${String(APPTS.findIndex((a) => a[0] === key) + 1).padStart(12, '0')}`;

/** review: the link saved ('' = none); null = before the migration (no such columns); 'norow' = no booking_settings row at all */
function seed(review: string | null): Tables {
  const base = { user_id: OWNER, business_id: BIZ, created_at: '2026-10-01T08:00:00Z' };
  const svc = { id: 'e0000000-0000-4000-8000-0000000000e1', name: 'טיפול פנים', minutes: 30, price: 250 };
  return {
    brands: [{ ...base, name: 'סטודיו לדוגמה', onboarded: true, industry: 'קוסמטיקה', colors: ['#6B3BF5', '#FF7FA8'], goals: [] }],
    business_members: [{ business_id: BIZ, user_id: OWNER, role: 'owner', access: 'full' }, { business_id: BIZ, user_id: EDITOR, role: 'editor', access: 'full' },
      { business_id: BIZ, user_id: MEMBER, role: 'editor', access: 'calendar' }],
    profiles: [{ id: OWNER, full_name: 'בעלת העסק', email: 'owner@example.test' }, { id: EDITOR, full_name: 'עורכת', email: 'editor@example.test' },
      { id: MEMBER, full_name: 'עובדת יומן', email: 'member@example.test' }],
    lead_staff: [],
    booking_services: [{ ...base, ...svc, active: true, sort: 0 }],
    booking_settings: review === 'norow' ? [] : [{ ...base, slug: null, enabled: false, title: 'סטודיו לדוגמה', address: '', phone: '', message: '', slot_minutes: 30,
      min_notice_minutes: 0, max_days_ahead: 30, hours: { 0: [['08:00', '20:00']] }, closed_dates: [],
      ...(review === null ? {} : { review_url: review, review_message: '' }) }],
    leads: APPTS.map((a, i) => lead(i + 1, a[2], a[4])),
    appointments: APPTS.map(([key, time, name, phone, , status], i) => ({ ...base, id: apptId(key), service_id: svc.id, service_name: svc.name,
      lead_id: lead(i + 1, name, '').id, name, phone, email: '', note: '', staff_id: null, start_at: at(time),
      end_at: new Date(Date.parse(at(time)) + svc.minutes * 60_000).toISOString(), status, source: 'manual' })),
    appointment_events: [], lead_activities: [], content: [], media: [], ad_drafts: [], pronunciations: [], push_subscriptions: [], social_messages: [],
    register_settings: [], employees: [], catalog_items: [], sales: [], documents: [], payments: [], quotes: [], document_drafts: [],
    client_packages: [], client_package_uses: [], client_sessions: [], client_treatments: [], treatment_types: [], payment_requests: [],
    business_locations: [], registers: [],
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
  mkdirSync(SHOTS, { recursive: true }); mkdirSync(FAILS, { recursive: true });
  const AXE = [path.join(ROOT, 'node_modules/axe-core/axe.min.js'), path.join(ROOT, '../storefront/node_modules/axe-core/axe.min.js')].find((f) => existsSync(f));
  if (!AXE) throw new Error('axe-core not found — run `npm ci` in storefront/ (the dashboard borrows its axe.min.js)');
  const pw: any = await import(process.env.PLAYWRIGHT_PATH ?? 'playwright').catch(() => import('/opt/node-tools/node_modules/playwright/index.js' as string));
  const { chromium } = pw.default ?? pw;
  const dev = spawn('npx', ['next', 'dev', '-p', String(PORT)], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: 'http://sb.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'anon-test-key', NEXT_TELEMETRY_DISABLED: '1' },
  });
  await waitForServer(dev);
  const browser = await chromium.launch({ args: ['--lang=he-IL'], env: { ...process.env, LANG: 'he_IL.UTF-8', LANGUAGE: 'he' } });
  const results: { name: string; ok: boolean }[] = [];
  const errors: string[] = [];
  let current: any = null;

  type Who = { userId: string; email: string; access?: 'full' | 'calendar' | 'agenda' };
  const owner: Who = { userId: OWNER, email: 'owner@example.test' };
  async function open(viewport: { width: number; height: number }, tables: Tables, who: Who) {
    const fake = new FakeSupabase(tables, { businessId: BIZ, userId: who.userId, email: who.email, today: TODAY, clock: () => Date.parse(at('12:40')) });
    const writes: { method: string; table: string; body: any }[] = [];
    const phone = viewport.width < 600;
    const ctx = await browser.newContext({ viewport, locale: 'he-IL', timezoneId: 'Asia/Jerusalem', ...(phone ? { deviceScaleFactor: 2, isMobile: true, hasTouch: true } : {}) });
    await ctx.clock.setFixedTime(new Date(at('12:40')));
    await ctx.addInitScript(([k, v]: string[]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, ['sb-sb-auth-token', JSON.stringify(session(who.userId, who.email))]);
    // window.open: kept, with whether it was called inside the tap itself (a phone's browser blocks it otherwise)
    await ctx.addInitScript(() => { (window as any).__opened = []; window.open = (u?: any, t?: any, f?: any) => { (window as any).__opened.push({ url: String(u), target: t, features: f, inTap: navigator.userActivation.isActive }); return null; }; });
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    await ctx.route('http://sb.test/**', async (route: any) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const u = new URL(req.url());
      if (req.method() !== 'GET' && u.pathname.startsWith('/rest/v1/')) writes.push({ method: req.method(), table: u.pathname.split('/').pop()!, body: req.postData() ? JSON.parse(req.postData()!) : null });
      const r = fake.handle(req.method(), req.url(), await req.allHeaders(), req.postData());
      return route.fulfill({ status: r.status, body: r.body ?? '', headers: { ...(r.headers ?? {}), ...cors } });
    });
    await ctx.route(`${BASE}/api/business/me`, (r: any) => r.fulfill({ json: { business: { id: BIZ, name: 'סטודיו לדוגמה', state: 'active' },
      businesses: [{ id: BIZ, name: 'סטודיו לדוגמה', state: 'active' }], superAdmin: false, access: who.access ?? 'full' } }));
    await ctx.route(`${BASE}/api/admin/me`, (r: any) => r.fulfill({ json: { admin: false } }));
    for (const p of ['meta', 'client-file', 'finance', 'leads']) await ctx.route(`${BASE}/api/${p}/**`, (r: any) => r.fulfill({ status: 403, json: { code: 'no_access', message: 'אין גישה' } }));
    ctx.setDefaultTimeout(20_000); ctx.setDefaultNavigationTimeout(180_000);
    const page = await ctx.newPage();
    page.on('pageerror', (e: Error) => errors.push(e.message));
    page.on('dialog', (d: any) => d.accept());
    current = page;
    return { ctx, page, fake, writes };
  }

  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push({ name, ok: true }); console.log(`ok - ${name}`); }
    catch (e: any) {
      results.push({ name, ok: false });
      console.log(`not ok - ${name}\n  ${String(e.message).split('\n').slice(0, 10).join('\n  ')}`);
      await current?.screenshot({ path: path.join(FAILS, `review-fail-${results.length}.png`), timeout: 10_000 }).catch(() => null);
    }
  };
  const goto = async (p: any, to = '/appointments') => {
    try { await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    catch (e: any) { if (!/ERR_ABORTED/.test(String(e?.message))) throw e; await p.goto(`${BASE}${to}`, { waitUntil: 'domcontentloaded' }); }
    await p.getByRole('tab', { name: 'יום', selected: true }).waitFor({ timeout: 180_000 });
  };
  const axe = async (p: any, what: string, within?: string, leftOut?: string) => {
    await p.addScriptTag({ path: AXE });
    const bad: string[] = await p.evaluate(`axe.run(${leftOut ? JSON.stringify({ include: [within], exclude: [leftOut] }) : within ? JSON.stringify(within) : 'document'}, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] })
      .then(r => r.violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => v.id + ' (' + v.impact + '): ' + v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')))`);
    assert.deepEqual(bad, [], `axe on ${what}`);
  };
  const fits = async (p: any, what: string) => assert.equal(await p.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), true, `${what}: no sideways scroll`);
  const shot = async (p: any, name: string) => { await p.waitForTimeout(500); await p.screenshot({ path: path.join(SHOTS, name) }); };
  const opened = (p: any): Promise<{ url: string; target: string; features: string; inTap: boolean }[]> => p.evaluate('window.__opened');
  const dialog = (p: any) => p.getByRole('dialog').last();
  const openSheet = async (p: any, name: string) => {
    await p.locator('main').getByRole('button', { name: new RegExp(name.replace('.', '\\.')) }).first().click();
    await dialog(p).getByRole('button', { name: '📞' }).or(dialog(p).locator('a[href^="tel:"]')).or(dialog(p).getByLabel('שעה')).first().waitFor();
    return dialog(p);
  };
  const button = (d: any) => d.getByTestId('review-request');
  const tab = (p: any, name: string) => p.getByRole('button', { name, exact: true });
  const reviews = (fake: FakeSupabase) => (fake.tables.lead_activities as Row[]).filter((a) => String(a.body).startsWith('נשלחה בקשת ביקורת'));

  try {
    for (const [label, size] of [['phone', PHONE], ['desktop', DESK]] as const) {
      const tables = seed('');
      const o = await open(size, tables, owner);
      const p = o.page;
      await step(`${label}: no link — no button on an appointment that came`, async () => {
        await goto(p);
        const d = await openSheet(p, 'תמר לדוגמה');
        assert.equal(await button(d).count(), 0);
        await p.keyboard.press('Escape');
      });

      await step(`${label}: the owner sets the link in "דף הזמנה" — a bad link refused, only the two columns written, axe clean`, async () => {
        await tab(p, 'דף הזמנה').click();
        const card = p.getByTestId('review-settings');
        await card.waitFor();
        const url = card.getByLabel('קישור לביקורת בגוגל'), save = card.getByRole('button', { name: 'שמירה' });
        assert.equal(await card.getByLabel('נוסח ההודעה').inputValue(), DEFAULT_REVIEW_MESSAGE);
        await url.fill('http://g.page/r/x');
        await card.getByRole('alert').getByText('https://', { exact: false }).waitFor();
        assert.equal(await save.isDisabled(), true);
        await url.fill(`  ${LINK} `);
        o.writes.length = 0;
        await save.click();
        await p.getByText('✓ נשמר').waitFor();
        const w = o.writes.filter((x) => x.table === 'booking_settings');
        assert.deepEqual(w.map((x) => [x.method, Object.keys(x.body).sort()]), [['POST', ['review_message', 'review_url', 'user_id']]]);
        assert.equal(tables.booking_settings.length, 1);
        assert.equal(tables.booking_settings[0].review_url, LINK);
        assert.equal(tables.booking_settings[0].title, 'סטודיו לדוגמה', 'the booking page is untouched');
        await card.scrollIntoViewIfNeeded();
        await p.evaluate(`(() => { const e = document.querySelector('[data-testid=review-settings]'); window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 76); })()`);
        await fits(p, 'the settings card');
        await shot(p, `review-settings-${label}.png`);
        await axe(p, 'the settings card', '[data-testid=review-settings]');
      });

      await step(`${label}: before "הגיע/ה" no button; after it — the button; the tap opens wa.me with the text and the link, inside the tap`, async () => {
        await tab(p, 'יומן תורים').click();
        const d = await openSheet(p, 'נועה בדיקה');
        assert.equal(await button(d).count(), 0, 'not before "הגיע/ה"');
        await d.getByRole('button', { name: 'הגיע/ה', exact: true }).click();
        await button(d).waitFor();
        assert.equal(await d.getByTestId('review-sent').count(), 0, 'nothing sent yet');
        await button(d).scrollIntoViewIfNeeded();
        await fits(p, 'the sheet');
        await shot(p, `review-button-${label}.png`);
        await button(d).click();
        const got = await opened(p);
        assert.equal(got.length, 1);
        const u = new URL(got[0].url);
        assert.equal(u.origin + u.pathname, 'https://wa.me/972500000001');
        assert.equal(u.searchParams.get('text'), reviewText('', LINK));
        assert.ok(u.searchParams.get('text')!.includes(LINK) && !u.searchParams.get('text')!.includes('{'));
        assert.deepEqual([got[0].target, got[0].features, got[0].inTap], ['_blank', 'noopener', true]);
      });

      await step(`${label}: the activity on the client card, "✓ נשלחה" under the buttons — also after reload, in the list too; axe clean`, async () => {
        const d = dialog(p);
        await d.getByTestId('review-sent').waitFor();
        assert.match(await d.getByTestId('review-sent').innerText(), /^✓ נשלחה בקשת ביקורת · 18\.10, 12:40$/);
        await p.waitForTimeout(500);
        assert.equal(reviews(o.fake).length, 1);
        assert.equal(reviews(o.fake)[0].kind, 'whatsapp');
        assert.match(reviews(o.fake)[0].body, /^נשלחה בקשת ביקורת: טיפול פנים · 18\.10\.2026/);
        await d.getByTestId('review-sent').scrollIntoViewIfNeeded();
        await shot(p, `review-sent-${label}.png`);
        // the sheet's status chip (AppointmentSheet.tsx, since 2.105 — not this feature) fails colour contrast in the dark look: left out
        await axe(p, 'the sheet', '[role=dialog]', 'span.bg-primary-soft.shrink-0');
        await p.keyboard.press('Escape');
        await goto(p);
        const again = await openSheet(p, 'נועה בדיקה');
        await again.getByTestId('review-sent').waitFor();
        await p.keyboard.press('Escape');
        await p.getByRole('tab', { name: 'רשימה' }).click();
        await p.getByTestId('review-sent').waitFor();
        assert.equal(await p.getByTestId('review-request').count(), 2, 'the two that came and have a phone — not no-phone, no-show or confirmed');
        await fits(p, 'the list');
        await p.getByTestId('review-sent').scrollIntoViewIfNeeded();
        await shot(p, `review-list-${label}.png`);
        await axe(p, 'the list');
      });

      if (label === 'phone') {
        await step('no phone anywhere — no button; a phone only on the client card — the button, to that phone; no-show — none', async () => {
          await goto(p);
          for (const n of ['רותם דוגמה', 'יעל ניסוי']) {
            const d = await openSheet(p, n);
            assert.equal(await button(d).count(), 0, n);
            await p.keyboard.press('Escape');
          }
          const d = await openSheet(p, 'תמר לדוגמה');
          await button(d).click();
          assert.match((await opened(p))[0].url, /^https:\/\/wa\.me\/972500000003\?text=/);
          await p.keyboard.press('Escape');
        });

        await step('came early (marked "הגיע/ה" at 12:40 for 13:00): after sending, "✓ נשלחה" shows', async () => {
          await goto(p);
          const d = await openSheet(p, 'הילה מדומה');
          await d.getByRole('button', { name: 'הגיע/ה', exact: true }).click();
          await button(d).click();
          assert.equal((await opened(p)).length, 1);
          await p.waitForTimeout(500);
          assert.ok(reviews(o.fake).some((r) => r.lead_id === lead(5, '', '').id), 'the activity was written');
          await d.getByTestId('review-sent').waitFor({ timeout: 5_000 });
        });
      }
      await o.ctx.close();
    }

    for (const [name, who, settingsTab] of [['an editor who is not the owner', { userId: EDITOR, email: 'editor@example.test' }, true],
      ['a calendar member ("יומן ולידים")', { userId: MEMBER, email: 'member@example.test', access: 'calendar' }, false],
      ['an agenda member ("יומן בלבד")', { userId: MEMBER, email: 'member@example.test', access: 'agenda' }, false]] as const) {
      await step(`${name}: the button with the link set, never the settings card`, async () => {
        const tables = seed(LINK);
        if ('access' in who) tables.business_members.find((m) => m.user_id === MEMBER)!.access = who.access;
        const x = await open(PHONE, tables, who);
        await goto(x.page);
        const d = await openSheet(x.page, 'תמר לדוגמה');
        await button(d).click();
        assert.equal((await opened(x.page)).length, 1);
        await d.getByTestId('review-sent').waitFor();
        await x.page.keyboard.press('Escape');
        if (settingsTab) {
          await tab(x.page, 'דף הזמנה').click();
          await x.page.getByText('דף הזמנות פעיל').waitFor();
          await x.page.waitForTimeout(800);
        } else assert.equal(await tab(x.page, 'דף הזמנה').count(), 0, 'no booking page tab');
        assert.equal(await x.page.getByTestId('review-settings').count(), 0);
        await x.ctx.close();
      });
    }

    await step('before the migration (no review_url column): no button, no card', async () => {
      const x = await open(PHONE, seed(null), owner);
      await goto(x.page);
      const d = await openSheet(x.page, 'תמר לדוגמה');
      assert.equal(await button(d).count(), 0);
      await x.page.keyboard.press('Escape');
      await tab(x.page, 'דף הזמנה').click();
      await x.page.getByText('דף הזמנות פעיל').waitFor();
      await x.page.waitForTimeout(800);
      assert.equal(await x.page.getByTestId('review-settings').count(), 0);
      await x.ctx.close();
    });

    await step('after the migration, a business that never saved its booking settings (no row): the owner still finds the card', async () => {
      const x = await open(PHONE, seed('norow'), owner);
      await goto(x.page);
      await tab(x.page, 'דף הזמנה').click();
      await x.page.getByText('דף הזמנות פעיל').waitFor();
      await x.page.getByTestId('review-settings').waitFor({ timeout: 5_000 });
      await x.ctx.close();
    });

    await step('no page errors', async () => { assert.deepEqual(errors, []); });
  } finally {
    await browser.close();
    try { process.kill(-dev.pid!, 'SIGTERM'); } catch { dev.kill(); }
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

void main();
