/** 2.133 QA — srcset only for /store/<uuid>/(400|800|1600).webp on https; everything else gets nothing */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { responsive, SIZES } from '../../src/lib/responsive-image';

const U = '0b9e7f3a-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const base = `https://cdn.example.test/storage/v1/object/public/store-media/biz/store/${U}`;

test('a store picture: srcset only lists files of the same folder, 400 and the saved size, never bigger than saved', () => {
  for (const w of [800, 1600]) {
    const r = responsive(`${base}/${w}.webp`, 'grid');
    assert.equal(r.srcSet, `${base}/400.webp 400w, ${base}/${w}.webp ${w}w`);
    assert.equal(r.sizes, SIZES.grid);
  }
  assert.equal(responsive(` ${base}/800.webp `, 'small').sizes, SIZES.small, 'trimmed');
  assert.deepEqual(responsive(`${base}/400.webp`, 'grid'), {}, 'a saved 400: nothing to choose from');
});

test('anything else: nothing added', () => {
  const no = [
    `${base}/1200.webp`, `${base}/400.png`, `${base}/400.webp?x=1`, `${base}/400.webp#f`, `${base}/400.webp/`, `${base}/400.webp.evil`,
    `http://cdn.example.test/store/${U}/400.webp`, `//cdn.example.test/store/${U}/400.webp`, `/store/${U}/400.webp`,
    `${base}/../400.webp`, `https://cdn.example.test/store/not-a-uuid/400.webp`, `https://cdn.example.test/store/${U}/x/400.webp`,
    `https://cdn.example.test/kits/fashion/400.webp`, `javascript:alert(1)//store/${U}/400.webp`, `${base}/400.webp" onerror="x`,
    `https://cdn.example.test/a b/store/${U}/400.webp`, `https://cdn.example.test/store/${U}/0400.webp`, '', '   ', null, undefined,
  ];
  for (const s of no) assert.deepEqual(responsive(s as any, 'grid'), {}, String(s));
});
