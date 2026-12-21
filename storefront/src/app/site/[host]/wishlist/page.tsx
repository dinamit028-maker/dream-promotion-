import type { Metadata } from 'next';
import { WishlistView } from '@/components/WishlistView';
import { pageTitle } from '@/lib/seo';
import { getSite, hostOf, liveSite } from '@/lib/site';
import { isFullStore } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langOf } from '@/lib/i18n/langs';

type Props = { params: Promise<{ host: string }> };

// 2.145: the wishlist lives in the shopper's browser — the page itself has nothing to index
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  if (!site?.live || !isFullStore(site.store)) return {};
  return { title: pageTitle(getT(site.store.lang).catalog.wishTitle, site.store.name), robots: { index: false, follow: true } };
}

export default async function WishlistPage({ params }: Props) {
  const site = await liveSite((await params).host);
  const t = getT(langOf(site.store.lang)).catalog;
  return (
    <div className="wrap wishlist-page">
      <header className="page-head"><h1 className="page-title">{t.wishTitle}</h1></header>
      <WishlistView store={site.storeId} />
    </div>
  );
}
