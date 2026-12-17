/**
 * 2.139: orders in the shopper's language — the order remembers the language it was bought in (sf_order_lang, right after
 * sf_checkout_start; never stops the payment, logs a code only), and the cart and the checkout show the products' names in
 * the page's language (sf_item_names), marking only the names that fall back to the store's own.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { data, DataError } from '../../src/lib/data';
import { orderLangCode, recordOrderLang } from '../../src/lib/checkout';
import { lineName, namesIn } from '../../src/lib/i18n/item-names';
import { itemNamesFor } from '../../src/lib/item-names';
import { shopperName } from '../../src/components/OrderSummary';

const SRC = path.resolve(__dirname, '../../src');
const read = (p: string) => readFileSync(path.join(SRC, p), 'utf8');
const STORE = '00000000-0000-4000-8000-0000000000a1', ORDER = '00000000-0000-4000-8000-0000000000b1';
const ITEM_A = '00000000-0000-4000-8000-0000000000c1', ITEM_B = '00000000-0000-4000-8000-0000000000c2';

function capture() {
  const lines: unknown[][] = [];
  const old = console.warn;
  console.warn = (...a: unknown[]) => { lines.push(a); };
  return { lines, done: () => { console.warn = old; } };
}

test('2.139 namesIn: one language, only non-empty strings, trimmed; anything else is no name', () => {
  const raw = { [ITEM_A]: { en: ' Mug ', ar: 'كوب' }, [ITEM_B]: { ar: 'صحن' }, x: 'no', y: { en: '' }, z: { en: 3 } };
  assert.deepEqual(namesIn(raw, 'en'), { [ITEM_A]: 'Mug' });
  assert.deepEqual(namesIn(raw, 'ar'), { [ITEM_A]: 'كوب', [ITEM_B]: 'صحن' });
  for (const bad of [null, undefined, [], 'x', 3]) assert.deepEqual(namesIn(bad, 'en'), {});
});

test('2.139 lineName: the translated name, else the stored one (and only then `own` — marked with the store\'s language)', () => {
  const names = { [ITEM_A]: 'Mug' };
  assert.deepEqual(lineName(names, ITEM_A, 'ספל'), { name: 'Mug', own: false });
  assert.deepEqual(lineName(names, ITEM_B, 'צלחת'), { name: 'צלחת', own: true });
  assert.deepEqual(lineName(names, 'constructor', 'שם'), { name: 'שם', own: true }, 'never a key of Object');
});

test('2.139 itemNamesFor: nothing asked on a page in the store\'s own language; ids once, at most 200; a failure — no names', async () => {
  const old = data.itemNames;
  const asked: string[][] = [];
  try {
    data.itemNames = async (_s, items) => { asked.push(items); return { [ITEM_A]: { en: 'Mug' } }; };
    assert.deepEqual(await itemNamesFor({ storeId: STORE, lang: 'he', defaultLang: 'he' }, [ITEM_A]), {});
    assert.equal(asked.length, 0, 'the store\'s own language: as before, no call');
    assert.deepEqual(await itemNamesFor({ storeId: STORE, lang: 'en', defaultLang: 'he' }, []), {});
    assert.equal(asked.length, 0, 'an empty cart: no call');
    assert.deepEqual(await itemNamesFor({ storeId: STORE, lang: 'en', defaultLang: 'he' }, [ITEM_A, ITEM_A, ITEM_B]), { [ITEM_A]: 'Mug' });
    assert.deepEqual(asked.at(-1), [ITEM_A, ITEM_B]);
    const many = Array.from({ length: 250 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    await itemNamesFor({ storeId: STORE, lang: 'ar', defaultLang: 'he' }, many);
    assert.equal(asked.at(-1)!.length, 200);
    data.itemNames = async () => { throw new DataError('sf_item_names: 404'); };
    assert.deepEqual(await itemNamesFor({ storeId: STORE, lang: 'en', defaultLang: 'he' }, [ITEM_A]), {}, 'no function yet: the stored names');
  } finally {
    data.itemNames = old;
  }
});

test('2.139 recordOrderLang: calls sf_order_lang; a refusal or a failure never throws and logs its code only', async () => {
  const old = data.orderLang;
  const calls: unknown[][] = [];
  const log = capture();
  try {
    data.orderLang = async (...a) => { calls.push(a); return { ok: true, lang: 'en', changed: true }; };
    await recordOrderLang(STORE, ORDER, 'en');
    assert.deepEqual(calls, [[STORE, ORDER, 'en']]);
    assert.equal(log.lines.length, 0, 'recorded: nothing logged');
    data.orderLang = async () => ({ ok: false, error: 'state' });
    await recordOrderLang(STORE, ORDER, 'en');
    data.orderLang = async () => { throw new DataError('sf_order_lang: 404'); };
    await recordOrderLang(STORE, ORDER, 'ar');
    data.orderLang = async () => { throw Object.assign(new Error('relation … customer dana@example.com'), { code: '42883' }); };
    await recordOrderLang(STORE, ORDER, 'ar');
    data.orderLang = async () => { throw new Error('dana@example.com 050-1234567'); };
    await recordOrderLang(STORE, ORDER, 'ar');
    assert.deepEqual(log.lines, [['[order-lang]', 'state'], ['[order-lang]', '404'], ['[order-lang]', '42883'], ['[order-lang]', 'error']]);
    assert.ok(!JSON.stringify(log.lines).includes(ORDER), 'never the order');
  } finally {
    data.orderLang = old;
    log.done();
  }
  assert.equal(orderLangCode('lang'), 'lang');
  assert.equal(orderLangCode('Not A Code!'), 'error');
  assert.equal(orderLangCode(undefined), 'error');
});

test('2.139 the checkout: sf_order_lang right after the order is made, before the provider; only on a store with other languages', () => {
  const co = read('lib/checkout.ts');
  const start = co.indexOf('data.checkoutStart('), rec = co.indexOf('recordOrderLang(o.storeId, r.order.id, o.orderLang)'), page = co.indexOf('provider.createPage(');
  assert.ok(start > 0 && rec > start && page > rec, 'after sf_checkout_start succeeded, before the payment page');
  assert.match(co, /if \(o\.orderLang\) await recordOrderLang/, 'not asked: not called');
  const route = read('app/site/[host]/api/checkout/route.ts');
  assert.match(route, /orderLang: site\.languages\.length > 1 && site\.languages\.includes\(pageLang\) \? pageLang : undefined/);
  // the provider's line: still the store's own language and name (2.136 review); language_code — not sent (not verified)
  assert.match(route, /\blang: site\.defaultLang,/);
  assert.doesNotMatch(read('lib/pay/payplus.ts'), /language_code/);
});

test('2.139 the cart and the checkout use the translated names; the order\'s page marks its names as in 2.136', () => {
  for (const p of ['app/site/[host]/cart/page.tsx', 'app/site/[host]/checkout/page.tsx']) assert.match(read(p), /itemNamesFor\(site, cart\.lines\.map\(\(l\) => l\.item\)\)/, p);
  const cart = read('components/CartView.tsx');
  assert.match(cart, /langAttrs\(n\.own \? nameLang : undefined\)/, 'only a name that falls back is marked');
  assert.doesNotMatch(cart, /from '@\/lib\/item-names'|from '\.\.\/lib\/data'|lib\/data'/, 'the browser component never imports the data layer');
  assert.doesNotMatch(read('lib/i18n/item-names.ts'), /from '\.\.\/data'/);
  assert.match(read('components/OrderSummary.tsx'), /nameLang \? <span \{\.\.\.langAttrs\(nameLang\)\}>/);
});

test('2.139 the order page: shopper_name (sf_order_view, migration 8000) only on a page in the order\'s own language', () => {
  assert.equal(shopperName({ lang: 'en' }, { shopper_name: ' Mug ' }, 'en', 'he'), 'Mug');
  assert.equal(shopperName({ lang: 'en' }, { shopper_name: 'Mug' }, 'ar', 'he'), '', 'an English name never on /ar');
  assert.equal(shopperName({ lang: 'en' }, { shopper_name: 'Mug' }, 'he', undefined), '', 'the store\'s own page: the stored name, as before');
  assert.equal(shopperName({}, {}, 'en', 'he'), '', 'before the migration: no key — as before');
  assert.equal(shopperName({ lang: 'en' }, { shopper_name: '' }, 'en', 'he'), '');
});
