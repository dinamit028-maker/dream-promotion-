/**
 * 2.161.0 — "חשבוניות מהמייל": the pure rules (src/features/mail-invoices/mail-invoices.ts), the webhook's signature (Standard Webhooks —
 * the vectors are computed here with node:crypto, as the `standardwebhooks` package signs), the shared reader's prompt (the expense
 * scan's text unchanged, byte for byte), the store-only ZIP (read back with JSZip) and the categories against the migration.
 * Fictitious data only (example.test addresses, made-up suppliers and amounts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import {
  AI_READ_MAX_BYTES, AI_READ_TYPES, GMAIL_LINK_RE, GMAIL_LINK_SQL, MAIL_CATEGORIES, agorotText, aiStatusNote, aiValues, bareAddress, canReread, categoryBars,
  changedFields, cleanDomain, codesFor, editPatch, readFields, editProblem, foldersOf, gmailVerified, googleLink, isEstimate, isGmailConfirmation, keptAttachments, last12, messageNote,
  monthOf, monthRange, monthSummaries, parseAmount, parseGmailConfirmation, planAttachments, readEdit, safeName, skippedNote, sniffType, suggestedCategory,
  summariesFromDb, summaryCsv, csvState, toMailFile, toMailMessage, yearBars, zipPlan, type MailFile,
} from '../src/features/mail-invoices/mail-invoices';
import { mailEnv, verifySignature } from '../src/lib/server/mail-invoices';
import { SCAN_MAX_BYTES, SCAN_TYPES, supplierDocPrompt } from '../src/lib/server/supplier-doc-reader';
import { EXPENSE_CATEGORIES, SUPPLIER_DOC_TYPES } from '../src/features/finance/expenses';
import { crc32, zipWriter } from '../src/lib/server/zip-store';

const ROOT = path.join(__dirname, '..');
const BIZ = 'b0000000-0000-4000-8000-0000000000a1';

test('the categories: the same ids, in the same order, as the migration (check and mail_invoice_categories)', () => {
  assert.deepEqual(MAIL_CATEGORIES.map((c) => [c.id, c.label]), [['business', 'קניות לעסק'], ['cleaning', 'ניקיון'], ['equipment', 'ציוד'], ['renovation', 'שיפוץ'],
    ['utilities', 'חשבונות שוטפים'], ['advertising', 'פרסום'], ['private', 'קניות פרטיות'], ['other', 'אחר']]);
  assert.ok(existsSync(path.join(ROOT, 'supabase/migrations/20261228009600_mail_invoices.sql')), 'migration 9600 is in the repository');
  // the newest migration that sets mail_invoice_categories() (2.162.0: the one that adds 'utilities') — its list and its check
  const dir = path.join(ROOT, 'supabase/migrations');
  const latest = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().reverse()
    .map((f) => readFileSync(path.join(dir, f), 'utf8')).find((sql) => /function public\.mail_invoice_categories\(/.test(sql));
  assert.ok(latest, 'a migration sets mail_invoice_categories()');
  const ids = MAIL_CATEGORIES.map((c) => `'${c.id}'`).join(', ');
  assert.ok(latest!.includes(`array[${ids}]`), `mail_invoice_categories() of the newest migration is [${ids}] (2.162.0 — waiting for the migration that adds 'utilities')`);
  assert.ok(latest!.replace(/\s+/g, ' ').includes(`category in (${ids})`), 'the check of mail_invoice_files.category in that migration');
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
    { domain: 'invoices.example.test', secret: 'whsec_x', apiKey: 're_x', authservId: null }, 'MAIL_INVOICES_AUTHSERV_ID is optional (no Gmail link without it)');
  assert.equal(mailEnv({ MAIL_INVOICES_DOMAIN: 'invoices.example.test', RESEND_INBOUND_WEBHOOK_SECRET: 'whsec_x', RESEND_API_KEY: 're_x', MAIL_INVOICES_AUTHSERV_ID: 'mx.example.test' })?.authservId, 'mx.example.test');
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
test('Gmail\'s confirmation: the sender, the code, a link only on https mail / mail-settings.google.com /mail/vf-', () => {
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
  // round 2: only Gmail's confirmation path — another google.com page (or Gmail's "cancel" link) is never a link here
  assert.equal(googleLink('https://accounts.google.com/x).'), null);
  assert.equal(googleLink('https://mail-settings.google.com/mail/uf-cancel'), null);
  assert.equal(googleLink('https://mail.google.com/mail/vf-abc).'), 'https://mail.google.com/mail/vf-abc', 'the punctuation after the link is not part of it');
  assert.equal(googleLink('https://mail-settings.google.com/mail/vf-x'), 'https://mail-settings.google.com/mail/vf-x');
  assert.equal(googleLink('https://www.google.com/mail/vf-x'), null);
});

test('Gmail\'s link: the same rule in TypeScript and in the migration (text compared), and the same answers', () => {
  const sql = readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261228009600_mail_invoices.sql'), 'utf8');
  assert.ok(sql.includes(`u !~ '${GMAIL_LINK_SQL}'`), 'mail_invoice_gmail_confirm_save keeps a link by GMAIL_LINK_SQL, letter for letter');
  const asJs = new RegExp(GMAIL_LINK_SQL.replace('[^[:space:]]', '\\S'));
  for (const u of ['https://mail.google.com/mail/vf-a', 'https://mail-settings.google.com/mail/vf-%5Bx%5D-y', 'https://mail.google.com/mail/uf-a', 'http://mail.google.com/mail/vf-a',
    'https://mail.google.com.evil.example/mail/vf-a', 'https://xmail.google.com/mail/vf-a', 'https://mail.google.com/mail/vf-a b']) {
    assert.equal(GMAIL_LINK_RE.test(u), asJs.test(u), u);
  }
});

test('Gmail\'s mail verified: only an Authentication-Results of OUR receiver (its authserv-id), dkim=pass of google.com; else no link', () => {
  const ID = 'mx.receiver.example';
  const ok = 'mx.receiver.example; dkim=pass header.d=google.com header.s=20230601; spf=pass smtp.mailfrom=google.com';
  assert.equal(gmailVerified({ 'Authentication-Results': ok }, ID), true);
  assert.equal(gmailVerified({ 'authentication-results': ok.replace(ID, 'MX.Receiver.Example') }, ID), true, 'case-insensitive');
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example 1; dkim=pass header.d=google.com' }, ID), true, 'with a version');
  assert.equal(gmailVerified({ 'authentication-results': ok }, null), false, 'no MAIL_INVOICES_AUTHSERV_ID — never verified');
  assert.equal(gmailVerified({ 'authentication-results': ok }, ''), false);
  assert.equal(gmailVerified({ 'authentication-results': 'evil.example; dkim=pass header.d=google.com' }, ID), false, 'another receiver\'s (or the sender\'s own)');
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example.evil; dkim=pass header.d=google.com' }, ID), false, 'exact, not a prefix');
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=fail header.d=google.com' }, ID), false);
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass header.d=google.com.evil.example' }, ID), false);
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass header.d=evil.example; spf=pass smtp.mailfrom=google.com' }, ID), false);
  // round 3 (QA): header.i of google.com from OUR receiver counts too (SES writes it so); exactly @google.com
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass header.i=@google.com' }, ID), true);
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass header.i=x@google.com' }, ID), true);
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass header.i=@google.com.evil.example' }, ID), false);
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass header.i=@evilgoogle.com' }, ID), false);
  // text inside a quoted string or a comment is never a result / a property
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=none; spf=pass smtp.mailfrom="x; dkim=pass header.d=google.com"@evil.example' }, ID), false);
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass header.d=evil.example (header.d=google.com)' }, ID), false);
  assert.equal(gmailVerified({ 'authentication-results': 'mx.receiver.example; dkim=pass (good (nested) signature) header.d=google.com' }, ID), true);
  assert.equal(gmailVerified({ 'authentication-results': 'evil.example; spf=pass smtp.mailfrom="a, mx.receiver.example; dkim=pass header.d=google.com"' }, ID), false, 'a comma inside quotes is not a new header');
  // every value: an array, or joined by a new line / a comma — ours may be any of them; the others never count
  assert.equal(gmailVerified({ 'authentication-results': ['evil.example; dkim=pass header.d=google.com', ok] }, ID), true);
  assert.equal(gmailVerified({ 'authentication-results': `evil.example; dkim=none\n${ok}` }, ID), true);
  // a comma never splits: a foreign header (which our receiver does not strip) can not carry our authserv-id after a comma
  // the comma-joined case: a foreign header first, ours after the comma — one header (the foreign one): not verified
  assert.equal(gmailVerified({ 'authentication-results': `evil.example; dkim=none, ${ok}` }, ID), false, 'never split on a comma');
  assert.equal(gmailVerified({ 'authentication-results': 'evil.example; none, mx.receiver.example; dkim=pass header.d=google.com' }, ID), false);
  assert.equal(gmailVerified({ 'authentication-results': ['evil.example; none, mx.receiver.example; dkim=pass header.d=google.com'] }, ID), false, 'an array element is one header');
  assert.equal(gmailVerified({ 'authentication-results': ['evil.example; dkim=pass header.d=google.com', 'mx.receiver.example; dkim=none'] }, ID), false);
  assert.equal(gmailVerified({}, ID), false);
  assert.equal(gmailVerified(null, ID), false);
});

// ---- the attachments -------------------------------------------------------------------------------------------------------
test('attachments: up to 15 MB, at most 20, no inline picture — the TYPE by the bytes only (PDF / JPEG / PNG / WEBP / HEIC)', () => {
  const list = [
    { content_type: 'application/pdf', size: 1000 }, { content_type: 'image/jpeg', size: 15 * 1024 * 1024 }, { content_type: 'image/png; name=x', size: 1 },
    { content_type: 'image/gif', size: 10 }, { content_type: 'text/html', size: 10 }, { content_type: 'application/pdf', size: 15 * 1024 * 1024 + 1 },
    { content_type: 'IMAGE/HEIC', size: 5 }, { content_type: 'image/webp' },
  ];
  // round 2 (QA): the declared type is the sender's word — an octet-stream PDF is kept, an HTML "PDF" is not (sniffType, below)
  assert.deepEqual(keptAttachments(list).map((a) => a.content_type), ['application/pdf', 'image/jpeg', 'image/png; name=x', 'image/gif', 'text/html', 'IMAGE/HEIC', 'image/webp']);
  assert.equal(keptAttachments(Array.from({ length: 25 }, () => ({ content_type: 'application/pdf', size: 1 }))).length, 20);
  const plan = planAttachments([...Array.from({ length: 22 }, () => ({ content_type: 'application/octet-stream', size: 1 })), { content_type: 'application/pdf', size: 16 * 1024 * 1024 }]);
  assert.deepEqual([plan.keep.length, plan.skipped], [20, { tooLarge: 1, tooMany: 2, inline: 0 }]);
  // round 3 (QA): a SMALL inline picture (a signature's logo, < 50 KB) — not kept, counted; a big one (a receipt's photo a phone's
  // mail app sent inline) — kept; its size unknown — downloaded (the bytes decide); an inline PDF / a picture attached — kept
  const inline = planAttachments([{ content_type: 'image/png', content_disposition: 'inline', content_id: '<logo@x>', size: 12_000 },
    { content_type: 'image/jpeg', content_disposition: 'inline', content_id: '<photo@x>', size: 900_000 }, { content_type: 'image/png', content_disposition: 'inline', content_id: '<u@x>' },
    { content_type: 'application/pdf', content_disposition: 'inline', content_id: '<p@x>', size: 100 }, { content_type: 'image/jpeg', content_disposition: 'attachment', content_id: '<a@x>', size: 100 },
    { content_type: 'image/png', content_disposition: 'inline', size: 100 }]);
  assert.deepEqual(inline.keep.map((a) => a.content_id ?? 'none'), ['<photo@x>', '<u@x>', '<p@x>', '<a@x>', 'none']);
  assert.deepEqual(inline.skipped, { tooLarge: 0, tooMany: 0, inline: 1 }, 'the logo is counted');
  assert.equal(skippedNote(0), '');
  assert.equal(skippedNote(1), 'קובץ אחד לא נשמר — לא PDF / תמונה, גדול מ-15MB, מעבר ל-20 קבצים במייל, תמונה קטנה בגוף המייל (לוגו), או שלא הצלחנו להוריד');
  assert.ok(skippedNote(3).startsWith('3 קבצים לא נשמרו — '));
  assert.equal(toMailMessage({ id: 'm', skipped_files: 2 }).skipped, 2);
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
  // round 2 (QA): a credit note — a negative amount, one minus at the start
  assert.equal(parseAmount('-5'), -500);
  assert.equal(parseAmount('\u2212120.50'), -12050, 'the minus sign of a phone keyboard');
  assert.equal(parseAmount('-0'), 0);
  for (const s of ['--5', '5-', '-', '- 5x']) assert.ok(Number.isNaN(parseAmount(s)), s);
  assert.equal(agorotText(-12050), '-120.50');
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
  // round 2: all five as the form shows them + confirm (what the person saw is what is kept — never a stale "before")
  assert.deepEqual(editPatch(r.edit), { category: 'cleaning', supplier: 'ניקיון בדיקה', doc_date: '2026-12-01', total_agorot: 11800, currency: 'ILS', confirm: true });
  assert.deepEqual(editPatch({ category: null, supplier: null, docDate: null, totalAgorot: null, currency: 'ILS' }),
    { category: null, supplier: null, doc_date: null, total_agorot: null, currency: 'ILS', confirm: true }, 'cleared values are sent as cleared');
  // a file "בקריאה…" when the form opened: only what the person changed, no confirm
  const shownForm = { category: '', supplier: '', docDate: '', total: '', currency: 'ILS' };
  assert.deepEqual(changedFields(shownForm, { ...shownForm, supplier: ' גז דמו ' }), ['supplier']);
  assert.deepEqual(changedFields(shownForm, { ...shownForm, supplier: '  ' }), [], 'spaces — no change');
  assert.deepEqual(changedFields(shownForm, { ...shownForm, docDate: '2026-06-15', total: '523.18' }), ['docDate', 'total']);
  assert.deepEqual(editPatch(r.edit, ['supplier', 'total']), { supplier: 'ניקיון בדיקה', total_agorot: 11800 });
  assert.equal('confirm' in editPatch(r.edit, ['category']), false);
  assert.deepEqual(readFields(['total', 'supplier']), ['supplier', 'total']);
  for (const bad of [['supplier', 'supplier'], ['hidden'], ['confirm'], 'supplier', [1], ['a', 'b', 'c', 'd', 'e', 'f']]) assert.equal(readFields(bad), null, JSON.stringify(bad));
  assert.deepEqual(readFields([]), []);
  const credit = readEdit({ category: 'other', supplier: 'ספק בדיקה', docDate: '2026-12-01', total: '-120.50', currency: 'ILS' }, today);
  assert.ok('edit' in credit && credit.edit.totalAgorot === -12050, 'a credit note typed by a person');
});

// ---- what the AI read ------------------------------------------------------------------------------------------------------
test('the AI\'s values: from sanitizeExtraction\'s fields; our category obvious or the model\'s pick; agorot', () => {
  assert.equal(suggestedCategory('equipment', 'other'), 'equipment', 'the same thing under the same name');
  assert.equal(suggestedCategory('materials', 'renovation'), 'renovation', 'not obvious — the model\'s pick of our list');
  assert.equal(suggestedCategory('rent', 'nonsense'), null);
  assert.deepEqual(aiValues({ supplierName: 'ספק בדיקה', docDate: '2026-12-01', total: 19.99, category: 'office' }, { currency: 'usd', mailCategory: 'business' }),
    { supplier: 'ספק בדיקה', doc_date: '2026-12-01', total_agorot: 1999, currency: 'USD', category: 'business', supplier_tax_id: null, invoice_number: null, doc_type: null, before_vat_agorot: null, vat_agorot: null });
  // pilot (27.12.2026 — a gas bill read with no category): a reading always gives one of ours — "other" when the model chose none
  assert.deepEqual(aiValues({}, { currency: 'shekel', mailCategory: null }), { supplier: null, doc_date: null, total_agorot: null, currency: 'ILS', category: 'other', supplier_tax_id: null, invoice_number: null, doc_type: null, before_vat_agorot: null, vat_agorot: null });
  assert.equal(aiValues({ category: 'rent' }, { mailCategory: 'nonsense' }).category, 'other');
  assert.equal(aiValues({ category: 'rent' }, { mailCategory: 'cleaning' }).category, 'cleaning');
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
  // round 2: a save sends all five + confirm, so any edit = checked (as the database's summary: estimates = edited_fields empty)
  // 2.161.1 (final review): a file filled in part while "בקריאה…" — the AI's other values are still an estimate; a saved form
  // (confirm — all five, the assertion below) is not
  assert.ok(isEstimate(file({ id: 'e', editedFields: ['category'] })), 'one field set by a person — the rest still the AI\'s');
  assert.ok(isEstimate(file({ id: 'e', editedFields: ['category', 'doc_date', 'supplier', 'total_agorot'] })), 'four of five');
  assert.ok(isEstimate(file({ id: 'e', editedFields: [] })), 'read and not checked — an estimate');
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
test('the CSV state follows isEstimate — a partly filled file is still "הערכה", never "נבדק"', () => {
  const all = ['category', 'supplier', 'doc_date', 'total_agorot', 'currency'];
  assert.equal(csvState(file({ id: 'p1', editedFields: ['supplier'] })), 'הערכה', 'done, one value a person set — still an estimate');
  assert.equal(csvState(file({ id: 'p2', editedFields: all })), 'נבדק');
  assert.equal(csvState(file({ id: 'p3', aiStatus: 'pending', editedFields: ['supplier'] })), 'בקריאה…', 'pending, partly filled — not checked');
  assert.equal(csvState(file({ id: 'p4', aiStatus: 'pending', editedFields: all })), 'נבדק');
  const day = (f: MailFile) => f.createdAt.slice(0, 10);
  const csv = summaryCsv([{ file: file({ id: 'p5', editedFields: ['supplier'] }), folder: 'אחר', name: 'n.pdf' }], day);
  assert.ok(csv.includes('"הערכה"') && !csv.includes('"נבדק"'));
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
  // always one of ours (no null); 2.162.0 — a utility bill is "utilities" (no longer "other"), "other" for what fits none
  assert.match(p, /"mailCategory": "business" \| "cleaning" \| "equipment" \| "renovation" \| "utilities" \| "advertising" \| "private" \| "other" {3}\/\/ always one of: business = קניות לעסק/);
  assert.match(p, /utilities = חשבונות שוטפים/);
  assert.match(p, /a utility bill — electricity, water, gas, phone, internet, arnona \(municipal tax\) — is "utilities"; paid advertising — Meta \/ Facebook \/ Instagram ads, Google Ads, TikTok ads, any ads platform — is "advertising"; "other" when none fits/);
  assert.doesNotMatch(p, /is "other"/);
  // valid JSON shape once the comments are removed
  const shape = p.slice(p.indexOf('{'), p.lastIndexOf('}') + 1).replace(/\/\/[^\n]*/g, '').replace(/: [^,\n]+/g, ': null');
  assert.deepEqual(Object.keys(JSON.parse(shape)).slice(-3), ['description', 'currency', 'mailCategory']);
  const route = readFileSync(path.join(ROOT, 'src/app/api/finance/expenses/scan/route.ts'), 'utf8');
  assert.match(route, /supplierDocPrompt\(today\)/);
  assert.doesNotMatch(route, /You read ONE Israeli supplier document/, 'the prompt lives in one place');
  void BIZ;
});

