/**
 * 2.126: what every store shows the same way — the tab's title without the store's name twice, a shared link's picture, a
 * quote product for search engines, a currency that is not the shekel, the business's details as tokens in a page, the
 * policy's own "עודכן", and a section's button to a page shoppers cannot open.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultOgImage, homeTitle, og, pageTitle, productJsonLd, quoteOffer, storeIcon } from '../../src/lib/seo';
import { dirOf, fillTokens, hasUpdatedLine, isolate } from '../../src/lib/content';
import { linkOpen, publishedOf } from '../../src/lib/links';
import { money, quoteTierRows } from '../../src/lib/format';
import type { Product, Store } from '../../src/lib/types';

/** a token's value, isolated (2.126.1): Hebrew → RLI … PDI, anything else → LRI … PDI */
const I = (v: string) => `${/[\u0590-\u05FF]/.test(v) ? '\u2067' : '\u2066'}${v}\u2069`;

test('a page\'s title: the store\'s name at its end is dropped (the layout adds it) — any separator, case, spaces', () => {
  for (const t of ['איך מזמינים | Follow Me', 'איך מזמינים - Follow Me', 'איך מזמינים – follow me', 'איך מזמינים — FOLLOW  ME',
    'איך מזמינים|Follow Me', 'איך מזמינים | FollowMe', 'איך מזמינים | Follow Me | Follow Me']) {
    assert.equal(pageTitle(t, 'Follow Me'), 'איך מזמינים', t);
  }
  assert.equal(pageTitle('A - B | Follow Me', 'Follow Me'), 'A - B', 'only the name at the end');
  assert.equal(pageTitle('Shop | Follow-Me', 'Follow-Me'), 'Shop', 'a name with a hyphen');
  assert.equal(pageTitle('I Follow Me', 'Follow Me'), 'I Follow Me', 'no separator: the words stay');
  assert.equal(pageTitle('משלוחים', 'Follow Me'), 'משלוחים');
  assert.deepEqual(pageTitle('Follow Me', 'Follow Me'), { absolute: 'Follow Me' }, 'only the name: the name once');
  assert.deepEqual(pageTitle(' | follow me', 'Follow Me'), { absolute: 'Follow Me' });
  assert.equal(pageTitle('שקיות (מבצע) | שקיות+', 'שקיות+'), 'שקיות (מבצע)', 'a name with signs a pattern would read');
});

const store: Store = {
  id: 's', status: 'published', name: 'חנות', lang: 'he', logo_url: 'https://cdn.test/logo.png', primary_domain: 'shop.test', template: 'kit',
  currency: 'ILS', country: 'IL', description: '', ga4_id: '', gsc_code: '', show_stock_count: false, theme: { version: 1, settings: {} },
  contact: { phone: '050-1234567', whatsapp: '972501234567', email: 'hello@shop.test', address: 'הרצל 1, תל אביב' },
  legal: { name: 'חנות בע״מ', number: '515555555', number_kind: 'company', address: 'הרצל 1\nתל אביב' },
  menus: { main: [], footer: [] }, policies: [{ policy: 'returns', title: 'החזרות' }], collections: [{ slug: 'שקיות', title: 'שקיות', image_url: '' }],
  can_buy: false,
};
const site = { origin: 'https://shop.test', store } as unknown as Parameters<typeof og>[0];

test('a shared link\'s picture: the page\'s own, else the store\'s logo (never an address that is not https)', () => {
  assert.deepEqual(og(site, { url: '/pages/a', title: 'א' }).images, ['https://cdn.test/logo.png']);
  assert.deepEqual(og(site, { url: '/products/a', image: 'https://cdn.test/p.webp' }).images, ['https://cdn.test/p.webp'], 'a product: its picture');
  assert.equal(og({ ...site, store: { ...store, logo_url: '' } } as typeof site, { url: '/' }).images, undefined);
  assert.equal(defaultOgImage({ ...store, logo_url: 'javascript:alert(1)' }), null);
});

const product: Product = {
  id: 'p', slug: 'bag-001', name: 'שקית', kind: 'product', description: '', seo_title: '', seo_description: '', price: 0, price_max: 0,
  compare_at: null, in_stock: false, stock: null, sku: 'bag-001', barcode: '', tags: [], manufacturer: '', country_of_origin: '', updated_at: '',
  images: [], options: [], variants: [], fields: [], collection: null, related: [], can_buy: false,
};

