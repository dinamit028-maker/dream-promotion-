import test from 'node:test';
import assert from 'node:assert/strict';
import { fbqStub, isGa4Id, isPixelId, linkEvent, stopTracking, track } from '../../src/lib/track';
import { buildCsp } from '../../src/lib/csp';
import { heClient } from '../../src/lib/i18n/dict/he.client';

test('2.141: the measured links — WhatsApp and phone only', () => {
  assert.equal(linkEvent('tel:+972509106969'), 'phone_click');
  assert.equal(linkEvent('https://wa.me/972509106969?text=x'), 'whatsapp_click');
  assert.equal(linkEvent('https://api.whatsapp.com/send?phone=1'), 'whatsapp_click');
  assert.equal(linkEvent('https://evil.test/wa.me/1'), null);
  assert.equal(linkEvent('/pages/a'), null);
  assert.equal(linkEvent(null), null);
});

test('2.141: ids — a Pixel is 10–20 digits, GA4 is G-…', () => {
  assert.ok(isPixelId('1234567890123456'));
  assert.ok(!isPixelId('12345'));
  assert.ok(!isPixelId('123456789012345"><script>'));
  assert.ok(!isPixelId(''));
  assert.ok(isGa4Id('G-ABC123XY'));
  assert.ok(!isGa4Id('UA-1234-1'));
});

test('2.141: track sends nothing before consent; after it, the action and the page only (no personal details)', () => {
  const calls: unknown[][] = [];
  const g = globalThis as unknown as { window?: unknown; location?: unknown };
  g.location = { pathname: '/pages/a' };
  g.window = {};
  track('generate_lead', { form: 'contact' });          // no tool loaded: nothing to call, no error
  g.window = { gtag: (...a: unknown[]) => calls.push(['ga', ...a]), fbq: (...a: unknown[]) => calls.push(['fb', ...a]) };
  track('generate_lead', { form: 'contact' });
  track('whatsapp_click');
  assert.deepEqual(calls, [
    ['ga', 'event', 'generate_lead', { page_path: '/pages/a', form: 'contact' }],
    ['fb', 'track', 'Lead', { content_name: '/pages/a', content_category: 'contact' }],
    ['ga', 'event', 'whatsapp_click', { page_path: '/pages/a' }],
    ['fb', 'track', 'Contact', { content_name: '/pages/a' }],
  ]);
  delete g.window; delete g.location;
});

test('2.141: the CSP lets the Pixel talk to Meta; the consent text names the tools', () => {
  assert.match(buildCsp('n'), /connect-src [^;]*https:\/\/www\.facebook\.com/);
  assert.match(heClient.cookies.text('Google Analytics' + heClient.cookies.and + 'Meta Pixel'), /Meta Pixel/);
});

test('2.141: the Pixel stub queues until Meta\'s script arrives, then every call goes to it (Contact / Lead are not lost)', () => {
  const n = fbqStub();
  n('init', '1234567890');
  assert.equal(n.queue.length, 1);
  assert.deepEqual(Array.from(n.queue[0] as ArrayLike<unknown>), ['init', '1234567890']);
  const got: unknown[][] = [];
  n.callMethod = (...a: unknown[]) => { got.push(a); };   // what fbevents.js does when it loads
  n('track', 'Lead', { content_name: '/x' });
  assert.deepEqual(got, [['track', 'Lead', { content_name: '/x' }]]);
  assert.equal(n.queue.length, 1, 'nothing more into the old queue');
});

test('2.141: "דחייה" after a "yes" — the tools are told, and nothing more is sent', () => {
  const calls: unknown[][] = [];
  const g = globalThis as unknown as { window?: unknown; location?: unknown };
  g.location = { pathname: '/' };
  g.window = { gtag: (...a: unknown[]) => calls.push(['ga', ...a]), fbq: (...a: unknown[]) => calls.push(['fb', ...a]) };
  stopTracking();
  track('phone_click');
  assert.deepEqual(calls, [['ga', 'consent', 'update', { analytics_storage: 'denied', ad_storage: 'denied' }], ['fb', 'consent', 'revoke']]);
  delete g.window; delete g.location;
});
