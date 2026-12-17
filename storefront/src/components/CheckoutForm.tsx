'use client';
import { useState } from 'react';
import { money } from '@/lib/format';
import type { Cart } from '@/lib/types';
import { useHref, useLang, usePrefix, useT } from '@/lib/i18n/client';
import { checkoutText } from '@/lib/shop-messages';
import { netMessage, postJson } from './cart-client';

/**
 * The customer's details and "לתשלום". The total shown here is a preview of the server's: the order's amount is computed by
 * the database, and the card is typed only on the payment provider's page (the browser is sent there). 2.135: in the page's
 * language — the server's refusal by its code (lib/shop-messages.ts).
 */
export function CheckoutForm({ cart, hasTerms }: { cart: Cart; hasTerms: boolean }) {
  const all = useT();
  const t = all.checkout, c = all.cart;
  const lang = useLang();
  const to = useHref();
  const prefix = usePrefix();
  const LABEL = t.labels, FIX = t.fix;
  const pickup = cart.shipping.pickup, delivery = cart.shipping.delivery;
  const [method, setMethod] = useState<'pickup' | 'delivery'>(pickup ? 'pickup' : 'delivery');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [bad, setBad] = useState<string[]>([]);
  const [stock, setStock] = useState<{ name: string; available: number }[]>([]);
  const cur = cart.currency;
  const ship = method === 'delivery' && delivery ? delivery.price : 0;
  const total = Math.round((cart.subtotal - cart.discount + ship) * 100) / 100;
  const price = (n: number) => money(n, cur, lang);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const body: Record<string, unknown> = Object.fromEntries([...f.entries()].map(([k, v]) => [k, String(v)]));
    body.terms = f.get('terms') === 'on';
    // 2.136: a page in another language of the store — the way back from the payment comes to that language
    if (prefix) body.lang = lang;
    setBusy(true); setError(''); setBad([]); setStock([]);
    const r = await postJson('/api/checkout', body);
    if (r.ok && r.url) { window.location.assign(r.url); return; }
    setBusy(false);
    setError(netMessage(r.error, all.net) ?? (r.ok ? all.net.error : checkoutText(all, r)));
    setBad(r.fields ?? []);
    setStock(r.lines ?? []);
    if (r.fields?.length) document.getElementById(`f-${r.fields[0]}`)?.focus();
  }
  const invalid = (k: string) => bad.includes(k);
  const field = (k: string, props: React.InputHTMLAttributes<HTMLInputElement>) => (
    <div className="field">
      <label htmlFor={`f-${k}`}>{LABEL[k]}{props.required ? '' : t.optional}</label>
      <input id={`f-${k}`} name={k} aria-invalid={invalid(k) || undefined} aria-describedby={invalid(k) ? `e-${k}` : undefined} {...props} />
      {invalid(k) && <span id={`e-${k}`} className="field-error">{FIX[k]}</span>}
    </div>
  );

  return (
    <form className="checkout" onSubmit={submit} noValidate>
      <fieldset>
        <legend>{t.details}</legend>
        {field('name', { required: true, autoComplete: 'name', maxLength: 80 })}
        {field('phone', { required: true, type: 'tel', inputMode: 'tel', autoComplete: 'tel', dir: 'ltr', maxLength: 20 })}
        {field('email', { required: true, type: 'email', inputMode: 'email', autoComplete: 'email', dir: 'ltr', maxLength: 120 })}
      </fieldset>
      <fieldset aria-describedby={invalid('method') ? 'e-method' : undefined}>
        <legend>{LABEL.method}</legend>
        {pickup && (
          <label className="choice">
            <input type="radio" name="method" value="pickup" checked={method === 'pickup'} onChange={() => setMethod('pickup')} />
            <span><strong>{c.pickup}</strong> · {c.free}{pickup.note && <span className="muted"> — {pickup.note}</span>}</span>
          </label>
        )}
        {delivery && (
          <label className="choice">
            <input type="radio" name="method" value="delivery" checked={method === 'delivery'} onChange={() => setMethod('delivery')} />
            <span><strong>{c.shipping}</strong> · {delivery.price > 0 ? <bdi>{price(delivery.price)}</bdi> : c.free}{delivery.note && <span className="muted"> — {delivery.note}</span>}</span>
          </label>
        )}
        {invalid('method') && <span id="e-method" className="field-error">{FIX.method}</span>}
      </fieldset>
      {method === 'delivery' && (
        <fieldset>
          <legend>{t.address}</legend>
          {field('city', { required: true, autoComplete: 'address-level2', maxLength: 60 })}
          {field('street', { required: true, autoComplete: 'address-line1', maxLength: 80 })}
          <div className="field-row">
            {field('house', { required: true, inputMode: 'numeric', maxLength: 10 })}
            {field('apartment', { maxLength: 10 })}
          </div>
        </fieldset>
      )}
      <div className="field">
        <label htmlFor="f-notes">{LABEL.notes}{t.optional}</label>
        <textarea id="f-notes" name="notes" rows={3} maxLength={500} />
      </div>
      {/* a field people never see: a form that fills it is not a person */}
      <div className="trap" aria-hidden="true"><label htmlFor="f-website">{t.trap}</label><input id="f-website" name="website" tabIndex={-1} autoComplete="off" /></div>
      <label className="choice terms">
        <input id="f-terms" type="checkbox" name="terms" aria-invalid={invalid('terms') || undefined} aria-describedby={invalid('terms') ? 'e-terms' : undefined} />
        <span>{t.termsRead}{hasTerms ? <a href={to('/policies/terms')} target="_blank">{t.terms}</a> : t.terms}{t.termsAnd}<a href={to('/policies/returns')} target="_blank">{t.returns}</a></span>
      </label>
      {invalid('terms') && <span id="e-terms" className="field-error">{FIX.terms}</span>}

      <dl className="sums">
        <div><dt>{c.subtotal}</dt><dd><bdi>{price(cart.subtotal)}</bdi></dd></div>
        {cart.discount > 0 && <div><dt>{c.discount}{cart.coupon?.code ? ` (${cart.coupon.code})` : ''}</dt><dd><bdi>−{price(cart.discount)}</bdi></dd></div>}
        <div><dt>{method === 'delivery' ? c.shipping : c.pickup}</dt><dd>{ship > 0 ? <bdi>{price(ship)}</bdi> : c.free}</dd></div>
        <div className="sum-total"><dt>{t.total}</dt><dd><bdi>{price(total)}</bdi></dd></div>
      </dl>
      <div role="alert" className={error ? 'note note-bad' : 'sr-only'}>
        {error}
        {stock.length > 0 && <ul>{stock.map((s, i) => <li key={i}>{s.name}: {s.available > 0 ? t.left(s.available) : t.out}</li>)}</ul>}
        {stock.length > 0 && <a href={to('/cart')}>{t.toCart}</a>}
      </div>
      {cart.test && <p className="note note-test">{t.test}</p>}
      <button type="submit" className="btn btn-primary btn-wide" disabled={busy} aria-disabled={busy}>
        {busy ? t.opening : t.pay(price(total))}
      </button>
      <p className="muted small center">{t.cardNote}</p>
    </form>
  );
}
