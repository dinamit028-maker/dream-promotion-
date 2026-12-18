/**
 * 2.141.3: the width and height of a content page's picture, read from its first bytes (lib/image-size.ts → RichText
 * width/height), so the text under it does not jump while it loads. The heads of real files (made once with sharp) in every
 * format a store keeps: WebP lossy, lossless and with alpha (VP8 / VP8L / VP8X), JPEG with and without EXIF, PNG.
 * Anything else → null (no size — the picture is shown as before).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probe, sizeOf } from '../../src/lib/image-size';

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

// 2.141.3 (review): probe against a local server — a picture's head, a removed picture (kept as null), a server that ignores
// Range and sends more than 64KB (read stops there), a 500 and a slow server (both thrown: not kept, asked again)
test('probe: the head of a real file; 404 → null; 500 / slow → throws; a big answer without Range is cut at 64KB', async () => {
  const { createServer } = await import('node:http');
  let sentBig = 0;
  const srv = createServer((req, res) => {
    if (req.url === '/p.webp') { res.writeHead(206); res.end(Buffer.from(HEADS.vp8, 'base64')); return; }
    if (req.url === '/gone.webp') { res.writeHead(404); res.end('no'); return; }
    if (req.url === '/missing.webp') { res.writeHead(400); res.end('{"statusCode":"404"}'); return; }
    if (req.url === '/busy.webp') { res.writeHead(429); res.end(); return; }
    if (req.url === '/err.webp') { res.writeHead(500); res.end(); return; }
    if (req.url === '/slow.webp') { setTimeout(() => { res.writeHead(200); res.end(); }, 600); return; }
    if (req.url === '/big.jpg') {
      res.writeHead(200);
      const head = Buffer.from(HEADS.jpegExif, 'base64');
      const chunk = Buffer.alloc(16384);
      res.write(head);
      const more = () => { while (sentBig < 4_000_000) { sentBig += chunk.length; if (!res.write(chunk)) { res.once('drain', more); return; } } res.end(); };
      more();
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const u = (p: string) => `http://127.0.0.1:${port}${p}`;
  try {
    assert.deepEqual(await probe(u('/p.webp')), { w: 800, h: 533 });
    assert.equal(await probe(u('/gone.webp')), null);
    assert.equal(await probe(u('/missing.webp')), null); // Supabase Storage: 400 for a missing object
    await assert.rejects(probe(u('/busy.webp')));
    await assert.rejects(probe(u('/err.webp')));
    await assert.rejects(probe(u('/slow.webp'), 200));
    assert.deepEqual(await probe(u('/big.jpg')), { w: 300, h: 200 });
    assert.ok(sentBig < 4_000_000, 'the read stopped long before the whole answer');
  } finally {
    srv.closeAllConnections?.();
    await new Promise<void>((r) => srv.close(() => r()));
  }
});
