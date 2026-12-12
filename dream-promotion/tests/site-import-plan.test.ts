/**
 * Site import (2.127.0) — the plan (features/site-import/plan.ts): every product through the editor's rules (draftError /
 * itemColumns / variantColumns / uniqueSlug), never published, a sale kept as the regular price "before discount", SKU clashes,
 * the link by SKU (left alone unless asked), the three-way merge of a later run (the owner's change is never overwritten), a row
 * deleted in Dream is not created again, a crash before the insert is created again with the same id, Dream's limits, 301s.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { wooProduct, wooVariation } from '../src/features/site-import/woocommerce';
import { shopifyProduct } from '../src/features/site-import/shopify';
import {
  DELETED_NOTE, POLICY_NOTE, SALE_NOTE, SkuBook, fallbackSku, imageSourceId, linkKey, mergeColumns, newPath, oldPath, planCollection, planPage, planProduct, redirectPaths,
  splitIfTooBig, type DreamState,
} from '../src/features/site-import/plan';
import { DEFAULT_OPTIONS, type SrcProduct } from '../src/features/site-import/types';

const W = 'https://woo.example-shop.test';
const woo = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/site-import/woo/products-1.json'), 'utf8'));
const shop = JSON.parse(readFileSync(path.join(__dirname, 'fixtures/site-import/shopify/products-1.json'), 'utf8')).products;
const JOB = 'job-1', JOB2 = 'job-2';

const dream = (p: Partial<DreamState> = {}): DreamState => ({
  itemSlugs: new Set(), collectionSlugs: new Set(), pageSlugs: new Set(), skus: new Map(), links: new Map(), rows: new Map(), ...p,
});
let n = 0;
const ctx = (d: DreamState, over: Record<string, unknown> = {}) => ({
  platform: 'woocommerce' as const, options: { ...DEFAULT_OPTIONS }, dream: d, skus: new SkuBook(d.skus), takenSlugs: new Set<string>(), jobId: JOB,
  newId: () => `id-${++n}`, ...over,
});
const tee = (): SrcProduct => {
  const p = wooProduct(woo[1], W);
  p.variants = [...wooVariation({ sku: 'TEE-S-BLUE', prices: { price: '8900', regular_price: '9900', currency_minor_unit: 2 } }, p, p.variationRefs[0]),
    ...wooVariation({ prices: { price: '9900', regular_price: '9900', currency_minor_unit: 2 } }, p, p.variationRefs[1])];
  p.price = '89';
  return p;
};

test('a new product: the editor\'s columns, never published, active as chosen, the sale as "before discount", 12 pictures', () => {
  const p = wooProduct(woo[0], W);
  const plan = planProduct(p, ctx(dream({ itemSlugs: new Set(['סבון-זית-טבעי']) })));
  assert.equal(plan.action, 'create');
  assert.ok(plan.destId);
  assert.equal(plan.cols!.publish_online, false);
  assert.equal(plan.cols!.active, true);
  assert.equal(plan.cols!.price, 29.9);
  assert.equal(plan.cols!.compare_at_price, 39.9);
  assert.equal(plan.cols!.slug, 'סבון-זית-טבעי-2', 'the address is unique in the business');
  assert.equal(plan.cols!.sku, 'SOAP-01');
  assert.ok(!('stock_qty' in plan.cols!), 'stock is never written');
  assert.ok(plan.notes.includes(SALE_NOTE));
  assert.equal(plan.images.length, 12);
  assert.ok(plan.notes.some((x) => x.includes('15 תמונות')));
  assert.equal(new Set(plan.images.map((i) => i.uploadId)).size, 12, 'one upload id per picture');
  const off = planProduct(p, ctx(dream(), { options: { ...DEFAULT_OPTIONS, active: false } }));
  assert.equal(off.cols!.active, false, '"פעיל בקופה" off');
  assert.equal(off.cols!.publish_online, false);
});

test('skipped: grouped, no price, no name — with the reason', () => {
  assert.match(planProduct(wooProduct(woo[2], W), ctx(dream())).reason!, /grouped/);
  assert.match(planProduct({ ...wooProduct(woo[0], W), price: null }, ctx(dream())).reason!, /אין מחיר/);
  assert.equal(planProduct({ ...wooProduct(woo[0], W), name: '' }, ctx(dream())).reason, 'חסר שם למוצר');
});

test('SKU: a clash in the source → wc-<id> (reported); a Dream variant\'s SKU → wc-<id>; nothing free → no SKU', () => {
  const d = dream();
  const c = ctx(d);
  const a = planProduct(wooProduct(woo[0], W), c);
  const b = planProduct(wooProduct(woo[3], W), c); // the same SKU (SOAP-01)
  assert.equal(a.cols!.sku, 'SOAP-01');
  assert.equal(b.cols!.sku, 'wc-204');
  assert.ok(b.notes.some((x) => x.includes('SOAP-01') && x.includes('wc-204')));
  const d2 = dream({ skus: new Map([['soap-01', { table: 'catalog_variants', id: 'v-x' }], ['wc-201', { table: 'catalog_items', id: 'i-y' }]]) });
  const c2 = planProduct(wooProduct(woo[0], W), ctx(d2));
  assert.equal(c2.action, 'create');
  assert.equal(c2.cols!.sku, '', 'the fallback is taken too');
  assert.equal(fallbackSku('shopify', 'p:7001'), 'sh-7001');
});

test('a Dream product with the same SKU: linked and left alone — or updated when asked ("לעדכן מוצרים קיימים לפי מק״ט")', () => {
  const d = dream({ skus: new Map([['soap-01', { table: 'catalog_items', id: 'existing' }]]) });
  const linked = planProduct(wooProduct(woo[0], W), ctx(d));
  assert.equal(linked.action, 'link');
  assert.equal(linked.destId, 'existing');
  assert.deepEqual([linked.images.length, linked.variants.length], [0, 0], 'nothing added to it');
  const upd = planProduct(wooProduct(woo[0], W), ctx(d, { options: { ...DEFAULT_OPTIONS, updateBySku: true } }));
  assert.equal(upd.action, 'update');
  assert.equal(upd.destId, 'existing');
  // a Dream product already linked to another source thing is not linked twice
  const d3 = dream({ skus: d.skus, links: new Map([[linkKey('product', 'p:999'), { destId: 'existing', destTable: 'catalog_items', state: 'done', applied: {}, firstJobId: JOB }]]) });
  const other = planProduct(wooProduct(woo[0], W), ctx(d3));
  assert.equal(other.action, 'create');
  assert.equal(other.cols!.sku, 'wc-201');
});

test('a later run: three-way merge — the source\'s change goes in, the owner\'s change stays; unchanged; deleted in Dream', () => {
  const p = wooProduct(woo[0], W);
  const first = planProduct(p, ctx(dream()));
  const applied = { ...first.cols! };
  const link = { destId: first.destId!, destTable: 'catalog_items', state: 'done' as const, applied, firstJobId: JOB };
  const rowAsWritten = { ...first.cols!, id: first.destId };
  // the same source, the same Dream → unchanged (its pictures were added already: no new ones)
  const same = planProduct(p, ctx(dream({ links: new Map([[linkKey('product', p.id), link]]), rows: new Map([[first.destId!, rowAsWritten]]) }), { jobId: JOB2 }));
  assert.equal(same.action, 'update', 'its pictures were never linked: they are new');
  const imgLinks = new Map(first.images.map((i) => [linkKey('image', imageSourceId(p.id, i.sourceId)), { ...link, destTable: 'catalog_media' }]));
  const quiet = planProduct(p, ctx(dream({ links: new Map([[linkKey('product', p.id), link], ...imgLinks]), rows: new Map([[first.destId!, rowAsWritten]]) }), { jobId: JOB2 }));
  assert.equal(quiet.action, 'unchanged', 'the same source, the same Dream, every picture added already');
  assert.equal(quiet.images.length, 0);
  assert.equal(same.cols!.slug, null, 'an update never sets the address');
  assert.equal(same.destId, first.destId);
  // merge rules, directly
  const m = mergeColumns({ name: 'חדש', price: 35, description: 'מקור' }, { name: 'ישן', price: 29.9, description: 'מקור' }, { name: 'ישן', price: 25, description: 'מקור' });
  assert.deepEqual(m.write, { name: 'חדש' }, 'the name: untouched by the owner → the source wins');
  assert.deepEqual(m.kept, ['price'], 'the price: the owner changed it and the source too → the owner\'s, reported');
  assert.deepEqual(m.applied, { name: 'חדש', price: 29.9, description: 'מקור' });
  assert.deepEqual(mergeColumns({ a: 1 }, { a: 1 }, { a: 2 }), { write: {}, kept: [], applied: { a: 1 } }, 'only the owner changed it: nothing to say');
  assert.deepEqual(mergeColumns({ a: '29.90' }, { a: 29.9 }, { a: 29.9 }).write, {}, '29.90 = 29.9');
  assert.deepEqual(mergeColumns({ a: 1, b: 2 }, null, { a: 1, b: 3 }).write, { b: 2 }, 'never applied (update by SKU): the source wins where it differs');
  // deleted in Dream after an earlier job: not created again
  const gone = planProduct(p, ctx(dream({ links: new Map([[linkKey('product', p.id), link]]) }), { jobId: JOB2 }));
  assert.equal(gone.action, 'skip');
  assert.equal(gone.reason, DELETED_NOTE);
  // a crash of THIS job between the link and the insert: created with the link's id
  const crash = planProduct(p, ctx(dream({ links: new Map([[linkKey('product', p.id), { ...link, state: 'creating' }]]) })));
  assert.equal(crash.action, 'create');
  assert.equal(crash.destId, first.destId);
});

test('variants: by (option1..3), the SKU per variant, the item\'s price when equal; a variant\'s sale is reported', () => {
  const plan = planProduct(tee(), ctx(dream()));
  assert.equal(plan.action, 'create');
  assert.deepEqual(plan.options, [{ name: 'מידה', choices: ['S', 'M', 'L'] }, { name: 'צבע', choices: ['כחול', 'לבן'] }]);
  assert.deepEqual(plan.variants.map((v) => [v.key, v.cols.price, v.cols.sku]), [
    [['S', 'כחול', ''], null, 'TEE-S-BLUE'], [['M', 'כחול', ''], 99, 'wc-502'], [['M', 'לבן', ''], 99, 'wc-502-2']]);
  assert.ok(plan.variants.every((v) => !('stock_qty' in v.cols)));
  assert.ok(plan.notes.some((x) => x.includes('וריאנט')), 'the variant\'s sale price is reported');
  const sh = planProduct(shopifyProduct(shop[1], 'https://shopify.example-shop.test', 'ILS'), ctx(dream(), { platform: 'shopify' }));
  assert.equal(sh.cols!.price, 139.9);
  assert.deepEqual(sh.variants.map((v) => v.cols.sku), ['HD-S-BK', 'HD-M-BK', 'sh-8103']);
  assert.deepEqual(sh.images.map((i) => i.variantIds), [[], ['sv:8103']]);
});

test('too big for Dream: one product per variant (reported)', () => {
  const p = tee();
  p.options = [...p.options, { name: 'חומר', values: ['א'] }, { name: 'גזרה', values: ['ב'] }];
  const s = splitIfTooBig(p);
  assert.equal(s.products.length, 3);
  assert.match(s.note!, /4 אפשרויות/);
  assert.deepEqual(s.products.map((x) => [x.id, x.name, x.sku, x.price, x.variants.length]), [
    ['p:202~v:501', 'חולצת כותנה — S / כחול', 'TEE-S-BLUE', '89', 0], ['p:202~v:502:1', 'חולצת כותנה — M / כחול', 'wc-502', '99', 0],
    ['p:202~v:502:2', 'חולצת כותנה — M / לבן', 'wc-502-2', '99', 0]]);
  assert.equal(splitIfTooBig(tee()).products.length, 1, 'within the limits: as it is');
  const many = tee();
  many.variants = Array.from({ length: 101 }, (_, i) => ({ ...many.variants[0], id: `v:${i}`, options: [`${i}`, 'כחול'] }));
  assert.equal(splitIfTooBig(many).products.length, 101);
});

test('collections and pages: created unpublished with a unique address; a policy-like page flagged; merge on a later run', () => {
  const c = planCollection({ id: 'c:15', title: 'טיפוח', slug: 'all', description: 'd', parentId: null, count: 3, url: '', imageUrl: 'https://x.test/a.jpg' },
    { dream: dream({ collectionSlugs: new Set(['all-1']) }), takenSlugs: new Set(), jobId: JOB, newId: () => 'c-new' });
  assert.equal(c.action, 'create');
  assert.deepEqual(c.cols, { title: 'טיפוח', slug: 'all-1-2', description: 'd', kind: 'manual', publish_online: false });
  assert.ok(c.notes[0].includes('תמונת'));
  const pg = { id: 'pg:13', slug: 'מדיניות-פרטיות', title: 'מדיניות פרטיות', url: '', body: 'טקסט', images: [], forms: ['Contact Form 7'], skip: null, policyLike: true, parentId: null, order: 0 };
  const g = planPage(pg, { dream: dream(), takenSlugs: new Set(), jobId: JOB, newId: () => 'g-new' });
  assert.deepEqual(g.cols, { kind: 'page', slug: 'מדיניות-פרטיות', title: 'מדיניות פרטיות', body: 'טקסט', published: false });
  assert.deepEqual(g.notes, [POLICY_NOTE, 'בעמוד יש טופס (Contact Form 7) — לא יובא']);
  assert.equal(planPage({ ...pg, skip: 'עמוד ריק' }, { dream: dream(), takenSlugs: new Set(), jobId: JOB, newId: () => 'x' }).action, 'skip');
  const link = { destId: 'g-new', destTable: 'store_pages', state: 'done' as const, applied: { title: 'מדיניות פרטיות', body: 'טקסט' }, firstJobId: JOB };
  const later = planPage({ ...pg, body: 'טקסט חדש' }, { dream: dream({ links: new Map([[linkKey('page', 'pg:13'), link]]), rows: new Map([['g-new', { title: 'מדיניות פרטיות', body: 'טקסט' }]]) }), takenSlugs: new Set(), jobId: JOB2, newId: () => 'x' });
  assert.equal(later.action, 'update');
});

test('301s: the old address (decoded, no trailing slash) → the Dream address; never from = to', () => {
  assert.equal(oldPath('woocommerce', 'product', { url: `${W}/product/%d7%a1%d7%91%d7%95%d7%9f/`, slug: 'x' }, W), '/product/סבון');
  assert.equal(oldPath('woocommerce', 'collection', { url: '', slug: 'טיפוח' }, W), '/product-category/טיפוח');
  assert.equal(oldPath('woocommerce', 'page', { url: `${W}/about/team/`, slug: 'team' }, W), '/about/team');
  assert.equal(oldPath('shopify', 'product', { url: '', slug: 'ceramic-mug' }, W), '/products/ceramic-mug');
  assert.equal(oldPath('woocommerce', 'product', { url: 'https://elsewhere.test/p/', slug: '' }, W), null);
  assert.equal(newPath('collection', 'טיפוח'), '/collections/טיפוח');
  assert.deepEqual(redirectPaths('/products/a', '/products/a'), { ok: false, reason: 'אותה כתובת — אין צורך בהפניה' });
  assert.deepEqual(redirectPaths('/product/a', '/products/a'), { ok: true, from: '/product/a', to: '/products/a' });
  assert.equal(redirectPaths(null, '/products/a').ok, false);
});
