/**
 * QA 2.129 — hostile page text through the real RichText render (react-dom/server): nothing harmful reaches the HTML.
 * A foreign picture host, javascript: links, <script> text, a block inside a block, a second form, a form inside cards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichText } from '../../src/components/RichText';

const BASE = 'https://media.example.test/storage/v1/object/public/store-media/';
const PIC = `${BASE}11111111-2222-4333-8444-555555555555/store/66666666-7777-4888-9999-000000000000/800.webp`;
const store: any = { name: 'חנות <דמו>', contact: { whatsapp: '050-0000001' } };
const render = (text: string, ctx: any = { store, published: null }) => {
  process.env.STORE_MEDIA_BASE = BASE;
  try { return renderToStaticMarkup(h(RichText, { text, rich: true, title: 'לייזר', ctx })); } finally { delete process.env.STORE_MEDIA_BASE; }
};

test('hostile page: foreign image, javascript: link, <script>, onerror — escaped text, no img/a/script from them', () => {
  const html = render([
    '![x](https://evil.example/a.webp)', '',
    '[x](javascript:alert(1))', '',
    '<script>alert(1)</script> <img src=x onerror=alert(1)>', '',
    `![ok](${PIC})`,
  ].join('\n'));
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<img[^>]*onerror/i);
  assert.doesNotMatch(html, /evil\.example"|src="https:\/\/evil/);
  assert.doesNotMatch(html, /href="javascript/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'the tag is shown as text');
  assert.equal((html.match(/<img /g) ?? []).length, 1, 'only our own picture');
  assert.equal((html.match(/<a /g) ?? []).length, 0);
});

test('nested :::cards inside :::cards renders no cards (text only); no script, no HTML', () => {
  const html = render(':::cards\n### א\n:::cards\n### ב <script>x</script>\n:::\n### ג\n:::');
  assert.doesNotMatch(html, /rt-cards/);
  assert.doesNotMatch(html, /<script/i);
  assert.match(html, /&lt;script&gt;/);
});

test(':::form twice → exactly one form; a form inside cards renders none', () => {
  const two = render(':::form לייזר\n\n:::form קורס');
  assert.equal((two.match(/class="rt-form"/g) ?? []).length, 1);
  assert.match(two, /בנושא: לייזר/);
  assert.doesNotMatch(two, /קורס/, 'the second subject is dropped');
  const inside = render(':::cards\n### א\n:::form\n:::');
  assert.doesNotMatch(inside, /rt-form/);
  assert.doesNotMatch(inside, /rt-cards/);
  assert.equal((render(':::form').match(/rt-form-title/g) ?? []).length, 1);
});

test('subject and store name are escaped in the form block', () => {
  const html = render(':::form <b>x</b>"onmouseover="y');
  assert.doesNotMatch(html, /<b>x/);
  assert.doesNotMatch(html, /onmouseover="y/);
});
