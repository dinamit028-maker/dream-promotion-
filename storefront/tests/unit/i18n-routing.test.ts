/**
 * 2.136 — a site in more than one language: the proxy's prefix (/en, /ar), the links of a page in its language, the
 * alternates of its metadata, and where a gone address moved (the redirects' order). A single-language store: exactly as before.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { proxy } from '../../src/proxy';
import { alternatesFor, href, isLocalPath, langPath, ownLangTarget, prefixOf, redirectTarget, splitLang, translatedIn, withPrefix, type LangSite } from '../../src/lib/i18n/paths';
import { langAttrs, ownWordsLang, SHORT_NAMES, storeLanguages } from '../../src/lib/i18n/langs';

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
  for (const p of ['#contact', 'whatsapp', 'https://x.test/a', 'mailto:a@b.c', '/api/lead', '/sitemap.xml', '/orders/abc/document', ''])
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

// ---- 2.136 review: an open redirect / a link to another site from the address a page was asked at ----------------------------
const EVIL = ['//evil.test', '/\\evil.test', '/%2F%2Fevil.test', '/%2f/evil.test', '/%5Cevil.test', '/%5c%5cevil.test', '/\\/evil.test', '///evil.test'];

test('2.136 review: /he//evil.test, /en/\\evil.test and the encoded forms are no language — never a 308 to another site', () => {
  for (const lang of ['he', 'en', 'ar']) {
    for (const rest of EVIL) {
      const p = `/${lang}${rest}`;
      assert.deepEqual(splitLang(p), { lang: null, path: p }, `${p}: the whole address, as it is (404 / a move of the store's)`);
    }
  }
  // the proxy: no language header, no path of another site
  const r = run('/he//evil.test');
  assert.equal(forwarded(r, 'x-sf-lang'), null);
  assert.equal(forwarded(r, 'x-sf-lpath'), null);
  // a browser makes "\" a "/" (WHATWG URL): /en/\evil.test arrives as /en//evil.test — no language either
  const b = run('/en/\\evil.test');
  assert.equal(forwarded(b, 'x-sf-lang'), null);
  const e = run('/en/%2F%2Fevil.test');
  assert.equal(forwarded(e, 'x-sf-lang'), null);
  // an ordinary page is still a page in its language
  assert.deepEqual(splitLang('/he/old'), { lang: 'he', path: '/old' });
  assert.deepEqual(splitLang('/en/a//b'), { lang: 'en', path: '/a//b' }, 'a double slash later in the path is a path of the store');
});

test('2.136 review: a path of this site — one "/" first, never "//", "/\\" or an encoded one', () => {
  for (const p of ['/', '/cart', '/a//b', '/products/%D7%90', '/?q=1']) assert.equal(isLocalPath(p), true, p);
  for (const p of [...EVIL, '', 'https://evil.test', 'evil.test', '\\\\evil.test']) assert.equal(isLocalPath(p), false, p);
});

test('2.136 review: withPrefix / href / langPath never return another site from a path — with or without a prefix', () => {
  for (const prefix of ['', '/en', '/ar']) {
    for (const p of [...EVIL, '\\\\evil.test', '\\evil.test']) {
      const out = withPrefix(prefix, p);
      assert.equal(isLocalPath(out), true, `${prefix} ${p} → ${out}`);
      assert.equal(out, `${prefix}/evil.test`, `${prefix} ${p}`);
    }
  }
  assert.equal(withPrefix('/en', '//evil.test/a?x=1'), '/en/evil.test/a?x=1');
  assert.equal(href(single, '//evil.test'), '/evil.test');
  // the language switcher's links of a page asked at //evil.test (x-sf-path) — every language, a path of this site
  for (const l of ['he', 'en', 'ar'] as const) assert.equal(isLocalPath(langPath(heHome, l, '//evil.test')), true, l);
  assert.equal(langPath(heHome, 'en', '/\\evil.test'), '/en/evil.test');
});

test('2.136 review: /he/old on a Hebrew store with languages — the store\'s move of the whole address first, then 308 without the prefix', async () => {
  const table: Record<string, string> = { '/he/old': '/new-page', '/he/self': '/he/self' };
  const asked: string[] = [];
  const lookup = async (p: string) => { asked.push(p); return table[p] ?? null; };
  assert.equal(await ownLangTarget('/he/old', '/old?x=1', lookup), '/new-page', 'store_redirects of an old site win');
  assert.deepEqual(asked, ['/he/old']);
  assert.equal(await ownLangTarget('/he/cart', '/cart?x=1', lookup), '/cart?x=1', 'no move: the same page without the prefix');
  assert.equal(await ownLangTarget('/he/self', '/self', lookup), '/self', 'a move to itself is no move');
  for (const to of EVIL) assert.equal(await ownLangTarget(`/he${to}`, to, lookup), null, `${to}: never a Location to another site (404)`);
});

test('2.136 review: one list of addresses with no language — the links and the proxy agree', () => {
  for (const p of ['/api/cart', '/sitemap.xml', '/robots.txt', '/feeds/google.xml', '/s/shop', '/orders/abc/document']) {
    assert.equal(withPrefix('/en', p), p, `${p}: no prefix on a link`);
    assert.deepEqual(splitLang(`/en${p}`), { lang: null, path: `/en${p}` }, `${p}: no language in the proxy`);
  }
  assert.equal(withPrefix('/en', '/orders/abc'), '/en/orders/abc', 'the order page is a page');
  assert.equal(withPrefix('/en', '/orders/abc/document?x=1'), '/orders/abc/document?x=1');
});

test('2.136 review: product names on a page in another language carry the store\'s own lang / dir (cart, checkout, order)', () => {
  assert.equal(ownWordsLang(heHome), undefined, 'the store\'s own language: as before');
  assert.equal(ownWordsLang(single), undefined);
  assert.equal(ownWordsLang(en), 'he');
  assert.deepEqual(langAttrs(ownWordsLang(en)), { lang: 'he', dir: 'rtl' });
  assert.deepEqual(langAttrs(ownWordsLang({ lang: 'he', defaultLang: 'en' })), { lang: 'en', dir: 'ltr' });
  assert.deepEqual(langAttrs(ownWordsLang(heHome)), {});
});
