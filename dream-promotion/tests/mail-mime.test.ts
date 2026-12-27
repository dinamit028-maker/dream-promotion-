/**
 * 2.162.0 — the files inside forwarded mails (Gmail's "העבר כקובץ מצורף"): mail-mime.ts. Every message built here, every value
 * invented.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MIME_MAX_FILES, decodeWords, headerParams, isEmlAttachment, mimeFiles, paramName, qpBytes } from '../src/lib/server/mail-mime';

import { PDF, b64lines, message } from './mail-eml-fixture';
const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'));

test('header parameters: quotes (with ";" inside), RFC 2231 (one value and continuations), RFC 2047 names, the last path part', () => {
  assert.deepEqual(headerParams('Attachment; filename="a;b.pdf"; size=12'), { value: 'attachment', p: { filename: 'a;b.pdf', size: '12' } });
  assert.deepEqual(headerParams('application/pdf; name=x.pdf; ; junk'), { value: 'application/pdf', p: { name: 'x.pdf' } });
  const he = encodeURIComponent('חשבונית 1001.pdf');
  assert.equal(paramName(headerParams(`attachment; filename*=UTF-8''${he}`).p, 'filename'), 'חשבונית 1001.pdf');
  assert.equal(paramName(headerParams(`attachment; filename*0*=UTF-8''${he.slice(0, he.indexOf('%', 18))}; filename*1*=${he.slice(he.indexOf('%', 18))}`).p, 'filename'), 'חשבונית 1001.pdf');
  assert.equal(paramName(headerParams(`attachment; filename*0="first-"; filename*1="second.pdf"`).p, 'filename'), 'first-second.pdf');
  assert.equal(paramName(headerParams(`attachment; filename="=?UTF-8?B?${Buffer.from('קבלה.pdf').toString('base64')}?="`).p, 'filename'), 'קבלה.pdf');
  assert.equal(paramName(headerParams(`application/pdf; name="=?windows-1255?Q?=E7=F9=E1=E5=F0=E9=FA.pdf?="`).p, 'name'), 'חשבונית.pdf', 'a Hebrew charset by its name');
  assert.equal(paramName(headerParams('attachment; filename="../../etc/x.pdf"').p, 'filename'), 'x.pdf');
  assert.equal(paramName({}, 'filename'), '');
  assert.equal(decodeWords(`=?UTF-8?Q?${[...Buffer.from('קוד')].map((x) => `=${x.toString(16).toUpperCase()}`).join('')}_1?=`), 'קוד 1');
  assert.deepEqual([...qpBytes('a=3D=C3=A9=\r\nb')], [...Buffer.from('a=éb', 'utf8')]);
});

test('an .eml: its PDFs and pictures (base64 / quoted-printable / 7bit), names decoded; the text and HTML bodies are not files', () => {
  const he = encodeURIComponent('חשבונית גז.pdf');
  const eml = message('חשבונית', [
    { type: 'multipart/alternative; boundary="b-alt"', raw: 'Content-Type: multipart/alternative; boundary="b-alt"\r\n\r\n--b-alt\r\nContent-Type: text/plain\r\n\r\nשלום\r\n--b-alt\r\nContent-Type: text/html\r\n\r\n<p>שלום</p>\r\n--b-alt--' },
    { type: 'application/pdf', disposition: `attachment; filename*=UTF-8''${he}`, bytes: PDF('gas') },
    { type: 'application/octet-stream; name="scan.pdf"', disposition: 'attachment', bytes: PDF('octet'), enc: 'quoted-printable' },
    { type: 'image/png', disposition: 'inline', cid: 'logo@x', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]) },
    { type: 'text/plain', text: 'just text' },
  ]);
  const got = mimeFiles(bytesOf(eml));
  assert.deepEqual(got.files.map((f) => [f.filename, f.content_type, f.content_disposition, Buffer.from(f.bytes).toString('latin1').slice(0, 14)]), [
    ['חשבונית גז.pdf', 'application/pdf', 'attachment', '%PDF-1.4 gas'],
    ['scan.pdf', 'application/octet-stream', 'attachment', '%PDF-1.4 octet'],
    ['', 'image/png', 'inline', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]).toString('latin1')],
  ]);
  assert.equal(got.files[2].content_id, '<logo@x>');
  assert.deepEqual([got.messages, got.truncated], [0, false]);
});

test('message/rfc822 inside: one level opened (a mail forwarded inside a forwarded mail), not deeper; each part numbered', () => {
  const inner2 = message('deeper', [{ type: 'application/pdf', disposition: 'attachment; filename="deep.pdf"', bytes: PDF('deep') }], 'b-3');
  const inner1 = message('inner', [{ type: 'application/pdf', disposition: 'attachment; filename="in.pdf"', bytes: PDF('in') },
    { type: 'message/rfc822', raw: `Content-Type: message/rfc822\r\n\r\n${inner2}` }], 'b-2');
  const bulk = message('bulk', [{ type: 'text/plain', text: 'see attached' }, { type: 'message/rfc822', raw: `Content-Type: message/rfc822\r\n\r\n${inner1}` },
    { type: 'message/rfc822', raw: `Content-Type: message/rfc822\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64lines(Buffer.from(message('b64', [{ type: 'image/jpeg', disposition: 'attachment; filename="r.jpg"', bytes: new Uint8Array([0xff, 0xd8, 0xff, 1]) }], 'b-4')))}` }]);
  const got = mimeFiles(bytesOf(bulk));
  assert.deepEqual(got.files.map((f) => [f.filename, f.message]), [['in.pdf', 1], ['r.jpg', 2]], 'deep.pdf (a third level) is not opened');
  assert.equal(got.messages, 2);
  // the same .eml opened as an attachment (it is the top): its inner forwarded mail is opened once
  assert.deepEqual(mimeFiles(bytesOf(inner1)).files.map((f) => [f.filename, f.message]), [['in.pdf', 0], ['deep.pdf', 1]]);
  assert.deepEqual(mimeFiles(bytesOf(inner1), { rfc822Depth: 0 }).files.map((f) => f.filename), ['in.pdf']);
});

test('limits: at most MIME_MAX_FILES files, a single-part message, no boundary, no blank line — never a throw', () => {
  const many = message('many', Array.from({ length: MIME_MAX_FILES + 5 }, (_, i) => ({ type: 'application/pdf', disposition: `attachment; filename="${i}.pdf"`, bytes: PDF(String(i)) })));
  const got = mimeFiles(bytesOf(many));
  assert.equal(got.files.length, MIME_MAX_FILES); assert.equal(got.truncated, true);
  const single = `Content-Type: application/pdf; name="one.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64lines(PDF('one'))}`;
  assert.deepEqual(mimeFiles(bytesOf(single)).files.map((f) => f.filename), ['one.pdf']);
  assert.deepEqual(mimeFiles(bytesOf('Content-Type: multipart/mixed\r\n\r\nno boundary')).files, []);
  assert.deepEqual(mimeFiles(bytesOf('Subject: only headers')).files, []);
  assert.deepEqual(mimeFiles(new Uint8Array()).files, []);
});

test('hostile messages are read in linear time (the sender chose every byte)', () => {
  const took = (s: string) => { const t = performance.now(); mimeFiles(bytesOf(s)); return performance.now() - t; };
  const cases: [string, string][] = [
    ['200,000 header lines', 'X-A: 1\r\n'.repeat(200_000)],
    ['one 4 MB header line', `Content-Type: multipart/mixed; boundary="${'b'.repeat(4_000_000)}"\r\n\r\n`],
    ['100,000 boundary lines', `Content-Type: multipart/mixed; boundary="x"\r\n\r\n${'--x\r\n'.repeat(100_000)}`],
    ['nested multiparts', Array.from({ length: 50 }, (_, i) => `Content-Type: multipart/mixed; boundary="n${i}"\r\n\r\n--n${i}\r\n`).join('') + 'x'.repeat(100_000)],
    ['parameters with many ";"', `Content-Type: application/pdf; ${'a;'.repeat(100_000)}name="x.pdf"\r\n\r\n%PDF-`],
    ['a quoted value never closed', `Content-Disposition: attachment; filename="${'q'.repeat(1_000_000)}\r\nContent-Type: application/pdf\r\n\r\n%PDF-`],
    ['many RFC 2047 words', `Content-Type: application/pdf; name="${'=?UTF-8?B?YQ==?='.repeat(50_000)}"\r\n\r\n%PDF-`],
  ];
  for (const [what, s] of cases) assert.ok(took(s) < 800, `${what}: ${Math.round(took(s))} ms`);
});

test('an attachment that is a mail: message/rfc822 / message/global, or a name ending .eml', () => {
  assert.ok(isEmlAttachment({ content_type: 'message/rfc822', filename: 'x' }));
  assert.ok(isEmlAttachment({ content_type: 'Message/RFC822; charset=x' }));
  assert.ok(isEmlAttachment({ content_type: 'application/octet-stream', filename: 'חשבונית.EML' }));
  assert.ok(!isEmlAttachment({ content_type: 'application/pdf', filename: 'a.pdf' }));
  assert.ok(!isEmlAttachment({}));
});

test('a picture of the HTML body is inline: a Content-ID without Content-Disposition, or any part of multipart/related', async () => {
  const { forwardedParts } = await import('../src/lib/server/mail-mime');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const related = 'Content-Type: multipart/related; boundary="b-rel"\r\n\r\n--b-rel\r\nContent-Type: text/html\r\n\r\n<img src="cid:x">\r\n'
    + `--b-rel\r\nContent-Type: image/png; name="logo2.png"\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64lines(png)}\r\n--b-rel--`;
  const r = mimeFiles(bytesOf(message('m', [{ type: 'image/png; name="logo1.png"', cid: 'x1', bytes: png }, { type: 'x', raw: related },
    { type: 'image/png; name="photo.png"', bytes: png }, { type: 'application/pdf', disposition: 'attachment; filename="a.pdf"', bytes: PDF('a') }])));
  assert.deepEqual(r.files.map((f) => [f.filename, f.content_disposition, Boolean(f.content_id)]),
    [['logo1.png', 'inline', true], ['logo2.png', 'inline', true], ['photo.png', null, false], ['a.pdf', 'attachment', false]]);
  // the forwarded mails of a raw message, each its own bytes (read on its own); a file of the top itself — not taken
  const fw = forwardedParts(bytesOf(message('Fwd', [{ type: 'application/pdf', disposition: 'attachment; filename="top.pdf"', bytes: PDF('top') },
    { type: 'x', raw: `Content-Type: message/rfc822\r\n\r\n${message('one', [{ type: 'application/pdf', disposition: 'attachment; filename="one.pdf"', bytes: PDF('1') }], 'b-1')}` },
    { type: 'x', raw: `Content-Type: message/rfc822\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64lines(Buffer.from(message('two', [{ type: 'application/pdf', disposition: 'attachment; filename="two.pdf"', bytes: PDF('2') }], 'b-2')))}` }])));
  assert.equal(fw.truncated, false);
  assert.deepEqual(fw.parts.map((p) => mimeFiles(p).files.map((f) => f.filename)), [['one.pdf'], ['two.pdf']]);
});
