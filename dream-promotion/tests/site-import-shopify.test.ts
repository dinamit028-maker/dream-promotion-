/**
 * Site import (2.127.0) — Shopify's public JSON → the importer's shapes, on synthetic fixtures (example-shop.test): "Default Title"
 * (no variants), options and variants with a sale and a picture per variant, the SKU fallback sh-<variant id>, vendor and
 * product_type, tags as a list or a string, collections and their members, pages with a contact form.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isDefaultOnly, memberIds, shopifyCollection, shopifyCurrency, shopifyPage, shopifyProduct, shopifyUrls } from '../src/features/site-import/shopify';

const O = 'https://shopify.example-shop.test';
const fx = (p: string) => JSON.parse(readFileSync(path.join(__dirname, 'fixtures/site-import/shopify', p), 'utf8'));
const [mug, hoodie] = fx('products-1.json').products;

test('"Default Title" = no variants: the variant\'s SKU (or sh-<id>), price and compare-at; vendor → manufacturer; type + tags', () => {
  assert.equal(isDefaultOnly(mug), true);
  const p = shopifyProduct(mug, O, 'ILS');
  assert.equal(p.type, 'simple');
  assert.equal(p.sku, 'sh-8001');
  assert.equal(p.price, '59');
  assert.equal(p.regular, '79');
  assert.equal(p.manufacturer, 'סטודיו דוגמה');
  assert.deepEqual(p.tags, ['כלי בית', 'מטבח', 'מתנה']);
  assert.deepEqual(p.variants, []);
  assert.equal(p.description, 'ספל בעבודת יד.\n\nנשטף במדיח.');
  assert.equal(p.url, `${O}/products/ceramic-mug`);
  assert.equal(p.slug, 'ceramic-mug');
});

test('options and variants: the lowest price, a sale per variant, a picture by variant_ids, tags from a string, Hebrew handle', () => {
  const p = shopifyProduct(hoodie, O, 'ILS');
  assert.equal(p.type, 'variable');
  assert.equal(p.slug, 'קפוצון');
  assert.deepEqual(p.options, [{ name: 'מידה', values: ['S', 'M'] }, { name: 'צבע', values: ['שחור', 'אפור'] }]);
  assert.deepEqual(p.variants.map((v) => [v.id, v.options, v.price, v.regular, v.sku, v.imageId, v.stock]), [
    ['sv:8101', ['S', 'שחור'], '149.90', '149.90', 'HD-S-BK', null, 'במלאי'],
    ['sv:8102', ['M', 'שחור'], '149.90', '149.90', 'HD-M-BK', null, 'במלאי'],
    ['sv:8103', ['M', 'אפור'], '139.90', '149.90', 'sh-8103', 'i9102', 'אזל במלאי'],
  ]);
  assert.equal(p.price, '139.90');
  assert.equal(p.regular, '149.90');
  assert.equal(p.sku, '', 'an item with variants: the codes are on the variants');
  assert.deepEqual(p.tags, ['ביגוד', 'חורף']);
  assert.deepEqual(p.images.map((i) => [i.id, i.variantIds]), [['i9101', []], ['i9102', ['sv:8103']]]);
  assert.equal(p.description, '## חם ונעים\n\n- פליז');
});

test('collections, members, pages, currency', () => {
  const c = shopifyCollection(fx('collections-1.json').collections[0], O);
  assert.deepEqual([c.id, c.title, c.slug, c.description, c.count, c.url], ['c:6001', 'הנמכרים ביותר', 'best-sellers', 'מה שכולם אוהבים', 2, `${O}/collections/best-sellers`]);
  assert.deepEqual(memberIds(fx('members-best-sellers-1.json')), ['p:7001', 'p:7002']);
  const [contact, terms] = fx('pages-1.json').pages.map((x: unknown) => shopifyPage(x, O));
  assert.equal(contact.body, 'נשמח לשמוע מכם.');
  assert.deepEqual(contact.forms, ['טופס יצירת קשר של Shopify']);
  assert.equal(terms.policyLike, true);
  assert.deepEqual(terms.images, ['https://cdn.shopify.example-shop.test/s/files/1/0001/files/terms.png']);
  assert.equal(shopifyCurrency(fx('meta.json')), 'ILS');
  assert.equal(shopifyCurrency({}), '');
  assert.equal(shopifyUrls.productsSince(O, '7002'), `${O}/products.json?limit=250&since_id=7002`);
});
