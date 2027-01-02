/**
 * 2.162.0 — the files inside forwarded mails. Gmail's "העבר כקובץ מצורף" (Forward as attachment) sends ONE mail whose attachments
 * are the selected mails themselves (message/rfc822 parts / ".eml" files); each of them is opened here and its PDFs / pictures taken
 * as files of their own (the server then keeps them by the same rules as any attachment — sniffType, the size, a small inline logo).
 *
 * The sender chose every byte, so the reading is line by line, never a nested regex: headers up to the blank line (each header cut
 * at MIME_HEADER_MAX), a multipart body split by its own boundary (each level scans its own lines once; at most MIME_MAX_NEST levels),
 * at most MIME_MAX_PARTS parts and MIME_MAX_FILES files, and message/rfc822 inside opened `rfc822Depth` levels (one — a mail forwarded
 * inside a forwarded mail is opened, nothing deeper). Bytes are read as latin1 (one char = one byte) — base64 and quoted-printable
 * decoded to bytes, anything else kept as it is.
 */

export const MIME_MAX_PARTS = 400;
export const MIME_MAX_NEST = 8;
export const MIME_MAX_FILES = 60;
export const MIME_HEADER_MAX = 8000;

const isHex = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
/** quoted-printable (a latin1 string — one char per byte) → bytes: soft line breaks undone, =XX a byte */
export function qpBytes(q: string): Uint8Array {
  const t = q.replace(/=\r?\n/g, '');
  const out = new Uint8Array(t.length);
  let n = 0;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 61 && i + 2 < t.length && isHex(t.charCodeAt(i + 1)) && isHex(t.charCodeAt(i + 2))) { out[n++] = parseInt(t.slice(i + 1, i + 3), 16); i += 2; }
    else out[n++] = c & 0xff;
  }
  return out.subarray(0, n);
}
/** bytes in a named charset → text (UTF-8 when the charset is not one the runtime knows) */
export function decodeCharset(bytes: Uint8Array, charset: string | undefined): string {
  const cs = String(charset ?? '').trim().toLowerCase();
  if (cs && cs !== 'utf-8' && cs !== 'utf8') {
    try { return new TextDecoder(cs).decode(bytes); } catch { /* not a charset of ours — UTF-8 */ }
  }
  return new TextDecoder().decode(bytes);
}
const latin1 = (s: string) => Uint8Array.from(s, (ch) => ch.charCodeAt(0) & 0xff);
/**
 * RFC 2047 words in a header ("=?UTF-8?B?…?=" / "=?windows-1255?Q?…?="): decoded in the word's charset when the runtime knows it,
 * else as UTF-8. Bounded: a word is at most 1,000 characters.
 */
export const decodeWords = (v: string) => v.replace(/(\?=)[ \t\r\n]+(?==\?)/g, '$1')    // RFC 2047 §6.2: words side by side — no space between
  .replace(/=\?([^?\s]{1,40})\?([QqBb])\?([^?\s]{0,1000})\?=/g, (_, cs: string, e: string, t: string) =>
  decodeCharset(e.toUpperCase() === 'B' ? new Uint8Array(Buffer.from(t, 'base64')) : qpBytes(t.replace(/_/g, ' ')), cs.split('*')[0]));

