import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { ACCOUNT_COOKIE, ACCOUNT_DAYS, CODE_RE, codeHash, isSession, newSession, normEmail, sessionHash } from '@/lib/account';
import { data } from '@/lib/data';
import { readJson, sameOrigin } from '@/lib/request';
import { allowed } from '@/lib/shop';
import { getSite, hostOf } from '@/lib/site';
import { isFullStore } from '@/lib/types';

/**
 * 2.145: "החשבון שלי" — the code is asked at /api/account/code (2.155.0, its own address so BotID checks it alone);
 * {action: 'verify', email, code} opens a session (an httpOnly cookie of this host);
 * {action: 'logout'} ends it. The store comes from the host only. The answers are codes; the page words them (useT).
 */
type Ctx = { params: Promise<{ host: string }> };
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const secure = (req: Request) => req.headers.get('x-forwarded-proto') === 'https' || new URL(req.url).protocol === 'https:';

export async function POST(req: Request, { params }: Ctx) {
  if (!sameOrigin(req)) return answer({ ok: false, error: 'bad_request' }, 403);
  const site = await getSite(hostOf((await params).host));
  if (!site?.live || !isFullStore(site.store)) return answer({ ok: false, error: 'store' }, 404);
  const body = await readJson(req, 2_000);
  if (!body) return answer({ ok: false, error: 'bad_request' }, 400);
  const store = site.storeId;

  if (body.action === 'logout') {
    const t = (await cookies()).get(ACCOUNT_COOKIE)?.value;
    if (isSession(t)) await data.accountLogout(store, sessionHash(t)).catch(() => undefined);
    const res = answer({ ok: true });
    res.cookies.set(ACCOUNT_COOKIE, '', { httpOnly: true, secure: secure(req), sameSite: 'lax', path: '/', maxAge: 0 });
    return res;
  }

  const email = normEmail(body.email);
  if (!email) return answer({ ok: false, error: 'email' });

  // 2.155.0: the code request has its own address (/api/account/code — the one BotID checks); this one no longer sends codes
  if (body.action === 'code') return answer({ ok: false, error: 'reload' }, 400);

  if (body.action === 'verify') {
    if (!(await allowed(req, site, 'acct-verify', 10, 900))) return answer({ ok: false, error: 'rate' }, 429);
    const code = typeof body.code === 'string' ? body.code.replace(/\D/g, '') : '';
    if (!CODE_RE.test(code)) return answer({ ok: false, error: 'wrong' });
    const token = newSession();
    let r;
    try { r = await data.accountVerify(store, email, codeHash(store, email, code), sessionHash(token)); } catch { return answer({ ok: false, error: 'error' }, 503); }
    if (!r) return answer({ ok: false, error: 'unavailable' }, 503);
    // one answer for every failure: "locked" / "expired" exist only for an email that bought here (review 2.145)
    if (!r.ok) return answer({ ok: false, error: 'wrong' });
    const res = answer({ ok: true });
    res.cookies.set(ACCOUNT_COOKIE, token, { httpOnly: true, secure: secure(req), sameSite: 'lax', path: '/', maxAge: ACCOUNT_DAYS * 86400 });
    return res;
  }
  return answer({ ok: false, error: 'bad_request' }, 400);
}
