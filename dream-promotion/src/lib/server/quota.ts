import { NextResponse } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Server-side usage limits for everything that costs money: video seconds, images,
 * voice characters. Counted per user per calendar month in public.usage, written only
 * with the service key — the browser can neither see nor reset the counter.
 *
 * Limits come from the environment; 0 means unlimited:
 *   QUOTA_VIDEO_SECONDS_MONTH  (default 300)
 *   QUOTA_IMAGES_MONTH         (default 200)
 *   QUOTA_VOICE_CHARS_MONTH    (default 30000)
 */
export type UsageKind = 'video' | 'image' | 'voice' | 'transcribe' | 'text' | 'render';

const LIMITS: Record<UsageKind, { env: string; def: number; unit: string }> = {
  video: { env: 'QUOTA_VIDEO_SECONDS_MONTH', def: 300, unit: 'שניות וידאו' },
  image: { env: 'QUOTA_IMAGES_MONTH', def: 200, unit: 'תמונות' },
  voice: { env: 'QUOTA_VOICE_CHARS_MONTH', def: 30000, unit: 'תווי קריינות' },
  transcribe: { env: 'QUOTA_TRANSCRIBE_MONTH', def: 150, unit: 'תמלולים' },
  text: { env: 'QUOTA_TEXT_CALLS_MONTH', def: 3000, unit: 'בקשות AI' },
  render: { env: 'QUOTA_RENDERS_MONTH', def: 300, unit: 'רינדורים' },
};
export const limitFor = (k: UsageKind) => {
  const v = Number(process.env[LIMITS[k].env]);
  return Number.isFinite(v) && process.env[LIMITS[k].env] !== undefined ? v : LIMITS[k].def;
};

let admin: SupabaseClient | null = null;
function db(): SupabaseClient | null {
  // tests inject an in-memory database here (tests/security-phase4-ai.test.ts); never set in production
  const injected = (globalThis as any).__DP_TEST_QUOTA_DB__;
  if (injected) return injected;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  if (!admin) admin = createClient(url, key, { auth: { persistSession: false } });
  return admin;
}

/** The signed-in user behind a request, or null (access-code callers share one bucket). */
export async function requestUser(req: Request): Promise<string | null> {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const sb = db();
  if (!token || !sb) return null;
  const { data } = await sb.auth.getUser(token);
  return data.user?.id ?? null;
}

const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); };

export async function usedThisMonth(userId: string | null, kind: UsageKind): Promise<number | null> {
  const sb = db();
  if (!sb) return null;
  let q = sb.from('usage').select('*').eq('kind', kind).gte('created_at', monthStart());
  q = userId ? q.eq('user_id', userId) : q.is('user_id', null);
  const { data, error } = await q;
  if (error) { console.warn('[quota] usage table unavailable:', error.message); return null; }
  return (data ?? []).filter((r: any) => r.status !== 'released').reduce((s: number, r: any) => s + Number(r.units || 0), 0);
}

/** Per-user protection besides the monthly quota (0 = off). */
const GUARDS: Record<UsageKind, { concurrentEnv: string; concurrent: number; perMinuteEnv: string; perMinute: number }> = {
  video: { concurrentEnv: 'LIMIT_CONCURRENT_VIDEO', concurrent: 3, perMinuteEnv: 'LIMIT_PER_MINUTE_VIDEO', perMinute: 10 },
  image: { concurrentEnv: 'LIMIT_CONCURRENT_IMAGE', concurrent: 4, perMinuteEnv: 'LIMIT_PER_MINUTE_IMAGE', perMinute: 20 },
  voice: { concurrentEnv: 'LIMIT_CONCURRENT_VOICE', concurrent: 4, perMinuteEnv: 'LIMIT_PER_MINUTE_VOICE', perMinute: 40 },
  transcribe: { concurrentEnv: 'LIMIT_CONCURRENT_TRANSCRIBE', concurrent: 3, perMinuteEnv: 'LIMIT_PER_MINUTE_TRANSCRIBE', perMinute: 15 },
  text: { concurrentEnv: 'LIMIT_CONCURRENT_TEXT', concurrent: 6, perMinuteEnv: 'LIMIT_PER_MINUTE_TEXT', perMinute: 30 },
  render: { concurrentEnv: 'LIMIT_CONCURRENT_RENDER', concurrent: 1, perMinuteEnv: 'LIMIT_PER_MINUTE_RENDER', perMinute: 4 },
};
const envInt = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] !== undefined && Number.isFinite(v) ? Math.max(0, Math.round(v)) : def;
};

/**
 * A slot reserved before spending. id is the usage row; null when the database functions
 * are not installed yet (then the older check-then-record path runs, see legacy).
 */
