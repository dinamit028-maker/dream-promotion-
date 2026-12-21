import { jsonForScript } from '@/lib/csp';
import { withPrefix } from '@/lib/i18n/paths';
import { money, priceLabel, quotePrice, stockLabel } from '@/lib/format';
import type { Card, Picture as Pic, Quote } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langAttrs, type Lang } from '@/lib/i18n/langs';

/** a picture in its sizes (400 / 800 / 1600, made in the dashboard's browser): the browser picks the right one */
export function Picture({ pic, alt, sizes, eager = false, className }: { pic: Pic; alt: string; sizes: string; eager?: boolean; className?: string }) {
  const set = Object.entries(pic.sizes ?? {}).filter(([w, u]) => /^\d+$/.test(w) && /^https:\/\//.test(u)).sort((a, b) => Number(a[0]) - Number(b[0]));
  const src = pic.sizes?.['800'] || pic.url;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src} alt={alt} className={className}
      srcSet={set.length ? set.map(([w, u]) => `${u} ${w}w`).join(', ') : undefined}
      sizes={set.length ? sizes : undefined}
      width={pic.width ?? undefined} height={pic.height ?? undefined}
      loading={eager ? 'eager' : 'lazy'} decoding="async" fetchPriority={eager ? 'high' : undefined}
    />
  );
}

/** the price (a number inside <bdi>, so RTL never flips it), the price before the discount, "החל מ-"; a product sold by a quote
 *  (2.102): "החל מ-" its price of one unit in its own currency, else "בהצעת מחיר" */
export function Price({ price, priceMax, compareAt, currency = 'ILS', quote, className = '', lang = 'he' }: { price: number; priceMax?: number; compareAt?: number | null; currency?: string; quote?: Quote | null; className?: string; lang?: Lang }) {
  const t = getT(lang).client.price;
  if (quote) {
    const q = quotePrice(quote, currency, lang);
    return (
      <span className={`price price-quote ${className}`}>
        {q ? <><span className="price-from">{t.from}</span><bdi className="price-now">{q}</bdi> <span className="price-unit">{t.perUnit}</span></> : <span className="price-now">{t.byQuote}</span>}
      </span>
    );
  }
  const { from, text } = priceLabel({ price, price_max: priceMax ?? price }, currency, lang);
  return (
    <span className={`price ${className}`}>
      {from && <span className="price-from">{t.from}</span>}
      <bdi className="price-now">{text}</bdi>
      {compareAt != null && compareAt > price && (
        <>
          <span className="sr-only">{t.instead}</span>
          <s className="price-was"><bdi>{money(compareAt, currency, lang)}</bdi></s>
        </>
      )}
    </span>
  );
}

export function Stock({ inStock, stock, lang = 'he' }: { inStock: boolean; stock: number | null; lang?: Lang }) {
  return <span className={inStock ? 'stock stock-in' : 'stock stock-out'}>{stockLabel(inStock, stock, lang)}</span>;
}

/** 2.136: href — the card's address in the page's language (else the store's own); p.lang — its name has no translation yet */
/** 2.141.1: the card's link already says the product's name (its text) — a picture whose words are the same name made screen
 *  readers say it twice ("Pigment Pigment ₪120"); it is decoration then. A picture with words of its own keeps them. */
export function cardAlt(alt: string | null | undefined, name: string): string {
  const n = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const a = n(alt ?? '');
  return !a || a === n(name) ? '' : (alt ?? '').trim();
}

export function ProductCard({ p, currency, eager = false, lang = 'he', prefix = '' }: { p: Card & { lang?: Lang }; currency: string; eager?: boolean; lang?: Lang; prefix?: string }) {
  const t = getT(lang).catalog;
  return (
    <li className="card">
      <a href={withPrefix(prefix, `/products/${encodeURIComponent(p.slug)}`)} className="card-link">
        <span className="card-media">
          {p.image ? <Picture pic={p.image} alt={cardAlt(p.image.alt, p.name)} sizes="(min-width: 960px) 25vw, 50vw" eager={eager} /> : <span className="card-noimage" aria-hidden="true"><Art /></span>}
          {/* 2.146: the second picture — decoration (the first already says it), lazy, seen only under a pointer (CSS) */}
          {p.image && p.image2?.url && <Picture pic={p.image2} alt="" sizes="(min-width: 960px) 25vw, 50vw" className="card-img2" />}
          {!p.quote && !p.in_stock && <span className="badge">{t.soldOut}</span>}
          {!p.quote && p.in_stock && p.compare_at != null && p.compare_at > p.price && <span className="badge badge-sale">{t.sale}</span>}
        </span>
        <span className="card-name" {...langAttrs(p.lang)}>{p.name}</span>
        <Price price={p.price} priceMax={p.price_max} compareAt={p.compare_at} currency={currency} quote={p.quote} lang={lang} />
      </a>
    </li>
  );
}

