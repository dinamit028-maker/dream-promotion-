/**
 * The hero's opening animation (2.130): off unless the business turned it on ('on'); anything else — absent, empty, junk,
 * true, 1 — is off, in the bags template and in a kit. The CSS: once, under 1.4s, never hides anything without animations
 * (fill "backwards", never opacity 0) and nothing at all for whoever asked for less motion.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { heroLayer, heroReveal, resolveTheme } from '../../src/lib/theme';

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
  // float's own endless motion (hero-float — the variant's, not the opening's) is left out of the opening's checks
  const opening = (r: string) => r.replace(/,\s*hero-float [^,;]*/g, '');
  const animations = rules.filter((r) => /animation:/.test(r)).map(opening);
  assert.ok(animations.length >= 3, 'the picture, the full-image zoom and the words');
  for (const r of animations) {
    assert.match(r, /\bbackwards\b/, `fill backwards (nothing held after it, nothing hidden without it): ${r}`);
    assert.doesNotMatch(r, /infinite|both|forwards/, `runs once: ${r}`);
  }
  const ms = (s: string) => (s.endsWith('ms') ? Number(s.slice(0, -2)) : Number(s.slice(0, -1)) * 1000);
  // every animation of every rule: its duration, and its delay when it has one (the words' delays are rules of their own)
  const ends = animations.flatMap((r) => r.replace(/^[^{]*\{\s*animation:\s*/, '').replace(/;\s*\}$/, '').split(/,\s*(?=hero-)/).map((a) => {
    const times = [...a.matchAll(/(?<![\w.(-])([\d.]+m?s)\b/g)].map((m) => ms(m[1]));
    return times[0] + (times[1] ?? 0);
  }));
  const delays = [...css.matchAll(/\.hero-text > \S+ \{ animation-delay: ([\d.]+m?s); \}/g)].map((m) => ms(m[1]));
  assert.ok(delays.length >= 8, 'the words, without and with a top picture');
  const total = Math.max(...ends, Math.max(...delays) + 600);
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
  const off = /\.hero--reveal :is\(\.hero-media, \.hero-media > \*, \.hero-img, \.hero-layer, \.hero-text > \*\) \{ animation: none !important; \}/;
  assert.match(css, new RegExp(`@media \\(prefers-reduced-motion: reduce\\) \\{\\s*${off.source}`), 'reduced motion: none at all');
  assert.match(css, new RegExp(`html\\.edit-swapped ${off.source}`), 'the live editor: not again after each edit');
  // float with a top picture: the picture opens, then floats as always — the same timing as float's own rule, after the opening
  const floatOwn = css.match(/\.hero--float \.hero-img \{[^}]*animation: (hero-float [^;]+);/)![1];
  assert.equal(floatOwn, 'hero-float 7s ease-in-out infinite alternate');
  assert.match(css, /\.hero--reveal\.hero--float\.hero-has-layer \.hero-media > \.hero-img \{ animation: hero-reveal-media \.95s cubic-bezier\([^)]*\) backwards, hero-float 7s ease-in-out \.95s infinite alternate; \}/);
  assert.match(css, /html\.edit-swapped \.hero--reveal\.hero--float \.hero-img \{ animation: hero-float 7s ease-in-out infinite alternate !important; \}/, 'the editor: still floating');
  // the frame clips the layer's way in — never the slider's bleed or float's turn and shadow
  assert.match(css, /\.hero--reveal\.hero-has-layer:not\(\.hero--full-image, \.hero--slider, \.hero--float\) \.hero-media \{ overflow: clip; \}/);
  // the layer never takes a click (outside the editor) and stays inside its frame, under the words
  assert.match(css, /\.hero-layer:not\(\[data-edit-image\]\) \{ pointer-events: none; \}/);
  assert.match(css, /\.hero-has-layer:not\(\.hero--full-image\) \.hero-media \{ position: relative; isolation: isolate; \}/);
  // the top picture: one animation per direction, each from its own side (physical), never from opacity 0
  for (const [from, keyframe] of [['left', /translate: -30% 0/], ['right', /translate: 30% 0/], ['bottom', /translate: 0 30%/], ['top', /translate: 0 -30%/], ['fade', /opacity: \.15; scale/]] as const) {
    const k = css.match(new RegExp(`@keyframes hero-layer-${from} \\{ from \\{([^}]*)\\}`));
    assert.ok(k, `hero-layer-${from}`);
    assert.match(k![1], keyframe, from);
    if (from !== 'left') assert.match(css, new RegExp(`\\.hero--reveal\\.hero-from-${from} \\.hero-layer \\{ animation-name: hero-layer-${from}; \\}`));
  }
});

test('the top picture (layer): none without a picture; only a safe https picture; its words, else alt=""; side and direction default to left; junk → defaults', () => {
  const hero = (settings: unknown) => heroOf('kit', settings);
  assert.equal(heroLayer(hero({})), null, 'no layer by default');
  assert.equal(heroLayer(resolveTheme('bags', {}).sections.find((s) => s.type === 'hero')!.settings), null);
  const own = resolveTheme('kit', { sections: [{ id: 'opening', type: 'hero', settings: {} }] }).sections[0].settings;
  assert.deepEqual([own.layer, own.layerAlt, own.layerSide, own.layerFrom], ['', '', '', ''], 'a kit\'s own hero starts empty');
  assert.equal(heroLayer(own), null);
  const pic = 'https://media.example.co/storage/v1/object/public/store-media/s/owner.webp';
  assert.deepEqual(heroLayer(hero({ layer: pic, layerAlt: 'דנה, הבעלים' })), { src: pic, alt: 'דנה, הבעלים', side: 'left', from: 'left' });
  assert.deepEqual(heroLayer(hero({ layer: pic })), { src: pic, alt: '', side: 'left', from: 'left' }, 'no words: alt="" (never the title again)');
  assert.equal(heroLayer({ layer: pic, layerAlt: '   ' })!.alt, '', 'blank words: alt=""');
  for (const side of ['left', 'right'] as const) for (const from of ['left', 'right', 'bottom', 'top', 'fade'] as const) {
    const l = heroLayer(hero({ layer: pic, layerSide: side, layerFrom: from }))!;
    assert.deepEqual([l.side, l.from], [side, from]);
  }
  for (const junk of ['start', 'end', 'LEFT', 'center', '', 1, true, null, {}]) {
    const l = heroLayer(hero({ layer: pic, layerSide: junk, layerFrom: junk }))!;
    assert.deepEqual([l.side, l.from], ['left', 'left'], `junk ${JSON.stringify(junk)} → the defaults`);
    // straight from settings that never passed the schema, too
    const raw = heroLayer({ layer: pic, layerSide: junk, layerFrom: junk })!;
    assert.deepEqual([raw.side, raw.from], ['left', 'left']);
  }
  // only a picture the storefront may show (the same rule as the hero's picture — safeImage: https, no quotes or spaces)
  for (const bad of ['http://media.example.co/a.webp', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '//evil.co/a.png', 'https://x.co/a b.png', 'https://x.co/"onerror=x', 'owner.webp', 1, true]) {
    assert.equal(heroLayer(hero({ layer: bad })), null, `not a layer: ${JSON.stringify(bad)}`);
    assert.equal(heroLayer({ layer: bad }), null);
  }
});
