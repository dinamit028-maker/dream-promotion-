import { after, NextResponse } from 'next/server';
import { codeHash, newCode, normEmail } from '@/lib/account';
import { isBot } from '@/lib/bot';
import { data } from '@/lib/data';
import { sendAccountCode } from '@/lib/dashboard';
import { readJson, sameOrigin } from '@/lib/request';
import { allowed } from '@/lib/shop';
import { getSite, hostOf } from '@/lib/site';
import { isFullStore } from '@/lib/types';

/**
 * 2.145 / 2.155.0: "החשבון שלי" — {email} sends a code (only the database knows whether this email bought here: the answer is
 * "sent" either way). Its own address (moved out of /api/account in 2.155.0), so Vercel BotID checks this request alone —
 * verify and logout stay at /api/account, unchecked. A bot gets the visible "reload" error, before the email is looked up,
 * so the answer tells nothing about the email. The store comes from the host only. The answers are codes; the page words them.
 */
type Ctx = { params: Promise<{ host: string }> };
const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: Request, { params }: Ctx) {
  if (!sameOrigin(req)) return answer({ ok: false, error: 'bad_request' }, 403);
  const site = await getSite(hostOf((await params).host));
  if (!site?.live || !isFullStore(site.store)) return answer({ ok: false, error: 'store' }, 404);
  const body = await readJson(req, 2_000);
  if (!body) return answer({ ok: false, error: 'bad_request' }, 400);
  const store = site.storeId;
  const email = normEmail(body.email);
  if (!email) return answer({ ok: false, error: 'email' });

  if (!(await allowed(req, site, 'acct-code', 5, 900))) return answer({ ok: false, error: 'rate' }, 429);
  if (await isBot()) return answer({ ok: false, error: 'reload' }, 403);   // before any lookup: nothing about the email leaks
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
