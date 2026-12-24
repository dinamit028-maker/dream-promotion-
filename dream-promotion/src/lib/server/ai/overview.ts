import type { SupabaseClient } from '@supabase/supabase-js';
import { fnMissing } from '../fn-missing';

/**
 * 2.157.0 (migration 20261224009200) — this month's AI spend for the super admin's screen, every business in ONE read
 * (ai_spend_overview: the same sums the gate counts — spent and held — with no lock and nothing reserved).
 * 'missing' — before the migration; 'error' — any other failure (never taken as "no migration").
 */
export interface Overview {
  month: string; alertPct: number; defaultCap: number;
  platform: { spent: number; held: number; cap: number; pct: number } | null;
  businesses: Record<string, { spent: number; held: number; cap: number; pct: number; custom: boolean }>;
}
const num = (x: unknown) => (Number.isFinite(Number(x)) ? Number(x) : 0);

export async function readOverview(db: Pick<SupabaseClient, 'rpc'>, month: string | null = null): Promise<Overview | 'missing' | 'error'> {
  let data: unknown, error: { code?: string; message?: string } | null = null;
  try { ({ data, error } = await db.rpc('ai_spend_overview', { p_month: month })); }
  catch { return 'error'; }
  if (error) return fnMissing(error, 'ai_spend_overview') ? 'missing' : 'error';
  const o = (data ?? {}) as { month?: string; alert_pct?: number; default_cap?: number; platform?: Record<string, unknown> | null;
    businesses?: { id: string; spent: unknown; held: unknown; cap: unknown; custom: unknown; pct: unknown }[] };
  const businesses: Overview['businesses'] = {};
  for (const b of Array.isArray(o.businesses) ? o.businesses : []) {
    if (b?.id) businesses[b.id] = { spent: num(b.spent), held: num(b.held), cap: num(b.cap), pct: num(b.pct), custom: Boolean(b.custom) };
  }
  const p = o.platform;
  return { month: String(o.month ?? ''), alertPct: num(o.alert_pct ?? 80), defaultCap: num(o.default_cap ?? 20),
    platform: p ? { spent: num(p.spent), held: num(p.held), cap: num(p.cap), pct: num(p.pct) } : null, businesses };
}
