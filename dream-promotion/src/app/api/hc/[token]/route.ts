import { adminDb } from '@/lib/server/admin';
import { businessOpen, UNAVAILABLE } from '@/lib/server/business';
import { MINUTE, PUBLIC_LIMITS, sharedRateLimited } from '@/lib/server/rate-limit';
import { businessName } from '@/lib/server/client-file';
import { hashToken, isToken } from '@/lib/server/declarations';
import { CLIENT_BUCKET } from '@/features/client-file/photos';
import { answerFromJson, askOf, checkFactor, factorRefusal, factorUnavailable } from '@/lib/server/link-factor';

export const runtime = 'nodejs';

/**
 * 2.147 — the customer's copy of a signed health declaration: /hc/<token> (migration 8900, declaration_copy_links). No
 * sign-in; the token is 64 hex, only its sha-256 is in the database, and it lasts the days the clinic's link was made for.
 *   GET   what the page shows before the file: the business's name and the declaration's title — never the answers,
 *         the customer's name or any id (a link preview reads only this)
 *   POST  the PDF itself, as it was signed (the file of client-files, never drawn again); the first opening and the count
 *         are kept on the link
 * 2.157.0 (migration 20261224009200): a second factor — GET says what to ask (`factor`: the last 4 digits of the phone the link
 * was sent to), POST { answer } (in the body, never the address) gets the PDF only when link_factor_check answers 'ok'; the
 * database counts the opening (at most 10) and the wrong answers (5 lock the link). Before the migration — as before.
 */
const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };
const json = (status: number, body: unknown) => Response.json(body, { status, headers });
const gone = (expired: boolean) => json(expired ? 410 : 404, {
  code: expired ? 'expired' : 'not_found',
  message: expired ? 'הקישור להעתק פג. בקשו מהקליניקה לשלוח אותו שוב.' : 'הקישור לא נמצא.',
});

interface LinkRow { id: string; business_id: string; lead_id: string; declaration_id: string; expires_at: string; opened_at: string | null; open_count: number }

async function load(token: string): Promise<{ error: Response } | { link: LinkRow; pdfPath: string; title: string }> {
  const db = adminDb();
  const { data } = await db.from('declaration_copy_links').select('id, business_id, lead_id, declaration_id, expires_at, opened_at, open_count')
    .eq('token_hash', hashToken(token)).maybeSingle();
  const link = data as LinkRow | null;
  if (!link) return { error: gone(false) };
  if (!(Date.parse(link.expires_at) > Date.now())) return { error: gone(true) };   // an unreadable time counts as expired
  if (!(await businessOpen(link.business_id))) return { error: json(403, UNAVAILABLE) };
  const { data: d } = await db.from('declarations').select('pdf_path, template_id').eq('id', link.declaration_id)
    .eq('business_id', link.business_id).eq('lead_id', link.lead_id).maybeSingle();
  const row = d as { pdf_path: string; template_id: string } | null;
  // the file must be the customer's own, in the business's folder (as "open" in the dashboard checks)
  if (!row || !row.pdf_path.startsWith(`${link.business_id}/${link.lead_id}/`)) return { error: gone(false) };
  const { data: t } = await db.from('declaration_templates').select('title').eq('id', row.template_id).eq('business_id', link.business_id).maybeSingle();
  return { link, pdfPath: row.pdf_path, title: (t as { title: string } | null)?.title ?? 'הצהרת בריאות' };
}

export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const limited = await sharedRateLimited(req, 'declaration-copy-read', PUBLIC_LIMITS.copyRead, MINUTE);
  if (limited) return limited;
  if (!isToken(token)) return gone(false);
  const check = await checkFactor(adminDb(), 'hc', hashToken(token), null);
  if ('error' in check) return factorUnavailable();
  if (!check.legacy && check.answer.result !== 'ask') return factorRefusal(check.answer);
  const got = await load(token);
  if ('error' in got) return got.error;
  const ask = check.legacy ? null : askOf(check.answer);
  return json(200, { business: await businessName(got.link.business_id), title: got.title, expiresAt: got.link.expires_at,
    ...(ask ? { factor: ask.factor, attemptsLeft: ask.attemptsLeft, opensLeft: check.legacy ? null : check.answer.opens_left ?? null } : {}) });
}

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const limited = await sharedRateLimited(req, 'declaration-copy-file', PUBLIC_LIMITS.copyFile, MINUTE);
  if (limited) return limited;
  if (!isToken(token)) return gone(false);
  const { answer } = await answerFromJson(req);
  const db = adminDb();
  const got = await load(token);
  if ('error' in got) return got.error;
  // the answer: 'ok' counts one opening in the database (opened_at, open_count — at most 10); anything else is refused
  // (no answer: 'ask' — refused as one, nothing counted). Before the migration (legacy) — as before.
  const check = await checkFactor(db, 'hc', hashToken(token), answer);
  if ('error' in check) return factorUnavailable();
  if (!check.legacy && check.answer.result !== 'ok') return factorRefusal(check.answer.result === 'ask' ? { ...check.answer, result: 'bad_answer' } : check.answer);
  // the opening is counted (above, by the database) before the file is read: a download that fails is a clear 502 — never a
  // crash — and the customer tries again (one of the 10 openings is spent on it; the clinic can send a new link)
  const fileFailed = () => json(502, { code: 'file_failed', message: 'לא הצלחנו לפתוח את הקובץ. נסו שוב בעוד רגע.' });
  let bytes: ArrayBuffer;
  try {
    const { data: file, error } = await db.storage.from(CLIENT_BUCKET).download(got.pdfPath);
    if (error || !file) return fileFailed();
    bytes = await file.arrayBuffer();
  } catch (e: any) {
    console.error('[hc] download', e?.name ?? 'error');
    return fileFailed();
  }
  // before the migration only: the first opening and how many times — best effort: the copy is shown even if this write fails;
  // conditional on the count read, so two openings at the same moment do not overwrite each other silently (one is lost —
  // the count is information only, never a limit). From 9200 the database counts it in link_factor_check — never here.
  if (check.legacy) {
    await db.from('declaration_copy_links').update({ opened_at: got.link.opened_at ?? new Date().toISOString(), open_count: (got.link.open_count ?? 0) + 1 })
      .eq('id', got.link.id).eq('open_count', got.link.open_count ?? 0);
  }
  const name = `${got.title.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'הצהרה'}.pdf`;
  return new Response(bytes, {
    status: 200,
    headers: { ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="declaration.pdf"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())}` },
  });
}
