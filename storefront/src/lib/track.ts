/**
 * 2.141: the site's measured actions — sent only to the tools the shopper agreed to (CookieConsent loads them; before that
 * window.gtag / window.fbq do not exist and nothing is sent). No personal details ever: the kind of action and the page only.
 *   whatsapp_click / phone_click — a WhatsApp or phone link clicked (Meta: Contact)
 *   generate_lead — the site's form sent and accepted by the server (Meta: Lead)
 */
export type TrackEvent = 'whatsapp_click' | 'phone_click' | 'generate_lead';

declare global {
  interface Window { dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void; fbq?: (...a: unknown[]) => void }
}

const META: Record<TrackEvent, string> = { whatsapp_click: 'Contact', phone_click: 'Contact', generate_lead: 'Lead' };

let stopped = false;
/** "דחייה" after a "yes": nothing more is sent from this page (the tools are told so too) */
export function stopTracking(): void {
  stopped = true;
  if (typeof window === 'undefined') return;
  try { window.gtag?.('consent', 'update', { analytics_storage: 'denied', ad_storage: 'denied' }); } catch { /* idem */ }
  try { window.fbq?.('consent', 'revoke'); } catch { /* idem */ }
}

export function track(event: TrackEvent, params: { form?: string } = {}): void {
  if (stopped || typeof window === 'undefined') return;
  const page = location.pathname;
  try { window.gtag?.('event', event, { page_path: page, ...params }); } catch { /* a tool's error never breaks the page */ }
  try { window.fbq?.('track', META[event], { content_name: page, ...(params.form ? { content_category: params.form } : {}) }); } catch { /* idem */ }
}

/** the kind of a clicked link: WhatsApp, phone, else nothing */
export function linkEvent(href: string | null | undefined): TrackEvent | null {
  const h = (href ?? '').trim().toLowerCase();
  if (h.startsWith('tel:')) return 'phone_click';
  if (/^https:\/\/(wa\.me|api\.whatsapp\.com|(www\.)?whatsapp\.com)\//.test(h)) return 'whatsapp_click';
  return null;
}

/** a Meta Pixel id: digits only, 10–20 */
export const isPixelId = (id: string | null | undefined) => /^[0-9]{10,20}$/.test(id ?? '');
/** a Google Analytics 4 id */
export const isGa4Id = (id: string | null | undefined) => /^G-[A-Z0-9]{4,16}$/.test(id ?? '');

/** Meta's own stub (its snippet, exactly): calls wait in queue until fbevents.js arrives and sets callMethod, then go to it */
export type Fbq = ((...a: unknown[]) => void) & { callMethod?: (...a: unknown[]) => void; queue: unknown[]; push: unknown; loaded: boolean; version: string };
export function fbqStub(): Fbq {
  const n = function fbq(...a: unknown[]) {
    if (n.callMethod) n.callMethod.apply(n, a); else n.queue.push(arguments); // eslint-disable-line prefer-rest-params
  } as Fbq;
  n.push = n; n.loaded = true; n.version = '2.0'; n.queue = [];
  return n;
}
