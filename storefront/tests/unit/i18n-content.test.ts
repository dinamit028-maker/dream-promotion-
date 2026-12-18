/**
 * 2.136: the business's content in the page's language (lib/i18n/content.ts) — every key optional: no translation, the
 * store's own words with their own language marked; the store's own language — the very same object. The sitemap's XML
 * (lib/sitemap.ts): a single-language store's exactly as before. The suggestion bar's choice (lib/i18n/suggest.ts). A policy's
 * own "Updated:" line in its language.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  glossary, glossOf, localizeCard, localizeCollectionCard, localizeLink, localizeList, localizePage, localizeProduct, localizeStore,
  localizeTheme, listLangs, pageLangs, pick, productLangs, sitemapLangs, trText,
} from '../../src/lib/i18n/content';
import { sitemapXml, type SitemapUrl } from '../../src/lib/sitemap';
import { dismiss, dismissed, isBot, suggestLang, SUGGEST_KEY } from '../../src/lib/i18n/suggest';
import { hasUpdatedLine } from '../../src/lib/content';
import { resolveTheme } from '../../src/lib/theme';
import type { Card, Page, Product, ProductList, Store } from '../../src/lib/types';

const store: Store = {
  id: 's', status: 'published', name: 'חנות', lang: 'he', logo_url: '', primary_domain: 'shop.test', template: 'bags',
  currency: 'ILS', country: 'IL', description: 'תיאור', ga4_id: '', gsc_code: '', show_stock_count: false, theme: { version: 1, settings: {} },
  contact: { phone: '', whatsapp: '', email: '', address: 'הרצל 1' },
  legal: { name: '', number: '', number_kind: 'company', address: '' },
  menus: { main: [{ label: 'בית', href: '/', t: { en: 'Home' } }, { label: 'אודות', href: '/pages/about' }], footer: [] },
  policies: [{ policy: 'returns', title: 'החזרות', tr: { en: 'Returns' } }, { policy: 'shipping', title: 'משלוחים' }],
  collections: [{ slug: 'bags', title: 'שקיות', image_url: '', tr: { ar: 'أكياس' } }, { slug: 'boxes', title: 'קופסאות', image_url: '' }],
  can_buy: true,
};

test('a field: the page\'s language when it has it, else the store\'s own with its language', () => {
  assert.deepEqual(pick('שקית', { en: { name: 'Bag' } }, 'en', 'he', 'name'), { text: 'Bag', lang: 'en' });
  assert.deepEqual(pick('שקית', { en: 'Bag' }, 'en', 'he', 'name'), { text: 'Bag', lang: 'en' }, 'the words themselves: the main field');
  assert.deepEqual(pick('שקית', { en: { name: '  ' } }, 'en', 'he', 'name'), { text: 'שקית', lang: 'he' }, 'blank is none');
  assert.deepEqual(pick('שקית', undefined, 'ar', 'he', 'name'), { text: 'שקית', lang: 'he' }, 'before migration 7900');
  assert.deepEqual(pick('שקית', { he: { name: 'x' } }, 'he', 'he', 'name'), { text: 'שקית', lang: 'he' }, 'its own language: the data as is');
  assert.equal(trText({ en: 'Bag' }, 'en', 'description', false), '', 'the words themselves are never a description');
  assert.equal(trText({ en: { name: 'a\n  b' } }, 'en', 'name'), 'a b', 'one line');
});

test('the store in another language: name, menus, policies, collections — a word with none stays, marked', () => {
  assert.equal(localizeStore(store, 'he'), store, 'its own language: the same object');
  const before = JSON.stringify(store);
  const en = localizeStore({ ...store, translations: { en: { name: 'Shop', description: 'About', address: '1 Herzl' } } }, 'en');
  assert.equal(JSON.stringify(store), before, 'never changes the shared (cached) store');
  assert.equal(en.lang, 'en');
  assert.equal(en.name, 'Shop');
  assert.equal(en.description, 'About');
  assert.equal(en.contact.address, '1 Herzl');
  assert.deepEqual(en.menus.main.map((l) => [l.label, l.lang]), [['Home', undefined], ['אודות', 'he']]);
  assert.deepEqual(en.policies.map((p) => [p.title, p.lang]), [['Returns', undefined], ['משלוחים', 'he']]);
  assert.deepEqual(en.collections.map((c) => [c.title, c.lang]), [['שקיות', 'he'], ['קופסאות', 'he']]);
  const ar = localizeStore(store, 'ar');
  assert.equal(ar.name, 'חנות', 'no translations at all (before migration 7900): the store\'s own');
  assert.equal(ar.collections[0].title, 'أكياس');
  assert.equal(ar.seo_title, undefined, 'nothing to say: nothing set');
  assert.equal(localizeStore({ ...store, seo_title: 'כותרת', translations: { en: { name: 'Shop' } } }, 'en').seo_title, '', 'a translated name: never the Hebrew SEO title beside it');
  assert.deepEqual(localizeLink({ label: 'א', href: '/' }, 'en', 'he'), { label: 'א', href: '/', lang: 'he' });
});

test('the glossary: by language or by word; a word not in it stays', () => {
  const g1 = glossary({ en: { 'צבע': 'Color', 'אדום': 'Red' } }, 'en');
  const g2 = glossary({ 'צבע': { en: 'Color', ar: 'لون' } }, 'ar');
  assert.equal(g1('צבע'), 'Color');
  assert.equal(g1(' אדום '), 'Red');
  assert.equal(g1('כחול'), 'כחול');
  assert.equal(g2('צבע'), 'لون');
  assert.equal(glossary({}, 'en')('x'), 'x');
  assert.equal(glossOf({ ...store, translations: { glossary: { en: { 'צבע': 'Color' } } } }, 'he', 'he')('צבע'), 'צבע', 'its own language: none');
  assert.equal(glossOf({ ...store, translations: { glossary: { en: { 'צבע': 'Color' } } } }, 'en', 'he')('צבע'), 'Color');
  // migration 7900's own shape: translations.<lang>.glossary
  const g3 = glossOf({ ...store, translations: { en: { name: 'Shop', glossary: { 'צבע': 'Colour', 'גודל': 'Size' } }, ar: { glossary: { 'צבע': 'لون' } } } }, 'en', 'he');
  assert.deepEqual([g3('צבע'), g3('גודל'), g3('אדום')], ['Colour', 'Size', 'אדום']);
});

const card = (slug: string, tr?: Card['tr']): Card => ({ id: slug, slug, name: `שם ${slug}`, price: 1, price_max: 1, compare_at: null, image_url: '', in_stock: true, ...(tr ? { tr } : {}) } as unknown as Card);
const product: Product = {
  id: 'p', slug: 'bag', name: 'שקית', kind: 'product', description: 'תיאור', seo_title: 'סאו', seo_description: 'ת', price: 1, price_max: 1,
  compare_at: null, in_stock: true, stock: null, sku: '', barcode: '', tags: [], manufacturer: '', country_of_origin: '', updated_at: '',
  images: [], options: [{ name: 'צבע', position: 1, values: ['אדום', 'כחול'] }],
  variants: [{ id: 'v1', options: ['אדום', '', ''] } as unknown as Product['variants'][number]],
  fields: [{ label: 'חומר', value: 'נייר', kind: 'text' }], collection: { slug: 'bags', title: 'שקיות', tr: { en: 'Bags' } },
  related: [card('a', { en: 'A' }), card('b')], can_buy: true,
  tr: { en: { name: 'Bag', description: 'Paper bag', seo_title: 'Bag SEO' }, ar: { description: 'no name: not a translation' } },
};

test('a product: translated by its name; options, variants and details through the glossary alike; cards marked', () => {
  const g = glossary({ en: { 'צבע': 'Color', 'אדום': 'Red', 'חומר': 'Material' } }, 'en');
  const en = localizeProduct(product, 'en', 'he', g);
  assert.equal(en.translated, true);
  assert.equal(en.descLang, 'en');
  assert.equal(en.product.name, 'Bag');
  assert.equal(en.product.description, 'Paper bag');
  assert.equal(en.product.seo_title, 'Bag SEO');
  assert.equal(en.product.seo_description, '', 'never the Hebrew SEO beside a translated name');
  assert.equal(en.product.collection?.title, 'Bags');
  assert.deepEqual(en.product.options[0], { name: 'Color', position: 1, values: ['Red', 'כחול'] });
  assert.deepEqual(en.product.variants[0].options, ['Red', '', ''], 'the picker still matches the values');
  assert.equal(en.product.fields[0].label, 'Material');
  assert.equal(en.product.fields[0].value, 'נייר', 'a detail\'s value is the business\'s own');
  assert.deepEqual(en.product.related.map((c) => [c.name, (c as { lang?: string }).lang]), [['A', undefined], ['שם b', 'he']]);
  const ar = localizeProduct(product, 'ar', 'he');
  assert.equal(ar.translated, false, 'no name in Arabic');
  assert.equal(ar.descLang, 'he');
  assert.equal(ar.product.name, 'שקית');
  assert.equal(ar.product.description, 'תיאור');
  assert.equal(localizeProduct(product, 'he', 'he').product, product);
  assert.equal(localizeProduct({ ...product, tr: { en: 'Bag' } }, 'en', 'he').descLang, 'he', 'a name with no description: the description is the store\'s');
  assert.deepEqual(productLangs(product, 'he'), ['he', 'en']);
  assert.deepEqual(productLangs({}, 'he'), ['he']);
});

test('cards, collections and lists', () => {
  assert.deepEqual(localizeCard(card('a', { en: 'A' }), 'en', 'he').name, 'A');
  assert.equal(localizeCard(card('a'), 'en', 'he').lang, 'he');
  const tile = { slug: 'bags', title: 'שקיות', description: 'ת', image_url: '', count: 2, tr: { en: { title: 'Bags' } } };
  assert.deepEqual([localizeCollectionCard(tile, 'en', 'he').title, localizeCollectionCard(tile, 'en', 'he').description], ['Bags', ''], 'never the Hebrew description beside a translated title');
  assert.equal(localizeCollectionCard(tile, 'ar', 'he').lang, 'he');
  const list = { items: [card('a')], total: 1, collection: { slug: 'bags', title: 'שקיות', description: 'ת', seo_title: '', seo_description: '', image_url: '', tr: { en: { title: 'Bags', description: 'All bags' } } } } as unknown as ProductList;
  const en = localizeList(list, 'en', 'he');
  assert.equal(en.collection?.title, 'Bags');
  assert.equal(en.collection?.description, 'All bags');
  assert.equal(en.lang, undefined);
  assert.equal(localizeList(list, 'ar', 'he').lang, 'he');
  assert.equal(localizeList(list, 'he', 'he'), list);
  assert.deepEqual(listLangs(list, 'he'), ['he', 'en']);
  assert.deepEqual(listLangs({ ...list, collection: null }, 'he'), [], 'all products: every language of the site');
});

test('a page: translated only with a title and a body there', () => {
  const page = { slug: 'about', kind: 'page', policy: null, title: 'אודות', body: 'גוף', seo_title: 'ס', seo_description: 'ת', updated_at: '',
    tr: { en: { title: 'About', body: 'Body' }, ar: { title: 'حول' } } } as Page;
  const en = localizePage(page, 'en', 'he');
  assert.equal(en.translated, true);
  assert.deepEqual([en.page.title, en.page.body, en.page.seo_title], ['About', 'Body', '']);
  assert.equal(localizePage(page, 'ar', 'he').translated, false, 'a title alone is not a translation');
  assert.equal(localizePage(page, 'ar', 'he').page, page);
  assert.deepEqual(pageLangs(page, 'he'), ['he', 'en']);
  assert.deepEqual(pageLangs({}, 'he'), ['he']);
});

test('the theme: settings.i18n — text fields only, lists by order; sections with words and no translation are the fallback', () => {
  const theme = resolveTheme('bags', {});
  assert.equal(localizeTheme(theme, {}, 'he', 'he').theme, theme);
  const none = localizeTheme(theme, {}, 'en', 'he');
  assert.equal(none.theme.sections[0].settings.title, theme.sections[0].settings.title);
  assert.ok(none.fallback.has('hero') && none.fallback.has('steps'), 'no translation: marked in the store\'s language');
  const stepsBefore = theme.sections.find((s) => s.id === 'steps')!.settings.items as Record<string, unknown>[];
  const t = localizeTheme(theme, { i18n: { en: {
    announcement: { text: 'Free shipping' }, ctaText: 'Ask us',
    sections: { hero: { title: 'Bags that sell', primaryHref: 'javascript:alert(1)', image: 'https://evil.test/x.png' }, steps: { items: [{ title: 'One' }] } },
  } } }, 'en', 'he');
  const hero = t.theme.sections.find((s) => s.id === 'hero')!;
  assert.equal(hero.settings.title, 'Bags that sell');
  assert.equal(hero.settings.primaryHref, theme.sections.find((s) => s.id === 'hero')!.settings.primaryHref, 'never a link from a translation');
  assert.equal(hero.settings.image, theme.sections.find((s) => s.id === 'hero')!.settings.image, 'never a picture');
  const steps = t.theme.sections.find((s) => s.id === 'steps')!.settings.items as Record<string, unknown>[];
  assert.equal(steps[0].title, 'One');
  assert.equal(steps[0].text, stepsBefore[0].text, 'a row\'s field with no translation stays');
  assert.equal(steps.length, stepsBefore.length);
  assert.equal(t.theme.announcement.text, 'Free shipping');
  assert.equal(t.theme.announcement.href, theme.announcement.href);
  assert.equal(t.theme.ctaText, 'Ask us');
  assert.ok(!t.fallback.has('hero') && t.fallback.has('about'));
  assert.ok(none.fallback.has('@announcement') && !t.fallback.has('@announcement'), 'the announcement bar: marked when not translated');
});

// ---- the sitemap ----------------------------------------------------------------------------------------------------------
/** the sitemap's XML before 2.136, as the route wrote it */
const oldXml = (origin: string, urls: { path: string; mod: string }[]) => {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  const body = urls.map((u) => `  <url><loc>${esc(`${origin}${u.path}`)}</loc>${u.mod ? `<lastmod>${u.mod}</lastmod>` : ''}</url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
};
const urls: SitemapUrl[] = [
  { path: '/', mod: '2026-12-01' }, { path: '/collections/all', mod: '' },
  { path: '/products/%D7%A9', mod: '2026-12-02', langs: ['en', 'ar'] }, { path: '/pages/a&b', mod: '', langs: ['en'] },
  { path: '/policies/accessibility', mod: '', all: true },
];

test('the sitemap: one language — byte for byte as before (whatever langs sf_sitemap sends)', () => {
  assert.equal(sitemapXml('https://shop.test', urls, 'he', ['he']), oldXml('https://shop.test', urls));
  assert.ok(!sitemapXml('https://shop.test', urls, 'he', ['he']).includes('xhtml'));
});

test('the sitemap: more languages — each address per language it has, with its alternates and x-default', () => {
  const xml = sitemapXml('https://shop.test', urls.map((u) => (u.path === '/' || u.path === '/collections/all' ? { ...u, all: true } : u)), 'he', ['he', 'en']);
  assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9" xmlns:xhtml="http:\/\/www\.w3\.org\/1999\/xhtml">/);
  assert.ok(xml.includes('<url><loc>https://shop.test/</loc><lastmod>2026-12-01</lastmod><xhtml:link rel="alternate" hreflang="he-IL" href="https://shop.test/"/><xhtml:link rel="alternate" hreflang="en" href="https://shop.test/en"/><xhtml:link rel="alternate" hreflang="x-default" href="https://shop.test/"/></url>'));
  assert.ok(xml.includes('<loc>https://shop.test/en/products/%D7%A9</loc>'));
  assert.ok(!xml.includes('/ar/'), 'Arabic is not a language of the site: never listed');
  assert.ok(xml.includes('<loc>https://shop.test/en/pages/a&amp;b</loc>'));
  const multi = sitemapXml('https://shop.test', [{ path: '/pages/x', mod: '' }], 'he', ['he', 'en', 'ar']);
  assert.equal(multi.match(/<url>/g)?.length, 1, 'no translation: the store\'s own language only');
  assert.ok(!multi.includes('<xhtml:link'), 'and no alternates');
  assert.deepEqual(sitemapLangs(['en', 'fr', 'he', 'en'], 'he', ['he', 'en']), ['he', 'en']);
  assert.deepEqual(sitemapLangs(undefined, 'ar', ['ar', 'he']), ['ar']);
  const arStore = sitemapXml('https://s.test', [{ path: '/', mod: '', all: true }], 'ar', ['ar', 'he']);
  assert.ok(arStore.includes('<loc>https://s.test/</loc>') && arStore.includes('<loc>https://s.test/he</loc>') && arStore.includes('hreflang="x-default" href="https://s.test/"'), 'an Arabic store: Hebrew has the prefix');
});

// ---- the suggestion bar ---------------------------------------------------------------------------------------------------
test('the suggestion bar: the browser\'s first language the site has, when it is not the page\'s', () => {
  assert.equal(suggestLang(['en-US', 'he'], ['he', 'en'], 'he'), 'en');
  assert.equal(suggestLang(['he-IL', 'en'], ['he', 'en'], 'he'), null, 'its first match is the page\'s own');
  assert.equal(suggestLang(['fr', 'ar-EG'], ['he', 'ar'], 'he'), 'ar');
  assert.equal(suggestLang(['fr', 'de'], ['he', 'en'], 'he'), null);
  assert.equal(suggestLang(['iw'], ['he', 'en'], 'en'), 'he', 'the old code of Hebrew');
  assert.equal(suggestLang(['ar'], ['he', 'en'], 'he'), null, 'not a language of the site');
  assert.equal(suggestLang(undefined, ['he', 'en'], 'he'), null);
  assert.equal(suggestLang(['EN_gb'], ['he', 'en'], 'he'), 'en');
  for (const ua of ['Googlebot/2.1', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'facebookexternalhit/1.1', 'Mozilla/5.0 HeadlessChrome/120', 'Chrome-Lighthouse'])
    assert.equal(isBot(ua), true, ua);
  assert.equal(isBot('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1'), false);
  assert.equal(isBot(null), false);
});

test('closing the bar: remembered; a storage that throws never breaks the page', () => {
  const m = new Map<string, string>();
  const s = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  assert.equal(dismissed(s), false);
  dismiss(s);
  assert.equal(m.get(SUGGEST_KEY), '1');
  assert.equal(dismissed(s), true);
  const boom = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(dismissed(boom), false);
  assert.doesNotThrow(() => dismiss(boom));
  assert.equal(dismissed(null), false);
});

// ---- a translated policy's own "Updated:" ---------------------------------------------------------------------------------
test('a policy\'s own "updated" line, in its language (Hebrew exactly as before)', () => {
  assert.equal(hasUpdatedLine('עודכן: 1.1.2026'), true);
  assert.equal(hasUpdatedLine('עודכנו המחירים'), false);
  assert.equal(hasUpdatedLine('Updated: Jan 2026', 'he'), false, 'Hebrew looks for Hebrew');
  for (const b of ['Updated: Jan 2026', 'Last updated: 1 Jan', '## Last Updated 2026', '**Updated:** today', 'x\n- updated 2026'])
    assert.equal(hasUpdatedLine(b, 'en'), true, b);
  for (const b of ['Updates to this policy', 'We updated it', 'Outdated'])
    assert.equal(hasUpdatedLine(b, 'en'), false, b);
  assert.equal(hasUpdatedLine('\u0622\u062e\u0631 \u062a\u062d\u062f\u064a\u062b: 2026', 'ar'), true);
  assert.equal(hasUpdatedLine('**\u062a\u0645 \u0627\u0644\u062a\u062d\u062f\u064a\u062b** 2026', 'ar'), true);
  assert.equal(hasUpdatedLine('\u0633\u064a\u0627\u0633\u0629', 'ar'), false);
});

test('2.141: another language never shows the store\'s own image alts — the translated name names them; the legal address too', () => {
  const pic = { url: 'u', sizes: {}, alt: 'תמונה-01-scaled' };
  const c = { ...card('a', { en: 'A' }), image: pic };
  assert.equal(localizeCard(c, 'en', 'he').image?.alt, '', 'a card in English: no Hebrew alt');
  assert.equal(localizeCard({ ...c, tr: {} }, 'ar', 'he').image?.alt, 'תמונה-01-scaled', 'untranslated: the store\'s own, as is');
  assert.equal(localizeCard(c, 'he', 'he').image?.alt, 'תמונה-01-scaled', 'its own language: as is');
  const p = { ...product, images: [{ ...pic, id: '1' }] };
  assert.equal(localizeProduct(p, 'en', 'he').product.images[0].alt, '');
  assert.equal(localizeProduct({ ...p, tr: {} }, 'en', 'he').product.images[0].alt, 'תמונה-01-scaled', 'untranslated: as is');
  assert.equal(localizeProduct(p, 'he', 'he').product.images[0].alt, 'תמונה-01-scaled');
  const s = { ...store, contact: { ...store.contact, address: 'אמיר גלבוע 18' }, legal: { ...store.legal, address: 'אמיר  גלבוע 18' }, translations: { en: { address: '18 Amir Gilboa St.' } } } as Store;
  assert.equal(localizeStore(s, 'en').legal.address, '18 Amir Gilboa St.', 'the same address: its translation');
  assert.equal(localizeStore(s, 'ar').legal.address, 'אמיר  גלבוע 18', 'no translation: the store\'s own');
  const other = { ...s, legal: { ...s.legal, address: 'רחוב אחר 5' } } as Store;
  assert.equal(localizeStore(other, 'en').legal.address, 'רחוב אחר 5', 'another address: never replaced by the store\'s');
});
