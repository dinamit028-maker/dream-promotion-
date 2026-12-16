import type { Metadata } from 'next';
import { OrderRequest } from '@/components/OrderRequest';
import { getSite, hostOf, liveSite } from '@/lib/site';
import { href } from '@/lib/i18n/paths';
import { getT } from '@/lib/i18n/t';

/**
 * "ביטול עסקה": a way to ask to cancel (or return) an order made on the site, with its number and the email it was made
 * with — also without the order's link. NEEDS_LEGAL_VERIFICATION: what the consumer-protection law requires of this page
 * (the wording, what else to ask) is the lawyer's. 2.135: in the store's language.
 */
type Props = { params: Promise<{ host: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).shell.cancelDeal, robots: { index: false, follow: true } };
}

export default async function CancelPage({ params }: Props) {
  const site = await liveSite((await params).host);
  const all = getT(site.store.lang);
  const t = all.orders;
  return (
    <div className="wrap narrow">
      <header className="page-head">
        <h1 className="page-title">{all.shell.cancelDeal}</h1>
        <p>{t.cancelIntro(site.store.name)}</p>
        <p className="muted">{t.cancelPolicyBefore}<a href={href(site, '/policies/returns')}>{t.returnsPolicy}</a>{t.cancelPolicyAfter}</p>
      </header>
      <OrderRequest />
    </div>
  );
}
