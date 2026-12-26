'use client';
import { useEffect, useId, useState } from 'react';
import { isCloudConfigured } from '@/lib/supabase/client';
import { useApp } from '@/lib/store';
import { authHeaders } from '@/lib/services/http';
import { loadLedgerMe } from './ledger-data';

/**
 * 2.159.0 — "delete from everyone" (the owner's decision, 27.12.2026): deleting a client keeps her name in the staff's
 * end-of-day lines, unless the owner ticks this box — then the name is taken off them first (client.scrub), and a failure stops
 * the deletion. Shown only to the owner of a business that has "סגירת יום" on (me.enabled && me.isOwner); everyone else sees
 * the deletion exactly as before.
 */
let cached: { key: string; at: number; owner: Promise<boolean> } | null = null;
/** is the user the owner of the business she works in, with "סגירת יום" on — asked once a minute at most for the same user and
 *  business (a switch of business or user asks again); any failure = no */
export function ledgerOwner(): Promise<boolean> {
  if (!isCloudConfigured) return Promise.resolve(false);
  const { userId, businessId } = useApp.getState();
  const key = `${userId ?? ''}:${businessId ?? ''}`;
  if (cached && cached.key === key && Date.now() - cached.at < 60_000) return cached.owner;
  const owner = loadLedgerMe().then((r) => r.ok && r.data.enabled === true && r.data.isOwner === true).catch(() => false);
  cached = { key, at: Date.now(), owner };
  return owner;
}

/** asked only while `active` (the deletion's confirmation is open) */
export function useLedgerOwner(active: boolean) {
  const [owner, setOwner] = useState(false);
  useEffect(() => {
    if (!active) return;
    let live = true;
    void ledgerOwner().then((x) => { if (live) setOwner(x); });
    return () => { live = false; };
  }, [active]);
  return owner;
}

/** the client file's purge: the card and the calendar stay — the name comes off the staff's lines only */
export const PURGE_SCRUB_LABEL = 'למחוק את השם גם מהרישומים של הצוות (סגירת יום)';
export const PURGE_SCRUB_HINT = 'התורים ביומן והכרטיס נשארים';
/** deleting the contact: the staff's lines and the calendar (client_delete_as with p_scrub) */
export const DELETE_SCRUB_LABEL = 'למחוק גם מהרישומים של הצוות ומהיומן';
export const DELETE_SCRUB_HINT = "בתורים ביומן (גם עתידיים) השם יוחלף ב'לקוח/ה שנמחק/ה' והטלפון יימחק";

export function ScrubCheckbox({ checked, onChange, disabled, label, hint }: {
  checked: boolean; onChange: (on: boolean) => void; disabled?: boolean; label: string; hint: string;
}) {
  const id = useId();
  return (
    <div className="mb-2">
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={checked} disabled={disabled} aria-describedby={id} onChange={(e) => onChange(e.target.checked)} />
        <span>{label}</span>
      </label>
      <p id={id} className="text-xs text-ink-2">{hint}</p>
    </div>
  );
}

let ready: { key: string; at: number; ok: Promise<boolean> } | null = null;
/** is /api/leads/delete working (client_delete_as in the database, migration 9410)? — per user and business, a minute at most */
export function deleteRouteReady(): Promise<boolean> {
  if (!isCloudConfigured) return Promise.resolve(false);
  const { userId, businessId } = useApp.getState();
  const key = `${userId ?? ''}:${businessId ?? ''}`;
  if (ready && ready.key === key && Date.now() - ready.at < 60_000) return ready.ok;
  const ok = (async () => {
    try {
      const r = await fetch('/api/leads/delete', { headers: await authHeaders() });
      const j = await r.json().catch(() => null);
      return r.ok && j?.ready === true;
    } catch { return false; }
  })();
  ready = { key, at: Date.now(), ok };
  return ok;
}

/** the contact's deletion through the server — the answer's Hebrew message on a refusal */
export async function deleteContact(id: string, scrubLedger: boolean): Promise<{ ok: true } | { ok: false; code: string; error: string }> {
  try {
    const r = await fetch('/api/leads/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify({ id, scrubLedger }) });
    const j = await r.json().catch(() => null);
    return r.ok ? { ok: true } : { ok: false, code: String(j?.code ?? ''), error: String(j?.message ?? 'הפעולה נכשלה. נסו שוב.') };
  } catch { return { ok: false, code: 'offline', error: 'אין חיבור כרגע — נסו שוב.' }; }
}

/**
 * what the screen does with the server's answer to a contact's deletion: 'done' — off the screen and closed (also "not found":
 * already deleted, e.g. a lost answer and a retry); 'fallback' — 9410 not there after all, the browser's deletion as before
 * (only without the scrub); otherwise the message, nothing removed
 */
export function deleteOutcome(r: { ok: true } | { ok: false; code: string; error: string }, scrub: boolean): 'done' | 'fallback' | { error: string } {
  if (r.ok || r.code === 'client_not_found') return 'done';
  if (r.code === 'not_ready' && !scrub) return 'fallback';
  return { error: `${r.error}${r.code === 'client_has_journal' || r.code === 'client_has_records' ? '' : ' איש הקשר לא נמחק.'}` };
}
