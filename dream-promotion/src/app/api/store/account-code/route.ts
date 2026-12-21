import { timingSafeEqual } from 'node:crypto';
import { adminDb } from '@/lib/server/admin';
import { emailConfigured, sendEmail } from '@/lib/server/email';
import { accountCodeEmail, accountLang } from '@/features/store/account-email';
import { emailFrom } from '@/features/store/commerce';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 2.145: "החשבון שלי" on a store's site — the storefront made a code and the database recorded its hash (sf_account_code); it
 * sends us the request and the code. The database checks that the code is the one it recorded (its hash, with the store and
 * the email), that it was not mailed yet, and gives the email and the store (account_code_mail, service role) — so this route
 * can never send any text to any address. The code is never logged.
 *   the storefront's server   header x-commerce-secret = COMMERCE_SECRET, body {requestId, code}
 */
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fromStorefront(req: Request) {
  const want = process.env.COMMERCE_SECRET ?? '';
  const got = req.headers.get('x-commerce-secret') ?? '';
  return want.length >= 16 && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export async function POST(req: Request) {
  if (!fromStorefront(req)) return json(403, { code: 'forbidden' });
  const body = await req.json().catch(() => ({}));
  const requestId = String(body?.requestId ?? '');
  const code = String(body?.code ?? '');
  if (!UUID.test(requestId) || !/^\d{6}$/.test(code)) return json(400, { code: 'bad_request' });
  if (!emailConfigured()) return json(503, { code: 'email_off' });
  const db = adminDb();
  const { data: row, error } = await db.rpc('account_code_mail', { p_request: requestId, p_code: code });
  if (error) { console.error('[account-code] rpc', error.code ?? ''); return json(500, { code: 'error' }); }
  const r = row as { store_id?: string; email?: string } | null;
  if (!r?.store_id || !r.email) return json(404, { code: 'not_found' });
  const [{ data: st }, { data: dom }] = await Promise.all([
    db.from('stores').select('name, lang, email').eq('id', r.store_id).maybeSingle(),
    db.from('store_email_domains').select('domain, status, from_name').eq('store_id', r.store_id).maybeSingle(),
  ]);
  if (!st) return json(404, { code: 'not_found' });
  const from = emailFrom(st.name, dom ? { domain: dom.domain, status: dom.status, fromName: dom.from_name ?? '' } : null, process.env.RESEND_FALLBACK_FROM);
  if (!from) return json(503, { code: 'no_sender' });
  const mail = accountCodeEmail(st.name ?? '', code, accountLang(st.lang));
  const sent = await sendEmail({ from, to: r.email, subject: mail.subject, html: mail.html, text: mail.text, replyTo: st.email || undefined, key: `dp-acct-${requestId}` });
  if ('id' in sent) return json(200, { ok: true });
  console.error('[account-code] send', sent.final ? 'final' : 'retry');
  return json(502, { code: 'send' });
}
