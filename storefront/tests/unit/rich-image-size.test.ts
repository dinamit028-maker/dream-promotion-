/**
 * 2.141.3 (qa): a content page's picture in RichText gets width/height from ctx.sizes when its size is known, and none when it
 * is not (the fallback); a card's picture never gets them; richCtx never throws when no size can be read.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichText, type RichCtx } from '../../src/components/RichText';
import { sizesOf } from '../../src/lib/image-size';

const BASE = 'https://cdn.test/storage/v1/object/public/store-media/';
const A = `${BASE}b/store/s1/800.webp`;
const B = `${BASE}b/store/s2/800.webp`;
const C = `${BASE}b/store/s3/800.webp`;
const text = `![אחת](${A})\n\nטקסט\n\n![שתיים](${B})\n\n:::cards\n![](${C})\n### כותרת\nשורה\n:::`;
const render = (ctx: RichCtx | null) => {
  process.env.STORE_MEDIA_BASE = BASE;
  try { return renderToStaticMarkup(h(RichText, { text, rich: true, ctx })); } finally { delete process.env.STORE_MEDIA_BASE; }
};
const imgTag = (html: string, src: string) => html.match(new RegExp(`<img[^>]*src="${src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`))?.[0] ?? '';
const store = { id: 's', lang: 'he', name: 'חנות' } as never;

test('a known size → width/height on the prose picture only; an unknown one and a card picture → none', () => {
  const html = render({ store, published: null, sizes: { [A]: { w: 1600, h: 900 }, [C]: { w: 800, h: 800 } } });
  const a = imgTag(html, A);
  assert.ok(a, 'the first picture renders');
  assert.match(a, /width="1600"/);
  assert.match(a, /height="900"/);
  const b = imgTag(html, B);
  assert.ok(b, 'the second picture renders');
  assert.doesNotMatch(b, /width=|height=/, 'no size known → as before');
  const c = imgTag(html, C);
  assert.ok(c, 'the card picture renders');
  assert.doesNotMatch(c, /width=|height=/, 'cards unchanged');
});

test('no sizes at all → both pictures render without width/height', () => {
  const html = render({ store, published: null });
  assert.ok(imgTag(html, A) && imgTag(html, B));
  assert.doesNotMatch(imgTag(html, A) + imgTag(html, B), /width=|height=/);
});

test('sizesOf never throws and returns nothing for an address that cannot be read', async () => {
  assert.deepEqual(await sizesOf(['http://127.0.0.1:1/x.webp']), {});
  assert.deepEqual(await sizesOf([]), {});
});

// 2.141.3 (review): which pictures are measured — the text's, also inside a folded part (:::more); never a card's
test('pictureUrls: the text pictures, inside :::more too, never a card; a text without pictures — none', async () => {
  const { pictureUrls } = await import('../../src/components/RichText');
  process.env.STORE_MEDIA_BASE = BASE;
  try {
    const more = `${text}\n\n:::more שאלות\n![שלוש](${BASE}b/store/s4/400.webp)\n:::`;
    assert.deepEqual(pictureUrls(more), [A, B, `${BASE}b/store/s4/400.webp`]);
    assert.deepEqual(pictureUrls('רק טקסט'), []);
    assert.deepEqual(pictureUrls(`![זרה](https://evil.example/x/800.webp)`), []);
  } finally { delete process.env.STORE_MEDIA_BASE; }
});