// ---- round 2 -----------------------------------------------------------------------------------------------------------------
test('the summary of the database (mail_invoice_summary_as): months of hidden / no-file / failed only, credit notes, estimates', () => {
  const s = summariesFromDb([
    { month: '2026-12', category: 'cleaning', files: 2, total_agorot: 5000, estimates: 1, foreign_files: 0, hidden_files: 1, no_file_messages: 2, failed_messages: 1 },
    { month: '2026-12', category: null, files: 1, total_agorot: -12050, estimates: 1, foreign_files: 0, hidden_files: 1, no_file_messages: 2, failed_messages: 1 },
    { month: '2026-11', category: null, files: 0, total_agorot: 0, estimates: 0, foreign_files: 0, hidden_files: 3, no_file_messages: 0, failed_messages: 0 },
    { month: '2026-10', category: null, files: 0, total_agorot: 0, estimates: 0, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 2 },
    { month: 'bad', category: null, files: 1, total_agorot: 1 },
  ]);
  assert.deepEqual(s.map((m) => [m.month, m.count, m.totalAgorot, m.estimates, m.hidden, m.noFile, m.failed]),
    [['2026-12', 3, -7050, 2, 1, 2, 1], ['2026-11', 0, 0, 0, 3, 0, 0], ['2026-10', 0, 0, 0, 0, 0, 2]], 'the per-month numbers once, not per row');
  // 2.162.0: the estimates per category too (the month-vs-month comparison marks them)
  assert.deepEqual(s[0].byCategory, { cleaning: { count: 2, totalAgorot: 5000, estimates: 1 }, none: { count: 1, totalAgorot: -12050, estimates: 1 } });
  assert.equal(s[0].pending, undefined, 'before 9700 (no pending_files) — counted by the server');
  // 9700: pending_files per row → the month's files not read yet
  const v = summariesFromDb([{ month: '2026-12', category: null, files: 3, total_agorot: 0, estimates: 0, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 2 },
    { month: '2026-12', category: 'utilities', files: 1, total_agorot: 52318, estimates: 1, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 0 }]);
  assert.deepEqual([v[0].pending, v[0].byCategory.utilities], [2, { count: 1, totalAgorot: 52318, estimates: 1 }]);
  // a negative total: a bar by its size (the screen colors it)
  assert.deepEqual(categoryBars(s[0]).map((b) => [b.key, b.totalAgorot, b.pct]), [['cleaning', 5000, 41], ['none', -12050, 100]]);
  assert.deepEqual(yearBars(s, '2026-12').slice(-3).map((b) => [b.key, b.totalAgorot, b.pct]), [['2026-10', 0, 0], ['2026-11', 0, 0], ['2026-12', -7050, 100]]);
  assert.deepEqual(summariesFromDb(null), []);
});

