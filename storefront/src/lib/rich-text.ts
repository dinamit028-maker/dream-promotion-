/**
 * The text of a page (2.129 — "rich pages"): one parser, two identical copies — storefront/src/lib/rich-text.ts and
 * dream-promotion/src/features/store/rich-text.ts (tests/site-lead-mail.test.ts compares them, byte for byte). Pure, no import.
 *
 * Every rule is a whole line; a line that does not fit a rule stays plain text:
 *   ## / ###            a heading
 *   - / * / •           a list item
 *   [words](link)       a link inside a paragraph or a list item (a path of the store, https, whatsapp, #contact)
 *   ![words](picture)   a picture, the whole line — only a picture of our own storage (mediaBase), in one of its sizes
 *   :::cards … :::      cards: blank lines between them, each an optional picture, "### title" (required), a short line and
 *                       an optional link line "[label](link)" — at most 12
 *   :::form <subject>   the contact form; the subject is the rest of the line, else the page's title — one form per page
 *   :::facts … :::      quick facts (2.132): a line each, "label | value" (מחיר | החל מ-₪1,200) — a definition list, at most 12
 *   :::more <title> … ::: a folded part (2.133): <details> closed by default, the title (required, at most 120) is its <summary>;
 *                       inside — headings, lists, paragraphs, links and pictures (no other block) — at most 20 a page
 * Pictures, cards, facts and the form only on a content page (rich); a policy or a product's description gets the headings, lists,
 * paragraphs and links only. Nothing here builds HTML: the renderer escapes every value (React), and every link and picture
 * was checked here first — a link that does not pass stays text, so a "javascript:" can never become a link.
 */

export const RICH_SIZES = [400, 800, 1600] as const;
export const MAX_CARDS = 12;
export const CARD_TEXT_MAX = 240;
export const CARD_TITLE_MAX = 80;
export const CARD_LABEL_MAX = 40;
export const ALT_MAX = 200;
export const SUBJECT_MAX = 60;
export const MAX_FACTS = 12;
export const FACT_LABEL_MAX = 40;
export const FACT_VALUE_MAX = 120;
/** 2.132: what the editor's "פרטים בקצרה" puts at the cursor — the owner fills the [ ] (the editor warns while they are there) */
export const FACTS_TEMPLATE = ':::facts\nמחיר | [החל מ-…]\nמשך | [כמה זמן]\n:::';
export const MAX_MORE = 20;
export const MORE_TITLE_MAX = 120;
/** 2.133: what the editor's "קטע מתקפל" puts at the cursor — a title and a list, for the owner to replace */
export const MORE_TEMPLATE = ':::more כותרת שרואים לפני הפתיחה\n- שורה ראשונה\n- שורה שנייה\n:::';

export type Inline = string | { href: string; text: string };
export interface RichImage { src: string; alt: string; widths: number[] }
export interface RichCard { title: string; text: string; image: RichImage | null; link: { href: string; label: string } | null }
export interface RichFact { label: string; value: string }
export type RichNode =
  | { t: 'h2'; text: string }
  | { t: 'h3'; text: string }
  | { t: 'p'; lines: Inline[][] }
  | { t: 'ul'; items: Inline[][] }
  | { t: 'img'; image: RichImage }
  | { t: 'cards'; cards: RichCard[] }
  | { t: 'facts'; facts: RichFact[] }
  | { t: 'more'; title: string; nodes: RichNode[] }
  | { t: 'form'; subject: string };
/** mediaBase: <storage origin>/storage/v1/object/public/store-media/ — null = no picture passes (fail closed) */
export interface RichOptions { mediaBase: string | null; rich: boolean; title?: string }
/** a card as the editor writes it (raw: nothing checked — the parser checks when it renders) */
export interface CardDraft { title: string; text: string; image: string; alt: string; href: string; label: string }
export interface RichProblem { line: number; message: string }

