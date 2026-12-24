import type { SupabaseClient } from '@supabase/supabase-js';
import { fnMissing } from './fn-missing';
import { cardPhoneOk } from '@/features/links/factor';
import type { LinkKind } from '@/features/links/factor';

/**
 * 2.157.0 (migration 20261224009200 — the owner's decision of 24.12.2026) — a sensitive link (/hc, /f, /join) to someone with no
 * phone on the card: the staff are asked "לאיזה מספר נשלח הקישור?", and right after the link is made the server records the
 * number it is sent to as the link's second factor (link_factor_set — only the hash of its last 4 digits is kept). A link the
 * factor could not be set on is NOT handed out: the caller cancels it and answers with the error. The phone is never logged.
 */

export { cardPhoneOk };

/**
 * the factor of a link just made, from the number the staff typed: 'ok'; 'legacy' — before migration 9200 (link_factor_set is
 * not there; the link works as it did, with no factor); 'failed' — anything else (do not hand the link out).
 */
export async function setLinkPhone(db: Pick<SupabaseClient, 'rpc'>, kind: LinkKind, tokenHash: string, phone: string): Promise<'ok' | 'legacy' | 'failed'> {
  try {
    const { data, error } = await db.rpc('link_factor_set', { p_kind: kind, p_token_hash: tokenHash, p_factor: 'phone4', p_value: phone });
    if (error) {
      if (fnMissing(error, 'link_factor_set')) return 'legacy';
      console.error('[link-factor-set]', kind, String((error as { code?: string }).code ?? 'error').slice(0, 40));
      return 'failed';
    }
    if ((data as { ok?: boolean } | null)?.ok === true) return 'ok';
    console.error('[link-factor-set]', kind, String((data as { reason?: string } | null)?.reason ?? 'bad_answer').slice(0, 40));
    return 'failed';
  } catch (e: any) {
    console.error('[link-factor-set]', kind, e?.name ?? 'error');
    return 'failed';
  }
}
