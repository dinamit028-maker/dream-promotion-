import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyLines, buildBodyPdf, BODY_PDF_LIMITS } from '../src/lib/server/mail-body-pdf';

// synthetic receipts only (no real mail)
const HTML = `<html><head><style>.x{color:red}</style><script>alert(1)</script></head><body><!-- hidden -->
<table><tr><td>קבלה על תשלום</td></tr><tr><td>סכום</td><td>&#8362;1,234.50</td></tr></table>
<p>תודה <a href="https://example.test/track?id=1">לצפייה</a> https://example.test/raw</p></body></html>`;

test('bodyLines: HTML → the words in order; styles, scripts, comments and link addresses left out', () => {
  const l = bodyLines(HTML, '');
  assert.deepEqual(l, ['קבלה על תשלום', 'סכום ₪1,234.50', 'תודה לצפייה']);
  assert.ok(!l.join(' ').includes('color'));
  assert.ok(!l.join(' ').includes('alert'));
  assert.ok(!l.join(' ').includes('example.test'));
});

test('bodyLines: the HTML wins (the plain part is often a stub); plain only without HTML, paragraphs kept once', () => {
  assert.deepEqual(bodyLines(HTML, 'Your email client does not support HTML.'), ['קבלה על תשלום', 'סכום ₪1,234.50', 'תודה לצפייה']);
  assert.deepEqual(bodyLines('', 'שורה 1\n\n\n\nשורה 2\u202e\u200b\n'), ['שורה 1', '', 'שורה 2']);
});

test('bodyLines: markup never printed — doctype, a quoted ">", unclosed style / comment, data: images, www / mailto', () => {
  const l = bodyLines('<!DOCTYPE html PUBLIC "-//W3C"><div title="x > secret">קבלה</div><img src="data:image/png;base64,' + 'A'.repeat(9000) + '"><style>.a{}', '');
  assert.deepEqual(l, ['קבלה']);
  assert.deepEqual(bodyLines('<p>קבלה</p><!-- never closed', ''), ['קבלה']);
  assert.deepEqual(bodyLines('', 'קבלה www.example.test/x <mailto:a@example.test> ' + 'Q'.repeat(200) + ' סוף'), ['קבלה סוף']);
});

test('bodyLines / buildBodyPdf: hostile input stays fast', async () => {
  let t = Date.now();
  bodyLines('<!--'.repeat(100_000), ''); bodyLines('<style>'.repeat(60_000), ''); bodyLines('<div title="'.repeat(40_000), '');
  assert.ok(Date.now() - t < 2_000, `bodyLines ${Date.now() - t}ms`);
  t = Date.now();
  await buildBodyPdf({ from: '', subject: '', lines: Array(BODY_PDF_LIMITS.lines).fill('W'.repeat(BODY_PDF_LIMITS.lineChars)) });
  assert.ok(Date.now() - t < 8_000, `buildBodyPdf ${Date.now() - t}ms`);
});

test('bodyLines: bounded (lines, characters, line length)', () => {
  const l = bodyLines('', `${'x'.repeat(5000)}\n`.repeat(2000));
  assert.ok(l.length <= BODY_PDF_LIMITS.lines);
  assert.ok(l.every((x) => x.length <= BODY_PDF_LIMITS.lineChars));
  assert.ok(l.join('').length <= BODY_PDF_LIMITS.chars + BODY_PDF_LIMITS.lineChars);
  assert.deepEqual(bodyLines('', '   \n\n'), []);
});

test('buildBodyPdf: a PDF, the same bytes for the same mail, emoji and long words do not break it', async () => {
  const input = { from: 'Example Ads <ads@example.test>', subject: 'הקבלה שלך 🧾', receivedAt: '2026-12-31T10:00:00Z',
    lines: ['קבלה', `${'א'.repeat(900)}`, 'סכום ₪3,058.00 🙏', '', 'Visa •••• 1234'] };
  const a = await buildBodyPdf(input), b = await buildBodyPdf(input);
  assert.equal(Buffer.from(a.slice(0, 5)).toString(), '%PDF-');
  assert.equal(Buffer.compare(Buffer.from(a), Buffer.from(b)), 0);
});

