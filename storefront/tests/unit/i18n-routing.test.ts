/**
 * 2.136 — a site in more than one language: the proxy's prefix (/en, /ar), the links of a page in its language, the
 * alternates of its metadata, and where a gone address moved (the redirects' order). A single-language store: exactly as before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { proxy } from '../../src/proxy';
import { alternatesFor, href, langPath, prefixOf, redirectTarget, splitLang, translatedIn, withPrefix, type LangSite } from '../../src/lib/i18n/paths';
import { SHORT_NAMES, storeLanguages } from '../../src/lib/i18n/langs';

const run = (path: string, headers: Record<string, string> = {}) =>
  proxy(new NextRequest(`https://shop.example.com${path}`, { headers: { host: 'shop.example.com', 'x-forwarded-proto': 'https', ...headers } }));
const forwarded = (res: Response, name: string) => res.headers.get(`x-middleware-request-${name}`);
const rewrite = (res: Response) => new URL(res.headers.get('x-middleware-rewrite') ?? 'http://x/').pathname;

const single: LangSite = { lang: 'he', defaultLang: 'he', languages: ['he'], prefix: '' };
const heHome: LangSite = { lang: 'he', defaultLang: 'he', languages: ['he', 'en', 'ar'], prefix: '' };
const en: LangSite = { lang: 'en', defaultLang: 'he', languages: ['he', 'en', 'ar'], prefix: '/en' };
const ar: LangSite = { lang: 'ar', defaultLang: 'he', languages: ['he', 'en', 'ar'], prefix: '/ar' };

test('splitLang: /en, /ar and /he come off a page\'s address; the servers and the files for machines keep theirs', () => {
  assert.deepEqual(splitLang('/en'), { lang: 'en', path: '/' });
  assert.deepEqual(splitLang('/en/'), { lang: 'en', path: '/' });
  assert.deepEqual(splitLang('/ar/products/%D7%90'), { lang: 'ar', path: '/products/%D7%90' });
  assert.deepEqual(splitLang('/he/cart'), { lang: 'he', path: '/cart' });
  for (const p of ['/', '/english', '/enx/a', '/products/en', '/EN/a', '/fr/a']) assert.deepEqual(splitLang(p), { lang: null, path: p }, p);
  for (const p of ['/en/api/cart', '/ar/sitemap.xml', '/en/robots.txt', '/en/feeds/google.xml', '/en/s/shop', '/en/orders/abc/document'])
    assert.deepEqual(splitLang(p), { lang: null, path: p }, `${p}: never a language`);
  assert.deepEqual(splitLang('/en/orders/abc'), { lang: 'en', path: '/orders/abc' }, 'the order page is a page');
});

test('the proxy: /en/… is the page without the prefix, its language and path in its own headers; a request cannot bring them', () => {
  const r = run('/en/products/bag?variant=1');
  assert.equal(rewrite(r), '/site/shop.example.com/products/bag');
  assert.equal(forwarded(r, 'x-sf-lang'), 'en');
  assert.equal(forwarded(r, 'x-sf-lpath'), '/products/bag?variant=1');
  assert.equal(forwarded(r, 'x-sf-path'), '/en/products/bag?variant=1', 'the address as asked (the 308 of www keeps it)');
  assert.equal(rewrite(run('/ar')), '/site/shop.example.com');
  const plain = run('/products/bag', { 'x-sf-lang': 'en', 'x-sf-lpath': '/evil' });
  assert.equal(rewrite(plain), '/site/shop.example.com/products/bag', 'no prefix: exactly as before');
  assert.equal(forwarded(plain, 'x-sf-lang'), null, 'a spoofed language is dropped');
  assert.equal(forwarded(plain, 'x-sf-lpath'), null);
  assert.equal(rewrite(run('/en/api/cart')), '/site/shop.example.com/en/api/cart', 'an API address never loses anything');
});

test('links of a page in its language: internal paths only, "/" is the prefix itself', () => {
  assert.equal(withPrefix('/en', '/'), '/en');
  assert.equal(withPrefix('/en', '/?q=1'), '/en?q=1');
  assert.equal(withPrefix('/en', '/#contact'), '/en#contact');
  assert.equal(withPrefix('/en', '/collections/all'), '/en/collections/all');
  for (const p of ['#contact', 'whatsapp', 'https://x.test/a', '//evil.test/a', 'mailto:a@b.c', '/api/lead', '/sitemap.xml', ''])
    assert.equal(withPrefix('/en', p), p, p);
  for (const p of ['/', '/cart', '/products/x?variant=2', '#contact']) assert.equal(href(single, p), p, 'one language: every link as before');
  assert.equal(href(ar, '/cart'), '/ar/cart');
  assert.equal(langPath(en, 'he', '/products/x'), '/products/x');
  assert.equal(langPath(heHome, 'ar', '/'), '/ar');
  assert.equal(prefixOf('he', 'he'), '');
  assert.equal(prefixOf('he', 'ar'), '/he', 'an Arabic store: Hebrew is the one with a prefix');
});

test('the store\'s languages: its own first, each once, unknown ones out; before migration 7900 — its own only', () => {
  assert.deepEqual(storeLanguages('he', undefined), ['he']);
  assert.deepEqual(storeLanguages('he', null), ['he']);
  assert.deepEqual(storeLanguages('he', ['en', 'ar', 'en', 'fr', 'he']), ['he', 'en', 'ar']);
  assert.deepEqual(storeLanguages('ar', ['he']), ['ar', 'he']);
  assert.deepEqual(SHORT_NAMES, { he: '\u05e2\u05d1', en: 'EN', ar: '\u0639' });
});

test('alternates: one language — the canonical only, as before; more — the page\'s own, every available one and x-default', () => {
  assert.deepEqual(alternatesFor(single, '/products/x'), { canonical: '/products/x' });
  assert.deepEqual(alternatesFor(single, '/', ['he']), { canonical: '/' });
  assert.deepEqual(alternatesFor(en, '/products/x'), {
    canonical: '/en/products/x', languages: { 'he-IL': '/products/x', en: '/en/products/x', ar: '/ar/products/x', 'x-default': '/products/x' },
  });
  assert.deepEqual(alternatesFor(heHome, '/'), { canonical: '/', languages: { 'he-IL': '/', en: '/en', ar: '/ar', 'x-default': '/' } });
  // translated into English only: Arabic is left out of hreflang
  assert.deepEqual(alternatesFor(en, '/pages/a', ['he', 'en']), { canonical: '/en/pages/a', languages: { 'he-IL': '/pages/a', en: '/en/pages/a', 'x-default': '/pages/a' } });
  // no translation in the page's language: the canonical is the store's own language's address, no hreflang at all
  assert.deepEqual(alternatesFor(ar, '/pages/a', ['he', 'en']), { canonical: '/pages/a' });
  assert.equal(translatedIn(ar, ['he', 'en']), false);
  assert.equal(translatedIn(heHome, ['he']), true, 'the store\'s own language always');
  // only the store's own language has it: no hreflang (nothing to point to)
  assert.deepEqual(alternatesFor(heHome, '/products/x', ['he']), { canonical: '/products/x' });
  // a language the store does not have is never listed, whatever the translation says
  assert.deepEqual(alternatesFor({ ...en, languages: ['he', 'en'] }, '/x', ['he', 'en', 'ar']).languages, { 'he-IL': '/x', en: '/en/x', 'x-default': '/x' });
});

test('a gone address: the store\'s own language as before; another language — the whole address first, then without the prefix', async () => {
  const table: Record<string, string> = { '/old': '/new', '/en/special': '/en/landing', '/loop': '/loop', '/abs': 'https://x.test/a' };
  const asked: string[] = [];
  const lookup = async (p: string) => { asked.push(p); return table[p] ?? null; };
  assert.equal(await redirectTarget(single, '/old', lookup), '/new');
  assert.deepEqual(asked, ['/old'], 'one look, as before');
  asked.length = 0;
  assert.equal(await redirectTarget(single, '/nothing', lookup), null);
  assert.equal(await redirectTarget(single, '/loop', lookup), null, 'to itself: 404');
  asked.length = 0;
  assert.equal(await redirectTarget(en, '/old', lookup), '/en/new', 'the move of the store\'s own address, in the page\'s language');
  assert.deepEqual(asked, ['/en/old', '/old'], 'the whole address first');
  assert.equal(await redirectTarget(en, '/special', lookup), '/en/landing', 'a move written for /en/… itself wins');
  assert.equal(await redirectTarget(en, '/abs', lookup), 'https://x.test/a', 'another site stays another site');
  assert.equal(await redirectTarget(en, '/', async (p) => (p === '/en' ? '/en/home' : null)), '/en/home');
});