/** layout (2.63): '' = the grid; 'carousel' = one row that scrolls sideways */
export function ProductGrid({ items, currency, eagerFirst = 0, layout = '', lang = 'he', prefix = '' }: { items: (Card & { lang?: Lang })[]; currency: string; eagerFirst?: number; layout?: string; lang?: Lang; prefix?: string }) {
  return <ul className={layout === 'carousel' ? 'grid grid--carousel' : 'grid'} role="list">{items.map((p, i) => <ProductCard key={p.slug} p={p} currency={currency} eager={i < eagerFirst} lang={lang} prefix={prefix} />)}</ul>;
}

/** 2.58: before there are products, the owner's preview shows where they will be — shapes only, never a made-up product */
export function PlaceholderGrid({ count = 4, label, layout = '', lang = 'he' }: { count?: number; label?: string; layout?: string; lang?: Lang }) {
  const t = getT(lang).home.place;
  return (
    // a carousel of places (2.104): nothing in it to focus — the row itself takes the focus, so the keyboard can scroll it
    <ul className={layout === 'carousel' ? 'grid grid--carousel' : 'grid'} role="list" aria-label={t.productsList} tabIndex={layout === 'carousel' ? 0 : undefined}>
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="card card-placeholder">
          <span className="card-link">
            <span className="card-media"><span className="card-noimage" aria-hidden="true"><Art /></span></span>
            <span className="card-name muted">{label ?? t.product}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** structured data for search engines; nothing inside can close the tag */
export function JsonLd({ data, nonce }: { data: unknown; nonce?: string }) {
  return <script type="application/ld+json" nonce={nonce} dangerouslySetInnerHTML={{ __html: jsonForScript(data) }} />;
}

/**
 * Where the business has no picture yet (decorative): the drawn bag, or a plain shape (2.58). Both are in the page; the
 * theme's CSS (themeCss) hides the one its template does not use — so a product card needs no theme to draw it.
 */
export function Art({ className = '' }: { className?: string }) {
  return <><BagArt className={className} /><PlainArt className={className} /></>;
}

/** a plain shape in the theme's colours: a frame, a sun and two hills — no subject, so it fits any business */
export function PlainArt({ className = '' }: { className?: string }) {
  return (
    <svg className={`plain-art ${className}`} viewBox="0 0 320 360" role="presentation" aria-hidden="true" focusable="false">
      <rect x="40" y="60" width="240" height="240" rx="24" className="plain-frame" />
      <circle cx="200" cy="130" r="26" className="plain-sun" />
      <path d="M40 260l70-74 56 58 34-34 80 80v-6a24 24 0 0 1-24 24H64a24 24 0 0 1-24-24z" className="plain-hills" />
    </svg>
  );
}

/** the drawn bag of the template, when the business has no picture yet (decorative) */
export function BagArt({ className = '' }: { className?: string }) {
  return (
    <svg className={`bag-art ${className}`} viewBox="0 0 320 360" role="presentation" aria-hidden="true" focusable="false">
      <path d="M110 92c0-36 22-62 50-62s50 26 50 62" fill="none" stroke="currentColor" strokeWidth="10" strokeLinecap="round" className="bag-handle" />
      <path d="M58 96h204l22 236a12 12 0 0 1-12 13H48a12 12 0 0 1-12-13z" className="bag-body" />
      <path d="M58 96h204l6 64H52z" className="bag-fold" />
      <circle cx="122" cy="118" r="7" className="bag-hole" /><circle cx="198" cy="118" r="7" className="bag-hole" />
      <rect x="110" y="200" width="100" height="70" rx="14" className="bag-logo" />
      <path d="M134 236h52M148 252h24" stroke="currentColor" strokeWidth="8" strokeLinecap="round" className="bag-logo-lines" />
    </svg>
  );
}
