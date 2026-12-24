/**
 * 2.157.0 — the AI caps in admin → "עסקים" (migration 20261224009200, ai_cap_set): the rule of a cap the super admin types, the
 * same as the database's (more than $0 and up to $100,000, two decimals; empty — back to the default), and its line on the card.
 */
export const DEFAULT_BUSINESS_CAP = 20;
export const PLATFORM_CAP = 150;

/** null — the default; a number — more than 0 and up to 100000. The problem in Hebrew, or null */
export function capProblem(cap: number | null): string | null {
  if (cap === null) return null;
  if (!Number.isFinite(cap) || cap <= 0 || cap > 100_000) return 'תקרה בדולרים: יותר מ-0 ועד 100,000 (ריק = ברירת המחדל, $20).';
  return null;
}
/** what the super admin typed: '' → null (the default); "35" / "35.5" / "$35" → 35.5; anything else → NaN (refused) */
export const parseCap = (v: string): number | null => {
  const t = v.replace(/[$\s,]/g, '');
  return t === '' ? null : /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : Number.NaN;
};
export const usd = (n: number) => `$${(Math.round(n * 100) / 100).toFixed(2)}`;
/** "$12.40 מתוך $20.00 (62%)" — and whether it is near (80%+) or over the cap. `parts` — the amounts alone, for the screen to
 *  isolate each one left-to-right (<bdi dir="ltr">) inside the Hebrew line; held — the calls running now (shown when there are) */
export function capLine(a: { spent: number; cap: number; pct: number; custom: boolean; held?: number }): {
  text: string; tone: 'ok' | 'warn' | 'over'; parts: { spent: string; cap: string; pct: string; held: string | null; custom: boolean };
} {
  const tone = a.pct >= 100 ? 'over' : a.pct >= 80 ? 'warn' : 'ok';
  const held = a.held && a.held > 0 ? usd(a.held) : null;
  const parts = { spent: usd(a.spent), cap: usd(a.cap), pct: `${Math.round(a.pct)}%`, held, custom: a.custom };
  return { text: `${parts.spent} מתוך ${parts.cap} (${parts.pct})${held ? ` · ${held} בקריאות שרצות עכשיו` : ''}${a.custom ? ' · תקרה מיוחדת' : ''}`, tone, parts };
}
