import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { decodeSlug, getSite, hostOf, movedOr404 } from '@/lib/site';

/** any other address: a 301 if it moved (store_redirects), else 404 (the status of notFound(); its page is app/not-found.tsx) */
type Props = { params: Promise<{ host: string; rest: string[] }> };

/** never indexed; on a 404 Next shows not-found.tsx's metadata — the same title */
export const generateMetadata = async (): Promise<Metadata> => ({ title: 'העמוד לא נמצא', robots: { index: false, follow: true } });

export default async function Elsewhere({ params }: Props) {
  const { host, rest } = await params;
  const site = await getSite(hostOf(host));
  if (!site?.live) notFound();
  return movedOr404(site, `/${rest.map(decodeSlug).join('/')}`);
}
