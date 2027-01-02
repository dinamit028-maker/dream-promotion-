import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { fontBytes, forceLtr, visual } from './doc-pdf';
import { decodeEntities } from './mail-links';

/**
 * 2.169.0 — a receipt / invoice written only in a mail's body (Meta, Google and the like send no file): the body's words as a PDF,
 * kept as the mail's document (source 'body') and read as any invoice. The page says on top that it was made from the mail's body
 * by Dream — not a file the supplier sent. Only text: no picture, no link address, no script of the mail is drawn or followed.
 */
export const BODY_PDF_LIMITS = { chars: 30_000, lines: 700, pages: 8, lineChars: 400 } as const;

const BLOCK = /^(br|p|div|tr|li|ul|ol|table|tbody|thead|tfoot|h[1-6]|section|article|header|footer|blockquote|hr|center)$/;
/** elements whose content is never words; style / script unclosed — the rest is code (dropped), the others — read on */
const SKIP_BODY = /^(style|script|title|template|noscript|svg|xml)$/;
const HTML_MAX = 400_000;
/** entities that are only spacing / direction (the padding of marketing mails) or simple marks */
const SOFT_ENTITIES: Record<string, string> = { zwnj: '', zwj: '', lrm: '', rlm: '', shy: '', ndash: '–', mdash: '—', bull: '•', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
/**
 * HTML → text with line breaks, in one linear pass (the sender chose every byte). A tag ends at the first ">" outside a quoted
 * attribute value (a quote opens a value only right after "="); a "<" that never ends — the rest is dropped, never printed.
 * Comments, <!DOCTYPE …>, <?…?> and the content of style / script / title / svg … — dropped (style / script unclosed: the rest;
 * a self-closing one "<svg/>", or another one unclosed — nothing). Block tags end a line, table cells sit side by side.
 */
export function htmlText(html: string): string {
  const h = html.slice(0, HTML_MAX), n = h.length, out: string[] = [];
  const noClose = new Set<string>();                               // a closing tag searched to the end and not found — never again
  let i = 0;
  while (i < n) {
    const lt = h.indexOf('<', i);
    if (lt < 0) { out.push(h.slice(i)); break; }
    out.push(h.slice(i, lt));
    if (h.startsWith('<!--', lt)) { const e = h.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
    if (h[lt + 1] === '!' || h[lt + 1] === '?') { const e = h.indexOf('>', lt + 2); i = e < 0 ? n : e + 1; out.push(' '); continue; }
    const nm = /^<\/?([a-zA-Z][a-zA-Z0-9]{0,20})/.exec(h.slice(lt, lt + 24));
    if (!nm) { out.push('<'); i = lt + 1; continue; }            // "a < b" — text
    let j = lt + nm[0].length, q = '', prev = '';
    for (; j < n; j++) {
      const c = h[j];
      if (q) { if (c === q) { q = ''; prev = c; } continue; }
      if (c === '>') break;
      if ((c === '"' || c === "'") && prev === '=') q = c;
      if (c !== ' ' && c !== '\t' && c !== '\n' && c !== '\r') prev = c;
    }
    if (j >= n) break;                                             // never closed — the rest is not text
    i = j + 1;
    const name = nm[1].toLowerCase(), closing = h[lt + 1] === '/', selfClosing = h[j - 1] === '/';
    if (!closing && !selfClosing && SKIP_BODY.test(name)) {
      let close = -1;
      if (!noClose.has(name)) {
        const re = new RegExp(`</${name}\\b`, 'gi');               // case-insensitive, from here — no lowered copy (offsets stay)
        re.lastIndex = i;
        const m = re.exec(h);
        if (m) close = m.index; else noClose.add(name);
      }
      if (close < 0) { if (name === 'style' || name === 'script') break; out.push(' '); continue; }
      const e = h.indexOf('>', close);
      i = e < 0 ? n : e + 1;
      out.push(' ');
      continue;
    }
    out.push(BLOCK.test(name) ? '\n' : name === 'td' || name === 'th' ? '   ' : ' ');
  }
  return decodeEntities(out.join('').replace(/&(zwnj|zwj|lrm|rlm|shy|ndash|mdash|bull|hellip|rsquo|lsquo|rdquo|ldquo);/gi, (_m, e: string) => SOFT_ENTITIES[e.toLowerCase()]));
}
/** a link address, a mail address in <…>, a long token with no space (base64 / tracking) — not the mail's words */
const NOT_WORDS = /(?:https?:\/\/|www\.)\S+|<?mailto:[^\s>]+>?|<[^<>\s]{1,320}@[^<>\s]{1,320}>|\S{81,}/gi;
/**
 * The mail's words in reading order, one paragraph a line: its HTML when it has one (the plain part is often a stub — "your mail
 * program does not show HTML"), else its plain text. Control / direction / zero-width characters out; bounded.
 */
export function bodyLines(html: string, plain: string): string[] {
  // the HTML's words; none there (a picture-only body, a broken one) — the plain part
  const ht = html.trim() ? htmlText(html) : '';
  const fromHtml = /\S/.test(ht.replace(NOT_WORDS, ''));
  // spaces and empty lines squeezed first (an indented template is mostly spaces), then bounded
  // (linear: every space but a line break → one space, then runs of empty lines; cut before — never a regex over a long run)
  const t = (fromHtml ? ht : plain).slice(0, BODY_PDF_LIMITS.chars * 20).replace(/[^\S\n]+/g, ' ').replace(/\n(?: ?\n)+/g, fromHtml ? '\n' : '\n\n');
  const out: string[] = [];
  let chars = 0;
  for (const raw of t.slice(0, BODY_PDF_LIMITS.chars * 2).split('\n')) {
    const line = raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
      .replace(NOT_WORDS, '').replace(/[\t ]+/g, ' ').trim().slice(0, BODY_PDF_LIMITS.lineChars);
    // an empty line: a paragraph break of a plain mail; in HTML every row / cell ends a line, so its gaps are not kept
    if (!line) { if (!fromHtml && out.length && out[out.length - 1] !== '') out.push(''); continue; }
    out.push(line);
    chars += line.length;
    if (out.length >= BODY_PDF_LIMITS.lines || chars >= BODY_PDF_LIMITS.chars) break;
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

/** receivedAt — drawn as the day (Israel), only when given: the mail's own arrival, or (2.169.1) a forwarded mail's own Date:
 *  header — stable across re-forwards, so the same receipt forwarded twice is still the same bytes (a duplicate), while monthly
 *  receipts with the same words differ, and the AI has a date when the receipt's words carry none */
export interface BodyPdfInput { from: string; subject: string; receivedAt?: string; lines: string[] }

/** the PDF (A4, Hebrew, right to left): a header that says what it is, the mail's sender / subject / time, then its words */
export async function buildBodyPdf(b: BodyPdfInput, o: { software?: string } = {}): Promise<Uint8Array> {
  // no creation / change time in the file: the same receipt forwarded again is the same bytes (a duplicate, or one the owner deleted)
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.registerFontkit(fontkit);
  const fb = fontBytes();
  const font = await pdf.embedFont(fb.regular, { subset: true });
  const bold = await pdf.embedFont(fb.bold, { subset: true });
  forceLtr(font); forceLtr(bold);
  const sw = o.software ?? 'Dream Promotion';
  pdf.setTitle('מסמך מגוף המייל'); pdf.setCreator(sw); pdf.setProducer(sw); pdf.setLanguage('he-IL');
  const W = 595.28, H = 841.89, M = 44, size = 10, lead = 15;
  const ink = rgb(0.07, 0.07, 0.07), muted = rgb(0.42, 0.42, 0.42), rule = rgb(0.8, 0.8, 0.8);
  const known = new Set(font.getCharacterSet());
  // characters the font has (emoji and other scripts out — never a broken glyph), drawn in visual order
  const clean = (t: string) => Array.from(t).filter((c) => known.has(c.codePointAt(0)!) || c === ' ').join('').replace(/ {2,}/g, ' ').trim();
    const max = W - 2 * M;
  /** a word wider than the line → pieces that fit: the widths of its characters added once (linear), never measured again and again */
  const pieces = (w: string, f: PDFFont, s: number): string[] => {
    const out: string[] = [];
    let cur = '', wd = 0;
    for (const c of Array.from(w)) {
      const cw = f.widthOfTextAtSize(c, s);
      if (cur && wd + cw > max) { out.push(cur); cur = ''; wd = 0; }
      cur += c; wd += cw;
    }
    if (cur) out.push(cur);
    return out;
  };
  /** a paragraph → lines that fit (words kept whole; a word wider than the line — in pieces) */
  const wrap = (t: string, f: PDFFont, s: number): string[] => {
    const lines: string[] = [], space = f.widthOfTextAtSize(' ', s);
    let cur = '', wd = 0;
    for (const word of clean(t).split(' ').filter(Boolean)) {
      for (const w of f.widthOfTextAtSize(word, s) > max ? pieces(word, f, s) : [word]) {
        const ww = f.widthOfTextAtSize(w, s);
        if (cur && wd + space + ww <= max) { cur += ` ${w}`; wd += space + ww; }
        else { if (cur) lines.push(cur); cur = w; wd = ww; }
      }
    }
    if (cur) lines.push(cur);
    return lines;
  };
  let page: PDFPage = pdf.addPage([W, H]);
  let y = H - M, pages = 1, cut = false;
  const newPage = () => {
    if (pages >= BODY_PDF_LIMITS.pages) { cut = true; return false; }
    page = pdf.addPage([W, H]); pages++; y = H - M; return true;
  };
  const right = (t: string, f: PDFFont, s: number, color = ink) => {
    const v = visual(t);
    page.drawText(v, { x: W - M - f.widthOfTextAtSize(v, s), y, size: s, font: f, color });
  };
  const para = (t: string, f: PDFFont, s: number, color = ink, l = lead) => {
    for (const line of wrap(t, f, s)) {
      if (y < M + l && !newPage()) return false;
      right(line, f, s, color); y -= l;
    }
    return true;
  };
  // the words in a script the font does not have (Arabic, CJK …): nothing to show — not a document (the mail stays for a person)
  if (!b.lines.some((l) => clean(l) !== '')) throw new Error('no_drawable_text');
  para('מסמך שנוצר מגוף המייל', bold, 14, ink, 20);
  para('Dream שמר את תוכן המייל כפי שהגיע, כדי שיהיה תיעוד של ההוצאה. זה לא קובץ שהספק שלח.', font, 9, muted, 13);
  y -= 4;
  if (b.from) para(`מאת: ${b.from.slice(0, 320).replace(/\s*<([^<>]{0,320})>\s*$/, (_m, a: string) => ` · ${a}`).replace(/[<>"]/g, '').trim()}`, font, 9, muted, 13);
  if (b.subject) para(`נושא: ${b.subject.slice(0, 300)}`, font, 9, muted, 13);
  const day = b.receivedAt && !Number.isNaN(Date.parse(b.receivedAt))
    ? new Date(b.receivedAt).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
  if (day) para(`התקבל: ${day}`, font, 9, muted, 13);
  y -= 6;
  page.drawLine({ start: { x: M, y: y + 8 }, end: { x: W - M, y: y + 8 }, thickness: 0.6, color: rule });
  y -= 8;
  for (const line of b.lines) {
    if (!line) { y -= lead / 2; continue; }
    if (!para(line, font, size)) break;
  }
  if (cut) { page.drawText(visual('… המשך המייל לא נכלל (ארוך מדי)'), { x: M, y: M / 2, size: 8, font, color: muted }); }
  return pdf.save();
}
