/**
 * 2.132 QA probes — text typed into the new blocks is rendered as text; the bar's words, a malformed fact, the message's encoding.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveTheme } from '../../src/lib/theme';
import { factOf, parseRich } from '../../src/lib/rich-text';
import { pageMessage, whatsappHref } from '../../src/lib/format';
import { StickyCta } from '../../src/components/StickyCta';

const EVIL = '<img src=x onerror=alert(1)><script>alert(1)</script>"\'';

test('the bar\'s words are text: markup in stickyCtaText is escaped in the page', () => {
  const t = resolveTheme('kit', { chrome: { stickyCta: 'whatsapp', stickyCtaText: EVIL } });
  const html = renderToStaticMarkup(h(StickyCta, { number: '050-1234567', store: 's', text: t.ctaText, home: true }));
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img src=x/);
});

test('the message for a Hebrew title (with quotes, & and #) is percent-encoded, one parameter, and decodes back', () => {
  const title = 'גבות "פרימיום" & הצללה #1';
  const href = whatsappHref('+972501234567', pageMessage(title))!;
  assert.match(href, /^https:\/\/wa\.me\/972501234567\?text=[A-Za-z0-9%._~-]+$/);
  assert.equal(decodeURIComponent(href.split('text=')[1]), `היי, אשמח לפרטים על ${title}`);
  assert.equal(href.split('?').length, 2);
});

test('no WhatsApp number (empty, letters, too short): no bar', () => {
  for (const number of ['', '   ', 'abc', '12']) {
    assert.equal(renderToStaticMarkup(h(StickyCta, { number, store: 's', text: 't', home: true })), '', JSON.stringify(number));
  }
});

test(':::facts — malformed lines never become a fact, markup is kept as text', () => {
  const BASE = 'https://media.example.test/x/';
  assert.equal(factOf(''), null);
  assert.equal(factOf('בלי קו'), null);
  // a side missing (factOf alone keeps the empty side — the block drops the whole line)
  const half = parseRich(':::facts\n| ערך\nכותרת |\n|\n||\nטוב | כן\n:::', { mediaBase: BASE, rich: true, title: 't' });
  assert.deepEqual(half, [{ t: 'facts', facts: [{ label: 'טוב', value: 'כן' }] }]);
  const n = parseRich(`:::facts\nבלי קו\n| בלי כותרת\n${EVIL} | ${EVIL}\n:::`, { mediaBase: BASE, rich: true, title: 't' });
  const facts = n.find((x) => x.t === 'facts') as { facts: { label: string; value: string }[] };
  assert.equal(facts.facts.length, 1);
  assert.equal(facts.facts[0].label, EVIL.slice(0, 40), 'the label is cut at 40, as text');
});

test('2.132: an Israeli local WhatsApp number gets the country code', () => {
  assert.ok(whatsappHref('050-1234567', 'x')!.startsWith('https://wa.me/972501234567?'));
  assert.ok(whatsappHref('03-1234567', 'x')!.startsWith('https://wa.me/97231234567?'));
  assert.ok(whatsappHref('+972 50-123-4567', 'x')!.startsWith('https://wa.me/972501234567?'));
  assert.ok(whatsappHref('+1 347-597-2904', 'x')!.startsWith('https://wa.me/13475972904?'));
});
