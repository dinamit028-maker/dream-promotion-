/**
 * 2.126 QA probes: what must NOT change (ILS prices, feed of regular products, quote feed edge cases) and tokens never markup.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedItems } from '../../src/lib/feed';
import { money, quoteTierRows, validTiers } from '../../src/lib/format';
import { fillTokens, hasUpdatedLine } from '../../src/lib/content';
import { pageTitle, quoteOffer } from '../../src/lib/seo';
import type { Product } from '../../src/lib/types';

const pic = { id: 'm1', url: 'https://cdn.test/m1.webp', sizes: {}, alt: '' };
const p = {
  id: 'p1', slug: 'bag', name: 'bag', kind: 'product', description: 'd', seo_title: '', seo_description: '', price: 12.5, price_max: 12.5, compare_at: 15,
  in_stock: true, stock: null, sku: 'S', barcode: '', tags: [], manufacturer: '', country_of_origin: '', updated_at: '', images: [pic], options: [], variants: [],
  fields: [], collection: null, related: [], can_buy: true,
} as unknown as Product;
const o = { origin: 'https://s.test', currency: 'ILS', storeName: 'S' };

test('ILS store: prices read exactly as before 2.126 (the Intl output of the old code, no code added)', () => {
  const old = (n: number) => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', minimumFractionDigits: Math.round(n * 100) % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  for (const n of [0, 12, 12.5, 1234.5, 0.99, 100000]) assert.equal(money(n), old(n), String(n));
  assert.equal(money(12, 'ils'), old(12), 'lowercase code is the shekel too'); assert.equal(money(12, ''), old(12));
  assert.doesNotMatch(money(12), /ILS/); assert.match(money(12), /₪/);
  assert.equal(money(null), ''); assert.equal(money(NaN), '');
});

test('feed: a regular product is unchanged (price/sale/availability), a quote one does not touch it', () => {
  const [a] = feedItems(p, o);
  assert.equal(a.price, '15.00 ILS'); assert.equal(a.salePrice, '12.50 ILS'); assert.equal(a.availability, 'in_stock');
  const [b] = feedItems({ ...p, in_stock: false, compare_at: null }, o);
  assert.equal(b.price, '12.50 ILS'); assert.equal(b.salePrice, null); assert.equal(b.availability, 'out_of_stock');
  const [q] = feedItems({ ...p, in_stock: false, quote: { from: 3.5, currency: 'USD', min: 100 } }, o);
  assert.equal(q.price, '3.50 USD'); assert.equal(q.salePrice, null); assert.equal(q.availability, 'in_stock');
  const [q2] = feedItems({ ...p, quote: { from: 3.5, currency: '', min: null } }, o);
  assert.equal(q2.price, '3.50 ILS', 'no own currency: the store\'s');
  for (const from of [null, 0, -1, NaN]) assert.deepEqual(feedItems({ ...p, quote: { from, currency: '', min: null } }, o), [], `from=${from}`);
});

test('tiers: malformed rows never reach the page or the JSON-LD', () => {
  const bad = [{ min: 0, price: 1 }, { min: 1.5, price: 1 }, { min: 10, price: -1 }, { min: 10, price: NaN }, null, { min: 10, price: '3' }, { min: 50, price: 2 }, { min: 50, price: 1 }] as never;
  assert.deepEqual(validTiers(bad), [{ min: 50, price: 2 }]);
  assert.deepEqual(validTiers(undefined), []); assert.deepEqual(validTiers('x' as never), []);
  assert.equal(quoteTierRows({ tiers: undefined, currency: '' }).length, 0);
  assert.equal(quoteOffer({ from: null, currency: '', min: null }, 'ILS', 'u'), undefined);
  assert.equal(validTiers(Array.from({ length: 30 }, (_, i) => ({ min: i + 1, price: 1 }))).length, 10);
});

test('tokens: a value is text on one line; it cannot add a heading, list, or a second token (no recursion)', () => {
  const s = { contact: { phone: '{email}', whatsapp: '', email: 'a@b.test\r\n## x', address: '<img src=x onerror=1>', }, legal: { name: '- n', address: '' } };
  const out = fillTokens('{phone}|{email}|{address}|{legal_name}', s);
  assert.equal(out, '\u2068{email}\u2069|\u2068a@b.test ## x\u2069|\u2068<img src=x onerror=1>\u2069|\u2068- n\u2069', 'single pass: a value holding "{email}" stays literal (each value isolated, 2.126.1)');
  assert.equal(out.includes('\n'), false);
  assert.equal(fillTokens('{email}', { contact: undefined, legal: undefined } as never), '', 'missing settings: empty');
  assert.equal(fillTokens(undefined as never, s), '');
});

test('page title and updated line edge cases', () => {
  assert.deepEqual(pageTitle('Follow Me', 'follow me'), { absolute: 'follow me' });
  assert.equal(pageTitle('About Follow Me', 'Follow Me'), 'About Follow Me', 'no separator: stays');
  assert.equal(pageTitle('a | b', ''), 'a | b');
  assert.equal(hasUpdatedLine(undefined as never), false);
});
