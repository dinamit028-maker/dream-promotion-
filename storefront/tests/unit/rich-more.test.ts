/**
 * 2.133 — a folded part in a page (":::more <title>" … ":::", lib/rich-text.ts): a native <details>, closed by default, in the
 * FAQ's look; the title is required (at most 120); unclosed, empty, untitled or with another block inside — its lines stay text
 * and richProblems says why; at most 20 a page; a long list inside goes into columns on a wide screen (.rt-more-cols).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { insertBlock, MAX_MORE, MORE_TEMPLATE, MORE_TITLE_MAX, parseRich, richProblems, type RichNode } from '../../src/lib/rich-text';
import { RichText } from '../../src/components/RichText';

const rich = (t: string) => parseRich(t, { mediaBase: null, rich: true });
const TOWNS = Array.from({ length: 8 }, (_, i) => `- עיר ${i + 1}`);

test(':::more — a title and its inside (headings, lists, paragraphs, links) as one node; text before and after as before', () => {
  const text = ['פתיחה.', '', ':::more  אזורי   שירות ', '### צפון', ...TOWNS, '', 'ועוד [עמוד](/pages/about).', ':::', '', 'סוף.'].join('\n');
  const nodes = rich(text);
  assert.deepEqual(nodes.map((n) => n.t), ['p', 'more', 'p']);
  const m = nodes[1] as Extract<RichNode, { t: 'more' }>;
  assert.equal(m.title, 'אזורי שירות');
  assert.deepEqual(m.nodes.map((n) => n.t), ['h3', 'ul', 'p']);
  assert.equal((m.nodes[1] as Extract<RichNode, { t: 'ul' }>).items.length, 8);
  assert.deepEqual((m.nodes[2] as Extract<RichNode, { t: 'p' }>).lines[0], ['ועוד ', { href: '/pages/about', text: 'עמוד' }, '.']);
  assert.deepEqual(richProblems(text, null), []);
});

test(':::more unclosed — its lines are text, the problem names its line', () => {
  const text = ['פתיחה.', '', ':::more אזורים', '- תל אביב', '- חיפה'].join('\n');
  const nodes = rich(text);
  assert.ok(!nodes.some((n) => n.t === 'more'));
  assert.deepEqual(nodes[1], { t: 'p', lines: [[':::more אזורים']] });
  assert.deepEqual(nodes[2], { t: 'ul', items: [['תל אביב'], ['חיפה']] });
  const p = richProblems(text, null);
  assert.equal(p.length, 1);
  assert.equal(p[0].line, 3);
  assert.match(p[0].message, /לא נסגר/);
});

test(':::more with another block inside (nested, cards, form, facts) — refused: the whole block is text', () => {
  for (const inner of [':::more פנימי', ':::cards', ':::form', ':::facts']) {
    const text = [':::more חיצוני', 'שורה', inner, 'עוד', ':::', ':::'].join('\n');
    const nodes = rich(text);
    assert.ok(!nodes.some((n) => n.t === 'more' || n.t === 'cards' || n.t === 'form' || n.t === 'facts'), inner);
    assert.ok(JSON.stringify(nodes).includes(':::more חיצוני'), `${inner}: the marker stays text`);
    const p = richProblems(text, null);
    assert.equal(p[0].line, 1);
    assert.match(p[0].message, /בלוק בתוך בלוק/, inner);
  }
});

test(':::more without a title, or empty — text, and a problem', () => {
  for (const [text, re] of [[':::more\n- א\n:::', /אין כותרת/], [':::more   \n- א\n:::', /אין כותרת/], [':::more כותרת\n\n:::', /ריק/], [':::more כותרת\n:::', /ריק/]] as const) {
    const nodes = rich(text);
    assert.ok(!nodes.some((n) => n.t === 'more'), text);
    const p = richProblems(text, null);
    assert.equal(p.length, 1, text);
    assert.match(p[0].message, re);
  }
  // not a content page (a policy): never a fold — the line is text
  assert.ok(!parseRich(':::more כותרת\n- א\n:::', { mediaBase: null, rich: false }).some((n) => n.t === 'more'));
});

test(':::more — a long title is cut to 120 with a warning; more than 20 a page — the rest shown open; a problem inside names the page\'s line', () => {
  const long = 'א'.repeat(MORE_TITLE_MAX + 10);
  const [m] = rich(`:::more ${long}\nשורה\n:::`) as Extract<RichNode, { t: 'more' }>[];
  assert.equal(m.title.length, MORE_TITLE_MAX);
  assert.match(richProblems(`:::more ${long}\nשורה\n:::`, null)[0].message, /ארוכה/);
  const many = Array.from({ length: MAX_MORE + 2 }, (_, i) => `:::more חלק ${i + 1}\nשורה ${i + 1}\n:::`).join('\n\n');
  const nodes = rich(many);
  assert.equal(nodes.filter((n) => n.t === 'more').length, MAX_MORE);
  assert.equal(nodes.filter((n) => n.t === 'p').length, 2);
  assert.equal(richProblems(many, null).length, 1);
  const bad = richProblems('פתיחה\n\n:::more חלק\nשורה\n[x](javascript:void)\n:::', null);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].line, 5);
});

test(':::more renders a closed <details> in the FAQ look; a long list in columns, a short one not; the editor\'s template parses clean', () => {
  const html = renderToStaticMarkup(h(RichText, { text: [':::more אזורי שירות', ...TOWNS, '', '- קצר', ':::'].join('\n'), rich: true }));
  assert.match(html, /<div class="faq rt-more"><details><summary>אזורי שירות<\/summary><div class="rt-more-body">/);
  assert.doesNotMatch(html, /<details[^>]*open/);
  assert.equal((html.match(/class="rt-more-cols"/g) ?? []).length, 1);
  assert.match(html, /<ul><li>קצר<\/li><\/ul>/);
  // the title is text, never markup
  assert.match(renderToStaticMarkup(h(RichText, { text: ':::more <img src=x onerror=alert(1)>\nשורה\n:::', rich: true })), /<summary>&lt;img src=x onerror=alert\(1\)&gt;<\/summary>/);
  assert.deepEqual(richProblems(MORE_TEMPLATE, null), []);
  assert.equal(insertBlock('א', 1, MORE_TEMPLATE).text, `א\n\n${MORE_TEMPLATE}`);
});
