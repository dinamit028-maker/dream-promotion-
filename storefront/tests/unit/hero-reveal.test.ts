/**
 * The hero's opening animation (2.130): off unless the business turned it on ('on'); anything else — absent, empty, junk,
 * true, 1 — is off, in the bags template and in a kit. The CSS: once, under 1.4s, never hides anything without animations
 * (fill "backwards", never opacity 0) and nothing at all for whoever asked for less motion.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { heroReveal, resolveTheme } from '../../src/lib/theme';

const heroOf = (template: string, settings: unknown) => {
  const t = resolveTheme(template, { sections: [{ id: 'hero', type: 'hero', settings }] });
  return t.sections.find((s) => s.id === 'hero')!.settings;
};

test('off by default: no setting saved, in the closed template and in a kit', () => {
  assert.equal(heroReveal(resolveTheme('bags', {}).sections.find((s) => s.type === 'hero')!.settings), false);
  assert.equal(heroReveal(resolveTheme('kit', {}).sections.find((s) => s.type === 'hero')!.settings), false);
  assert.equal(heroReveal(heroOf('kit', {})), false);
  const own = resolveTheme('kit', { sections: [{ id: 'opening', type: 'hero', settings: {} }] }).sections[0].settings;
  assert.equal(own.reveal, '', 'a kit\'s own hero starts empty (off)');
  assert.equal(heroReveal(own), false);
});

test('on only with "on"; junk falls back to off', () => {
  for (const template of ['bags', 'kit']) {
    assert.equal(heroReveal(heroOf(template, { reveal: 'on' })), true, `${template}: on`);
    for (const junk of ['', 'off', 'ON', ' on', 'yes', true, 1, 0, null, {}, ['on']]) {
      assert.equal(heroReveal(heroOf(template, { reveal: junk })), false, `${template}: ${JSON.stringify(junk)} is off`);
    }
  }
  assert.equal(heroReveal({}), false);
  assert.equal(heroReveal({ reveal: true }), false);
});

test('the CSS: once, short, nothing hidden without animations, nothing for reduced motion', () => {
  const css = readFileSync(path.join(__dirname, '../../src/app/globals.css'), 'utf8');
  const rules = css.match(/^\.hero--reveal[^{]*\{[^}]*\}/gm) ?? [];
  const animations = rules.filter((r) => /animation:/.test(r));
  assert.ok(animations.length >= 3, 'the picture, the full-image zoom and the words');
  for (const r of animations) {
    assert.match(r, /\bbackwards\b/, `fill backwards (nothing held after it, nothing hidden without it): ${r}`);
    assert.doesNotMatch(r, /infinite|both|forwards/, `runs once: ${r}`);
  }
  const ms = (s: string) => (s.endsWith('ms') ? Number(s.slice(0, -2)) : Number(s.slice(0, -1)) * 1000);
  const durations = animations.map((r) => ms(r.match(/animation:\s*\S+\s+([\d.]+m?s)/)![1]));
  const delays = (css.match(/\.hero--reveal \.hero-text > \S+ \{ animation-delay: ([\d.]+m?s); \}/g) ?? []).map((r) => ms(r.match(/([\d.]+m?s);/)![1]));
  assert.ok(delays.length >= 4);
  const words = animations.find((r) => r.includes('.hero-text'))!;
  const total = Math.max(...durations, Math.max(...delays) + ms(words.match(/animation:\s*\S+\s+([\d.]+m?s)/)![1]));
  assert.ok(total < 1400, `under 1.4s (${total}ms)`);
  // each @keyframes block, by counting its braces
  const keyframes = [...css.matchAll(/@keyframes hero-reveal-/g)].map((m) => {
    let depth = 0, i = css.indexOf('{', m.index!);
    const start = m.index!;
    for (; i < css.length; i++) { if (css[i] === '{') depth++; else if (css[i] === '}' && --depth === 0) break; }
    return css.slice(start, i + 1);
  });
  assert.ok(keyframes.length >= 3);
  for (const k of keyframes) {
    assert.doesNotMatch(k, /opacity:\s*0(?![.\d])/, `never opacity 0 (painted at once — LCP): ${k}`);
    assert.doesNotMatch(k, /\b(width|height|margin|padding|top|left|display)\s*:/, `no layout in the animation: ${k}`);
  }
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.hero--reveal \.hero-media, \.hero--reveal \.hero-img, \.hero--reveal \.hero-text > \* \{ animation: none; \}/);
});
