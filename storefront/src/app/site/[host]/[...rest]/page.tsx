import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { decodeSlug, getSite, hostOf, langGate, movedOr404 } from '@/lib/site';
import { getT } from '@/lib/i18n/t';

/** any other address: a 301 if it moved (store_redirects), else 404 (the status of notFound(); its page is app/not-found.tsx) */
type Props = { params: Promise<{ host: string; rest: string[] }> };

/** never indexed; on a 404 Next shows not-found.tsx's metadata — the same title */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const site = await getSite(hostOf((await params).host)).catch(() => null);
  return { title: getT(site?.store.lang).shell.notFoundTitle, robots: { index: false, follow: true } };
}

export default async function Elsewhere({ params }: Props) {
  const { host, rest } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live) notFound();
  await langGate(site);
  return movedOr404(site, `/${rest.map(decodeSlug).join('/')}`);
}