test('a product sold by a quote: an AggregateOffer from its "from" price, in its own currency — none without one', () => {
  const ld = productJsonLd(site as never, { ...product, quote: { from: 3.5, currency: 'USD', min: 100 } }) as { offers: Record<string, unknown> };
  assert.deepEqual(ld.offers, {
    '@type': 'AggregateOffer', url: 'https://shop.test/products/bag-001', lowPrice: 3.5, priceCurrency: 'USD',
    availability: 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition',
  });
  assert.equal(quoteOffer({ from: 12, currency: '', min: null }, 'ILS', 'u')?.priceCurrency, 'ILS', 'no currency of its own: the store\'s');
  assert.equal(quoteOffer({ from: null, currency: 'USD', min: null }, 'ILS', 'u'), undefined);
  assert.equal(quoteOffer({ from: 0, currency: 'USD', min: null }, 'ILS', 'u'), undefined);
  const plain = productJsonLd(site as never, { ...product, price: 10, in_stock: true }) as { offers: Record<string, unknown> };
  assert.equal(plain.offers['@type'], 'Offer', 'sold as before: an Offer at its price'); assert.equal(plain.offers.price, 10);
});

test('a price in another currency says its code; the shekel does not', () => {
  assert.match(money(5.5, 'USD'), /5\.50/); assert.match(money(5.5, 'USD'), / USD$/);
  assert.match(money(5.5, 'USD', 'en'), /^\$5\.50 USD$/);
  assert.match(money(7, 'EUR'), / EUR$/);
  assert.doesNotMatch(money(12, 'ILS'), /ILS/); assert.match(money(12, 'ILS'), /₪/);
  assert.doesNotMatch(money(12), /ILS/);
  assert.equal(money(5, 'CAD').match(/CAD/g)?.length, 1, 'never twice');
});

test('the business\'s details as tokens: from the settings, one line each, unknown braces stay', () => {
  const body = 'כתבו ל-{email} או התקשרו {phone}.\nוואטסאפ: {whatsapp}\n{address}\n{legal_name}, {legal_address}\n{price} {EMAIL}';
  assert.equal(fillTokens(body, store), `כתבו ל-${I('hello@shop.test')} או התקשרו ${I('050-1234567')}.\nוואטסאפ: ${I('972501234567')}\n${I('הרצל 1, תל אביב')}\n${I('חנות בע״מ')}, ${I('הרצל 1 תל אביב')}\n{price} {EMAIL}`);
  assert.equal(fillTokens('מייל: {email}', { ...store, contact: { ...store.contact, email: '' } }), 'מייל: ', 'empty in the settings: nothing, never "{email}" and no marks');
  // a value can never start a heading or a list of the text (RichText): it is one line
  assert.equal(fillTokens('{address}', { ...store, contact: { ...store.contact, address: 'א\n## כותרת\n- שורה' } }), I('א ## כותרת - שורה'));
  assert.equal(fillTokens('<b>{email}</b>', { ...store, contact: { ...store.contact, email: '<script>x</script>' } }), `<b>${I('<script>x</script>')}</b>`,
    'text only — RichText renders it as text (React escapes it), never as markup');
  assert.equal(fillTokens('', store), '');
});

