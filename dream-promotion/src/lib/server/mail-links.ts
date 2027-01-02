/**
 * 2.163.0 — an invoice sent as a link ("להורדת המסמך") instead of an attachment: the links of a mail are found, judged and — only
 * from a vendor whose download hosts were confirmed — downloaded, never anything else.
 *
 * What this never does (Aviv's spec): no login, no password, no cookie, no form, no POST, no script, no "I agree" / consent page —
 * a page that asks for any of these is "דרושה בדיקה ידנית". A link on a host not confirmed is never fetched: it is shown (its host
 * only) for a person to check. A link whose vendor is not the sender's (an EZcount host in a mail from someone else) — the same.
 * A link whose visible text names another site than its href goes to — blocked (phishing). Every hop (the first and each redirect,
 * 3 at most) must be on the vendor's confirmed hosts AND public (safeFetchPublic: https, no private address, the connection
 * pinned); the bytes decide what a file is (PDF / JPEG / PNG), 15 MB at most.
 *
 * Not a connection to an invoice provider (CLAUDE.md "לא מחברים ספקי חשבוניות חיצוניים"): no account, no API, no key — only the
 * public link that the supplier sent the business by mail, fetched as a browser would open it.
 *
 * A vendor = one entry of ADAPTERS: its sender domains, its CONFIRMED download hosts (fetched) and where they were confirmed, and
 * hosts heard of but not confirmed (`unverified` — named on the screen, never fetched). Only a host seen in a real mail (or the
 * vendor's own documentation, checked) goes in `hosts`. Confirming one: move it to `hosts`, write `source`, and a test in
 * tests/mail-links.test.ts.
 */
import { BlockedUrlError, HostNotAllowedError, safeFetchPublic, type PublicFetchDeps } from './safe-fetch';
import { DownloadError } from './mail-download';
import { sniffType } from '@/features/mail-invoices/mail-invoices';

export interface LinkAdapter {
  id: string;
  /** the vendor's name on the screen */
  label: string;
  /** the domains its mails come from (the From's domain is one of them or under one) */
  senders: string[];
  /** its CONFIRMED download hosts — the only ones ever fetched: an exact host, or "*.example.com" (any host under it) */
  hosts: string[];
  /** hosts heard of, not confirmed: a link to one is the vendor's (named on the screen) but goes to a person — never fetched */
  unverified?: string[];
  /** where the confirmed hosts were seen (a real mail / the vendor's documentation, the date) — the rule's source */
  source: string;
  /** the document is made a while after the mail (EZcount: ~5 minutes): a 404 / 429 this soon after the mail is "not yet", not
   *  expired — the timer tries again */
  lateMs?: number;
  /** statuses that mean "expired" besides 404 / 410 (Stripe: 400) */
  expired?: number[];
  /** the vendor's viewer page is a script app (PayPlus): its own direct file address for a viewer link — on a confirmed host;
   *  null — the link as it is */
  direct?: (u: URL) => string | null;
  /** only these paths of its confirmed hosts are fetched (host → the path's pattern) — a vendor whose sample proved one address
   *  shape (PayPlus); any other path on that host goes to a person. None — any path of a confirmed host */
  paths?: Record<string, RegExp>;
}
/** a confirmed host's path is one the vendor's sample proved (its `paths`; none — any) */
export function pathConfirmed(a: LinkAdapter, url: string): boolean {
  if (!a.paths) return true;
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  const rule = a.paths[cleanHost(u.hostname)];
  return Boolean(rule && rule.test(u.pathname));
}

