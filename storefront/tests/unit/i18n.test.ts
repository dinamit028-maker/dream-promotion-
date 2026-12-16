/**
 * 2.134: the site's own words in Hebrew, English and Arabic (lib/i18n/). Every dictionary has the same keys as Hebrew (the
 * source of truth — Dict), no empty value, the same functions taking the same values, and no Hebrew letter in English or Arabic;
 * prices, numbers, dates and weekdays in each language (Latin digits in Arabic); Hebrew exactly as before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DICTS, getT, clientT } from '../../src/lib/i18n/t';
import { he } from '../../src/lib/i18n/dict/he';
import { heClient } from '../../src/lib/i18n/dict/he.client';
import { BCP47, dirOf, intlLocale, langOf, NATIVE_NAMES, OG_LOCALE, SUPPORTED } from '../../src/lib/i18n/langs';
import { formatDate, formatMoney, formatNumber, plural, weekdayName } from '../../src/lib/i18n/format';
import { DAY_HE, DAYS, daysLabel, hoursRows } from '../../src/lib/business';
import { legalNumberLabel, money, pageMessage, productMessage, quoteTierRows, stockLabel } from '../../src/lib/format';
import { minQtyLabel, quoteMessage } from '../../src/lib/showcase';
import { FIELD_ERRORS, LEAD_ERRORS, LEAD_SENT } from '../../src/lib/leads';
import { a11yStatement } from '../../src/lib/a11y-statement';
import { STICKY_CTA_TEXT } from '../../src/lib/theme';

const HEBREW = /[\u0590-\u05FF]/;
const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/;
type Tree = Record<string, unknown>;
const ARGS = [7, 13];

/** every leaf of a dictionary: [path, value] */
function leaves(o: unknown, at = ''): [string, unknown][] {
  if (o && typeof o === 'object' && !Array.isArray(o)) return Object.entries(o as Tree).flatMap(([k, v]) => leaves(v, at ? `${at}.${k}` : k));
  if (Array.isArray(o)) return o.flatMap((v, i) => leaves(v, `${at}[${i}]`));
  return [[at, o]];
}
/** a function's text for sample values (7, 13 — numbers read as text where a name is expected) */
const call = (f: unknown, args = ARGS) => (f as (...a: unknown[]) => string)(...args.slice(0, (f as () => string).length));

test('every language has exactly the keys of Hebrew, and the same kind of value at each', () => {
  const base = new Map(leaves(he));
  for (const lang of SUPPORTED) {
    const mine = new Map(leaves(DICTS[lang]));
    assert.deepEqual([...mine.keys()].sort(), [...base.keys()].sort(), `${lang}: the same keys as he`);
    for (const [k, v] of base) assert.equal(typeof mine.get(k), typeof v, `${lang}.${k}: the same kind of value`);
  }
});

