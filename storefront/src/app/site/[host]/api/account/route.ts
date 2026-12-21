import { cookies } from 'next/headers';
import { after, NextResponse } from 'next/server';
import { ACCOUNT_COOKIE, ACCOUNT_DAYS, CODE_RE, codeHash, isSession, newCode, newSession, normEmail, sessionHash } from '@/lib/account';
import { data } from '@/lib/data';
import { sendAccountCode } from '@/lib/dashboard';
import { readJson, sameOrigin } from '@/lib/request';
import { allowed } from '@/lib/shop';
import { getSite, hostOf } from '@/lib/site';
import { isFullStore } from '@/lib/types';

/**
 * 2.145: "החשבון שלי" — {action: 'code', email} sends a code (only the database knows whether this email bought here: the
 * answer is "sent" either way); {action: 'verify', email, code} opens a session (an httpOnly cookie of this host);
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

  if (body.action === 'code') {
    if (!(await allowed(req, site, 'acct-code', 5, 900))) return answer({ ok: false, error: 'rate' }, 429);
    const code = newCode();
    let r;
    try { r = await data.accountCode(store, email, codeHash(store, email, code)); } catch { return answer({ ok: false, error: 'error' }, 503); }
    if (!r) return answer({ ok: false, error: 'unavailable' }, 503);
    // the database's own limit (per email) is answered as "sent": it only exists for an email that bought here
    if (!r.ok && r.error === 'rate') return answer({ ok: true });
    if (!r.ok) return answer({ ok: false, error: 'error' });
    // a request only when this email has orders here and was not sent one just now — the shopper is told "sent" either way
    // a failed send is not told either: it would tell that this email bought here (the shopper can send again)
    // sent after the answer, so an email with orders is not answered later than one without (review 2.145)
    if (r.request) {
      const req2 = r.request;
      const job = () => sendAccountCode(req2, code).then((ok) => { if (!ok) console.error('[account] code not sent'); });
      try { after(job); } catch { void job().catch(() => undefined); }
    }
    return answer({ ok: true });
  }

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
