import { NextResponse } from 'next/server';
import { oauthCookie, readState, sameBrowser } from '@/lib/server/secrets';
import { superAdminFlag } from '@/lib/server/business';
import { hasVerifiedFactor, superAdminAllowed } from '@/lib/server/mfa';
import { META_OAUTH_COOKIE, exchangeCode, saveMetaConnection } from '@/lib/server/meta';
import { oauthReason } from '@/lib/server/oauth-reason';
import { logFail } from '@/lib/server/fail';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Facebook returns here after consent: the connection and every page / Instagram account are synced, then back to the admin screen. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = (q: string) => {
    const r = NextResponse.redirect(new URL(`/admin?tab=connections&${q}`, url.origin));
    r.headers.append('Set-Cookie', oauthCookie(META_OAUTH_COOKIE, '/api/meta/callback', ''));
    return r;
  };
  const err = url.searchParams.get('error');
  // 2.154.0: only a known reason code goes back to the screen — never Facebook's free text
  if (err) return back(`meta=error&reason=${oauthReason(url.searchParams.get('error_reason') || err)}`);
  const state = readState<{ u: string; p: string; m: string; c?: string; a?: string }>(url.searchParams.get('state'));
  const code = url.searchParams.get('code');
  if (!state || state.p !== 'meta' || !code) return back('meta=error&reason=expired');
  // a consent link finished in another browser stores nobody's pages (2.52.1)
  if (!sameBrowser(req, META_OAUTH_COOKIE, state.c)) return back('meta=error&reason=denied');
  // 2.156.0: no bearer token here — the two-step rule with the session level /api/meta/connect signed into the state
  // (a state from before 2.156.0 has none: aal1 — passes only without a verified factor)
  const aal = state.a === 'aal2' ? 'aal2' : 'aal1';
  if (!(await superAdminFlag(state.u)) || !superAdminAllowed({ aal, hasFactor: await hasVerifiedFactor(state.u) })) return back('meta=error&reason=admin_only');
  try {
    const r = await saveMetaConnection(state.u, await exchangeCode(req, code));
    if (!r.assets) return back('meta=error&reason=no_pages');
    return back(`meta=connected&added=${r.added}&missing=${encodeURIComponent(r.missing.join('|'))}`);
  } catch (e: any) {
    logFail('meta.callback', e);
    return back('meta=error&reason=failed');
  }
}