/** PayPlus: https://inv.payplus.co.il/view/<uid> → its own direct PDF (the "ORIGINAL" copy) — the uid only, never anything else */
function payplusDirect(u: URL): string | null {
  if (u.protocol !== 'https:' || u.port || u.username || u.password || cleanHost(u.hostname) !== 'inv.payplus.co.il') return null;
  const m = /^\/view\/([A-Za-z0-9]{16,200})\/?$/.exec(u.pathname);
  return m ? `https://restapi.payplus.co.il/api/inv/downloadDoc/${m[1]}/ORIGINAL?direct=true` : null;
}
const UNCONFIRMED = 'not confirmed — the research of 27.12.2026 could not reach the web; a host goes to `hosts` only from a real sample';
export const ADAPTERS: LinkAdapter[] = [
  { id: 'ezcount', label: 'EZcount (Hyp)', senders: ['ezcount.co.il'], hosts: ['files.ezcount.co.il', 'ezcount-pdf-production.s3.eu-central-1.amazonaws.com'], lateMs: 30 * 60_000,
    source: 'a real tax invoice-receipt to a pilot business, 25.12.2026: From noreply@ezcount.co.il, the button "להורדת המסמך" → https://files.ezcount.co.il/… (Aviv, 27.12.2026); the PDF may be made ~5 minutes after the mail. 29.12.2026 (2.165.1): that link answers 302 to EZcount\'s own file store — exactly https://ezcount-pdf-production.s3.eu-central-1.amazonaws.com/… (a signed address), which answered 200 application/pdf (%PDF) — checked by hand on the real link; only that one bucket, never *.amazonaws.com' },
  // Stripe: researched, not confirmed from a real sample (review, 27.12.2026) — its links go to a person until one is seen; then
  // its two hosts move to `hosts` (a viewer page with a "Download invoice" / "Download receipt" PDF link; an expired link: 400)
  { id: 'stripe', label: 'Stripe', senders: ['stripe.com'], hosts: [], unverified: ['invoice.stripe.com', 'pay.stripe.com'], expired: [400],
    source: 'not confirmed — Stripe\'s hosted invoice / receipt pages, from the coordinator\'s research (27.12.2026), no real sample yet' },
  // the Israeli vendors — senders known, download hosts not confirmed yet: their links go to a person (Morning sends link-only by
  // default — the next to confirm)
  { id: 'morning', label: 'Morning (חשבונית ירוקה)', senders: ['greeninvoice.co.il'], hosts: [], unverified: ['*.greeninvoice.co.il'], source: UNCONFIRMED },
  { id: 'icount', label: 'iCount', senders: ['icount.co.il'], hosts: [], unverified: ['*.icount.co.il'], source: UNCONFIRMED },
  { id: 'invoice4u', label: 'Invoice4u', senders: ['invoice4u.co.il'], hosts: [], unverified: ['*.invoice4u.co.il'], source: UNCONFIRMED },
  { id: 'rivhit', label: 'רווחית', senders: ['rivhit.co.il'], hosts: [], unverified: ['*.rivhit.co.il'], source: UNCONFIRMED },
  { id: 'cardcom', label: 'Cardcom', senders: ['cardcom.co.il', 'cardcom.solutions'], hosts: [], unverified: ['*.cardcom.co.il', '*.cardcom.solutions'], source: UNCONFIRMED },
  // 2.168.0 — confirmed from a real sample
  { id: 'payplus', label: 'PayPlus', senders: ['payplus.co.il'], hosts: ['inv.payplus.co.il', 'restapi.payplus.co.il'], unverified: ['*.payplus.co.il'],
    direct: payplusDirect, lateMs: 30 * 60_000,
    paths: { 'inv.payplus.co.il': /^\/view\/[A-Za-z0-9]{16,200}\/?$/, 'restapi.payplus.co.il': /^\/api\/inv\/downloadDoc\/[A-Za-z0-9]{16,200}\/ORIGINAL$/ },
    source: 'a real tax invoice-receipt to a pilot business (Aviv, 01.01.2027): the mail\'s button → an AWS SES click-tracking link (awstrack.me) wrapping https://inv.payplus.co.il/view/<uid>. That page is a script app with no document link; the app itself downloads https://restapi.payplus.co.il/api/inv/downloadDoc/<uid>/ORIGINAL?direct=true — checked by hand on the real link: 200 application/pdf (%PDF), no login. A document that asks a verification code (PayPlus error 631) answers JSON, not a PDF — a person checks it' },
  { id: 'grow', label: 'Grow (משולם)', senders: ['meshulam.co.il', 'grow.business'], hosts: [], unverified: ['*.meshulam.co.il', '*.grow.business'], source: UNCONFIRMED },
  { id: 'tranzila', label: 'Tranzila', senders: ['tranzila.com'], hosts: [], unverified: ['*.tranzila.com'], source: UNCONFIRMED },
  { id: 'sumit', label: 'SUMIT', senders: ['sumit.co.il', 'officeguy.co.il'], hosts: [], unverified: ['*.sumit.co.il', '*.officeguy.co.il'], source: UNCONFIRMED },
];
/**
 * Sites that need a login to show an invoice (Google, Meta, Apple, Amazon, Shopify, Wix, Zoom, Microsoft, PayPal): their links are
 * never fetched nor offered — the attachment if there is one, else the mail is "חשבונית בגוף המייל — דרושה בדיקה ידנית"
 */
