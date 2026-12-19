/**
 * 2.136: the store's CSS flows with the page's language — Hebrew and Arabic right to left, English left to right — so a side
 * is written logically (margin-inline-start, inset-inline-end, text-align: start), never left / right. The few physical
 * sides that mean a side of the screen whatever the language are listed here, each with its reason; a new one fails this test
 * until it is logical or listed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CSS = readFileSync(join(__dirname, '../../src/app/globals.css'), 'utf8');

const PHYSICAL = /^(?:left|right|margin-left|margin-right|padding-left|padding-right|border-left(?:-\w+)?|border-right(?:-\w+)?|border-(?:top|bottom)-(?:left|right)-radius|scroll-margin-(?:left|right)|scroll-padding-(?:left|right))$/;
const PHYSICAL_VALUE: Record<string, RegExp> = { 'text-align': /^(left|right)\b/, float: /^(left|right)\b/, clear: /^(left|right)\b/ };

/** selector → physical properties it may have, and why */
const ALLOWED: { selector: RegExp; props: string[]; why: string }[] = [
  { selector: /^\.a11y-fab$/, props: ['left'], why: 'the accessibility button stays bottom-left in every language (CLAUDE.md)' },
  { selector: /^\.a11y-panel$/, props: ['left'], why: 'its panel opens above it, on the same side' },
  { selector: /^\.lang-suggest$/, props: ['right'], why: '2.144.4: from 768px the language card sits bottom-right in every language — the accessibility button owns bottom-left' },
  { selector: /\.edit-add$/, props: ['left'], why: 'centred: left 50% with translateX(-50%)' },
  { selector: /\.hero-layer-(left|right) \.hero-layer$/, props: ['left', 'right'], why: 'the owner chose a side of the picture (layerSide: left / right)' },
  { selector: /\.hero--full-image\.hero-has-layer \.hero-layer$/, props: ['left', 'right'], why: 'resets the side above (auto)' },
  { selector: /\.hero--full-image\.hero-layer-(left|right) \.hero-layer$/, props: ['margin-left', 'margin-right'], why: 'the chosen side, stacked on a phone' },
  { selector: /\.ba-handle::after$/, props: ['left'], why: 'centred on the before/after handle' },
];

/** every declaration with the selector of its rule (comments removed; @media and the like opened) */
function declarations(css: string): { selector: string; prop: string; value: string; line: number }[] {
  const out: { selector: string; prop: string; value: string; line: number }[] = [];
  const src = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  const stack: string[] = [];
  let buf = '', bufStart = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') { stack.push(buf.trim()); buf = ''; bufStart = i + 1; continue; }
    if (ch === '}' || ch === ';') {
      const selector = stack[stack.length - 1] ?? '';
      const m = /^\s*([-\w]+)\s*:\s*([\s\S]*)$/.exec(buf);
      if (m && !selector.startsWith('@')) {
        const line = src.slice(0, bufStart).split('\n').length + (buf.match(/^\s*/)?.[0].split('\n').length ?? 1) - 1;
        for (const sel of selector.split(',')) out.push({ selector: sel.trim(), prop: m[1].toLowerCase(), value: m[2].trim(), line });
      }
      if (ch === '}') stack.pop();
      buf = ''; bufStart = i + 1;
      continue;
    }
    buf += ch;
  }
  return out;
}

test('the store\'s CSS: every side is logical, apart from the listed ones', () => {
  const decls = declarations(CSS);
  assert.ok(decls.length > 500, 'the parser reads the file');
  const bad: string[] = [];
  const used = new Set<number>();
  for (const d of decls) {
    const physical = PHYSICAL.test(d.prop) || (PHYSICAL_VALUE[d.prop]?.test(d.value) ?? false);
    if (!physical) continue;
    const i = ALLOWED.findIndex((a) => a.selector.test(d.selector) && a.props.includes(d.prop));
    if (i < 0) bad.push(`line ${d.line}: ${d.selector} { ${d.prop}: ${d.value} }`);
    else used.add(i);
  }
  assert.deepEqual(bad, [], 'use the logical property (inline-start / inline-end, inset-inline, text-align: start)');
  assert.deepEqual(ALLOWED.filter((_, i) => !used.has(i)).map((a) => a.selector.source), [], 'an allowance nothing uses: remove it');
});

test('the parser itself: finds a physical side and a logical one', () => {
  const d = declarations('.a{margin-left:1px;margin-inline-start:2px}@media (min-width:1px){.b,.c{text-align:right}}');
  assert.deepEqual(d.map((x) => `${x.selector}|${x.prop}|${x.value}`), ['.a|margin-left|1px', '.a|margin-inline-start|2px', '.b|text-align|right', '.c|text-align|right']);
});

test('the accessibility button keeps its side, and a left-to-right phone page leaves room under it', () => {
  assert.match(CSS, /\.a11y-fab\s*\{[^}]*left:\s*16px;[^}]*bottom:\s*16px/);
  assert.match(CSS, /@media \(max-width: 639px\)\s*\{\s*html\[dir="ltr"\] body\.multi-lang:has\(\.a11y-fab\) \.site-footer \{ padding-bottom: 76px; \}/);
});

test('2.136 review: the footer\'s room is for a site with more than one language only — an English store of one language as before', () => {
  assert.doesNotMatch(CSS, /html\[dir="ltr"\] body:has\(\.a11y-fab\)/, 'never every left-to-right page');
  const layout = readFileSync(join(__dirname, '../../src/app/layout.tsx'), 'utf8');
  assert.match(layout, /full && full\.languages\.length > 1 \? 'multi-lang' : ''/, 'the class only on a site with more than one language');
});

test('Arabic: its own font first, Rubik for the letters the store\'s font has not', () => {
  assert.match(CSS, /html:lang\(ar\) body\s*\{[^}]*font-family:\s*var\(--font-ar,[^}]*'Rubik Variable'/);
});
