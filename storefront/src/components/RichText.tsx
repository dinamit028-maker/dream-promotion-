import type { ReactNode } from 'react';
import { withPrefix } from '@/lib/i18n/paths';
import { mediaBase } from '@/lib/content';
import { storeWhatsapp, whatsappHref } from '@/lib/format';
import { hasPrivacy, linkOpen, publishedOf, type Published } from '@/lib/links';
import { parseRich, srcsetOf, type Inline, type RichCard, type RichImage, type RichNode } from '@/lib/rich-text';
import { shared } from '@/lib/shared-cache';
import type { Site } from '@/lib/site';
import type { Store } from '@/lib/types';
import { resolveHref } from './chrome';
import { LeadForm } from './LeadForm';
import { getT } from '@/lib/i18n/t';
import { sizesOf, type Size } from '@/lib/image-size';

/**
 * The text of a page, a policy or a product's description (lib/rich-text.ts — the parser checked every link and picture).
 * Headings, lists, paragraphs and links inside the "prose" column; on a content page (rich) also pictures and quick facts (2.132), and — at the full
 * width of the page — cards and the contact form. 2.133: a folded part (":::more") — a native <details>, closed, in the look of the home page's FAQ. A link to a page shoppers cannot open (not published) stays its words.
 * Never HTML: React escapes every value.
 */
/** sizes (2.141.3): the width and height of the page's pictures, by address — so their place is kept before they arrive */
export interface RichCtx { store: Store; published: Published | null; prefix?: string; sizes?: Record<string, Size> }

/** the addresses of a content page's pictures shown in its text (as the parser reads them: also inside a folded part; never a card's) */
export function pictureUrls(text: string): string[] {
  if (!text.includes('![')) return [];
  const out: string[] = [];
  const walk = (nodes: RichNode[]) => { for (const n of nodes) { if (n.t === 'img') out.push(n.image.src); else if (n.t === 'more') walk(n.nodes); } };
  walk(parseRich(text, { mediaBase: mediaBase(), rich: true }));
  return out;
}

/**
 * what a page's links may open: in a preview every link; else only what is published (read only when the text has a link).
 * pictures (2.141.3): a content page (RichText rich) — its pictures' sizes too; a product's description or a policy shows no picture.
 */
export async function richCtx(site: Site & { store: Store }, text: string, opts: { pictures?: boolean } = {}): Promise<RichCtx> {
  // 2.136: prefix — the page's language (/en, /ar); its links lead to the same language
  const urls = opts.pictures ? pictureUrls(text) : [];
  // both at once: the pictures' sizes and (when the text has a link) what is published
  const [sizes, map] = await Promise.all([
    urls.length ? sizesOf(urls) : null,
    site.preview || !/\]\(/.test(text) ? null : shared.sitemap(site.storeId).catch(() => null),
  ]);
  const more = { ...(site.prefix ? { prefix: site.prefix } : {}), ...(sizes ? { sizes } : {}) };
  if (site.preview || !/\]\(/.test(text)) return { store: site.store, published: null, ...more };
  return { store: site.store, published: publishedOf(site.store, map), ...more };
}

