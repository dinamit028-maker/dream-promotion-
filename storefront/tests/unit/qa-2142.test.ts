/** QA 2.142 — privacy line under forms, category row, view_item. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { hasPrivacy } from '../../src/lib/links';
import { resetTrackForTests, track } from '../../src/lib/track';
import { CollectionNav } from '../../src/components/listing';
import { LeadForm } from '../../src/components/LeadForm';
import { I18nProvider } from '../../src/lib/i18n/client';

test('hasPrivacy: true with a privacy policy, false without it, false when policies is missing', () => {
  assert.equal(hasPrivacy({ policies: [{ policy: 'terms' }, { policy: 'privacy' }] } as any), true);
  assert.equal(hasPrivacy({ policies: [{ policy: 'terms' }] } as any), false);
  assert.equal(hasPrivacy({ policies: [] } as any), false);
  assert.equal(hasPrivacy({} as any), false);
  assert.equal(hasPrivacy({ policies: null } as any), false);
});

test('track view_item: exact gtag and fbq calls, nothing else leaks, dedupe by item', () => {
  resetTrackForTests();
  const calls: unknown[][] = [];
  const g = globalThis as any;
  g.location = { pathname: '/products/laser-x' };
  g.window = { gtag: (...a: unknown[]) => calls.push(['ga', ...a]), fbq: (...a: unknown[]) => calls.push(['fb', ...a]) };
  assert.equal(track('view_item', { item: 'laser-x' }, 0), true);
  assert.equal(track('view_item', { item: 'laser-x' }, 500), false, 'same product within 2s');
  assert.equal(track('view_item', { item: 'other' }, 600), true, 'another product');
  assert.equal(track('view_item', { item: 'laser-x' }, 2500), true, 'later again');
  assert.deepEqual(calls, [
    ['ga', 'event', 'view_item', { page_path: '/products/laser-x', items: [{ item_id: 'laser-x' }] }],
    ['fb', 'track', 'ViewContent', { content_ids: ['laser-x'], content_type: 'product' }],
    ['ga', 'event', 'view_item', { page_path: '/products/laser-x', items: [{ item_id: 'other' }] }],
    ['fb', 'track', 'ViewContent', { content_ids: ['other'], content_type: 'product' }],
    ['ga', 'event', 'view_item', { page_path: '/products/laser-x', items: [{ item_id: 'laser-x' }] }],
    ['fb', 'track', 'ViewContent', { content_ids: ['laser-x'], content_type: 'product' }],
  ]);
  for (const c of calls) {
    const p = c[3] as Record<string, unknown>;
    assert.ok(Object.keys(p).every((k) => ['page_path', 'items', 'content_ids', 'content_type'].includes(k)), 'no other param');
    assert.ok(!('form' in p) && !('content_category' in p) && !('item' in p));
  }
  delete g.window; delete g.location;
});

test('track: a form event still has no item shape (no regression)', () => {
  resetTrackForTests();
  const calls: unknown[][] = [];
  const g = globalThis as any;
  g.location = { pathname: '/' };
  g.window = { gtag: (...a: unknown[]) => calls.push(a), fbq: (...a: unknown[]) => calls.push(a) };
  track('generate_lead', { form: 'contact' }, 0);
  assert.deepEqual(calls, [['event', 'generate_lead', { page_path: '/', form: 'contact' }], ['track', 'Lead', { content_category: 'contact' }]]);
  delete g.window; delete g.location;
});

const nav = (items: any[], current: string, lang: any = 'en', prefix = '/en') =>
  renderToStaticMarkup(h(CollectionNav, { items, current, lang, hrefOf: (p: string) => prefix + p }));

test('CollectionNav: fewer than 2 items renders nothing', () => {
  assert.equal(nav([], 'all'), '');
  assert.equal(nav([{ slug: 'a', title: 'A' }], 'a'), '');
});

test('CollectionNav: "all" first, current marked, /en hrefs, untranslated title carries lang/dir', () => {
  const html = nav([{ slug: 'serums', title: 'Serums' }, { slug: 'קרמים', title: 'קרמים', lang: 'he' }], 'serums');
  assert.match(html, /<nav class="cat-nav" aria-label="Categories">/);
  const links = [...html.matchAll(/<a [^>]*>[^<]*<\/a>/g)].map((m) => m[0]);
  assert.equal(links.length, 3);
  assert.match(links[0], /href="\/en\/collections\/all"/);
  assert.match(links[0], />All products</);
  assert.doesNotMatch(links[0], /aria-current/);
  assert.match(links[1], /href="\/en\/collections\/serums"/);
  assert.match(links[1], /aria-current="page"/);
  assert.match(links[1], /chip chip-on/);
  assert.doesNotMatch(links[1], /lang=/);
  assert.match(links[2], /href="\/en\/collections\/%D7%A7%D7%A8%D7%9E%D7%99%D7%9D"/);
  assert.match(links[2], /lang="he"/);
  assert.match(links[2], /dir="rtl"/);
  assert.equal((html.match(/aria-current/g) ?? []).length, 1);
});

test('CollectionNav: on "all" the first link is current; Hebrew label', () => {
  const html = nav([{ slug: 'a', title: 'א' }, { slug: 'b', title: 'ב' }], 'all', 'he', '');
  assert.match(html, /aria-label="קטגוריות"/);
  assert.match(html, /<a class="chip chip-on" href="\/collections\/all" aria-current="page">כל המוצרים<\/a>/);
});

const form = (privacy: boolean | undefined, lang: any = 'en', prefix: string = '/en') =>
  renderToStaticMarkup(h(I18nProvider, { lang, prefix, children: h(LeadForm, { kind: 'contact', ...(privacy === undefined ? {} : { privacy }) }) }));

test('LeadForm privacy: the line links to /policies/privacy in the page language; without it, no link', () => {
  const on = form(true);
  assert.match(on, /<p class="lead-privacy">The details you send are handled according to our <a href="\/en\/policies\/privacy">Privacy Policy<\/a>\.<\/p>/);
  assert.ok(on.indexOf('type="submit"') < on.indexOf('lead-privacy'), 'under the button');
  assert.doesNotMatch(form(false), /lead-privacy|policies\/privacy/);
  assert.doesNotMatch(form(undefined), /lead-privacy|policies\/privacy/);
  const he = form(true, 'he', '');
  assert.match(he, /href="\/policies\/privacy">מדיניות הפרטיות<\/a>/);
  const ar = form(true, 'ar', '/ar');
  assert.match(ar, /href="\/ar\/policies\/privacy">سياسة الخصوصية<\/a>/);
});
