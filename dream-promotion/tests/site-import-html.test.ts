/**
 * Site import (2.127.0) — the pure readers: the HTML → plain text of the storefront (titles, lists, no script / style / svg,
 * no shortcodes, "{" never a token), the pictures and forms of a page, the home page's details, the platform, and prices with
 * string math (minor units 2 and 0, never a float). Synthetic fixtures only (tests/fixtures/site-import — example-shop.test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { collectImages, decodeEntities, detectForms, escapeTokens, htmlToText, largestOfSrcset, plainLine, shortcodeOnly, stripShortcodes } from '../src/features/site-import/html';
import { cleanEmail, cleanPhone, cleanWhatsapp, homeFacts } from '../src/features/site-import/home';
import { API_BLOCKED, UNSUPPORTED, detectPlatform, siteOrigin } from '../src/features/site-import/detect';
import { decimalToPrice, isSale, lowestPrice, minorToPrice, priceCents } from '../src/features/site-import/money';
import { decodeSegment, hashId, sourcePath } from '../src/features/site-import/types';

const FX = path.join(__dirname, 'fixtures/site-import');
const fx = (p: string) => readFileSync(path.join(FX, p), 'utf8');

test('html → text: titles, lists, paragraphs; script, style, noscript, svg and shortcodes dropped; "{" never a token', () => {
  const t = htmlToText(fx('html/flatsome.html'));
  assert.equal(t, '## כותרת & עוד\n\n### משנה\n\nפסקה ראשונה\nשורה שנייה\n\n- פריט א\n- פריט ב\n\nא ב\n\nמחיר {​price} ₪ בלבד');
  assert.ok(!/color:red|svg|\[row|\[ux_image|n\.jpg/.test(t));
  assert.equal(htmlToText('<script>x</script><p>a</p><iframe>y</iframe><form><label>שם</label></form><p>b</p>'), 'a\n\nb');
  assert.equal(htmlToText('<div>a</div><div>b</div>'), 'a\nb');
  assert.equal(htmlToText('<p>   </p><ul><li> </li></ul>'), '', 'empty list items and titles leave nothing');
  assert.equal(htmlToText('<p>' + 'א'.repeat(50) + '</p><p>' + 'ב'.repeat(50) + '</p>', 60), 'א'.repeat(50), 'cut at a line');
  assert.equal(escapeTokens('{a} {b}'), '{​a} {​b}');
  assert.equal(escapeTokens(escapeTokens('{a}')), '{​a}', 'escaping twice is escaping once');
  assert.equal(stripShortcodes('a [vc_row css=".x"]b[/vc_row] [not a shortcode'), 'a  b  [not a shortcode');
  assert.equal(decodeEntities('&amp;&lt;&#8362;&#x5D0;&bogus;&#0;'), '&<₪א&bogus;');
  assert.equal(plainLine('<b>סבון</b> &#8211; 100 גרם\n', 80), 'סבון – 100 גרם');
  assert.equal(plainLine('x'.repeat(100), 80).length, 80);
});

test('the pictures of a page: src, srcset (largest), data-src (lazy), [ux_image id] — each once, absolute', () => {
  const html = '<img src="data:image/gif;base64,AA" data-src="/a.jpg"><img srcset="/b-300.jpg 300w, /b-1200.jpg 1200w" src="/b-300.jpg">'
    + '<img src="https://cdn.test/c.png"><img src="/a.jpg"><img src="/lazy-placeholder.gif"><img src="/icon.svg">[ux_image id="12"][ux_image id=12][ux_image id="13"]'
    + '<script>var s = "<img src=/x.jpg>";</script>';
  const r = collectImages(html, 'https://shop.example-shop.test/about/');
  assert.deepEqual(r.urls, ['https://shop.example-shop.test/a.jpg', 'https://shop.example-shop.test/b-1200.jpg', 'https://cdn.test/c.png']);
  assert.deepEqual(r.mediaIds, ['12', '13']);
  assert.equal(largestOfSrcset('a.jpg 1x, b.jpg 2x'), 'b.jpg');
});

test('forms are found (reported, never imported); a page of shortcodes only', () => {
  assert.deepEqual(detectForms(fx('html/forms.html')), ['Contact Form 7', 'WPForms', 'Gravity Forms', 'Elementor', 'Ninja Forms']);
  assert.deepEqual(detectForms('<form id="ContactForm" action="/contact"><input type="hidden" name="form_type" value="contact"></form>'), ['טופס יצירת קשר של Shopify']);
  assert.deepEqual(detectForms('<p>שלום</p>'), []);
  assert.equal(shortcodeOnly('[gallery ids="1,2"]'), true);
  assert.equal(shortcodeOnly('[gallery ids="1,2"]'), true, 'twice in a row (a global regex must not keep its place)');
  assert.equal(shortcodeOnly('[row]<p>טקסט</p>[/row]'), false);
  assert.equal(shortcodeOnly('<p>טקסט</p>'), false);
});

test('the home page: logo, colours, phone, WhatsApp, email, socials (no share links)', () => {
  const w = homeFacts(fx('woo/home.html'), 'https://woo.example-shop.test/');
  assert.equal(w.logo, 'https://woo.example-shop.test/wp-content/uploads/2026/05/logo.png');
  assert.deepEqual(w.colors, { primary: '#2d6a4f', accent: '#b7791f' });
  assert.equal(w.phone, '03-555-0100');
  assert.equal(w.whatsapp, '972505550100');
  assert.equal(w.email, 'hello@example-shop.test');
  assert.deepEqual(w.socials, ['https://www.facebook.com/exampleshop', 'https://www.instagram.com/exampleshop']);
  const s = homeFacts(fx('shopify/home.html'), 'https://shopify.example-shop.test/');
  assert.equal(s.logo, 'https://cdn.shopify.example-shop.test/s/files/1/0001/files/logo.png?v=1&width=600');
  assert.equal(s.whatsapp, '972525550199');
  assert.equal(s.email, 'shop@example-shop.test');
  assert.deepEqual(s.colors, { primary: '', accent: '' });
  assert.deepEqual(s.socials, ['https://www.tiktok.com/@exampleshop']);
  assert.equal(cleanPhone('tel:+972-3-555-0100'), '+972-3-555-0100');
  assert.equal(cleanPhone('tel:12'), '');
  assert.equal(cleanWhatsapp('050-555-0100'), '972505550100');
  assert.equal(cleanWhatsapp('12'), '');
  assert.equal(cleanEmail('mailto:Info%40Example-Shop.test?subject=x'), 'info@example-shop.test');
  assert.equal(cleanEmail('mailto:nope'), '');
});

test('the site address → its origin; only https, a name (never an IP or an internal name), port 443', () => {
  assert.deepEqual(siteOrigin('Shop.Example-Shop.test/product/x?y=1'), { ok: true, origin: 'https://shop.example-shop.test' });
  assert.deepEqual(siteOrigin('http://shop.example-shop.test'), { ok: true, origin: 'https://shop.example-shop.test' });
  assert.deepEqual(siteOrigin('‏https://shop.example-shop.test/‎'), { ok: true, origin: 'https://shop.example-shop.test' });
  assert.equal(siteOrigin('https://חנות.example-shop.test').ok, true, 'an IDN becomes punycode');
  for (const bad of ['', 'ftp://a.example-shop.test', 'https://user:pw@shop.example-shop.test', 'https://shop.example-shop.test:8443', 'https://127.0.0.1',
    'https://[::1]', 'https://localhost', 'https://printer.local', 'https://db.internal', 'https://a', 'javascript:alert(1)']) {
    assert.equal(siteOrigin(bad).ok, false, bad);
  }
});

test('the platform: WooCommerce Store API, Shopify meta / products JSON; a closed API, anything else', () => {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json; charset=UTF-8', body });
  const none = { status: 404, contentType: 'text/html', body: null };
  assert.deepEqual(detectPlatform({ woo: json([]), shopifyMeta: none, shopifyProducts: none, homeHtml: '' }), { ok: true, platform: 'woocommerce' });
  assert.deepEqual(detectPlatform({ woo: none, shopifyMeta: json({ myshopify_domain: 'x.myshopify.com' }), shopifyProducts: none, homeHtml: '' }), { ok: true, platform: 'shopify' });
  assert.deepEqual(detectPlatform({ woo: none, shopifyMeta: none, shopifyProducts: json({ products: [] }), homeHtml: '' }), { ok: true, platform: 'shopify' });
  const blocked = detectPlatform({ woo: { status: 200, contentType: 'text/html', body: '<html>' }, shopifyMeta: none, shopifyProducts: none, homeHtml: fx('woo/home.html') });
  assert.equal(blocked.ok, false);
  assert.ok(!blocked.ok && blocked.error.startsWith(API_BLOCKED) && blocked.error.includes('WooCommerce'));
  assert.deepEqual(detectPlatform({ woo: none, shopifyMeta: none, shopifyProducts: none, homeHtml: '<html>Wix</html>' }), { ok: false, error: UNSUPPORTED });
});

test('prices: string math — minor units 2 and 0, never a float, never more than 2 decimals', () => {
  assert.equal(minorToPrice('12990', 2), '129.90');
  assert.equal(minorToPrice('5', 2), '0.05');
  assert.equal(minorToPrice('0', 2), '0');
  assert.equal(minorToPrice('130', 0), '130');
  assert.equal(minorToPrice('1500', 3), '1.50');
  assert.equal(minorToPrice('1505', 3), null, '3 decimals: not representable — null, never rounded');
  assert.equal(minorToPrice('12.5', 2), null);
  assert.equal(minorToPrice('-100', 2), null);
  assert.equal(minorToPrice('', 2), null);
  assert.equal(minorToPrice('99999999999999999999', 2), null);
  assert.equal(minorToPrice(1999, 2), '19.99');
  assert.equal(decimalToPrice('129.90'), '129.90');
  assert.equal(decimalToPrice('129.9'), '129.90');
  assert.equal(decimalToPrice('130.00'), '130');
  assert.equal(decimalToPrice('0.10'), '0.10');
  assert.equal(decimalToPrice('129.999'), null);
  assert.equal(decimalToPrice('1,299.00'), null);
  assert.equal(decimalToPrice(null), null);
  // 0.1 + 0.2 never shows: cents as BigInt
  assert.equal(priceCents('0.1') + priceCents('0.2'), 30n);
  assert.equal(lowestPrice(['99', null, '89.90', '90']), '89.90');
  assert.equal(isSale('29.90', '39.90'), true);
  assert.equal(isSale('39.90', '39.90'), false);
});

test('paths and ids: decoded Hebrew segments, no trailing slash, the same origin only', () => {
  assert.equal(decodeSegment('%D7%A1%D7%91%D7%95%D7%9F'), 'סבון');
  assert.equal(decodeSegment('%E0%A4%A'), '%e0%a4%a', 'a broken escape stays as it is');
  assert.equal(sourcePath('https://shop.example-shop.test/product/%d7%a1%d7%91%d7%95%d7%9f/', 'https://shop.example-shop.test'), '/product/סבון');
  assert.equal(sourcePath('https://other.test/product/x/', 'https://shop.example-shop.test'), null);
  assert.equal(sourcePath('https://shop.example-shop.test/', 'https://shop.example-shop.test'), null);
  assert.equal(hashId('a'), hashId('a'));
  assert.notEqual(hashId('a'), hashId('b'));
  assert.match(hashId('x'), /^[0-9a-f]{8}$/);
});
