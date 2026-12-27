import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { mailCaller, zipMonth } from '@/lib/server/mail-invoices';
import { isMailCategory, isMonth, zipFileName } from '@/features/mail-invoices/mail-invoices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 2.161.0 — "הורדת החודש": GET ?month=YYYY-MM[&category=<id>|none] → a ZIP of this business's files of that month (not hidden),
 * in folders by category (Hebrew names), "<date> <supplier>.<ext>", and סיכום.csv (with a BOM). Who: mailCaller — the database's
 * mail_invoice_role, as the screen's route (owner / write / read; a member limited to locations, a cashier, a calendar member — 403),
 * the business they work in. Streamed, one file at a time (lib/server/zip-store.ts).
 */
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
export async function GET(req: Request) {
  const limited = rateLimited(req, 'mail-invoices-zip', 20, MINUTE);
  if (limited) return limited;
  const c = await mailCaller(req);
  if (!c.ok) return json(c.status, c.body);
  const q = new URL(req.url).searchParams;
  const month = q.get('month'), category = q.get('category');
  if (!month || !isMonth(month)) return json(400, { code: 'bad_request', message: 'החודש לא תקין.' });
  if (category != null && category !== 'none' && !isMailCategory(category)) return json(400, { code: 'bad_request', message: 'התיקייה לא תקינה.' });
  const z = await zipMonth(adminDb(), c.businessId, month, category);
  if ('problem' in z) {
    if (z.problem === 'empty') return json(404, { code: 'empty', message: 'אין קבצים להורדה בחודש הזה.' });
    if (z.problem === 'too_large') return json(413, { code: 'too_large', message: 'החודש גדול מדי להורדה אחת — מורידים תיקייה אחרי תיקייה.' });
    return json(500, { code: 'error', message: 'ההורדה נכשלה. נסו שוב.' });
  }
  const name = zipFileName(month, category);
  return new Response(z.stream, { headers: {
    'Content-Type': 'application/zip', 'Cache-Control': 'no-store',
    'Content-Disposition': `attachment; filename="invoices-${month}.zip"; filename*=UTF-8''${encodeURIComponent(name)}`,
  } });
}
