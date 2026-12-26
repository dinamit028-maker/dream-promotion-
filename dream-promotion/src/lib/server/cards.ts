import { NextResponse } from 'next/server';
import { failed } from './fail';
import { cardError } from '@/features/client-file/cards';

/**
 * 2.158.0 — the punch cards' routes (migration 20261226009300): how a refusal of the database is answered. A function that is
 * not there yet (before 9300) → 404 not_ready (the card shows nothing); 42501 → 403 in Hebrew; a refusal the screen can
 * explain (its message starts with a known code) → 400 in Hebrew; anything else → the generic message (lib/server/fail.ts),
 * the details in the server log only.
 */
export const CARDS_NOT_READY = { code: 'not_ready', message: 'הכרטיסיות עוד לא הופעלו במערכת.' } as const;
export const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
export const bad = (message: string, code = 'bad_request', status = 400) => json(status, { code, message });
export const missingFn = (e: { code?: string } | null | undefined) => Boolean(e && (e.code === 'PGRST202' || e.code === '42883'));
const KNOWN = /package_services_sale|package_services|package_record_document|package_cancelled|cancelled package does not change|package_id|package_price|session_params|session_cancelled|cancelled session does not change|client_packages_valid_check|sessions_total|btrim\(name\)/;

export function dbRefusal(where: string, e: { code?: string; message?: string } | null | undefined) {
  if (missingFn(e)) return json(404, CARDS_NOT_READY);
  if (e?.code === '42501' || /not allowed/.test(String(e?.message ?? ''))) return bad(cardError(e), 'not_allowed', 403);
  if (KNOWN.test(String(e?.message ?? ''))) return bad(cardError(e), 'refused', 400);
  return failed(where, e);
}
