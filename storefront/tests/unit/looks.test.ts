/**
 * 2.145 Shop the Look (lib/looks.ts): what sf_looks answered is cleaned (an https picture, a known audience, at least one
 * product); the carousel's slots go the shortest way round; the panel's choice is always a variant the product has (never a
 * made-up one); "the whole look" adds only items that can be bought, in stock, with a full choice; the sum is in cents.
 * Every slot has its CSS rule.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cleanLooks, localizeLook, lookLines, lookSrcSet, lookTotal, repick, slotOf, startPick, valueExists, variantFor, wrap } from '../../src/lib/looks';

const CSS = readFileSync(path.join(__dirname, '../../src/app/globals.css'), 'utf8');

const v = (id: string, color: string, size: string, inStock = true, price = 100, image: string | null = null) =>
  ({ id, options: [color, size, ''] as [string, string, string], price, compare_at: null, in_stock: inStock, stock: inStock ? 3 : 0, sku: '', barcode: '', image });
const shirt = {
  id: 'p1', price: 100, in_stock: true, can_buy: true,
  options: [{ name: 'צבע', position: 1, values: ['שחור', 'כחול'] }, { name: 'מידה', position: 2, values: ['S', 'M', 'L'] }],
  variants: [v('a', 'שחור', 'S'), v('b', 'שחור', 'M', false), v('c', 'כחול', 'M', true, 120), v('d', 'כחול', 'L')],
};
const plain = { id: 'p2', price: 49.9, in_stock: true, can_buy: true, options: [], variants: [] };

test('cleanLooks keeps only well-formed looks, items by position', () => {
  const out = cleanLooks([
    { id: 'l1', audience: 'men', image: 'https://x.test/a.webp', sizes: { 400: 'https://x.test/a400.webp', bad: 'x', 800: 'http://no' },
      title: 'א', items: [{ item_id: 'i2', slug: 's2', position: 2 }, { item_id: 'i1', slug: 's1', variant_id: 'v', position: 1 }] },
    { id: 'l2', audience: 'kids', image: 'https://x.test/b.webp', items: [{ item_id: 'i', slug: 's' }] },
    { id: 'l3', audience: 'women', image: 'javascript:alert(1)', items: [{ item_id: 'i', slug: 's' }] },
    { id: 'l4', audience: 'women', image: 'https://x.test/c.webp', items: [] },
    null, 'x',
  ]);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].items.map((i) => i.item_id), ['i1', 'i2']);
  assert.equal(out[0].items[0].variant_id, 'v');
  assert.deepEqual(out[0].sizes, { 400: 'https://x.test/a400.webp' });
  assert.deepEqual(cleanLooks(null), []);
});

test('localizeLook: the translation only when it has a title', () => {
  const l = cleanLooks([{ id: 'l', audience: 'mixed', image: 'https://x.test/a.webp', title: 'קיץ', caption: 'כ', alt: 'ת',
    translations: { en: { title: 'Summer', caption: 'C' }, ar: { caption: 'only' } }, items: [{ item_id: 'i', slug: 's' }] }])[0];
  assert.equal(localizeLook(l, 'en', 'he').title, 'Summer');
  assert.equal(localizeLook(l, 'en', 'he').alt, '');
  assert.equal(localizeLook(l, 'ar', 'he').title, 'קיץ');
  assert.equal(localizeLook(l, 'he', 'he'), l);
});

test('slotOf: the shortest way round, one side for the look across', () => {
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => slotOf(i, 0, 5)), [0, 1, 2, -2, -1]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((i) => slotOf(i, 3, 7)), ['far', -2, -1, 0, 1, 2, 'far']);
  assert.deepEqual([0, 1, 2, 3].map((i) => slotOf(i, 0, 4)), [0, 1, 2, -1]);
  assert.deepEqual([0, 1].map((i) => slotOf(i, 1, 2)), [1, 0]);
  assert.equal(slotOf(0, 0, 1), 0);
  assert.equal(slotOf(0, 0, 0), 'far');
  assert.equal(wrap(-1, 5), 4); assert.equal(wrap(5, 5), 0); assert.equal(wrap(3, 0), 0);
  for (const c of ['look-slot-0', 'look-slot-1', 'look-slot-m1', 'look-slot-2', 'look-slot-m2', 'look-slot-far']) assert.match(CSS, new RegExp(`\\.${c} \\{`), c);
});

test('the panel picks only variants the product has', () => {
  assert.deepEqual(startPick(shirt, 'c'), ['כחול', 'M', '']);
  assert.deepEqual(startPick(shirt, 'b'), ['שחור', 'S', ''], 'the look\'s variant is out of stock → the first in stock');
  assert.deepEqual(startPick(shirt, 'nope'), ['שחור', 'S', '']);
  assert.equal(variantFor(shirt, ['כחול', 'M'])?.id, 'c');
  assert.equal(variantFor(shirt, ['כחול', 'S']), null);
  // blue has no S → keep a combination that exists
  assert.deepEqual(repick(shirt, ['שחור', 'S', ''], 1, 'כחול'), ['כחול', 'M', '']);
  assert.equal(valueExists(shirt, ['שחור', 'S'], 2, 'L'), false);
  assert.equal(valueExists(shirt, ['שחור', 'S'], 2, 'M'), true);
  assert.equal(variantFor(plain, []), null);
});

test('the whole look: only full, in-stock, buyable choices', () => {
  const r = lookLines([
    { product: shirt, picked: ['כחול', 'M'] },
    { product: shirt, picked: ['שחור', 'M'] },
    { product: shirt, picked: ['כחול', 'S'] },
    { product: plain, picked: [] },
    { product: { ...plain, id: 'p3', can_buy: false }, picked: [] },
    { product: { ...plain, id: 'p4', in_stock: false }, picked: [] },
  ]);
  assert.deepEqual(r.lines, [{ item: 'p1', variant: 'c' }, { item: 'p2', variant: null }]);
  assert.equal(r.missing, 1);
  assert.equal(r.skipped, 3);
});

test('the sum of the look, in cents', () => {
  assert.equal(lookTotal([{ product: shirt, picked: ['כחול', 'M'] }, { product: plain, picked: [] }, { product: { ...plain, price: 0.1 }, picked: [] }, { product: { ...plain, price: 0.2 }, picked: [] }]), 170.2);
  // the total counts only what goes into the cart: not an item that cannot be bought, nor a size that is out of stock
  assert.equal(lookTotal([{ product: shirt, picked: ['כחול', 'M'] }, { product: { ...plain, can_buy: false }, picked: [] }, { product: { ...plain, in_stock: false }, picked: [] }]), 120);
  assert.equal(lookSrcSet({ 800: 'https://x/8', 400: 'https://x/4' }), 'https://x/4 400w, https://x/8 800w');
  assert.equal(lookSrcSet({ 400: 'https://x/4' }), undefined);
});

test('2.146 lookTab: a tab only for an audience with a look; the open tab always; every tab when the list may be cut or was not read', async () => {
  const { lookTab, LOOKS_LIMIT, AUDIENCES } = await import('../../src/lib/looks');
  const look = (audience: string, ok = true) => ({ id: `l-${audience}`, audience, image: ok ? 'https://img.example.test/l.webp' : 'http://x', items: [{ item_id: 'i1', slug: 's1', position: 0 }] });
  const tabs = (current: (typeof AUDIENCES)[number] | null, all: unknown) => AUDIENCES.filter(lookTab(current, all));
  assert.deepEqual(tabs(null, [look('men'), look('men')]), ['men']);
  assert.deepEqual(tabs(null, [look('men'), look('mixed'), look('kids'), null, 'x']), ['men', 'mixed']);
  assert.deepEqual(tabs(null, [look('men'), look('women', false)]), ['men'], 'a look cleanLooks drops gives no tab');
  assert.deepEqual(tabs(null, [look('men'), { ...look('women'), items: [] }]), ['men']);
  assert.deepEqual(tabs('women', [look('men')]), ['women', 'men']);
  assert.deepEqual(tabs(null, []), []);
  assert.deepEqual(tabs(null, null), []);
  assert.deepEqual(tabs('men', undefined), [...AUDIENCES], 'the list could not be read: nothing hidden');
  assert.deepEqual(tabs(null, Array.from({ length: LOOKS_LIMIT }, () => look('men'))), [...AUDIENCES]);
});

test('2.146 the hero focus rules come after the layer side rules (same weight: the order lets the owner win)', () => {
  const css = readFileSync(path.join(__dirname, '../../src/app/globals.css'), 'utf8');
  const layer = css.indexOf('.hero--full-image.hero-layer-left .hero-img');
  const focus = css.indexOf('.hero-focus-left .hero-media > .hero-img');
  assert.ok(layer > 0 && focus > layer);
});
