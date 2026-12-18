/**
 * Rich pages (2.129, lib/rich-text.ts): pictures only from our own storage, links that pass the sections' rule, cards and the
 * form in blocks — and everything else stays plain text: a foreign host, javascript:, a broken or nested block. A policy or a
 * product's description renders as before (headings, lists, paragraphs), with links added. The page form sends its subject as
 * the topic and no country (lib/leads.ts formTopic). PayPlus's "no API permission" answer is its own kind.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  cardsBlockAt, formatCards, formCount, inlineOf, insertBlock, MAX_CARDS, mediaBaseOf, mediaImage, parseRich, richHref, richProblems, srcsetOf,
  type RichNode,
} from '../../src/lib/rich-text';
import { formTopic, readLead } from '../../src/lib/leads';
import { answerKind, payplusAnswer } from '../../src/lib/pay/payplus';
import { RichText } from '../../src/components/RichText';

const BASE = 'https://media.example.test/storage/v1/object/public/store-media/';
const PIC = `${BASE}11111111-2222-4333-8444-555555555555/store/66666666-7777-4888-9999-000000000000/800.webp`;
const rich = (text: string, title = 'לייזר') => parseRich(text, { mediaBase: BASE, rich: true, title });
const kinds = (n: RichNode[]) => n.map((x) => x.t);

test('the media base: an explicit https base, else the storage address; anything else — none (fail closed)', () => {
  assert.equal(mediaBaseOf('https://cdn.test/storage/v1/object/public/store-media', null), 'https://cdn.test/storage/v1/object/public/store-media/');
  assert.equal(mediaBaseOf(null, 'https://abc.supabase.co'), 'https://abc.supabase.co/storage/v1/object/public/store-media/');
  assert.equal(mediaBaseOf(null, 'http://127.0.0.1:54321'), null);
  assert.equal(mediaBaseOf('http://cdn.test/x/', null), null);
  assert.equal(mediaBaseOf('', ''), null);
  assert.equal(mediaBaseOf(null, undefined), null);
});

test('a picture: only our storage, one of its sizes — and its srcset is every size up to it', () => {
  assert.deepEqual(mediaImage(PIC, BASE), { src: PIC, widths: [400, 800] });
  assert.deepEqual(mediaImage(PIC.replace('800.webp', '1600.jpg'), BASE)?.widths, [400, 800, 1600]);
  assert.deepEqual(mediaImage(PIC.replace('800.webp', '400.webp'), BASE)?.widths, [400]);
  assert.equal(srcsetOf(mediaImage(PIC, BASE)!), `${PIC.replace('800.webp', '400.webp')} 400w, ${PIC} 800w`);
  const refused = [
    PIC.replace('https://', 'http://'),                                              // not https
    PIC.replace('media.example.test', 'evil.example.test'),                         // a foreign host
    `https://media.example.test.evil.test/storage/v1/object/public/store-media/a/800.webp`, // a host that only starts the same
    'javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.test/a/800.webp',
    `${BASE}a/800.webp"onerror="alert(1)`, `${BASE}a/800.webp'`, `${BASE}a/<b>/800.webp`,
    `${BASE}a/picture.webp`, `${BASE}a/800.png`, `${BASE}800.webp`, `${BASE}a/../b/800.webp`, `${BASE}a//800.webp`,
    `${BASE}a/800.webp?x=1`, `${BASE}${'a'.repeat(500)}/800.webp`, `${BASE}a⁦x⁩/800.webp`,
  ];
  for (const u of refused) assert.equal(mediaImage(u, BASE), null, u);
  assert.equal(mediaImage(PIC, null), null, 'no base: no picture at all');
});

test('a picture line on a page: a picture with its words; a refused one stays text and never becomes a link', () => {
  const n = rich(`פתיחה\n\n![טיפול לייזר בקליניקה](${PIC})\n\nסוף`);
  assert.deepEqual(kinds(n), ['p', 'img', 'p']);
  assert.deepEqual((n[1] as any).image, { src: PIC, widths: [400, 800], alt: 'טיפול לייזר בקליניקה' });
  for (const bad of [`![x](https://evil.test/a/800.webp)`, `![x](javascript:alert(1))`, `![x](${PIC}"onerror=x)`]) {
    const m = rich(bad);
    assert.deepEqual(kinds(m), ['p'], bad);
    assert.ok((m[0] as any).lines[0].every((x: unknown) => typeof x === 'string'), `${bad}: text only, no link`);
  }
  // words with ] or a line break do not make a picture; HTML in the words is stripped
  assert.deepEqual(kinds(rich(`![a]b](${PIC})`)), ['p']);
  assert.equal(((rich(`![<b>x</b>](${PIC})`)[0]) as any).image.alt, 'bx/b');
  // not on a policy or a product (rich false): the line stays text
  assert.deepEqual(kinds(parseRich(`![x](${PIC})`, { mediaBase: BASE, rich: false })), ['p']);
});

test('links: the sections\' rule — a path, https, whatsapp, #contact; javascript:, data:, // and quotes stay text', () => {
  assert.deepEqual(inlineOf('ראו [המחירון](/pages/מחירון) ועוד'), ['ראו ', { href: '/pages/מחירון', text: 'המחירון' }, ' ועוד']);
  assert.deepEqual(inlineOf('[וואטסאפ](whatsapp)'), [{ href: 'whatsapp', text: 'וואטסאפ' }]);
  for (const bad of ['[x](javascript:alert(1))', '[x](data:text/html,1)', '[x](//evil.test)', '[x](http://a.test)', '[x](/a"b)', '[x](vbscript:1)']) {
    assert.ok(inlineOf(bad).every((p) => typeof p === 'string'), bad);
  }
  assert.equal(richHref('javascript:alert(1)'), null);
  assert.equal(richHref('https://ok.example.test/a'), 'https://ok.example.test/a');
  // a placeholder [ … ] with no (…) is untouched
  assert.deepEqual(inlineOf('[שם העסק] בע"מ'), ['[שם העסק] בע"מ']);
});

test('cards: blank lines between them, a title each (else dropped), at most 12; links and pictures checked', () => {
  const block = [':::cards', `![](${PIC})`, '### הסרת שיער', 'טיפול מהיר ונעים', '[לפרטים](/pages/laser)', '',
    '### בלי תמונה', '[x](javascript:alert(1))', '', 'שורה בלי כותרת', ':::'].join('\n');
  const n = rich(block);
  assert.deepEqual(kinds(n), ['cards']);
  const cards = (n[0] as any).cards;
  assert.equal(cards.length, 2, 'a card without a title is dropped');
  assert.deepEqual(cards[0], { title: 'הסרת שיער', text: 'טיפול מהיר ונעים', image: { src: PIC, widths: [400, 800], alt: '' }, link: { href: '/pages/laser', label: 'לפרטים' } });
  assert.equal(cards[1].link, null, 'a javascript: link is never a link');
  const many = `:::cards\n${Array.from({ length: 15 }, (_, i) => `### כרטיס ${i}`).join('\n\n')}\n:::`;
  assert.equal((rich(many)[0] as any).cards.length, MAX_CARDS);
  // a foreign picture in a card: the card stays, without the picture
  assert.equal((rich(':::cards\n![x](https://evil.test/a/800.webp)\n### א\n:::')[0] as any).cards[0].image, null);
});

test('broken blocks stay text: unclosed, nested, a form inside cards, a stray closing line', () => {
  const unclosed = rich(':::cards\n### א\nטקסט');
  assert.ok(!kinds(unclosed).includes('cards'));
  assert.match(JSON.stringify(unclosed), /:::cards/);
  const nested = rich(':::cards\n### א\n:::cards\n### ב\n:::\n### ג\n:::');
  assert.ok(!kinds(nested).includes('cards'), 'a block inside a block: no cards at all');
  assert.match(JSON.stringify(nested), /:::cards/);
  const formInside = rich(':::cards\n### א\n:::form\n:::');
  assert.ok(!kinds(formInside).includes('form') && !kinds(formInside).includes('cards'));
  assert.deepEqual(kinds(rich(':::')), ['p']);
  assert.deepEqual(kinds(rich(':::script alert(1)')), ['p']);
  assert.deepEqual(kinds(parseRich(':::cards\n### א\n:::', { mediaBase: BASE, rich: false })), ['p', 'h3', 'p'], 'not on a policy');
});

test('the form: the subject from its line, else the page\'s title, cut to 60 — one per page', () => {
  assert.deepEqual(rich(':::form לייזר')[0], { t: 'form', subject: 'לייזר' });
  assert.deepEqual(rich(':::form', 'קורס איפור')[0], { t: 'form', subject: 'קורס איפור' });
  assert.equal((rich(`:::form ${'א'.repeat(80)}`)[0] as any).subject.length, 60);
  assert.deepEqual(kinds(rich(':::form א\n\n:::form ב')), ['form'], 'a second form is ignored');
  assert.equal(formCount(':::form א\nטקסט\n:::form'), 2);
});

test('the editor\'s warnings, with line numbers', () => {
  const p = richProblems(['![](' + PIC + ')', '![x](https://evil.test/a/800.webp)', '[x](javascript:1)', ':::cards', 'בלי כותרת', ':::', ':::form', ':::form'].join('\n'), BASE);
  const lines = p.map((x) => x.line);
  assert.deepEqual(lines, [1, 2, 3, 5, 8]);
  assert.match(p[0].message, /תיאור/);
  assert.match(p[1].message, /לא תוצג/);
  assert.match(p[4].message, /טופס השני/);
  assert.deepEqual(richProblems('## כותרת\nטקסט [קישור](/pages/a)', BASE), []);
});

test('formatCards ↔ the parser, and editing the block the cursor is in', () => {
  const block = formatCards([
    { title: 'הסרת שיער', text: 'שורה\nקצרה', image: PIC, alt: 'מכשיר [לייזר]', href: '/pages/laser', label: '' },
    { title: '', text: 'בלי כותרת — לא נכתב', image: '', alt: '', href: '', label: '' },
    { title: 'קורס', text: '### לא כותרת', image: '', alt: '', href: '', label: '' },
  ]);
  assert.equal(block, `:::cards\n![מכשיר לייזר](${PIC})\n### הסרת שיער\nשורה קצרה\n[לפרטים](/pages/laser)\n\n### קורס\nלא כותרת\n:::`);
  const cards = (rich(block)[0] as any).cards;
  assert.deepEqual(cards.map((c: any) => c.title), ['הסרת שיער', 'קורס']);
  const text = `פתיחה\n\n${block}\n\nסוף`;
  const at = cardsBlockAt(text, text.indexOf('קורס'));
  assert.ok(at);
  assert.equal(text.slice(at!.start, at!.end), block);
  assert.equal(at!.cards[0].image, PIC);
  assert.equal(cardsBlockAt(text, 2), null, 'outside the block');
  assert.deepEqual(insertBlock('א\nב', 1, 'X'), { text: 'א\n\nX\n\nב', caret: 4 });
  assert.deepEqual(insertBlock('', 0, 'X'), { text: 'X', caret: 1 });
});

// the RichText of 2.128 (ui.tsx), word for word — a policy and a product's description must render exactly as before
function OldRichText({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) { const lines = para; out.push(h('p', { key: out.length }, lines.map((l, j) => h('span', { key: j }, j > 0 && h('br'), l)))); para = []; }
    if (list.length) { const items = list; out.push(h('ul', { key: out.length }, items.map((l, j) => h('li', { key: j }, l)))); list = []; }
  };
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    const m = line.match(/^(#{2,3})\s+(.+)$/);
    if (m) { flush(); out.push(h(m[1].length === 2 ? 'h2' : 'h3', { key: out.length }, m[2])); continue; }
    const li = line.match(/^[-*•]\s+(.+)$/);
    if (li) { if (para.length) flush(); list.push(li[1]); continue; }
    if (list.length) flush();
    para.push(line);
  }
  flush();
  return h('div', { className: 'prose' }, out);
}
const render = (props: Parameters<typeof RichText>[0]) => renderToStaticMarkup(h(RichText, props));

test('a policy / a product\'s description: the same HTML as before (no link written in it), links added', () => {
  const samples = [
    '## ביטולים והחזרות\nאפשר לבטל עסקה תוך 14 יום.\nשורה שנייה\n\n- פריט א\n* פריט ב\n• פריט ג\nפסקה אחרי רשימה\n\n### פרטים\n[שם העסק] בע"מ, <b>לא HTML</b>',
    `![x](${PIC})\n:::cards\n### א\n:::\n:::form`,
    '', '\r\n\r\n## כותרת\r\nטקסט',
  ];
  // 2.140.3: a ### with no ## before it is a heading one level under the page's (h2.rt-sub) — the old HTML otherwise
  const subFirst = (html: string) => html.replace(/^(.*?)<h3>([^<]*)<\/h3>/s, (m, pre: string, t: string) => (pre.includes('<h2') ? m : `${pre}<h2 class="rt-sub">${t}</h2>`));
  for (const t of samples) assert.equal(render({ text: t }), subFirst(renderToStaticMarkup(h(OldRichText, { text: t }))), JSON.stringify(t));
  assert.match(render({ text: 'ראו [המחירון](/pages/a)' }), /<a href="\/pages\/a">המחירון<\/a>/);
  assert.doesNotMatch(render({ text: '[x](javascript:alert(1))' }), /<a /);
});

test('2.140.3: headings never skip a level — a ### before any ## is an h2 (looks like a ###), after a ## an h3', () => {
  assert.equal(render({ text: '### א\nטקסט\n## ב\n### ג' }), '<div class="prose"><h2 class="rt-sub">א</h2><p><span>טקסט</span></p><h2>ב</h2><h3>ג</h3></div>');
  assert.equal(render({ text: '### א\n### ב' }), '<div class="prose"><h2 class="rt-sub">א</h2><h2 class="rt-sub">ב</h2></div>');
});

test('a content page renders pictures, cards and no HTML from the text; the first picture eager, the rest lazy', () => {
  process.env.STORE_MEDIA_BASE = BASE;
  try {
    const html = render({ rich: true, text: `![א](${PIC})\n\n![ב<script>](${PIC})\n\n:::cards\n![](${PIC})\n### כרטיס\n[לפרטים](/pages/x)\n:::` });
    assert.match(html, /loading="eager"[^>]*fetchPriority="high"|fetchPriority="high"[^>]*loading="eager"/i);
    assert.equal((html.match(/loading="lazy"/g) ?? []).length, 2, 'the second picture and the card\'s');
    assert.match(html, /srcSet="[^"]*400\.webp 400w, [^"]*800\.webp 800w"/);
    assert.match(html, /<ul class="rt-cards" role="list"><li class="card3 rt-card"><a class="card3-link" href="\/pages\/x">/);
    assert.doesNotMatch(html, /<script/);
    assert.match(html, /<h2 class="card3-title">כרטיס<\/h2>/, 'right under the page\'s h1: the card titles are h2');
    assert.match(render({ rich: true, text: '## טיפולים\n:::cards\n### א\n:::' }), /<h2>טיפולים<\/h2><\/div><ul class="rt-cards" role="list"><li class="card3 rt-card"><div class="card3-body"><h3 class="card3-title">א<\/h3>/);
    assert.doesNotMatch(html, /style=/);
  } finally { delete process.env.STORE_MEDIA_BASE; }
});

test('the page form sends its subject as the topic and no country; the contact section as before', () => {
  assert.deepEqual(formTopic({ kind: 'contact', subject: ` לייזר  ${'א'.repeat(70)}`, country: false, chosenTopic: 'אחר', chosenCountry: 'ישראל' }),
    { topic: `לייזר ${'א'.repeat(54)}`, country: '' });
  assert.deepEqual(formTopic({ kind: 'contact', country: true, chosenTopic: 'אחר', chosenCountry: 'ישראל' }), { topic: 'אחר', country: 'ישראל' });
  assert.deepEqual(formTopic({ kind: 'quote', country: true, chosenTopic: '', chosenCountry: 'ישראל' }), { topic: '', country: '' });
  const t = formTopic({ kind: 'contact', subject: 'לייזר', country: false, chosenTopic: '', chosenCountry: '' });
  const r = readLead({ kind: 'contact', request: '6f1d2c3b-4a59-4e7f-8a1b-2c3d4e5f6a7b', name: 'דנה כהן', phone: '050-0000001', email: 'dana@example.test', ...t, page: '/pages/laser' });
  assert.ok(r.ok);
  if (r.ok) { assert.equal(r.input.topic, 'לייזר'); assert.equal(r.input.country, ''); assert.equal(r.input.page, '/pages/laser'); }
});

test('PayPlus: "THIS COMPANY DONT HAVE THE PERMISSION TO USE THE API" (HTTP 422) is its own kind — a key named still wins', () => {
  assert.equal(answerKind(422, 'THIS COMPANY DONT HAVE THE PERMISSION TO USE THE API'), 'permission');
  assert.equal(answerKind(422, 'this company dont have the permission to use the api 422'), 'permission');
  assert.equal(answerKind(401, 'Invalid api key'), 'keys');
  assert.equal(answerKind(403, 'IP not allowed'), 'origin');
  assert.equal(answerKind(403, 'no permission for this IP'), 'origin');
  const a = payplusAnswer(422, { results: { status: 'error', code: '1', description: 'THIS COMPANY DONT HAVE THE PERMISSION TO USE THE API' } }, '',
    { api_key: 'api-key-0123456789', secret_key: 'secret-0123456789' } as any, false);
  assert.equal(a.kind, 'permission');
  assert.equal(a.http, 422);
  assert.equal(a.env, 'production');
});