/** a header value with parameters ("attachment; filename=\"a.pdf\"; size=12") → { value, p } — one pass, quotes understood */
export function headerParams(v: string): { value: string; p: Record<string, string> } {
  const s = String(v ?? '').slice(0, MIME_HEADER_MAX);
  let i = s.indexOf(';');
  const value = (i < 0 ? s : s.slice(0, i)).trim().toLowerCase();
  const p: Record<string, string> = {};
  let count = 0;
  while (i >= 0 && i < s.length) {
    i++;
    const semi = s.indexOf(';', i);
    const seg = s.slice(i, semi < 0 ? s.length : semi);
    const eq = seg.indexOf('=');
    if (eq < 0) { i = semi; continue; }
    const key = seg.slice(0, eq).trim().toLowerCase();
    let j = i + eq + 1;
    while (s[j] === ' ' || s[j] === '\t') j++;
    let val: string;
    if (s[j] === '"') {
      const out: string[] = [];
      let k = j + 1;
      for (; k < s.length && s[k] !== '"'; k++) { if (s[k] === '\\' && k + 1 < s.length) k++; out.push(s[k]); }
      val = out.join('');
      i = s.indexOf(';', k);
    } else { val = seg.slice(eq + 1).trim(); i = semi; }
    if (key && !(key in p) && count++ < 40) p[key] = val;
  }
  return { value, p };
}
const percentBytes = (s: string) => {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 37 && isHex(s.charCodeAt(i + 1)) && isHex(s.charCodeAt(i + 2))) { out.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else out.push(c & 0xff);
  }
  return Uint8Array.from(out);
};
/**
 * A file's name from its parameters: RFC 2231 (`filename*=UTF-8''%D7%97…`, and `filename*0*=` / `filename*1=` continuations),
 * then RFC 2047 words in a plain `filename="=?UTF-8?B?…?="`. The last path part only.
 */