test('2.126.1: each value is its own direction run — Latin LTR, Hebrew (also mixed) RTL', () => {
  const us = { contact: { phone: '+1 347-597-2904', whatsapp: '', email: 'info@shop.test', address: '221 Rutgers St, Maplewood, NJ 07040, USA' }, legal: { name: 'Good Luck Forever Inc.', address: '221 Rutgers St, Maplewood, NJ 07040' } };
  const L = '\u2066', R = '\u2067', P = '\u2069';
  assert.equal(fillTokens('כתובת: {address}.', us), `כתובת: ${L}221 Rutgers St, Maplewood, NJ 07040, USA${P}.`, 'the number stays at the start of its address');
  assert.equal(fillTokens('טלפון: {phone}', us), `טלפון: ${L}+1 347-597-2904${P}`, 'the "+" first');
  assert.equal(fillTokens('{legal_name} · {legal_address}', us), `${L}Good Luck Forever Inc.${P} · ${L}221 Rutgers St, Maplewood, NJ 07040${P}`);
  assert.equal(fillTokens('{address}', store), `${R}הרצל 1, תל אביב${P}`, 'a Hebrew address reads right-to-left');
  assert.equal(fillTokens('{legal_name}', { ...us, legal: { ...us.legal, name: 'ZARA ישראל בע״מ' } }), `${R}ZARA ישראל בע״מ${P}`, 'mixed, Latin first: still RTL');
  assert.equal(fillTokens('{phone}', { ...us, contact: { ...us.contact, phone: '03-5551234 שלוחה 2' } }), `${R}03-5551234 שלוחה 2${P}`, 'a phone with Hebrew text: RTL');
  // the value's own marks are dropped, then it is wrapped once (never twice, never a stray PDI)
  for (const mark of [L, R, '\u2068']) {
    assert.equal(fillTokens('{phone}', { ...us, contact: { ...us.contact, phone: `${mark}+1 347${P}` } }), `${L}+1 347${P}`);
  }
  assert.equal(isolate(`+1${P} ext 5`), `${L}+1 ext 5${P}`, 'a stray PDI inside the value is dropped');
  assert.equal(isolate(''), '', 'empty: nothing');
  assert.equal(fillTokens('{whatsapp}', us), '', 'empty in the settings: no marks either');
  assert.equal(dirOf('221 Rutgers St'), 'ltr');
  assert.equal(dirOf('הרצל 10'), 'rtl');
});

test('a policy that says when it was updated itself: no automatic "עודכן" line', () => {
  assert.equal(hasUpdatedLine('עודכן: 1.12.2026\n\n## החזרות'), true);
  assert.equal(hasUpdatedLine('## החזרות\n\nעודכן לאחרונה ב-1.12.2026'), true);
  assert.equal(hasUpdatedLine('**עודכן:** 1.12.2026'), true);
  assert.equal(hasUpdatedLine('## עודכן בדצמבר'), true);
  assert.equal(hasUpdatedLine('  - עודכן: היום'), true);
  assert.equal(hasUpdatedLine('המדיניות עודכנה'), false, 'only a line that starts with it');
  assert.equal(hasUpdatedLine('הטקסט עודכן ב-1.12'), false);
  assert.equal(hasUpdatedLine('עודכנו המחירים לשנת 2027'), false, 'the whole word only');
  assert.equal(hasUpdatedLine('- עודכנה רשימת המוצרים'), false);
  assert.equal(hasUpdatedLine(''), false);
});

test('a section\'s button to a page shoppers cannot open is not shown; the owner\'s preview shows every one', () => {
  const pub = publishedOf(store, { pages: [{ kind: 'page', slug: 'about', policy: null, updated_at: '' }, { kind: 'page', slug: 'מי-אנחנו', policy: null, updated_at: '' }] });
  assert.equal(linkOpen('/pages/how-to-order', pub), false, 'the kit\'s "איך מזמינים" before the business published it');
  assert.equal(linkOpen('/pages/about', pub), true);
  assert.equal(linkOpen('/pages/about#team', pub), true);
  assert.equal(linkOpen(`/pages/${encodeURIComponent('מי-אנחנו')}`, pub), true, 'an encoded Hebrew slug');
  assert.equal(linkOpen('/policies/returns', pub), true); assert.equal(linkOpen('/policies/privacy', pub), false);
  assert.equal(linkOpen('/policies/accessibility', pub), true, 'on every site');
  assert.equal(linkOpen('/collections/all', pub), true); assert.equal(linkOpen('/collections/שקיות', pub), true);
  assert.equal(linkOpen('/collections/old', pub), false);
  for (const other of ['/', '/#catalog', '#contact', 'https://instagram.com/x', '/products/a', '/search?q=x']) assert.equal(linkOpen(other, pub), true, other);
  assert.equal(linkOpen('/pages/how-to-order', null), true, 'a preview: every button');
  assert.equal(linkOpen('/pages/how-to-order', publishedOf(store, null)), true, 'pages not known (no sitemap): the link stays');
});

