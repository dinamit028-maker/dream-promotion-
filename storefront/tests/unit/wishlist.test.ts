import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readWish, toggleWish, removeWish, hasWish, wishKey, WISH_MAX } from '../../src/lib/wishlist';

const a = { slug: 'shirt-a', name: 'Shirt A', image: 'https://x.example/a.webp' };
const b = { slug: 'shirt-b', name: 'Shirt B', image: '' };

test('wishlist: malformed text is an empty list, bad rows are left out', () => {
  assert.deepEqual(readWish(null), []);
  assert.deepEqual(readWish('{oops'), []);
  assert.deepEqual(readWish('{"a":1}'), []);
  const out = readWish(JSON.stringify([a, { slug: 'x/y', name: 'n' }, { slug: 'z', name: '' }, a, { ...b, image: 'javascript:alert(1)' }, 7]));
  assert.deepEqual(out, [a, b]);
});

test('wishlist: toggle adds to the top and removes; the list is capped', () => {
  let l = toggleWish([], a);
  l = toggleWish(l, b);
  assert.deepEqual(l.map((i) => i.slug), ['shirt-b', 'shirt-a']);
  assert.ok(hasWish(l, 'shirt-a'));
  l = toggleWish(l, a);
  assert.deepEqual(l.map((i) => i.slug), ['shirt-b']);
  assert.deepEqual(removeWish(l, 'shirt-b'), []);
  const many = Array.from({ length: WISH_MAX + 5 }, (_, n) => ({ slug: `p${n}`, name: `P${n}`, image: '' }));
  const full = readWish(JSON.stringify(many));
  assert.equal(full.length, WISH_MAX);
  assert.equal(toggleWish(full, { slug: 'new', name: 'New', image: '' })[0].slug, 'new');
  assert.equal(toggleWish(full, { slug: 'new', name: 'New', image: '' }).length, WISH_MAX);
});

test('wishlist: one key per store; no price or stock is kept', () => {
  assert.notEqual(wishKey('s1'), wishKey('s2'));
  const kept = readWish(JSON.stringify([{ ...a, price: 10, stock: 3 }]));
  assert.deepEqual(Object.keys(kept[0]).sort(), ['image', 'name', 'slug']);
});
