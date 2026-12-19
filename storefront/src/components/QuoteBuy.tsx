'use client';
import { useId, useState } from 'react';
import { quotePrice, quoteTierRows, whatsappHref, type WhatsappTo } from '@/lib/format';
import { minQtyLabel } from '@/lib/showcase';
import type { Product, Quote } from '@/lib/types';
import { LeadForm } from './LeadForm';
import { useLang, useT } from '@/lib/i18n/client';

/**
 * The buy box of a product sold by a quote (2.102): "החל מ-$3.50 ליחידה" (the business's own currency, shown only), the minimum,
 * and "בקשת הצעת מחיר" — a short form under it (the model's code filled in), never a cart or a payment. WhatsApp, when the
 * store has it and the template shows it, stays a question beside it.
 */
export function QuoteBuy({ product, quote, currency, whatsapp, pageUrl, privacy = false }: {
  product: Pick<Product, 'id' | 'name' | 'sku' | 'slug'>; quote: Quote; currency: string; whatsapp: WhatsappTo; pageUrl: string; privacy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const lang = useLang();
  const t = useT();
  const from = quotePrice(quote, currency, lang);
  const tiers = quoteTierRows(quote, currency, lang);
  const code = product.sku || product.slug;
  const wa = whatsappHref(whatsapp, `${t.wa.askQuote(product.name, code)}\n${pageUrl}`);
  return (
    <div className="buy buy-quote">
      <p className="buy-price">
        {from
          ? <><span className="price-from">{t.price.from}</span><bdi className="price-now">{from}</bdi> <span className="price-unit">{t.price.perUnit}</span></>
          : <span className="price-now">{t.price.byQuote}</span>}
      </p>
      {quote.min ? <p className="quote-min">{minQtyLabel(quote.min, lang)}</p> : null}
      {/* 2.126: the price of one unit by quantity (the business's tiers — shown only, never charged) */}
      {tiers.length > 0 && (
        <table className="quote-tiers">
          <caption className="sr-only">{t.quote.tiersCaption}</caption>
          <thead><tr><th scope="col">{t.quote.qty}</th><th scope="col">{t.quote.unitPrice}</th></tr></thead>
          <tbody>{tiers.map((t) => <tr key={t.min}><th scope="row"><bdi>{t.qty}</bdi></th><td><bdi>{t.price}</bdi></td></tr>)}</tbody>
        </table>
      )}
      <button type="button" className="btn btn-primary btn-wide" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((o) => !o)}>
        {t.quote.request}
      </button>
      <div id={panel} className="quote-panel" hidden={!open}>
        {open && <LeadForm kind="quote" item={product.id} model={code} min={quote.min} autoFocus privacy={privacy} />}
      </div>
      {wa && <a className="btn btn-ghost btn-wide" href={wa} target="_blank" rel="noopener noreferrer">{t.variant.askWhatsapp}</a>}
    </div>
  );
}
