import { NextResponse } from 'next/server';
import { userFromRequest } from './admin';
import { isSuperAdmin, memberAccess, memberRole, userLocked, workBusiness, LOCKED } from './business';
import { failed } from './fail';
import { isUuid } from '@/features/client-file/photos';
import { ledgerRefusal, LEDGER_NOT_ALLOWED } from '@/features/staff-ledger/ledger';

/**
 * 2.159.0 — "סגירת יום" on the server (migration 20261227009400). The user is the session's, the business the one the user
 * works in NOW (workBusiness) — never one sent by the browser; the database decides again in every staff_ledger_*_as
 * (owner = role owner + access full; self = the practitioner whose lead_staff.member_user_id is the user; anyone else 42501).
 * A calendar / agenda member is let through to the database here on purpose: blockedFor / financeCaller refuse them (this is
 * not the business's money — an internal record of the practitioner's own), so this route has its own caller, as
 * packageCardsCaller. Never a cashier ('register', also memberAccess failing closed) and never a viewer.
 */
export type LedgerCaller =
  | { ok: true; userId: string; business: string }
  | { ok: false; status: number; body: { code: string; message: string } };

export const LEDGER_NOT_READY = { code: 'not_ready', message: 'סגירת יום עוד לא הופעלה במערכת.' } as const;
export const LEDGER_NO_ACCESS = { code: 'no_access', message: LEDGER_NOT_ALLOWED } as const;

export async function staffLedgerCaller(req: Request): Promise<LedgerCaller> {
  const userId = await userFromRequest(req);
  if (!userId) return { ok: false, status: 401, body: { code: 'no_session', message: 'צריך להתחבר מחדש.' } };
  if (await userLocked(userId)) return { ok: false, status: 403, body: LOCKED };
  const business = await workBusiness(userId);
  if (!isUuid(business)) return { ok: false, status: 403, body: { code: 'no_business', message: 'החשבון לא משויך לעסק.' } };
  if ((await memberAccess(userId, business)) === 'register') return { ok: false, status: 403, body: LEDGER_NO_ACCESS };
  // a viewer neither reads nor writes it (the record is the owner's and the practitioner's only)
  if (!(await isSuperAdmin(userId)) && (await memberRole(userId, business)) === 'viewer') return { ok: false, status: 403, body: LEDGER_NO_ACCESS };
  return { ok: true, userId, business };
}

export const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
export const bad = (message: string, code = 'bad_request', status = 400) => json(status, { code, message });
/** a function or table that is not there yet: before 9400 */
export const ledgerMissing = (e: { code?: string } | null | undefined) =>
  Boolean(e && (e.code === 'PGRST202' || e.code === '42883' || e.code === '42P01' || e.code === 'PGRST205'));

/**
 * How a refusal of the database is answered: before 9400 → 404 not_ready (the screen shows no entry); 42501 → 403 in Hebrew;
 * a refusal the screen can explain (a known code) → 400 in Hebrew; anything else → the generic message (lib/server/fail.ts),
 * the details in the server log only.
 */
export function ledgerDbRefusal(where: string, e: { code?: string; message?: string } | null | undefined) {
  if (ledgerMissing(e)) return json(404, LEDGER_NOT_READY);
  const he = ledgerRefusal(e);
  if (he === LEDGER_NOT_ALLOWED) return bad(he, 'not_allowed', 403);
  if (he) return bad(he, 'refused', 400);
  return failed(where, e);
}