const ext = (href: string) => (/^https:\/\//.test(href) ? { target: '_blank', rel: 'noopener noreferrer' } : {});
function go(href: string, ctx: RichCtx | null): string | null {
  const to = ctx ? resolveHref(href, ctx.store) : href === 'whatsapp' ? null : href;
  return to && linkOpen(to, ctx?.published ?? null) ? withPrefix(ctx?.prefix ?? '', to) : null;
}

function Line({ parts, ctx }: { parts: Inline[]; ctx: RichCtx | null }) {
  return <>{parts.map((x, i) => {
    if (typeof x === 'string') return x;
    const to = go(x.href, ctx);
    return to ? <a key={i} href={to} {...ext(to)}>{x.text}</a> : x.text;
  })}</>;
}

function Img({ image, sizes, alt, eager = false, size }: { image: RichImage; sizes: string; alt: string; eager?: boolean; size?: Size }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={image.src} srcSet={srcsetOf(image)} sizes={sizes} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async"
    {...(size ? { width: size.w, height: size.h } : {})} {...(eager ? { fetchPriority: 'high' as const } : {})} />;
}

/**
 * a card's picture words. 2.133: a linked card — its title names the link, so the picture says only what the author wrote
 * for it, when that is more than the title (else "" — never the title twice); the same rule as the home gallery
 * (sections/index.tsx). A card that is not a link: its words as written.
 */
export function cardAlt(c: Pick<RichCard, 'title' | 'image'>, linked: boolean): string {
  const alt = c.image?.alt.trim() ?? '';
  return linked ? (alt && alt !== c.title.trim() ? alt : '') : alt;
}

/** level: the card titles' heading — h3 under a section heading of the text (##), else h2 (right under the page's h1) */
function Cards({ cards, ctx, level }: { cards: RichCard[]; ctx: RichCtx | null; level: 'h2' | 'h3' }) {
  const Title = level;
  return (
    <ul className="rt-cards" role="list">
      {cards.map((c, i) => {
        const to = c.link ? go(c.link.href, ctx) : null;
        const media = c.image ? <span className="card3-media"><Img image={c.image} alt={cardAlt(c, Boolean(to))} sizes="(min-width: 960px) 33vw, (min-width: 600px) 50vw, 100vw" /></span> : null;
        const body = (
          <div className="card3-body">
            <Title className="card3-title">{c.title}</Title>
            {c.text && <p className="card3-text">{c.text}</p>}
            {to && <span className="card3-cta">{c.link!.label || getT(ctx?.store.lang).rich.details}</span>}
          </div>
        );
        return <li key={i} className="card3 rt-card">{to ? <a className="card3-link" href={to} {...ext(to)}>{media}{body}</a> : <>{media}{body}</>}</li>;
      })}
    </ul>
  );
}

function Form({ subject, store }: { subject: string; store: Store }) {
  const T = getT(store.lang);
  const t = T.rich;
  const wa = whatsappHref(storeWhatsapp(store), subject ? T.client.wa.askAbout(subject) : T.client.wa.siteGreeting(store.name));
  return (
    <section className="rt-form" aria-labelledby="rt-form-t">
      <h2 id="rt-form-t" className="rt-form-title">{t.formTitle}</h2>
      {subject && <p className="muted rt-form-sub">{t.formAbout} {subject}</p>}
      <div className="rt-form-row">
        <div className="rt-form-main"><LeadForm kind="contact" subject={subject} country={false} privacy={hasPrivacy(store)} /></div>
        {wa && (
          <div className="rt-form-aside">
            <p className="muted">{t.preferWriting}</p>
            <a className="btn btn-ghost rt-wa" href={wa} target="_blank" rel="noopener noreferrer">{t.whatsapp}</a>
          </div>
        )}
      </div>
    </section>
  );
}

/** a list inside a folded part with this many lines or more: in columns on a wide screen (a list of towns) */
const MORE_COLS = 6;

/** lv.h2: a ## heading came before — a ### before any ## is shown as a heading one level under the page's h1 (an h2 that looks
 *  like a ### — .rt-sub), so the headings never skip a level (h1 › h3) for a screen reader or a search engine */
function prose(nodes: (RichNode | (RichNode & { cols: true }))[], ctx: RichCtx | null, firstImage: { done: boolean }, lv: { h2: boolean } = { h2: false }): ReactNode[] {
  return nodes.map((n, k) => {
    switch (n.t) {
      case 'h2': lv.h2 = true; return <h2 key={k}>{n.text}</h2>;
      case 'h3': return lv.h2 ? <h3 key={k}>{n.text}</h3> : <h2 key={k} className="rt-sub">{n.text}</h2>;
      case 'p': return <p key={k}>{n.lines.map((l, j) => <span key={j}>{j > 0 && <br />}<Line parts={l} ctx={ctx} /></span>)}</p>;
      case 'ul': return <ul key={k} className={'cols' in n && n.cols ? 'rt-more-cols' : undefined}>{n.items.map((l, j) => <li key={j}><Line parts={l} ctx={ctx} /></li>)}</ul>;
      // 2.132: quick facts — a definition list, each pair a tile (label over value)
      case 'facts': return <dl key={k} className="rt-facts">{n.facts.map((f, j) => <div key={j} className="rt-fact"><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>;
      // 2.133: a folded part — <details> (no script, a keyboard and a screen reader open it), closed until clicked; the FAQ's
      // look (its own rules — globals.css .rt-more, matching the home FAQ's). A long list inside it goes into columns on a wide screen (.rt-more-cols)
      case 'more': return (
        <div key={k} className="rt-more">
          <details>
            <summary>{n.title}</summary>
            <div className="rt-more-body">{prose(n.nodes.map((x) => (x.t === 'ul' && x.items.length >= MORE_COLS ? { ...x, cols: true } : x)), ctx, { done: true }, lv)}</div>
          </details>
        </div>
      );
      case 'img': {
        // the first picture of a page is its main one (its largest paint): at once; every other one when it is near
        const eager = !firstImage.done;
        firstImage.done = true;
        return <figure key={k} className="rt-img"><Img image={n.image} alt={n.image.alt} sizes="(min-width: 960px) 760px, 100vw" eager={eager} size={ctx?.sizes?.[n.image.src]} /></figure>;
      }
      default: return null;
    }
  });
}

/**
 * rich: a content page (pictures, cards, the form); title: the page's — the form's subject when its line names none.
 * ctx: the store and what is published (richCtx) — without it, a link is shown as checked by the parser (never "whatsapp").
 */
export function RichText({ text, rich = false, title = '', ctx = null }: { text: string; rich?: boolean; title?: string; ctx?: RichCtx | null }) {
  const nodes = parseRich(text, { mediaBase: rich ? mediaBase() : null, rich, title });
  if (!rich) return <div className="prose">{prose(nodes, ctx, { done: false })}</div>;
  const lv = { h2: false };
  // runs: text in the prose column; cards and the form at the page's full width
  const out: ReactNode[] = [];
  const first = { done: false };
  let run: RichNode[] = [];
  const close = () => { if (run.length) out.push(<div key={out.length} className="prose">{prose(run, ctx, first, lv)}</div>); run = []; };
  let h2 = false;
  for (const n of nodes) {
    if (n.t === 'h2' || (n.t === 'more' && n.nodes.some((x) => x.t === 'h2'))) h2 = true;
    if (n.t === 'cards') { close(); out.push(<Cards key={out.length} cards={n.cards} ctx={ctx} level={h2 ? 'h3' : 'h2'} />); }
    else if (n.t === 'form') { close(); if (ctx) out.push(<Form key={out.length} subject={n.subject} store={ctx.store} />); }
    else run.push(n);
  }
  close();
  return out.length ? <>{out}</> : <div className="prose" />;
}