test('a credit note read by the AI (supplierDocType credit) is a negative total; otherwise as read', () => {
  assert.equal(aiValues({ total: 120.5, supplierDocType: 'credit' }, {}).total_agorot, -12050);
  assert.equal(aiValues({ total: -120.5, supplierDocType: 'credit' }, {}).total_agorot, -12050, 'never a double minus');
  assert.equal(aiValues({ total: 120.5, supplierDocType: 'tax_invoice' }, {}).total_agorot, 12050);
  assert.equal(aiValues({ total: 0 }, {}).total_agorot, null);
});

test('"קריאה מחדש" only for a file the AI can read; the same types and size as the scan', () => {
  assert.deepEqual([...AI_READ_TYPES].sort(), [...SCAN_TYPES].sort());
  assert.equal(AI_READ_MAX_BYTES, SCAN_MAX_BYTES);
  const f = (contentType: string, size: number, aiStatus: MailFile['aiStatus'] = 'failed') => ({ contentType, size, aiStatus });
  assert.equal(canReread(f('application/pdf', 1000)), true);
  assert.equal(canReread(f('application/pdf', 1000, 'skipped_quota')), true);
  assert.equal(canReread(f('image/heic', 1000)), false, 'HEIC — the AI does not take it');
  assert.equal(canReread(f('application/pdf', 9 * 1024 * 1024)), false, 'over 8 MB');
  assert.equal(aiStatusNote(f('image/heic', 1000)), 'לא נקרא — אפשר למלא ביד');
  assert.equal(aiStatusNote(f('image/heic', 1000, 'pending')), 'לא נקרא — אפשר למלא ביד', 'never "waiting" for a file that will not be read');
  assert.equal(aiStatusNote(f('application/pdf', 1000, 'pending')), 'בקריאה…', 'pilot: the same word as the "בקריאה…" box');
});

