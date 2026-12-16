import { documentPdf } from '@/lib/dashboard';
import { getT } from '@/lib/i18n/t';
import { orderOfRef } from '@/lib/orders';
import { getSite, hostOf } from '@/lib/site';

/**
 * The order's document (PDF) on the business's own domain: the order is found by the customer's link, its document's share
 * token is read from the database, and the file comes from the dashboard's server (its address never reaches the customer).
 */
type Ctx = { params: Promise<{ host: string; ref: string }> };
/**
 * HEAD records nothing (2.119): Next would answer it by running GET, which asks the dashboard for the PDF — a delivery to the
 * customer ("מקור" the first time). A link scanner's HEAD must not consume the original.
 */
export async function HEAD() { return new Response(null, { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } }); }

export async function GET(_req: Request, { params }: Ctx) {
  const { host, ref } = await params;
  const site = await getSite(hostOf(host));
  // 2.135: the plain-text answers in the store's language (a domain of no store: Hebrew)
  const t = getT(site?.store.lang).orders;
  const none = () => new Response(t.docNotFound, { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  const awaiting = () => new Response(t.docAwaitingFile, { status: 409, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  if (!site?.live) return none();
  const order = await orderOfRef(site.storeId, ref);
  if (!order?.doc_token) return none();
  if (order.doc_awaiting) return awaiting();
  const r = await documentPdf(order.doc_token);
  if (r === 'awaiting') return awaiting();
  if (!r?.body) return none();
  return new Response(r.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="order-${order.number}.pdf"`,
      'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer',
    },
  });
}
