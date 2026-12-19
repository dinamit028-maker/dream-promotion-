/**
 * 2.141: the site's measured actions — sent only to the tools the shopper agreed to (CookieConsent loads them; before that
 * window.gtag / window.fbq do not exist and nothing is sent). No personal details ever: the kind of action and the page only.
 *   whatsapp_click / phone_click — a WhatsApp or phone link clicked (Meta: Contact)
 *   generate_lead — the site's form sent and accepted by the server (Meta: Lead)
 *   view_item — 2.142: a product's page seen (Meta: ViewContent, with no parameter); to Google the product's id (a UUID, as in the
 *     Merchant feed), never its name and never who saw it
 */
export type TrackEvent = 'whatsapp_click' | 'phone_click' | 'generate_lead' | 'view_item';

declare global {
  interface Window { dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void; fbq?: (...a: unknown[]) => void }
}

const META: Record<TrackEvent, string> = { whatsapp_click: 'Contact', phone_click: 'Contact', generate_lead: 'Lead', view_item: 'ViewContent' };

let stopped = false;
/** "דחייה" after a "yes": nothing more is sent from this page (the tools are told so too) */
export function stopTracking(): void {
  stopped = true;
  if (typeof window === 'undefined') return;
  try { window.gtag?.('consent', 'update', { analytics_storage: 'denied', ad_storage: 'denied' }); } catch { /* idem */ }
  try { window.fbq?.('consent', 'revoke'); } catch { /* idem */ }
}

/** 2.141.1: one action is one event — a double click, or the click and auxclick of the same press, within 2 seconds counts once */
const last = new Map<string, number>();
const DEDUPE_MS = 2000;

export function track(event: TrackEvent, params: { form?: string; item?: string } = {}, now: number = Date.now()): boolean {
  if (stopped || typeof window === 'undefined') return false;
  const key = `${event}|${params.form ?? ''}|${params.item ?? ''}`;
  const prev = last.get(key);
  if (prev !== undefined && now - prev < DEDUPE_MS) return false;
  last.set(key, now);
  const page = location.pathname;
  // 2.142: a product — Google's own shape (items: item_id)
  const ga = params.item ? { page_path: page, items: [{ item_id: params.item }] } : { page_path: page, ...params };
  try { window.gtag?.('event', event, ga); } catch { /* a tool's error never breaks the page */ }
  // 2.141.1: to Meta (advertising) as parameters only the kind of action and of form — no page name, nothing the person wrote.
  // Note: Meta's own script (fbevents.js) still attaches the page's address to every event and PageView; it can't be turned off
  // 2.142: to Meta a product's view carries nothing about the product (its name may tell of a treatment or a condition) — Google only
  const meta = params.form ? { content_category: params.form } : {};
  try { window.fbq?.('track', META[event], meta); } catch { /* idem */ }
  return true;
}

/** tests only: forget the last events */
export function resetTrackForTests(): void { last.clear(); }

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
