/**
 * 2.161.1 — QA: Gmail's confirmation is read from a message whose sender chose every byte (the From can be faked), so reading it
 * must stay fast on hostile text, and the raw-message fallback must read a Hebrew confirmation too. Every value invented.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAIL_TEXT_MAX, decodeMime } from '../src/lib/server/mail-invoices';
import { parseGmailConfirmation } from '../src/features/mail-invoices/mail-invoices';

const took = (fn: () => void) => { const t = performance.now(); fn(); return Math.round(performance.now() - t); };

// stripHtml is the same function for the mail's HTML body; decodeMime is its exported way in. The sizes are far under the
// cap (200,000) and were picked so that the test itself ends in seconds.
for (const [what, unit, size] of [['links with no closing ">"', '<a href="x"', 20_000], ['"<a " with no ">"', '<a ', 100_000], ['"<style" never closed', '<style', 150_000]] as const) {
  test(`hostile HTML: ${what} (${size} characters) is read in under a second`, () => {
    assert.ok(size <= MAIL_TEXT_MAX);
    const ms = took(() => decodeMime('<b>' + unit.repeat(Math.floor(size / unit.length))));
    assert.ok(ms < 1000, `${ms} ms for ${size} characters`);
  });
}

test('the raw message: a Hebrew confirmation in quoted-printable UTF-8 gives its code', () => {
  const qp = [...Buffer.from('קוד אישור: 123456789', 'utf8')].map((b) => (b > 126 || b === 61 ? `=${b.toString(16).toUpperCase().padStart(2, '0')}` : String.fromCharCode(b))).join('');
  const raw = `Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${qp}\r\n`;
  assert.equal(parseGmailConfirmation(decodeMime(raw)).code, '123456789');
});
