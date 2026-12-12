/**
 * The source's HTML → the plain text the storefront shows (store_pages.body / catalog_items.description /
 * catalog_collections.description are text only: paragraphs, "## " / "### " titles, "- " lists — the storefront's RichText).
 * A small tokenizer, no HTML parser and no DOM (it runs on the server and in tests):
 *  - script, style, noscript, template, iframe, svg, form, object, embed, canvas and head are dropped with everything inside
 *  - WordPress shortcodes ([vc_row], [ux_image id=5], [/col] …) are dropped
 *  - h1–h3 → "## ", h4–h6 → "### ", li → "- ", a block → a new line (a paragraph → a blank line), br → a new line
 *  - entities decoded, spaces collapsed
 *  - every "{" is followed by a zero-width space, so the storefront's {token} filling (fillTokens) never fires on imported text
 * Also: the pictures in the HTML (src, srcset, data-src, Flatsome's [ux_image id=N]) and the forms a page holds (reported only).
 */
const DROP = new Set(['script', 'style', 'noscript', 'template', 'iframe', 'svg', 'form', 'object', 'embed', 'canvas', 'head', 'select', 'button']);
const PARA = new Set(['p', 'blockquote', 'pre', 'table', 'ul', 'ol', 'dl', 'figure', 'section', 'article', 'address', 'details']);
const LINE = new Set(['div', 'header', 'footer', 'aside', 'nav', 'main', 'tr', 'figcaption', 'dt', 'dd', 'summary', 'hr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const TAG = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
export const SHORTCODE = /\[\/?[a-z_][\w-]*(?:\s[^\]]*)?\]/gi;

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', shy: '', times: '×', copy: '©', reg: '®', trade: '™', euro: '€', bull: '•',
  middot: '·', deg: '°', zwj: '', zwnj: '', lrm: '', rlm: '', sbquo: '‚', bdquo: '„', prime: '′', frac12: '½',
};
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,15});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
    }
    const v = NAMED[e.toLowerCase()];
    return v === undefined ? m : v;
  });
}

