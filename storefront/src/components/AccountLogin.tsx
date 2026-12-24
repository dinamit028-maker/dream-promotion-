'use client';
import { useState } from 'react';
import { FORM_TIMEOUT_MS, netMessage, postJson } from '@/components/cart-client';
import { useT } from '@/lib/i18n/client';

/** 2.145: "החשבון שלי" — email → a 6-digit code → the page reloads with the session cookie (the server lists the orders) */
const WORDS: Record<string, 'badEmail' | 'rate' | 'wrong' | 'expired' | 'locked' | 'sendFailed' | 'unavailable' | 'reload'> = {
  email: 'badEmail', rate: 'rate', wrong: 'wrong', expired: 'expired', locked: 'locked', send: 'sendFailed', unavailable: 'unavailable', reload: 'reload',
};

export function AccountLogin() {
  const all = useT();
  const t = all.account;
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const fail = (e?: string) => setMsg(netMessage(e, all.net) ?? (e && WORDS[e] ? t[WORDS[e]] : t.failed));

  async function send(e?: React.FormEvent) {
    e?.preventDefault();
    if (busy) return;
    setBusy(true); setMsg('');
    // 2.155.0: its own address (BotID checks it), and never a spinner for ever
    const r = await postJson('/api/account/code', { email }, { timeoutMs: FORM_TIMEOUT_MS });
    setBusy(false);
    if (!r.ok) return fail(r.error);
    setStep('code'); setCode('');
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setMsg('');
    const r = await postJson('/api/account', { action: 'verify', email, code: code.trim() });
    if (!r.ok) { setBusy(false); return fail(r.error); }
    location.reload();
  }

  return (
    <div className="account-login">
      {step === 'email' ? (
        <form onSubmit={send} className="account-form">
          <p className="muted">{t.intro}</p>
          <label className="field"><span>{t.email}</span>
            <input type="email" required autoComplete="email" inputMode="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button className="btn" type="submit" disabled={busy}>{t.send}</button>
        </form>
      ) : (
        <form onSubmit={verify} className="account-form">
          <p className="muted" role="status">{t.sent}</p>
          <label className="field"><span>{t.code}</span>
            <input required autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} dir="ltr" value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          </label>
          <button className="btn" type="submit" disabled={busy}>{t.enter}</button>
          <div className="account-links">
            <button type="button" className="link-btn" onClick={() => { setStep('email'); setMsg(''); }}>{t.other}</button>
            <button type="button" className="link-btn" disabled={busy} onClick={() => send()}>{t.resend}</button>
          </div>
        </form>
      )}
      {msg && <p className="account-msg" role="alert">{msg}</p>}
    </div>
  );
}

export function AccountLogout() {
  const t = useT().account;
  const [busy, setBusy] = useState(false);
  return (
    <button type="button" className="link-btn" disabled={busy} onClick={async () => {
      setBusy(true); await postJson('/api/account', { action: 'logout' }); location.reload();
    }}>{t.logout}</button>
  );
}