test('a mail\'s line: "בטיפול", a passing failure the timer tries again (3 times), then what to do', () => {
  assert.equal(messageNote({ status: 'processing', reason: null }), 'בטיפול — הקבצים נשמרים');
  assert.equal(messageNote({ status: 'failed', reason: 'download', retries: 0 }), 'הקובץ לא ירד — ננסה שוב אוטומטית בדקות הקרובות');
  assert.equal(messageNote({ status: 'failed', reason: 'timeout', retries: 3 }), 'לא נשמר אחרי 3 ניסיונות — אפשר לשלוח את המייל שוב');
  assert.ok(!messageNote({ status: 'failed', reason: 'limit' }).includes('ננסה'), 'the limit is not tried again');
  assert.equal(messageNote({ status: 'no_file', reason: 'gmail' }), 'אישור העברה מ-Gmail');
});

test('the menu: "חשבוניות מהמייל" in the app\'s own menu and its search (not the money\'s), only when the person has a part in it', async () => {
  const { appEntries, moduleEntries, searchMenu } = await import('../src/components/shell/menu-search');
  const { NAV_MAIL, withMail, NAV } = await import('../src/components/shell/app-nav');
  const { FINANCE_MODULE } = await import('../src/features/finance/module');
  assert.equal(NAV_MAIL.href, '/invoices');
  assert.ok(!appEntries({}).some((e) => e.href === '/invoices'), 'no role — no entry');
  const on = appEntries({ mail: true });
  for (const q of ['חשבוניות מהמייל', 'gmail', 'מייל', 'ZIP']) assert.equal(searchMenu(on, q)[0]?.href, '/invoices', q);
  const list = withMail(NAV, true);
  assert.equal(list[list.findIndex((n) => n.href === '/declarations') + 1]?.href, '/invoices', 'after "הצהרות"');
  assert.ok(!moduleEntries('כספים', FINANCE_MODULE.groups).some((e) => e.href.includes('invoices') || e.label.includes('מהמייל')), 'not in the money\'s menu');
});

