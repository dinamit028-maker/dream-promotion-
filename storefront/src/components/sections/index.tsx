import { data } from '@/lib/data';
import { shared } from '@/lib/shared-cache';
import { storeWhatsapp, telHref, whatsappHref } from '@/lib/format';
import type { Site } from '@/lib/site';
import { beforeAfterItems, heroFocus, heroLayer, heroReveal, safeImage, testimonialItems, trustItems, type Section } from '@/lib/theme';
import { columnClasses, type Block, type Column } from '@/lib/builder-registry';
import type { Store } from '@/lib/types';
import { OpeningHours, resolveHref } from '../chrome';
import { Art, PlaceholderGrid, ProductGrid } from '../ui';
import { editBlock, editColumn, editField as F, editImage as I } from '@/lib/edit';
import { kitCollectionImage, kitCollectionPictures, kitGallery, kitHero, kitImage, kitPicture, type KitPicture } from '@/lib/kit-images';
import { showcaseItems } from '@/lib/showcase-items';
import { Showcase } from '../Showcase';
import { LeadForm } from '../LeadForm';
import { BeforeAfterSlider } from '../BeforeAfter';
import { hasPrivacy, linkOpen, type Published } from '@/lib/links';
import { dirOf } from '@/lib/content';
import { responsive } from '@/lib/responsive-image';
import { getT } from '@/lib/i18n/t';
import { langAttrs, langOf } from '@/lib/i18n/langs';
import { href, withPrefix } from '@/lib/i18n/paths';
import { localizeCollectionCard, localizeList } from '@/lib/i18n/content';

type S = Record<string, unknown>;
const str = (s: S, k: string) => (typeof s[k] === 'string' ? (s[k] as string) : '');
/** published: what a shopper can open (lib/links.ts) — a button to a page that is not published is not shown; null = all */
type Live = Site & { store: Store; published?: Published | null };
const kitOf = (site: Live) => site.theme?.kit ?? null;
/** 2.134: the site's own words in the store's language (the business's content stays as written) */
const tOf = (site: Live) => getT(site.store.lang);
/** a section's link → a safe address a shopper can follow, else null (nothing shown) */
const go = (href: string, site: Live) => {
  const to = resolveHref(href, site.store);
  // 2.136: whether it is published — by the store's own address; then in the page's language
  return to && linkOpen(to, site.published ?? null) ? withPrefix(site.prefix, to) : null;
};
/** the words of a picture the business uploaded: its own description, else the section's (or card's) title; '' only when
 *  there are no words at all */
const altOf = (s: S, ...fallback: string[]) => str(s, 'alt') || fallback.find(Boolean) || '';

/** a default picture of the starter kit (2.62), where the business has none of its own yet; with a portrait one for phones (2.63) */
function KitImg({ pic, className, eager = false, mobile }: { pic: KitPicture; className?: string; eager?: boolean; mobile?: KitPicture | null }) {
  if (mobile) {
    return (
      <picture>
        <source media="(max-width: 699px)" srcSet={mobile.src} />
        <KitImg pic={{ ...pic, className: `${pic.className} ${mobile.className.replace('kimg-', 'kimg-m-')}` }} className={className} eager={eager} />
      </picture>
    );
  }
  // no width / height attributes: they would set a height the business's own pictures do not get (the CSS sizes both alike)
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={pic.src} alt={pic.alt} className={[className, pic.className].filter(Boolean).join(' ')}
    loading={eager ? 'eager' : 'lazy'} {...(eager ? { fetchPriority: 'high' as const } : {})} decoding="async" />;
}

