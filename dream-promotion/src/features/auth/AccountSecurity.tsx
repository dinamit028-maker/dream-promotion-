'use client';
import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { supabase } from '@/lib/supabase/client';
import { Button, Card, Field, Input, Pill } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { Copy, ShieldCheck } from '@/components/ui/Icon';
import { AUTH_APPS_HE, CODE_LENGTH, cleanCode, codeReady, explainMfaError, pendingTotp, secretChunks, verifiedTotp, type FactorLike } from './mfa';

type Step =
  | { kind: 'idle' }
  | { kind: 'enroll'; factorId: string; qr: string; secret: string }
  | { kind: 'remove'; factorId: string };

/**
 * 2.156.0 — "אבטחת החשבון" in the settings, for every signed-in person: turn two-step sign-in (TOTP) on and off.
 * On: enroll → the QR code and the secret → challenge + verify with a code (the session becomes aal2).
 * Off: Supabase removes a verified factor only from an aal2 session — so a code first, then unenroll.
 * The secret is shown once, on this screen only — never stored, sent or logged by us.
 */
export function AccountSecurity() {
  const [factors, setFactors] = useState<FactorLike[] | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase().auth.mfa.listFactors();
    if (error) { setError(explainMfaError(error)); setFactors([]); return null; }
    setFactors(verifiedTotp(data as any));
    return data as any;
  }, []);
  useEffect(() => { void load().catch((e) => { setError(explainMfaError(e)); setFactors([]); }); }, [load]);

  const on = Boolean(factors?.length);
  const reset = () => { setStep({ kind: 'idle' }); setCode(''); setCopied(false); };

  async function start() {
    setBusy(true); setError(null); setNotice(null);
    try {
      const sb = supabase();
      // a start that was never confirmed (closed screen) — removed first, so they do not pile up
      const { data: list } = await sb.auth.mfa.listFactors();
      for (const f of pendingTotp(list as any)) await sb.auth.mfa.unenroll({ factorId: f.id }).catch(() => null);
      const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Dream ${Date.now().toString(36)}` });
      if (error) throw error;
      const qr = await QRCode.toDataURL(data.totp.uri, { width: 240, margin: 1, errorCorrectionLevel: 'M' });
      setStep({ kind: 'enroll', factorId: data.id, qr, secret: data.totp.secret });
      setCode('');
    } catch (e: any) { setError(explainMfaError(e)); }
    finally { setBusy(false); }
  }

  async function cancelEnroll() {
    if (step.kind === 'enroll') await supabase().auth.mfa.unenroll({ factorId: step.factorId }).catch(() => null);
    reset(); setError(null);
  }

  async function confirm() {
    if (step.kind === 'idle' || !codeReady(code) || busy) return;
    setBusy(true); setError(null);
    try {
      const sb = supabase();
      const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: step.factorId, code });
      if (error) throw error;
      if (step.kind === 'remove') {
        const { error: un } = await sb.auth.mfa.unenroll({ factorId: step.factorId });
        if (un) throw un;
        await sb.auth.refreshSession().catch(() => null);   // the session no longer needs the second step
        setNotice('האימות הדו-שלבי הוסר. מעכשיו נכנסים עם סיסמה בלבד.');
      } else {
        setNotice('האימות הדו-שלבי פעיל. בכניסה הבאה נבקש גם קוד מהאפליקציה.');
      }
      reset();
      await load();
    } catch (e: any) {
      setError(explainMfaError(e)); setCode('');
    } finally { setBusy(false); }
  }

  async function copySecret(secret: string) {
    try { await navigator.clipboard.writeText(secret); setCopied(true); } catch { setCopied(false); setError('לא הצלחנו להעתיק. אפשר לסמן את הקוד ולהעתיק ידנית.'); }
  }

  const codeField = (label: string) => (
    <Field label={label}>
      <Input dir="ltr" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={CODE_LENGTH + 4}
        value={code} placeholder="123456" className="max-w-[220px] text-center text-xl tracking-[0.3em]"
        onChange={(e) => { setCode(cleanCode(e.target.value)); setError(null); }}
        onKeyDown={(e) => e.key === 'Enter' && void confirm()} />
    </Field>
  );

  return (
    <Card className="mb-4">
      <div id="account-security" className="scroll-mt-24" />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 font-display text-xl font-extrabold">
          <ShieldCheck size={22} weight="fill" aria-hidden className="text-primary" />אבטחת החשבון
        </h3>
        {factors && <Pill tone={on ? 'ok' : 'warn'}>{on ? 'אימות דו-שלבי פעיל' : 'אימות דו-שלבי כבוי'}</Pill>}
      </div>
      <p className="mt-2 text-sm text-muted">
        אימות דו-שלבי מוסיף שכבת הגנה: אחרי הסיסמה תתבקשו גם קוד מאפליקציה בטלפון.
      </p>

      {factors === null && <p className="mt-3 flex items-center gap-2 text-sm text-muted"><Spinner />בודקים…</p>}

      {factors && step.kind === 'idle' && (
        on ? (
          <Button variant="ghost" size="sm" className="mt-4" disabled={busy}
            onClick={() => { setError(null); setNotice(null); setCode(''); setStep({ kind: 'remove', factorId: factors[0].id }); }}>
            הסרת האימות הדו-שלבי
          </Button>
        ) : (
          <Button variant="primary" size="sm" className="mt-4" disabled={busy} onClick={() => void start()}>
            {busy ? <><Spinner />רגע…</> : 'הפעלת אימות דו-שלבי'}
          </Button>
        )
      )}

      {step.kind === 'enroll' && (
        <div className="mt-4 stack-y-4">
          <ol className="list-decimal stack-y-2 ps-5 text-sm">
            <li>מתקינים בטלפון אפליקציית אימות: {AUTH_APPS_HE} (חינם, בחנות האפליקציות).</li>
            <li>באפליקציה בוחרים &quot;הוספה&quot; ← &quot;סריקת קוד QR&quot;, וסורקים את הריבוע. במחשב? אפשר גם להקליד את הקוד שמתחתיו.</li>
            <li>מקלידים כאן את 6 הספרות שהאפליקציה מציגה.</li>
          </ol>
          <img src={step.qr} alt="קוד QR לסריקה באפליקציית האימות" width={200} height={200} className="rounded-md border border-line bg-white p-2" />
          <div>
            <p className="mb-1 text-sm font-semibold text-ink-2">אי אפשר לסרוק? הקוד להקלדה באפליקציה:</p>
            <div className="flex flex-wrap items-center gap-2">
              <code dir="ltr" className="select-all rounded-md bg-surface-2 px-3 py-2 font-mono text-sm">
                {secretChunks(step.secret).map((g, i) => <span key={i} dir="ltr" className="me-2 inline-block whitespace-nowrap last:me-0">{g}</span>)}
              </code>
              <Button variant="soft" size="sm" onClick={() => void copySecret(step.secret)}>
                <Copy size={16} aria-hidden />{copied ? 'הועתק' : 'העתקה'}
              </Button>
            </div>
            <p className="mt-1 text-xs text-muted">לא לשתף את הקוד הזה עם אף אחד.</p>
          </div>
          {codeField('הקוד מהאפליקציה')}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" disabled={busy || !codeReady(code)} onClick={() => void confirm()}>
              {busy ? <><Spinner />בודקים…</> : 'אישור והפעלה'}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void cancelEnroll()}>ביטול</Button>
          </div>
        </div>
      )}

      {step.kind === 'remove' && (
        <div className="mt-4">
          <p className="mb-3 text-sm">כדי להסיר את האימות הדו-שלבי, הקלידו קוד עדכני מהאפליקציה.</p>
          {codeField('הקוד מהאפליקציה')}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" size="sm" className="bg-(--danger)" disabled={busy || !codeReady(code)} onClick={() => void confirm()}>
              {busy ? <><Spinner />בודקים…</> : 'הסרה'}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => { reset(); setError(null); }}>ביטול</Button>
          </div>
        </div>
      )}

      {error && <p role="alert" className="mt-3 text-sm text-(--danger)">{error}</p>}
      {notice && <p role="status" className="mt-3 text-sm text-ok">{notice}</p>}
    </Card>
  );
}