test('no empty value, no "undefined" / "NaN" from a function, and no Hebrew letter in English or Arabic', () => {
  for (const lang of SUPPORTED) {
    for (const [k, v] of leaves(DICTS[lang])) {
      const outs = typeof v === 'function' ? [0, 1, 2, 3, 7, 11, 13, 100].map((n) => call(v, [n, n + 1])) : [v];
      for (const o of outs) {
        assert.equal(typeof o, 'string', `${lang}.${k}`);
        assert.ok((o as string).trim().length > 0, `${lang}.${k} is empty`);
        assert.doesNotMatch(o as string, /undefined|NaN|\[object/, `${lang}.${k}`);
        if (lang !== 'he') assert.doesNotMatch(o as string, HEBREW, `${lang}.${k} has a Hebrew letter: ${o}`);
      }
    }
  }
  // the files themselves too (a comment included)
  for (const f of ['en.ts', 'ar.ts']) {
    const src = readFileSync(path.resolve(__dirname, '../../src/lib/i18n/dict', f), 'utf8');
    assert.doesNotMatch(src, HEBREW, `${f} has a Hebrew letter`);
  }
});

test('the same functions, taking the same values: what Hebrew puts in its text, every language puts in its own', () => {
  for (const [k, v] of leaves(he)) {
    if (typeof v !== 'function') continue;
    const used = ARGS.slice(0, v.length).filter((a) => call(v).includes(String(a)));
    for (const lang of SUPPORTED) {
      const f = new Map(leaves(DICTS[lang])).get(k);
      assert.equal((f as () => string).length, v.length, `${lang}.${k}: the same number of values`);
      for (const a of used) assert.ok(call(f).includes(String(a)), `${lang}.${k}: says ${a} — ${call(f)}`);
    }
  }
});

test('counts: each language\'s own plural forms (Intl.PluralRules), the number in Latin digits', () => {
  assert.equal(getT('en').catalog.count(1), 'One product');
  assert.equal(getT('en').catalog.count(2), '2 products');
  assert.equal(getT('en').catalog.count(0), '0 products');
  const ar = getT('ar').catalog.count;
  assert.equal(ar(1), 'منتج واحد');
  assert.equal(ar(2), 'منتجان');
  assert.equal(ar(3), '3 منتجات');
  assert.equal(ar(11), '11 منتجًا');
  assert.equal(ar(100), '100 منتج');
  assert.equal(new Set([0, 1, 2, 3, 11, 100].map(ar)).size, 6, 'six forms in Arabic');
  assert.equal(plural('he', 1, { one: 'a', other: 'b' }), 'a');
  assert.equal(plural('ar', 5, { other: 'x' }), 'x', 'a missing form: "other"');
  // Hebrew as it always was
  assert.equal(getT('he').catalog.count(1), 'מוצר אחד');
  assert.equal(getT('he').catalog.count(5), '5 מוצרים');
  assert.equal(getT('en').client.quote.minQty(1000), 'Minimum 1,000 units');
  assert.doesNotMatch(getT('ar').client.quote.minQty(1000), ARABIC_DIGITS);
});

test('the languages: direction, names, BCP 47, Open Graph, Intl', () => {
  assert.deepEqual([...SUPPORTED], ['he', 'en', 'ar']);
  assert.equal(dirOf('he'), 'rtl');
  assert.equal(dirOf('ar'), 'rtl');
  assert.equal(dirOf('en'), 'ltr');
  assert.equal(langOf('fr'), 'he', 'an unknown language: Hebrew');
  assert.equal(langOf(undefined), 'he');
  assert.equal(langOf('ar'), 'ar');
  assert.deepEqual(OG_LOCALE, { he: 'he_IL', en: 'en_US', ar: 'ar_AR' });
  assert.equal(BCP47.he, 'he-IL', 'as the site always wrote it');
  assert.equal(NATIVE_NAMES.he, 'עברית');
  assert.equal(NATIVE_NAMES.ar, 'العربية');
  assert.match(intlLocale('ar'), /-u-nu-latn$/);
  assert.equal(getT('xx'), getT('he'));
  assert.equal(clientT('en'), getT('en').client, 'the browser\'s part is the dictionary\'s own');
});

test('prices: the shekel in he-IL / en-IL / ar-IL, Latin digits, a foreign currency with its code — Hebrew byte for byte as before', () => {
  const old = (n: number) => new Intl.NumberFormat('he-IL', { style: 'currency', currency: 'ILS', minimumFractionDigits: Math.round(n * 100) % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 }).format(n);
  for (const n of [0, 12, 12.5, 1200, 99999.99]) assert.equal(formatMoney(n, 'ILS', 'he'), old(n));
  assert.equal(money(12), formatMoney(12, 'ILS', 'he'));
  assert.equal(formatMoney(1200, 'ILS', 'en'), '₪1,200');
  assert.equal(formatMoney(12.5, 'ILS', 'en'), '₪12.50');
  for (const lang of SUPPORTED) {
    const p = formatMoney(1234.5, 'ILS', lang);
    assert.match(p, /1,234\.50/, `${lang}: ${p}`);
    assert.match(p, /₪/);
    assert.doesNotMatch(p, /ILS/);
    assert.doesNotMatch(p, ARABIC_DIGITS);
    assert.match(formatMoney(5.5, 'USD', lang), /USD/, `${lang}: the code of a foreign currency`);
    assert.equal(formatMoney(5, 'CAD', lang).match(/CAD/g)?.length, 1, 'never twice');
    assert.equal(formatMoney(null, 'ILS', lang), '');
  }
  assert.equal(formatMoney(5.5, 'USD', 'en'), '$5.50 USD');
  assert.equal(formatNumber(1000, 'ar'), '1,000');
  assert.equal(quoteTierRows({ currency: '', tiers: [{ min: 1000, price: 4 }] }, 'ILS', 'en')[0].qty, '1,000+');
});

test('dates and weekdays in Israel\'s time — the Hebrew names as the site always showed them', () => {
  // 23:30 UTC is already the next day in Jerusalem
  assert.equal(formatDate('2026-10-16T23:30:00Z', 'he'), new Date('2026-10-17T12:00:00Z').toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' }));
  assert.match(formatDate('2026-10-16T23:30:00Z', 'ar'), /17/);
  assert.doesNotMatch(formatDate('2026-10-16T23:30:00Z', 'ar'), ARABIC_DIGITS);
  assert.match(formatDate('2026-10-16T23:30:00Z', 'en'), /17/);
  assert.equal(formatDate('not a date', 'en'), '');
  const before = { Su: 'ראשון', Mo: 'שני', Tu: 'שלישי', We: 'רביעי', Th: 'חמישי', Fr: 'שישי', Sa: 'שבת' };
  assert.deepEqual(DAY_HE, before, 'Intl gives the very names of 2.133');
  for (const d of DAYS) assert.equal(weekdayName(d, 'he'), before[d]);
  assert.equal(weekdayName('Su', 'en'), 'Sunday');
  assert.equal(weekdayName('Fr', 'ar'), 'الجمعة');
  assert.equal(daysLabel(['Mo', 'Tu', 'We', 'Th', 'Su'], 'en'), 'Sunday–Thursday');
  assert.equal(daysLabel(['Mo', 'We'], 'en'), 'Monday, Wednesday');
  assert.equal(daysLabel(['Mo', 'We'], 'ar'), 'الاثنين، الأربعاء', 'the Arabic comma');
  assert.equal(daysLabel(['Mo', 'We']), 'שני, רביעי');
  assert.deepEqual(hoursRows({ type: null, hours: [{ days: ['Fr'], opens: '08:30', closes: '13:00' }], area: '', mapUrl: '', priceRange: '' }, 'en'),
    [{ days: 'Friday', time: '08:30–13:00' }]);
});

test('the shared helpers speak the store\'s language — Hebrew by default, exactly as before', () => {
  assert.equal(stockLabel(false, 3), 'אזל המלאי');
  assert.equal(stockLabel(true, 4, 'en'), 'Only 4 left in stock');
  assert.equal(stockLabel(true, null, 'ar'), 'متوفر في المخزون');
  assert.equal(pageMessage('Brows'), 'היי, אשמח לפרטים על Brows');
  assert.equal(pageMessage('Brows', 'en'), 'Hi, I\'d like more details about Brows');
  assert.equal(productMessage({ name: 'Bag' }, { options: ['M', 'Black', ''] }, 'https://x/p', 'en'), 'Hi, I\'d like more details about Bag (M / Black)\nhttps://x/p');
  assert.equal(minQtyLabel(1000), 'מינימום 1,000 יח׳');
  assert.equal(minQtyLabel(1000, 'en'), 'Minimum 1,000 units');
  assert.match(quoteMessage({ name: 'Box', brand: 'Aurelle' }, 'FollowMe', 'ar'), /"Box" \(Aurelle\).*FollowMe/);
  assert.equal(legalNumberLabel('company'), 'ח.פ.');
  assert.equal(legalNumberLabel('company', 'en'), 'Company No.');
  assert.equal(legalNumberLabel('ein', 'ar'), 'EIN');
  // the lead form's Hebrew words are the dictionary's (the server answers with them until 2.135)
  assert.equal(FIELD_ERRORS, heClient.lead.fields);
  assert.equal(LEAD_ERRORS, heClient.lead.errors);
  assert.equal(LEAD_SENT, heClient.lead.sent);
  assert.deepEqual(Object.keys(getT('ar').client.lead.errors).sort(), Object.keys(LEAD_ERRORS).sort());
  // the WhatsApp bar's default words: Hebrew = theme.ts (and the dashboard's copy)
  assert.equal(he.shell.stickyCta, STICKY_CTA_TEXT);
});

test('the accessibility statement in English and Arabic: the same facts, the same parts, no Hebrew — Hebrew unchanged', () => {
  const facts = { name: ' Follow Me ', phone: '0503566969', whatsapp: '972503566969', email: 'a@b.co', widget: true };
  const hebrew = a11yStatement(facts);
  assert.equal(a11yStatement(facts, 'he'), hebrew);
  assert.match(hebrew, /^## נגישות באתר/);
  for (const lang of ['en', 'ar'] as const) {
    const s = a11yStatement(facts, lang);
    assert.doesNotMatch(s, HEBREW, lang);
    assert.equal(s.match(/^## /gm)?.length, hebrew.match(/^## /gm)?.length, `${lang}: the same headings`);
    assert.equal(s.match(/^- /gm)?.length, 6, `${lang}: the menu's six choices`);
    assert.match(s, /\u20660503566969\u2069/, `${lang}: the phone as its own run`);
    assert.match(s, /Follow Me/);
    assert.match(s, /a@b\.co/);
    assert.equal(a11yStatement({ ...facts, widget: false }, lang).match(/^- /gm), null, `${lang}: no menu, no list`);
    assert.doesNotMatch(s, /fully accessible|complies|متوافق|يتوافق/i, `${lang}: never a claim that was not checked`);
  }
});
