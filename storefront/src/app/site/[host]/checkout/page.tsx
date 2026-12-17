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
import { lineName } from '@/lib/i18n/item-names';
import { itemNamesFor } from '@/lib/item-names';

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
  // 2.136 (review): the products' names are in the store's own language on a page in another one — 2.139: unless translated
  // (sf_item_names); a variant's label is never translated (always marked)
  const nameLang = ownWordsLang(site);
  const names = await itemNamesFor(site, cart.lines.map((l) => l.item));
  const own = (words: string) => <span {...langAttrs(nameLang)}>{words}</span>;
  return (
    <div className="wrap narrow">
      <header className="page-head"><h1 className="page-title">{t.checkoutHeading}</h1></header>
      <details className="order-peek">
        <summary>{t.items(cart.count)} · <bdi>{money(cart.subtotal - cart.discount, cart.currency, lang)}</bdi></summary>
        <ul role="list">
          {cart.lines.map((l) => (
            <li key={`${l.item}:${l.variant ?? ''}`}>{l.qty} × {nameLang ? lineLabel(lineName(names, l.item, l.name), l.variant_label, own) : <>{l.name}{l.variant_label ? ` — ${l.variant_label}` : ''}</>} · <bdi>{money(l.line_total, cart.currency, lang)}</bdi></li>
          ))}
        </ul>
        <a href={href(site, '/cart')}>{t.editCart}</a>
      </details>
      <CheckoutForm cart={cart} hasTerms={site.store.policies.some((p) => p.policy === 'terms')} />
    </div>
  );
}

/** 2.139: a line on a page in another language — the translated name as it is, the store's own words (a name that is not
 *  translated, a variant's label) marked with the store's language */
function lineLabel(n: { name: string; own: boolean }, variant: string, own: (w: string) => React.ReactNode) {
  if (n.own) return own(`${n.name}${variant ? ` — ${variant}` : ''}`);
  return <>{n.name}{variant ? <> — {own(variant)}</> : null}</>;
}
