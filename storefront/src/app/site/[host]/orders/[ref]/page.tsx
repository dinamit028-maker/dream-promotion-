import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { OrderRequest } from '@/components/OrderRequest';
import { OrderSummary } from '@/components/OrderSummary';
import { orderOfRef } from '@/lib/orders';
import { getSite, hostOf, langGate } from '@/lib/site';
import { href } from '@/lib/i18n/paths';
import { getT } from '@/lib/i18n/t';
import { langOf, ownWordsLang } from '@/lib/i18n/langs';

/**
 * The customer's order (Dream Commerce stage 4): its status, the goods, its document (a PDF on this domain), and a request to
 * cancel or return. Reached by the checkout's own link or the signed link in an email — never indexed, never by number alone.
 * 2.135: in the store's language (the document itself stays in the store's language as issued).
 */
type Props = { params: Promise<{ host: string; ref: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).orders.yourOrder, robots: { index: false, follow: false }, referrer: 'no-referrer' };
}

export default async function OrderPage({ params }: Props) {
  const { host, ref } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live) notFound();
  // 2.136 (review): a link in a language the store turned off since — the order in the store's own language, never a 404
  await langGate(site, { keepOff: true });
  const order = await orderOfRef(site.storeId, ref);
  if (!order) notFound();
  const paid = order.status === 'paid' || order.status === 'test_paid' || order.status === 'partially_refunded';
  const lang = langOf(site.store.lang);
  const t = getT(lang).orders;
  return (
    <div className="wrap narrow order-page">
      <header className="page-head">
        <h1 className="page-title">{t.order} <bdi>{order.number}</bdi></h1>
        <p>{order.name}</p>
        {order.test && <p className="note note-test">{t.testOrder}</p>}
        {order.status === 'refunded' && <p className="note">{t.refundedNote}</p>}
        {!paid && order.status !== 'refunded' && <p className="note">{t.notPaid}</p>}
      </header>
      {paid && (
        <section aria-labelledby="st-t" className="order-status">
          <h2 id="st-t" className="summary-title">{t.status}</h2>
          <p role="status">{t.fulfillment[order.fulfillment ?? 'unfulfilled'] ?? t.fulfillment.unfulfilled}</p>
          {order.fulfillment === 'shipped' && order.tracking && (
            <p>{t.tracking} <bdi dir="ltr">{order.tracking}</bdi>{order.tracking_url ? <> · <a href={order.tracking_url} target="_blank" rel="noopener noreferrer">{t.trackShipment}</a></> : null}</p>
          )}
          {/* 2.128: the business issues this order's invoice itself and emails it — no document here, ever */}
          {!order.test && order.invoice_external && <p className="muted">{t.externalInvoice}</p>}
          {!order.test && !order.invoice_external && (order.doc_token && order.doc_awaiting
            ? <p className="muted">{t.docAwaiting}</p>
            : order.doc_token
            ? <p><a href={`/orders/${encodeURIComponent(ref)}/document`} target="_blank" rel="noopener">{t.docLink}</a></p>
            : <p className="muted">{t.docSoon}</p>)}
        </section>
      )}
      <OrderSummary order={order} lang={lang} nameLang={ownWordsLang(site)} />
      {paid && (
        <section aria-labelledby="rq-t">
          <h2 id="rq-t" className="summary-title">{t.requestTitle}</h2>
          {order.request
            ? <p className="note">{t.requested[order.request === 'cancel' ? 'cancel' : 'return']}</p>
            : <><p className="muted">{t.requestPolicyBefore}<a href={href(site, '/policies/returns')}>{t.returnsPolicy}</a>{t.requestPolicyAfter}</p><OrderRequest orderRef={ref} /></>}
        </section>
      )}
      <p><a href={href(site, '/')}>{t.backToStore}</a></p>
    </div>
  );
}
