/**
 * Site import (2.127.0) — WooCommerce's public API → the importer's shapes, on synthetic fixtures (example-shop.test): percent-encoded
 * Hebrew slugs, Flatsome shortcodes, a sale, 15 pictures, a variable product with an "any" value, grouped, an empty "uncategorized",
 * minor units 2 and 0, the pages (a cart, a policy, shortcodes only, empty, a form).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { joinDescription, pageProblem, policyLike, skipCategory, variableItemPrice, wooCategory, wooPage, wooPrices, wooProduct, wooUrls, wooVariation, wooVariationImages } from '../src/features/site-import/woocommerce';

const O = 'https://woo.example-shop.test';
const fx = (p: string) => JSON.parse(readFileSync(path.join(__dirname, 'fixtures/site-import/woo', p), 'utf8'));
const products = fx('products-1.json');

test('a simple product on sale: decoded Hebrew slug, prices by minor unit, plain description, 15 pictures listed, stock text only', () => {
  const p = wooProduct(products[0], O);
  assert.equal(p.id, 'p:201');
  assert.equal(p.type, 'simple');
  assert.equal(p.name, 'סבון זית טבעי – 100 גרם');
  assert.equal(p.slug, 'סבון-זית-טבעי');
  assert.equal(p.sku, 'SOAP-01');
  assert.equal(p.price, '29.90');
  assert.equal(p.regular, '39.90');
  assert.equal(p.currency, 'ILS');
  assert.equal(p.description, 'סבון ידני משמן זית כתית. מתאים ל-{​name} ולכל המשפחה.\n\n## למה שמן זית?\n\nעדין לעור & לא מייבש.\n\n- ללא פרבנים\n- תוצרת הארץ');
  assert.ok(!p.description.includes('alert') && !p.description.includes('[row'), 'no script, no shortcode');
  assert.equal(p.seoDescription, 'סבון ידני משמן זית כתית. מתאים ל-{​name} ולכל המשפחה.');
  assert.equal(p.images.length, 15);
  assert.deepEqual(p.images[0], { id: 'm300', src: `${O}/wp-content/uploads/2026/05/soap-1.jpg`, alt: 'soap-1', variantIds: [] });
  assert.deepEqual(p.collectionIds, ['c:15']);
  assert.deepEqual(p.tags, ['טבעי', 'מתנה']);
  assert.equal(p.stock, 'נשארו 4');
});

test('a variable product: options from the attributes, variations referenced; "any" expands to every value', () => {
  const p = wooProduct(products[1], O);
  assert.equal(p.type, 'variable');
  assert.deepEqual(p.options, [{ name: 'מידה', values: ['S', 'M', 'L'] }, { name: 'צבע', values: ['כחול', 'לבן'] }]);
  assert.deepEqual(p.variationRefs, [{ id: '501', attrs: { 'מידה': 'S', 'צבע': 'כחול' } }, { id: '502', attrs: { 'מידה': 'M', 'צבע': '' } }]);
  const v1 = wooVariation(fx('variation-501.json'), p, p.variationRefs[0]);
  assert.deepEqual(v1, [{ id: 'v:501', options: ['S', 'כחול'], price: '89', regular: '89', sku: 'TEE-S-BLUE', imageId: 'm402', stock: 'במלאי' }]);
  const v2 = wooVariation(fx('variation-502.json'), p, p.variationRefs[1]);
  assert.deepEqual(v2.map((v) => [v.id, v.options, v.price, v.sku]), [['v:502:1', ['M', 'כחול'], '99', 'wc-502'], ['v:502:2', ['M', 'לבן'], '99', 'wc-502-2']]);
  assert.deepEqual(wooVariationImages(fx('variation-501.json')).map((i) => i.id), ['m402']);
  assert.equal(variableItemPrice({ price: '89', variants: [...v1, ...v2] }), '89', 'the lowest variation');
});

test('grouped / external: noted; a product without a price; minor unit 0', () => {
  const g = wooProduct(products[2], O);
  assert.equal(g.type, 'grouped');
  assert.match(g.notes[0], /grouped/);
  const yen = wooProduct(fx('product-minor0.json'), O);
  assert.equal(yen.price, '1500');
  assert.equal(yen.currency, 'JPY');
  assert.deepEqual(wooPrices({ price: '', regular_price: '', currency_minor_unit: 2, currency_code: 'ils' }), { price: null, regular: null, currency: 'ILS' });
  assert.equal(wooProduct(products[3], O).stock, 'אזל במלאי');
});

test('categories: flattened with the parent kept for the report; an empty "uncategorized" is skipped', () => {
  const [care, creams, unc] = fx('categories-1.json').map(wooCategory);
  assert.deepEqual([care.id, care.title, care.slug, care.parentId, care.count], ['c:15', 'טיפוח', 'טיפוח', null, 3]);
  assert.equal(care.description, 'מוצרי טיפוח שלנו');
  assert.equal(creams.parentId, 'c:15');
  assert.equal(skipCategory(unc), true);
  assert.equal(skipCategory({ ...unc, count: 2 }), false, 'with products in it — kept');
  assert.equal(skipCategory(care), false);
});

test('pages: text with images and forms; system, shortcode-only and empty pages skipped; a policy is only flagged', () => {
  const pages = fx('pages-1.json').map((x: unknown) => wooPage(x, O));
  const about = pages[0];
  assert.equal(about.slug, 'אודות');
  assert.equal(about.title, 'אודות – הסיפור שלנו');
  assert.equal(about.body, '## מי אנחנו\n\nמכינים סבונים בעבודת יד מאז 2019.');
  assert.deepEqual(about.images, [`${O}/wp-content/uploads/2026/05/team.jpg`, 'wp-media:77']);
  assert.deepEqual(about.forms, ['Contact Form 7']);
  assert.equal(about.skip, null);
  assert.match(pages[1].skip!, /מערכת/);
  assert.equal(pages[2].policyLike, true);
  assert.equal(pages[2].skip, null, 'a policy-like page is imported (as an ordinary unpublished page)');
  assert.match(pages[3].skip!, /shortcode/);
  assert.equal(pages[4].skip, 'עמוד ריק');
  assert.equal(pages[5].parentId, 'pg:11');
  assert.equal(pages[5].url, `${O}/${encodeURIComponent('צוות').toLowerCase()}/`);
  assert.equal(pageProblem('x', '<p>a</p>', { protectedPage: true }), 'עמוד מוגן בסיסמה');
  assert.ok(policyLike('תקנון האתר', 'x') && policyLike('x', 'refund-policy') && policyLike('הצהרת נגישות', 'x') && !policyLike('אודות', 'about'));
});

test('the description: the short one, a blank line, the full one — up to 5000, cut at a line', () => {
  assert.equal(joinDescription('<p>a</p>', '<p>a</p>'), 'a', 'the same text once');
  assert.equal(joinDescription('', '<p>b</p>'), 'b');
  const long = joinDescription('<p>' + 'א'.repeat(3000) + '</p>', '<p>' + 'ב'.repeat(3000) + '</p>');
  assert.ok(long.length <= 5000);
  assert.equal(long, 'א'.repeat(3000));
  assert.equal(wooUrls.products(O, 2), `${O}/wp-json/wc/store/v1/products?per_page=100&page=2`);
});