test('buildBodyPdf: a very long body stops at the page limit', async () => {
  const lines = Array.from({ length: BODY_PDF_LIMITS.lines }, (_, i) => `שורה מספר ${i} ${'מילה '.repeat(60)}`);
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.load(await buildBodyPdf({ from: '', subject: '', receivedAt: 'not a date', lines }));
  assert.equal(doc.getPageCount(), BODY_PDF_LIMITS.pages);
});

test('bodyLines: the receipt is never lost — self-closing / unclosed skipped tags, an open <head>, stray quotes, indented templates', () => {
  const R = '<p>Receipt total 50 ILS</p>';
  for (const x of ['<svg/>', '<svg width="1" />', '<xml />', '<script src="x"/>', '<head><meta charset=utf-8><body>', '<td style="a:b"">',
    "<a title=John's href=x>", `<table>${'<tr>\n        <td>\n        </td>\n      </tr>\n'.repeat(700)}</table>`, '<svg>never closed'])
    assert.ok(bodyLines(x + R, '').includes('Receipt total 50 ILS'), x.slice(0, 40));
  assert.deepEqual(bodyLines(`${'İ'.repeat(3)}<style>a{}</style>${R}`, ''), ['İİİ', 'Receipt total 50 ILS']);
  assert.deepEqual(bodyLines('<img src="cid:r">', 'Receipt total 50 ILS'), ['Receipt total 50 ILS'], 'no words in the HTML — the plain part');
  assert.deepEqual(bodyLines('<p>a&zwnj;&zwnj;b &ndash; c&shy;d</p>', ''), ['ab – cd']);
  const t = Date.now();
  for (const x of ['<svg></svg>', '<style></style>', '<svg>', '<title>']) bodyLines(x.repeat(400_000 / x.length), '');
  assert.ok(Date.now() - t < 2_000, `${Date.now() - t}ms`);
});

test('bodyLines: a long run of other spaces with one line break stays linear (review B1)', () => {
  const t = Date.now();
  for (const sp of ['\u3000', '\r', '\u2028', '\u00a0']) bodyLines('', `receipt ₪1${sp.repeat(200_000)}\n`);
  for (const sp of ['\u3000', '&#x3000;']) bodyLines(`<p>receipt ₪1${sp.repeat(50_000)}\n</p>`, '');
  assert.ok(Date.now() - t < 2_000, `${Date.now() - t}ms`);
});

test('buildBodyPdf: words the font cannot draw (another script only) — no document', async () => {
  await assert.rejects(buildBodyPdf({ from: '', subject: '', lines: ['领取收据', '总计'] }), /no_drawable_text/);
});

test('a forwarded mail\'s own Date: header is read (2.169.1) — only a real day from 2000 to tomorrow', async () => {
  const { mimeFiles, mailDate } = await import('../src/lib/server/mail-mime');
  assert.equal(mailDate('Tue, 12 Aug 2026 09:30:00 +0300'), '2026-08-12T06:30:00.000Z');
  for (const bad of [undefined, '', 'not a date', '5', 'Room 12', '2026', '31 Feb 2026 10:00 +0000', 'Mon, 1 Jan 1990 00:00:00 +0000', 'Fri, 1 Jan 2100 00:00:00 +0000']) assert.equal(mailDate(bad), '');
  const inner = 'From: Meta <receipts@meta.example.test>\r\nSubject: receipt\r\nDate: Tue, 12 Aug 2026 09:30:00 +0300\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nreceipt 10 ILS\r\n';
  const top = `From: owner@mail.example.test\r\nDate: Fri, 2 Jan 2027 11:54:00 +0200\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nfwd\r\n--b\r\nContent-Type: message/rfc822\r\n\r\n${inner}\r\n--b--\r\n`;
  const r = mimeFiles(new TextEncoder().encode(top));
  assert.equal(r.dates[0], '2027-01-02T09:54:00.000Z');
  assert.equal(r.dates[1], '2026-08-12T06:30:00.000Z');
  const e = mimeFiles(new TextEncoder().encode(inner));
  assert.equal(e.dates[0], '2026-08-12T06:30:00.000Z');
});
