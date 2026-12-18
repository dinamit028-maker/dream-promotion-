import { cache } from 'react';
import { editLink } from '@/lib/edit';
import type { Metadata } from 'next';
import { RichText, richCtx } from '@/components/RichText';
import { shared } from '@/lib/shared-cache';
import { excerpt } from '@/lib/format';
import { headers } from 'next/headers';
import { JsonLd } from '@/components/ui';
import { breadcrumbsJsonLd, og, pageTitle } from '@/lib/seo';
import { fillTokens } from '@/lib/content';
import { decodeSlug, getSite, hostOf, liveSite, movedOr404 } from '@/lib/site';
import { isFullStore } from '@/lib/types';
import { alternatesFor, href } from '@/lib/i18n/paths';
import { localizePage, pageLangs } from '@/lib/i18n/content';
import { langAttrs } from '@/lib/i18n/langs';
import { getT } from '@/lib/i18n/t';

type Props = { params: Promise<{ host: string; slug: string }> };
const page = cache((store: string, slug: string, preview: boolean) => shared.page(store, 'page', slug, preview));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { host, slug } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live || !isFullStore(site.store)) return {};
  const raw = await page(site.storeId, decodeSlug(slug), site.preview);
  if (!raw) return {};
  // 2.136: the page in the page's language — published there (sf_page), else the store's own text, not indexed here
  const { page: g, translated } = localizePage(raw, site.lang, site.defaultLang);
  const langs = pageLangs(raw, site.defaultLang);
  const path = `/pages/${encodeURIComponent(g.slug)}`;
  const description = g.seo_description || excerpt(fillTokens(g.body, site.store)) || undefined;
  const title = g.seo_title || g.title;
  return { title: pageTitle(title, site.store.name), description, alternates: alternatesFor(site, path, langs), openGraph: og(site, { url: path, title, description, langs }),
    ...(translated ? {} : { robots: { index: false, follow: true } }) };
}

export default async function ContentPage({ params }: Props) {
  const { host, slug } = await params;
  const site = await liveSite(host);
  const s = decodeSlug(slug);
  const raw = await page(site.storeId, s, site.preview);
  if (!raw) return movedOr404(site, `/pages/${s}`);
  const { page: g, translated } = localizePage(raw, site.lang, site.defaultLang);
  const own = translated ? undefined : site.defaultLang;
  const T = getT(site.lang).shell.lang;
  const body = fillTokens(g.body, site.store);
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  // 2.141: the page's place in the site for search engines (Home › the page) — only where it is indexed (in its language)
  const crumbs = translated && <JsonLd data={breadcrumbsJsonLd(site.origin, [{ name: getT(site.lang).catalog.home, path: href(site, '/') }, { name: g.title, path: href(site, `/pages/${encodeURIComponent(g.slug ?? s)}`) }])} nonce={nonce} />;
  const content = (
    <>
      <header className="page-head"><h1 className="page-title">{g.title}</h1></header>
      {/* the business's details as tokens ({email}, {phone}…) — from the settings (lib/content.ts); 2.129: pictures, cards
          and the contact form (lib/rich-text.ts) */}
      <RichText text={body} rich title={g.title} ctx={await richCtx(site, body, { pictures: true })} />
    </>
  );
  return (
    <div className="wrap content-page" {...editLink(Boolean(site.edit), `page:page:${g.slug ?? s}`)}>
      {/* 2.136: no translation in the page's language — a short note, and the store's own text with its lang / dir */}
      {crumbs}
      {own ? <><p className="note lang-note">{T.notTranslated(T.names[site.defaultLang])}</p><div className="lang-fallback" {...langAttrs(own)}>{content}</div></> : content}
    </div>
  );
}
