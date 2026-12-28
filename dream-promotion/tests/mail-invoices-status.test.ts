/**
 * 2.163.0 — the screen's words for invoices sent as links (features/mail-invoices/mail-invoices.ts): each document's status (Aviv's
 * list), the links shown (host only), "נסה שוב", the duplicates apart, Gmail's two filters, and the AI's document identity.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DOC_STATUS_LABEL, GMAIL_FILTER, GMAIL_LINK_FILTER, GMAIL_OLD_LINK_SEARCH, GMAIL_OLD_SEARCH, LINK_REASON_HE, MESSAGE_REASON, aiValues, fileStatus, foldersOf,
  linkCanRetry, linkNote, linkStatus, linksToShow, messageNote, summariesFromDb, toMailFile, toMailLink,
} from '../src/features/mail-invoices/mail-invoices';
import { ADAPTERS, LOGIN_SITES } from '../src/lib/server/mail-links';

test('the eight statuses, in Aviv\'s words; a file and a link each have one', () => {
  assert.deepEqual(Object.values(DOC_STATUS_LABEL), ['התקבל', 'ממתין להורדה', 'הורד בהצלחה', 'בקריאה', 'נקלט', 'כפילות', 'קישור פג תוקף', 'דרושה בדיקה ידנית', 'נמחק']);
  assert.equal(fileStatus({ aiStatus: 'pending' }), 'reading');
  assert.equal(fileStatus({ aiStatus: 'done' }), 'kept');
  assert.equal(fileStatus({ aiStatus: 'failed' }), 'received');
  assert.equal(fileStatus({ aiStatus: 'done', duplicateOf: 'x' }), 'duplicate');
  assert.equal(fileStatus({ aiStatus: 'done', reviewReason: 'doc_date_out_of_range' }), 'review');
  const st = (status: string) => linkStatus({ status });
  assert.deepEqual(['pending', 'downloading', 'downloaded', 'duplicate', 'expired', 'needs_review', 'blocked', 'failed'].map(st),
    ['waiting', 'waiting', 'downloaded', 'duplicate', 'expired', 'review', 'review', 'review']);
});

test('the links shown: a link with its file is the file (shown once); "נסה שוב" only where it can help; words for every reason', () => {
  const l = (status: string, reason: string | null = null) => toMailLink({ id: status, message_id: 'm', host: 'files.ezcount.co.il', vendor: 'ezcount', status, reason, attempts: 1, file_id: null, url: 'https://x/secret' });
  assert.ok(!('url' in l('pending')), 'never the address');
  assert.deepEqual(linksToShow([l('downloaded'), l('duplicate'), l('pending'), l('expired')]).map((x) => x.status), ['pending', 'expired']);
  assert.deepEqual(['failed', 'expired', 'needs_review', 'blocked', 'pending'].map((s) => linkCanRetry({ status: s, reason: null })), [true, true, false, false, false]);
  for (const r of ['host', 'unverified', 'sender', 'text_mismatch', 'private', 'login', 'consent', 'redirect', 'not_ready', 'attempts', 'expired']) {
    assert.ok(LINK_REASON_HE[r] && /[א-ת]/.test(LINK_REASON_HE[r]), r);
  }
  assert.match(linkNote({ status: 'blocked', reason: null }), /נחסם/);
  assert.equal(messageNote({ status: 'no_file', reason: 'body_invoice' }), 'חשבונית בגוף המייל — דרושה בדיקה ידנית');
  assert.ok(MESSAGE_REASON.link);
});

test('duplicates are apart: not in a folder (not in its sum); the summary carries the review and duplicate counts', () => {
  const f = (id: string, dup: string | null) => toMailFile({ id, message_id: 'm', filename: `${id}.pdf`, content_type: 'application/pdf', size: 1, month: '2026-10', category: 'business',
    total_agorot: 11700, currency: 'ILS', ai_status: 'done', edited_fields: [], hidden: false, created_at: '', source: 'link', duplicate_of: dup, review_reason: null });
  const [g] = foldersOf([f('a', null), f('b', 'a')]);
  assert.deepEqual([g.count, g.totalAgorot], [1, 11700]);
  assert.equal(f('b', 'a').source, 'link');
  const [m] = summariesFromDb([{ month: '2026-10', category: 'business', files: 1, total_agorot: 11700, review_files: 2, duplicate_files: 1 }]);
  assert.deepEqual([m.review, m.duplicates, m.count], [2, 1, 1]);
  const [old] = summariesFromDb([{ month: '2026-10', category: 'business', files: 1, total_agorot: 1 }]);
  assert.equal(old.review, undefined, 'before 9800 — nothing new shown');
});

test('Gmail\'s two filters: the link vendors by their sending domains (no login portal), invoice words, no newsletters; never all the mail', () => {
  for (const a of ADAPTERS) for (const d of a.senders) assert.ok(GMAIL_LINK_FILTER.includes(d), `${a.id}: ${d} in the filter`);
  for (const d of LOGIN_SITES) assert.ok(!GMAIL_LINK_FILTER.includes(d), `${d} — a login portal, not in the filter`);
  for (const q of [GMAIL_LINK_FILTER, GMAIL_FILTER]) assert.match(q, /\(חשבונית OR קבלה OR invoice OR receipt\)/, 'invoice words — never every mail');
  assert.match(GMAIL_LINK_FILTER, /-\(ניוזלטר OR newsletter[^)]*"payment request"\)/);
  assert.equal(GMAIL_FILTER, 'has:attachment (חשבונית OR קבלה OR invoice OR receipt)', 'the attachments\' filter as before');
  assert.deepEqual([GMAIL_OLD_LINK_SEARCH, GMAIL_OLD_SEARCH], [`${GMAIL_LINK_FILTER} newer_than:4m`, `${GMAIL_FILTER} newer_than:4m`]);
});

test('the AI\'s identity: the tax id only as the scan kept it, the type in the migration\'s words, before VAT / VAT only when both, a credit note negative', () => {
  const v = aiValues({ supplierDealer: '000000018', supplierDocNumber: 'A-17', supplierDocType: 'tax_invoice', total: 117, amountBeforeVat: 100, vatAmount: 17 }, {});
  assert.deepEqual([v.supplier_tax_id, v.invoice_number, v.doc_type, v.before_vat_agorot, v.vat_agorot, v.total_agorot], ['000000018', 'A-17', 'tax_invoice', 10000, 1700, 11700]);
  const c = aiValues({ supplierDocType: 'credit', total: 117, amountBeforeVat: 100, vatAmount: 17 }, {});
  assert.deepEqual([c.doc_type, c.before_vat_agorot, c.vat_agorot, c.total_agorot], ['credit_note', -10000, -1700, -11700]);
  const z = aiValues({ supplierDocType: 'receipt', total: 50, amountBeforeVat: 50, vatAmount: 0 }, {});
  assert.deepEqual([z.before_vat_agorot, z.vat_agorot], [5000, 0], 'no VAT — 0, not "unknown"');
  const none = aiValues({ total: 117, amountBeforeVat: 100 }, {});
  assert.deepEqual([none.before_vat_agorot, none.vat_agorot, none.supplier_tax_id, none.doc_type], [null, null, null, null], 'never half a split, never a guess');
  assert.equal(aiValues({ supplierDealer: '12345' }, {}).supplier_tax_id, null);
});

test('an own document (review_reason own_document) is not in a folder, and says why', async () => {
  const { fileReviewNote, isOwnDocument } = await import('../src/features/mail-invoices/mail-invoices');
  const f = toMailFile({ id: 'o', message_id: 'm', filename: 'o.pdf', content_type: 'application/pdf', size: 1, month: '2026-11', category: 'business', total_agorot: 500,
    currency: 'ILS', ai_status: 'done', edited_fields: [], hidden: false, created_at: '', source: 'attachment', duplicate_of: null, review_reason: 'own_document' });
  assert.equal(isOwnDocument(f), true);
  assert.deepEqual(foldersOf([f]), []);
  assert.equal(fileStatus(f), 'review');
  assert.match(fileReviewNote('own_document'), /^מסמך שהעסק הוציא — לבדיקה/);
});

test('each of the 8 statuses can appear: a file from a link is "הורד בהצלחה" until read, then "נקלט"', async () => {
  const { fileStatus: fs, linkStatus } = await import('../src/features/mail-invoices/mail-invoices');
  assert.equal(fs({ aiStatus: 'pending', source: 'link' }), 'downloaded');
  assert.equal(fs({ aiStatus: 'failed', source: 'link' }), 'downloaded');
  assert.equal(fs({ aiStatus: 'done', source: 'link' }), 'kept');
  assert.equal(fs({ aiStatus: 'pending', source: 'attachment' }), 'reading');
  const seen = new Set([
    fs({ aiStatus: 'failed' }), fs({ aiStatus: 'pending' }), fs({ aiStatus: 'pending', source: 'link' }), fs({ aiStatus: 'done' }),
    fs({ aiStatus: 'done', duplicateOf: 'x' }), fs({ aiStatus: 'done', reviewReason: 'own_document' }),
    linkStatus({ status: 'pending' }), linkStatus({ status: 'expired' }), linkStatus({ status: 'needs_review' }),
    // 2.164.0 (9900): a link whose file the owner deleted
    linkStatus({ status: 'deleted' }),
  ]);
  assert.deepEqual([...seen].sort(), Object.keys(DOC_STATUS_LABEL).sort(), 'all 9');
});

test('a long host on a phone shows its END (the real site); a link-only mail is listed once', async () => {
  const { shortHost, messageToList } = await import('../src/features/mail-invoices/mail-invoices');
  assert.equal(shortHost('files.ezcount.co.il'), 'files.ezcount.co.il');
  const long = 'files.ezcount.co.il.secure-login-check-account.attacker.example';
  const s = shortHost(long);
  assert.ok(s.startsWith('…') && long.endsWith(s.slice(1)) && s.length <= 30, s);
  assert.ok(s.endsWith('attacker.example'), 'the real domain is what shows');
  assert.equal(shortHost(`${'a'.repeat(60)}.example`).length <= 30, true, 'one huge label: its end');
  assert.equal(messageToList({ reason: 'link' }), false);
  assert.equal(messageToList({ reason: 'link', skipped: 1 }), true);
  assert.equal(messageToList({ reason: 'body_invoice' }), true);
  assert.equal(messageToList({ reason: null }), true);
  assert.equal(MESSAGE_REASON.body_unread, 'לא הצלחנו לקרוא את גוף המייל — דרושה בדיקה ידנית');
});
