'use client';
import { useState } from 'react';
import { netMessage, postJson } from './cart-client';
import { useT } from '@/lib/i18n/client';

/** "בקרוב" with the password the owner shared: right → the store opens (a cookie of this address), wrong → says so */
export function UnlockForm() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const all = useT();
  const t = all.unlock;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError('');
    const r = await postJson('/api/unlock', { password: String(f.get('password') ?? ''), website: String(f.get('website') ?? '') });
    if (r.ok) { window.location.reload(); return; }
    setBusy(false);
    // 2.134: the server answers with a code; the words are the store's language
    const code = (r.error ?? 'error') as keyof typeof t.errors;
    setError(netMessage(r.error, all.net) ?? t.errors[code] ?? t.errors.error);
  }
  return (
    <form onSubmit={submit} className="unlock" noValidate>
      <div className="field">
        <label htmlFor="u-password">{t.label}</label>
        <input id="u-password" name="password" type="password" autoComplete="current-password" required
          aria-invalid={error ? true : undefined} aria-describedby={error ? 'u-error' : undefined} />
      </div>
      <div className="trap" aria-hidden="true"><label htmlFor="u-website">{t.trap}</label><input id="u-website" name="website" tabIndex={-1} autoComplete="off" /></div>
      {error && <p id="u-error" className="field-error" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t.checking : t.submit}</button>
    </form>
  );
}
