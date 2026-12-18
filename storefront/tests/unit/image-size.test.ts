/**
 * 2.141.3: the width and height of a content page's picture, read from its first bytes (lib/image-size.ts → RichText
 * width/height), so the text under it does not jump while it loads. The heads of real files (made once with sharp) in every
 * format a store keeps: WebP lossy, lossless and with alpha (VP8 / VP8L / VP8X), JPEG with and without EXIF, PNG.
 * Anything else → null (no size — the picture is shown as before).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizeOf } from '../../src/lib/image-size';

const HEADS: Record<string, string> = {
  vp8: 'UklGRlADAABXRUJQVlA4IEQDAADwXgCdASogAxUCPmE=',
  vp8l: 'UklGRj4AAABXRUJQVlA4TDEAAAAvkMGPAQdQvCJXq/8=',
  vp8x: 'UklGRtQKAABXRUJQVlA4WAoAAAAQAAAAPwYAgwMAQUw=',
  jpeg: '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAGrAoADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCgAn1gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
  jpegExif: '/9j/4QC8RXhpZgAASUkqAAgAAAAGABIBAwABAAAAAQAAABoBBQABAAAAVgAAABsBBQABAAAAXgAAACgBAwABAAAAAgAAABMCAwABAAAAAQAAAGmHBAABAAAAZgAAAAAAAAA4YwAA6AMAADhjAADoAwAABgAAkAcABAAAADAyMTABkQcABAAAAAECAwAAoAcABAAAADAxMDABoAMAAQAAAP//AAACoAQAAQAAACwBAAADoAQAAQAAAMgAAAAAAAAA/+IB8ElDQ19QUk9GSUxFAAEBAAAB4GxjbXMEIAAAbW50clJHQiBYWVogB+IAAwAUAAkADgAdYWNzcE1TRlQAAAAAc2F3c2N0cmwAAAAAAAAAAAAAAAAAAPbWAAEAAAAA0y1oYW5keem/Vlo+AbaDI4VVRvdPqgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKZGVzYwAAAPwAAAAkY3BydAAAASAAAAAid3RwdAAAAUQAAAAUY2hhZAAAAVgAAAAsclhZWgAAAYQAAAAUZ1hZWgAAAZgAAAAUYlhZWgAAAawAAAAUclRSQwAAAcAAAAAgZ1RSQwAAAcAAAAAgYlRSQwAAAcAAAAAgbWx1YwAAAAAAAAABAAAADGVuVVMAAAAIAAAAHABzAFIARwBCbWx1YwAAAAAAAAABAAAADGVuVVMAAAAGAAAAHABDAEMAMAAAWFlaIAAAAAAAAPbWAAEAAAAA0y1zZjMyAAAAAAABDD8AAAXd///zJgAAB5AAAP2S///7of///aIAAAPcAADAcVhZWiAAAAAAAABvoAAAOPIAAAOPWFlaIAAAAAAAAGKWAAC3iQAAGNpYWVogAAAAAAAAJKAAAA+FAAC2xHBhcmEAAAAAAAMAAAACZmkAAPKnAAANWQAAE9AAAApb/9sAQwAGBAUGBQQGBgUGBwcGCAoQCgoJCQoUDg8MEBcUGBgXFBYWGh0lHxobIxwWFiAsICMmJykqKRkfLTAtKDAlKCko/9sAQwEHBwcKCAoTCgoTKBoWGigoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo/8IAEQgAyAEsAwEi',
  png: 'iVBORw0KGgoAAAANSUhEUgAAAE0AAAA3CAIAAADG0lA=',
};
const head = (k: string) => new Uint8Array(Buffer.from(HEADS[k], 'base64'));

test('WebP — lossy (VP8), lossless (VP8L) and with alpha (VP8X): the real size from the first 32 bytes', () => {
  assert.deepEqual(sizeOf(head('vp8')), { w: 800, h: 533 });
  assert.deepEqual(sizeOf(head('vp8l')), { w: 401, h: 1600 });
  assert.deepEqual(sizeOf(head('vp8x')), { w: 1600, h: 900 });
});

test('JPEG (also with EXIF and a colour profile before the frame) and PNG', () => {
  assert.deepEqual(sizeOf(head('jpeg')), { w: 640, h: 427 });
  assert.deepEqual(sizeOf(head('jpegExif')), { w: 300, h: 200 });
  assert.deepEqual(sizeOf(head('png')), { w: 77, h: 55 });
});

test('a head cut before the size — null, never a guess', () => {
  assert.equal(sizeOf(head('vp8').subarray(0, 20)), null);
  assert.equal(sizeOf(head('jpegExif').subarray(0, 300)), null);
});

test('anything else — null', () => {
  assert.equal(sizeOf(new Uint8Array()), null);
  assert.equal(sizeOf(new TextEncoder().encode('<html>not a picture</html>')), null);
  assert.equal(sizeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xd9])), null);
  const riff = new Uint8Array(40); riff.set(new TextEncoder().encode('RIFF'), 0); riff.set(new TextEncoder().encode('WEBPVP8 '), 8);
  assert.equal(sizeOf(riff), null); // a VP8 chunk without its start code
});
