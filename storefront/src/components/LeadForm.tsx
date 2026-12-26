'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { formTopic, MODEL, topicsOf, type LeadField, type LeadKind } from '@/lib/leads';
import { useHref, useLang, useT } from '@/lib/i18n/client';
import { track } from '@/lib/track';
import { FORM_TIMEOUT_MS, netMessage, postJson } from './cart-client';

/** one id per filled form (a retry is the same request); crypto.randomUUID needs https, getRandomValues does not */
function requestId(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * A request from the site (2.102): "בקשת הצעת מחיר" of a product sold by a quote (kind quote — the model's code is filled in by
 * itself), or the contact form (kind contact — a model from the address, ?model=bag-032 or ?design=bag-032, is filled in too).
 * It goes to the store's own server (/api/lead), which records it in the business's leads; "נשלח" only after it was recorded.
 * 2.129: the form of a page's text (":::form לייזר") — subject: its topic, fixed (no choice of topics, at most 60 characters);
 * country false: no "מדינה" field.
 * 2.142: privacy — the store's privacy policy is published: a line under the button leads to it (in the page's language).
 */
export function LeadForm({ kind, item = null, model = '', min = null, topics = '', submitLabel, autoFocus = false, tone = 'light', subject, country = true, privacy = false }: {
  kind: LeadKind; item?: string | null; model?: string; min?: number | null; topics?: string; submitLabel?: string;
  autoFocus?: boolean; tone?: 'light' | 'dark'; subject?: string; country?: boolean; privacy?: boolean;
}) {
  const uid = useId();
  const all = useT();
  const t = all.lead;
  const net = all.net;
  const lang = useLang();
  const href = useHref();
  const FIELD_ERRORS = t.fields;
  const request = useRef('');
  const form = useRef<HTMLFormElement>(null);
  const sentNote = useRef<HTMLParagraphElement>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const [bad, setBad] = useState<LeadField[]>([]);
  const [asked, setAsked] = useState(model);
  const choices = subject === undefined ? topicsOf(topics) : [];
  const withCountry = kind === 'contact' && country;

  // 2.157.1: the form is replaced by a short note, so the page gets shorter and the shopper may be left below it (in the footer)
  // — bring the note into view (only if it is not already) and give it the focus (a screen reader reads it). No behavior: the
  // CSS decides — smooth, but still for prefers-reduced-motion and the site's own "עצירת תנועה" (html.a11y-still)
  useEffect(() => {
    const el = sentNote.current;
    if (!done || !el) return;
    el.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
  }, [done]);

  // the contact form: a model from the address it was opened with
  useEffect(() => {
    if (kind !== 'contact') return;
    const sp = new URLSearchParams(window.location.search);
    const m = (sp.get('model') || sp.get('design') || '').trim();
    if (m && MODEL.test(m)) setAsked(m);
  }, [kind]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const v = (k: string) => String(f.get(k) ?? '');
    if (!request.current) request.current = requestId();
    setBusy(true); setError(''); setBad([]);
    const picked = formTopic({ kind, subject, country, chosenTopic: v('topic'), chosenCountry: v('country') });
    const r = await postJson('/api/lead', {
      kind, request: request.current, item, model: kind === 'contact' ? asked : '', page: window.location.pathname,
      name: v('name'), phone: v('phone'), email: v('email'), country: picked.country, qty: v('qty'), topic: picked.topic, notes: v('notes'), website: v('website'),
    }, { timeoutMs: FORM_TIMEOUT_MS });
    setBusy(false);
    // 2.134: the words are the store's language — the server's codes, never its (Hebrew) message
    if (r.ok) { track('generate_lead', { form: kind }); setDone(t.sent[kind]); return; }
    if (r.error === 'details' && Array.isArray(r.fields) && r.fields.length) {
      const fields = r.fields.filter((x): x is LeadField => x in FIELD_ERRORS);
      setBad(fields); setError(t.errors.details);
      form.current?.querySelector<HTMLElement>(`[name="${fields[0] === 'model' ? 'notes' : fields[0]}"]`)?.focus();
      return;
    }
    // a code this page does not know: the server's own words only in Hebrew (the server writes Hebrew)
    setError(netMessage(r.error, net) ?? ((r.error && t.errors[r.error]) || (lang === 'he' ? r.message : undefined) || t.errors.error));
  }
  // a field being fixed loses its message (the others keep theirs until the next "שליחה")
  function fixing(e: React.FormEvent<HTMLFormElement>) {
    const name = (e.target as HTMLInputElement).name as LeadField;
    if (!bad.includes(name)) return;
    const left = bad.filter((x) => x !== name);
    setBad(left);
    if (!left.length) setError('');
  }

  if (done) return <p ref={sentNote} tabIndex={-1} className={`note note-ok lead-done lead-${tone}`} role="status">{done}</p>;
  const id = (k: string) => `${uid}-${k}`;
  const err = (k: LeadField) => (bad.includes(k) ? { 'aria-invalid': true as const, 'aria-describedby': id(`${k}-e`) } : {});
  const msg = (k: LeadField) => (bad.includes(k) ? <p id={id(`${k}-e`)} className="field-error">{FIELD_ERRORS[k]}</p> : null);
  return (
    <form ref={form} onSubmit={submit} onChange={fixing} className={`lead-form lead-${tone}`} noValidate>
      {asked && <p className="lead-model">{t.modelCode} <bdi dir="ltr">{asked}</bdi>{kind === 'contact' && <button type="button" className="lead-model-x" onClick={() => setAsked('')} aria-label={t.removeModel}>×</button>}</p>}
      {bad.includes('model') && <p className="field-error">{FIELD_ERRORS.model}</p>}
      <div className="field"><label htmlFor={id('name')}>{t.name}</label>
        <input id={id('name')} name="name" required maxLength={80} autoComplete="name" autoFocus={autoFocus} {...err('name')} />{msg('name')}</div>
      <div className="field"><label htmlFor={id('phone')}>{t.phone}</label>
        <input id={id('phone')} name="phone" type="tel" required maxLength={20} autoComplete="tel" inputMode="tel" dir="ltr" {...err('phone')} />{msg('phone')}</div>
      {kind === 'contact' && (
        <div className="field"><label htmlFor={id('email')}>{t.emailOptional}</label>
          <input id={id('email')} name="email" type="email" maxLength={120} autoComplete="email" dir="ltr" {...err('email')} />{msg('email')}</div>
      )}
      {withCountry && (
        <div className="field"><label htmlFor={id('country')}>{t.countryOptional}</label>
          <input id={id('country')} name="country" maxLength={60} autoComplete="country-name" {...err('country')} />{msg('country')}</div>
      )}
      {kind === 'quote' && (
        <div className="field"><label htmlFor={id('qty')}>{t.qty}{min ? t.qtyMin(min) : ''}</label>
          <input id={id('qty')} name="qty" inputMode="numeric" maxLength={10} autoComplete="off" dir="ltr" {...err('qty')} />{msg('qty')}</div>
      )}
      {kind === 'contact' && choices.length > 0 && (
        <div className="field"><label htmlFor={id('topic')}>{t.topic}</label>
          <select id={id('topic')} name="topic" defaultValue="">
            <option value="">{t.topicPick}</option>
            {choices.map((t) => <option key={t} value={t}>{t}</option>)}
          </select></div>
      )}
      <div className="field"><label htmlFor={id('notes')}>{kind === 'quote' ? t.notesQuote : t.notesContact}</label>
        <textarea id={id('notes')} name="notes" rows={3} maxLength={1000} {...err('notes')} />{msg('notes')}</div>
      <div className="trap" aria-hidden="true"><label htmlFor={id('website')}>{t.trap}</label><input id={id('website')} name="website" tabIndex={-1} autoComplete="off" /></div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <button type="submit" className="btn btn-primary btn-wide" disabled={busy}>{busy ? t.sending : submitLabel || (kind === 'quote' ? t.sendQuote : t.send)}</button>
      {privacy && <p className="lead-privacy">{t.privacyBefore}<a href={href('/policies/privacy')}>{t.privacyLink}</a>{t.privacyAfter}</p>}
    </form>
  );
}
