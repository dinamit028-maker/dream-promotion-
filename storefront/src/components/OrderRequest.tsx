'use client';
import { useState } from 'react';
import { useT } from '@/lib/i18n/client';
import { requestDoneText, requestText } from '@/lib/shop-messages';
import { FORM_TIMEOUT_MS, netMessage, postJson } from './cart-client';

/**
 * "ביטול / החזרה" — from the order's page (ref) or from /cancel (the order's number + email). The answer says what was
 * recorded; nothing is charged or refunded here (the business answers and refunds). 2.135: in the page's language — the
 * server's answer by its code and the kind asked (lib/shop-messages.ts).
 */
export function OrderRequest({ orderRef }: { orderRef?: string }) {
  const all = useT();
  const t = all.orderRequest;
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v)]));
    if (orderRef) body.ref = orderRef;
    setBusy(true); setError('');
    const r = await postJson('/api/order-request', body, { timeoutMs: FORM_TIMEOUT_MS });
    setBusy(false);
    if (r.ok) setDone(requestDoneText(all, String(body.kind ?? '')));
    else setError(netMessage(r.error, all.net) ?? requestText(all, r.error));
  }
  if (done) return <p className="note" role="status">{done}</p>;
  return (
    <form onSubmit={submit} className="checkout" noValidate>
      {!orderRef && <>
        <div className="field"><label htmlFor="r-number">{t.number}</label><input id="r-number" name="number" inputMode="numeric" required autoComplete="off" /></div>
        <div className="field"><label htmlFor="r-email">{t.email}</label><input id="r-email" name="email" type="email" required autoComplete="email" dir="ltr" /></div>
      </>}
      <fieldset className="field">
        <legend>{t.legend}</legend>
        <label className="choice"><input type="radio" name="kind" value="cancel" defaultChecked /> <span>{t.cancel}</span></label>
        <label className="choice"><input type="radio" name="kind" value="return" /> <span>{t.return}</span></label>
      </fieldset>
      <div className="field"><label htmlFor="r-note">{t.note}</label><textarea id="r-note" name="note" rows={3} maxLength={500} /></div>
      <div className="trap" aria-hidden="true"><label htmlFor="r-website">{t.trap}</label><input id="r-website" name="website" tabIndex={-1} autoComplete="off" /></div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? t.sending : t.send}</button>
    </form>
  );
}
