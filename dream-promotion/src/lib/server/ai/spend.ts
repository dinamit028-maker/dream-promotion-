import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PRICES } from './config';
import { fnMissing } from '@/lib/server/fn-missing';

/**
 * 2.157.0 (security phase 4, migration 20261224009200) — the monthly AI caps in dollars: $20 per business (the super admin may
 * change one business's — ai_cap_set), $150 for the whole platform, an alert at 80% and at 100%. The database decides
 * (`ai_spend_check` — the ledger's sum this month in Israel, inside one lock); the per-user quotas of reserve_usage stay as they
 * were, after this gate.
 *
 *   spendGate(db, business, estimate) — before every paid call (reserveUsage calls it, and the benchmark): allowed, or a ready 429
 *   in Hebrew. Each alert due is claimed once (ai_spend_alert_claim) and only then sent to the super admins (a phone notification,
 *   and an email to ADMIN_EMAILS when the mail service is set up — the way the backup alerts go).
 *   Before the migration (PGRST202, or 42883 naming ai_spend_check — fn-missing.ts): allowed, with a warning in the log (fail
 *   open). Any other failure: 503 — as reserve_usage.
 *   An allowed call with an estimate holds it (hold_id) for 10 minutes, so calls at once cannot pass the cap together;
 *   releaseHold(db, hold) once the call is over (its ledger row written, or it failed) — best effort, never blocking the call.
 */
export type SpendReason = 'business_cap' | 'platform_cap';
export interface SpendScope { spent: number; cap: number; pct: number; held?: number }
export interface SpendCheck {
  allowed: boolean; reason: SpendReason | null; month: string; alert_pct?: number;
  /** the hold of this call's estimate (null — none: no estimate, or refused) */
  hold_id?: string | null;
  business: (SpendScope & { id: string; custom: boolean }) | null; platform: SpendScope;
  alerts_due: { scope: 'business' | 'platform'; level: 80 | 100; business_id: string | null }[];
}
export type GateKind = 'video' | 'image' | 'voice' | 'transcribe' | 'text' | 'render';

export const CAP_MESSAGE: Record<SpendReason, string> = {
  business_cap: 'נגמרה מכסת ה-AI של העסק לחודש הזה',
  platform_cap: 'שירות ה-AI עמוס כרגע, נסו שוב מאוחר יותר',
};

/** a rough cost of one call before it runs (the ledger has the real one after): never negative, never NaN */
export function estimateUsd(kind: GateKind, units: number, meta: Record<string, unknown> = {}): number {
  const n = Number.isFinite(units) && units > 0 ? units : 0;
  const res = String(meta.resolution ?? '720p') as keyof typeof PRICES.falWanPerSec;
  const v = (() => {
    switch (kind) {
      case 'text': return 0.05 * Math.max(1, n);                                  // ~3k tokens out of Sonnet
      case 'image': return PRICES.falImage * Math.max(1, n);
      case 'video': return (PRICES.falWanPerSec[res] ?? PRICES.falWanPerSec['720p']) * n;
      case 'voice': return PRICES.voicePer1k == null ? 0 : (n / 1000) * PRICES.voicePer1k;
      case 'transcribe': return PRICES.falWhisperPerMin == null ? 0 : PRICES.falWhisperPerMin * 2 * Math.max(1, n);
      case 'render': return 0;
      default: return 0;
    }
  })();
  return Number.isFinite(v) && v > 0 ? Math.round(v * 1e6) / 1e6 : 0;
}

export const isSpendCheck = (x: unknown): x is SpendCheck =>
  Boolean(x && typeof x === 'object' && typeof (x as SpendCheck).allowed === 'boolean' && typeof (x as SpendCheck).month === 'string');

/** the words of an alert: counts and the business's name only */
export function alertText(a: SpendCheck['alerts_due'][number], c: SpendCheck, name: string): { title: string; body: string } {
  const s = a.scope === 'business' ? c.business : c.platform;
  const money = (n: number | undefined) => `$${Number(n ?? 0).toFixed(2)}`;
  const where = a.scope === 'business' ? `העסק "${name || 'ללא שם'}"` : 'כל המערכת';
  const what = a.level >= 100 ? 'הגיע/ה לתקרת ה-AI החודשית — קריאות חדשות נחסמות' : `הגיע/ה ל-${a.level}% מתקרת ה-AI החודשית`;
  return { title: `תקרת AI — ${a.scope === 'business' ? 'עסק' : 'המערכת'} (${a.level}%)`, body: `${where} ${what}: ${money(s?.spent)} מתוך ${money(s?.cap)} (${c.month}).` };
}

type Notify = (title: string, body: string, tag: string) => Promise<void>;

