import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { CartView } from '@/components/CartView';
import { data } from '@/lib/data';
import { cartToken, shopSite } from '@/lib/shop';
import { getSite, hostOf } from '@/lib/site';
import { hashToken, newToken } from '@/lib/tokens';
import { getT } from '@/lib/i18n/t';
import { ownWordsLang } from '@/lib/i18n/langs';
import { itemNamesFor } from '@/lib/item-names';

type Props = { params: Promise<{ host: string }> };

/** never indexed; the tab's title in the store's language (2.135) */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).client.cart.title, robots: { index: false, follow: false } };
}

export default async function CartPage({ params }: Props) {
  const site = await shopSite((await params).host);
  if (!site) notFound();
  const cart = await data.cart(site.storeId, hashToken((await cartToken()) ?? newToken()), site.preview);
  if (!cart) notFound();
  // 2.139: the products' names in the page's language (where translated)
  const names = await itemNamesFor(site, cart.lines.map((l) => l.item));
  return (
    <div className="wrap">
      <header className="page-head"><h1 className="page-title">{getT(site.store.lang).client.cart.title}</h1></header>
      <CartView initial={cart} nameLang={ownWordsLang(site)} names={names} />
    </div>
  );
}