export function paramName(p: Record<string, string>, base: string): string {
  let name = '';
  const ext = p[`${base}*`];
  if (ext !== undefined) {
    const m = /^([^']*)'[^']*'([\s\S]*)$/.exec(ext);
    name = m ? decodeCharset(percentBytes(m[2]), m[1]) : decodeCharset(percentBytes(ext), 'utf-8');
  } else if (p[`${base}*0*`] !== undefined || p[`${base}*0`] !== undefined) {
    let charset = 'utf-8';
    const bytes: number[] = [];
    for (let n = 0; n < 40; n++) {
      const enc = p[`${base}*${n}*`], raw = p[`${base}*${n}`];
      if (enc === undefined && raw === undefined) break;
      let piece = enc ?? raw ?? '';
      if (n === 0 && enc !== undefined) { const m = /^([^']*)'[^']*'([\s\S]*)$/.exec(enc); if (m) { charset = m[1] || charset; piece = m[2]; } }
      bytes.push(...(enc !== undefined ? percentBytes(piece) : new TextEncoder().encode(piece)));
    }
    name = decodeCharset(Uint8Array.from(bytes), charset);
  } else if (p[base]) {
    // a plain name: RFC 2047 words; else the bytes as they came (a UTF-8 name sent "raw" — latin1 here — read as UTF-8)
    const v = p[base];
    name = /=\?/.test(v) ? decodeWords(v) : /[\u0080-\u00ff]/.test(v) ? decodeCharset(latin1(v), 'utf-8') : v;
  }
  return name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 255);
}

export interface MimeFile {
  filename: string; content_type: string; content_disposition: 'inline' | 'attachment' | null; content_id: string | null;
  size: number; bytes: Uint8Array;
  /** which message/rfc822 part of the top it was in (1, 2, …), 0 — not inside one */
  message: number;
}
/** 2.163.0 — a text / HTML body of a message (its links are read — mail-links.ts); `message` as MimeFile's */
export interface MimeBody { message: number; html: boolean; text: string }
/** at most this many bodies are kept of one input, each cut at MIME_BODY_MAX characters */
export const MIME_MAX_BODIES = 8;
export const MIME_BODY_MAX = 200_000;
interface State { parts: number; files: MimeFile[]; messages: number; truncated: boolean;
  bodies?: MimeBody[]; froms?: Record<number, string>;
  /** 2.167.0 — each message's subject (0 — the input's own), as `froms` */
  subjects?: Record<number, string>;
  /** 2.169.1 — each message's own Date: header (ISO; '' when missing or not a date), as `froms` */
  dates?: Record<number, string>;
  /** forwardedParts: the top's message/rfc822 parts are collected (their bytes), nothing else */
  collect?: Uint8Array[] }
/** at most this many forwarded mails are taken from one raw message (as MAX_EML_PER_MAIL of the attachments) */
export const MIME_MAX_FORWARDED = 200;
const strip = (l: string) => (l.endsWith('\r') ? l.slice(0, -1) : l);

function readHeaders(lines: string[], start: number, end: number): { h: Map<string, string>; body: number } {
  const h = new Map<string, string>();
  let cur = '', i = start;
  const put = () => {
    const m = /^([A-Za-z0-9-]{1,60}):[ \t]*/.exec(cur);
    if (m) { const k = m[1].toLowerCase(); if (!h.has(k)) h.set(k, cur.slice(m[0].length)); }
    cur = '';
  };
  for (; i < end; i++) {
    const l = strip(lines[i]);
    if (l === '') { i++; break; }
    if ((l[0] === ' ' || l[0] === '\t') && cur) { if (cur.length < MIME_HEADER_MAX) cur += ' ' + l.trim().slice(0, MIME_HEADER_MAX); }
    else { put(); cur = l.slice(0, MIME_HEADER_MAX); }
  }
  put();
  return { h, body: Math.min(i, end) };
}
function leafBytes(lines: string[], s: number, e: number, cte: string): Uint8Array {
  if (cte === 'base64') {
    const parts: string[] = [];
    for (let i = s; i < e; i++) parts.push(lines[i]);
    return new Uint8Array(Buffer.from(parts.join(''), 'base64'));     // whitespace and \r are ignored by the decoder
  }
  const body: string[] = [];
  for (let i = s; i < e; i++) body.push(strip(lines[i]));
  if (cte === 'quoted-printable') return qpBytes(body.join('\n'));
  return latin1(body.join('\r\n'));
}
/** a cut that never splits a character (an emoji is two UTF-16 units) */
const cutChars = (v: string, n: number) => Array.from(v).slice(0, n).join('');
/** 2.167.0 — a header's text (From / Subject): RFC 2047 words; else UTF-8 sent raw (read as latin1 here) read as UTF-8 */
function headerText(v: string): string {
  return /=\?/.test(v) ? decodeWords(v) : /[\u0080-\u00ff]/.test(v) ? decodeCharset(latin1(v), 'utf-8') : v;
}
/** a Date: header → ISO, only an RFC 5322 date ("[Tue,] 12 Aug 2026 09:30[:00] +0300", comments dropped; a two-digit year = 19xx
 *  / 20xx as the RFC says; zone +hhmm / UT / GMT / Z, none = UTC), a real day (no 31 Feb) from 2000 to tomorrow; otherwise ''
 *  (never a guessed day — not Date.parse, which reads "5" or "Room 12" as a date) */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function mailDate(v: string | undefined): string {
  let t = String(v ?? '').slice(0, 200);
  for (let i = 0; i < 4 && /\([^()]*\)/.test(t); i++) t = t.replace(/\([^()]*\)/g, ' ');   // comments, nested up to 4
  t = t.replace(/\s+/g, ' ').trim();
  const m = /^(?:[a-z]{3}, ?)?(\d{1,2}) ([a-z]{3}) (\d{2}|\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([+-]\d{4}|ut|gmt|z))?$/i.exec(t);
  if (!m) return '';
  const mon = MONTHS.indexOf(m[2].toLowerCase());
  let y = Number(m[3]);
  if (m[3].length === 2) y += y < 50 ? 2000 : 1900;
  const d = Number(m[1]), hh = Number(m[4]), mi = Number(m[5]), ss = Number(m[6] ?? 0);
  if (mon < 0 || d < 1 || hh > 23 || mi > 59 || ss > 60) return '';
  const zone = m[7] && /^[+-]/.test(m[7]) ? (m[7][0] === '-' ? -1 : 1) * (Number(m[7].slice(1, 3)) * 60 + Number(m[7].slice(3))) : 0;
  const day = new Date(Date.UTC(y, mon, d));
  if (day.getUTCMonth() !== mon || day.getUTCDate() !== d) return '';
  const at = Date.UTC(y, mon, d, hh, mi, Math.min(ss, 59)) - zone * 60_000;
  if (at < Date.UTC(2000, 0, 1) || at > Date.now() + 86_400_000) return '';
  return new Date(at).toISOString();
}
function entity(lines: string[], start: number, end: number, nest: number, rfcLeft: number, msg: number, st: State, related = false) {
  if (st.truncated) return;
  if (++st.parts > MIME_MAX_PARTS) { st.truncated = true; return; }
  const { h, body } = readHeaders(lines, start, end);
  if (nest === 0 && st.froms && !(0 in st.froms)) st.froms[0] = headerText(h.get('from') ?? '').slice(0, 400);
  if (nest === 0 && st.subjects && !(0 in st.subjects)) st.subjects[0] = cutChars(headerText(h.get('subject') ?? ''), 400);
  if (nest === 0 && st.dates && !(0 in st.dates)) st.dates[0] = mailDate(h.get('date'));
  const ct = headerParams(h.get('content-type') ?? 'text/plain');
  const cte = (h.get('content-transfer-encoding') ?? '').trim().toLowerCase();
  if (ct.value.startsWith('multipart/')) {
    const b = ct.p.boundary;
    if (!b || b.length > 200 || nest >= MIME_MAX_NEST) return;
    const open = `--${b}`, close = `--${b}--`;
    // the parts of multipart/related are the pictures of the HTML body — inline
    const inRelated = related || ct.value === 'multipart/related';
    let partStart = -1;
    for (let j = body; j < end; j++) {
      const l = lines[j];
      if (l.length > b.length + 8 || l.charCodeAt(0) !== 45 || l.charCodeAt(1) !== 45) continue;
      const t = strip(l).trimEnd();
      if (t !== open && t !== close) continue;
      if (partStart >= 0) entity(lines, partStart, j, nest + 1, rfcLeft, msg, st, inRelated);
      if (st.truncated || t === close) return;
      partStart = j + 1;
    }
    if (partStart >= 0) entity(lines, partStart, end, nest + 1, rfcLeft, msg, st, inRelated);   // no closing boundary
    return;
  }
  if (ct.value === 'message/rfc822' || ct.value === 'message/global') {
    if (st.collect && msg === 0) {
      if (st.collect.length >= MIME_MAX_FORWARDED) { st.truncated = true; return; }
      st.collect.push(cte === 'base64' || cte === 'quoted-printable' ? leafBytes(lines, body, end, cte) : latin1(lines.slice(body, end).join('\n')));
      return;
    }
    if (rfcLeft <= 0) return;
    const k = msg || ++st.messages;
    // the forwarded mail's own sender (its links are matched against it — mail-links.ts)
    // (2.167.0: and its subject — shown with its links)
    const from = (inner: string[], s0: number, e0: number) => {
      if ((st.froms && !(k in st.froms)) || (st.subjects && !(k in st.subjects)) || (st.dates && !(k in st.dates))) {
        const ih = readHeaders(inner, s0, e0).h;
        if (st.dates && !(k in st.dates)) st.dates[k] = mailDate(ih.get('date'));
        if (st.froms && !(k in st.froms)) st.froms[k] = cutChars(headerText(ih.get('from') ?? ''), 400);
        if (st.subjects && !(k in st.subjects)) st.subjects[k] = cutChars(headerText(ih.get('subject') ?? ''), 400);
      }
    };
    if (cte === 'base64' || cte === 'quoted-printable') {
      const inner = Buffer.from(leafBytes(lines, body, end, cte)).toString('latin1').split('\n');
      from(inner, 0, inner.length);
      entity(inner, 0, inner.length, nest + 1, rfcLeft - 1, k, st);
    } else { from(lines, body, end); entity(lines, body, end, nest + 1, rfcLeft - 1, k, st); }
    return;
  }
  if (st.collect) return;                                    // forwardedParts: a file of the top itself is not taken
  const disp = headerParams(h.get('content-disposition') ?? '');
  const name = paramName(disp.p, 'filename') || paramName(ct.p, 'name');
  const docType = ct.value === 'application/pdf' || ct.value.startsWith('image/');
  // a text / HTML body is not a file (2.163.0: kept as a body — its links); a named part, or a PDF / picture, is
  if (!name && !docType) {
    if (st.bodies && disp.value !== 'attachment' && (ct.value === 'text/html' || ct.value === 'text/plain') && st.bodies.length < MIME_MAX_BODIES) {
      const raw = leafBytes(lines, body, Math.min(end, body + 20_000), cte);
      st.bodies.push({ message: msg, html: ct.value === 'text/html', text: decodeCharset(raw, ct.p.charset).slice(0, MIME_BODY_MAX) });
    }
    return;
  }
  if (st.files.length >= MIME_MAX_FILES) { st.truncated = true; return; }
  const bytes = leafBytes(lines, body, end, cte);
  const cid = (h.get('content-id') ?? '').trim().slice(0, 200);
  // no Content-Disposition: inline when it has a Content-ID or sits in multipart/related (a picture of the HTML body — a logo)
  st.files.push({
    filename: name, content_type: ct.value || 'application/octet-stream',
    content_disposition: disp.value === 'inline' ? 'inline' : disp.value === 'attachment' ? 'attachment' : cid || related ? 'inline' : null,
    content_id: cid || (related ? '<related>' : null), size: bytes.length, bytes, message: msg,
  });
}
/**
 * The files of a message (an ".eml" attachment, or the whole raw mail): `rfc822Depth` — how many levels of message/rfc822 inside are
 * opened (1 by default). `messages` — how many message/rfc822 parts were opened at the top; `truncated` — a limit was reached.
 */
export function mimeFiles(bytes: Uint8Array, o: { rfc822Depth?: number } = {}): { files: MimeFile[]; messages: number; truncated: boolean;
  /** 2.163.0 — the text / HTML bodies (their links) and each message's sender (0 — the input's own) */
  bodies: MimeBody[]; froms: Record<number, string>; subjects: Record<number, string>; dates: Record<number, string> } {
  const lines = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1').split('\n');
  const st: State = { parts: 0, files: [], messages: 0, truncated: false, bodies: [], froms: {}, subjects: {}, dates: {} };
  entity(lines, 0, lines.length, 0, o.rfc822Depth ?? 1, 0, st);
  return { files: st.files, messages: st.messages, truncated: st.truncated, bodies: st.bodies!, froms: st.froms!, subjects: st.subjects!, dates: st.dates! };
}
/**
 * The forwarded mails of a raw message (Gmail's "העבר כקובץ מצורף" when the provider lists no attachment): the bytes of each
 * message/rfc822 part of the top — each then read on its own (mimeFiles, its own limits). At most MIME_MAX_FORWARDED (`truncated`).
 */
export function forwardedParts(bytes: Uint8Array): { parts: Uint8Array[]; truncated: boolean } {
  const lines = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1').split('\n');
  const st: State = { parts: 0, files: [], messages: 0, truncated: false, collect: [] };
  entity(lines, 0, lines.length, 0, 1, 0, st);
  return { parts: st.collect!, truncated: st.truncated };
}
/** an attachment that is itself a mail: message/rfc822 (or message/global), or a name ending ".eml" */
export const isEmlAttachment = (a: { content_type?: unknown; filename?: unknown }) =>
  /^message\/(rfc822|global)\b/i.test(String(a.content_type ?? '').trim()) || /\.eml$/i.test(String(a.filename ?? '').trim());