/** a link the page may render — the same rules as the sections' links (theme.ts safeHref) */
export function richHref(v: string): string | null {
  const s = (v ?? '').trim();
  if (s === 'whatsapp' || s === '#contact') return s;
  if (!s || s.length > 300 || /[\s<>"'\\()]/.test(s)) return null; // "(" / ")": a [words](link) line could not hold it
  if (/^\/(?!\/)/.test(s) || s === '/') return s;
  if (/^https:\/\/[^/]/.test(s)) { try { return new URL(s).protocol === 'https:' ? s : null; } catch { return null; } }
  return null;
}

/** the public folder of the store's pictures: an explicit base (STORE_MEDIA_BASE), else from the storage's address — https only */
export function mediaBaseOf(explicit?: string | null, storageUrl?: string | null): string | null {
  const e = (explicit ?? '').trim();
  if (e) {
    if (!/^https:\/\/[^\s<>"'\\?#]+$/.test(e)) return null;
    return e.endsWith('/') ? e : `${e}/`;
  }
  try {
    const u = new URL(String(storageUrl ?? ''));
    return u.protocol === 'https:' ? `${u.origin}/storage/v1/object/public/store-media/` : null;
  } catch { return null; }
}

const FILE = /^(?:[A-Za-z0-9_-]+\/)+(400|800|1600)\.(webp|jpg)$/;
/** a picture of our own storage, in one of its sizes (the name says which: every smaller size exists too) — else null */
export function mediaImage(url: string, base: string | null): { src: string; widths: number[] } | null {
  if (!base) return null;
  const s = (url ?? '').trim();
  if (s.length > 500 || !/^https:\/\/[^\s<>"'\\]+$/.test(s) || !s.startsWith(base)) return null;
  const m = s.slice(base.length).match(FILE);
  if (!m) return null;
  const n = Number(m[1]);
  return { src: s, widths: RICH_SIZES.filter((w) => w <= n) };
}
/** the sizes of a picture, for srcset */
export const srcsetOf = (img: { src: string; widths: number[] }) =>
  img.widths.map((w) => `${img.src.replace(/\/(400|800|1600)\.(webp|jpg)$/, `/${w}.$2`)} ${w}w`).join(', ');

const oneLine = (v: string) => (v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const altOf = (v: string) => oneLine(v.replace(/[<>\[\]]/g, '')).slice(0, ALT_MAX);

export const IMAGE_LINE = /^!\[([^\[\]\n]*)\]\(([^()\s]+)\)$/;
const LINK_LINE = /^\[([^\[\]\n]{1,200})\]\(([^()\s]{1,300})\)$/;
const LINK = /(?<!!)\[([^\[\]\n]{1,200})\]\(([^()\s]{1,300})\)/g;
const FORM = /^:::form(?:\s+(.*))?$/;
const MORE = /^:::more(?:\s+(.*))?$/;
const PAREN_LINK = /(?<!!)\[([^\[\]\n]{1,200})\]\(([^()\s]*\([^\s]*)\)/g;

/** the links of a line: [words](link) that passes richHref; anything else stays as written */
export function inlineOf(line: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of line.matchAll(LINK)) {
    const href = richHref(m[2]);
    const text = m[1].trim();
    if (!href || !text) continue;
    if (m.index! > last) out.push(line.slice(last, m.index));
    out.push({ href, text });
    last = m.index! + m[0].length;
  }
  if (last < line.length) out.push(line.slice(last));
  return out.length ? out : [line];
}

/** the subject of a form: its line's words, else the page's title — one line, at most 60 */
export const subjectOf = (words: string | undefined, title = '') => (oneLine(words ?? '') || oneLine(title)).slice(0, SUBJECT_MAX);

type Line = { s: string; n: number };
/** the cards of a block's lines (raw): blank lines between cards */
function draftCards(inner: Line[]): { card: CardDraft; n: number }[] {
  const chunks: Line[][] = [];
  let cur: Line[] = [];
  for (const l of inner) {
    if (!l.s) { if (cur.length) chunks.push(cur); cur = []; continue; }
    cur.push(l);
  }
  if (cur.length) chunks.push(cur);
  return chunks.map((c) => {
    const card: CardDraft = { title: '', text: '', image: '', alt: '', href: '', label: '' };
    const text: string[] = [];
    for (const { s } of c) {
      const im = s.match(IMAGE_LINE);
      const ln = s.match(LINK_LINE);
      const h = s.match(/^###\s+(.+)$/);
      if (im && !card.image) { card.image = im[2]; card.alt = altOf(im[1]); }
      else if (h && !card.title) card.title = oneLine(h[1]).slice(0, CARD_TITLE_MAX);
      else if (ln && !card.href) { card.href = ln[2]; card.label = oneLine(ln[1]).slice(0, CARD_LABEL_MAX); }
      else text.push(s);
    }
    card.text = oneLine(text.join(' ')).slice(0, CARD_TEXT_MAX);
    return { card, n: c[0].n };
  });
}

/** 2.132: a line of facts — "label | value" (the first "|" splits them; a value may hold more) — else null (no "|") */
export function factOf(line: string): RichFact | null {
  const at = line.indexOf('|');
  if (at < 0) return null;
  return { label: oneLine(line.slice(0, at)), value: oneLine(line.slice(at + 1)) };
}

/** where a block that opens on line i closes (the first ":::" line after it); ok = no other marker inside it */
function blockAt(lines: string[], i: number): { end: number; ok: boolean } | null {
  for (let j = i + 1; j < lines.length; j++) {
    const s = lines[j].trim();
    if (s === ':::') return { end: j, ok: true };
    if (s.startsWith(':::')) {
      // a marker inside a block (nested, or a form inside cards): the whole block, up to its closing line, is text
      for (let k = j + 1; k < lines.length; k++) if (lines[k].trim() === ':::') return { end: k, ok: false };
      return { end: lines.length - 1, ok: false };
    }
  }
  return null;
}

/** off: the lines before this text (a folded part's inside is read on its own — its problems name the page's lines) */
function scan(text: string, o: RichOptions, report?: (n: number, message: string) => void, off = 0): RichNode[] {
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: RichNode[] = [];
  let para: string[] = [];
  let list: string[] = [];
  let form = false;
  let more = 0;
  const flush = () => {
    if (para.length) { out.push({ t: 'p', lines: para.map(inlineOf) }); para = []; }
    if (list.length) { out.push({ t: 'ul', items: list.map(inlineOf) }); list = []; }
  };
  const say = (i: number, m: string) => report?.(i + 1 + off, m);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { flush(); continue; }
    if (o.rich && line.startsWith(':::')) {
      if (line === ':::cards') {
        const b = blockAt(lines, i);
        if (!b) { say(i, 'הכרטיסים לא נסגרו — חסרה שורה ::: בסוף. כרגע הם יוצגו כטקסט.'); }
        else if (!b.ok) {
          say(i, 'יש סימון ::: בתוך הכרטיסים (בלוק בתוך בלוק). הבלוק יוצג כטקסט.');
          flush();
          out.push(...scan(lines.slice(i, b.end + 1).join('\n'), { ...o, rich: false }));
          i = b.end;
          continue;
        } else {
          flush();
          const drafts = draftCards(lines.slice(i + 1, b.end).map((s, k) => ({ s: s.trim(), n: i + 1 + k })));
          const cards: RichCard[] = [];
          for (const { card: d, n } of drafts) {
            if (!d.title) { say(n, 'כרטיס בלי כותרת (### …) לא יוצג.'); continue; }
            const img = d.image ? mediaImage(d.image, o.mediaBase) : null;
            if (d.image && !img) say(n, 'התמונה של הכרטיס לא תוצג — רק תמונה שהועלתה כאן ("הוספת תמונה" או "כרטיסים").');
            const href = d.href ? richHref(d.href) : null;
            if (d.href && !href) say(n, 'הקישור של הכרטיס לא יוצג — כתובת לא בטוחה (רק עמוד באתר, https, whatsapp).');
            cards.push({ title: d.title, text: d.text, image: img ? { ...img, alt: d.alt } : null, link: href ? { href, label: d.label } : null });
          }
          if (cards.length > MAX_CARDS) say(i, `יותר מ-${MAX_CARDS} כרטיסים — רק ${MAX_CARDS} הראשונים יוצגו.`);
          if (cards.length) out.push({ t: 'cards', cards: cards.slice(0, MAX_CARDS) });
          i = b.end;
          continue;
        }
      } else if (line === ':::facts') {
        // 2.132: quick facts — "label | value" a line
        const b = blockAt(lines, i);
        if (!b) { say(i, 'הפרטים בקצרה לא נסגרו — חסרה שורה ::: בסוף. כרגע הם יוצגו כטקסט.'); }
        else if (!b.ok) {
          say(i, 'יש סימון ::: בתוך הפרטים בקצרה (בלוק בתוך בלוק). הבלוק יוצג כטקסט.');
          flush();
          out.push(...scan(lines.slice(i, b.end + 1).join('\n'), { ...o, rich: false }));
          i = b.end;
          continue;
        } else {
          flush();
          const facts: RichFact[] = [];
          for (let k = i + 1; k < b.end; k++) {
            const s = lines[k].trim();
            if (!s) continue;
            const f = factOf(s);
            if (!f) { say(k, 'שורה בלי | לא תוצג — כותבים "כותרת | ערך", למשל: מחיר | החל מ-₪200.'); continue; }
            if (!f.label || !f.value) { say(k, `לשורה חסר${f.label ? ' ערך אחרי' : 'ה כותרת לפני'} ה-| — היא לא תוצג.`); continue; }
            if (f.label.length > FACT_LABEL_MAX) say(k, `הכותרת ארוכה מ-${FACT_LABEL_MAX} תווים — באתר היא תקוצר.`);
            if (f.value.length > FACT_VALUE_MAX) say(k, `הערך ארוך מ-${FACT_VALUE_MAX} תווים — באתר הוא יקוצר.`);
            facts.push({ label: f.label.slice(0, FACT_LABEL_MAX), value: f.value.slice(0, FACT_VALUE_MAX) });
          }
          if (facts.length > MAX_FACTS) say(i, `יותר מ-${MAX_FACTS} פרטים — רק ${MAX_FACTS} הראשונים יוצגו.`);
          if (facts.length) out.push({ t: 'facts', facts: facts.slice(0, MAX_FACTS) });
          else say(i, 'אין בבלוק שורות "כותרת | ערך" — הוא לא יוצג.');
          i = b.end;
          continue;
        }
      } else if (MORE.test(line)) {
        // 2.133: a folded part — :::more <title>, any text but another block, then :::
        const title = oneLine(line.match(MORE)![1] ?? '');
        const b = blockAt(lines, i);
        const asText = (m: string, end: number) => {
          say(i, m);
          flush();
          out.push(...scan(lines.slice(i, end + 1).join('\n'), { ...o, rich: false }));
          i = end;
        };
        if (!b) { say(i, 'הקטע המתקפל לא נסגר — חסרה שורה ::: בסוף. כרגע הוא יוצג כטקסט.'); }
        else if (!b.ok) { asText('יש סימון ::: בתוך הקטע המתקפל (בלוק בתוך בלוק — כרטיסים, טופס, פרטים או קטע מתקפל נוסף). הבלוק יוצג כטקסט.', b.end); continue; }
        else if (!title) { asText('לקטע המתקפל אין כותרת — כותבים אותה באותה שורה: :::more כותרת. הבלוק יוצג כטקסט.', b.end); continue; }
        else if (!lines.slice(i + 1, b.end).some((l) => l.trim())) { asText('הקטע המתקפל ריק — אין בו שורות. הבלוק יוצג כטקסט.', b.end); continue; }
        else {
          flush();
          const nodes = scan(lines.slice(i + 1, b.end).join('\n'), o, report, off + i + 1);
          if (more >= MAX_MORE) {
            if (more === MAX_MORE) say(i, `יותר מ-${MAX_MORE} קטעים מתקפלים בעמוד — מהקטע ה-${MAX_MORE + 1} התוכן יוצג פתוח.`);
            out.push(...nodes);
          } else {
            if (title.length > MORE_TITLE_MAX) say(i, `הכותרת של הקטע המתקפל ארוכה מ-${MORE_TITLE_MAX} תווים — באתר היא תקוצר.`);
            out.push({ t: 'more', title: title.slice(0, MORE_TITLE_MAX), nodes });
          }
          more++;
          i = b.end;
          continue;
        }
      } else {
        const f = line.match(FORM);
        if (f) {
          flush();
          if (form) say(i, 'יש כבר טופס בעמוד — הטופס השני לא יוצג.');
          else { form = true; out.push({ t: 'form', subject: subjectOf(f[1], o.title) }); }
          continue;
        }
        say(i, 'סימון ::: לא מוכר — השורה תוצג כטקסט.');
      }
    }
    if (o.rich && line.startsWith('![')) {
      const m = line.match(IMAGE_LINE);
      const img = m ? mediaImage(m[2], o.mediaBase) : null;
      if (m && img) {
        flush();
        const alt = altOf(m[1]);
        if (!alt) say(i, 'לתמונה אין תיאור — כדאי לכתוב בין הסוגריים [ ] מה רואים בה (בשביל מי שמשתמש בקורא מסך).');
        out.push({ t: 'img', image: { ...img, alt } });
        continue;
      }
      say(i, 'התמונה לא תוצג — רק תמונה שהועלתה כאן ("הוספת תמונה"). השורה תוצג כטקסט.');
    }
    if (report) for (const m of line.matchAll(LINK)) if (!richHref(m[2])) say(i, `הקישור "${m[1].slice(0, 40)}" לא יוצג כקישור — כתובת לא בטוחה (רק עמוד באתר, https, whatsapp).`);
    // an address with "(" in it is never a link (LINK cannot match it) — say so, e.g. [x](javascript:alert(1))
    if (report) for (const m of line.matchAll(PAREN_LINK)) say(i, `הקישור "${m[1].slice(0, 40)}" לא יוצג כקישור — כתובת לא בטוחה (רק עמוד באתר, https, whatsapp).`);
    const h = line.match(/^(#{2,3})\s+(.+)$/);
    if (h) { flush(); out.push(h[1].length === 2 ? { t: 'h2', text: h[2] } : { t: 'h3', text: h[2] }); continue; }
    const li = line.match(/^[-*•]\s+(.+)$/);
    if (li) { if (para.length) flush(); list.push(li[1]); continue; }
    if (list.length) flush();
    para.push(line);
  }
  flush();
  return out;
}

/** the nodes of a text (the storefront renders them) */
export const parseRich = (text: string, o: RichOptions): RichNode[] => scan(text, o);

/** what the editor warns about before saving (a page's text): pictures, links and blocks that will not show as meant */
export function richProblems(text: string, mediaBase: string | null): RichProblem[] {
  const out: RichProblem[] = [];
  scan(text, { mediaBase, rich: true }, (line, message) => out.push({ line, message }));
  return out;
}

/** a block of cards as text (the editor's "כרטיסים"): at most 12, each with a title */
export function formatCards(cards: CardDraft[]): string {
  const clean = (v: string) => oneLine(v).replace(/^[#:!\[\]-]+\s*/, '');
  const body = cards.filter((c) => oneLine(c.title)).slice(0, MAX_CARDS).map((c) => [
    c.image.trim() && `![${altOf(c.alt)}](${c.image.trim()})`,
    `### ${oneLine(c.title).slice(0, CARD_TITLE_MAX)}`,
    clean(c.text).slice(0, CARD_TEXT_MAX),
    c.href.trim() && `[${oneLine(c.label).replace(/[\[\]()]/g, '').slice(0, CARD_LABEL_MAX) || 'לפרטים'}](${c.href.trim()})`,
  ].filter(Boolean).join('\n'));
  return `:::cards\n${body.join('\n\n')}\n:::`;
}

/** the block of cards around a place in the text (the cursor), to edit it: its start and end (characters) and its cards */
export function cardsBlockAt(text: string, pos: number): { start: number; end: number; cards: CardDraft[] } | null {
  const lines = (text ?? '').split('\n');
  let at = 0;
  const starts = lines.map((l) => { const s = at; at += l.length + 1; return s; });
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== ':::cards') continue;
    const b = blockAt(lines, i);
    if (!b || !b.ok) continue;
    const start = starts[i], end = starts[b.end] + lines[b.end].length;
    if (pos >= start && pos <= end) {
      return { start, end, cards: draftCards(lines.slice(i + 1, b.end).map((s, k) => ({ s: s.trim().replace(/\r$/, ''), n: i + 1 + k }))).map((x) => x.card) };
    }
    i = b.end;
  }
  return null;
}

/** how many forms a text has (the editor warns before adding a second one) */
export const formCount = (text: string) => (text ?? '').split('\n').filter((l) => FORM.test(l.trim())).length;

/** the editor: a block put at the cursor on lines of its own (a blank line before and after it) — the new text and the caret */
export function insertBlock(text: string, pos: number, block: string): { text: string; caret: number } {
  const t = text ?? '';
  const p = Math.max(0, Math.min(Number.isFinite(pos) ? pos : t.length, t.length));
  const before = t.slice(0, p), after = t.slice(p);
  const pre = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const post = !after ? '' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  return { text: before + pre + block + post + after, caret: before.length + pre.length + block.length };
}