export interface Reservation { id: string | null; userId: string | null; kind: UsageKind; units: number; legacy?: boolean;
  /** 2.157.0: the hold of the call's estimate on the monthly AI cap (ai_spend_check) — released by commitUsage / releaseUsage */
  holdId?: string | null }

const MISSING_FN = /reserve_usage|PGRST202|42883|function .* does not exist|schema cache/i;

/**
 * Call before spending. Reserves the units atomically (one transaction, per-user lock), so
 * requests sent together cannot slip past the monthly quota, the number of jobs running at
 * once, or the per-minute limit. Returns { denied } with a ready 429 response, or { reservation }.
 * Afterwards call commitUsage (the provider accepted the job) or releaseUsage (it failed first).
 * 2.157.0: first the monthly dollar caps of the business and of the platform (ai/spend.ts — ai_spend_check; before migration
 * 9200 it lets everything through). The business: o.business when the route knows it, else the user's working business — a
 * lookup that fails (not "no business") refuses the call (503): the business's cap is never skipped because the database did
 * not answer. The estimate (estimateUsd) is held while the call runs; commitUsage / releaseUsage release it.
 * (A super admin working inside a customer's business is charged to that business — the business they work in.)
 */
export async function reserveUsage(userId: string | null, kind: UsageKind, units: number, meta: Record<string, unknown> = {},
  o: { business?: string | null; estimateUsd?: number } = {}):
  Promise<{ denied: NextResponse; reservation?: undefined } | { denied?: undefined; reservation: Reservation }> {
  const sb = db();
  if (!sb) return { reservation: { id: null, userId, kind, units, legacy: true } };
  // 2.157.0 (migration 9200): the business's and the platform's monthly dollars first — the per-user quota below stays as it was
  const { spendGate, estimateUsd, releaseHold } = await import('./ai/spend');
  let business: string | null = o.business ?? null;
  if (o.business === undefined && userId) {
    const { businessLookup } = await import('./business');
    const found = await businessLookup(userId).catch(() => ({ business: null, error: true }));
    if (found.error) return { denied: NextResponse.json({ code: 'quota_unavailable', message: 'לא ניתן לבדוק את המכסה כרגע. נסו שוב בעוד רגע.' }, { status: 503 }) };
    business = found.business;
  }
  const gate = await spendGate(sb, business, o.estimateUsd ?? estimateUsd(kind, units, meta));
  if (gate.denied) return { denied: gate.denied };
  const holdId = gate.check?.hold_id ?? null;
  // refused below (the per-user quota) or failed: the hold goes at once
  const refuse = async (denied: NextResponse) => { await releaseHold(sb, holdId); return { denied }; };
  const g = GUARDS[kind];
  const { data, error } = await sb.rpc('reserve_usage', {
    p_user: userId, p_kind: kind, p_units: units, p_limit: limitFor(kind),
    p_max_concurrent: envInt(g.concurrentEnv, g.concurrent), p_max_per_minute: envInt(g.perMinuteEnv, g.perMinute), p_meta: meta,
  });
  if (error) {
    if (MISSING_FN.test(`${error.code} ${error.message}`)) {
      console.warn('[quota] reserve_usage missing — run supabase/migrations/20261001000300. Falling back to the old check.');
      const over = await legacyDenied(userId, kind, units);
      return over ? refuse(over) : { reservation: { id: null, userId, kind, units, legacy: true, holdId } };
    }
    console.error('[quota] reserve failed:', error.message);
    return refuse(NextResponse.json({ code: 'quota_unavailable', message: 'לא ניתן לבדוק את המכסה כרגע. נסו שוב בעוד רגע.' }, { status: 503 }));
  }
  const r = data as { ok: boolean; id?: string; reason?: string; used?: number; limit?: number; max?: number };
  if (r.ok && r.id) return { reservation: { id: r.id, userId, kind, units, holdId } };
  if (r.reason === 'quota_exceeded') {
    return refuse(NextResponse.json({
      code: 'quota_exceeded', kind, limit: r.limit, used: r.used, requested: units,
      message: `הגעתם למכסה החודשית: ${Math.round(Number(r.used ?? 0))} מתוך ${r.limit} ${LIMITS[kind].unit}.`,
    }, { status: 429 }));
  }
  if (r.reason === 'too_many_running') {
    return refuse(NextResponse.json({ code: 'too_many_running', kind, max: r.max,
      message: `כבר רצות ${r.max} יצירות במקביל. חכו שאחת תסתיים ונסו שוב.` }, { status: 429 }));
  }
  if (r.reason === 'rate_limited') {
    return refuse(NextResponse.json({ code: 'rate_limited', kind, max: r.max,
      message: 'יותר מדי בקשות בדקה האחרונה. נסו שוב בעוד רגע.' }, { status: 429 }));
  }
  return refuse(NextResponse.json({ code: 'bad_request', message: r.reason ?? 'refused' }, { status: 400 }));
}

