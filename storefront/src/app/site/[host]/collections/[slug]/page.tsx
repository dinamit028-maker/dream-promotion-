import { cache } from 'react';
import { editLink } from '@/lib/edit';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { CollectionNav, Filters, Results } from '@/components/listing';
import { shared } from '@/lib/shared-cache';
import { JsonLd } from '@/components/ui';
import { data } from '@/lib/data';
import { excerpt } from '@/lib/format';
import { PAGE_SIZE, pageHref, parseQuery } from '@/lib/query';
import { breadcrumbsJsonLd, og, pageTitle } from '@/lib/seo';
import { decodeSlug, getSite, hostOf, liveSite, movedOr404 } from '@/lib/site';
import { isFullStore, type ProductQuery, type Sort } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langAttrs, langOf } from '@/lib/i18n/langs';
import { alternatesFor, href, withPage } from '@/lib/i18n/paths';
import { glossOf, listLangs, localizeCollectionCard, localizeList } from '@/lib/i18n/content';

type SP = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ host: string; slug: string }>; searchParams: Promise<SP> };
const list = cache((store: string, q: string, preview: boolean) => data.products(store, JSON.parse(q) as ProductQuery, preview));

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const { host, slug } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live || !isFullStore(site.store)) return {};
  const s = decodeSlug(slug);
  const sp = await searchParams;
  const { page, ...q } = parseQuery(sp);
  // 2.141.1: ?page=N alone is a page of its own (indexed, its own canonical and hreflang); a filter, a sort or a search is never indexed
  const filtered = Object.keys(sp).some((k) => k !== 'page');
  const path = `/collections/${encodeURIComponent(s)}`;
  const t = getT(site.store.lang).catalog;
  const paged = (title: string) => (page > 1 ? `${title} – ${t.pageN(page)}` : title);
  const pagedDesc = (d: string | undefined) => (d && page > 1 ? `${t.pageN(page)} · ${d}` : d);
  // the same call the page makes (cached), so the count is known here too
  const raw = await list(site.storeId, JSON.stringify({ ...q, collection: s }), site.preview);
  // 2.141.1: a page past the last one (?page=9 of 2) is empty — never indexed
  const beyond = page > 1 && Boolean(raw) && page > Math.ceil(raw!.total / PAGE_SIZE);
  const narrowed = filtered || beyond ? { robots: { index: false, follow: true } } : {};
  // 2.136: "all the products" is in every language of the site
  if (s === 'all') {
    const title = paged(t.allProducts);
    // 2.141.1: its own description (it had the home page's — two pages, the same words)
    const description = pagedDesc(t.allProductsDesc(site.store.name));
    return { title, description, alternates: withPage(alternatesFor(site, path), page), openGraph: og(site, { url: pageHref(path, {}, page), title, description }), ...narrowed };
  }
  if (!raw?.collection) return {};
  const l = localizeList(raw, site.lang, site.defaultLang);
  const c = l.collection!;
  const langs = listLangs(raw, site.defaultLang);
  const translated = !l.lang;
  // the store's name taken off first, then "– page N" (else "X | Store – page 2" keeps the name and the layout adds it again)
  const base = pageTitle(c.seo_title || c.title, site.store.name);
  const title = typeof base === 'string' ? paged(base) : page > 1 ? paged(base.absolute) : base;
  const description = pagedDesc(c.seo_description || excerpt(c.description) || undefined);
  return {
    title,
    description,
    alternates: withPage(alternatesFor(site, path, langs), page),
    openGraph: og(site, { url: pageHref(path, {}, page), title: typeof title === 'string' ? title : title.absolute, description, image: c.image_url || null, langs }),
    ...(filtered || beyond || !translated ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function CollectionPage({ params, searchParams }: Props) {
  const { host, slug } = await params;
  const site = await liveSite(host);
  const s = decodeSlug(slug);
  const sp = await searchParams;
  const { page, ...q } = parseQuery(sp);
  // 2.142: the store's categories with the products (at once) — a failure only hides the row
  const [raw, cards] = await Promise.all([
    list(site.storeId, JSON.stringify({ ...q, collection: s }), site.preview),
    shared.collections(site.storeId, site.preview).catch(() => null),
  ]);
  if (!raw) return movedOr404(site, `/collections/${s}`);
  const cats = (cards ?? []).filter((c) => c.count > 0 && c.slug !== 'all').map((c) => localizeCollectionCard(c, site.lang, site.defaultLang));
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
      <CollectionNav items={cats} current={s} hrefOf={(p) => href(site, p)} lang={lang} />
      <Filters list={l} query={q} sp={sp} path={href(site, path)} sorts={sorts} lang={lang} gloss={glossOf(site.store, site.lang, site.defaultLang)} />
      <Results list={l} currency={site.store.currency} page={page} path={href(site, path)} sp={sp} lang={lang} prefix={site.prefix} />
    </div>
  );
}
