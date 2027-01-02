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
/**
 * The mail's words in reading order, one paragraph a line: the plain text if the mail has one, else its HTML with block tags as
 * line breaks and table cells side by side. Styles, scripts, comments and link addresses are left out.
 */
export function bodyLines(html: string, plain: string): string[] {
  let t: string;
  if (plain.trim()) t = plain;
  else {
    const h = html.slice(0, 400_000)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(style|script|head|title)\b[^>]{0,2000}>[\s\S]*?<\/\1\s*>/gi, ' ');
    t = h.replace(/<\/?([a-zA-Z][a-zA-Z0-9]{0,20})\b[^>]{0,4000}>/g, (_m, name: string) => {
      const n = name.toLowerCase();
      return BLOCK.test(n) ? '\n' : n === 'td' || n === 'th' ? '   ' : ' ';
    });
    t = decodeEntities(t);
  }
  const out: string[] = [];
  let chars = 0;
  for (const raw of t.slice(0, BODY_PDF_LIMITS.chars * 2).split(/\r?\n/)) {
    // control / direction / zero-width characters out (the sender wrote them), spaces squeezed; links' addresses not drawn
    const line = raw.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
      .replace(/https?:\/\/\S+/gi, '').replace(/[\t ]+/g, ' ').trim().slice(0, BODY_PDF_LIMITS.lineChars);
    // an empty line: a paragraph break of a plain mail; in HTML every row / cell ends a line, so its gaps are not kept
    if (!line) { if (plain.trim() && out.length && out[out.length - 1] !== '') out.push(''); continue; }
    out.push(line);
    chars += line.length;
    if (out.length >= BODY_PDF_LIMITS.lines || chars >= BODY_PDF_LIMITS.chars) break;
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}

export interface BodyPdfInput { from: string; subject: string; receivedAt: string; lines: string[] }

/** the PDF (A4, Hebrew, right to left): a header that says what it is, the mail's sender / subject / time, then its words */
export async function buildBodyPdf(b: BodyPdfInput, o: { software?: string } = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const fb = fontBytes();
  const font = await pdf.embedFont(fb.regular, { subset: true });
  const bold = await pdf.embedFont(fb.bold, { subset: true });
  forceLtr(font); forceLtr(bold);
  const sw = o.software ?? 'Dream Promotion';
  pdf.setTitle('מסמך מגוף המייל'); pdf.setCreator(sw); pdf.setProducer(sw); pdf.setLanguage('he-IL');
  // the same mail → the same bytes (its time, not now): a second run of it is the same file
  const at = new Date(b.receivedAt); if (!Number.isNaN(at.getTime())) { pdf.setCreationDate(at); pdf.setModificationDate(at); }
  const W = 595.28, H = 841.89, M = 44, size = 10, lead = 15;
  const ink = rgb(0.07, 0.07, 0.07), muted = rgb(0.42, 0.42, 0.42), rule = rgb(0.8, 0.8, 0.8);
  const known = new Set(font.getCharacterSet());
  // characters the font has (emoji and other scripts out — never a broken glyph), drawn in visual order
  const clean = (t: string) => Array.from(t).filter((c) => known.has(c.codePointAt(0)!) || c === ' ').join('').replace(/ {2,}/g, ' ').trim();
  const width = (t: string, f: PDFFont, s: number) => f.widthOfTextAtSize(visual(t), s);
  /** a paragraph → lines that fit (words kept whole; a word longer than the line — cut) */
  const wrap = (t: string, f: PDFFont, s: number, max: number): string[] => {
    const words = clean(t).split(' ').filter(Boolean), lines: string[] = [];
    let cur = '';
    for (let w of words) {
      while (width(w, f, s) > max && w.length > 1) {
        let k = w.length;
        while (k > 1 && width(w.slice(0, k), f, s) > max) k--;
        if (cur) { lines.push(cur); cur = ''; }
        lines.push(w.slice(0, k)); w = w.slice(k);
      }
      const next = cur ? `${cur} ${w}` : w;
      if (width(next, f, s) <= max) cur = next; else { if (cur) lines.push(cur); cur = w; }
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
    for (const line of wrap(t, f, s, W - 2 * M)) {
      if (y < M + l && !newPage()) return false;
      right(line, f, s, color); y -= l;
    }
    return true;
  };
  para('מסמך שנוצר מגוף המייל', bold, 14, ink, 20);
  para('הספק לא צירף קובץ. Dream שמר את תוכן המייל כפי שהגיע, כדי שיהיה תיעוד של ההוצאה.', font, 9, muted, 13);
  y -= 4;
  const when = (() => { const d = new Date(b.receivedAt); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }); })();
  if (b.from) para(`מאת: ${b.from.slice(0, 320).replace(/\s*<([^<>]{0,320})>\s*$/, (_m, a: string) => ` · ${a}`).replace(/[<>"]/g, '').trim()}`, font, 9, muted, 13);
  if (b.subject) para(`נושא: ${b.subject.slice(0, 300)}`, font, 9, muted, 13);
  if (when) para(`התקבל: ${when}`, font, 9, muted, 13);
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
