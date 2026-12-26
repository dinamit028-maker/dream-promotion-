/**
 * 2.161.0 — "חשבוניות מהמייל": the pure rules (src/features/finance/mail-invoices.ts), the webhook's signature (Standard Webhooks —
 * the vectors are computed here with node:crypto, as the `standardwebhooks` package signs), the shared reader's prompt (the expense
 * scan's text unchanged, byte for byte), the store-only ZIP (read back with JSZip) and the categories against the migration.
 * Fictitious data only (example.test addresses, made-up suppliers and amounts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  MAIL_CATEGORIES, agorotText, aiValues, bareAddress, categoryBars, cleanDomain, codesFor, editPatch, editProblem, foldersOf, googleLink, isEstimate,
  isGmailConfirmation, keptAttachments, last12, monthOf, monthRange, monthSummaries, parseAmount, parseGmailConfirmation, readEdit, safeName, sniffType,
  suggestedCategory, summaryCsv, toMailFile, yearBars, zipPlan, type MailFile,
} from '../src/features/finance/mail-invoices';
import { mailEnv, verifySignature } from '../src/lib/server/mail-invoices';
import { supplierDocPrompt } from '../src/lib/server/supplier-doc-reader';
import { EXPENSE_CATEGORIES, SUPPLIER_DOC_TYPES } from '../src/features/finance/expenses';
import { crc32, zipWriter } from '../src/lib/server/zip-store';

const ROOT = path.join(__dirname, '..');
const BIZ = 'b0000000-0000-4000-8000-0000000000a1';

test('the categories: the same ids, in the same order, as the migration (check and mail_invoice_categories)', () => {
  assert.deepEqual(MAIL_CATEGORIES.map((c) => [c.id, c.label]), [['business', 'קניות לעסק'], ['cleaning', 'ניקיון'], ['equipment', 'ציוד'], ['renovation', 'שיפוץ'],
    ['private', 'קניות פרטיות'], ['other', 'אחר']]);
  const file = path.join(ROOT, 'supabase/migrations/20261228009600_mail_invoices.sql');
  assert.ok(existsSync(file), 'migration 9600 is in the repository');
  const sql = readFileSync(file, 'utf8');
  const ids = MAIL_CATEGORIES.map((c) => `'${c.id}'`).join(', ');
  assert.ok(sql.includes(`select array[${ids}]::text[]`), 'mail_invoice_categories()');
  assert.ok(sql.includes(`category in (${ids})`), 'the check of mail_invoice_files.category');
});

test('the address: our subdomain only, a valid code, "Name <a@b>" read, each code once', () => {
  assert.equal(cleanDomain(' Invoices.Example.TEST. '), 'invoices.example.test');
  assert.equal(cleanDomain('not a domain'), '');
  assert.equal(cleanDomain(undefined), '');
  assert.equal(bareAddress('מישהו <Ab12cd34ef@Invoices.Example.Test>'), 'ab12cd34ef@invoices.example.test');
  assert.equal(bareAddress('no address'), '');
  const d = 'invoices.example.test';
  assert.deepEqual(codesFor(['ab12cd34ef@invoices.example.test', 'AB12CD34EF@INVOICES.EXAMPLE.TEST', 'x <zz99zz99zz@invoices.example.test>',
    'ab12cd34ef@other.example.test', 'short@invoices.example.test', 'ab12cd34ef@evil-invoices.example.test', 'ab12cd34ef+tag@invoices.example.test'], d),
  ['ab12cd34ef', 'zz99zz99zz']);
  assert.deepEqual(codesFor(['ab12cd34ef@invoices.example.test'], ''), [], 'no domain set — nothing is ours');
});

test('the settings: all three or nothing (never read in a log)', () => {
  assert.equal(mailEnv({}), null);
  assert.equal(mailEnv({ MAIL_INVOICES_DOMAIN: 'invoices.example.test', RESEND_INBOUND_WEBHOOK_SECRET: 'whsec_x' }), null);
  assert.deepEqual(mailEnv({ MAIL_INVOICES_DOMAIN: 'Invoices.example.test', RESEND_INBOUND_WEBHOOK_SECRET: 'whsec_x', RESEND_API_KEY: 're_x' }),
    { domain: 'invoices.example.test', secret: 'whsec_x', apiKey: 're_x' });
});

// ---- the signature ---------------------------------------------------------------------------------------------------------
const KEY = Buffer.from('a-made-up-secret-for-the-tests-only-32b');
const SECRET = `whsec_${KEY.toString('base64')}`;
const sign = (id: string, ts: number, body: string, key = KEY) => `v1,${createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64')}`;
const hdrs = (o: Record<string, string>) => new Headers(o);
test('the signature: valid (webhook-* and svix-* names), wrong secret, changed body, old / future timestamp, missing headers', () => {
  const now = 1_798_000_000_000, ts = Math.floor(now / 1000), body = '{"type":"email.received","data":{}}';
  const good = sign('msg_1', ts, body);
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': good }), SECRET, now), 'ok');
  assert.equal(verifySignature(body, hdrs({ 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': good }), SECRET, now), 'ok', 'svix-* names');
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': `v1,AAAA ${good}` }), SECRET, now), 'ok', 'one of several (a rotated secret)');
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': sign('msg_1', ts, body, Buffer.from('another-secret')) }), SECRET, now), 'bad', 'wrong secret');
  assert.equal(verifySignature(`${body} `, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': good }), SECRET, now), 'bad', 'a changed body');
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_2', 'webhook-timestamp': String(ts), 'webhook-signature': good }), SECRET, now), 'bad', 'another id');
  const old = ts - 301;
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(old), 'webhook-signature': sign('msg_1', old, body) }), SECRET, now), 'stale', 'more than 5 minutes old');
  const ahead = ts + 301;
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ahead), 'webhook-signature': sign('msg_1', ahead, body) }), SECRET, now), 'stale', 'in the future');
  const edge = ts - 299;
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(edge), 'webhook-signature': sign('msg_1', edge, body) }), SECRET, now), 'ok', 'within 5 minutes');
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts) }), SECRET, now), 'missing');
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': good.replace('v1,', 'v2,') }), SECRET, now), 'bad', 'only v1');
  assert.equal(verifySignature(body, hdrs({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(ts), 'webhook-signature': good }), '', now), 'no_secret');
});

// ---- Gmail -----------------------------------------------------------------------------------------------------------------
test('Gmail\'s confirmation: the sender, the code, only an https link on google.com', () => {
  assert.ok(isGmailConfirmation('Gmail Team <forwarding-noreply@google.com>'));
  assert.ok(!isGmailConfirmation('forwarding-noreply@google.com.evil.example'));
  const text = `(#123456789) Gmail Forwarding Confirmation
owner@example.test has requested to automatically forward mail to your email address ab12cd34ef@invoices.example.test.
Confirmation code: 123456789
To allow owner@example.test to automatically forward mail to your address, please click the link below to confirm the request:
https://mail-settings.google.com/mail/vf-%5BANGjdJ8x%5D-abc
http://mail-settings.google.com/insecure https://google.com.evil.example/x`;
  assert.deepEqual(parseGmailConfirmation(text), { code: '123456789', url: 'https://mail-settings.google.com/mail/vf-%5BANGjdJ8x%5D-abc' });
  assert.deepEqual(parseGmailConfirmation('קוד אישור: 987654321 https://evil.example/google.com'), { code: '987654321', url: null });
  assert.deepEqual(parseGmailConfirmation('(#555666777) nothing else'), { code: '555666777', url: null });
  assert.equal(googleLink('https://user:pw@mail.google.com/x'), null);
  assert.equal(googleLink('https://mail.google.com:8443/x'), null);
  assert.equal(googleLink('https://accounts.google.com/x).'), 'https://accounts.google.com/x');
});

// ---- the attachments -------------------------------------------------------------------------------------------------------
test('attachments: PDF / JPEG / PNG / WEBP / HEIC up to 15 MB, at most 20; the bytes must say the same', () => {
  const list = [
    { content_type: 'application/pdf', size: 1000 }, { content_type: 'image/jpeg', size: 15 * 1024 * 1024 }, { content_type: 'image/png; name=x', size: 1 },
    { content_type: 'image/gif', size: 10 }, { content_type: 'text/html', size: 10 }, { content_type: 'application/pdf', size: 15 * 1024 * 1024 + 1 },
    { content_type: 'IMAGE/HEIC', size: 5 }, { content_type: 'image/webp' },
  ];
  assert.deepEqual(keptAttachments(list).map((a) => a.content_type), ['application/pdf', 'image/jpeg', 'image/png; name=x', 'IMAGE/HEIC', 'image/webp']);
  assert.equal(keptAttachments(Array.from({ length: 25 }, () => ({ content_type: 'application/pdf', size: 1 }))).length, 20);
  const b = (...x: number[]) => new Uint8Array(x);
  assert.equal(sniffType(new TextEncoder().encode('%PDF-1.7\n')), 'application/pdf');
  assert.equal(sniffType(b(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(sniffType(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)), 'image/png');
  assert.equal(sniffType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffType(new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode('ftypheic')])), 'image/heic');
  assert.equal(sniffType(new TextEncoder().encode('<html>')), null, 'an HTML page called a PDF is not kept');
});

// ---- months (Israel time) --------------------------------------------------------------------------------------------------
test('the month: the document\'s date, else the day received in Israel — 00:00–03:00 and the turn of a month', () => {
  assert.equal(monthOf('2026-11-30', '2026-12-05T10:00:00Z'), '2026-11');
  // 1.12 at 01:30 in Israel (winter, +02:00) is 30.11 23:30 UTC — of December
  assert.equal(monthOf(null, '2026-11-30T23:30:00Z'), '2026-12');
  assert.equal(monthOf(null, '2026-12-31T22:59:00Z'), '2027-01', '1.1 at 00:59 in Israel');
  assert.equal(monthOf(null, '2026-12-31T21:59:00Z'), '2026-12', '31.12 at 23:59 in Israel');
  // summer (+03:00): 1.7 at 02:30 in Israel is 30.6 23:30 UTC
  assert.equal(monthOf(null, '2026-06-30T23:30:00Z'), '2026-07');
  const r = monthRange('2026-12');
  assert.deepEqual(r, { from: '2026-11-30T22:00:00.000Z', to: '2026-12-31T22:00:00.000Z' });
  assert.deepEqual(monthRange('2026-07'), { from: '2026-06-30T21:00:00.000Z', to: '2026-07-31T21:00:00.000Z' });
  assert.deepEqual(last12('2026-03'), ['2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03']);
});

// ---- amounts and the edit --------------------------------------------------------------------------------------------------
test('amounts: typed text to whole agorot without floats; agorot back to text', () => {
  assert.equal(parseAmount('1,234.50'), 123450);
  assert.equal(parseAmount('1234,5'), 123450);
  assert.equal(parseAmount('₪ 80'), 8000);
  assert.equal(parseAmount('19.99'), 1999, 'never 1998.9999');
  assert.equal(parseAmount('0.1'), 10);
  assert.equal(parseAmount(''), null);
  assert.ok(Number.isNaN(parseAmount('12.345')));
  assert.ok(Number.isNaN(parseAmount('-5')));
  assert.equal(parseAmount('1,23'), 123, 'a comma before 2 digits is the decimal point');
  assert.ok(Number.isNaN(parseAmount('1,2345')));
  assert.equal(agorotText(123450), '1234.50');
  assert.equal(agorotText(5), '0.05');
  assert.equal(agorotText(0), '0.00');
});
test('the edit: checked, and the patch is only what changed + confirm (the AI never writes over it)', () => {
  const today = '2026-12-26';
  assert.equal(editProblem({ category: null, supplier: null, docDate: '2026-12-27', totalAgorot: null, currency: 'ILS' }, today), 'תאריך המסמך לא יכול להיות בעתיד');
  assert.equal(editProblem({ category: 'nope' as any, supplier: null, docDate: null, totalAgorot: null, currency: 'ILS' }, today), 'קטגוריה לא מוכרת');
  assert.equal(editProblem({ category: null, supplier: null, docDate: '2026-02-30', totalAgorot: null, currency: 'ILS' }, today), null, 'Date.parse rolls over — the database refuses it');
  const r = readEdit({ category: 'cleaning', supplier: '  ניקיון בדיקה  ', docDate: '2026-12-01', total: '118', currency: 'ils' }, today);
  assert.ok('edit' in r);
  assert.deepEqual(r.edit, { category: 'cleaning', supplier: 'ניקיון בדיקה', docDate: '2026-12-01', totalAgorot: 11800, currency: 'ILS' });
  assert.deepEqual(readEdit({ category: '', supplier: '', docDate: '', total: 'abc', currency: 'ILS' }, today), { problem: 'הסכום לא תקין — ספרות, ועד 2 ספרות אחרי הנקודה' });
  const before = { category: 'cleaning' as const, supplier: 'ניקיון בדיקה', docDate: '2026-12-01', totalAgorot: 10000, currency: 'ILS' };
  assert.deepEqual(editPatch(before, r.edit), { total_agorot: 11800, confirm: true });
  assert.deepEqual(editPatch(before, { ...r.edit, totalAgorot: 10000 }), { confirm: true }, 'nothing changed: confirming the values');
});

// ---- what the AI read ------------------------------------------------------------------------------------------------------
test('the AI\'s values: from sanitizeExtraction\'s fields; our category obvious or the model\'s pick; agorot', () => {
  assert.equal(suggestedCategory('equipment', 'other'), 'equipment', 'the same thing under the same name');
  assert.equal(suggestedCategory('materials', 'renovation'), 'renovation', 'not obvious — the model\'s pick of our list');
  assert.equal(suggestedCategory('rent', 'nonsense'), null);
  assert.deepEqual(aiValues({ supplierName: 'ספק בדיקה', docDate: '2026-12-01', total: 19.99, category: 'office' }, { currency: 'usd', mailCategory: 'business' }),
    { supplier: 'ספק בדיקה', doc_date: '2026-12-01', total_agorot: 1999, currency: 'USD', category: 'business' });
  assert.deepEqual(aiValues({}, { currency: 'shekel', mailCategory: null }), { supplier: null, doc_date: null, total_agorot: null, currency: 'ILS', category: null });
});

// ---- folders, totals, graphs -----------------------------------------------------------------------------------------------
const file = (o: Partial<MailFile> & { id: string }): MailFile => ({ ...toMailFile({ message_id: 'm', filename: 'x.pdf', content_type: 'application/pdf', size: 10,
  month: '2026-12', currency: 'ILS', ai_status: 'done', created_at: '2026-12-02T08:00:00Z' }), ...o });
test('folders: by our order, no-category last, hidden left out, ILS totals only', () => {
  const files = [file({ id: '1', category: 'cleaning', totalAgorot: 5000 }), file({ id: '2', category: 'business', totalAgorot: 12345 }),
    file({ id: '3', category: 'cleaning', totalAgorot: 1000, currency: 'USD' }), file({ id: '4', category: null, totalAgorot: 700 }),
    file({ id: '5', category: 'business', totalAgorot: 99999, hidden: true })];
  const f = foldersOf(files);
  assert.deepEqual(f.map((g) => [g.label, g.count, g.totalAgorot, g.otherCurrency]), [['קניות לעסק', 1, 12345, 0], ['ניקיון', 2, 5000, 1], ['ללא קטגוריה', 1, 700, 0]]);
  const s = monthSummaries([
    { month: '2026-12', category: 'cleaning', total_agorot: '5000', currency: 'ILS', hidden: false }, { month: '2026-12', category: 'business', total_agorot: 12345, currency: 'ILS', hidden: false },
    { month: '2026-12', category: 'cleaning', total_agorot: 1000, currency: 'USD', hidden: false }, { month: '2026-12', category: 'business', total_agorot: 99999, currency: 'ILS', hidden: true },
    { month: '2026-11', category: null, total_agorot: null, currency: 'ILS', hidden: false }, { month: 'bad', category: null, total_agorot: 1, currency: 'ILS', hidden: false },
  ]);
  assert.deepEqual(s.map((x) => [x.month, x.count, x.totalAgorot]), [['2026-12', 3, 17345], ['2026-11', 1, 0]]);
  assert.deepEqual(s[0].byCategory, { cleaning: { count: 2, totalAgorot: 5000 }, business: { count: 1, totalAgorot: 12345 } });
  assert.deepEqual(categoryBars(s[0]).map((b) => [b.label, b.totalAgorot, b.pct]), [['קניות לעסק', 12345, 100], ['ניקיון', 5000, 41]]);
  const y = yearBars(s, '2026-12');
  assert.equal(y.length, 12);
  assert.deepEqual(y.slice(-2).map((b) => [b.key, b.totalAgorot, b.pct]), [['2026-11', 0, 0], ['2026-12', 17345, 100]]);
  assert.deepEqual(yearBars(s, '2026-12', 'cleaning').slice(-1).map((b) => b.totalAgorot), [5000]);
  assert.ok(isEstimate(file({ id: 'e', editedFields: ['category'] })), 'one value checked — still an estimate');
  assert.ok(!isEstimate(file({ id: 'e', editedFields: ['category', 'currency', 'doc_date', 'supplier', 'total_agorot'] })), 'all checked');
  assert.ok(!isEstimate(file({ id: 'e', aiStatus: 'failed' })), 'not read — not an estimate');
});

// ---- the ZIP ---------------------------------------------------------------------------------------------------------------
test('ZIP names: Hebrew folders, "<date> <supplier>.<ext>", safe, each once; the CSV with a BOM', () => {
  assert.equal(safeName('ספק/בדיקה: "בע״מ" <x>'), 'ספק בדיקה בע״מ x');
  assert.equal(safeName('..'), 'קובץ');
  assert.equal(safeName('CON'), 'קובץ');
  assert.equal(safeName('\u202eexe.pdf'), 'exe.pdf', 'no direction tricks');
  const files = [file({ id: 'a', category: 'cleaning', supplier: 'ניקיון בדיקה', docDate: '2026-12-03', totalAgorot: 11800 }),
    file({ id: 'b', category: 'cleaning', supplier: 'ניקיון בדיקה', docDate: '2026-12-03', totalAgorot: 5000, contentType: 'image/jpeg', editedFields: ['category', 'currency', 'doc_date', 'supplier', 'total_agorot'] }),
    file({ id: 'c', category: 'cleaning', supplier: 'ניקיון בדיקה', docDate: '2026-12-03', totalAgorot: 1 }),
    file({ id: 'd', category: null, supplier: null, docDate: null, totalAgorot: null, aiStatus: 'skipped_quota' }),
    file({ id: 'h', category: 'cleaning', hidden: true })];
  const day = (f: MailFile) => f.createdAt.slice(0, 10);
  const plan = zipPlan(files, day);
  assert.deepEqual(plan.map((e) => `${e.folder}/${e.name}`), ['ניקיון/2026-12-03 ניקיון בדיקה.pdf', 'ניקיון/2026-12-03 ניקיון בדיקה.jpg', 'ניקיון/2026-12-03 ניקיון בדיקה (2).pdf',
    'ללא קטגוריה/2026-12-02 ללא ספק.pdf']);
  const csv = summaryCsv(plan, day);
  assert.ok(csv.startsWith('\uFEFF"תיקייה","קובץ","ספק"'));
  assert.ok(csv.includes('"ניקיון","2026-12-03 ניקיון בדיקה.pdf","ניקיון בדיקה","2026-12-03","2026-12-02","118.00","ILS","הערכה"'));
  assert.ok(csv.includes('"118.00"') && csv.includes('"50.00","ILS","נבדק"'));
  assert.ok(csv.includes('"לא נקרא — נגמרה מכסת ה-AI החודש"'));
  assert.ok(!csv.includes('2026-12-02 ללא ספק.pdf","","","2026-12-02","0'), 'no amount — empty, not 0');
  assert.equal(summaryCsv([{ file: file({ id: 'x', supplier: '=HYPERLINK("x")' }), folder: 'אחר', name: 'n.pdf' }], day).includes('"\'=HYPERLINK(""x"")"'), true, 'CSV injection');
});
test('the store-only ZIP: read back by JSZip — Hebrew names (UTF-8 flag), the bytes and the CRC', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926, 'the standard check value');
  const z = zipWriter();
  const pdf = new TextEncoder().encode('%PDF-1.4 made up');
  const big = new Uint8Array(200_000).map((_, i) => (i * 7) & 255);
  const parts = [z.add('ניקיון/2026-12-03 ספק בדיקה.pdf', pdf), z.add('קניות לעסק/תמונה.jpg', big), z.add('סיכום.csv', new TextEncoder().encode('\uFEFFa,b\r\n')), z.end()];
  const all = Buffer.concat(parts.map((p) => Buffer.from(p)));
  assert.equal(all.readUInt16LE(6) & 0x0800, 0x0800, 'the language encoding flag');
  const back = await JSZip.loadAsync(all);
  assert.deepEqual(Object.keys(back.files).sort(), ['ניקיון/2026-12-03 ספק בדיקה.pdf', 'סיכום.csv', 'קניות לעסק/תמונה.jpg'].sort());
  assert.deepEqual(new Uint8Array(await back.file('קניות לעסק/תמונה.jpg')!.async('uint8array')), big);
  assert.equal(await back.file('ניקיון/2026-12-03 ספק בדיקה.pdf')!.async('string'), '%PDF-1.4 made up');
  assert.equal(await back.file('סיכום.csv')!.async('string'), '\uFEFFa,b\r\n');
});

// ---- the shared reader ---------------------------------------------------------------------------------------------------
// the scan's prompt as it was in src/app/api/finance/expenses/scan/route.ts before 2.161.0 (copied, not imported)
const scanPromptBefore = (today: string) => `You read ONE Israeli supplier document (invoice, receipt, tax invoice-receipt or credit note) for a small business's bookkeeping.
Answer with ONLY a JSON object with exactly these keys. Use null for anything you cannot read with certainty — never guess, never calculate a value that is not printed:
{
  "supplierName": string | null,
  "supplierDealer": string | null,      // the supplier's 9-digit dealer / company number (עוסק מורשה / ח.פ), digits only
  "supplierDocType": ${SUPPLIER_DOC_TYPES.map((t) => `"${t.id}"`).join(' | ')} | null,   // חשבונית מס / חשבונית מס-קבלה / קבלה / חשבונית עסקה / זיכוי / other
  "supplierDocNumber": string | null,
  "allocationNumber": string | null,    // "מספר הקצאה", only if printed
  "docDate": "YYYY-MM-DD" | null,       // dates in Israel are printed day first (DD/MM/YYYY)
  "amountBeforeVat": number | null,
  "vatAmount": number | null,
  "total": number | null,               // the total to pay, including VAT, in shekels as printed
  "category": ${EXPENSE_CATEGORIES.map((c) => `"${c.id}"`).join(' | ')} | null,
  "description": string | null          // a few Hebrew words: what was bought
}
Today is ${today}.`;
test('the shared reader: the expense scan\'s prompt is the same text; the mail adds its two keys in the same call', async () => {
  assert.equal(supplierDocPrompt('2026-12-26'), scanPromptBefore('2026-12-26'));
  const { MAIL_EXTRA_KEYS } = await import('../src/lib/server/mail-invoices');
  const p = supplierDocPrompt('2026-12-26', MAIL_EXTRA_KEYS);
  assert.ok(p.startsWith(scanPromptBefore('2026-12-26').split('  "description"')[0]), 'the same beginning');
  assert.match(p, /"description": string \| null,\s+\/\/ a few Hebrew words/);
  assert.match(p, /"currency": string \| null, {3}\/\/ the ISO 4217 code/);
  assert.match(p, /"mailCategory": "business" \| "cleaning" \| "equipment" \| "renovation" \| "private" \| "other" \| null {3}\/\/ one of: business = קניות לעסק/);
  // valid JSON shape once the comments are removed
  const shape = p.slice(p.indexOf('{'), p.lastIndexOf('}') + 1).replace(/\/\/[^\n]*/g, '').replace(/: [^,\n]+/g, ': null');
  assert.deepEqual(Object.keys(JSON.parse(shape)).slice(-3), ['description', 'currency', 'mailCategory']);
  const route = readFileSync(path.join(ROOT, 'src/app/api/finance/expenses/scan/route.ts'), 'utf8');
  assert.match(route, /supplierDocPrompt\(today\)/);
  assert.doesNotMatch(route, /You read ONE Israeli supplier document/, 'the prompt lives in one place');
  void BIZ;
});
