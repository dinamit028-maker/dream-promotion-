/**
 * 2.161.0 — a ZIP written as it goes ("stored", no compression: the files are PDFs and pictures, already compressed). One file in
 * memory at a time: each entry's bytes are handed over, its CRC-32 computed, and the local header + the bytes written at once (the
 * sizes are known, so no data descriptor); the central directory at the end. Names in UTF-8 with the "language encoding" flag
 * (bit 11), so Hebrew folder and file names open right in Windows, macOS and phones. No ZIP64: the callers cap the entries and the
 * bytes far below its limits (mail-invoices.ts ZIP_MAX_FILES / ZIP_MAX_BYTES). tests/mail-invoices-zip.test.ts reads it back with JSZip.
 */
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
/** MS-DOS date / time of a moment (local fields of the given parts — the caller passes Israel's) */
export function dosTime(p: { y: number; mo: number; d: number; h: number; mi: number; s: number }) {
  const y = Math.min(2107, Math.max(1980, p.y));
  return { date: ((y - 1980) << 9) | (p.mo << 5) | p.d, time: (p.h << 11) | (p.mi << 5) | Math.floor(p.s / 2) };
}
const ZIP_LIMIT = 0xffffffff;

export interface ZipWriter {
  /** one entry: its path inside the ZIP ("folder/name.pdf") and its bytes */
  add(path: string, bytes: Uint8Array): Uint8Array;
  /** the central directory and its end — the last chunk */
  end(): Uint8Array;
}
export function zipWriter(stamp = dosTime({ y: 2026, mo: 1, d: 1, h: 0, mi: 0, s: 0 })): ZipWriter {
  const enc = new TextEncoder();
  const central: Uint8Array[] = [];
  let offset = 0, count = 0;
  return {
    add(path, bytes) {
      const name = enc.encode(path.replace(/\\/g, '/').replace(/^\/+/, ''));
      if (bytes.length >= ZIP_LIMIT || offset >= ZIP_LIMIT || count >= 0xffff) throw new Error('zip too large');
      const crc = crc32(bytes);
      const head = new Uint8Array(30 + name.length);
      const h = new DataView(head.buffer);
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
      h.setUint16(10, stamp.time, true); h.setUint16(12, stamp.date, true); h.setUint32(14, crc, true);
      h.setUint32(18, bytes.length, true); h.setUint32(22, bytes.length, true); h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
      head.set(name, 30);
      const dir = new Uint8Array(46 + name.length);
      const d = new DataView(dir.buffer);
      d.setUint32(0, 0x02014b50, true); d.setUint16(4, 20, true); d.setUint16(6, 20, true); d.setUint16(8, 0x0800, true); d.setUint16(10, 0, true);
      d.setUint16(12, stamp.time, true); d.setUint16(14, stamp.date, true); d.setUint32(16, crc, true); d.setUint32(20, bytes.length, true);
      d.setUint32(24, bytes.length, true); d.setUint16(28, name.length, true); d.setUint16(30, 0, true); d.setUint16(32, 0, true);
      d.setUint16(34, 0, true); d.setUint16(36, 0, true); d.setUint32(38, 0, true); d.setUint32(42, offset, true);
      dir.set(name, 46);
      central.push(dir);
      const out = new Uint8Array(head.length + bytes.length);
      out.set(head, 0); out.set(bytes, head.length);
      offset += out.length; count++;
      return out;
    },
    end() {
      const size = central.reduce((s, c) => s + c.length, 0);
      const out = new Uint8Array(size + 22);
      let at = 0;
      for (const c of central) { out.set(c, at); at += c.length; }
      const e = new DataView(out.buffer, size);
      e.setUint32(0, 0x06054b50, true); e.setUint16(4, 0, true); e.setUint16(6, 0, true); e.setUint16(8, count, true); e.setUint16(10, count, true);
      e.setUint32(12, size, true); e.setUint32(16, offset, true); e.setUint16(20, 0, true);
      return out;
    },
  };
}
