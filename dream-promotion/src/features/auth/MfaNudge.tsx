'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { ShieldCheck } from '@/components/ui/Icon';
import { NUDGE_TEXT, SECURITY_HREF, showMfaNudge, verifiedTotp } from './mfa';

/**
 * 2.156.0: the super admin's banner (home screen and /admin) until two-step sign-in is on. A recommendation only — nobody
 * is forced (no one is locked out); the database / server rule applies once a factor exists.
 */
export function MfaNudge({ superAdmin, path }: { superAdmin: boolean; path: string }) {
  const [hasFactor, setHasFactor] = useState<boolean | null>(null);
  useEffect(() => {
    if (!superAdmin) return;
    let alive = true;
    supabase().auth.mfa.listFactors()
      .then(({ data, error }) => { if (alive) setHasFactor(error ? null : verifiedTotp(data as any).length > 0); })
      .catch(() => { if (alive) setHasFactor(null); });
    return () => { alive = false; };
  }, [superAdmin, path]);
  if (!showMfaNudge({ superAdmin, hasFactor, path })) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-(--warn) bg-(--warn-soft) p-3 text-sm font-semibold text-warn">
      <ShieldCheck size={22} weight="fill" aria-hidden className="shrink-0" />
      <span className="min-w-0 flex-1">{NUDGE_TEXT}</span>
      <Link href={SECURITY_HREF} className="inline-flex min-h-11 items-center rounded-full bg-surface px-4 text-ink underline-offset-2 hover:underline">
        להפעלה עכשיו
      </Link>
    </div>
  );
}
