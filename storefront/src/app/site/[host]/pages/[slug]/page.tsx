import { cache } from 'react';
import { editLink } from '@/lib/edit';
import type { Metadata } from 'next';
import { RichText, richCtx } from '@/components/RichText';
import { shared } from '@/lib/shared-cache';
import { excerpt } from '@/lib/format';
import { og, pageTitle } from '@/lib/seo';
import { fillTokens } from '@/lib/content';
import { decodeSlug, getSite, hostOf, liveSite, movedOr404 } from '@/lib/site';
import { isFullStore } from '@/lib/types';

type Props = { params: Promise<{ host: string; slug: string }> };
const page = cache((store: string, slug: string, preview: boolean) => shared.page(store, 'page', slug, preview));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { host, slug } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live || !isFullStore(site.store)) return {};
  const g = await page(site.storeId, decodeSlug(slug), site.preview);
  if (!g) return {};
  const path = `/pages/${encodeURIComponent(g.slug)}`;
  const description = g.seo_description || excerpt(fillTokens(g.body, site.store)) || undefined;
  const title = g.seo_title || g.title;
  return { title: pageTitle(title, site.store.name), description, alternates: { canonical: path }, openGraph: og(site, { url: path, title, description }) };
}

export default async function ContentPage({ params }: Props) {
  const { host, slug } = await params;
  const site = await liveSite(host);
  const s = decodeSlug(slug);
  const g = await page(site.storeId, s, site.preview);
  if (!g) return movedOr404(site, `/pages/${s}`);
  const body = fillTokens(g.body, site.store);
  return (
    <div className="wrap content-page" {...editLink(Boolean(site.edit), `page:page:${g.slug ?? s}`)}>
      <header className="page-head"><h1 className="page-title">{g.title}</h1></header>
      {/* the business's details as tokens ({email}, {phone}…) — from the settings (lib/content.ts); 2.129: pictures, cards
          and the contact form (lib/rich-text.ts) */}
      <RichText text={body} rich title={g.title} ctx={await richCtx(site, body)} />
    </div>
  );
}
