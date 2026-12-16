import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { CheckoutForm } from '@/components/CheckoutForm';
import { data } from '@/lib/data';
import { money } from '@/lib/format';
import { cartToken, shopSite } from '@/lib/shop';
import { getSite, hostOf } from '@/lib/site';
import { href } from '@/lib/i18n/paths';
import { hashToken } from '@/lib/tokens';
import { getT } from '@/lib/i18n/t';
import { langAttrs, langOf, ownWordsLang } from '@/lib/i18n/langs';

type Props = { params: Promise<{ host: string }> };

/** never indexed; the tab's title in the store's language (2.135) */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).orders.checkoutTitle, robots: { index: false, follow: false } };
}

export default async function CheckoutPage({ params }: Props) {
  const site = await shopSite((await params).host);
  if (!site) notFound();
  const token = await cartToken();
  const cart = token ? await data.cart(site.storeId, hashToken(token), site.preview) : null;
  if (!cart?.can_checkout) redirect(href(site, '/cart'));
  const lang = langOf(site.store.lang);
  const t = getT(lang).orders;
  // 2.136 (review): the products' names are in the store's own language on a page in another one (until 2.139)
  const nameLang = ownWordsLang(site);
  return (
    <div className="wrap narrow">
      <header className="page-head"><h1 className="page-title">{t.checkoutHeading}</h1></header>
      <details className="order-peek">
        <summary>{t.items(cart.count)} · <bdi>{money(cart.subtotal - cart.discount, cart.currency, lang)}</bdi></summary>
        <ul role="list">
          {cart.lines.map((l) => (
            <li key={`${l.item}:${l.variant ?? ''}`}>{l.qty} × {nameLang ? <span {...langAttrs(nameLang)}>{l.name}{l.variant_label ? ` — ${l.variant_label}` : ''}</span> : <>{l.name}{l.variant_label ? ` — ${l.variant_label}` : ''}</>} · <bdi>{money(l.line_total, cart.currency, lang)}</bdi></li>
          ))}
        </ul>
        <a href={href(site, '/cart')}>{t.editCart}</a>
      </details>
      <CheckoutForm cart={cart} hasTerms={site.store.policies.some((p) => p.policy === 'terms')} />
    </div>
  );
}
