import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { AccountLogin, AccountLogout } from '@/components/AccountLogin';
import { ACCOUNT_COOKIE, cleanOrders, isSession, sessionHash, type AccountOrder } from '@/lib/account';
import { data } from '@/lib/data';
import { orderRef } from '@/lib/order-link';
import { pageTitle } from '@/lib/seo';
import { getSite, hostOf, liveSite } from '@/lib/site';
import { isFullStore } from '@/lib/types';
import { getT } from '@/lib/i18n/t';
import { langOf } from '@/lib/i18n/langs';
import { href } from '@/lib/i18n/paths';
import { formatDate, formatMoney } from '@/lib/i18n/format';
import { clientT } from '@/lib/i18n/client-dicts';

type Props = { params: Promise<{ host: string }> };

// 2.145: "החשבון שלי" — personal, never indexed, never cached
export const dynamic = 'force-dynamic';
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  if (!site?.live || !isFullStore(site.store)) return {};
  return { title: pageTitle(getT(site.store.lang).catalog.accountTitle, site.store.name), robots: { index: false, follow: false } };
}

export default async function AccountPage({ params }: Props) {
  const site = await liveSite((await params).host);
  const lang = langOf(site.store.lang);
  const T = getT(lang);
  const w = clientT(lang).account;
  const token = (await cookies()).get(ACCOUNT_COOKIE)?.value;
  let orders: AccountOrder[] | null = null;
  if (isSession(token)) {
    const raw = await data.accountOrders(site.storeId, sessionHash(token)).catch(() => null);
    if (raw && typeof raw === 'object' && (raw as { ok?: unknown }).ok === true) orders = cleanOrders(raw);
  }
  return (
    <div className="wrap account-page">
      <header className="page-head"><h1 className="page-title">{T.catalog.accountTitle}</h1></header>
      {orders === null ? <AccountLogin /> : (
        <section className="account-orders" aria-labelledby="acct-orders">
          <div className="account-head"><h2 id="acct-orders">{w.orders}</h2><AccountLogout /></div>
          {orders.length === 0 ? <p className="muted">{w.empty}</p> : (
            <ul className="account-list">
              {orders.map((o) => {
                const ref = orderRef(o.id);
                return (
                  <li key={o.id} className="account-order">
                    <div className="account-order-main">
                      <strong>#{o.number}</strong>
                      {o.is_test && <span className="account-test">{w.test}</span>}
                      <span className="muted">{formatDate(o.created_at, lang)}</span>
                    </div>
                    <div className="account-order-meta">
                      <span>{formatMoney(o.total, o.currency, lang)}</span>
                      <span className="muted">{o.items} {w.items}</span>
                      {T.orders.fulfillment[o.status] && <span className="muted">{T.orders.fulfillment[o.status]}</span>}
                    </div>
                    {ref && <a className="account-view" href={href(site, `/orders/${ref}`)}>{w.view}</a>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
