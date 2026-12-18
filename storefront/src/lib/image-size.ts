import { unstable_cache } from 'next/cache';

/**
 * 2.141.3 — the width and height of a picture of a content page (`![…](…)` in RichText), so the browser keeps its place before
 * it arrives and the text under it does not jump (desktop CLS 0.13 on a page with a picture). Only the ratio matters: the
 * picture is still width 100% / height auto (globals.css .prose figure.rt-img img), so the look is the same.
 * Read from the first bytes of the file (WebP / JPEG / PNG header), once per picture: a picture's address never changes its
 * content (store/<uuid>/<size>.webp), so the answer is kept with no time limit. Anything unclear → null (no size, as before).
 */
export interface Size { w: number; h: number }

const ok = (w: number, h: number): Size | null => (w > 0 && h > 0 && w <= 20000 && h <= 20000 ? { w, h } : null);
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

/** the size written in a picture's header — WebP (VP8 / VP8L / VP8X), PNG or JPEG (SOF); null when it is not there */
export function sizeOf(b: Uint8Array): Size | null {
  if (b.length >= 30 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') {
    const kind = ascii(b, 12, 4);
    if (kind === 'VP8X') return ok(u24le(b, 24) + 1, u24le(b, 27) + 1);
    if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return ok(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
    if (kind === 'VP8L' && b.length >= 25 && b[20] === 0x2f) {
      const v = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
      return ok((v & 0x3fff) + 1, ((v >>> 14) & 0x3fff) + 1);
    }
    return null;
  }
  if (b.length >= 24 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && ascii(b, 12, 4) === 'IHDR') return ok(u32be(b, 16), u32be(b, 20));
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      // SOF0–SOF15, not DHT (c4), JPG (c8) or DAC (cc)
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok(u16be(b, i + 7), u16be(b, i + 5));
      if (m === 0xda || m === 0xd9) return null;
      i += 2 + u16be(b, i + 2);
    }
  }
  return null;
}

const HEAD = 65536;

async function probe(url: string): Promise<Size> {
  const res = await fetch(url, { headers: { Range: `bytes=0-${HEAD - 1}` }, signal: AbortSignal.timeout(2500), cache: 'no-store' });
  if (!res.ok || !res.body) throw new Error('no_picture');
  // read only the head, even if the server ignored the Range
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let got = 0;
  while (got < HEAD) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(got, HEAD));
  let at = 0;
  for (const p of parts) { const n = Math.min(p.length, all.length - at); all.set(p.subarray(0, n), at); at += n; if (at >= all.length) break; }
  const s = sizeOf(all);
  if (!s) throw new Error('no_size'); // thrown → not kept; the next request tries again
  return s;
}

const kept = (url: string) => unstable_cache(() => probe(url), ['picture-size', url], { revalidate: false })();

/** the sizes of these pictures (only the ones found); never throws, never waits more than ~2.5s */
export async function sizesOf(urls: string[]): Promise<Record<string, Size>> {
  const out: Record<string, Size> = {};
  await Promise.all([...new Set(urls)].slice(0, 20).map(async (u) => {
    const s = await kept(u).catch(() => null);
    if (s) out[u] = s;
  }));
  return out;
}
