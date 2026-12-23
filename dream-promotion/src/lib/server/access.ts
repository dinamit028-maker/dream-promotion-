import { NextResponse } from 'next/server';
import { blockedFor } from './business';
import { safeEqual } from './secret-check';

const SB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SB_ANON = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Gate for every paid call (AI, images, video, voice, transcription).
 * Passes when EITHER the request carries a valid signed-in user session
 * OR the APP_ACCESS_CODE header matches (when one is set — never in production, 2.154.0).
 * With accounts configured (Supabase), a session or the code is ALWAYS required — before,
 * leaving APP_ACCESS_CODE empty left these endpoints open to anyone on the internet, spending
 * the owner's AI credit. Only a local copy without Supabase and without a code stays open.
 * A signed-in user whose business is locked is refused (403 business_locked), and so is a register-only
 * member ("קופאי/ת" — 403 register_only). A calendar member ("יומן ולידים", 2.109) too — but for `calendar` calls: the ones
 * of the client's card (2.111: the follow-up message), which the owner of the system opened for them (31.10.2026).
 */
/**
 * 2.154.0: APP_ACCESS_CODE is for a local or preview copy only — in production (VERCEL_ENV=production) it is ignored
 * completely, as if it were not set: only a signed-in session passes there. Elsewhere it is compared in constant time.
 */
export function accessCodeOf(env: Record<string, string | undefined> = process.env): string | undefined {
  if (env.VERCEL_ENV === 'production') return undefined;
  return env.APP_ACCESS_CODE || undefined;
}

export async function accessDenied(req: Request, opts: { calendar?: boolean } = {}) {
  const code = accessCodeOf();
  if (code && safeEqual(req.headers.get('x-access-code') ?? '', code)) return null;
  // local demo: no accounts, no code — never in production (2.154.0: there the code is ignored, so this would open everything)
  if (!code && !(SB_URL && SB_ANON) && process.env.VERCEL_ENV !== 'production') return null;

  const auth = req.headers.get('authorization');
  if (auth?.startsWith('Bearer ') && SB_URL && SB_ANON) {
    try {
      const r = await fetch(`${SB_URL}/auth/v1/user`, { headers: { Authorization: auth, apikey: SB_ANON }, cache: 'no-store' });
      if (r.ok) {
        const id = (await r.json().catch(() => null))?.id;
        // a locked business spends nothing (stage 5) — the super admin is never locked out; a cashier sells only
        const blocked = id ? await blockedFor(String(id)) : null;
        // 2.115: "יומן בלבד" — the same calls as "יומן ולידים" (the card's follow-up)
        if (blocked && !(opts.calendar && (blocked.code === 'calendar_only' || blocked.code === 'agenda_only'))) return NextResponse.json(blocked, { status: 403 });
        return null;
      }
    } catch { /* fall through to 401 */ }
  }
  return NextResponse.json(
    { code: 'access_denied', message: 'Not signed in and no valid access code' },
    { status: 401 },
  );
}
