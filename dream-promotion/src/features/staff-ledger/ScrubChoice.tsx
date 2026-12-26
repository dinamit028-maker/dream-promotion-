'use client';
import { useEffect, useState } from 'react';
import { isCloudConfigured } from '@/lib/supabase/client';
import { useApp } from '@/lib/store';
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

export const SCRUB_LABEL = 'למחוק גם מהרישומים של הצוות (סגירת יום)';

export function ScrubCheckbox({ checked, onChange, disabled }: { checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className="mb-2 flex min-h-11 cursor-pointer items-center gap-2 text-sm">
      <input type="checkbox" className="h-5 w-5 shrink-0" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{SCRUB_LABEL}</span>
    </label>
  );
}