/** "{name}" never fills on the storefront: a zero-width space after every "{" */
export const escapeTokens = (s: string) => s.replace(/\{(?!​)/g, '{​');
export const stripShortcodes = (s: string) => s.replace(SHORTCODE, ' ');

interface Tag { close: boolean; name: string; attrs: string; selfClose: boolean; index: number; end: number }
function* tags(html: string): Generator<Tag | { text: string }> {
  TAG.lastIndex = 0;
  let last = 0;
  for (let m = TAG.exec(html); m; m = TAG.exec(html)) {
    if (m.index > last) yield { text: html.slice(last, m.index) };
    last = TAG.lastIndex;
    if (!m[2]) continue; // a comment, a doctype, CDATA
    const attrs = m[3] ?? '';
    yield { close: m[1] === '/', name: m[2].toLowerCase(), attrs, selfClose: /\/\s*$/.test(attrs), index: m.index, end: TAG.lastIndex };
  }
  if (last < html.length) yield { text: html.slice(last) };
}

/** HTML → plain text with "## " titles and "- " lists; at most max characters (cut at a line) */
export function htmlToText(html: string, max = 30_000): string {
  const src = stripShortcodes(String(html ?? ''));
  let out = '';
  let prefix = '';
  let drop: string | null = null; let depth = 0; let inLi = 0;
  const atLineStart = () => out === '' || out.endsWith('\n');
  const block = (n: 1 | 2) => {
    if (prefix) return;
    out = out.replace(/[ \t]+$/, '');
    if (!out) return;
    const have = /\n*$/.exec(out)![0].length;
    if (have < n) out += '\n'.repeat(n - have);
  };
  const text = (raw: string) => {
    let t = decodeEntities(raw).replace(/[\s ]+/g, ' ');
    if (atLineStart()) { t = t.trimStart(); if (!t) return; out += prefix; prefix = ''; }
    out += t;
  };
  for (const tk of tags(src)) {
    if ('text' in tk) { if (!drop) text(tk.text); continue; }
    if (drop) {
      if (tk.name === drop) { if (tk.close) depth--; else if (!tk.selfClose) depth++; if (depth === 0) drop = null; }
      continue;
    }
    if (DROP.has(tk.name)) { if (!tk.close && !tk.selfClose) { drop = tk.name; depth = 1; } continue; }
    const h = /^h([1-6])$/.exec(tk.name);
    if (tk.name === 'br') { if (!prefix) { out = out.replace(/[ \t]+$/, ''); out += '\n'; } continue; }
    if (h) {
      if (tk.close) { prefix = ''; block(2); } else { prefix = ''; block(2); prefix = Number(h[1]) <= 3 ? '## ' : '### '; }
      continue;
    }
    if (tk.name === 'li') { if (tk.close) { inLi = Math.max(0, inLi - 1); prefix = ''; block(1); } else { inLi++; prefix = ''; block(1); prefix = '- '; } continue; }
    if (tk.name === 'td' || tk.name === 'th') { if (!atLineStart()) out += ' '; continue; }
    if (PARA.has(tk.name)) { block(inLi && tk.name !== 'ul' && tk.name !== 'ol' ? 1 : 2); continue; }
    if (LINE.has(tk.name)) { block(1); continue; }
  }
  const lines = out.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter((l) => !/^(?:-|##|###)$/.test(l));
  let text2 = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text2.length > max) {
    const cut = text2.slice(0, max);
    const at = cut.lastIndexOf('\n');
    text2 = (at > max * 0.6 ? cut.slice(0, at) : cut).trim();
  }
  return escapeTokens(text2);
}

/** one line of text (a title, a name): tags and shortcodes out, entities decoded, spaces collapsed, cut at max */
export function plainLine(s: string, max: number): string {
  return escapeTokens(htmlToText(String(s ?? ''), 10_000).replace(/​/g, '').replace(/^#{2,3} /gm, '').replace(/^- /gm, '').replace(/\s+/g, ' ').trim().slice(0, max).trim());
}

const attr = (attrs: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
};
export const attrOf = attr;

/** the largest candidate of a srcset ("a.jpg 300w, b.jpg 1024w" → b.jpg) */
export function largestOfSrcset(srcset: string): string | null {
  let best: { url: string; w: number } | null = null;
  for (const part of srcset.split(/,\s+(?=\S)/)) {
    const [url, d] = part.trim().split(/\s+/);
    if (!url) continue;
    const w = d ? parseFloat(d) * (/x$/i.test(d) ? 1000 : 1) : 1;
    if (!best || w > best.w) best = { url, w };
  }
  return best?.url ?? null;
}
const absolute = (u: string, base: string): string | null => {
  try {
    const x = new URL(u.trim(), base);
    return x.protocol === 'https:' || x.protocol === 'http:' ? x.toString() : null;
  } catch { return null; }
};
/** placeholders of lazy loading, not pictures */
const isPlaceholder = (u: string) => /^data:/i.test(u) || /(?:lazy|placeholder|blank|spacer|pixel)\.(?:gif|png|svg)/i.test(u) || /\.svg(?:$|\?)/i.test(u);

/** the pictures of a page's HTML, in order, each once: absolute addresses + Flatsome's [ux_image id=N] media ids */
export function collectImages(html: string, base: string): { urls: string[]; mediaIds: string[] } {
  const urls: string[] = []; const mediaIds: string[] = [];
  const add = (u: string | null) => {
    if (!u || isPlaceholder(u)) return;
    const a = absolute(u, base);
    if (a && !urls.includes(a)) urls.push(a);
  };
  const src = String(html ?? '');
  for (const m of src.matchAll(/\[ux_image\b[^\]]*?\bid\s*=\s*["']?(\d{1,12})/gi)) if (!mediaIds.includes(m[1])) mediaIds.push(m[1]);
  let dropped: string | null = null; let depth = 0;
  for (const tk of tags(src)) {
    if ('text' in tk) continue;
    if (dropped) { if (tk.name === dropped) { if (tk.close) depth--; else if (!tk.selfClose) depth++; if (!depth) dropped = null; } continue; }
    if (['script', 'style', 'noscript', 'template', 'head'].includes(tk.name) && !tk.close && !tk.selfClose) { dropped = tk.name; depth = 1; continue; }
    if (tk.close || (tk.name !== 'img' && tk.name !== 'source')) continue;
    const srcset = attr(tk.attrs, 'data-srcset') ?? attr(tk.attrs, 'srcset');
    const lazy = attr(tk.attrs, 'data-src') ?? attr(tk.attrs, 'data-lazy-src') ?? attr(tk.attrs, 'data-original');
    const plain = attr(tk.attrs, 'src');
    add((srcset && largestOfSrcset(srcset)) || lazy || plain);
  }
  return { urls, mediaIds };
}

/** the forms a page holds (never imported — reported, the owner builds them again with "יצירת קשר") */
export function detectForms(html: string): string[] {
  const s = String(html ?? '');
  const out: string[] = [];
  const add = (name: string, hit: boolean) => { if (hit && !out.includes(name)) out.push(name); };
  add('Contact Form 7', /\bwpcf7\b|\[contact-form-7\b/i.test(s));
  add('WPForms', /\bwpforms\b|\[wpforms\b/i.test(s));
  add('Gravity Forms', /\bgform_wrapper\b|\[gravityforms?\b/i.test(s));
  add('Elementor', /\belementor-form\b/i.test(s));
  add('Ninja Forms', /\bnf-form\b|\[ninja_forms?\b/i.test(s));
  add('טופס יצירת קשר של Shopify', /name=["']?form_type["']?\s+value=["']?contact\b|value=["']contact["'][^>]*name=["']form_type["']|\bid=["']?ContactForm|\bcontact-form\b[^>]*action=["']?\/contact/i.test(s));
  return out;
}

/** the text has nothing but shortcodes and markup (a page a plugin draws — a cart, a form) */
export function shortcodeOnly(html: string): boolean {
  const s = String(html ?? '');
  return new RegExp(SHORTCODE.source, 'i').test(s) && !htmlToText(s).replace(/​/g, '').trim();
}