test('migration 7400: the home title, the tab icon and the share picture — the store\'s own when set, else the name / the logo', () => {
  assert.equal(homeTitle(store), 'חנות');
  assert.equal(homeTitle({ ...store, seo_title: '  שקיות ממותגות   לעסקים ' }), 'שקיות ממותגות לעסקים');
  assert.equal(homeTitle({ ...store, seo_title: '   ' }), 'חנות');
  assert.equal(storeIcon(store), 'https://cdn.test/logo.png');
  assert.equal(storeIcon({ ...store, favicon_url: 'https://cdn.test/fav.png' }), 'https://cdn.test/fav.png');
  assert.equal(storeIcon({ ...store, favicon_url: 'http://x/fav.png' }), 'https://cdn.test/logo.png', 'https only');
  assert.equal(storeIcon({ id: 's', status: 'draft', name: 'x', lang: 'he', logo_url: '', primary_domain: null, favicon_url: 'https://cdn.test/f.png' }),
    'https://cdn.test/f.png', 'also a store not on the air ("בקרוב")');
  assert.equal(storeIcon({ ...store, logo_url: '' }), null);
  assert.equal(defaultOgImage({ ...store, og_image_url: 'https://cdn.test/share.jpg' }), 'https://cdn.test/share.jpg', 'its share picture first');
  assert.deepEqual(og({ ...site, store: { ...store, og_image_url: 'https://cdn.test/share.jpg' } } as typeof site, { url: '/pages/a' }).images, ['https://cdn.test/share.jpg']);
  assert.deepEqual(og({ ...site, store: { ...store, og_image_url: 'https://cdn.test/share.jpg' } } as typeof site, { url: '/p', image: 'https://cdn.test/p.webp' }).images,
    ['https://cdn.test/p.webp'], 'a page\'s own picture still wins');
});

test('price tiers: a row each, by quantity, in the quote\'s currency; the JSON-LD offer spans "from" and the tiers', () => {
  const q = { from: 3.5, currency: 'USD', min: 500, tiers: [{ min: 5000, price: 2.5 }, { min: 1000, price: 2.9 }, { min: 1000, price: 9 }, { min: 0, price: 1 }] };
  const rows = quoteTierRows(q, 'ILS');
  assert.deepEqual(rows.map((r) => r.min), [1000, 5000], 'sorted, once each, only a quantity from 1');
  assert.match(rows[0].qty, /^1,000\+$/); assert.match(rows[0].price, /2\.90/); assert.match(rows[0].price, /USD$/);
  assert.match(quoteTierRows({ currency: '', tiers: [{ min: 10, price: 4 }] }, 'ILS')[0].price, /₪/, 'no currency of its own: the store\'s');
  assert.deepEqual(quoteTierRows({ currency: 'USD' }), [], 'no tiers: no table');
  const offer = quoteOffer(q, 'ILS', 'u')!;
  assert.equal(offer.lowPrice, 2.5, 'the lowest of "from" and the tier prices — a row the page does not show does not count');
  assert.equal((offer as { highPrice?: number }).highPrice, 3.5, 'a second row of the same quantity is not shown, so not counted');
  const clean = quoteOffer({ from: 3.5, currency: 'USD', min: null, tiers: [{ min: 1000, price: 2.9 }, { min: 5000, price: 2.5 }] }, 'ILS', 'u')!;
  assert.equal(clean.lowPrice, 2.5); assert.equal((clean as { highPrice?: number }).highPrice, 3.5);
  assert.equal('highPrice' in quoteOffer({ from: 3, currency: 'USD', min: null }, 'ILS', 'u')!, false, 'one price: no highPrice');
  assert.equal(quoteOffer({ from: null, currency: 'USD', min: null, tiers: [{ min: 100, price: 2 }] }, 'ILS', 'u')?.lowPrice, 2, 'tiers without "from"');
});

test('excerpt drops the bidi isolate marks that fillTokens adds', async () => {
  const { excerpt } = await import('../../src/lib/format');
  assert.equal(excerpt('טלפון: \u2068+1 347-597-2904\u2069'), 'טלפון: +1 347-597-2904');
});

test('2.133: excerpt drops block markers (:::cards / :::facts / :::form / :::), keeps a :::more title as words', async () => {
  const { excerpt } = await import('../../src/lib/format');
  assert.equal(excerpt(':::more ערים בצפון\n- חיפה\n- עכו\n:::'), 'ערים בצפון חיפה עכו');
  assert.equal(excerpt(':::facts\nמחיר | 100\n:::\nטקסט'), 'מחיר | 100 טקסט');
  assert.equal(excerpt('שלום\n:::form לייזר'), 'שלום');
});
