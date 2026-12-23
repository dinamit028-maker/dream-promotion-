import { getSite, hostOf } from '@/lib/site';
import { robotsBody } from '@/lib/robots';

/** robots.txt of each address: a store open to everyone invites crawlers (and names its sitemap); anything else — before
 *  publishing, locked with a password, a redirecting address — closes the door. AI crawlers: never (src/lib/robots.ts) */
export async function GET(_req: Request, { params }: { params: Promise<{ host: string }> }) {
  const site = await getSite(hostOf((await params).host));
  const open = site && site.via === 'public' && !site.locked && !site.platform && site.isPrimary && site.store.status === 'published';
  // 2.154.0: the AI crawlers get their own closed group (robotsBody); search engines as before
  const body = robotsBody(Boolean(open), site?.origin ?? '');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' } });
}
