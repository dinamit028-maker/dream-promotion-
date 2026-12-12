/**
 * 2.126 (migration 20261212007400): the store's home-page SEO title, tab icon and share picture (seoColumns — stores_seo_check),
 * a quote's price tiers (quoteTiersOf — catalog_quote_tiers_ok, the same rules), and the country of a site request.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seoColumns, SEO_TITLE_MAX, toStore } from '../src/features/store/store';
import { draftError, draftOf, emptyDraft, itemColumns, itemColumnsOf, quoteTiersOf, toCatalogItem, changedColumns } from '../src/features/catalog/catalog';
import { siteDetails, type SiteRequest } from '../src/features/crm/site-leads';

test('the home page\'s SEO fields: a title up to 70, https addresses up to 500, empty = null', () => {
  assert.deepEqual(seoColumns({ seoTitle: '  שקיות   ממותגות ', faviconUrl: 'https://cdn.test/i.png', ogImageUrl: '' }),
    { ok: true, cols: { seo_title: 'שקיות ממותגות', favicon_url: 'https://cdn.test/i.png', og_image_url: null } });
  assert.deepEqual(seoColumns({ seoTitle: '', faviconUrl: '', ogImageUrl: '' }), { ok: true, cols: { seo_title: null, favicon_url: null, og_image_url: null } });
  assert.equal(seoColumns({ seoTitle: 'x'.repeat(SEO_TITLE_MAX), faviconUrl: '', ogImageUrl: '' }).ok, true);
  assert.equal(seoColumns({ seoTitle: 'x'.repeat(SEO_TITLE_MAX + 1), faviconUrl: '', ogImageUrl: '' }).ok, false);
  assert.equal(seoColumns({ seoTitle: '', faviconUrl: 'http://cdn.test/i.png', ogImageUrl: '' }).ok, false, 'https only');
  assert.equal(seoColumns({ seoTitle: '', faviconUrl: '', ogImageUrl: `https://cdn.test/${'a'.repeat(500)}` }).ok, false, 'up to 500');
  const s = toStore({ id: 's', seo_title: 'כותרת', favicon_url: 'https://a.test/f.png', og_image_url: null });
  assert.deepEqual([s.seoTitle, s.faviconUrl, s.ogImageUrl], ['כותרת', 'https://a.test/f.png', '']);
  assert.deepEqual([toStore({ id: 's' }).seoTitle, toStore({ id: 's' }).faviconUrl], ['', ''], 'before 7400: empty');
});

test('price tiers: the rules of catalog_quote_tiers_ok — whole quantities from 1, increasing; prices ≥ 0 with 2 decimals; up to 10', () => {
  assert.deepEqual(quoteTiersOf([{ min: '500', price: '3.5' }, { min: '1,000', price: '2.90' }, { min: '', price: '' }]),
    { ok: true, value: [{ min: 500, price: 3.5 }, { min: 1000, price: 2.9 }] }, 'an empty row is no row');
  assert.deepEqual(quoteTiersOf([]), { ok: true, value: null }, 'none = null');
  assert.deepEqual(quoteTiersOf([{ min: '', price: ' ' }]), { ok: true, value: null });
  assert.deepEqual(quoteTiersOf([{ min: '100', price: '0' }]), { ok: true, value: [{ min: 100, price: 0 }] }, 'a price of 0');
  for (const bad of [
    [{ min: '0', price: '1' }], [{ min: '1.5', price: '1' }], [{ min: '-3', price: '1' }], [{ min: '100', price: '' }], [{ min: '', price: '2' }],
    [{ min: '100', price: '1.234' }], [{ min: '100', price: '-1' }], [{ min: '100', price: 'abc' }], [{ min: '20000000', price: '1' }],
    [{ min: '100', price: '1' }, { min: '100', price: '0.9' }], [{ min: '500', price: '1' }, { min: '100', price: '2' }],
    Array.from({ length: 11 }, (_, i) => ({ min: String(i + 1), price: '1' })),
  ]) assert.equal(quoteTiersOf(bad).ok, false, JSON.stringify(bad));
  assert.equal(quoteTiersOf(Array.from({ length: 10 }, (_, i) => ({ min: String(i + 1), price: '1' }))).ok, true, 'ten rows');
});

test('the editor: a bad tier stops the save; quote_tiers is written only with the 7400 probe, null when there are none', () => {
  const d = emptyDraft({ name: 'שקית', price: '0', quoteMode: true, quoteFrom: '3.5', quoteTiers: [{ min: '1000', price: '2.9' }] });
  assert.equal(draftError(d), null);
  assert.deepEqual((itemColumns(d, [], { quote: true, tiers: true }) as Record<string, unknown>).quote_tiers, [{ min: 1000, price: 2.9 }]);
  assert.equal('quote_tiers' in itemColumns(d, [], { quote: true }), false, 'a database without 7400: never written');
  assert.equal((itemColumns({ ...d, quoteTiers: [] }, [], { quote: true, tiers: true }) as Record<string, unknown>).quote_tiers, null);
  assert.match(draftError({ ...d, quoteTiers: [{ min: '1000', price: '2.9' }, { min: '500', price: '3' }] }) ?? '', /שורה 2/);
  // the rows are hidden while quote mode is off — a half-filled row there never blocks the save
  assert.equal(draftError({ ...d, quoteMode: false, quoteTiers: [{ min: '1000', price: '' }] }), null);
  // the round trip: a saved item opens and saves unchanged
  const item = toCatalogItem({ id: 'i', name: 'שקית', kind: 'product', price: 0, quote_mode: true, quote_from: 3.5, quote_currency: 'USD', quote_min_qty: null,
    quote_tiers: [{ min: 1000, price: 2.9 }, { min: 5000, price: 2.5 }] });
  assert.deepEqual(item.quoteTiers, [{ min: 1000, price: 2.9 }, { min: 5000, price: 2.5 }]);
  const opts = { quote: true, tiers: true };
  assert.equal((changedColumns(itemColumns(draftOf(item), [], opts), itemColumnsOf(item, opts) as Record<string, unknown>) as Record<string, unknown>).quote_tiers, undefined, 'unchanged');
  assert.equal(toCatalogItem({ id: 'j', name: 'x', quote_tiers: [] }).quoteTiers, null);
  assert.equal(toCatalogItem({ id: 'k', name: 'x' }).quoteTiers, null, 'before 7400');
});

test('a site request\'s country on the WhatsApp message ("מדינה: …"), only when given', () => {
  const r: Pick<SiteRequest, 'kind' | 'model' | 'item_name' | 'qty' | 'topic' | 'email' | 'notes' | 'preview' | 'country'> =
    { kind: 'contact', model: '', item_name: '', qty: null, topic: 'סורסינג', email: '', notes: '', preview: false, country: 'United States' };
  assert.match(siteDetails(r), /נושא: סורסינג\nמדינה: United States/);
  assert.doesNotMatch(siteDetails({ ...r, country: '' }), /מדינה/);
  assert.doesNotMatch(siteDetails({ ...r, country: undefined }), /מדינה/, 'before 7400');
});