/** 2.157.0: the call is over — its hold on the monthly AI cap goes (best effort, never blocking; ai/spend.ts releaseHold) */
async function releaseSpendHold(r: Reservation) {
  if (!r.holdId) return;
  const sb = db();
  if (!sb) return;
  const { releaseHold } = await import('./ai/spend');
  await releaseHold(sb, r.holdId);
  r.holdId = null;
}

/**
 * The provider accepted the job. status 'running' for jobs that finish later (video — closed
 * by finishUsage when its status is polled), 'done' for the rest. Cost is computed on the server.
 */
export async function commitUsage(r: Reservation, o: { status: 'running' | 'done'; costUsd: number; requestId?: string; meta?: Record<string, unknown> }) {
  const sb = db();
  if (!sb) return;
  try {
    if (r.legacy || !r.id) { await legacyRecord(r.userId, r.kind, r.units, o.costUsd, { ...(o.meta ?? {}), ...(o.requestId ? { requestId: o.requestId } : {}) }); return; }
    const { error } = await sb.rpc('commit_usage', { p_id: r.id, p_status: o.status, p_cost: o.costUsd, p_request_id: o.requestId ?? null, p_meta: o.meta ?? {} });
    if (error) console.warn('[quota] commit failed:', error.message);
  } finally {
    // the provider has the call (its ledger row is written with it): the hold no longer counts — the database keeps counting
    // a hold released after its check read the ledger, so the call is never counted as nothing
    await releaseSpendHold(r);
  }
}

/** The job failed before the provider accepted it: the units go back. Never throws. */
export async function releaseUsage(r: Reservation, reason: string) {
  const sb = db();
  if (!sb) return;
  await releaseSpendHold(r);   // the call failed: its estimate no longer holds a part of the cap
  if (r.legacy || !r.id) return;
  const { error } = await sb.rpc('release_usage', { p_id: r.id, p_reason: reason.slice(0, 200) });
  if (error) console.warn('[quota] release failed:', error.message);
}

/**
 * A running job ended. refund: the provider dropped it before billing (cancelled in queue, failed).
 * 2.154.0: the caller's (userId — null for the shared bucket of the access code): a job id of someone else's job closes
 * nothing (finish_usage itself matches the job id only).
 */
export async function finishUsage(requestId: string, ok: boolean, refund: boolean, userId: string | null) {
  const sb = db();
  if (!sb || !requestId) return;
  let own = sb.from('usage').select('id').eq('request_id', requestId).limit(1);
  own = userId ? own.eq('user_id', userId) : own.is('user_id', null);
  const { data: mine, error: ownErr } = await own;
  if (ownErr) { if (!/request_id/.test(ownErr.message)) console.warn('[quota] finish check failed:', ownErr.message); return; }
  if (!mine?.length) return;
  const { error } = await sb.rpc('finish_usage', { p_request_id: requestId, p_ok: ok, p_refund: refund });
  if (error && !MISSING_FN.test(`${error.code} ${error.message}`)) console.warn('[quota] finish failed:', error.message);
}

/** Cancelled while still queued, so nothing was billed. */
export async function refundUsage(userId: string | null, requestId: string) {
  await finishUsage(requestId, false, true, userId);
  const sb = db();
  if (!sb) return;
  // rows written before the reservation functions existed
  let q = sb.from('usage').delete().eq('kind', 'video').eq('meta->>requestId', requestId).is('request_id', null);
  q = userId ? q.eq('user_id', userId) : q.is('user_id', null);
  const { error } = await q;
  if (error && !/request_id/.test(error.message)) console.warn('[quota] refund failed:', error.message);
}

// ------------------------------------------------ before migration 300 is installed --
async function legacyDenied(userId: string | null, kind: UsageKind, units: number) {
  const limit = limitFor(kind);
  if (!limit) return null;
  const used = await usedThisMonth(userId, kind);
  if (used === null || used + units <= limit) return null;
  return NextResponse.json({
    code: 'quota_exceeded', kind, limit, used, requested: units,
    message: `הגעתם למכסה החודשית: ${Math.round(used)} מתוך ${limit} ${LIMITS[kind].unit}.`,
  }, { status: 429 });
}
async function legacyRecord(userId: string | null, kind: UsageKind, units: number, costUsd: number, meta: Record<string, unknown>) {
  const sb = db();
  if (!sb || !(units > 0)) return;
  const { error } = await sb.from('usage').insert({ user_id: userId, kind, units, cost_usd: costUsd, meta });
  if (error) console.warn('[quota] could not record usage:', error.message);
}
