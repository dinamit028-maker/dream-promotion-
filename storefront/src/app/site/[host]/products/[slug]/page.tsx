import { cache } from 'react';
import { WishButton } from '@/components/WishButton';
import { editLink } from '@/lib/edit';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { QuoteBuy } from '@/components/QuoteBuy';
import { TrackView } from '@/components/TrackView';
import { hasPrivacy } from '@/lib/links';
import { VariantPicker } from '@/components/VariantPicker';
import { JsonLd, Picture, ProductGrid } from '@/components/ui';
import { RichText, richCtx } from '@/components/RichText';
import { data } from '@/lib/data';
import { excerpt } from '@/lib/format';
import { breadcrumbsJsonLd, og, pageTitle, productJsonLd } from '@/lib/seo';
import { decodeSlug, getSite, hostOf, liveSite, movedOr404 } from '@/lib/site';
import { isFullStore } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langAttrs, langOf } from '@/lib/i18n/langs';
import { alternatesFor, href } from '@/lib/i18n/paths';
import { glossOf, localizeProduct, productLangs } from '@/lib/i18n/content';
import type { Site } from '@/lib/site';
import type { Product } from '@/lib/types';

type Props = { params: Promise<{ host: string; slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const product = cache((store: string, slug: string, preview: boolean) => data.product(store, slug, preview));
/** 2.136: the product in the page's language (its name, description, SEO; option words through the glossary) */
const localized = (site: Site, raw: Product) => localizeProduct(raw, site.lang, site.defaultLang, glossOf(site.store, site.lang, site.defaultLang));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { host, slug } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live || !isFullStore(site.store)) return {};
  const raw = await product(site.storeId, decodeSlug(slug), site.preview);
  if (!raw) return {};
  const { product: p, translated } = localized(site, raw);
  const langs = productLangs(raw, site.defaultLang);
  const path = `/products/${encodeURIComponent(p.slug)}`;
  const description = p.seo_description || excerpt(p.description) || undefined;
  const image = p.images[0] ? (p.images[0].sizes?.['1600'] || p.images[0].sizes?.['800'] || p.images[0].url) : undefined;
  return {
    title: pageTitle(p.seo_title || p.name, site.store.name),
    description,
    // 2.136: the languages it is translated into; a page with no translation in its language — the store's own language's
    // address is the canonical one, and this one is not indexed (its links are followed)
    alternates: alternatesFor(site, path, langs),
    openGraph: og(site, { url: path, title: p.seo_title || p.name, description, image, langs }),
    ...(translated ? {} : { robots: { index: false, follow: true } }),
  };
}

export default async function ProductPage({ params, searchParams }: Props) {
  const { host, slug } = await params;
  const site = await liveSite(host);
  const s = decodeSlug(slug);
  // 2.141.3: the store's delivery terms for the offer's shipping details — read at the same time, never in a preview; a failure → none
  const [raw, shipping] = await Promise.all([
    product(site.storeId, s, site.preview),
    site.preview ? null : data.shipping(site.storeId).catch(() => null),
  ]);
  if (!raw) return movedOr404(site, `/products/${s}`);
  const { product: p, translated, descLang } = localized(site, raw);
  const T = getT(site.lang).shell.lang;
  const own = translated ? undefined : site.defaultLang;
  const sp = await searchParams;
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const path = `/products/${encodeURIComponent(p.slug)}`;
  const lang = langOf(site.store.lang);
  const t = getT(lang).catalog;
  // 2.136: the breadcrumbs in the page's language
  const crumbs = [{ name: t.home, path: href(site, '/') }, ...(p.collection ? [{ name: p.collection.title, path: href(site, `/collections/${encodeURIComponent(p.collection.slug)}`) }] : []), { name: p.name, path: href(site, path) }];
  const pageUrl = `${site.origin}${translated ? href(site, path) : path}`;
  const whatsapp = { number: site.theme.product.whatsapp ? site.store.contact.whatsapp : '', country: site.store.country };
  const details = [
    ...p.fields.map((f) => ({ label: f.label, value: f.value })),
    ...(p.manufacturer ? [{ label: t.manufacturer, value: p.manufacturer }] : []),
    ...(p.country_of_origin ? [{ label: t.origin, value: p.country_of_origin }] : []),
  ];
  return (
    <div className="wrap">
      <JsonLd data={productJsonLd(site, p, translated ? site.lang : site.defaultLang, shipping)} nonce={nonce} />
      <JsonLd data={breadcrumbsJsonLd(site.origin, crumbs)} nonce={nonce} />
      {!site.preview && <TrackView item={p.id} />}
      <nav className="crumbs" aria-label={t.breadcrumbs}>
        <ol>{crumbs.map((c, i) => <li key={c.path}>{i < crumbs.length - 1 ? <a href={c.path}>{c.name}</a> : <span aria-current="page">{c.name}</span>}</li>)}</ol>
      </nav>
      <article className="product" {...editLink(Boolean(site.edit), `product:${p.slug}`)}>
        {/* 2.104: more than one picture scrolls sideways on a phone — a labelled region the keyboard reaches (axe: scrollable-region-focusable) */}
        <div className="gallery" {...(p.images.length > 1 ? { role: 'region', 'aria-label': t.productImages, tabIndex: 0 } : {})}>
          {p.images.length ? p.images.map((img, i) => (
            <figure key={img.id ?? img.url} id={img.id ? `img-${img.id}` : undefined}>
              <Picture pic={img} alt={img.alt || (i === 0 ? p.name : t.imageN(p.name, i + 1))} sizes="(min-width: 900px) 55vw, 88vw" eager={i === 0} />
            </figure>
          )) : <div className="gallery-empty" aria-hidden="true" />}
        </div>
        <div className="product-info">
          {own && <p className="note lang-note">{T.notTranslated(T.names[site.defaultLang])}</p>}
          <h1 className="product-title" {...langAttrs(own)}>{p.name}</h1>
          {p.quote
            ? <QuoteBuy product={p} quote={p.quote} currency={site.store.currency} whatsapp={whatsapp} pageUrl={pageUrl} privacy={hasPrivacy(site.store)} />
            : <VariantPicker product={p} currency={site.store.currency} whatsapp={whatsapp} pageUrl={pageUrl}
                initialVariant={typeof sp.variant === 'string' ? sp.variant : undefined} />}
          {!p.quote && <WishButton store={site.storeId} item={{ slug: p.slug, name: p.name, image: p.images[0] ? (p.images[0].sizes?.['400'] || p.images[0].url) : '' }} />}
          {details.length > 0 && (
            <dl className="facts">{details.map((d) => <div key={d.label}><dt>{d.label}</dt><dd>{d.value}</dd></div>)}</dl>
          )}
          {p.description && (descLang !== site.lang
            ? <div {...langAttrs(descLang)}><RichText text={p.description} ctx={await richCtx(site, p.description)} /></div>
            : <RichText text={p.description} ctx={await richCtx(site, p.description)} />)}
        </div>
      </article>
      {site.theme.product.related && p.related.length > 0 && (
        <section className="band related" aria-labelledby="related-t">
          <h2 id="related-t" className="band-title">{t.related}</h2>
          <ProductGrid items={p.related} currency={site.store.currency} lang={lang} prefix={site.prefix} />
        </section>
      )}
    </div>
  );
}
