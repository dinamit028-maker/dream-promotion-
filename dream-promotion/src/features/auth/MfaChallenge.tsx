'use client';
import { useEffect, useId, useState } from 'react';
import { supabase } from '@/lib/supabase/client';
import { Button, Field, Input } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { ShieldCheck } from '@/components/ui/Icon';
import { AUTH_APPS_HE, CODE_LENGTH, cleanCode, codeReady, explainMfaError, verifiedTotp } from './mfa';

/**
 * 2.156.0: the code screen after the password (and on a reload whose session did not enter the code yet).
 * verify() replaces the session with an aal2 one — every later request (authHeaders reads getSession) carries it.
 */
export function MfaChallenge({ onDone, onSignOut, title = 'אימות דו-שלבי' }: { onDone: () => void; onSignOut: () => void; title?: string }) {
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const inputId = useId();
  const focus = () => setTimeout(() => (document.getElementById(inputId) as HTMLInputElement | null)?.focus(), 0);

  useEffect(() => {
    let alive = true;
    supabase().auth.mfa.listFactors().then(({ data, error }) => {
      if (!alive) return;
      setLoading(false);
      if (error) { setError(explainMfaError(error)); return; }
      const f = verifiedTotp(data as any)[0];
      if (!f) { setError('לא נמצא אימות דו-שלבי בחשבון. התנתקו והתחברו מחדש.'); return; }
      setFactorId(f.id);
      focus();
    }, (e) => { if (alive) { setLoading(false); setError(explainMfaError(e)); } });
    return () => { alive = false; };
  }, []);

  async function verify() {
    if (!factorId || !codeReady(code) || busy) return;
    setBusy(true); setError(null);
    try {
      const { error } = await supabase().auth.mfa.challengeAndVerify({ factorId, code });
      if (error) throw error;
      onDone();
    } catch (e: any) {
      setError(explainMfaError(e));
      setCode('');
      focus();
    } finally { setBusy(false); }
  }

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <ShieldCheck size={26} weight="fill" aria-hidden className="text-primary" />
        <h1 className="font-display text-2xl font-extrabold">{title}</h1>
      </div>
      <p className="mb-5 text-sm text-muted">
        פתחו את אפליקציית האימות בטלפון ({AUTH_APPS_HE}) והקלידו את הקוד בן 6 הספרות שמופיע בה עבור Dream Promotion.
      </p>
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted"><Spinner />רגע…</p>
      ) : factorId && (
        <Field label="קוד מהאפליקציה">
          <Input id={inputId} dir="ltr" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*"
            maxLength={CODE_LENGTH + 4} value={code} placeholder="123456"
            className="text-center text-2xl tracking-[0.4em]"
            aria-describedby={error ? 'mfa-error' : undefined}
            onChange={(e) => { setCode(cleanCode(e.target.value)); setError(null); }}
            onKeyDown={(e) => e.key === 'Enter' && void verify()} />
        </Field>
      )}
      {error && <p id="mfa-error" role="alert" className="mb-3 text-sm text-(--danger)">{error}</p>}
      <Button variant="primary" size="lg" className="w-full" onClick={() => void verify()} disabled={busy || !factorId || !codeReady(code)}>
        {busy ? <><Spinner />בודקים…</> : 'אישור וכניסה'}
      </Button>
      <p className="mt-4 text-xs text-muted">הקוד מתחלף כל 30 שניות. אם הוא לא מתקבל — בדקו שהשעה בטלפון מעודכנת אוטומטית.</p>
      <div className="mt-4 flex justify-center">
        <button type="button" className="text-sm font-semibold text-muted hover:underline" onClick={onSignOut}>יציאה מהחשבון</button>
      </div>
    </div>
  );
}
