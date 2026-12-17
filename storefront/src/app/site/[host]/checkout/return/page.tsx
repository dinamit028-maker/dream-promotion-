import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { CartCount } from '@/components/CartCount';
import { OrderSummary } from '@/components/OrderSummary';
import { confirmOrder } from '@/lib/checkout';
import { data } from '@/lib/data';
import { getSite, hostOf, langGate } from '@/lib/site';
import { href } from '@/lib/i18n/paths';
import { hashToken, isToken, shopperKey } from '@/lib/tokens';
import type { OrderView } from '@/lib/types';
import { getT, type Dict } from '@/lib/i18n/t';
import { langOf, ownWordsLang } from '@/lib/i18n/langs';

/**
 * Back from the payment page (?o=<the order's token>). What the provider put in the address is ignored: the server asks the
 * provider itself about the order's page, and shows what the database then says. 2.135: in the store's language.
 */
type Props = { params: Promise<{ host: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).orders.yourOrder, robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

export default async function ReturnPage({ params, searchParams }: Props) {
  const site = await getSite(hostOf((await params).host));
  const o = (await searchParams).o;
  if (!site?.live || !isToken(o)) notFound();
  // 2.136 (review): the language turned off while the customer paid — this page in the store's own language, never a 404
  await langGate(site, { keepOff: true });
  let order = await data.order(site.storeId, hashToken(o));
  if (!order) notFound();
  if (['pending', 'expired', 'failed'].includes(order.status) && order.page) {
    const ip = (await headers()).get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    if ((await data.rateHit(`return:${shopperKey(ip, site.storeId)}`, 60, 20).catch(() => true)) !== false) {
      await confirmOrder(site.storeId, order, 'return');
      order = (await data.order(site.storeId, hashToken(o))) ?? order;
    }
  }
  const lang = langOf(site.store.lang);
  const t = getT(lang).orders;
  return (
    <div className="wrap narrow order-page">
      <Status order={order} t={t} cart={href(site, '/cart')} />
      <OrderSummary order={order} lang={lang} nameLang={ownWordsLang(site)} />
      {(order.status === 'paid' || order.status === 'test_paid') && (order.invoice_external && !order.test
        ? <p><a href={href(site, `/orders/${o}`)}>{t.toOrderPage}</a>{t.orderPageExternal}{t.externalInvoice}</p>
        : <p><a href={href(site, `/orders/${o}`)}>{t.toOrderPage}</a>{t.orderPageDoc}</p>)}
      <p><a href={href(site, '/')}>{t.backToStore}</a></p>
    </div>
  );
}

function Status({ order, t, cart = '/cart' }: { order: OrderView; t: Dict['orders']; cart?: string }) {
  if (order.status === 'paid' || order.status === 'test_paid') {
    return (
      <header className="page-head" role="status">
        <h1 className="page-title">{t.received}</h1>
        <CartCount n={0} />
        <p>{t.thanks(order.name)}<bdi>{order.number}</bdi>{t.thanksAfter}</p>
        {order.test && <p className="note note-test">{t.testOrder}</p>}
      </header>
    );
  }
  if (order.status === 'failed') {
    return (
      <header className="page-head" role="status">
        <h1 className="page-title">{t.failed}</h1>
        <p>{t.failedText}</p>
        <a href={cart} className="btn btn-primary">{t.backToCart}</a>
      </header>
    );
  }
  if (order.status === 'expired') {
    return (
      <header className="page-head" role="status">
        <h1 className="page-title">{t.expired}</h1>
        <p>{t.expiredText}</p>
        <a href={cart} className="btn btn-primary">{t.backToCart}</a>
      </header>
    );
  }
  return (
    <header className="page-head" role="status">
      <h1 className="page-title">{t.checking}</h1>
      <p>{t.checkingText}</p>
      <div className="actions"><a href="" className="btn btn-primary">{t.refresh}</a><a href={cart} className="btn btn-ghost">{t.backToCart}</a></div>
    </header>
  );
}
