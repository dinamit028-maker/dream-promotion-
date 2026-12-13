/**
 * 2.129: the owner's email about a request of the site (the owner's decision, 12.12.2026 — on for every store). Pure: who gets it
 * (stores.email, else the owners' own) and what it says (every value escaped, the subject one line, "בדיקה" for a preview).
 * Then the server on an in-memory database and a fake Resend: routed once → one email per recipient, with Resend's idempotency
 * key; a second routing ("already") sends nothing; without RESEND_API_KEY nothing at all. And the rich pages' parser: the
 * dashboard's copy is the storefront's file, word for word. And PayPlus "no API permission" on the owner's screen.
 */
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeDb } from './fakedb';
import { leadRecipients, siteLeadMail } from '../src/features/crm/site-lead-mail';
import { formatCards, mediaBaseOf, parseRich, richProblems } from '../src/features/store/rich-text';
import { SECTION_DEFS } from '../src/features/store/theme-fields';

type Row = Record<string, any>;
const BIZ = '11111111-2222-4333-8444-555555555555';
let tables: Record<string, Row[]>;
let sent: { key: string; body: any }[];
const users: Record<string, string> = { 'u-owner': 'owner@example.test', 'u-owner2': 'Owner2@Example.Test', 'u-editor': 'editor@example.test' };

const request = (p: Row = {}): Row => ({
  id: 'r1', business_id: BIZ, kind: 'contact', item_id: null, model: '', item_name: '', lead_id: 'lead-1', new_contact: true,
  name: 'דנה <b>כהן</b>', phone: '050-0000001', email: 'dana@example.test', qty: null, topic: 'לייזר', notes: 'שורה 1\nשורה <2>',
  page: '/pages/laser', preview: false, created_at: new Date().toISOString(), routed_at: null, ...p,
});
function reset(store: Row | null) {
  tables = {
    site_requests: [request()],
    stores: store ? [{ id: 'store-1', business_id: BIZ, name: 'קליניקה לדוגמה', email: '', created_at: '2026-01-01', ...store }] : [],
    store_email_domains: [],
    business_members: [
      { business_id: BIZ, user_id: 'u-owner', role: 'owner' }, { business_id: BIZ, user_id: 'u-owner2', role: 'owner' },
      { business_id: BIZ, user_id: 'u-editor', role: 'editor' },
    ],
    leads: [{ id: 'lead-1', business_id: BIZ, assigned_staff_id: null }],
  };
  const db: any = fakeDb(tables);
  db.auth = { admin: { getUserById: async (id: string) => ({ data: users[id] ? { user: { id, email: users[id] } } : null, error: null }) } };
  (globalThis as any).__DP_TEST_ADMIN_DB__ = db;
}

before(() => {
  globalThis.fetch = (async (u: any, init: any = {}) => {
    assert.equal(String(u), 'https://api.resend.com/emails', 'only Resend is called');
    sent.push({ key: init.headers['Idempotency-Key'], body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
  }) as any;
});
beforeEach(() => {
  sent = [];
  process.env.RESEND_API_KEY = 're_test_key'; process.env.RESEND_FALLBACK_FROM = 'noreply@example.test'; process.env.APP_URL = 'https://app.example.test';
  delete process.env.WHATSAPP_TOKEN; delete process.env.VAPID_PRIVATE_KEY;
});

test('who gets it: the store\'s email; else the owners\' (valid, each once, at most 5)', () => {
  assert.deepEqual(leadRecipients('Shop@Example.Test', ['a@example.test']), ['shop@example.test']);
  assert.deepEqual(leadRecipients('', ['a@example.test', 'A@example.test', 'bad', '', 'b@example.test']), ['a@example.test', 'b@example.test']);
  assert.deepEqual(leadRecipients('not-an-email', ['a@example.test']), ['a@example.test']);
  assert.equal(leadRecipients('', Array.from({ length: 9 }, (_, i) => `o${i}@example.test`)).length, 5);
  assert.deepEqual(leadRecipients(null, []), []);
});

test('what it says: the subject from the topic, every value escaped, the card\'s link; "בדיקה" for a preview', () => {
  const m = siteLeadMail(request() as any, { store: 'קליניקה <x>', link: 'https://app.example.test/leads?lead=lead-1' });
  assert.equal(m.subject, 'פנייה מהאתר — לייזר');
  assert.doesNotMatch(m.html, /<b>כהן|<2>|<x>/, 'nothing of the shopper is HTML');
  assert.match(m.html, /דנה &lt;b&gt;כהן&lt;\/b&gt;/);
  assert.match(m.html, /שורה 1<br>שורה &lt;2&gt;/);
  assert.match(m.html, /<a href="https:\/\/app\.example\.test\/leads\?lead=lead-1">/);
  assert.match(m.text, /שם: דנה <b>כהן<\/b>\nטלפון: 050-0000001\nאימייל: dana@example\.test\nנושא: לייזר\nעמוד: \/pages\/laser/);
  assert.match(m.text, /לכרטיס הלקוח: https:\/\/app\.example\.test\/leads\?lead=lead-1/);
  const q = siteLeadMail(request({ topic: 'a\r\nBcc: x@evil.test', preview: true, kind: 'quote', model: 'bag-1', qty: 1000 }) as any, { store: '', link: null });
  assert.equal(q.subject, 'בדיקה — פנייה מהאתר — a Bcc: x@evil.test', 'one line — no header can be added');
  assert.match(q.text, /^בדיקה מהתצוגה המקדימה/);
  assert.match(q.text, /דגם: bag-1/);
  assert.doesNotMatch(q.text, /לכרטיס הלקוח/);
  assert.equal(siteLeadMail(request({ topic: '' }) as any, { store: 'x', link: null }).subject, 'פנייה מהאתר — צור קשר');
});

test('routed once → one email to the store\'s address, with the idempotency key; routed again → nothing', async () => {
  reset({ email: 'clinic@example.test' });
  const { routeSiteRequest } = await import('../src/lib/server/site-leads');
  const r = await routeSiteRequest('r1');
  assert.equal(r.status, 'routed');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].key, 'dp-site-lead-r1-0');
  assert.deepEqual(sent[0].body.to, ['clinic@example.test']);
  assert.equal(sent[0].body.from, 'קליניקה לדוגמה <noreply@example.test>');
  assert.equal(sent[0].body.reply_to, 'dana@example.test', 'the owner answers the customer');
  assert.equal(sent[0].body.subject, 'פנייה מהאתר — לייזר');
  assert.equal((await routeSiteRequest('r1')).status, 'already');
  assert.equal(sent.length, 1, 'never twice');
});

