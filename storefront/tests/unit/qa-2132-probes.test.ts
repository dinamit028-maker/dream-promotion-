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
  const html = renderToStaticMarkup(h(StickyCta, { to: { number: '050-1234567', country: 'IL' }, store: 's', text: t.ctaText, path: '/' }));
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /&lt;img src=x/);
});

test('the message for a Hebrew title (with quotes, & and #) is percent-encoded, one parameter, and decodes back', () => {
  const title = 'גבות "פרימיום" & הצללה #1';
  const href = whatsappHref({ number: '+972501234567', country: 'IL' }, pageMessage(title))!;
  assert.match(href, /^https:\/\/wa\.me\/972501234567\?text=[A-Za-z0-9%._~-]+$/);
  assert.equal(decodeURIComponent(href.split('text=')[1]), `היי, אשמח לפרטים על ${title}`);
  assert.equal(href.split('?').length, 2);
});

test('no WhatsApp number (empty, letters, too short): no bar', () => {
  for (const number of ['', '   ', 'abc', '12']) {
    assert.equal(renderToStaticMarkup(h(StickyCta, { to: { number, country: 'IL' }, store: 's', text: 't', path: '/' })), '', JSON.stringify(number));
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

test('2.132: an Israeli local WhatsApp number gets the country code — in a store of Israel, or with no country set', () => {
  for (const country of ['IL', 'il', '', ' IL ']) {
    assert.ok(whatsappHref({ number: '050-1234567', country }, 'x')!.startsWith('https://wa.me/972501234567?'), country);
    assert.ok(whatsappHref({ number: '03-1234567', country }, 'x')!.startsWith('https://wa.me/97231234567?'), country);
  }
  assert.ok(whatsappHref({ number: '+972 50-123-4567', country: 'IL' }, 'x')!.startsWith('https://wa.me/972501234567?'));
  assert.ok(whatsappHref({ number: '+1 347-597-2904', country: 'IL' }, 'x')!.startsWith('https://wa.me/13475972904?'));
});

test('2.132: a store of another country — its local numbers are never made Israeli', () => {
  // a UK store's 07… number: not 9727…; it is sent as typed (WhatsApp says if it is wrong) — never to someone in Israel
  assert.ok(whatsappHref({ number: '07700 900123', country: 'GB' }, 'x')!.startsWith('https://wa.me/07700900123?'));
  assert.ok(!whatsappHref({ number: '050-1234567', country: 'US' }, 'x')!.includes('972'));
  // full international numbers work in any store
  assert.ok(whatsappHref({ number: '+44 7700 900123', country: 'GB' }, 'x')!.startsWith('https://wa.me/447700900123?'));
  assert.ok(whatsappHref({ number: '+972 50-123-4567', country: 'US' }, 'x')!.startsWith('https://wa.me/972501234567?'));
});

test('2.132.1: a redirect target becomes an ASCII Location (Hebrew encoded once, an encoded one kept)', async () => {
  const { locationOf } = await import('../../src/lib/site');
  assert.equal(locationOf('/pages/לייזר'), '/pages/%D7%9C%D7%99%D7%99%D7%96%D7%A8');
  assert.equal(locationOf('/pages/%D7%9C%D7%99%D7%99%D7%96%D7%A8'), '/pages/%D7%9C%D7%99%D7%99%D7%96%D7%A8');
  assert.equal(locationOf('/products/tote-bag?x=1'), '/products/tote-bag?x=1');
  assert.equal(locationOf('/bad%zz'), '/bad%25zz');
  assert.match(locationOf('/pages/אודות'), /^[\x21-\x7e]+$/);
});
