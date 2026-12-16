'use client';
import { useEffect, useState } from 'react';
import { ctaPageName, pageMessage, whatsappHref, type WhatsappTo } from '@/lib/format';
import { useLang, useT } from '@/lib/i18n/client';

/**
 * 2.132: the WhatsApp bar — fixed to the bottom of a phone's screen (under 768px; globals.css .sticky-cta), when the business
 * turned it on (chrome.stickyCta) and has a WhatsApp number; never on the cart or the payment (chrome.tsx). The message names the
 * page: the server writes it with what it knows (the store), and once the page is here it names the page's own heading — except
 * on the home page, the search (its heading is the shopper's query), the cancel page and a 404 (ctaPageName): there, the store. Without a script the link still opens WhatsApp. A space of the bar's height after
 * the footer keeps the end of the page above it.
 */
export function StickyCta({ to, store, text, path }: { to: WhatsappTo; store: string; text: string; path: string }) {
  const [name, setName] = useState(store);
  const t = useT();
  const lang = useLang();
  useEffect(() => {
    setName(ctaPageName({ path, notFound: !!document.querySelector('[data-sf-404]'), heading: document.querySelector('main h1')?.textContent, title: document.title, store }));
  }, [path, store]);
  const href = whatsappHref(to, pageMessage(name, lang));
  if (!href) return null;
  return (
    <>
      <div className="sticky-cta-space" aria-hidden="true" />
      <aside className="sticky-cta" aria-label={t.stickyCta.region}>
        <a className="sticky-cta-btn" href={href} target="_blank" rel="noopener noreferrer">
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">
            <path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z" />
          </svg>
          <span>{text}</span>
        </a>
      </aside>
    </>
  );
}
