/**
 * 2.141.3: a product offer's shippingDetails for Google — only the store's delivery terms (sf_store_shipping), by the cart's
 * rule (sf_delivery_price: free when the amount is at least "free over"); nothing when the store does not deliver, has no
 * country, or the currency is not the offer's.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shippingDetails } from '../../src/lib/seo';

const sh = (price: number | null, free_over: number | null, extra: Partial<{ country: string; currency: string }> = {}) =>
  ({ delivery: price == null ? null : { price, free_over }, country: 'IL', currency: 'ILS', ...extra });
const rate = (x: ReturnType<typeof shippingDetails>) => x?.shippingRate.value;

test('the delivery price, and 0 from "free over" up (the cart: at least the amount)', () => {
  assert.equal(rate(shippingDetails(sh(30, 500), 120, 'ILS')), 30);
  assert.equal(rate(shippingDetails(sh(30, 500), 500, 'ILS')), 0);
  assert.equal(rate(shippingDetails(sh(30, 500), 1290, 'ILS')), 0);
  assert.equal(rate(shippingDetails(sh(30, null), 5000, 'ILS')), 30);
  assert.equal(rate(shippingDetails(sh(30, 0), 10, 'ILS')), 0);
  assert.equal(rate(shippingDetails(sh(0, null), 10, 'ILS')), 0);
  const d = shippingDetails(sh(30, 500), 120, 'ILS');
  assert.deepEqual(d, {
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', value: 30, currency: 'ILS' },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'IL' },
  });
});

test('nothing — no delivery, no terms (before the migration), no country, another currency, not a number', () => {
  assert.equal(shippingDetails(sh(null, null), 100, 'ILS'), undefined);
  assert.equal(shippingDetails(null, 100, 'ILS'), undefined);
  assert.equal(shippingDetails(undefined, 100, 'ILS'), undefined);
  assert.equal(shippingDetails(sh(30, 500, { country: '' }), 100, 'ILS'), undefined);
  assert.equal(shippingDetails(sh(30, 500, { currency: 'USD' }), 100, 'ILS'), undefined);
  assert.equal(shippingDetails(sh(-5, null), 100, 'ILS'), undefined);
  assert.equal(shippingDetails(sh(30, 500), NaN, 'ILS'), undefined);
});
