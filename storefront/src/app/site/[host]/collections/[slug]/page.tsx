import { cache } from 'react';
import { editLink } from '@/lib/edit';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { Filters, Results } from '@/components/listing';
import { JsonLd } from '@/components/ui';
import { data } from '@/lib/data';
import { excerpt } from '@/lib/format';
import { parseQuery } from '@/lib/query';
import { breadcrumbsJsonLd, og, pageTitle } from '@/lib/seo';
import { decodeSlug, getSite, hostOf, liveSite, movedOr404 } from '@/lib/site';
import { isFullStore, type ProductQuery, type Sort } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langAttrs, langOf } from '@/lib/i18n/langs';
import { alternatesFor, href } from '@/lib/i18n/paths';
import { glossOf, listLangs, localizeList } from '@/lib/i18n/content';

type SP = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ host: string; slug: string }>; searchParams: Promise<SP> };
const list = cache((store: string, q: string, preview: boolean) => data.products(store, JSON.parse(q) as ProductQuery, preview));

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { host, slug } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live || !isFullStore(site.store)) return {};
  const s = decodeSlug(slug);
  const sp = await searchParams;
  const filtered = Object.keys(sp).length > 0;
  const path = `/collections/${encodeURIComponent(s)}`;
  // a filtered list or a further page is never indexed; anything else keeps the layout's robots (a preview: noindex)
  const narrowed = filtered ? { robots: { index: false, follow: true } } : {};
  const all = getT(site.store.lang).catalog.allProducts;
  // 2.136: "all the products" is in every language of the site
  if (s === 'all') return { title: all, alternates: alternatesFor(site, path), openGraph: og(site, { url: path, title: all }), ...narrowed };
  const { page, ...q } = parseQuery(sp);
  const raw = await list(site.storeId, JSON.stringify({ ...q, collection: s }), site.preview);
  if (!raw?.collection) return {};
  const l = localizeList(raw, site.lang, site.defaultLang);
  const c = l.collection!;
  const langs = listLangs(raw, site.defaultLang);
  const translated = !l.lang;
  return {
    title: pageTitle(c.seo_title || c.title, site.store.name),
    description: c.seo_description || excerpt(c.description) || undefined,
    alternates: alternatesFor(site, path, langs),
    openGraph: og(site, { url: path, title: c.seo_title || c.title, description: c.seo_description || excerpt(c.description), image: c.image_url || null, langs }),
    ...(filtered || page > 1 || !translated ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function CollectionPage({ params, searchParams }: Props) {
  const { host, slug } = await params;
  const site = await liveSite(host);
  const s = decodeSlug(slug);
  const sp = await searchParams;
  const { page, ...q } = parseQuery(sp);
  const raw = await list(site.storeId, JSON.stringify({ ...q, collection: s }), site.preview);
  if (!raw) return movedOr404(site, `/collections/${s}`);
  // 2.136: its name, description and cards in the page's language (l.lang — the collection has no translation here)
  const l = localizeList(raw, site.lang, site.defaultLang);
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const path = `/collections/${encodeURIComponent(s)}`;
  const lang = langOf(site.store.lang);
  const t = getT(lang).catalog;
  const title = l.collection?.title ?? t.allProducts;
  const sorts: Sort[] = l.collection ? ['manual', 'newest', 'price_asc', 'price_desc', 'name'] : ['newest', 'price_asc', 'price_desc', 'name'];
  return (
    <div className="wrap" {...editLink(Boolean(site.edit) && Boolean(l.collection), `collection:${s}`)}>
      <JsonLd data={breadcrumbsJsonLd(site.origin, [{ name: t.home, path: href(site, '/') }, { name: title, path: href(site, path) }])} nonce={nonce} />
      <nav className="crumbs" aria-label={t.breadcrumbs}><ol><li><a href={href(site, '/')}>{t.home}</a></li><li><span aria-current="page" {...langAttrs(l.lang)}>{title}</span></li></ol></nav>
      <header className="page-head">
        {l.lang && <p className="note lang-note">{getT(lang).shell.lang.notTranslated(getT(lang).shell.lang.names[site.defaultLang])}</p>}
        <h1 className="page-title" {...langAttrs(l.lang)}>{title}</h1>
        {l.collection?.description && <p className="muted" {...langAttrs(l.lang)}>{l.collection.description}</p>}
      </header>
      <Filters list={l} query={q} sp={sp} path={href(site, path)} sorts={sorts} lang={lang} gloss={glossOf(site.store, site.lang, site.defaultLang)} />
      <Results list={l} currency={site.store.currency} page={page} path={href(site, path)} sp={sp} lang={lang} prefix={site.prefix} />
    </div>
  );
}
