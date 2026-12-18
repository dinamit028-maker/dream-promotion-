/**
 * 2.133 — a local business for Google (settings.business, lib/business.ts): the type the owner chose replaces Organization on
 * the home page, with hours, area, map, price range and profiles; nothing set = exactly the Organization of before. The hours
 * show in the footer and the contact section (Hebrew days, Sunday first). And a linked rich card's picture: its own words when
 * they add to the title (RichText cardAlt — the home gallery's rule).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BUSINESS_TYPES, businessOf, daysLabel, hoursRows } from '../../src/lib/business';
import { orgJsonLd, socialLinks } from '../../src/lib/seo';
import { resolveTheme } from '../../src/lib/theme';
import { jsonForScript } from '../../src/lib/csp';
import { JsonLd } from '../../src/components/ui';
import { OpeningHours } from '../../src/components/chrome';
import { cardAlt } from '../../src/components/RichText';

const store = (more: Record<string, unknown> = {}) => ({
  name: 'סטודיו לדוגמה', logo_url: 'https://cdn.example.test/logo.png', og_image_url: '', country: 'IL', lang: 'he',
  contact: { phone: '03-5550000', whatsapp: '', email: 'hello@example.test', address: 'רחוב הדוגמה 1' },
  legal: { name: '', number: '', number_kind: '', address: 'רחוב החברה 9, חולון' },
  menus: { main: [], footer: [] }, ...more,
});
const site = (settings: unknown, more: Record<string, unknown> = {}) =>
  ({ origin: 'https://shop.example.test', store: store(more), theme: resolveTheme('kit', settings) }) as any;
const first = (s: any) => orgJsonLd(s)['@graph'][0] as any;
const HOURS = [{ days: ['Su', 'Mo', 'Tu', 'We', 'Th'], opens: '09:00', closes: '19:00' }, { days: ['Fr'], opens: '08:30', closes: '13:00' }];

test('absent, empty or junk business settings: no business, and the Organization exactly as before', () => {
  const before = orgJsonLd({ origin: 'https://shop.example.test', store: store() } as any);
  for (const raw of [undefined, null, {}, { type: 'Bakery' }, { type: 7, hours: 'all day' }, { hours: [{ days: ['Xx'], opens: '9', closes: '10' }] }, []]) {
    const s = site(raw === undefined ? {} : { business: raw });
    assert.equal(s.theme.business, null, JSON.stringify(raw));
    assert.deepEqual(orgJsonLd(s), before, JSON.stringify(raw));
    assert.equal(first(s)['@type'], 'Organization');
  }
});

test('every type of the list is the @type, at the Organization\'s @id (the WebSite\'s publisher)', () => {
  for (const type of BUSINESS_TYPES) {
    const g = orgJsonLd(site({ business: { type } }))['@graph'] as any[];
    assert.equal(g[0]['@type'], type);
    assert.equal(g[0]['@id'], 'https://shop.example.test/#org');
    assert.equal(g[1].publisher['@id'], g[0]['@id']);
  }
});

test('the whole business: name, site, logo, phone, the shop\'s address (the area is never its locality), hours, area, price, map', () => {
  const o = first(site({ business: { type: 'HairSalon', hours: HOURS, area: '  רמת אביב,   תל אביב ', mapUrl: 'https://maps.example.test/?q=1', priceRange: '₪₪' } }));
  assert.deepEqual(o, {
    '@type': 'HairSalon', '@id': 'https://shop.example.test/#org', name: 'סטודיו לדוגמה', url: 'https://shop.example.test/',
    logo: 'https://cdn.example.test/logo.png', image: 'https://cdn.example.test/logo.png', telephone: '+97235550000', email: 'hello@example.test',
    address: { '@type': 'PostalAddress', streetAddress: 'רחוב הדוגמה 1', addressCountry: 'IL' },
    openingHoursSpecification: [
      { '@type': 'OpeningHoursSpecification', dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Sunday'], opens: '09:00', closes: '19:00' },
      { '@type': 'OpeningHoursSpecification', dayOfWeek: ['Friday'], opens: '08:30', closes: '13:00' },
    ],
    areaServed: 'רמת אביב, תל אביב', priceRange: '₪₪', hasMap: 'https://maps.example.test/?q=1',
  });
});

test('only what is filled: no address, no phone, no area — none of their keys; the legal company name as legalName', () => {
  const o = first(site({ business: { type: 'Store' } }, { contact: { phone: '', whatsapp: '', email: '', address: '' }, legal: { name: 'חברה לדוגמה בע"מ', number: '', number_kind: '', address: '' } }));
  assert.equal(o.legalName, 'חברה לדוגמה בע"מ');
  for (const k of ['address', 'telephone', 'email', 'openingHoursSpecification', 'areaServed', 'priceRange', 'hasMap', 'sameAs']) assert.ok(!(k in o), k);
});

test('hours: HH:MM, closes ≠ opens, known days once each — a bad row is dropped, at most 7 rows', () => {
  const b = businessOf({ type: 'DaySpa', hours: [
    { days: ['Mo', 'Mo', 'Zz'], opens: '10:00', closes: '18:00' }, { days: ['Tu'], opens: '18:00', closes: '18:00' },
    { days: ['We'], opens: '9:00', closes: '12:00' }, { days: [], opens: '09:00', closes: '12:00' }, { days: ['Th'], opens: '24:00', closes: '25:00' },
    { days: ['Fr'], opens: '10:00', closes: '10:00' }, 'x', null,
  ] })!;
  assert.deepEqual(b.hours, [{ days: ['Mo'], opens: '10:00', closes: '18:00' }]);
  const many = businessOf({ hours: Array.from({ length: 12 }, () => ({ days: ['Mo'], opens: '09:00', closes: '10:00' })) })!;
  assert.equal(many.hours.length, 7);
  assert.equal(many.type, null, 'hours with no type: the footer shows them, Google gets no business');
  assert.equal(first(site({ business: { hours: HOURS } }))['@type'], 'Organization');
});

test('hours past midnight: closes before opens = the next day — kept, in Google\'s data and in the footer as written', () => {
  const b = businessOf({ type: 'LocalBusiness', hours: [{ days: ['Th', 'Fr'], opens: '20:00', closes: '02:00' }, { days: ['Sa'], opens: '22:00', closes: '00:00' }] })!;
  assert.deepEqual(b.hours, [{ days: ['Th', 'Fr'], opens: '20:00', closes: '02:00' }, { days: ['Sa'], opens: '22:00', closes: '00:00' }]);
  assert.deepEqual(hoursRows(b), [{ days: 'חמישי, שישי', time: '20:00–02:00' }, { days: 'שבת', time: '22:00–00:00' }]);
  const o = first(site({ business: { type: 'LocalBusiness', hours: b.hours } }));
  assert.deepEqual(o.openingHoursSpecification[0], { '@type': 'OpeningHoursSpecification', dayOfWeek: ['Thursday', 'Friday'], opens: '20:00', closes: '02:00' });
  assert.equal(businessOf({ hours: [{ days: ['Mo'], opens: '09:00', closes: '09:00' }] }), null, 'the same time is not a range');
});

test('one valid value is enough: a map link, an area or a price range alone is kept (the footer\'s map link shows)', () => {
  assert.deepEqual(businessOf({ mapUrl: 'https://maps.example.test/?q=1' }), { type: null, hours: [], area: '', mapUrl: 'https://maps.example.test/?q=1', priceRange: '' });
  assert.equal(businessOf({ area: 'צפון' })!.area, 'צפון');
  assert.equal(businessOf({ priceRange: '₪₪' })!.priceRange, '₪₪');
  for (const nothing of [undefined, null, {}, { type: 'Bakery', mapUrl: 'http://x.test', area: '   ' }]) assert.equal(businessOf(nothing), null, JSON.stringify(nothing));
  assert.equal(first(site({ business: { mapUrl: 'https://maps.example.test/' } }))['@type'], 'Organization', 'no type: Google still gets the Organization');
});

test('a map link: https only; area and price range: one line, cut to their length', () => {
  for (const bad of ['http://maps.example.test', 'javascript:alert(1)', '/map', 'https://a.test/"><script>', `https://a.test/${'x'.repeat(400)}`]) {
    assert.equal(businessOf({ type: 'Store', mapUrl: bad })!.mapUrl, '', bad);
  }
  const b = businessOf({ type: 'Store', area: 'א'.repeat(90), priceRange: '₪₪₪₪₪₪₪₪₪₪₪₪' })!;
  assert.equal(b.area.length, 60);
  assert.equal(b.priceRange.length, 10);
});

test('escaping: words that try to close the script tag stay inside it', () => {
  const s = site({ business: { type: 'LocalBusiness', area: '</script><script>alert(1)</script>', priceRange: '<b>&' } });
  const html = renderToStaticMarkup(h(JsonLd, { data: orgJsonLd(s) }));
  assert.equal(html.match(/<\/script>/g)?.length, 1, 'only the tag\'s own end');
  assert.ok(!html.includes('<script>alert'));
  const json = html.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
  assert.equal(json, jsonForScript(orgJsonLd(s)));
  const back = JSON.parse(json);
  assert.equal(back['@graph'][0].areaServed, '</script><script>alert(1)</script>', 'and it parses back to the same words');
});

test('sameAs: only https profile links from the store\'s menus, once each', () => {
  const menus = { main: [{ label: 'אינסטגרם', href: 'https://www.instagram.com/example.studio' }, { label: 'דף', href: '/pages/about' }],
    footer: [{ label: 'פייסבוק', href: 'https://facebook.com/example.studio' }, { label: 'שוב', href: 'https://www.instagram.com/example.studio' },
      { label: 'לא', href: 'http://tiktok.com/@x' }, { label: 'בית', href: 'https://instagram.com/' }, { label: 'אחר', href: 'https://evil.example/instagram.com' }] };
  assert.deepEqual(socialLinks(store({ menus }) as any), ['https://www.instagram.com/example.studio', 'https://facebook.com/example.studio']);
  assert.deepEqual(first(site({ business: { type: 'NailSalon' } }, { menus })).sameAs, ['https://www.instagram.com/example.studio', 'https://facebook.com/example.studio']);
});

test('the hours in Hebrew: Sunday first, three days in a row as a range', () => {
  assert.equal(daysLabel(['Mo', 'Tu', 'We', 'Th', 'Su']), 'ראשון–חמישי');
  assert.equal(daysLabel(['Mo', 'We']), 'שני, רביעי');
  assert.equal(daysLabel(['Su', 'Mo', 'We', 'Th', 'Fr']), 'ראשון, שני, רביעי–שישי');
  assert.deepEqual(hoursRows(businessOf({ hours: HOURS })), [{ days: 'ראשון–חמישי', time: '09:00–19:00' }, { days: 'שישי', time: '08:30–13:00' }]);
  assert.deepEqual(hoursRows(null), []);
});

test('the footer\'s hours: a heading and a list of terms; nothing at all without hours', () => {
  assert.equal(renderToStaticMarkup(h(OpeningHours, { business: null, id: 'f-hours' })), '');
  assert.equal(renderToStaticMarkup(h(OpeningHours, { business: businessOf({ type: 'Store' }), id: 'f-hours' })), '');
  const html = renderToStaticMarkup(h(OpeningHours, { business: businessOf({ hours: HOURS }), id: 'f-hours' }));
  assert.match(html, /<h3 id="f-hours" class="hours-title">שעות פתיחה<\/h3><dl class="hours-list">/);
  assert.match(html, /<dt>ראשון–חמישי<\/dt><dd><bdi dir="ltr">09:00–19:00<\/bdi><\/dd>/);
  assert.ok(!/style=/.test(html));
});

test('a design-only kit preview keeps the store\'s own business details', async () => {
  const { previewTheme } = await import('../../src/lib/kit-preview');
  const kits = Object.keys((await import('../../src/lib/kit-designs.json')).default as Record<string, unknown>);
  const t = previewTheme('kit', { business: { type: 'HairSalon', hours: HOURS } }, { kit: kits[0], mode: 'design' } as any, 'סטודיו');
  assert.equal(t.business?.type, 'HairSalon');
  assert.equal(t.business?.hours.length, 2);
});

test('a rich card\'s picture: a linked card says its own words only when they add to the title; a plain card — as written', () => {
  const img = (alt: string) => ({ src: 'https://cdn.example.test/a.webp', widths: [400], alt });
  assert.equal(cardAlt({ title: 'הסרת שיער', image: img('') }, true), '');
  assert.equal(cardAlt({ title: 'הסרת שיער', image: img('הסרת שיער') }, true), '', 'the title is read already — never twice');
  assert.equal(cardAlt({ title: 'הסרת שיער', image: img('  מכשיר לייזר בחדר הטיפולים ') }, true), 'מכשיר לייזר בחדר הטיפולים');
  assert.equal(cardAlt({ title: 'הסרת שיער', image: img('מכשיר לייזר') }, false), 'מכשיר לייזר');
  assert.equal(cardAlt({ title: 'הסרת שיער', image: null }, true), '');
});
