import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mimeFiles } from '../src/lib/server/mail-mime';
import { linksOfBodies } from '../src/lib/server/mail-invoices';
import { cleanHeaderText, linkOrigin, senderDomain, senderLabel, toMailLink } from '../src/features/mail-invoices/mail-invoices';

// 2.167.0 — the link rows say which forwarded mail they came from (sender + subject), synthetic data only
const inner = [
  'From: "ספק לדוגמה בע\\"מ" <billing@supplier.example>',
  'Subject: =?UTF-8?B?' + Buffer.from('חשבונית מס קבלה - ספק לדוגמה').toString('base64') + '?=',
  'Content-Type: text/html; charset=utf-8', '',
  '<p>שלום</p><a href="https://docs.unknown-vendor.example/d/1">לחץ לצפייה במסמך</a>', '',
].join('\r\n');
const outer = [
  'From: owner@gmail.example', 'Subject: ', 'Content-Type: multipart/mixed; boundary="B1"', '',
  '--B1', 'Content-Type: text/plain; charset=utf-8', '', 'forwarded', '',
  '--B1', 'Content-Type: message/rfc822', 'Content-Disposition: attachment; filename="x.eml"', '', inner,
  '--B1--', '',
].join('\r\n');

test('mimeFiles: each forwarded mail\'s subject (decoded), beside its sender', () => {
  const r = mimeFiles(Buffer.from(outer));
  assert.equal(r.subjects[0], '');
  assert.equal(r.subjects[1], 'חשבונית מס קבלה - ספק לדוגמה');
  assert.match(r.froms[1], /billing@supplier\.example/);
});

test('linksOfBodies: a link carries its forwarded mail\'s sender and subject; none known — no origin', () => {
  const r = mimeFiles(Buffer.from(outer));
  const v = linksOfBodies(r.bodies, r.froms, r.subjects);
  assert.equal(v.length, 1);
  assert.equal(v[0].status, 'review');
  assert.equal(v[0].origin?.subject, 'חשבונית מס קבלה - ספק לדוגמה');
  assert.match(v[0].origin?.from ?? '', /supplier\.example/);
  const bare = linksOfBodies([{ message: 0, html: true, text: '<a href="https://docs.unknown-vendor.example/d/2">לחץ לצפייה במסמך</a>' }], {}, {});
  assert.equal(bare.length, 1);
  assert.equal(bare[0].origin, undefined);
  // the old call (no subjects) still works
  assert.equal(linksOfBodies(r.bodies, r.froms).length, 1);
});

test('senderLabel: the name of "Name <a@b>", else the address; control characters out; cut', () => {
  assert.equal(senderLabel('"אף סי סחר בע\\"מ" <noreply@vendor.example>'), 'אף סי סחר בע"מ');
  assert.equal(senderLabel('\u202eEvil\u200f Ltd <a@b.example>'), 'Evil Ltd');
  assert.equal(senderLabel('Vendor Ltd <a@b.example>'), 'Vendor Ltd');
  assert.equal(senderLabel('<a@b.example>'), 'a@b.example');
  assert.equal(senderLabel('a@b.example'), 'a@b.example');
  assert.equal(senderLabel(''), '');
  assert.equal(senderLabel(null), '');
  assert.equal(senderLabel('A\u0000B <x@y.example>'), 'A B');
  assert.equal(senderLabel('x'.repeat(500)).length, 120);
});

test('linkOrigin: the forwarded mail\'s subject and sender when known; else the mail\'s own subject (as before)', () => {
  const l = toMailLink({ id: '1', origin_from: 'Vendor <a@b.example>', origin_subject: 'חשבונית 5' });
  assert.deepEqual(linkOrigin(l, ''), { sender: 'Vendor · b.example', subject: 'חשבונית 5' });
  // a display name is the sender's word — its address's domain beside it
  assert.equal(linkOrigin(toMailLink({ id: '9', origin_from: '"בזק" <x@evil.example>' }), '').sender, 'בזק · evil.example');
  assert.equal(senderDomain('no address'), '');
  assert.equal(cleanHeaderText('a\u200bb\ufeffc'), 'a b c');
  const old = toMailLink({ id: '2' });
  assert.equal(old.originFrom, ''); assert.equal(old.originSubject, '');
  assert.deepEqual(linkOrigin(old, 'נושא המייל'), { sender: '', subject: 'נושא המייל' });
  assert.deepEqual(linkOrigin(old, ''), { sender: '', subject: '' });
  // a sender without a subject: never the outer mail's subject under another sender's name
  assert.deepEqual(linkOrigin(toMailLink({ id: '3', origin_from: 'a@b.example', origin_subject: '' }), 'Fwd'), { sender: 'a@b.example', subject: '' });
});

test('raw UTF-8 headers (not RFC 2047) of a forwarded mail are read as UTF-8 — never as latin1 gibberish', () => {
  const raw = Buffer.concat([Buffer.from('From: owner@gmail.example\r\nSubject: \r\nContent-Type: multipart/mixed; boundary="B2"\r\n\r\n--B2\r\nContent-Type: message/rfc822\r\n\r\n'),
    Buffer.from('From: "ספקית דמו" <a@b.example>\r\nSubject: קבלה 000456\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nhi\r\n', 'utf8'),
    Buffer.from('--B2--\r\n')]);
  const r = mimeFiles(new Uint8Array(raw));
  assert.equal(r.subjects[1], 'קבלה 000456');
  assert.match(r.froms[1], /ספקית דמו/);
  assert.equal(senderLabel(r.froms[1]), 'ספקית דמו');
});