test('month vs month (2.162.0): per category, ₪ and the change; 4 months; only amounts read; estimates marked', async () => {
  const { compareMonths, lastMonths, shekelsShort, changeText, prevMonth, bulkNote } = await import('../src/features/mail-invoices/mail-invoices');
  assert.equal(prevMonth('2027-01'), '2026-12'); assert.equal(prevMonth('2026-10'), '2026-09');
  const s = summariesFromDb([
    { month: '2027-01', category: 'utilities', files: 2, total_agorot: 60050, estimates: 1, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 0 },
    { month: '2027-01', category: null, files: 1, total_agorot: 0, estimates: 0, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 1 },
    { month: '2026-12', category: 'utilities', files: 1, total_agorot: 52318, estimates: 0, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 0 },
    { month: '2026-12', category: 'cleaning', files: 1, total_agorot: 35400, estimates: 0, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 0 },
    { month: '2026-10', category: 'equipment', files: 1, total_agorot: -12000, estimates: 0, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 0 },
  ]);
  const c = compareMonths(s, '2027-01');
  assert.equal(c.prev, '2026-12');
  // the unread file (no amount) is no row; a category with an amount in either month is
  assert.deepEqual(c.rows.map((r) => [r.key, r.cur, r.prev, r.diff, r.estimate]), [['cleaning', 0, 35400, -35400, false], ['utilities', 60050, 52318, 7732, true]]);
  assert.deepEqual(c.total, { cur: 60050, prev: 87718, diff: -27668, estimate: true });
  assert.deepEqual(compareMonths(s, '2026-06').rows, [], 'nothing in either month');
  const f = lastMonths(s, '2027-01');
  assert.deepEqual(f.months, ['2026-10', '2026-11', '2026-12', '2027-01']);
  assert.deepEqual(f.rows.map((r) => [r.key, r.values, r.estimate]), [['cleaning', [0, 0, 35400, 0], false], ['equipment', [-12000, 0, 0, 0], false], ['utilities', [0, 0, 52318, 60050], true]]);
  assert.deepEqual(f.totals, [-12000, 0, 87718, 60050]);
  assert.equal(shekelsShort(123456), '₪1,235'); assert.equal(shekelsShort(-12000), '\u200e-₪120'); assert.equal(shekelsShort(0), '₪0'); assert.equal(shekelsShort(-40), '₪0');
  assert.equal(changeText(7732), '▲ ₪77'); assert.equal(changeText(-35400), '▼ ₪354'); assert.equal(changeText(30), 'ללא שינוי');
  assert.equal(bulkNote({ mails: 1, files: 1 }), 'הועברו חשבונית אחת ממייל אחד');
  assert.equal(bulkNote({ mails: 10, files: 12, duplicates: 2 }), 'הועברו 12 חשבוניות מ-10 מיילים · עוד 2 כבר בארכיון או נמחקו בעבר');
});

