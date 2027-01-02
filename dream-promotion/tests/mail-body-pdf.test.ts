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

test('bodyLines: the plain text wins when there is one, paragraphs kept once', () => {
  assert.deepEqual(bodyLines(HTML, 'שורה 1\n\n\n\nשורה 2\u202e\u200b\n'), ['שורה 1', '', 'שורה 2']);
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