export const LOGIN_SITES = ['google.com', 'facebook.com', 'meta.com', 'apple.com', 'amazon.com', 'shopify.com', 'wix.com', 'zoom.us', 'microsoft.com',
  'live.com', 'office.com', 'paypal.com', 'instagram.com'];

// ---- hosts and senders -------------------------------------------------------------------------------------------------------
const cleanHost = (h: string) => h.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
export function hostMatches(host: string, rule: string): boolean {
  const h = cleanHost(host), r = rule.toLowerCase();
  if (r.startsWith('*.')) { const base = r.slice(2); return h.endsWith(`.${base}`) && h.length > base.length + 1; }
  return h === r;
}
const confirmed = (a: LinkAdapter, host: string) => a.hosts.some((r) => hostMatches(host, r));
/** the vendor a host is of: a confirmed host, or one of its unverified ones (then `verified` false) */
export function adapterOfHost(host: string, list: LinkAdapter[] = ADAPTERS): { adapter: LinkAdapter; verified: boolean } | null {
  for (const a of list) if (confirmed(a, host)) return { adapter: a, verified: true };
  for (const a of list) if ((a.unverified ?? []).some((r) => hostMatches(host, r))) return { adapter: a, verified: false };
  return null;
}
/** the address's domain of a From ("שם <a@b.co.il>" / "a@b.co.il"), lower case; '' when none */
export function senderDomain(from: unknown): string {
  const s = String(from ?? '');
  const m = /<([^<>\s]{1,320})>/.exec(s) ?? /([^\s<>"']{1,320}@[^\s<>"']{1,255})/.exec(s);
  const addr = (m?.[1] ?? '').toLowerCase();
  const at = addr.lastIndexOf('@');
  return at > 0 ? cleanHost(addr.slice(at + 1)) : '';
}
export function adapterOfSender(from: unknown, list: LinkAdapter[] = ADAPTERS): LinkAdapter | null {
  const d = senderDomain(from);
  if (!d) return null;
  return list.find((a) => a.senders.some((s) => d === s || d.endsWith(`.${s}`))) ?? null;
}
/** the site a host belongs to — its last two labels, three under a second-level of a country ("co.il", "org.uk", "com.au") */
export function siteOf(host: string): string {
  const parts = cleanHost(host).split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const second = parts[parts.length - 2];
  const cc = parts[parts.length - 1].length === 2 && /^(co|org|net|gov|ac|com|edu|muni|k12)$/.test(second);
  return parts.slice(cc ? -3 : -2).join('.');
}
export const isLoginSite = (host: string) => LOGIN_SITES.includes(siteOf(host));

// ---- click-tracking wrappers ------------------------------------------------------------------------------------------------
/**
 * 2.168.0 — a mail service's click-tracking link that carries the real address inside it (Amazon SES: https://<id>.r.<region>.
 * awstrack.me/L0/<the address, encoded>/…): the real address is read from the link itself — the tracker is never opened, and the
 * real address is judged as any link (its host, its vendor, the visible text). Only this exact shape; an https address inside.
 */
export function unwrapTracking(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:' || !/^[a-z0-9]{1,40}\.r\.[a-z]{2}-[a-z]+-\d\.awstrack\.me$/.test(u.hostname)) return null;
  const m = /^\/L0\/([^/]{1,2000})\//.exec(u.pathname);
  if (!m) return null;
  let inner: string;
  try { inner = decodeURIComponent(m[1]); } catch { return null; }
  try { const i = new URL(inner); return i.protocol === 'https:' && !i.username && !i.password ? i.href : null; } catch { return null; }
}

// ---- finding the links -------------------------------------------------------------------------------------------------------
export interface LinkCandidate { url: string; host: string; text: string; via: 'anchor' | 'text'; /** the click-tracker's host the address was read out of */ tracker?: string }
/** at most this many links of one mail are looked at (a newsletter of 300 links is not walked) */
export const MAX_LINKS = 40;
/** at most this many anchors of one mail are read (a hostile body of tens of thousands of "<a"s stops here) */
export const MAX_ANCHORS = 5000;
/** the visible words of a download / view button (Hebrew and English) */
export const DOWNLOAD_WORDS = /להורדת|להורדה|הורדת\s*(ה)?(מסמך|חשבונית|קבלה|קובץ)|לצפייה\s*ב|צפייה\s*ב(מסמך|חשבונית|קבלה)|הצג(ת)?\s*(את\s*)?(ה)?(מסמך|חשבונית|קבלה)|download|view\s*(the\s*|your\s*)?(invoice|receipt|document|bill)|(invoice|receipt)\s*pdf|\bpdf\b/i;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decodeEntities = (s: string) => s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, e: string) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return ENTITIES[e.toLowerCase()] ?? m;
});
/** the visible words of an HTML piece: tags out (one pass — no regex over a tag of unknown length), entities decoded */
export function visible(inner: string, max = 300): string {
  let out = '', inTag = false;
  for (let i = 0; i < inner.length && out.length < max * 4; i++) {
    const c = inner[i];
    if (c === '<') inTag = true; else if (c === '>') { inTag = false; out += ' '; } else if (!inTag) out += c;
  }
  return decodeEntities(out).replace(/\s+/g, ' ').trim().slice(0, max);
}
const hostOf = (url: string) => { try { return cleanHost(new URL(url).hostname); } catch { return ''; } };
/**
 * The links of a mail: every <a href> of its HTML (the anchor's visible text with it), then the bare https links of its text — the
 * same address once, MAX_LINKS at most. Linear: each anchor's tag and inside are found with a bounded indexOf, never a regex over
 * the whole body.
 */
