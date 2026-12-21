// 2.146: the second picture of a product card (hover), and the focus point of the hero picture
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductCard } from '../../src/components/ui';
import { heroFocus, resolveTheme, HERO_FOCUS } from '../../src/lib/theme';
import type { Card } from '../../src/lib/types';

const pic = (n: number) => ({ url: `https://img.example.test/${n}.webp`, sizes: { '400': `https://img.example.test/${n}-400.webp` }, alt: `alt ${n}` });
const card = (over: Partial<Card> = {}): Card => ({ slug: 'a', name: 'שם', price: 10, price_max: 10, compare_at: null, in_stock: true, stock: null, image: pic(1), ...over });
const html = (c: Card) => renderToStaticMarkup(h(ProductCard, { p: c, currency: 'ILS' }));

test('a card with a second picture: one more image, decoration, lazy', () => {
  const out = html(card({ image2: pic(2) }));
  assert.equal((out.match(/<img /g) ?? []).length, 2);
  assert.match(out, /<img[^>]*src="https:\/\/img\.example\.test\/2\.webp"[^>]*alt=""[^>]*class="card-img2"|<img[^>]*alt=""[^>]*class="card-img2"/);
  assert.match(out, /class="card-img2"[^>]*loading="lazy"/);
});

test('no second picture, or no first: the card as before (one image or none)', () => {
  assert.equal(html(card()), html(card({ image2: null })));
  assert.equal((html(card()).match(/<img /g) ?? []).length, 1);
  assert.doesNotMatch(html(card({ image: null, image2: pic(2) })), /card-img2/);
  assert.doesNotMatch(html(card({ image2: { url: '', sizes: {}, alt: '' } })), /card-img2/);
});

test('the second picture is only for a real pointer, and fades only for those who did not ask for less motion', () => {
  const css = readFileSync(new URL('../../src/app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.card-media > \.card-img2 \{[^}]*opacity: 0/);
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.card-link:hover \.card-media > \.card-img2/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.card-media > \.card-img2 \{ transition: none; \} \}/);
  assert.match(css, /@media \(hover: none\), \(pointer: coarse\) \{ \.card-media > \.card-img2 \{ display: none; \} \}/);
});

test('hero focus: left / right give a class, center or anything else none; the schema keeps it to the list', () => {
  assert.deepEqual([...HERO_FOCUS], ['left', 'center', 'right']);
  assert.equal(heroFocus({ focus: 'left' }), ' hero-focus-left');
  assert.equal(heroFocus({ focus: 'right' }), ' hero-focus-right');
  for (const v of ['center', '', 'top', '"><x', undefined, 3]) assert.equal(heroFocus({ focus: v } as Record<string, unknown>), '');
  const hero = (focus: unknown) => resolveTheme('kit', { sections: [{ id: 'h', type: 'hero', settings: { focus } }] } as never).sections.find((s) => s.type === 'hero')!.settings.focus;
  assert.equal(hero('right'), 'right');
  assert.notEqual(hero('evil'), 'evil');
  const css = readFileSync(new URL('../../src/app/globals.css', import.meta.url), 'utf8');
  assert.match(css, /\.hero-focus-left \.hero-media > \.hero-img \{ object-position: 20% center; \}/);
  assert.match(css, /\.hero-focus-right \.hero-media > \.hero-img \{ object-position: 80% center; \}/);
});
