import type { Metadata } from 'next';
import { CollectionArt } from '@/components/sections';
import { Art } from '@/components/ui';
import { shared } from '@/lib/shared-cache';
import { getSite, hostOf, liveSite } from '@/lib/site';
import { alternatesFor, href } from '@/lib/i18n/paths';
import { localizeCollectionCard } from '@/lib/i18n/content';
import { langAttrs } from '@/lib/i18n/langs';
import { getT } from '@/lib/i18n/t';
import { langOf } from '@/lib/i18n/langs';

type Props = { params: Promise<{ host: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).catalog.collections, alternates: site ? alternatesFor(site, '/collections') : { canonical: '/collections' } };
}

export default async function CollectionsPage({ params }: Props) {
  const site = await liveSite((await params).host);
  const list = ((await shared.collections(site.storeId, site.preview)) ?? []).map((c) => localizeCollectionCard(c, site.lang, site.defaultLang));
  const lang = langOf(site.store.lang);
  const t = getT(lang);
  return (
    <div className="wrap">
      <header className="page-head"><h1 className="page-title">{t.catalog.collections}</h1></header>
      <ul className={`tiles tiles--${site.theme.commerce.collectionCard}`} role="list">
        <li>
          <a href={href(site, '/collections/all')} className="tile">
            <span className="tile-media"><Art className="tile-art" /></span>
            <span className="tile-title">{t.catalog.allProducts}</span>
          </a>
        </li>
        {list.map((c) => (
          <li key={c.slug}>
            <a href={href(site, `/collections/${encodeURIComponent(c.slug)}`)} className="tile">
              <span className="tile-media">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {c.image_url ? <img src={c.image_url} alt="" loading="lazy" decoding="async" /> : <CollectionArt kit={site.theme.kit} slug={c.slug} />}
              </span>
              <span className="tile-title" {...langAttrs(c.lang)}>{c.title}</span>
              <span className="tile-count">{t.home.productCount(c.count)}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
