import type { SupabaseClient } from '@supabase/supabase-js';
import { factorMessage, factorStatus, isFactorAnswer, type FactorAnswer, type LinkKind } from '@/features/links/factor';
import { fnMissing } from './fn-missing';

/**
 * 2.157.0 — the links' second factor on the server (migration 20261224009200, `link_factor_check`). Every public route of /hc,
 * /f and /join asks here before it serves anything personal:
 *   checkFactor(db, kind, tokenHash, null)    → 'ask' (or the link's state) — nothing is counted
 *   checkFactor(db, kind, tokenHash, answer)  → 'ok' (one opening counted) / 'wrong' (counted; the 5th locks) / …
 * The answer comes only from the request's body, never from the address.
 *
 * Before the migration (PGRST202, or 42883 naming link_factor_check itself — fn-missing.ts) the answer is { legacy: true }: the
 * route behaves as it did before 2.157.0, so the code is safe to deploy first. Any other failure is { error } — the route refuses
 * (503), never serves.
 */
export type FactorOutcome = { legacy: true } | { legacy?: false; answer: FactorAnswer } | { legacy?: false; error: true };

export async function checkFactor(db: Pick<SupabaseClient, 'rpc'>, kind: LinkKind, tokenHash: string, answer: string | null): Promise<FactorOutcome> {
  try {
    const { data, error } = await db.rpc('link_factor_check', { p_kind: kind, p_token_hash: tokenHash, p_answer: answer });
    if (error) {
      if (fnMissing(error, 'link_factor_check')) return { legacy: true };
      console.error('[link-factor]', kind, String((error as { code?: string }).code ?? 'error').slice(0, 40));
      return { error: true };
    }
    if (!isFactorAnswer(data)) { console.error('[link-factor]', kind, 'bad_answer_shape'); return { error: true }; }
    return { answer: data };
  } catch (e: any) {
    console.error('[link-factor]', kind, e?.name ?? 'error');
    return { error: true };
  }
}

const noStore = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer' };

/** the refusal of a link that is not 'ok' (or not 'ask' on a first look): its code, the Hebrew words, how many tries are left */
export function factorRefusal(a: FactorAnswer): Response {
  return Response.json({
    code: a.result, message: factorMessage(a.result, a.attempts_left, a.factor ?? null),
    factor: a.factor ?? null, attemptsLeft: a.attempts_left ?? null,
  }, { status: factorStatus(a.result), headers: noStore });
}
export const factorUnavailable = () => Response.json({ code: 'unavailable', message: 'לא ניתן לבדוק את הקישור כרגע. נסו שוב בעוד רגע.' }, { status: 503, headers: noStore });

/** the first look (no answer): what the page shows — the question, or the state of the link */
export const askOf = (a: FactorAnswer) => (a.result === 'ask' && a.factor ? { factor: a.factor, attemptsLeft: Math.max(0, Number(a.attempts_left ?? 0)) } : null);

/** the answer in a JSON body ({ answer }) — never the address. null: none sent */
export async function answerFromJson(req: Request): Promise<{ body: any; answer: string | null }> {
  let body: any = null;
  try { body = await req.json(); } catch { body = null; }
  const a = body && typeof body.answer === 'string' ? body.answer.trim().slice(0, 320) : '';
  return { body, answer: a || null };
}