function Button({ label, href, site, kind = 'primary' }: { label: string; href: string; site: Live; kind?: 'primary' | 'ghost' }) {
  const to = label ? go(href, site) : null;
  if (!to) return null;
  const ext = /^https:\/\//.test(to);
  return <a className={`btn btn-${kind}`} href={to} {...(ext ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{label}</a>;
}

/**
 * The hero (2.63 — variants): "split" (text and picture side by side, the look of 2.61), "full-image" (the picture across
 * the page, the text on its free side — textSafe) and "editorial" (a large title, the picture wide below it). On a phone
 * the kit's portrait picture replaces the wide one. Without any picture every variant falls back to "split" with the drawing.
 */
/** 2.130.1: a hero title longer than this (in characters) is "long" (a sentence, not a name or a slogan) */
export const LONG_TITLE = 30;

function Hero({ s, site, first, variant }: { s: S; site: Live; first: boolean; variant: string }) {
  const img = safeImage(s.image);
  const hero = img ? null : kitHero(kitOf(site));
  // the kit's second wide picture when the owner chose it (kitImage 2), else its first
  const kit = (s.kitImage === 2 ? hero?.second : null) ?? hero?.wide ?? null;
  const e = Boolean(site.edit);
  const Title = first ? 'h1' : 'h2';
  const v = img || kit ? variant || 'split' : 'split';
  const side = hero?.textSafe || 'start';
  // float (2.101) keeps the wide picture on a phone too, under the text, as split does
  const mobile = v !== 'split' && v !== 'slider' && v !== 'float' ? hero?.mobile : null;
  // a slider (2.63): the kit's two wide pictures, side by side in one row that scrolls (no script); the business's picture is one
  const slides = v === 'slider' && kit && hero?.second ? [kit, hero.second] : null;
  // 2.130: the opening animation, only when the business turned it on (CSS only — globals.css, .hero--reveal)
  // only the top hero — a hero lower down would play off screen
  const reveal = first && heroReveal(s) ? ' hero--reveal' : '';
  // 2.130: a second picture over the first (a cut-out, no background) — on its physical side, entering from layerFrom when the
  // opening plays; eager (it is in sight at once) but not "high": the picture behind it is the page's largest. 2.141.2: "low" —
  // it waits for the picture behind it (the page's LCP), so the two don't share the phone's line; with only <Art /> behind it,
  // it is the page's largest picture itself — no hint
  const layer = heroLayer(s);   // no words of its own: alt="" (the title is read once, by the heading)
  const layered = layer ? ` hero-has-layer hero-layer-${layer.side} hero-from-${layer.from}` : '';
  // 2.130.1: a long title (a whole sentence) gets a smaller size where it would wrap to four giant lines — full-image only, in
  // globals.css (.hero--long-title); counted in characters, as it reads
  const title = str(s, 'title') || site.store.name;
  const long = [...title].length > LONG_TITLE ? ' hero--long-title' : '';
  return (
    <section className={`hero hero--${v} hero-safe-${side}${reveal}${layered}${long}${img ? heroFocus(s) : ''}`} aria-labelledby="hero-title">
      <div className="wrap hero-grid">
        <div className="hero-text">
          {str(s, 'eyebrow') && <p className="eyebrow" {...F(e, 'eyebrow')}>{str(s, 'eyebrow')}</p>}
          <Title id="hero-title" className="hero-title" {...F(e, 'title')}>{title}</Title>
          {str(s, 'subtitle') && <p className="hero-sub" {...F(e, 'subtitle')}>{str(s, 'subtitle')}</p>}
          <div className="actions">
            <Button label={str(s, 'primaryLabel')} href={str(s, 'primaryHref')} site={site} />
            <Button label={str(s, 'secondaryLabel')} href={str(s, 'secondaryHref')} site={site} kind="ghost" />
          </div>
        </div>
        <div className="hero-media" {...I(e, 'image')}>
          {img
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={img} alt={altOf(s, str(s, 'title'), site.store.name)} className="hero-img" loading="eager" fetchPriority="high" decoding="async" />
            : slides ? <div className="hero-slides" role="group" aria-label={tOf(site).home.pictures} tabIndex={slides.length > 1 ? 0 : undefined}>{slides.map((p, i) => <KitImg key={p.src} pic={p} className="hero-img" eager={i === 0} />)}</div>
            : kit ? <KitImg pic={kit} className="hero-img" eager mobile={mobile} /> : <Art />}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {layer && <img src={layer.src} alt={layer.alt} className="hero-layer" width={1200} height={1600} loading="eager" {...(img || slides || kit ? { fetchPriority: 'low' as const } : {})} decoding="async" {...I(e, 'layer')} />}
        </div>
      </div>
    </section>
  );
}

async function CollectionsSection({ s, site, id, variant }: { s: S; site: Live; id: string; variant: string }) {
  // 2.136: the names in the page's language (lib/i18n/content.ts)
  const list = ((await shared.collections(site.storeId, site.preview)) ?? []).map((c) => localizeCollectionCard(c, site.lang, site.defaultLang));
  const t = tOf(site).home;
  // 2.69: no collections yet — the owner's preview shows where they will be (the kit's pictures, else drawings); a shopper nothing
  if (!list.length) {
    if (!site.preview) return null;
    const pics = kitCollectionPictures(kitOf(site));
    return (
      <section className="band" id={id} aria-labelledby={`${id}-t`}>
        <div className="wrap">
          <h2 id={`${id}-t`} className="band-title" {...F(Boolean(site.edit), 'title')}>{str(s, 'title') || t.collections}</h2>
          {str(s, 'subtitle') && <p className="muted" {...F(Boolean(site.edit), 'subtitle')}>{str(s, 'subtitle')}</p>}
          <ul className={`tiles tiles--${variant || site.theme?.commerce.collectionCard || 'grid'}`} role="list" aria-label={t.place.collectionsList}>
            {(pics.length ? pics : [null, null, null]).map((pic, i) => (
              <li key={pic?.src ?? i}><span className="tile">
                <span className="tile-media">{pic ? <KitImg pic={pic} /> : <Art className="tile-art" />}</span>
                <span className="tile-title muted">{t.place.collection}</span>
              </span></li>
            ))}
          </ul>
        </div>
      </section>
    );
  }
  return (
    <section className="band" id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap">
        <h2 id={`${id}-t`} className="band-title" {...F(Boolean(site.edit), 'title')}>{str(s, 'title') || t.collections}</h2>
        {str(s, 'subtitle') && <p className="muted" {...F(Boolean(site.edit), 'subtitle')}>{str(s, 'subtitle')}</p>}
        <ul className={`tiles tiles--${variant || site.theme?.commerce.collectionCard || 'grid'}`} role="list">
          {list.map((c) => (
            <li key={c.slug}>
              <a href={href(site, `/collections/${encodeURIComponent(c.slug)}`)} className="tile">
                <span className="tile-media">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {c.image_url ? <img src={c.image_url} {...responsive(c.image_url, 'grid')} alt="" loading="lazy" decoding="async" /> : <CollectionArt kit={kitOf(site)} slug={c.slug} />}
                </span>
                <span className="tile-title" {...langAttrs(c.lang)}>{c.title}</span>
                {c.count > 0 && <span className="tile-count">{t.productCount(c.count)}</span>}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/** a collection's tile without a picture of its own: the kit's picture for it, else the drawing */
export function CollectionArt({ kit, slug }: { kit: string | null; slug: string }) {
  const pic = kitCollectionImage(kit, slug);
  return pic ? <KitImg pic={pic} /> : <Art className="tile-art" />;
}

async function ProductsSection({ s, site, id, variant }: { s: S; site: Live; id: string; variant: string }) {
  const collection = str(s, 'collection');
  const limit = typeof s.limit === 'number' ? s.limit : 8;
  const raw = await data.products(site.storeId, { collection: collection || undefined, limit, sort: collection ? undefined : 'newest' }, site.preview);
  const list = raw && localizeList(raw, site.lang, site.defaultLang);
  const t = tOf(site).home;
  const lang = langOf(site.store.lang);
  // no products yet: the owner's preview shows where they will be; a shopper sees nothing
  if (!list?.items.length) {
    if (!site.preview) return null;
    return (
      <section className="band" id={id} aria-labelledby={`${id}-t`}>
        <div className="wrap">
          <h2 id={`${id}-t`} className="band-title" {...F(Boolean(site.edit), 'title')}>{str(s, 'title') || t.products}</h2>
          <PlaceholderGrid count={Math.min(limit, 4)} layout={variant} lang={lang} />
        </div>
      </section>
    );
  }
  const more = collection ? `/collections/${encodeURIComponent(collection)}` : '/collections/all';
  return (
    <section className="band" id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap">
        <div className="band-head">
          <h2 id={`${id}-t`} className="band-title" {...F(Boolean(site.edit), 'title')}>{str(s, 'title') || t.products}</h2>
          {list.total > list.items.length && <a href={href(site, more)} className="more">{str(s, 'buttonLabel') || t.toAllProducts}</a>}
        </div>
        <ProductGrid items={list.items} currency={site.store.currency} layout={variant} lang={lang} prefix={site.prefix} />
      </div>
    </section>
  );
}

function ImageText({ s, site, id, variant }: { s: S; site: Live; id: string; variant: string }) {
  const img = safeImage(s.image);
  const kit = img ? null : kitImage(kitOf(site), 'imageText');
  const e = Boolean(site.edit);
  return (
    <section className={`band band-soft it--${variant || 'split'}`} id={id} aria-labelledby={`${id}-t`}>
      <div className={`wrap split${str(s, 'imageSide') === 'end' ? ' split-end' : ''}`}>
        <div className="split-media" {...I(e, 'image')}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {img ? <img src={img} alt={altOf(s, str(s, 'title'))} loading="lazy" decoding="async" /> : kit ? <KitImg pic={kit} /> : <Art />}
        </div>
        <div className="split-text">
          <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{str(s, 'title')}</h2>
          <div {...F(e, 'text', false)}>{str(s, 'text').split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>
          <Button label={str(s, 'buttonLabel')} href={str(s, 'buttonHref')} site={site} kind="ghost" />
        </div>
      </div>
    </section>
  );
}

function Steps({ s, id, e, variant }: { s: S; id: string; e: boolean; variant: string }) {
  const items = (Array.isArray(s.items) ? s.items : []) as { title: string; text: string }[];
  if (!items.length) return null;
  return (
    <section className="band" id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap">
        <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{str(s, 'title')}</h2>
        <ol className={`steps steps--${variant || 'cards'}`} {...F(e, 'items', false)}>
          {items.map((it, i) => (
            <li key={i} className="step"><span className="step-n" aria-hidden="true">{i + 1}</span><h3>{it.title}</h3>{it.text && <p>{it.text}</p>}</li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Faq({ s, id, e }: { s: S; id: string; e: boolean }) {
  const items = (Array.isArray(s.items) ? s.items : []) as { q: string; a: string }[];
  if (!items.length) return null;
  return (
    <section className="band" id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap narrow">
        <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{str(s, 'title')}</h2>
        <div className="faq" {...F(e, 'items', false)}>
          {items.map((it, i) => <details key={i}><summary>{it.q}</summary><p>{it.a}</p></details>)}
        </div>
      </div>
    </section>
  );
}

/** the store's WhatsApp, phone and email — and (2.102, form 'on') a request form into the business's leads */
function Contact({ s, site, id, variant }: { s: S; site: Live; id: string; variant: string }) {
  const c = site.store.contact;
  const T = tOf(site);
  const wa = whatsappHref(storeWhatsapp(site.store), T.client.wa.siteGreeting(site.store.name));
  const form = s.form === 'on';
  if (!wa && !c.phone && !c.email && !form) return null;
  const light = variant === 'centered';
  return (
    <section className={`band contact--${variant || 'dark'} ${variant === 'centered' ? 'band-soft' : 'band-ink'}`} id="contact" aria-labelledby={`${id}-t`}>
      <div className="wrap narrow center">
        <h2 id={`${id}-t`} className="band-title" {...F(Boolean(site.edit), 'title')}>{str(s, 'title') || T.home.contact}</h2>
        {str(s, 'text') && <p {...F(Boolean(site.edit), 'text')}>{str(s, 'text')}</p>}
        {form && <div className="contact-form"><LeadForm kind="contact" topics={str(s, 'topics')} tone={light ? 'light' : 'dark'} privacy={hasPrivacy(site.store)} /></div>}
        {(wa || c.phone || c.email) && (
          <div className="actions center">
            {wa && <a className={`btn ${light ? (form ? 'btn-ghost' : 'btn-primary') : (form ? 'btn-outline-light' : 'btn-light')}`} href={wa} target="_blank" rel="noopener noreferrer">{T.home.whatsapp}</a>}
            {c.phone && <a className={`btn ${light ? 'btn-ghost' : 'btn-outline-light'}`} href={telHref(c.phone, site.store.country)}><bdi dir={dirOf(c.phone)}>{c.phone}</bdi></a>}
            {c.email && <a className={`btn ${light ? 'btn-ghost' : 'btn-outline-light'}`} href={`mailto:${c.email}`}><bdi>{c.email}</bdi></a>}
          </div>
        )}
        {/* 2.133: the opening hours, when the business set them (settings.business) */}
        <OpeningHours business={site.theme?.business ?? null} id={`${id}-hours`} className="contact-hours" lang={langOf(site.store.lang)} />
      </div>
    </section>
  );
}

function TextSection({ s, id, e }: { s: S; id: string; e: boolean }) {
  if (!str(s, 'title') && !str(s, 'text')) return null;
  return (
    <section className="band" id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap narrow">
        {str(s, 'title') && <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{str(s, 'title')}</h2>}
        <div {...F(e, 'text', false)}>{str(s, 'text').split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div>
      </div>
    </section>
  );
}

/**
 * 2.58: pictures with a caption — before / after, Instagram, a lookbook — and a button. With no picture yet, the owner's
 * preview shows where they will be — with the kit's pictures when it has some (2.62); a shopper sees the title and the button
 * only (or nothing, without a button either): a gallery says "this is us", so a stock picture is never shown to a shopper.
 */
function Gallery({ s, site, id, variant }: { s: S; site: Live; id: string; variant: string }) {
  const items = ((Array.isArray(s.items) ? s.items : []) as S[]).filter((it) => safeImage(it.image));
  const button = str(s, 'buttonLabel') && go(str(s, 'buttonHref'), site) ? str(s, 'buttonLabel') : '';
  if (!items.length && !button && !site.preview) return null;
  const samples = !items.length && site.preview ? kitGallery(kitOf(site)) : [];
  const t = tOf(site).home;
  return (
    <section className="band" id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap">
        <h2 id={`${id}-t`} className="band-title" {...F(Boolean(site.edit), 'title')}>{str(s, 'title')}</h2>
        {str(s, 'text') && <p className="muted" {...F(Boolean(site.edit), 'text')}>{str(s, 'text')}</p>}
        {items.length > 0 ? (
          <ul className={`gallery gallery--${variant || 'grid'}`} role="list" {...F(Boolean(site.edit), 'items', false)}>
            {items.map((it, i) => {
              const caption = str(it, 'caption');
              // 2.129: a picture that leads to a page — the picture and its caption are the link, never a link without words
              const to = str(it, 'href') ? go(str(it, 'href'), site) : null;
              // eslint-disable-next-line @next/next/no-img-element
              const img = <img src={safeImage(it.image)!} {...responsive(safeImage(it.image), 'grid')} alt={to && caption ? str(it, 'alt') && str(it, 'alt') !== caption ? str(it, 'alt') : '' : to ? altOf(it, caption, str(s, 'title'), t.picture) : str(it, 'alt') || caption || ''} loading="lazy" decoding="async" />;
              const words = caption && <span className="gallery-caption">{caption}</span>;
              return (
                <li key={i} className="gallery-item">
                  {to ? <a className="gallery-link" href={to} {...(/^https:\/\//.test(to) ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{img}{words}</a> : <>{img}{words}</>}
                </li>
              );
            })}
          </ul>
        ) : samples.length ? (
          <ul className={`gallery gallery--${variant || 'grid'}`} role="list" aria-label={t.place.galleryList} {...F(Boolean(site.edit), 'items', false)}>
            {samples.map((pic) => <li key={pic.src} className="gallery-item"><KitImg pic={pic} /><span className="gallery-caption muted">{t.place.yourPicture}</span></li>)}
          </ul>
        ) : site.preview ? (
          <ul className={`gallery gallery--${variant || 'grid'}`} role="list" aria-label={t.place.galleryList} {...F(Boolean(site.edit), 'items', false)}>
            {[0, 1, 2, 3].map((i) => <li key={i} className="gallery-item gallery-empty"><Art /><span className="gallery-caption muted">{t.place.picture}</span></li>)}
          </ul>
        ) : null}
        {button && <div className="actions"><Button label={button} href={str(s, 'buttonHref')} site={site} kind="ghost" /></div>}
      </div>
    </section>
  );
}

/**
 * 2.67: a free section — up to 4 columns (a width of 12 each; on a phone they stack), each with its blocks: a heading, a
 * paragraph, a button, a picture, a tag, a space. Every value was checked by cleanColumns (theme.ts). A block without
 * content is left out for shoppers; the owner's preview shows where a picture will be.
 */
function BlockView({ b, site }: { b: Block; site: Live }) {
  const e = Boolean(site.edit);
  const t = b.settings;
  const mark = editBlock(e, b.id);
  switch (b.type) {
    case 'heading': return t.text ? <h2 className={`blk blk-h blk-h-${t.size}`} {...mark}>{t.text}</h2> : null;
    case 'paragraph': return t.text ? <div className="blk blk-p" {...mark}>{t.text.split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}</div> : null;
    case 'button': {
      const btn = <Button label={t.label} href={t.href} site={site} kind={t.style === 'ghost' ? 'ghost' : 'primary'} />;
      return t.label && go(t.href, site) ? <div className="blk blk-btn" {...mark}>{btn}</div> : null;
    }
    case 'image': {
      const src = safeImage(t.image);
      // eslint-disable-next-line @next/next/no-img-element
      if (src) return <div className="blk blk-img" {...mark}><img src={src} alt={t.alt} loading="lazy" decoding="async" /></div>;
      // the owner's preview: where a picture will be — the kit's (as an image beside words), else the drawing
      if (!site.preview) return null;
      const kit = kitImage(kitOf(site), 'imageText');
      return <div className="blk blk-img blk-img-empty" {...mark}>{kit ? <KitImg pic={kit} /> : <Art />}<span className="muted">{tOf(site).home.place.picture}</span></div>;
    }
    case 'badge': return t.text ? <div className="blk blk-badge" {...mark}><span className="blk-tag">{t.text}</span></div> : null;
    case 'spacer': return <div className={`blk blk-space blk-space-${t.size}`} aria-hidden="true" {...mark} />;
  }
}

function Custom({ columns, site, id }: { columns: Column[]; site: Live; id: string }) {
  const e = Boolean(site.edit);
  if (!columns.length && !site.preview) return null;
  return (
    <section className="band blk-section" id={id}>
      <div className="wrap blk-grid">
        {columns.map((c) => (
          <div key={c.id} className={['blk-col', ...columnClasses(c), ...(c.blocks.length ? [] : ['blk-col-empty'])].join(' ')} {...editColumn(e, c.id)}>
            {c.blocks.map((b) => <BlockView key={b.id} b={b} site={site} />)}
          </div>
        ))}
      </div>
    </section>
  );
}

/**
 * 2.101: cards with a picture each — "tiles" (categories: the picture with the name on it, the whole card a link), "features"
 * (finishes: a picture, a title and a line), "steps" (the same, numbered) and "banners" (a wide picture with a button). The
 * business's picture, else the kit's (pic), else the drawing. A card's link to a section of this page carries its title
 * (data-cat), so a category card opens the catalog (Showcase) on that category.
 */
function CardsSection({ s, site, id, variant }: { s: S; site: Live; id: string; variant: string }) {
  const v = variant || 'tiles';
  const e = Boolean(site.edit);
  const cards = ((Array.isArray(s.items) ? s.items : []) as S[]).map((r) => {
    const own = safeImage(r.image);
    const href = str(r, 'href') ? go(str(r, 'href'), site) : null;
    return {
      title: str(r, 'title'), text: str(r, 'text'), label: str(r, 'label'), href, own, alt: altOf(r, str(r, 'title')),
      kit: own ? null : kitPicture(kitOf(site), str(r, 'pic')),
      inPage: Boolean(href && /^\/?#/.test(href)), ext: Boolean(href && /^https:\/\//.test(href)),
    };
  }).filter((c) => c.title || c.text || c.own || c.kit);
  if (!cards.length) return null;
  const List = v === 'steps' ? 'ol' : 'ul';
  return (
    <section className={`band cards-band cards-band--${v}`} id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap">
        <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{str(s, 'title')}</h2>
        {str(s, 'subtitle') && <p className="muted band-sub" {...F(e, 'subtitle')}>{str(s, 'subtitle')}</p>}
        <List className={`cards cards--${v}`} role="list" {...F(e, 'items', false)}>
          {cards.map((c, i) => {
            const link = c.href ? { href: c.href, ...(c.inPage ? { 'data-cat': c.title } : {}), ...(c.ext ? { target: '_blank', rel: 'noopener noreferrer' } : {}) } : null;
            const media = (
              <div className="card3-media">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {c.own ? <img src={c.own} {...responsive(c.own, 'grid')} alt={c.alt} loading="lazy" decoding="async" /> : c.kit ? <KitImg pic={c.kit} /> : <Art className="tile-art" />}
                {v === 'steps' && <span className="card3-n" aria-hidden="true">{i + 1}</span>}
              </div>
            );
            const body = (
              <>
                {c.title && <h3 className="card3-title">{c.title}</h3>}
                {c.text && <p className="card3-text">{c.text}</p>}
              </>
            );
            // a category: the whole card is the link; anything else: its words, and the link as a button under them
            if (v === 'tiles' && link) {
              return <li key={i} className="card3 fcard"><a className="card3-link" {...link}>{media}<div className="card3-body">{body}{c.label && <span className="card3-cta">{c.label}</span>}</div></a></li>;
            }
            return (
              <li key={i} className="card3 fcard">
                {media}
                <div className="card3-body">
                  {body}
                  {link && (c.label || v === 'banners') && <a className={v === 'banners' ? 'btn btn-primary card3-btn' : 'more card3-more'} {...link}>{c.label || tOf(site).home.details}</a>}
                </div>
              </li>
            );
          })}
        </List>
      </div>
    </section>
  );
}

/** 2.101: a catalog of models (lib/showcase.ts) — the filters, the pages and the quote buttons are components/Showcase.tsx */
function ShowcaseSection({ s, site, id }: { s: S; site: Live; id: string }) {
  const items = showcaseItems(s.items, kitOf(site));
  const e = Boolean(site.edit);
  // no models: the owner's preview shows where they will be; a shopper sees nothing
  if (!items.length && !site.preview) return null;
  const c = site.store.contact;
  return (
    <section className="band sc-band" id={id} aria-labelledby={`${id}-t`}>
      <div className="wrap">
        <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{str(s, 'title') || tOf(site).home.catalog}</h2>
        {str(s, 'subtitle') && <p className="muted band-sub" {...F(e, 'subtitle')}>{str(s, 'subtitle')}</p>}
        {items.length ? (
          <div {...F(e, 'items', false)}>
            <Showcase id={id} items={items} store={site.store.name} whatsapp={storeWhatsapp(site.store)} contact={Boolean(c.phone || c.email)} buttonLabel={str(s, 'buttonLabel')} />
          </div>
        ) : <PlaceholderGrid count={4} label={tOf(site).home.place.model} lang={langOf(site.store.lang)} />}
      </div>
    </section>
  );
}

/**
 * 2.132: before / after — comparisons with a slider (components/BeforeAfter.tsx), up to 6, each with its caption. Only a
 * comparison with both pictures shows; with none, the owner's preview shows where they will be, a shopper sees nothing.
 */
function BeforeAfterSection({ s, site, id }: { s: S; site: Live; id: string }) {
  const items = beforeAfterItems(s.items);
  const e = Boolean(site.edit);
  if (!items.length && !site.preview) return null;
  const title = str(s, 'title');
  const t = tOf(site).home;
  return (
    <section className="band ba-band" id={id} {...(title ? { 'aria-labelledby': `${id}-t` } : { 'aria-label': t.beforeAfter })}>
      <div className="wrap">
        {title && <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{title}</h2>}
        {str(s, 'text') && <p className="muted band-sub" {...F(e, 'text')}>{str(s, 'text')}</p>}
        {items.length ? (
          <ul className={`ba-list${items.length === 1 ? ' ba-list--one' : ''}`} role="list" {...F(e, 'items', false)}>
            {items.map((it, i) => (
              <li key={i} className="ba-item">
                <figure className="ba-figure">
                  <BeforeAfterSlider before={it.before} after={it.after} alt={it.alt || title} />
                  {it.caption && <figcaption className="ba-caption">{it.caption}</figcaption>}
                </figure>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="ba-list" role="list" aria-label={t.place.compareList} {...F(e, 'items', false)}>
            {[0, 1].map((i) => <li key={i} className="ba-item ba-empty"><Art /><span className="muted">{t.place.compare}</span></li>)}
          </ul>
        )}
      </div>
    </section>
  );
}

/** 2.132: a trust bar — a number and its words, or a logo — a row on a computer, two columns on a phone */
function TrustSection({ s, site, id }: { s: S; site: Live; id: string }) {
  const items = trustItems(s.items);
  const e = Boolean(site.edit);
  if (!items.length && !site.preview) return null;
  const title = str(s, 'title');
  return (
    <section className="band trust-band" id={id} {...(title ? { 'aria-labelledby': `${id}-t` } : {})}>
      <div className="wrap">
        {title && <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{title}</h2>}
        {items.length ? (
          <ul className="trust" role="list" {...F(e, 'items', false)}>
            {items.map((it, i) => (
              <li key={i} className={`trust-item${it.image ? ' trust-item--logo' : ''}`}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {it.image && <img className="trust-logo" src={it.image} {...responsive(it.image, 'small')} alt={it.alt} loading="lazy" decoding="async" />}
                {it.value && <span className="trust-value">{it.value}</span>}
                {it.label && <span className="trust-label">{it.label}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <ul className="trust" role="list" aria-label={tOf(site).home.place.trustList} {...F(e, 'items', false)}>
            {tOf(site).home.place.trust.map((w) => <li key={w} className="trust-item"><span className="trust-value" aria-hidden="true">—</span><span className="trust-label muted">{w}</span></li>)}
          </ul>
        )}
      </div>
    </section>
  );
}

/** 2.132: the stars of a testimonial — drawn, and said in words ("דירוג: 4 מתוך 5") */
function Stars({ n, label }: { n: number; label: string }) {
  return (
    <p className="tm-stars">
      <span aria-hidden="true">{'★'.repeat(n)}<span className="tm-stars-off">{'★'.repeat(5 - n)}</span></span>
      <span className="sr-only">{label}</span>
    </p>
  );
}

/**
 * 2.132: testimonials — the customer's words, name and a detail, stars and a picture when there are. A row that scrolls (snapping
 * to each one) on a phone, a grid on a computer; the row is a named region the keyboard can scroll (like a product's pictures).
 */
function TestimonialsSection({ s, site, id }: { s: S; site: Live; id: string }) {
  const items = testimonialItems(s.items);
  const e = Boolean(site.edit);
  if (!items.length && !site.preview) return null;
  const title = str(s, 'title');
  const t = tOf(site).home;
  return (
    <section className="band tm-band" id={id} {...(title ? { 'aria-labelledby': `${id}-t` } : { 'aria-label': t.testimonials })}>
      <div className="wrap">
        {title && <h2 id={`${id}-t`} className="band-title" {...F(e, 'title')}>{title}</h2>}
        {items.length ? (
          <div className="tm-scroll" role="region" aria-label={t.testimonialList} tabIndex={0} {...F(e, 'items', false)}>
            <ul className="tm-list" role="list">
              {items.map((it, i) => (
                <li key={i} className="tm-item">
                  <figure className="tm-card">
                    {it.rating && <Stars n={it.rating} label={t.rating(it.rating)} />}
                    <blockquote className="tm-quote">{it.quote.split(/\n{2,}/).map((p, j) => <p key={j}>{p}</p>)}</blockquote>
                    {(it.name || it.detail || it.image) && (
                      <figcaption className="tm-who">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {it.image && <img className="tm-img" src={it.image} {...responsive(it.image, 'small')} alt={it.alt} loading="lazy" decoding="async" />}
                        <span className="tm-names">
                          {it.name && <span className="tm-name">{it.name}</span>}
                          {it.detail && <span className="tm-detail">{it.detail}</span>}
                        </span>
                      </figcaption>
                    )}
                  </figure>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <ul className="tm-list tm-list--empty" role="list" aria-label={t.place.testimonialList} {...F(e, 'items', false)}>
            {[0, 1, 2].map((i) => <li key={i} className="tm-item"><div className="tm-card"><p className="muted">{t.place.testimonial}</p></div></li>)}
          </ul>
        )}
      </div>
    </section>
  );
}

/** one section of the template, by its type */
export function SectionView({ section, site, first }: { section: Section; site: Live; first: boolean }) {
  const { settings: s, id } = section;
  const variant = section.variant ?? '';
  switch (section.type) {
    case 'hero': return <Hero s={s} site={site} first={first} variant={variant} />;
    case 'collections': return <CollectionsSection s={s} site={site} id={id} variant={variant} />;
    case 'products': return <ProductsSection s={s} site={site} id={id} variant={variant} />;
    case 'imageText': return <ImageText s={s} site={site} id={id} variant={variant} />;
    case 'steps': return <Steps s={s} id={id} e={Boolean(site.edit)} variant={variant} />;
    case 'faq': return <Faq s={s} id={id} e={Boolean(site.edit)} />;
    case 'contact': return <Contact s={s} site={site} id={id} variant={variant} />;
    case 'text': return <TextSection s={s} id={id} e={Boolean(site.edit)} />;
    case 'gallery': return <Gallery s={s} site={site} id={id} variant={variant} />;
    // the newsletter collects e-mail addresses only with consent to marketing — that is stage 5; until then it shows nothing
    case 'newsletter': return null;
    case 'custom': return <Custom columns={section.columns ?? []} site={site} id={id} />;
    case 'cards': return <CardsSection s={s} site={site} id={id} variant={variant} />;
    case 'showcase': return <ShowcaseSection s={s} site={site} id={id} />;
    case 'beforeAfter': return <BeforeAfterSection s={s} site={site} id={id} />;
    case 'trust': return <TrustSection s={s} site={site} id={id} />;
    case 'testimonials': return <TestimonialsSection s={s} site={site} id={id} />;
    default: return null;
  }
}

