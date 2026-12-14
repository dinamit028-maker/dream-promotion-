/**
 * 2.133: a store picture in its three sizes (lib/responsive-image.ts) — srcSet with the 400 / 800 / 1600 files of the same
 * folder and a sizes that fits the layout; src unchanged. Any other address — nothing added.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { responsive, SIZES } from '../../src/lib/responsive-image';

const DIR = 'https://abc.supabase.co/storage/v1/object/public/store-media/11111111-2222-3333-4444-555555555555/store/0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d/';

test('a store picture: all three sizes from its own folder, whichever size was saved', () => {
  for (const w of [400, 800, 1600]) {
    assert.deepEqual(responsive(`${DIR}${w}.webp`, 'grid'), {
      srcSet: `${DIR}400.webp 400w, ${DIR}800.webp 800w, ${DIR}1600.webp 1600w`, sizes: '(max-width: 699px) 50vw, 33vw',
    });
  }
});

test('the sizes per layout', () => {
  assert.equal(responsive(`${DIR}800.webp`, 'hero').sizes, '100vw');
  assert.equal(responsive(`${DIR}800.webp`, 'heroLayer').sizes, '(max-width: 699px) 80vw, 40vw');
  assert.equal(responsive(`${DIR}800.webp`, 'half').sizes, SIZES.half);
});

test('anything else is left as it is: other sizes, other files, other folders, a query, kit pictures, http, nothing', () => {
  for (const src of [
    `${DIR}1200.webp`, `${DIR}800.jpg`, `${DIR}800.webp?v=2`, `${DIR.replace('/store/', '/media/')}800.webp`,
    'https://cdn.example.test/store/not-a-uuid/800.webp', '/kit-images/beauty/hero-1.webp', DIR.replace('https', 'http') + '800.webp',
    `${DIR}800.webp" onerror="x`, '', null, undefined,
  ]) assert.deepEqual(responsive(src as string, 'grid'), {}, String(src));
});