test('month vs month: private purchases are their own line, never in the total; another currency and the unread — counted, not summed', async () => {
  const { compareMonths, lastMonths, leftOutText } = await import('../src/features/mail-invoices/mail-invoices');
  const row = (month: string, category: string | null, files: number, total: number, o: Record<string, number> = {}) => ({ month, category, files, total_agorot: total,
    estimates: 0, foreign_files: 0, hidden_files: 0, no_file_messages: 0, failed_messages: 0, pending_files: 0, ...o });
  const s = summariesFromDb([row('2027-01', 'utilities', 1, 10000), row('2027-01', 'private', 2, 25000, { estimates: 1 }),
    row('2027-01', 'other', 3, 0, { foreign_files: 2, pending_files: 1 }), row('2026-12', 'utilities', 1, 8000), row('2026-12', 'private', 1, 5000)]);
  const c = compareMonths(s, '2027-01');
  assert.deepEqual(c.rows.map((r) => r.key), ['utilities'], 'private is not a row of the business');
  assert.deepEqual(c.total, { cur: 10000, prev: 8000, diff: 2000, estimate: false }, 'the total without the private purchases');
  assert.deepEqual(c.private, { cur: 25000, prev: 5000, diff: 20000, estimate: true });
  assert.deepEqual(c.leftOut, { cur: { foreign: 2, pending: 1 }, prev: { foreign: 0, pending: 0 } });
  assert.equal(leftOutText(c.leftOut.cur), '2 במטבע אחר — לא בסכום · 1 עוד בקריאה');
  assert.equal(leftOutText(c.leftOut.prev), '');
  assert.equal(compareMonths(summariesFromDb([row('2027-01', 'utilities', 1, 100)]), '2027-01').private, null);
  const f = lastMonths(s, '2027-01', 2);
  assert.deepEqual([f.totals, f.privateValues, f.leftOut], [[8000, 10000], [5000, 25000], [{ foreign: 0, pending: 0 }, { foreign: 2, pending: 1 }]]);
  // a month with no file: "אין נתונים" (has false), not ₪0; the 4 months' total marked when a row of it is an estimate
  assert.deepEqual(c.has, { cur: true, prev: true });
  assert.deepEqual(compareMonths(s, '2027-02').has, { cur: false, prev: true });
  const four = lastMonths(s, '2027-01', 4);
  assert.deepEqual(four.has, [false, false, true, true]);
  assert.equal(four.totalEstimate, false, 'only private has an estimate — not in the total');
  assert.equal(lastMonths(summariesFromDb([row('2027-01', 'utilities', 1, 100, { estimates: 1 })]), '2027-01').totalEstimate, true);
  const { fileDateText } = await import('../src/features/mail-invoices/mail-invoices');
  assert.equal(fileDateText('2026-06-15', (d) => d.split('-').reverse().join('/')), '15/06/2026');
  assert.equal(fileDateText(null, (d) => d), 'תאריך לא נקרא — בחודש הקבלה');
  // a month of private purchases only: no row of the business, its total ₪0 — and the private line (the screen shows the table)
  const po = compareMonths(summariesFromDb([row('2027-03', 'private', 1, 7700)]), '2027-03');
  assert.deepEqual([po.rows, po.total.cur, po.private?.cur, po.has.cur], [[], 0, 7700, true]);
  const pf = lastMonths(summariesFromDb([row('2027-03', 'private', 1, 7700)]), '2027-03', 4);
  assert.deepEqual([pf.rows, pf.totals, pf.privateValues], [[], [0, 0, 0, 0], [0, 0, 0, 7700]]);
});