test('no store email → the owners\' own emails (not an editor\'s); no RESEND_API_KEY → nothing', async () => {
  reset({ email: '' });
  const { routeSiteRequest, mailOwners } = await import('../src/lib/server/site-leads');
  await routeSiteRequest('r1');
  assert.deepEqual(sent.map((s) => s.body.to[0]).sort(), ['owner2@example.test', 'owner@example.test']);
  assert.deepEqual(sent.map((s) => s.key).sort(), ['dp-site-lead-r1-0', 'dp-site-lead-r1-1']);
  sent = [];
  delete process.env.RESEND_API_KEY;
  assert.equal(await mailOwners(request() as any), 0);
  assert.equal(sent.length, 0);
  // a business without a store: the owners still hear
  process.env.RESEND_API_KEY = 're_test_key';
  reset(null);
  assert.equal(await mailOwners(request() as any), 2);
});

test('rich pages: the dashboard\'s parser is the storefront\'s file, word for word', () => {
  const a = readFileSync(join(__dirname, '../src/features/store/rich-text.ts'), 'utf8');
  const b = readFileSync(join(__dirname, '../../storefront/src/lib/rich-text.ts'), 'utf8');
  assert.equal(a, b);
  const base = mediaBaseOf(null, 'https://abc.supabase.co')!;
  const pic = `${base}${BIZ}/store/22222222-3333-4444-8555-666666666666/1600.webp`;
  const block = formatCards([{ title: 'קורס', text: 'שורה', image: pic, alt: 'כיתה', href: '/pages/course', label: 'להרשמה' }]);
  const [n] = parseRich(block, { mediaBase: base, rich: true });
  assert.deepEqual(n, { t: 'cards', cards: [{ title: 'קורס', text: 'שורה', image: { src: pic, widths: [400, 800, 1600], alt: 'כיתה' }, link: { href: '/pages/course', label: 'להרשמה' } }] });
  assert.deepEqual(richProblems(`${block}\n:::form`, base), []);
  assert.equal(richProblems('![x](https://evil.example.test/a/800.webp)', base).length, 1);
});

test('the gallery: a picture may lead to a page, with its own words (store-theme.test.ts checks the storefront\'s SCHEMA matches)', () => {
  const f = SECTION_DEFS.gallery.list!.fields;
  assert.deepEqual(f.map((x) => [x.key, x.kind, x.max ?? null]), [['image', 'image', null], ['caption', 'text', 80], ['alt', 'text', 120], ['href', 'link', null]]);
});

test('PayPlus "no API permission" (422): the owner reads what to do, then PayPlus\'s own words, code and HTTP', async () => {
  const { providerRefusal } = await import('../src/lib/server/paylinks');
  const m = providerRefusal({ kind: 'permission', code: '1', description: 'THIS COMPANY DONT HAVE THE PERMISSION TO USE THE API', http: 422, env: 'production' }, 'live');
  assert.equal(m, 'לחשבון ב-PayPlus אין הרשאת API במסוף אמיתי (restapi.payplus.co.il) — צריך לפנות לתמיכת PayPlus ולבקש לפתוח הרשאת API לחברה. (התשובה של PayPlus: "THIS COMPANY DONT HAVE THE PERMISSION TO USE THE API" · קוד 1 · HTTP 422)');
  assert.match(providerRefusal({ kind: 'permission' }, 'test'), /^לחשבון ב-PayPlus אין הרשאת API במסוף הבדיקה .* צריך לפנות לתמיכת PayPlus ולבקש לפתוח הרשאת API לחברה\.$/);
});

test('richProblems: a link whose address has "(" in it is reported (javascript:alert(1))', async () => {
  const { richProblems } = await import('../src/features/store/rich-text');
  const p = richProblems('אבג\n\n[x](javascript:alert(1))', 'https://abc.supabase.co/storage/v1/object/public/media');
  assert.equal(p.length, 1);
  assert.match(p[0].message ?? JSON.stringify(p[0]), /לא בטוחה/);
});

test('richHref refuses an address with "(" or ")" — a card link with one would show as raw text', async () => {
  const { richHref } = await import('../src/features/store/rich-text');
  assert.equal(richHref('https://example.test/a_(b)'), null);
  assert.equal(richHref('https://example.test/a'), 'https://example.test/a');
});
