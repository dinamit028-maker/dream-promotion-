'use client';
import { useEffect, useState } from 'react';
import { isCloudConfigured } from '@/lib/supabase/client';
import { signOutEverywhere } from '@/lib/session';
import { MfaChallenge } from './MfaChallenge';
import { sessionNeedsCode } from './session-aal';

/**
 * 2.156.0: a screen outside the app's shell (the wizard, /onboarding) — a session whose code of two-step sign-in was not
 * entered yet (also one restored on reload) sees the code screen only, as in AppShell; the screen itself opens after it.
 */
export function CodeGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState<'checking' | 'code' | 'open'>(isCloudConfigured ? 'checking' : 'open');
  useEffect(() => {
    if (!isCloudConfigured) return;
    let alive = true;
    void sessionNeedsCode().then((need) => { if (alive) setState(need ? 'code' : 'open'); });
    return () => { alive = false; };
  }, []);
  if (state === 'open') return <>{children}</>;
  if (state === 'checking') {
    return <div className="flex min-h-screen items-center justify-center gap-3 text-muted"><span className="spinner" aria-hidden />טוען את החשבון…</div>;
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-bg p-6">
      <div className="w-full max-w-md rounded-lg border border-line bg-(--glass) p-6 shadow-sm">
        <MfaChallenge onSignOut={() => void signOutEverywhere()} onDone={() => setState('open')} />
      </div>
    </main>
  );
}