export function findLinks(html: string, text: string, keep?: (c: LinkCandidate) => boolean): LinkCandidate[] {
  const out: LinkCandidate[] = [];
  const seen = new Set<string>();
  const add = (raw: string, t: string, via: LinkCandidate['via']) => {
    const given = decodeEntities(raw.trim());
    if (out.length >= MAX_LINKS || !/^https?:\/\//i.test(given) || given.length > 2000) return;
    // normalized as the database keeps it (lower-case scheme and host, punycode) — the same link written twice is one
    let url: string;
    try { url = new URL(given).href; } catch { return; }
    const inner = unwrapTracking(url);
    const tracker = inner ? hostOf(url) || undefined : undefined;
    if (inner) url = inner;
    if (url.length > 2000 || seen.has(url)) return;
    const host = hostOf(url);
    if (!host) return;
    seen.add(url);
    const c: LinkCandidate = { url, host, text: t, via, ...(tracker ? { tracker } : {}) };
    // `keep` (linksOfMail: a link worth judging) — 50 menu / tracking links before the button do not use up MAX_LINKS
    if (keep && !keep(c)) return;
    out.push(c);
  };
  const h = html.slice(0, 400_000), low = h.toLowerCase();
  // the next '>' and the next '</a' are cached (the positions only move forward): every search is amortized linear — a body of
  // 40,000 "<a href=x>" never makes each anchor scan to the end of the body
  let gt = -2, endA = -2;
  const nextGt = (from: number) => { if (gt !== -1 && gt < from) gt = low.indexOf('>', from); return gt; };
  const nextEnd = (from: number) => { if (endA !== -1 && endA < from) endA = low.indexOf('</a', from); return endA; };
  let anchors = 0;
  for (let i = low.indexOf('<a'); i >= 0 && out.length < MAX_LINKS && anchors < MAX_ANCHORS; i = low.indexOf('<a', i + 2)) {
    const next = low.charCodeAt(i + 2);
    if (!(next === 32 || next === 9 || next === 10 || next === 13)) continue;           // "<a " — not "<abbr"
    anchors++;
    const close = nextGt(i);
    if (close < 0) break;
    if (close - i > 4000) continue;
    const tag = h.slice(i, close);
    const m = /\bhref\s*=\s*(?:"([^"]{0,2000})"|'([^']{0,2000})'|([^\s>]{1,2000}))/i.exec(tag);
    if (!m) continue;
    const end = nextEnd(close);
    const inner = end > 0 && end - close < 4000 ? h.slice(close + 1, end) : '';
    add(m[1] ?? m[2] ?? m[3] ?? '', visible(inner), 'anchor');
  }
  const t = text.slice(0, 200_000);
  let bare = 0;
  for (const m of t.matchAll(/https:\/\/[^\s<>"'()[\]{}]{1,2000}/g)) { if (out.length >= MAX_LINKS || ++bare > MAX_ANCHORS) break; add(m[0].replace(/[.,;:!?]+$/, ''), '', 'text'); }
  return out;
}

// ---- judging a link ----------------------------------------------------------------------------------------------------------
export type ReviewReason = 'host' | 'unverified' | 'sender' | 'not_https';
export type LinkVerdict =
  /** a confirmed download link of a vendor, in that vendor's own mail — fetched */
  | { status: 'fetch'; url: string; host: string; adapter: LinkAdapter }
  /** a person checks it (the host is shown — never the address): `host` — no vendor's; `unverified` — a vendor's host not confirmed
   *  yet; `sender` — a vendor's host in a mail not from that vendor; `not_https` */
  | { status: 'review'; url: string; host: string; reason: ReviewReason; adapter: LinkAdapter | null }
  /** never fetched, never offered: the visible text names another site than the href (phishing), or an address with a password */
  | { status: 'blocked'; url: string; host: string; reason: 'text_mismatch' | 'credentials' };
const DOMAIN_IN_TEXT = /(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?=[\s/:?#)\]]|$)/gi;
/** a file name is not a site: "Invoice-1518979.pdf" ends like a domain, but its "TLD" is a file's extension */
const FILE_EXTENSIONS = new Set(['pdf', 'jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'html', 'htm', 'doc', 'docx', 'xls', 'xlsx', 'zip', 'csv', 'txt', 'xml', 'json', 'eml']);
/** the first site the visible text names (a file name — not one) */
function shownSite(text: string): string | undefined {
  for (const m of text.slice(0, 300).matchAll(DOMAIN_IN_TEXT)) {
    const tld = m[1].slice(m[1].lastIndexOf('.') + 1).toLowerCase();
    if (!FILE_EXTENSIONS.has(tld)) return m[1];
  }
  return undefined;
}
/**
 * What is done with one link of a mail from `from`. A link is looked at only when it is a vendor's host, or its words are a download
 * button's (DOWNLOAD_WORDS) / it ends ".pdf" — a newsletter's other links are not (null); a login site's — never (null).
 */
export function judgeLink(c: LinkCandidate, from: unknown, list: LinkAdapter[] = ADAPTERS): LinkVerdict | null {
  if (isLoginSite(c.host)) return null;
  const vendor = adapterOfHost(c.host, list);
  // the visible text shows a site: it must be the href's — always for a vendor's site in the text (phishing in a vendor's name)
  const shown = shownSite(c.text);
  // the text showing the click-tracker's own address (a plain-text mail made HTML) is not another site
  const mismatch = Boolean(shown && siteOf(shown) !== siteOf(c.host) && !(c.tracker && siteOf(shown) === siteOf(c.tracker)));
  const shownVendor = Boolean(shown && (adapterOfHost(shown, list) || list.some((x) => x.senders.some((d) => siteOf(shown) === siteOf(d)))));
  const looks = vendor || shownVendor || DOWNLOAD_WORDS.test(c.text) || /\.pdf(?:[?#]|$)/i.test(c.url);
  if (!looks) return null;
  let u: URL;
  try { u = new URL(c.url); } catch { return null; }
  if (u.username || u.password) return { status: 'blocked', url: c.url, host: c.host, reason: 'credentials' };
  if (mismatch) return { status: 'blocked', url: c.url, host: c.host, reason: 'text_mismatch' };
  const a = vendor?.adapter ?? null;
  // not https: never a vendor's (no retry / approve path can ever fetch it as one)
  if (u.protocol !== 'https:' || (u.port && u.port !== '443')) return { status: 'review', url: c.url, host: c.host, reason: 'not_https', adapter: null };
  if (!vendor) return { status: 'review', url: c.url, host: c.host, reason: 'host', adapter: null };
  if (adapterOfSender(from, list)?.id !== vendor.adapter.id) return { status: 'review', url: c.url, host: c.host, reason: 'sender', adapter: a };
  if (!vendor.verified || !pathConfirmed(vendor.adapter, c.url)) return { status: 'review', url: c.url, host: c.host, reason: 'unverified', adapter: a };
  return { status: 'fetch', url: c.url, host: c.host, adapter: vendor.adapter };
}
/** the links of one mail worth anything (fetch / review / blocked), the fetchable first */
export function linksOfMail(html: string, text: string, from: unknown, list: LinkAdapter[] = ADAPTERS): LinkVerdict[] {
  const v: LinkVerdict[] = [];
  findLinks(html, text, (c) => { const j = judgeLink(c, from, list); if (j) v.push(j); return j !== null; });
  const rank = (x: LinkVerdict) => (x.status === 'fetch' ? 0 : x.status === 'review' ? 1 : 2);
  return v.sort((a, b) => rank(a) - rank(b));
}

// ---- an invoice only in the body ---------------------------------------------------------------------------------------------
/**
 * A mail with no file and no link that still reads like an invoice — invoice words AND an amount (₪ / ש"ח / NIS / ILS, or "סה"כ"
 * with a number): the screen asks a person ("חשבונית בגוף המייל — דרושה בדיקה ידנית") instead of "no file". Never read as an
 * invoice by itself (no amount is taken from the text).
 */
export function looksLikeBodyInvoice(text: string): boolean {
  const t = text.slice(0, 200_000);
  // "קבלה" as a word (with a prefix letter: הקבלה, בקבלה) — never inside "התקבלה" / "קבלת" (an order confirmation is not a receipt)
  if (!/חשבונית|(?:^|[^\u05d0-\u05ea])[הובלמש]{0,2}קבלה(?![\u05d0-\u05ea])|invoice|receipt/i.test(t)) return false;
  // linear: an amount is a digit right before the currency (never "[\d,]*" — a run of 60,000 digits made that quadratic)
  return /₪\s?\d|\d,?\s?(?:₪|ש["״']?ח|nis\b|ils\b)|(?:סה["״]?כ|סך הכל|total)[^\d\n]{0,20}\d/i.test(t);
}

// ---- fetching ------------------------------------------------------------------------------------------------------------------
export const LINK_MAX_BYTES = 15 * 1024 * 1024;
export const LINK_TIMEOUT_MS = 15_000;
export type LinkResult =
  | { kind: 'file'; bytes: Uint8Array; type: string }
  /** 404 / 410 (and the vendor's own — Stripe's 400), or a page that says the link expired */
  | { kind: 'expired' }
  /** a person checks it: a login / password / consent page, a page with no document link, not a document, too big, a redirect off
   *  the vendor's hosts (`host` — that hop's) */
  | { kind: 'review'; reason: 'login' | 'consent' | 'no_document' | 'not_document' | 'too_large' | 'redirect' | 'forbidden' | 'not_https'; host?: string }
  /** a hop to a private / internal address — never fetched */
  | { kind: 'blocked'; reason: 'private' };
const DOC_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png']);
const EXPIRED_WORDS = /פג\s*תוקף|פג\s*תוקפו|הקישור\s*(אינו|לא)\s*(בתוקף|תקף)|הקישור\s*פג|link\s*(has\s*)?expired|expired\s*link|no\s*longer\s*available|הקובץ\s*לא\s*נמצא|המסמך\s*לא\s*נמצא|file\s*not\s*found/i;
const isHtml = (b: Uint8Array, ct: string | null) => /text\/html|application\/xhtml/i.test(ct ?? '') || /^\s*</.test(Buffer.from(b.subarray(0, 200)).toString('latin1'));
/** a page that asks for a person (never filled, never clicked): a password / login, or a terms / consent checkbox */
export function pageNeedsPerson(html: string): 'login' | 'consent' | null {
  const low = html.slice(0, 300_000).toLowerCase();
  if (/<input[^>]{0,400}type\s*=\s*["']?password/.test(low) || (/<form[^>]{0,400}>/.test(low) && /(log\s?in|sign\s?in|התחבר|כניסה\s*למערכת|סיסמ)/.test(low))) return 'login';
  if (/type\s*=\s*["']?checkbox/.test(low) && /(i\s*agree|accept|terms|תנאי\s*(ה)?שימוש|מאשר|מסכים|הסכמה)/.test(low)) return 'consent';
  return null;
}
const classify = (e: unknown): LinkResult | null => {
  if (e instanceof HostNotAllowedError) return { kind: 'review', reason: 'redirect', host: e.host };
  if (e instanceof BlockedUrlError) {
    const m = String(e.message);
    if (/only https/.test(m)) return { kind: 'review', reason: 'not_https' };
    if (/private address|ip addresses|internal host|credentials|non-standard port/.test(m)) return { kind: 'blocked', reason: 'private' };
    if (/too large/.test(m)) return { kind: 'review', reason: 'too_large' };
    if (/too many redirects|redirect without/.test(m)) return { kind: 'review', reason: 'redirect' };
  }
  return null;            // the time, the network — for now (the caller's DownloadError)
};
/**
 * Fetches one judged link (status 'fetch'): a file (by its bytes) — kept; an HTML viewer page — ONE link on it to the same vendor's
 * confirmed hosts that looks like the document (its words or ".pdf") is followed, never a second page; a page that asks for a
 * person (pageNeedsPerson) or says the link expired — not followed. A passing failure (the time, the network, 5xx; a 404 / 429 of a
 * vendor that makes the document late, soon after the mail — `receivedAt`) throws DownloadError (passing) — the timer tries again.
 */
/** the vendor's 404 / 429 soon after the mail (its `lateMs`): the document is not made yet — a passing failure, NOT a try */
export class NotReadyError extends DownloadError {
  constructor(status: number) { super(`link ${status} (not made yet)`, true); this.name = 'NotReadyError'; }
}
export async function resolveLink(v: { url: string; adapter: LinkAdapter }, o: { timeoutMs?: number; deps?: PublicFetchDeps; receivedAt?: string; now?: () => number } = {}): Promise<LinkResult> {
  const allowed = (h: string) => confirmed(v.adapter, h);
  const young = v.adapter.lateMs !== undefined && o.receivedAt !== undefined && (o.now ?? Date.now)() - Date.parse(o.receivedAt) < v.adapter.lateMs;
  // ONE deadline for the whole link (the viewer page and the file share it) — the webhook / the timer never pass their budget
  const deadline = Date.now() + (o.timeoutMs ?? LINK_TIMEOUT_MS);
  const get = async (url: string) => {
    const left = deadline - Date.now();
    if (left < 500) throw new DownloadError('link timeout', true);
    try {
      return await safeFetchPublic(url, { maxBytes: LINK_MAX_BYTES, timeoutMs: left, hostAllowed: allowed,
        accept: 'application/pdf,image/jpeg,image/png,text/html;q=0.5' }, o.deps);
    } catch (e) {
      const c = classify(e);
      if (c) return c;
      throw new DownloadError('link download', true);
    }
  };
  const answer = async (url: string, depth: number): Promise<LinkResult> => {
    // a vendor with proved paths: nothing else on its hosts is opened
    if (!pathConfirmed(v.adapter, url)) return { kind: 'review', reason: 'not_document' };
    const r = await get(url);
    if ('kind' in r) return r;
    if ((r.status === 404 || r.status === 429) && young) throw new NotReadyError(r.status);
    if (r.status === 404 || r.status === 410 || (v.adapter.expired ?? []).includes(r.status)) return { kind: 'expired' };
    if (r.status === 401 || r.status === 403) return { kind: 'review', reason: 'forbidden' };
    if (r.status >= 500 || r.status === 408 || r.status === 429) throw new DownloadError(`link ${r.status}`, true);
    if (r.status !== 200) return { kind: 'review', reason: 'not_document' };
    const type = sniffType(r.bytes);
    if (type && DOC_TYPES.has(type)) return { kind: 'file', bytes: r.bytes, type };
    if (!isHtml(r.bytes, r.headers.get('content-type'))) return { kind: 'review', reason: 'not_document' };
    const html = Buffer.from(r.bytes.subarray(0, 400_000)).toString('utf8');
    if (EXPIRED_WORDS.test(visible(html.slice(0, 100_000), 20_000))) return { kind: 'expired' };
    const person = pageNeedsPerson(html);
    if (person) return { kind: 'review', reason: person };
    if (depth > 0) return { kind: 'review', reason: 'no_document' };
    // the viewer page: one link to the document, on the vendor's own confirmed hosts
    const base = new URL(r.url);
    const anchors = findLinks(html.replace(/href\s*=\s*(["'])\//gi, (_m, q: string) => `href=${q}${base.origin}/`), '');
    const next = anchors.find((c) => allowed(c.host) && (DOWNLOAD_WORDS.test(c.text) || /\.pdf(?:[?#]|$)/i.test(c.url)));
    if (!next) return { kind: 'review', reason: 'no_document' };
    return answer(next.url, depth + 1);
  };
  let first = v.url;
  if (v.adapter.direct) { try { first = v.adapter.direct(new URL(v.url)) ?? v.url; } catch { /* the link as it is */ } }
  return answer(first, 0);
}

/** the words of a link that is not fetched, for the screen (with the host only — never the address) — the screen's module */
export { LINK_REASON_HE } from '@/features/mail-invoices/mail-invoices';
