/**
 * 2.132 — sales and trust blocks for every store: before / after (a slider), a trust bar, testimonials, quick facts in a page
 * (":::facts") and the WhatsApp bar on a phone. All off or absent by default: a theme that never named them resolves exactly as
 * before (no new class on <body>), and nothing shows until the business filled it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  beforeAfterItems, noStickyCta, resolveTheme, SCHEMA, STICKY_CTA_MAX, STICKY_CTA_TEXT, testimonialItems, themeClasses, trustItems,
} from '../../src/lib/theme';
import { FACTS_TEMPLATE, factOf, MAX_FACTS, parseRich, richProblems } from '../../src/lib/rich-text';
import { ctaPageName, pageMessage, pageName, storeNamedPath, whatsappHref } from '../../src/lib/format';
import { RichText } from '../../src/components/RichText';
import { BeforeAfterSlider } from '../../src/components/BeforeAfter';
import { StickyCta } from '../../src/components/StickyCta';

const PIC = 'https://cdn.test/a.webp', PIC2 = 'https://cdn.test/b.webp';
const own = (type: string, settings: unknown, chrome?: unknown) =>
  resolveTheme('kit', { sections: [{ id: 'x', type, settings }], ...(chrome ? { chrome } : {}) });
const settingsOf = (type: string, settings: unknown) => own(type, settings).sections[0].settings;

test('the schema: three new kinds of section, their lists and lengths', () => {
  assert.deepEqual(Object.keys(SCHEMA.beforeAfter).sort(), ['items', 'text', 'title']);
  assert.deepEqual(Object.keys(SCHEMA.trust).sort(), ['items', 'title']);
  assert.deepEqual(Object.keys(SCHEMA.testimonials).sort(), ['items', 'title']);
  const list = (t: 'beforeAfter' | 'trust' | 'testimonials') => SCHEMA[t].items as { kind: 'list'; max: number; item: Record<string, { kind: string; max?: number; min?: number }> };
  assert.equal(list('beforeAfter').max, 6);
  assert.equal(list('trust').max, 6);
  assert.equal(list('testimonials').max, 12);
  assert.deepEqual(list('trust').item.value, { kind: 'text', max: 20 });
  assert.deepEqual(list('trust').item.label, { kind: 'text', max: 60 });
  assert.deepEqual(list('testimonials').item.quote, { kind: 'longtext', max: 600 });
  assert.deepEqual(list('testimonials').item.rating, { kind: 'int', min: 1, max: 5 });
});

test('a theme that never named them: the same sections, the bar off, the very same classes on <body>', () => {
  for (const template of ['bags', 'kit']) {
    const t = resolveTheme(template, {});
    assert.ok(!t.sections.some((s) => ['beforeAfter', 'trust', 'testimonials'].includes(s.type)), template);
    assert.equal(t.chrome.stickyCta, 'off');
    assert.equal(t.ctaText, '');
    assert.doesNotMatch(themeClasses(t), /cta|sticky/, 'no new class: a store that did not turn it on renders as before');
  }
  // the bags template is closed: a new kind of section is never added to it
  assert.ok(!resolveTheme('bags', { sections: [{ id: 'nope', type: 'trust', settings: {} }] }).sections.some((s) => s.type === 'trust'));
});

test('before / after: only a comparison with both pictures (https); its words — alt, else the caption', () => {
  const s = settingsOf('beforeAfter', { title: 'לפני ואחרי', items: [
    { before: PIC, after: PIC2, caption: 'גבות', alt: '' },
    { before: PIC, after: '', caption: 'חסרה אחרי' },
    { before: 'http://cdn.test/x.webp', after: PIC2 },
    { before: PIC, after: PIC2, alt: 'עיצוב גבות, מקרוב' },
    ...Array.from({ length: 6 }, () => ({ before: PIC, after: PIC2 })),
  ] });
  assert.equal((s.items as unknown[]).length, 6, 'at most 6 rows are kept');
  const items = beforeAfterItems(s.items);
  assert.deepEqual(items[0], { before: PIC, after: PIC2, caption: 'גבות', alt: 'גבות' });
  assert.equal(items[1].alt, 'עיצוב גבות, מקרוב');
  assert.equal(items.length, 4, 'a row without both pictures (or with an http one) is not shown');
  assert.deepEqual(beforeAfterItems('junk'), []);
  assert.deepEqual(beforeAfterItems([{ before: 'javascript:alert(1)', after: PIC }]), []);
});

test('the slider: both pictures side by side on the server (no script), each with its words; no slider before the page is live', () => {
  const html = renderToStaticMarkup(h(BeforeAfterSlider, { before: PIC, after: PIC2, alt: 'גבות' }));
  assert.match(html, /^<div class="ba">/, 'no "ba--live": the pictures stand side by side');
  assert.match(html, /alt="גבות — לפני"/);
  assert.match(html, /alt="גבות — אחרי"/);
  assert.match(html, /<span class="ba-tag" aria-hidden="true">לפני<\/span>/);
  assert.match(html, /<span class="ba-tag" aria-hidden="true">אחרי<\/span>/);
  assert.doesNotMatch(html, /type="range"/, 'the slider only once the script runs (it does nothing without one)');
  assert.doesNotMatch(html, /style=/, 'never a style attribute (the CSP)');
});

test('trust: words, or a logo with its own words; a logo beside words is decoration (alt "")', () => {
  const items = trustItems(settingsOf('trust', { items: [
    { value: '15+', label: 'שנות ניסיון' },
    { value: '', label: '', image: PIC, alt: 'תעודה של משרד הבריאות' },
    { value: '', label: '', image: PIC, alt: '' },
    { value: '4.9', label: 'דירוג ממוצע', image: PIC, alt: '' },
    { value: 'x'.repeat(30), label: 'ארוך' },
  ] }).items);
  assert.deepEqual(items[0], { value: '15+', label: 'שנות ניסיון', image: null, alt: '' });
  assert.deepEqual(items[1], { value: '', label: '', image: PIC, alt: 'תעודה של משרד הבריאות' });
  assert.equal(items[2].value, '4.9', 'a logo with no words at all is left out');
  assert.equal(items[2].alt, '');
  assert.equal(items[3].value.length, 20, 'the value: at most 20 characters');
});

test('testimonials: the words are required; stars 1–5 only; the picture\'s words — alt, else the name', () => {
  const items = testimonialItems(settingsOf('testimonials', { items: [
    { quote: 'מקצועית ונעימה', name: 'נועה', detail: 'עיצוב גבות', rating: 5, image: PIC },
    { quote: '', name: 'בלי מילים', rating: 5 },
    { quote: 'טוב', name: 'דנה', rating: 9 },
    { quote: 'טוב מאוד', name: 'רון', rating: 3.5 },
    { quote: 'מצוין', name: 'מיכל', rating: '5' },
  ] }).items);
  assert.equal(items.length, 4);
  assert.deepEqual(items[0], { quote: 'מקצועית ונעימה', name: 'נועה', detail: 'עיצוב גבות', rating: 5, image: PIC, alt: 'נועה' });
  assert.deepEqual(items.slice(1).map((x) => x.rating), [null, null, null], 'a rating out of 1–5, not whole, or a string: no stars');
  assert.equal(testimonialItems([{ quote: 'x', rating: 0 }])[0].rating, null);
});

test('the WhatsApp bar: on only with "whatsapp", its words cleaned (40), never on the cart or the payment', () => {
  assert.equal(own('text', {}, { stickyCta: 'whatsapp' }).chrome.stickyCta, 'whatsapp');
  for (const junk of ['on', 'WHATSAPP', true, 1, '']) assert.equal(own('text', {}, { stickyCta: junk }).chrome.stickyCta, 'off', String(junk));
  assert.equal(own('text', {}, { stickyCta: 'whatsapp', stickyCtaText: '  לתיאום   ייעוץ  ' }).ctaText, 'לתיאום ייעוץ');
  assert.equal(own('text', {}, { stickyCtaText: 'א'.repeat(60) }).ctaText.length, STICKY_CTA_MAX);
  assert.equal(own('text', {}, { stickyCtaText: 7 }).ctaText, '');
  assert.equal(STICKY_CTA_TEXT, 'שאלה בוואטסאפ');
  for (const p of ['/cart', '/checkout', '/checkout/return', '/pay-mock/abc']) assert.equal(noStickyCta(p), true, p);
  for (const p of ['/', '/products/x', '/pages/cartography', '/collections/all', '/carts']) assert.equal(noStickyCta(p), false, p);
});

test('the bar\'s message names the page: home — the store; else the heading, else the title without the store', () => {
  assert.equal(pageName({ home: true, heading: 'כותרת הפתיח', title: 'x', store: 'סטודיו נועה' }), 'סטודיו נועה');
  assert.equal(pageName({ home: false, heading: '  עיצוב   גבות ', title: 'x | סטודיו נועה', store: 'סטודיו נועה' }), 'עיצוב גבות');
  assert.equal(pageName({ home: false, heading: '', title: 'מחירון | סטודיו נועה', store: 'סטודיו נועה' }), 'מחירון');
  assert.equal(pageName({ home: false, heading: null, title: '', store: 'סטודיו נועה' }), 'סטודיו נועה');
  assert.equal(pageName({ home: false, heading: 'א'.repeat(200), store: 's' }).length, 80);
  assert.equal(pageMessage('עיצוב גבות'), 'היי, אשמח לפרטים על עיצוב גבות');
  // the server's link (before the page names itself): the store's name, the store's number
  const html = renderToStaticMarkup(h(StickyCta, { to: { number: '050-1234567', country: 'IL' }, store: 'סטודיו נועה', text: 'שאלה בוואטסאפ', path: '/pages/brows' }));
  assert.ok(html.includes(`href="${whatsappHref({ number: '050-1234567', country: 'IL' }, 'היי, אשמח לפרטים על סטודיו נועה')!.replace(/&/g, '&amp;')}"`), html);
  assert.match(html, /<div class="sticky-cta-space" aria-hidden="true"><\/div>/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, />שאלה בוואטסאפ</);
  assert.match(html, /<aside class="sticky-cta" aria-label="יצירת קשר בוואטסאפ">/, 'a landmark of its own, named');
  assert.equal(renderToStaticMarkup(h(StickyCta, { to: { number: '12', country: 'IL' }, store: 's', text: 't', path: '/' })), '', 'no valid number: no bar');
});

test('the bar on a 404, the search and the cancel page names the store — never the heading (a search query from the address)', () => {
  const store = 'סטודיו נועה', evil = '<img src=x> התקשרו 050-0000000';
  // the search: its heading is the shopper's query, from the address
  for (const path of ['/search', '/search/', '/cancel', '/', '']) {
    assert.equal(storeNamedPath(path), true, path);
    assert.equal(ctaPageName({ path, notFound: false, heading: `חיפוש: ${evil}`, title: `חיפוש: ${evil} | ${store}`, store }), store, path);
  }
  // a page that was not found (any address): the store, not "העמוד לא נמצא"
  assert.equal(ctaPageName({ path: '/pages/no-such-page', notFound: true, heading: 'העמוד לא נמצא', title: 'העמוד לא נמצא', store }), store);
  assert.equal(ctaPageName({ path: `/products/${encodeURIComponent(evil)}`, notFound: true, heading: 'העמוד לא נמצא', title: evil, store }), store);
  // elsewhere — the page's own heading, as before
  for (const path of ['/pages/brows', '/searching', '/products/x', '/cancellation-policy']) assert.equal(storeNamedPath(path), false, path);
  assert.equal(ctaPageName({ path: '/pages/brows', notFound: false, heading: 'עיצוב גבות', title: '', store }), 'עיצוב גבות');
  // the server's link on the search page: the store's name, nothing from the query
  const html = renderToStaticMarkup(h(StickyCta, { to: { number: '050-1234567', country: 'IL' }, store, text: 't', path: '/search' }));
  assert.ok(html.includes(encodeURIComponent(`היי, אשמח לפרטים על ${store}`)), html);
  assert.doesNotMatch(html, /img|0500000000/);
});

const BASE = 'https://media.example.test/storage/v1/object/public/store-media/';
const rich = (text: string) => parseRich(text, { mediaBase: BASE, rich: true, title: 'גבות' });

test(':::facts — "label | value" lines, a definition list; the first "|" splits; at most 12', () => {
  const nodes = rich('## מה חשוב לדעת\n:::facts\nמחיר | החל מ-₪1,200\nמשך | כשעתיים\n\nעמידות | 1–2 שנים | תלוי בעור\n:::\nפסקה');
  assert.deepEqual(nodes.map((n) => n.t), ['h2', 'facts', 'p']);
  const facts = (nodes[1] as Extract<typeof nodes[number], { t: 'facts' }>).facts;
  assert.deepEqual(facts, [{ label: 'מחיר', value: 'החל מ-₪1,200' }, { label: 'משך', value: 'כשעתיים' }, { label: 'עמידות', value: '1–2 שנים | תלוי בעור' }]);
  const many = rich(`:::facts\n${Array.from({ length: 15 }, (_, i) => `פרט ${i} | ערך`).join('\n')}\n:::`);
  assert.equal((many[0] as Extract<typeof many[number], { t: 'facts' }>).facts.length, MAX_FACTS);
  assert.deepEqual(factOf('בלי קו'), null);
  assert.deepEqual(factOf(' א |ב '), { label: 'א', value: 'ב' });
});

test(':::facts — the editor\'s warnings: a line with no "|", a missing side, too long, not closed, nested, empty; a policy keeps it as text', () => {
  const lines = (t: string) => richProblems(t, BASE).map((p) => `${p.line}: ${p.message}`);
  const p = lines(':::facts\nמחיר החל מ-100\n| בלי כותרת\nבלי ערך |\nטוב | כן\n:::');
  assert.equal(p.length, 3, p.join('\n'));
  assert.match(p[0], /^2: שורה בלי \|/);
  assert.match(p[1], /^3: לשורה חסרה כותרת/);
  assert.match(p[2], /^4: לשורה חסר ערך/);
  assert.match(lines(`:::facts\n${'א'.repeat(41)} | ב\n:::`)[0], /הכותרת ארוכה מ-40/);
  assert.match(lines(':::facts\nא | ב')[0], /^1: .*לא נסגרו/);
  assert.match(lines(':::facts\nא | ב\n:::cards\n:::')[0], /^1: .*בלוק בתוך בלוק/);
  assert.match(lines(':::facts\n\n:::')[0], /^1: אין בבלוק שורות/);
  assert.match(lines(`:::facts\n${Array.from({ length: 13 }, () => 'א | ב').join('\n')}\n:::`)[0], /יותר מ-12 פרטים/);
  // not closed: the lines stay text; a policy (not rich) never makes a block
  assert.deepEqual(rich(':::facts\nא | ב').map((n) => n.t), ['p']);
  assert.deepEqual(parseRich(':::facts\nא | ב\n:::', { mediaBase: BASE, rich: false }).map((n) => n.t), ['p']);
});

test(':::facts — the toolbar\'s template is a block of two facts, with [ ] for the owner to fill, and no other warning', () => {
  assert.deepEqual(richProblems(FACTS_TEMPLATE, BASE), []);
  const n = rich(FACTS_TEMPLATE);
  assert.equal(n.length, 1);
  assert.equal((n[0] as Extract<typeof n[number], { t: 'facts' }>).facts.length, 2);
  assert.match(FACTS_TEMPLATE, /\[/, 'the owner fills the brackets (the editor warns while they are there)');
});

test(':::facts — rendered as <dl>: a <dt> and a <dd> for each pair, inside the text column; escaped', () => {
  const html = renderToStaticMarkup(h(RichText, { text: 'פתיח\n\n:::facts\nמחיר | החל מ-₪1,200\n<b>x</b> | <script>y</script>\n:::', rich: true, title: 'גבות' }));
  assert.match(html, /<div class="prose"><p><span>פתיח<\/span><\/p><dl class="rt-facts"><div class="rt-fact"><dt>מחיר<\/dt><dd>החל מ-₪1,200<\/dd><\/div>/);
  assert.match(html, /<dt>&lt;b&gt;x&lt;\/b&gt;<\/dt><dd>&lt;script&gt;y&lt;\/script&gt;<\/dd>/);
  assert.doesNotMatch(html, /<script>/);
});

test('the CSS: every new block has its rules, dark-safe (theme tokens), the bar only under 768px and above the safe area', () => {
  const css = readFileSync(path.join(__dirname, '../../src/app/globals.css'), 'utf8');
  for (const sel of ['ul.ba-list', '.ba--live', '.ba-range:focus-visible', 'ul.trust', 'ul.tm-list', '.tm-scroll', '.prose dl.rt-facts', '.sticky-cta-btn']) {
    assert.ok(css.includes(sel), sel);
  }
  const block = css.slice(css.indexOf('/* ---- 2.132'));
  assert.match(block, /@media \(max-width: 767\.98px\) \{[\s\S]*\.sticky-cta \{[\s\S]*position: fixed/);
  assert.match(block, /env\(safe-area-inset-bottom/);
  assert.match(block, /\.sticky-cta, \.sticky-cta-space \{ display: none; \}/, 'hidden unless a phone');
  assert.match(block, /body:has\(\.sticky-cta\) \.a11y-fab/, 'the accessibility button stands above the bar');
  assert.match(block, /\[dir="rtl"\] \.ba--live \.ba-after \{ clip-path: inset\(0 var\(--ba-at\) 0 0\); \}/);
  // colours: the theme's tokens (a light and a dark site alike) — no fixed colour for a surface, a text or a border, except the
  // slider's white line and knob, and the dark tags over a photograph
  const fixed = block.split('\n').filter((l) => /#[0-9a-f]{3,6}\b/i.test(l) && !/ba-(tag|handle)|^\s*(content|display: flex; align-items: center; justify-content: center; background: #ffffff)/.test(l));
  assert.deepEqual(fixed, []);
});

test('the sections, as a shopper and as the owner\'s preview: nothing empty for a shopper; stars said in words; the row a named region', async () => {
  const { SectionView } = await import('../../src/components/sections');
  const site = (preview: boolean) => ({
    host: 'x.test', storeId: 's', preview, via: preview ? 'token' : 'public', platform: false, subdomain: null, platformSlug: null, isPrimary: true,
    primaryDomain: null, origin: 'https://x.test', theme: resolveTheme('kit', {}), live: true, locked: false, passwordPage: false, kitPreview: null, edit: null,
    store: { name: 'סטודיו נועה', contact: { phone: '', whatsapp: '', email: '', address: '' } },
  }) as never;
  const render = (type: string, settings: unknown, preview = false) => {
    const section = own(type, settings).sections[0];
    return renderToStaticMarkup(h(SectionView, { section, site: site(preview), first: false }));
  };
  for (const type of ['beforeAfter', 'trust', 'testimonials']) {
    assert.equal(render(type, { title: 'כותרת' }), '', `${type}: empty — a shopper sees nothing`);
    assert.match(render(type, { title: 'כותרת' }, true), /מקום ל/, `${type}: the owner's preview shows where it will be`);
  }
  const tm = render('testimonials', { title: 'מה אומרים עלינו', items: [{ quote: 'מקצועית\n\nונעימה', name: 'נועה', detail: 'עיצוב גבות', rating: 4 }] });
  assert.match(tm, /<section class="band tm-band" id="x" aria-labelledby="x-t">/);
  assert.match(tm, /<div class="tm-scroll" role="region" aria-label="רשימת ההמלצות" tabindex="0">/);
  assert.match(tm, /<span aria-hidden="true">★★★★<span class="tm-stars-off">★<\/span><\/span><span class="sr-only">דירוג: 4 מתוך 5<\/span>/);
  assert.match(tm, /<blockquote class="tm-quote"><p>מקצועית<\/p><p>ונעימה<\/p><\/blockquote>/);
  assert.match(tm, /<span class="tm-name">נועה<\/span><span class="tm-detail">עיצוב גבות<\/span>/);
  const tr = render('trust', { items: [{ value: '15+', label: 'שנות ניסיון' }] });
  assert.match(tr, /<section class="band trust-band" id="x">/, 'no title: no heading, no empty name');
  assert.match(tr, /<li class="trust-item"><span class="trust-value">15\+<\/span><span class="trust-label">שנות ניסיון<\/span><\/li>/);
  const ba = render('beforeAfter', { title: 'לפני ואחרי', items: [{ before: PIC, after: PIC2, caption: 'גבות' }] });
  assert.match(ba, /<ul class="ba-list ba-list--one" role="list">/);
  assert.match(ba, /<figcaption class="ba-caption">גבות<\/figcaption>/);
  for (const html of [tm, tr, ba]) assert.doesNotMatch(html, /style=|dream/i);
});
