import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { superAdminOnly } from '@/lib/server/admin-auth';
import { fnMissing } from '@/lib/server/fn-missing';
import { capProblem } from '@/features/admin/ai-caps';
import { readOverview } from '@/lib/server/ai/overview';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 2.157.0 (migration 20261224009200) — the AI caps in admin → "עסקים", the super admin only (superAdminOnly).
 *   GET   → { ready, month, alertPct, defaultCap, platform: {spent, held, cap, pct}, businesses: { [id]: {spent, held, cap, pct,
 *           custom} } } — this month's spend in dollars against the cap, every business in ONE read (ai_spend_overview — the
 *           same sums the gate counts, no lock, nothing reserved); held — the calls running now
 *   PATCH { business, cap: number | null, note? } → ai_cap_set (null — back to the default, $20)
 * Before the migration: { ready: false } and PATCH 409.
 */
const NO_MIGRATION = 'צריך להריץ את מיגרציה 20261224009200 (תקרות AI).';

export async function GET(req: Request) {
  const gate = await superAdminOnly(req);
  if (typeof gate !== 'string') return gate;
  const o = await readOverview(adminDb());
  if (o === 'missing') return NextResponse.json({ ready: false, message: NO_MIGRATION });
  if (o === 'error') return NextResponse.json({ code: 'db', message: 'לא הצלחנו לקרוא את התקרות.' }, { status: 500 });
  return NextResponse.json({ ready: true, ...o }, { headers: { 'cache-control': 'no-store' } });
}

export async function PATCH(req: Request) {
  const gate = await superAdminOnly(req);
  if (typeof gate !== 'string') return gate;
  const body = await req.json().catch(() => ({}));
  const business = String(body?.business ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(business)) return NextResponse.json({ code: 'bad_request', message: 'עסק לא תקין' }, { status: 400 });
  const cap = body?.cap === null || body?.cap === '' || body?.cap === undefined ? null : Number(body.cap);
  const problem = capProblem(cap);
  if (problem) return NextResponse.json({ code: 'bad_request', message: problem }, { status: 400 });
  const note = String(body?.note ?? '').slice(0, 300);
  const { data, error } = await adminDb().rpc('ai_cap_set', { p_business: business, p_cap_usd: cap, p_by: gate, p_note: note });
  if (error) {
    if (fnMissing(error, 'ai_cap_set')) return NextResponse.json({ code: 'not_ready', message: NO_MIGRATION }, { status: 409 });
    if ((error as { code?: string }).code === 'P0002') return NextResponse.json({ code: 'not_found', message: 'העסק לא נמצא' }, { status: 404 });
    return NextResponse.json({ code: 'db', message: 'התקרה לא נשמרה. נסו שוב.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, ...(data as object) });
}