test('yearTable (2.170.0): one category January–December, the year total; "all" without private purchases; a month with none — has false', async () => {
  const { yearTable, summaryYears, summariesFromDb } = await import('../src/features/mail-invoices/mail-invoices');
  const row = (month: string, category: string, files: number, total: number, estimates = 0) => ({ month, category, files, total_agorot: total, estimates });
  const s = summariesFromDb([row('2026-08', 'advertising', 9, 32183, 9), row('2026-12', 'advertising', 2, 609700), row('2026-12', 'utilities', 1, 312430),
    row('2026-12', 'private', 1, 5000), row('2025-11', 'advertising', 1, 57850), row('2027-01', 'advertising', 3, 100)]);
  const ad = yearTable(s, 2026, 'advertising');
  assert.equal(ad.rows.length, 12);
  assert.deepEqual(ad.rows.filter((r) => r.has).map((r) => [r.month, r.count, r.totalAgorot, r.estimate]), [['2026-08', 9, 32183, true], ['2026-12', 2, 609700, false]]);
  assert.deepEqual([ad.count, ad.totalAgorot, ad.estimate], [11, 641883, true]);
  assert.equal(ad.rows.find((r) => r.month === '2026-05')!.totalAgorot, 0);
  const all = yearTable(s, 2026, null);
  assert.deepEqual([all.count, all.totalAgorot], [12, 641883 + 312430], 'all — no private purchases');
  assert.deepEqual([yearTable(s, 2026, 'private').totalAgorot], [5000]);
  assert.deepEqual(summaryYears(s, 2027), [2027, 2026, 2025]);
  assert.deepEqual(summaryYears([], 2027), [2027]);
  const { latestYearOf } = await import('../src/features/mail-invoices/mail-invoices');
  assert.equal(latestYearOf(s, 'advertising', 2027), 2027);
  assert.equal(latestYearOf(s, 'utilities', 2027), 2026, 'in January — the year that has it');
  assert.equal(latestYearOf(s, 'cleaning', 2027), 2027, 'none — this year');
  assert.equal(latestYearOf(summariesFromDb([row('2026-12', 'private', 1, 5)]), null, 2027), 2027, 'all — never by private purchases');
});