/** the super admins: a phone notification each, and (when the mail service is set up) an email to ADMIN_EMAILS */
export async function notifySuperAdmins(db: Pick<SupabaseClient, 'from'>, title: string, body: string, tag: string): Promise<void> {
  const { pushToUser } = await import('@/lib/server/push');
  const { data } = await db.from('profiles').select('id').eq('is_super_admin', true);
  for (const p of (data ?? []) as { id: string }[]) await pushToUser(p.id, { title, body, url: '/admin', tag }).catch(() => null);
  const to = (process.env.ADMIN_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  const from = process.env.RESEND_FALLBACK_FROM;
  if (to.length && from) {
    const { sendEmail } = await import('@/lib/server/email');
    const esc = (t: string) => t.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
    for (const t of to) await sendEmail({ from, to: t, subject: `Dream — ${title}`, text: body, html: `<p dir="rtl">${esc(body)}</p>`, key: `dp-${tag}-${t}` }).catch(() => null);
  }
}

let warned = false;

/** the longest a hold's release may take before the call goes on without it (the hold then ends by itself after 10 minutes) */
export const RELEASE_MS = 1_500;

/**
 * the call is over: its hold no longer counts (ai_spend_release). Best effort — never throws and never waits more than
 * RELEASE_MS; a hold not released ends by itself after 10 minutes. null / undefined — nothing to do.
 */
export async function releaseHold(db: Pick<SupabaseClient, 'rpc'>, hold: string | null | undefined): Promise<void> {
  if (!hold) return;
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    const call = Promise.resolve(db.rpc('ai_spend_release', { p_hold: hold })).then((r: any) => {
      if (r?.error && !fnMissing(r.error, 'ai_spend_release')) console.warn('[ai-spend] release', String(r.error.code ?? 'error').slice(0, 40));
    }, (e: any) => { console.warn('[ai-spend] release', e?.name ?? 'error'); });
    await Promise.race([call, new Promise<void>((resolve) => { t = setTimeout(resolve, RELEASE_MS); })]);
  } catch (e: any) { console.warn('[ai-spend] release', e?.name ?? 'error'); }
  finally { if (t) clearTimeout(t); }
}

/** the alerts the check says are due: each claimed once in the database, then sent — never twice, never blocking the call */
export async function sendDueAlerts(db: Pick<SupabaseClient, 'rpc' | 'from'>, c: SpendCheck, notify?: Notify): Promise<number> {
  let sent = 0;
  for (const a of c.alerts_due ?? []) {
    try {
      const { data: took, error } = await db.rpc('ai_spend_alert_claim', { p_scope: a.scope, p_business: a.business_id, p_month: c.month, p_level: a.level });
      if (error || took !== true) continue;
      let name = '';
      if (a.scope === 'business' && a.business_id) {
        const { data } = await db.from('businesses').select('name').eq('id', a.business_id).maybeSingle();
        name = String((data as { name?: string } | null)?.name ?? '');
      }
      const t = alertText(a, c, name);
      const tag = `ai-cap-${a.scope}-${a.business_id ?? 'all'}-${c.month}-${a.level}`;
      await (notify ?? ((x, y, z) => notifySuperAdmins(db, x, y, z)))(t.title, t.body, tag);
      sent++;
    } catch (e: any) { console.error('[ai-spend] alert', e?.name ?? 'error'); }
  }
  return sent;
}

/**
 * Before a paid AI call: { ok: true } or { denied } (a ready 429 / 503). business null — the platform's cap only (the access code,
 * the super admin's benchmark).
 */
export async function spendGate(db: Pick<SupabaseClient, 'rpc' | 'from'>, business: string | null, estimate: number, o: { notify?: Notify } = {})
  : Promise<{ ok: true; check: SpendCheck | null; failOpen?: boolean; denied?: undefined } | { ok?: false; denied: NextResponse }> {
  let data: unknown, error: { code?: string; message?: string } | null = null;
  try { ({ data, error } = await db.rpc('ai_spend_check', { p_business: business, p_estimate_usd: Math.max(0, Number(estimate) || 0) })); }
  catch (e: any) { error = { code: 'exception', message: String(e?.name ?? 'error') }; }
  if (error) {
    if (fnMissing(error, 'ai_spend_check')) {
      if (!warned) { warned = true; console.warn('[ai-spend] ai_spend_check is missing — run migration 20261224009200; AI calls are allowed (no business / platform cap)'); }
      return { ok: true, check: null, failOpen: true };
    }
    console.error('[ai-spend] check failed', String(error.code ?? 'error').slice(0, 40));
    return { denied: NextResponse.json({ code: 'quota_unavailable', message: 'לא ניתן לבדוק את המכסה כרגע. נסו שוב בעוד רגע.' }, { status: 503 }) };
  }
  if (!isSpendCheck(data)) {
    console.error('[ai-spend] check: bad answer');
    return { denied: NextResponse.json({ code: 'quota_unavailable', message: 'לא ניתן לבדוק את המכסה כרגע. נסו שוב בעוד רגע.' }, { status: 503 }) };
  }
  if (data.alerts_due?.length) await sendDueAlerts(db, data, o.notify);
  if (data.allowed) return { ok: true, check: data };
  await releaseHold(db, data.hold_id);   // a refused call holds nothing (the database holds only an allowed one — this is a guard)
  const reason: SpendReason = data.reason === 'platform_cap' ? 'platform_cap' : 'business_cap';
  return { denied: NextResponse.json({ code: reason, message: CAP_MESSAGE[reason] }, { status: 429 }) };
}
