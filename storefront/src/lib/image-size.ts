import { unstable_cache } from 'next/cache';

/**
 * 2.141.3 — the width and height of a picture of a content page (`![…](…)` in RichText), so the browser keeps its place before
 * it arrives and the text under it does not jump (desktop CLS 0.13 on a page with a picture). Only the ratio matters: the
 * picture is still width 100% / height auto (globals.css .prose figure.rt-img img), so the look is the same.
 * Read from the first bytes of the file (WebP / JPEG / PNG header), once per picture: a picture's address never changes its
 * content (store/<uuid>/<size>.webp); kept an hour. Anything unclear → null (no size, as before). Only addresses that passed
 * mediaImage (our own storage) — never any other host.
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
/** the longest a page waits for a picture's size (2.141.3 review): without it the page is as before, so never long */
export const PROBE_MS = 1000;

/**
 * the size of the picture at this address: its first HEAD bytes only (Range; a server that ignores it is cut off there).
 * null — it is surely not there or not readable (4xx but 408 / 429, or no size in the head): kept like an answer. A passing
 * failure (time out, network, 408 / 429 / 5xx) throws — not kept, the next request tries again.
 */
export async function probe(url: string, ms = PROBE_MS): Promise<Size | null> {
  const res = await fetch(url, { headers: { Range: `bytes=0-${HEAD - 1}` }, signal: AbortSignal.timeout(ms), cache: 'no-store' });
  // a picture that is not there: 404 / 410, and Supabase Storage answers 400 for a missing object (checked 18.12.2026); every
  // 4xx but 408 / 429 is the answer for this address — kept as null. 408 / 429 / 5xx pass — thrown
  if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) { res.body?.cancel().catch(() => {}); return null; }
  if (!res.ok || !res.body) throw new Error(`picture_${res.status}`);
  const reader = res.body.getReader();
  const all = new Uint8Array(HEAD);
  let at = 0;
  while (at < HEAD) {
    const { done, value } = await reader.read();
    if (done) break;
    const n = Math.min(value.length, HEAD - at);
    all.set(value.subarray(0, n), at);
    at += n;
  }
  reader.cancel().catch(() => {});
  return sizeOf(all.subarray(0, at));
}

/** kept an hour (a picture's address never changes its content; null — a picture removed or unreadable — is asked again after it) */
const kept = (url: string) => unstable_cache(async () => ({ size: await probe(url) }), ['picture-size', url], { revalidate: 3600 })();

/** the same address asked by many requests at once (a new page right after a post): one probe */
const flying = new Map<string, Promise<Size | null>>();
const once = (url: string) => {
  let p = flying.get(url);
  if (!p) {
    p = kept(url).then((r) => r.size, () => null).finally(() => flying.delete(url));
    flying.set(url, p);
  }
  return p;
};

/** the sizes of these pictures (only the ones found); never throws, never waits more than about PROBE_MS */
export async function sizesOf(urls: string[]): Promise<Record<string, Size>> {
  const out: Record<string, Size> = {};
  await Promise.all([...new Set(urls)].slice(0, 20).map(async (u) => {
    const s = await once(u);
    if (s) out[u] = s;
  }));
  return out;
}
