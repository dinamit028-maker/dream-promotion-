/**
 * 2.133: a store thumbnail's srcSet (lib/responsive-image.ts) lists only files that surely exist — 400.webp (made of every
 * picture) and the saved file itself; never a size bigger than the saved one (plannedSizes never enlarges). src unchanged.
 * Any other address — nothing added.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { responsive, SIZES } from '../../src/lib/responsive-image';

const DIR = 'https://abc.supabase.co/storage/v1/object/public/store-media/11111111-2222-3333-4444-555555555555/store/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d/';

test('a saved 400: no srcSet (a small picture may have no other size)', () => {
  assert.deepEqual(responsive(`${DIR}400.webp`, 'grid'), {});
  assert.deepEqual(responsive(`${DIR}400.webp`, 'small'), {});
});

test('a saved 800: only the 400 and 800 files — never 1600, which may not exist', () => {
  assert.deepEqual(responsive(`${DIR}800.webp`, 'grid'), { srcSet: `${DIR}400.webp 400w, ${DIR}800.webp 800w`, sizes: SIZES.grid });
});

test('a saved 1600: the 400 and 1600 files (800 is not listed — only what is surely there)', () => {
  assert.deepEqual(responsive(`${DIR}1600.webp`, 'small'), { srcSet: `${DIR}400.webp 400w, ${DIR}1600.webp 1600w`, sizes: '160px' });
});

test('the sizes per thumbnail layout', () => {
  assert.equal(responsive(`${DIR}800.webp`, 'grid').sizes, '(max-width: 699px) 50vw, 33vw');
  assert.equal(responsive(`${DIR}800.webp`, 'small').sizes, '160px');
});

test('anything else is left as it is: other sizes, other files, other folders, a query, kit pictures, http, nothing', () => {
  for (const src of [
    `${DIR}1200.webp`, `${DIR}800.jpg`, `${DIR}800.webp?v=2`, `${DIR.replace('/store/', '/media/')}800.webp`,
    'https://cdn.example.test/store/not-a-uuid/800.webp', '/kit-images/beauty/hero-1.webp', DIR.replace('https', 'http') + '800.webp',
    `${DIR}800.webp" onerror="x`, '', null, undefined,
  ]) assert.deepEqual(responsive(src as string, 'grid'), {}, String(src));
});

test('2.141.2: the logo — 400 and the saved size, for about 220px', () => {
  const base = 'https://x.supabase.co/storage/v1/object/public/store-media/b/store/12345678-1234-1234-1234-123456789abc/';
  assert.deepEqual(responsive(`${base}800.webp`, 'logo'), { srcSet: `${base}400.webp 400w, ${base}800.webp 800w`, sizes: '220px' });
  assert.deepEqual(responsive(`${base}400.webp`, 'logo'), {});
  assert.deepEqual(responsive('https://elsewhere.example/logo.png', 'logo'), {});
});
