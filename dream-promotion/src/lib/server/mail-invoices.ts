import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { israelParts } from '@/lib/il-time';
import { sanitizeExtraction } from '@/features/finance/expenses';
import {
  AI_STATUS_LABEL, CODE_RE, KEEP_TYPES, MAIL_CATEGORIES, MAX_FILE_BYTES, ZIP_MAX_BYTES, ZIP_MAX_FILES, aiValues, cleanDomain, codesFor, extOf, inboxAddress,
  gmailVerified, isGmailConfirmation, isMonth, monthOf, monthRange, parseGmailConfirmation, planAttachments, isInlineLogo, sniffType, summariesFromDb, summaryCsv, toMailFile,
  toMailMessage, zipPlan, SUMMARY_NAME, MAIL_MIGRATION, toMailLink, isOwnDocument, type MailFile, type MailLink,
  MAIL_RETRIES,
} from '@/features/mail-invoices/mail-invoices';
import { safeFetchPublic, type PublicFetchDeps } from './safe-fetch';
import { ADAPTERS, adapterOfHost, adapterOfSender, linksOfMail, looksLikeBodyInvoice, resolveLink, LINK_TIMEOUT_MS, NotReadyError, type LinkAdapter, type LinkVerdict } from './mail-links';
import { DownloadError, downloadPassing } from './mail-download';
import { SCAN_MAX_BYTES, SCAN_TYPES, readSupplierDocument, supplierDocPrompt, type ExtraKey } from './supplier-doc-reader';
import { estimateUsd, releaseHold, spendGate } from './ai/spend';
import { adminDb, userFromRequest } from './admin';
import { blockedFor, canUseBusiness, readBlockedFor, workBusiness } from './business';
import { logGeneration } from './ai/ledger';
import { SCAN_MODEL } from './ai/config';
import { dosTime, zipWriter } from './zip-store';
import { decodeWords, forwardedParts, isEmlAttachment, mimeFiles } from './mail-mime';
import { bodyLines, buildBodyPdf } from './mail-body-pdf';

/**
 * 2.161.0 — "חשבוניות מהמייל" on the server (migration 20261228009600). Resend receives the mail of the subdomain (MX on
 * MAIL_INVOICES_DOMAIN only — the root's mail untouched) and calls /api/mail-invoices/webhook with the metadata (no body, no bytes);
 * the server asks Resend for the attachments (signed URLs) and keeps only PDFs / pictures in the private bucket `mail-invoices`.
 * ARCHIVE ONLY — never an expense, a document, a payment or anything of the books.
 * Every write is the service role's, always with the business of the row (the inbox the mail came to) — never one of a request.
 * Privacy: the sender, the subject and the file names are stored for the owner only — never in a log (counts and codes only).
 * The Resend facts used here come from the type definitions of the `resend` npm SDK 6.51.2 (resend.com could not be opened from the
 * build machine, 26.12.2026) — STATUS.md lists what the owner checks in Resend's dashboard.
 */
export const BUCKET = 'mail-invoices';
const API = 'https://api.resend.com';

/** the database's functions (migration 9600 — service role only; the people's are the `_as` ones, which decide who again) */
export const FN = {
  role: 'mail_invoice_role',
  inboxLookup: 'mail_invoice_inbox_lookup',
  inboxOpen: 'mail_invoice_inbox_open_as',
  inboxReplace: 'mail_invoice_inbox_replace_as',
  inboxRead: 'mail_invoice_inbox_as',
  gmailSave: 'mail_invoice_gmail_confirm_save',
  messageRegister: 'mail_invoice_message_register',
  messageFinish: 'mail_invoice_message_finish',
  fileBySha: 'mail_invoice_file_by_sha',
  fileRegister: 'mail_invoice_file_register',
  messagesClaim: 'mail_invoice_messages_claim',
  filesClaim: 'mail_invoice_files_claim',
  fileRelease: 'mail_invoice_file_release',
  summary: 'mail_invoice_summary_as',
  aiFinish: 'mail_invoice_file_ai_finish',
  fileEdit: 'mail_invoice_file_edit_as',
  fileReread: 'mail_invoice_file_reread_as',
  bulkProgress: 'mail_invoice_bulk_progress',
  // 9800 — the links of a mail (the url: the server only)
  linkRegister: 'mail_invoice_link_register',
  linksClaim: 'mail_invoice_links_claim',
  linkFinish: 'mail_invoice_link_finish',
  linksRead: 'mail_invoice_links_as',
  /** 2.167.0 (migration 20261231010200): the same list + each link's origin_from / origin_subject */
  linksReadOrigin: 'mail_invoice_links_with_origin_as',
  linkRetry: 'mail_invoice_link_retry_as',
  linkApprove: 'mail_invoice_link_approve_as',
  /** 2.169.0 (10300): a 'body_invoice' mail back to the timer, to be kept as a PDF of its body — the owner */
  bodyAgain: 'mail_invoice_message_body_again_as',
  linkOrigin: 'mail_invoice_link_origin',
  // 9900 (2.164.0) — the owner's full delete (the sha remembered: never kept again), and "קריאה מחדש" of every readable file
  fileDelete: 'mail_invoice_file_delete_as',
  filesRereadAll: 'mail_invoice_files_reread_all_as',
} as const;

export interface MailEnv {
  domain: string; secret: string; apiKey: string;
  /** MAIL_INVOICES_AUTHSERV_ID — the authserv-id our receiver (Resend) stamps on Authentication-Results; none → Gmail never verified */
  authservId?: string | null;
}
/** the three settings of Vercel (never in code or a log): without all of them nothing is received and the screen says so */
export function mailEnv(env: Record<string, string | undefined> = process.env): MailEnv | null {
  const domain = cleanDomain(env.MAIL_INVOICES_DOMAIN), secret = String(env.RESEND_INBOUND_WEBHOOK_SECRET ?? '').trim(), apiKey = String(env.RESEND_API_KEY ?? '').trim();
  const authservId = String(env.MAIL_INVOICES_AUTHSERV_ID ?? '').trim() || null;
  return domain && secret && apiKey ? { domain, secret, apiKey, authservId } : null;
}

/** a table / function of 9600 that is not there yet */
export const notReady = (e: { code?: string; message?: string } | null | undefined) =>
  Boolean(e && (e.code === 'PGRST202' || e.code === '42883' || e.code === '42P01' || e.code === 'PGRST205'));

const log = (line: string) => console.log(`[mail-invoices] ${line}`);

// ---- the webhook's signature (Standard Webhooks, as the `standardwebhooks` package the SDK uses) --------------------------------
export type SignatureCheck = 'ok' | 'missing' | 'stale' | 'bad' | 'no_secret';
export const SIGNATURE_TOLERANCE_S = 5 * 60;
/**
 * The signed content is `${id}.${timestamp}.${raw body}`, HMAC-SHA256 with the secret (after "whsec_", base64) — the header holds
 * space-separated "v1,<base64>" (more than one while a secret is rotated). The headers are webhook-* or svix-* (both accepted). A
 * timestamp more than 5 minutes away is refused (a replayed call). Compared in constant time.
 */
export function verifySignature(raw: string, headers: Headers, secret: string, nowMs = Date.now()): SignatureCheck {
  if (!secret) return 'no_secret';
  const h = (k: string) => headers.get(`webhook-${k}`) ?? headers.get(`svix-${k}`) ?? '';
  const id = h('id'), ts = h('timestamp'), sig = h('signature');
  if (!id || !ts || !sig) return 'missing';
  if (!/^\d{1,12}$/.test(ts) || Math.abs(nowMs / 1000 - Number(ts)) > SIGNATURE_TOLERANCE_S) return 'stale';
  let key: Buffer;
  try { key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64'); } catch { return 'bad'; }
  if (!key.length) return 'bad';
  const want = createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest();
  for (const part of sig.split(' ')) {
    const [v, b64] = part.split(',', 2);
    if (v !== 'v1' || !b64) continue;
    let got: Buffer;
    try { got = Buffer.from(b64, 'base64'); } catch { continue; }
    if (got.length === want.length && timingSafeEqual(got, want)) return 'ok';
  }
  return 'bad';
}

// ---- Resend ------------------------------------------------------------------------------------------------------------------
export type ResendGet = (path: string) => Promise<{ status: number; json: any }>;
export const resendGet = (apiKey: string): ResendGet => async (path) => {
  const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
/** a file of a signed link (Resend's, any public https host): safeFetchPublic — https, a public address, size and time capped */
export { DownloadError, downloadPassing } from './mail-download';
export const downloadPublic = async (url: string, timeoutMs: number, maxBytes = MAX_FILE_BYTES): Promise<Uint8Array> => {
  const r = await safeFetchPublic(url, { maxBytes, timeoutMs });
  if (r.status !== 200) throw new DownloadError(`download ${r.status}`, r.status >= 500 || r.status === 408 || r.status === 429);
  return r.bytes;
};

export interface ReceiveDeps {
  db: SupabaseClient; env: MailEnv; get: ResendGet;
  /** `maxBytes` — a forwarded mail (".eml") or a raw message may be larger than one file (EML_MAX_BYTES / RAW_MAX_BYTES) */
  download: (url: string, maxBytes?: number) => Promise<Uint8Array>;
  /** the moment past which no new file is started (the webhook's / the timer's time budget) */
  until: number;
  now?: () => number;
  /** 2.163.0 — the links' fetch (safeFetchPublic's lookup / request: tests); none — the network */
  linkDeps?: PublicFetchDeps;
}
/** a new file is started only with this much time left (its download + upload); otherwise 'timeout' — the timer goes on */
export const FILE_BUDGET_MS = 20_000;
const EMAIL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const firstRow = (data: any) => (Array.isArray(data) ? data[0] : data) ?? null;
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
/** the most of an HTML body / raw message read for Gmail's code (a confirmation is a few KB; the cap keeps every regex linear-cost) */
export const MAIL_TEXT_MAX = 200_000;
/** the longest tag read as a tag; a longer "<…" is text (a hostile body cannot make the scan go back over it) */
const TAG_MAX = 2000;
const CLOSE_RAW = /<\/(?:style|script)\s*>/gi;
/**
 * HTML → text, in one pass (the sender chose every byte): <style> / <script> left out, a link's href kept, every other tag a space,
 * a few entities undone. Each "<" looks for its ">" at most TAG_MAX characters on, and the next ">" is found once and reused — linear.
 */
export function stripHtml(html: string): string {
  const h = html.slice(0, MAIL_TEXT_MAX), n = h.length, out: string[] = [];
  let i = 0, gt = -2; // gt: the next ">" at or after the current "<" (-1 = none left; -2 = not looked for yet)
  while (i < n) {
    const lt = h.indexOf('<', i);
    if (lt < 0) { out.push(h.slice(i)); break; }
    out.push(h.slice(i, lt));
    if (gt !== -1 && gt <= lt) gt = h.indexOf('>', lt + 1);
    if (gt < 0 || gt - lt > TAG_MAX) { out.push('<'); i = lt + 1; continue; }
    const tag = h.slice(lt + 1, gt);
    const name = /^\/?([a-zA-Z][a-zA-Z0-9]{0,20})/.exec(tag)?.[1]?.toLowerCase() ?? '';
    i = gt + 1;
    if (!name) { out.push(`<${tag}>`); continue; } // "a < b > c" — text
    if ((name === 'style' || name === 'script') && tag[0] !== '/') {
      CLOSE_RAW.lastIndex = i;
      const c = CLOSE_RAW.exec(h);
      i = c ? c.index + c[0].length : n;
      out.push(' ');
      continue;
    }
    let href: string | undefined;
    const at = name === 'a' && tag[0] !== '/' ? /\bhref\s*=\s*"/i.exec(tag) : null;
    if (at) { const from = at.index + at[0].length, to = tag.indexOf('"', from); if (to > from) href = tag.slice(from, to); }
    out.push(href ? ` ${href} ` : ' ');
  }
  return out.join('').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#(\d{1,7});/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)));
}

export interface ReceiveResult { status: number; body: Record<string, unknown> }
/**
 * One `email.received` event. 200 = nothing more to do here (ignored, done, over the limits, or a mail the timer finishes);
 * 503 = another call is handling this mail right now (its 90-second lease — mail_invoice_message_register): Resend tries again.
 * A mail that stops in the middle (time, a download, Resend, storage) is marked 'failed' with the reason, and the timer
 * (mail_invoice_messages_claim — up to 3 tries) takes it again with fresh links from Resend; a mail left 'processing' (the
 * function was stopped) is taken over after its lease. Idempotent throughout: the same provider_email_id is the same row, the
 * same file (its sha-256) is stored once.
 */
export async function receive(event: any, deps: ReceiveDeps): Promise<ReceiveResult> {
  if (event?.type !== 'email.received') return { status: 200, body: { ok: true, ignored: 'type' } };
  const d = event.data ?? {};
  const emailId = String(d.email_id ?? '');
  if (!EMAIL_ID.test(emailId)) return { status: 200, body: { ok: true, ignored: 'id' } };
  // our address may be only in received_for (a mail Gmail forwards keeps its original To)
  const recipients = [...(Array.isArray(d.to) ? d.to : []), ...(Array.isArray(d.received_for) ? d.received_for : [])];
  const codes = codesFor(recipients, deps.env.domain);
  if (!codes.length) { log('ignored 1 mail (no address of ours)'); return { status: 200, body: { ok: true, ignored: 'address' } }; }
  const inboxes: { inbox_id: string; business_id: string }[] = [];
  for (const code of codes) {
    const { data, error } = await deps.db.rpc(FN.inboxLookup, { p_code: code });
    if (error) {
      if (notReady(error)) return { status: 200, body: { ok: true, ignored: 'not_ready' } };
      log(`inbox lookup failed ${String(error.code ?? '')}`); return { status: 503, body: { ok: false } };
    }
    const row = firstRow(data);
    if (row?.inbox_id && row?.business_id && !inboxes.some((x) => x.business_id === row.business_id)) inboxes.push(row);
  }
  if (codes.length > inboxes.length) log(`ignored ${codes.length - inboxes.length} unknown or replaced address(es)`);
  let busy = 0;
  for (const inbox of inboxes) if ((await registerAndProcess(inbox, d, emailId, deps)) === 'busy') busy++;
  return busy ? { status: 503, body: { ok: false, busy } } : { status: 200, body: { ok: true, businesses: inboxes.length } };
}

type Outcome = 'done' | 'busy' | 'stopped';
/** the texts of Gmail's confirmation that may carry the code (each place Resend may give it), the event's subject last */
function gmailSources(j: any, eventSubject: unknown): string[] {
  const out: string[] = [];
  const add = (v: unknown, max = 20000) => { if (typeof v === 'string' && v) out.push(v.slice(0, max)); };
  add(j.subject, 500);
  const h = j.headers;
  if (h && typeof h === 'object') {
    if (Array.isArray(h)) { for (const x of h) if (x && typeof x === 'object' && /^subject$/i.test(String(x.name ?? ''))) add(String(x.value ?? ''), 500); }
    else for (const [k, v] of Object.entries(h)) if (/^subject$/i.test(k)) add(Array.isArray(v) ? v.join(' ') : String(v ?? ''), 500);
  }
  add(j.text);
  if (typeof j.html === 'string') add(stripHtml(j.html));
  add(text(eventSubject, 500));
  return out;
}
const mergeGot = (a: { code: string | null; url: string | null }, b: { code: string | null; url: string | null }) => ({ code: a.code ?? b.code, url: a.url ?? b.url });
/** quoted-printable → text: soft breaks undone, =XX taken as bytes and the bytes read as UTF-8 (a Hebrew confirmation) */
export function qpDecode(q: string): string {
  const t = q.replace(/=\r?\n/g, ''), te = new TextEncoder(), chunks: Uint8Array[] = [];
  let from = 0;
  for (let i = t.indexOf('='); i >= 0; i = t.indexOf('=', i + 1)) {
    const hex = t.slice(i + 1, i + 3);
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) continue;
    if (i > from) chunks.push(te.encode(t.slice(from, i)));
    chunks.push(Uint8Array.of(parseInt(hex, 16)));
    from = i + 3; i += 2;
  }
  chunks.push(te.encode(t.slice(from)));
  return new TextDecoder().decode(Buffer.concat(chunks));
}
// RFC 2047 words of the subject: decodeWords (mail-mime.ts — in the word's charset when known, else UTF-8)
const B64_LINE = /^[A-Za-z0-9+/=]+$/;
function decodeBody(lines: string[], cte: string): string {
  let t: string;
  if (cte === 'base64') {
    const b: string[] = [];
    for (const l of lines) { const x = l.trim(); if (!x) { if (b.length) break; continue; } if (!B64_LINE.test(x)) break; b.push(x); }
    t = Buffer.from(b.join(''), 'base64').toString('utf8');
  } else t = cte === 'quoted-printable' ? qpDecode(lines.join('\n')) : lines.join('\n');
  return /<[a-z]/i.test(t) && t.includes('>') ? stripHtml(t) : t;
}
/**
 * A raw message (RFC 5322 / MIME) → the text of its parts, decoded (base64 / quoted-printable, HTML stripped), then its subject.
 * Read line by line, no nested regex (the sender chose every byte), only the first MAIL_TEXT_MAX characters. Header lines are left
 * out (a digit run in "X-Error-Code" is not a code) — only the message's Subject is kept, last.
 */
export function decodeMime(raw: string): string {
  const lines = raw.slice(0, MAIL_TEXT_MAX).split('\n');
  const boundaries = new Set<string>(), parts: string[] = [];
  let subject = '', inHead = true, top = true, header = '', cte = '', body: string[] = [];
  const endHeader = () => {
    const m = /^([A-Za-z0-9-]{1,60}):[ \t]*/.exec(header);
    if (m) {
      const k = m[1].toLowerCase(), v = header.slice(m[0].length, 4000);
      if (k === 'content-transfer-encoding') cte = v.trim().toLowerCase();
      else if (k === 'content-type') { const b = /boundary="?([^";\s]{1,200})/i.exec(v); if (b) boundaries.add(b[1]); }
      else if (k === 'subject' && top) subject = decodeWords(v.trim());
    }
    header = '';
  };
  const endPart = () => { if (body.length) parts.push(decodeBody(body, cte)); body = []; };
  for (const raw0 of lines) {
    const l = raw0.endsWith('\r') ? raw0.slice(0, -1) : raw0;
    if (inHead) {
      if (l === '') { endHeader(); inHead = false; }
      else if ((l[0] === ' ' || l[0] === '\t') && header) { if (header.length < 4000) header += ' ' + l.trim().slice(0, 4000); }
      else { endHeader(); header = l.slice(0, 4000); }
      continue;
    }
    if (boundaries.size && l.length <= 210 && l.startsWith('--')) {
      const b = (l.endsWith('--') ? l.slice(2, -2) : l.slice(2)).trim();
      if (boundaries.has(b)) { endPart(); inHead = true; top = false; cte = ''; continue; }
    }
    body.push(l);
  }
  if (inHead) endHeader();
  endPart();
  return [...parts, subject].filter(Boolean).join('\n');
}
/**
 * The attachments a mail already kept: by Resend's attachment id (provider_attachment_id); a row without one (the database before
 * that column) by its name and size — then two different attachments of the same name and size in one mail are one (rare).
 */
async function keptOfMessage(db: SupabaseClient, business: string, message: string) {
  const ids = new Set<string>(), named = new Set<string>();
  const { data } = await db.from('mail_invoice_files').select('*').eq('business_id', business).eq('message_id', message);
  for (const f of (Array.isArray(data) ? data : []) as any[]) {
    if (f.provider_attachment_id) ids.add(String(f.provider_attachment_id));
    else named.add(`${text(f.filename, 255)}|${Number(f.size)}`);
  }
  return { ids, has: (a: { id?: unknown; filename?: unknown; size?: unknown }) =>
    (typeof a.id === 'string' && ids.has(a.id.slice(0, 200))) || named.has(`${text(a.filename, 255)}|${Number(a.size)}`) };
}
/** 2.162.0 — forwarded mails (Gmail's "העבר כקובץ מצורף"): at most this many ".eml" attachments of one mail are opened */
export const MAX_EML_PER_MAIL = 200;
/** at most this many files are kept from the forwarded mails of one mail (each forwarded mail: MAX_FILES_PER_MAIL, as any mail) */
export const MAX_BULK_FILES = 300;
/** a header of Resend's `headers` (an object, or a list of {name, value}), case-insensitive; null when not there */
export function headerValue(h: unknown, name: string): string | null {
  if (!h || typeof h !== 'object') return null;
  const want = name.toLowerCase();
  if (Array.isArray(h)) { for (const x of h) if (x && typeof x === 'object' && String((x as any).name ?? '').toLowerCase() === want) return String((x as any).value ?? ''); return null; }
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === want) return Array.isArray(v) ? v.join(' ') : String(v ?? '');
  return null;
}
/** an ".eml" downloaded up to this size (a mail with a 15 MB PDF is ~20 MB in base64); the raw message of a bulk forward — RAW_MAX_BYTES */
export const EML_MAX_BYTES = 25 * 1024 * 1024;
export const RAW_MAX_BYTES = 40 * 1024 * 1024;
/** the id of a file inside a forwarded mail: "<the .eml's attachment id>#<its place in that mail>" (a retry finds it — kept once) */
export const innerId = (emlId: string, n: number) => `${emlId.slice(0, 180)}#${n}`;
/** register the mail for this business, then handle it — or not: done, over the limits, or another call's right now */
async function registerAndProcess(inbox: { inbox_id: string; business_id: string }, d: any, emailId: string, deps: ReceiveDeps): Promise<Outcome> {
  const now = deps.now ?? Date.now;
  const receivedAt = !Number.isNaN(Date.parse(String(d.created_at))) ? new Date(String(d.created_at)).toISOString() : new Date(now()).toISOString();
  const reg = await deps.db.rpc(FN.messageRegister, {
    p_inbox: inbox.inbox_id, p_provider_email_id: emailId, p_from: text(d.from, 320), p_subject: text(d.subject, 300), p_received_at: receivedAt,
  });
  if (reg.error) {
    // P0002: the address stopped receiving between the lookup and now (replaced, a locked business) — nothing to do
    if (reg.error.code === 'P0002') return 'done';
    log(`register failed ${String(reg.error.code ?? '')}`); return 'busy';
  }
  const m = firstRow(reg.data);
  // over the limits (the database decided): kept as 'failed' / 'limit' (or, past 400 mails a day, not even kept) — nothing more
  if (m?.reason === 'limit' || m?.stored === false) { log('1 mail over the limit'); return 'done'; }
  if (!m?.id) { log('register answered no id'); return 'busy'; }
  if (m.created !== true && m.retake !== true) {
    // another call has it right now (its lease) — Resend tries again; received / no_file / failed (the timer's) — nothing here
    return m.status === 'processing' ? 'busy' : 'done';
  }
  return processMessage({ id: String(m.id), business: inbox.business_id, inbox: inbox.inbox_id, emailId, from: d.from, subject: d.subject, receivedAt, bulk: bulkOf(m) }, deps);
}

/**
 * One registered mail (status 'processing', ours by its lease): Gmail's confirmation, or its attachments — each file started
 * only with FILE_BUDGET_MS left; the type by the bytes (sniffType); what is left out counted (skipped_files). Ends with
 * mail_invoice_message_finish. The webhook and the timer's retry both come here.
 */
/** 'deleted' (9900) — the business's owner deleted this very file before (its sha remembered): not kept, never an error */
type Kept = 'stored' | 'dup' | 'skip' | 'quiet' | 'limit' | 'fail' | 'deleted';
/** 2.169.0: 'body' — a PDF Dream made from a mail's body (a receipt only in its words — mail-body-pdf.ts; migration 10300) */
type FileSource = 'attachment' | 'eml' | 'link' | 'raw' | 'body';
/**
 * One file's bytes of a mail → kept / a duplicate / left out (`quietInline` — a small inline picture of a forwarded mail is not
 * counted). The one way a file of a mail is kept — an attachment, a file of a forwarded mail, a link's download (2.163.0). After
 * 'stored' / 'dup', `lastId` is the file's (the business's file, for a duplicate). `deleted` counts the files the owner deleted
 * before (9900: the database answers status 'deleted' — no row, no id; the upload removed as for any file not created).
 */
function makeKeep(db: SupabaseClient, business: string, message: string, month: string) {
  const out = { lastId: null as string | null, deleted: 0, bodyOff: false, keep: async (bytes: Uint8Array, filename: unknown, meta: { content_type?: unknown; content_disposition?: unknown; content_id?: unknown },
    attId: string | null, quietInline = false, source: FileSource = 'attachment'): Promise<Kept> => {
    out.lastId = null;
    // the bytes decide (the mail's content type is the sender's word); an inline picture this small — a logo
    if (isInlineLogo(meta, bytes.length)) return quietInline ? 'quiet' : 'skip';
    const type = sniffType(bytes);
    if (!type || !KEEP_TYPES[type] || !bytes.length || bytes.length > MAX_FILE_BYTES) return 'skip';
    const sha = sha256(bytes);
    const path = `${business}/${month}/${randomUUID()}.${extOf(type)}`;
    const known = await db.rpc(FN.fileBySha, { p_business: business, p_sha256: sha });
    if (known.error) return 'fail';
    // a file the business has: registered without an upload (the database points this mail to it — "כפילות"), never read again
    const uploaded = !known.data;
    if (uploaded) {
      const up = await db.storage.from(BUCKET).upload(path, bytes, { contentType: type, upsert: false });
      if (up.error) return 'fail';
    }
    const args: Record<string, unknown> = { p_message: message, p_storage_path: path, p_filename: text(filename, 255), p_content_type: type, p_size: bytes.length, p_sha256: sha };
    if (attId) args.p_provider_attachment_id = attId;
    // 9800: where the file came from (p_source); a database before it — without, and before 9700's attachment id — without that too
    let fr = await db.rpc(FN.fileRegister, { ...args, p_source: source });
    if (fr.error && notReady(fr.error)) fr = await db.rpc(FN.fileRegister, args);
    if (fr.error && attId && notReady(fr.error)) { delete args.p_provider_attachment_id; fr = await db.rpc(FN.fileRegister, args); }
    const f = firstRow(fr.data);
    if (uploaded && (fr.error || f?.created !== true)) await db.storage.from(BUCKET).remove([path]);
    // a database before 10300 refuses the source 'body' (22023 / the check 23514): the mail as before ("body_invoice"), never a failure
    if (fr.error && source === 'body' && (fr.error.code === '22023' || fr.error.code === '23514')) { out.bodyOff = true; return 'skip'; }
    if (fr.error || !f) return 'fail';
    if (f.status === 'limit' || f.status === 'refused') return 'limit';
    if (f.status === 'deleted') { out.deleted++; return 'deleted'; }
    out.lastId = typeof f.id === 'string' ? f.id : null;
    return f.status === 'duplicate' ? 'dup' : 'stored';
  } };
  return out;
}

/** 2.163.0 — at most this many links of one source (a mail / a forwarded mail) are downloaded, and this many registered for a person */
export const MAX_LINKS_FETCHED = 5;
export const MAX_LINKS_REVIEWED = 5;
/** 2.167.0 — the forwarded mail a link came from (its sender and subject, as written in it) — shown with the link, never logged */
export type LinkOrigin = { from: string; subject: string };
/** the links of a forwarded mail's bodies — each message's with its own sender (mimeFiles: `message`, `froms`); 2.167.0: each with
 *  its forwarded mail's sender and subject (`origin`, for the screen) */
export function linksOfBodies(bodies: { message: number; html: boolean; text: string }[], froms: Record<number, string>,
  subjects: Record<number, string> = {}): (LinkVerdict & { origin?: LinkOrigin })[] {
  const by = new Map<number, { html: string; text: string }>();
  for (const b of bodies) { const x = by.get(b.message) ?? { html: '', text: '' }; if (b.html) x.html += `${b.text}\n`; else x.text += `${b.text}\n`; by.set(b.message, x); }
  const seen = new Set<string>(), out: (LinkVerdict & { origin?: LinkOrigin })[] = [];
  for (const [m, x] of by) {
    const from = froms[m] ?? froms[0] ?? '', subject = subjects[m] ?? subjects[0] ?? '';
    for (const v of linksOfMail(x.html, x.text, from)) if (!seen.has(v.url)) { seen.add(v.url); out.push(from || subject ? { ...v, origin: { from, subject } } : v); }
  }
  const rank = (x: LinkVerdict) => (x.status === 'fetch' ? 0 : x.status === 'review' ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}
const textOfBodies = (bodies: { html: boolean; text: string }[]) => bodies.map((b) => (b.html ? stripHtml(b.text) : b.text)).join('\n');

/**
 * One link's download (the webhook's, or the timer's) — resolveLink (the adapter's confirmed hosts on every hop, safeFetchPublic),
 * then the file kept through the same `keep` (source 'link') and the link finished with it. A passing failure: the webhook leaves
 * it 'pending' (the timer's); the timer gives it back — after its last try 'failed' ('not_ready' while the vendor still makes the
 * document, else 'download') — "נסה שוב" on the screen. Never logs the url or the host.
 */
/** a link not ready yet (EZcount makes the PDF ~5 minutes after the mail) is tried again this much later */
export const NOT_READY_MS = 5 * 60_000;
/** mail_invoice_link_finish — with p_retry_at only when given (a database before it: the same call without it) */
async function linkEnd(db: SupabaseClient, id: string, status: string, reason: string | null, file: string | null = null, retryAt?: string): Promise<boolean> {
  const args: Record<string, unknown> = { p_link: id, p_status: status, p_reason: reason, p_file: file };
  if (retryAt) args.p_retry_at = retryAt;
  let { error } = await db.rpc(FN.linkFinish, args);
  if (error && retryAt && notReady(error)) ({ error } = await db.rpc(FN.linkFinish, { p_link: id, p_status: status, p_reason: reason, p_file: file }));
  if (error) log(`link finish failed ${String(error.code ?? '')}`);
  return !error;
}
async function linkDownload(db: SupabaseClient, keeper: ReturnType<typeof makeKeep>, l: { id: string; url: string; adapter: LinkAdapter; attempt: number },
  o: { receivedAt: string; now: () => number; linkDeps?: PublicFetchDeps; timer: boolean; timeoutMs: number }): Promise<'stored' | 'dup' | 'waiting' | 'review' | 'limit' | 'deleted'> {
  const end = (status: string, reason: string | null, file: string | null = null) => linkEnd(db, l.id, status, reason, file);
  const young = l.adapter.lateMs !== undefined && o.now() - Date.parse(o.receivedAt) < l.adapter.lateMs;
  const later = async (why: string, notYet = false): Promise<'waiting' | 'review'> => {
    // "not ready yet" (the vendor still makes the document): back in NOT_READY_MS, the attempt not counted (9800's p_retry_at —
    // 12 times within the link's first 24 hours; after that the database counts it, and the third: failed / 'attempts')
    if (notYet) { await linkEnd(db, l.id, 'pending', null, null, new Date(o.now() + NOT_READY_MS).toISOString()); return 'waiting'; }
    if (!o.timer) return 'waiting';
    if (l.attempt >= 3) { await end('failed', why); return 'review'; }
    await end('pending', null);
    return 'waiting';
  };
  let res: Awaited<ReturnType<typeof resolveLink>>;
  try { res = await resolveLink({ url: l.url, adapter: l.adapter }, { deps: o.linkDeps, receivedAt: o.receivedAt, now: o.now, timeoutMs: o.timeoutMs }); }
  catch (e) {
    if (!downloadPassing(e)) { await end('failed', 'download'); return 'review'; }
    return later(young ? 'not_ready' : 'download', e instanceof NotReadyError);
  }
  if (res.kind === 'expired') { await end('expired', 'expired'); return 'review'; }
  if (res.kind === 'review') { await end('needs_review', res.reason); return 'review'; }
  if (res.kind === 'blocked') { await end('blocked', res.reason); return 'review'; }
  const k = await keeper.keep(res.bytes, `invoice-${l.adapter.id}.${extOf(res.type as any)}`, { content_type: res.type }, `link:${l.id}`.slice(0, 200), false, 'link');
  if (k === 'stored' && keeper.lastId) { await end('downloaded', null, keeper.lastId); return 'stored'; }
  if (k === 'dup' && keeper.lastId) { await end('duplicate', null, keeper.lastId); return 'dup'; }
  if (k === 'limit') { await end('failed', 'limit'); return 'limit'; }
  // 9900: the owner deleted this file before — the link ends 'deleted' with no file, reason 'deleted' ("החשבונית נמחקה בעבר —
  // לא נקלטה": never tried again, nothing kept; 9900's mail_invoice_link_finish). A link whose kept file the owner deletes later
  // is 'deleted' with no reason (delete_as) — "החשבונית נמחקה".
  if (k === 'deleted') { await end('deleted', 'deleted'); return 'deleted'; }
  if (k === 'skip' || k === 'quiet') { await end('needs_review', 'not_document'); return 'review'; }
  return later('storage');
}

/** 9700: the cursor of a bulk forward — forwarded mails finished, files kept over all runs — and the mail's skipped files so far */
interface BulkState { done: number; files: number; skipped: number }
const bulkOf = (r: any): BulkState => ({ done: Math.max(0, Number(r?.bulk_done) || 0), files: Math.max(0, Number(r?.bulk_files) || 0), skipped: Math.max(0, Number(r?.skipped_files) || 0) });
async function processMessage(msg: { id: string; business: string; inbox: string; emailId: string; from: unknown; subject: unknown; receivedAt: string; bulk?: BulkState; attempt?: number },
  deps: ReceiveDeps): Promise<Outcome> {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const business = msg.business;
  let skipped = 0;
  const finish = async (s: 'received' | 'no_file' | 'failed', r: string | null) => {
    // p_skipped: the attachments not kept (the mail's skipped_files — "N קבצים לא נשמרו")
    const { error } = await db.rpc(FN.messageFinish, { p_message: msg.id, p_status: s, p_reason: r, p_skipped: skipped });
    if (error) log(`finish failed ${String(error.code ?? '')}`);
    return !error;
  };
  // a failure kept: the timer tries again (200 to Resend). Not even that written: 503 — Resend tries again (and after the
  // lease, the timer too — a mail left 'processing')
  const stop = async (reason: string): Promise<Outcome> => ((await finish('failed', reason)) ? 'stopped' : 'busy');
  try {
    // Gmail's forwarding confirmation: the code — and only from a mail Google signed (DKIM), the link — go on the address
    if (isGmailConfirmation(msg.from)) {
      const r = await deps.get(`/emails/receiving/${encodeURIComponent(msg.emailId)}`);
      if (r.status < 200 || r.status >= 300) return stop('provider');
      // the mail may come wrapped ({ data: {...} }); every place a code can be: the subject (Resend's, the headers', the event's),
      // the text, the HTML (stripped) — and when none has one, the raw message (MIME, decoded)
      const j: any = r.json && typeof r.json === 'object' && r.json.data && typeof r.json.data === 'object' && !Array.isArray(r.json.data) ? { ...r.json.data, ...r.json } : (r.json ?? {});
      const sources = gmailSources(j, msg.subject);
      let got = parseGmailConfirmation(sources.join('\n'));
      let rawUsed = false;
      if (!got.code && typeof j.raw?.download_url === 'string') {
        try { got = mergeGot(got, parseGmailConfirmation(decodeMime(new TextDecoder().decode(await deps.download(j.raw.download_url))))); rawUsed = true; } catch { /* the raw message is a fallback */ }
      }
      // a privacy-safe picture of what Resend gave (keys, types and lengths — no value, no content): the pilot's code never arrived
      log(`gmail payload keys=${Object.keys(j).slice(0, 30).sort().join(',')} text=${typeof j.text}:${typeof j.text === 'string' ? j.text.length : 0}`
        + ` html=${typeof j.html}:${typeof j.html === 'string' ? j.html.length : 0} headers=${j.headers === null ? 'null' : Array.isArray(j.headers) ? 'array' : typeof j.headers}`
        + `:${j.headers && typeof j.headers === 'object' ? Object.keys(j.headers).length : 0} raw=${typeof j.raw?.download_url === 'string' ? 'link' : typeof j.raw}`
        + ` digits=${/\d{6,12}/.test(sources.join(' ')) ? 'yes' : 'no'} code=${got.code ? 'found' : 'none'}${rawUsed ? ' (raw)' : ''}`);
      const verified = gmailVerified(j.headers, deps.env.authservId);
      if (got.code || (verified && got.url)) {
        const { error } = await db.rpc(FN.gmailSave, { p_inbox: msg.inbox, p_code: got.code, p_url: verified ? got.url : null, p_verified: verified });
        if (error) { log(`gmail save failed ${String(error.code ?? '')}`); return stop('storage'); }
      }
      log(`gmail confirmation ${got.code ? 'with' : 'without'} a code, ${verified ? 'verified' : 'not verified'}`);
      return (await finish('no_file', 'gmail')) ? 'done' : 'busy';
    }

    // the list now (its signed links fresh — a retry of the timer asks again); paged by 100 (Resend's `after` cursor), 3 pages at most
    const all: any[] = [];
    let after = '';
    for (let page = 0; page < 3; page++) {
      const list = await deps.get(`/emails/receiving/${encodeURIComponent(msg.emailId)}/attachments?limit=100${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      if (list.status < 200 || list.status >= 300) return stop('provider');
      const data = (Array.isArray(list.json?.data) ? list.json.data : []) as any[];
      all.push(...data);
      after = typeof data[data.length - 1]?.id === 'string' ? data[data.length - 1].id : '';
      if (list.json?.has_more !== true || !after) break;
    }
    const usable = all.filter((a) => typeof a?.download_url === 'string');
    // 2.162.0: an attachment that is itself a mail (Gmail's "העבר כקובץ מצורף") is opened below — not a file of its own
    const plan = planAttachments(usable.filter((a) => !isEmlAttachment(a)));
    const emlAll = usable.filter((a) => isEmlAttachment(a))
      .sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')));      // one order on every try (the cursor, bulk_done)
    const emls = emlAll.slice(0, MAX_EML_PER_MAIL);
    // the cursor (9700): the forwarded mails before bulk_done are finished — not downloaded again; the direct attachments are
    // counted on the first run only (a later run carries the mail's skipped files — the steps it finishes add theirs)
    const bulk: BulkState = { ...(msg.bulk ?? { done: 0, files: 0, skipped: 0 }) };
    const resuming = bulk.done > 0;
    if (resuming) skipped = bulk.skipped;
    else skipped = plan.skipped.tooLarge + plan.skipped.tooMany + plan.skipped.inline + (emlAll.length - emls.length);
    const month = monthOf(null, msg.receivedAt);
    let stored = 0, dup = 0, limited = 0, bulkFiles = 0, bulkMails = 0;
    let failedReason: string | null = null, bodyUnread = false;
    const timeUp = () => deps.until - now() < FILE_BUDGET_MS;
    // a retry (Resend's, after a lease, or the timer's): the attachments this mail already kept are not downloaded again — else
    // a mail of many slow files never gets past its first ones
    const done = await keptOfMessage(db, business, msg.id);
    const keeper = makeKeep(db, business, msg.id, month);
    const keep = keeper.keep;
    // the direct attachments — on every run (a resumed one too: one that failed for now is tried again; the ones kept are not
    // downloaded again). One that fails never holds up the forwarded mails: for good (4xx, too big, a blocked link) — not kept,
    // counted; for now (5xx, the network) — once more if there is time, then the mail ends 'download' after the forwarded mails
    // (the timer tries again). On a resumed run what was counted before is the database's (skipped_files) — not counted again.
    let directPassing = false;
    for (const a of plan.keep) {
      if (done.has(a)) { stored++; continue; }
      if (timeUp()) { failedReason = 'timeout'; break; }
      let bytes: Uint8Array | null = null;
      for (let t = 0; !bytes; t++) {
        try { bytes = await deps.download(a.download_url); } catch (e) {
          if (!downloadPassing(e)) { if (!resuming) skipped++; break; }
          if (t >= 1 || timeUp()) { directPassing = true; break; }
        }
      }
      if (!bytes) continue;
      const r = await keep(bytes, a.filename, a, typeof a.id === 'string' && a.id ? a.id.slice(0, 200) : null);
      if (r === 'fail') { failedReason ??= 'storage'; continue; }
      if (r === 'stored') stored++; else if (r === 'dup') dup++; else if (r === 'skip') { if (!resuming) skipped++; } else if (r === 'limit') { limited++; break; }
    }
    // ---- 2.163.0: the links of a mail (an invoice behind a "להורדת המסמך" button — mail-links.ts) ----------------------------
    // the mail's own body (Resend's GET — its html / text): once a run, for its links and for the raw message below
    let bodyGot: { status: number; j: any } | null = null;
    const mailBody = async () => {
      if (!bodyGot) {
        const r = await deps.get(`/emails/receiving/${encodeURIComponent(msg.emailId)}`);
        bodyGot = { status: r.status, j: r.json?.data && typeof r.json.data === 'object' && !Array.isArray(r.json.data) ? { ...r.json.data, ...r.json } : (r.json ?? {}) };
      }
      return bodyGot;
    };
    let linksOff = false, originOff = false, linkWaiting = 0, linkReview = 0, linkFiles = 0, bodyInvoices = 0, linkRejected = 0;
    /**
     * The links of one source (the mail, or one forwarded mail): each one to fetch registered (mail_invoice_link_register —
     * the same url of the same mail again is its row: never two) and downloaded now while there is time, else left 'pending' for
     * the timer (retryLinks). The ones a person checks (a host not confirmed, a sender not the vendor's, a phishing text) —
     * registered only when the source kept no file (a newsletter's links are not noise on a mail with its invoice attached).
     */
    const linkStep = async (verdicts: (LinkVerdict & { origin?: LinkOrigin })[], keptHere: boolean): Promise<{ files: number; dups: number; links: number } | 'limit'> => {
      const res = { files: 0, dups: 0, links: 0 };
      if (linksOff || !verdicts.length) return res;
      const register = async (v: LinkVerdict & { origin?: LinkOrigin }, status: 'pending' | 'needs_review' | 'blocked'): Promise<any> => {
        // the vendor is written only for a link whose SENDER was that vendor's (a link to fetch, or one a person checks for its host
        // only) — a link from another sender is 'generic', so "נסה שוב" on it never makes it the vendor's (retryLinks)
        const vendor = v.status === 'blocked' || (v.status === 'review' && v.reason === 'sender') ? 'generic' : v.adapter?.id ?? 'generic';
        // the url as the database keeps it (lower-case scheme and host, punycode) — findLinks gives it so; once more here
        let url = v.url, host = v.host;
        try { const u = new URL(v.url); url = u.href; host = u.hostname.toLowerCase().replace(/\.$/, ''); } catch { /* the database refuses it below */ }
        const reason = status === 'pending' ? null : (v as any).reason ?? null;
        let r = await db.rpc(FN.linkRegister, { p_message: msg.id, p_url: url, p_host: host, p_vendor: vendor, p_status: status, p_reason: reason });
        if (r.error && notReady(r.error)) r = await db.rpc(FN.linkRegister, { p_message: msg.id, p_url: url, p_host: host, p_vendor: vendor, p_status: status });
        if (r.error) {
          if (notReady(r.error)) linksOff = true;
          else {
            // refused (a url the database does not take): never silently gone — the mail says "a link to check by hand"
            linkRejected++;
            log(`link register failed ${String(r.error.code ?? '')}`);
          }
          return null;
        }
        const row = firstRow(r.data);
        // 2.167.0 (migration 20261231010200): the forwarded mail's sender and subject, for the screen — only when still empty there;
        // before the migration / a failure: the link as before (logged by its code only, never the values)
        if (row?.id && v.origin && !originOff) {
          const o = await db.rpc(FN.linkOrigin, { p_link: String(row.id), p_from: Array.from(v.origin.from).slice(0, 320).join(''), p_subject: Array.from(v.origin.subject).slice(0, 300).join('') });
          if (o.error) { if (notReady(o.error)) originOff = true; else log(`link origin failed ${String(o.error.code ?? '')}`); }
        }
        return row?.id ? row : row?.status === 'limit' ? 'limit' : null;
      };
      for (const v of verdicts.filter((x) => x.status === 'fetch').slice(0, MAX_LINKS_FETCHED)) {
        if (v.status !== 'fetch') continue;
        const row = await register(v, 'pending');
        if (linksOff) return res;
        if (row === 'limit') break;
        if (!row) continue;
        res.links++;
        if (row.status === 'downloaded') { res.files++; continue; }
        if (row.status === 'duplicate') { res.dups++; continue; }
        if (row.status === 'deleted') continue;                         // 9900: its file was deleted by the owner — nothing to do
        if (row.status !== 'pending' || timeUp()) { if (row.status === 'pending' || row.status === 'downloading') linkWaiting++; else linkReview++; continue; }
        const r = await linkDownload(db, keeper, { id: String(row.id), url: v.url, adapter: v.adapter, attempt: 0 },
          { receivedAt: msg.receivedAt, now, linkDeps: deps.linkDeps, timer: false, timeoutMs: Math.max(1_000, Math.min(LINK_TIMEOUT_MS, deps.until - now() - 5_000)) });
        if (r === 'limit') return 'limit';
        if (r === 'stored') { res.files++; linkFiles++; } else if (r === 'dup') res.dups++; else if (r === 'waiting') linkWaiting++; else if (r === 'review') linkReview++;
      }
      if (!keptHere && !res.files && !res.dups) {
        for (const v of verdicts.filter((x) => x.status !== 'fetch').slice(0, MAX_LINKS_REVIEWED)) {
          const row = await register(v, v.status === 'blocked' ? 'blocked' : 'needs_review');
          if (linksOff || row === 'limit') break;
          if (row) { res.links++; if (row.status === 'downloaded') res.files++; else if (row.status === 'duplicate') res.dups++; else if (row.status === 'pending' || row.status === 'downloading') linkWaiting++; else if (row.status !== 'deleted') linkReview++; }
        }
      }
      return res;
    };
    // the mail's own links — after its attachments (the same invoice as an attachment and as a link: the same bytes are one file)
    let mainText = '', mainHtml = '', mainPlain = '';
    if (!limited && !failedReason) {
      const b = await mailBody();
      if (b.status >= 200 && b.status < 300) {
        const html = typeof b.j.html === 'string' ? b.j.html.slice(0, MAIL_TEXT_MAX) : '', plain = typeof b.j.text === 'string' ? b.j.text.slice(0, MAIL_TEXT_MAX) : '';
        mainText = `${plain}\n${html ? stripHtml(html) : ''}`; mainHtml = html; mainPlain = plain;
        const lr = await linkStep(linksOfMail(html, plain, msg.from), stored + dup + keeper.deleted > 0);
        if (lr === 'limit') limited++; else { stored += lr.files; dup += lr.dups; }
      } else {
        // the body did not load: its links (maybe the invoice) are unknown — never "received" with none. A passing failure: the
        // timer tries the mail again; after its last try — failed / 'body_unread' ("לא הצלחנו לקרוא את גוף המייל"), for a person
        log(`mail body ${b.status} — its links not read`);
        if ((msg.attempt ?? 0) >= MAIL_RETRIES) bodyUnread = true; else failedReason = 'provider';
      }
    }
    /**
     * 2.169.0 — a receipt written only in a mail's body (no file, no link): the body as a PDF (mail-body-pdf.ts), kept as the mail's
     * file (source 'body') and read as any invoice. Only what was written: the words — no picture, no link followed.
     */
    /** `sentAt` — the mail's own day: the day it arrived, or (2.169.1) a forwarded mail's own Date: header — stable across
     *  re-forwards, so the same receipt forwarded twice is still the same file */
    const keepBody = async (html: string, plain: string, from: string, subject: string, attId: string, sentAt?: string): Promise<Kept> => {
      const lines = bodyLines(html, plain);
      if (!lines.length) return 'skip';
      let bytes: Uint8Array;
      try { bytes = await buildBodyPdf({ from, subject, receivedAt: sentAt, lines }); } catch (e: any) { log(`body pdf failed ${String(e?.name ?? 'error').slice(0, 40)}`); return 'skip'; }
      return keep(bytes, 'גוף המייל.pdf', {}, attId, false, 'body');
    };
    /** a forwarded mail read; null — it fails for good (not kept, counted, the cursor goes past it); 'timeout' / 'download' — stop
     *  here, the cursor stays (the timer tries again; with no progress the 3 tries still bound it) */
    type Opened = Pick<ReturnType<typeof mimeFiles>, 'files' | 'truncated' | 'bodies' | 'froms' | 'subjects' | 'dates'> | null | 'timeout' | 'download';
    /**
     * The forwarded mails, one step each, from the cursor on: its files kept (a file of an earlier try found by its id), then the
     * cursor moved with the step's counts in ONE call (mail_invoice_bulk_progress — forward only, so a step is never counted
     * twice; a step that moves it resets the timer's tries — a re-forward of old invoices, all duplicates, still progresses).
     * A forwarded mail that does not open (null — never downloads) is counted as not kept, and the next ones go on.
     */
    const steps = async (n: number, idOf: (k: number) => string, open: (k: number) => Promise<Opened>, src: FileSource) => {
      for (let k = bulk.done; k < n; k++) {
        if (timeUp()) { failedReason = 'timeout'; return; }
        const got = await open(k);
        if (got === 'timeout' || got === 'download') { failedReason = got; return; }
        let files = 0, dups = 0, skips = 0;
        const deletedBefore = keeper.deleted;
        if (!got) skips++;
        else {
          if (got.truncated) skips++;                                     // "לא כל הקבצים נשמרו" — never dropped silently
          const p = planAttachments(got.files.map((f, i) => ({ ...f, i })));
          skips += p.skipped.tooLarge + p.skipped.tooMany;                // the inline logos of a forwarded mail: not counted
          for (const f of p.keep) {
            const id = innerId(idOf(k), f.i);
            if (done.ids.has(id)) { stored++; files++; continue; }
            if (bulk.files + files >= MAX_BULK_FILES) { skips++; continue; }   // over all the runs (bulk_files)
            if (timeUp()) { failedReason = 'timeout'; return; }
            const r = await keep(f.bytes, f.filename, f, id, true, src);
            if (r === 'fail') { failedReason ??= 'storage'; return; }
            if (r === 'stored') { stored++; files++; } else if (r === 'dup') { dup++; dups++; } else if (r === 'skip') skips++;
            else if (r === 'limit') { limited++; return; }
          }
          // 2.163.0: its links (the forwarded mail's own sender for each); an invoice only in its body — a person checks
          if (bulk.files + files < MAX_BULK_FILES) {
            const lr = await linkStep(linksOfBodies(got.bodies, got.froms, got.subjects), files + dups + keeper.deleted - deletedBefore > 0);
            if (lr === 'limit') { limited++; return; }
            files += lr.files; dups += lr.dups; stored += lr.files; dup += lr.dups;
            if (!files && !dups && !lr.links && keeper.deleted === deletedBefore && looksLikeBodyInvoice(textOfBodies(got.bodies))) {
              // 2.169.0: the forwarded mail's body as a PDF (its own sender and subject); a database before 10300 — as before
              const id = `${idOf(k).slice(0, 180)}#body`;
              // out of time here: stop before the cursor moves past this mail — the next run redoes it (its '#body' id: once)
              if (!done.ids.has(id) && !keeper.bodyOff && timeUp()) { failedReason = 'timeout'; return; }
              const r = done.ids.has(id) ? 'stored' : keeper.bodyOff ? 'skip' : await keepBody(got.bodies.filter((b) => b.html).map((b) => b.text).join('\n'),
                got.bodies.filter((b) => !b.html).map((b) => b.text).join('\n'), got.froms[0] ?? '', got.subjects[0] ?? '', id, got.dates[0] || undefined);
              if (r === 'fail') { failedReason ??= 'storage'; return; }
              if (r === 'limit') { limited++; return; }
              if (r === 'stored') { stored++; files++; } else if (r === 'dup') { dup++; dups++; } else if (r !== 'deleted') bodyInvoices++;
            }
          }
        }
        // the step's files, duplicates and the files it left out — with the cursor, in one call (counted only when it moves)
        const pr = await db.rpc(FN.bulkProgress, { p_message: msg.id, p_business: business, p_done: k + 1, p_files_added: Math.min(1000, files),
          // a file the owner deleted before is counted with the step's duplicates (the archive already had it): a later run of
          // this mail knows its files were not "no file" (bulk_duplicates beyond the mail's duplicate_file_ids)
          p_dups_added: Math.min(1000, dups + keeper.deleted - deletedBefore), p_skips_added: Math.min(1000, skips) });
        if (pr.error) { log(`bulk progress failed ${String(pr.error.code ?? '')}`); failedReason ??= 'storage'; return; }
        const row = firstRow(pr.data);
        bulk.done = Math.max(k + 1, Number(row?.bulk_done) || 0); bulk.files = Number(row?.bulk_files ?? bulk.files + files);
        skipped += skips; bulkMails++; bulkFiles += files;
        // the database's count is the mail's (its earlier runs too). finish SETS skipped_files (9600), so it gets the mail's total —
        // the count it started from (the database's, on a resumed run) + this run's — never less than the database's
        if (Number.isFinite(Number(row?.skipped_files))) skipped = Math.max(skipped, Number(row.skipped_files));
      }
    };
    if (!limited && !failedReason && emls.length) {
      const ids = emls.map((e, k) => (typeof e.id === 'string' && e.id ? e.id : `eml${k}`));
      await steps(emls.length, (k) => ids[k], async (k): Promise<Opened> => {
        // a failure for good (4xx, over the size cap, a blocked link): counted as not kept, the next ones go on. A passing one
        // (5xx, the network): once more if there is time; then the run stops here ('download') and the timer tries again
        for (let t = 0; ; t++) {
          try { return mimeFiles(await deps.download(emls[k].download_url, EML_MAX_BYTES)); } catch (e) {
            if (!downloadPassing(e)) return null;
            if (t >= 1) return 'download';
            if (timeUp()) return 'timeout';
          }
        }
      }, 'eml');
    }
    // nothing listed at all: the forwarded mails may be only in the raw message (Resend's list of message/rfc822 parts is not known
    // — STATUS lists it to check). Only files INSIDE a forwarded mail are taken, each forwarded mail read on its own (its limits).
    if (!all.length && !failedReason && !bodyUnread && !limited && !stored && !dup) {
      const r = await mailBody();
      if (r.status < 200 || r.status >= 300) return stop('provider');
      const j: any = r.j;
      const ct = headerValue(j.headers, 'content-type');
      // a mail of parts with none listed is a sign of a forward; no Content-Type known — tried once; a plain text mail — not
      const forwardSign = ct !== null && /multipart\/(mixed|report)/i.test(ct);
      if (typeof j.raw?.download_url === 'string' && (ct === null || forwardSign)) {
        let raw: Uint8Array | null = null;
        // two tries in the run (a passing 5xx of the file host); then a mail of parts waits for the timer, a plain one is "no file"
        for (let t = 0; t < 2 && !raw && !timeUp(); t++) { try { raw = await deps.download(j.raw.download_url, RAW_MAX_BYTES); } catch { raw = null; } }
        if (raw) {
          const fw = forwardedParts(raw);
          raw = null;                                                     // the parts are copies — the raw message can go
          if (fw.truncated && !resuming) skipped++;
          await steps(fw.parts.length, (k) => `raw${k + 1}`, async (k) => {
            const got = mimeFiles(fw.parts[k]);
            fw.parts[k] = new Uint8Array();                               // read — released
            return got;
          }, 'raw');
        } else if (forwardSign) failedReason = 'download';             // clearly a mail of parts: the timer tries again
        // otherwise (no sign): a plain mail with no file — "no file", as before
      }
    }
    if (directPassing) failedReason ??= 'download';
    log(`mail: ${stored} stored, ${dup} duplicate(s), ${skipped} skipped${bulkMails ? `, ${bulkMails} forwarded mail(s) with ${bulkFiles} file(s)` : ''}`
      + `${linkFiles || linkWaiting || linkReview || linkRejected ? `, links: ${linkFiles} downloaded, ${linkWaiting} waiting, ${linkReview} to check, ${linkRejected} refused` : ''}`
      + `${keeper.deleted ? `, ${keeper.deleted} deleted before (not kept)` : ''}${limited ? ', over the limit' : ''}${failedReason ? `, unfinished (${failedReason})` : ''}`);
    if (limited) return 'done';                                   // the database marked the mail failed / 'limit'
    if (failedReason) return stop(failedReason);
    if (bodyUnread) return (await finish('failed', 'body_unread')) ? 'done' : 'busy';
    // stored, a duplicate, or this mail's own files of an earlier try: received; nothing usable — no_file
    // 2.163.0: a mail whose invoice is a link (waiting, or for a person) is not "no file" — 'received' / 'link'; no file and no
    // link but an invoice in its words — "no file" / 'body_invoice' (the screen: "חשבונית בגוף המייל — דרושה בדיקה ידנית")
    const linked = linkWaiting + linkReview > 0;
    // 2.164.0 (9900): files the owner deleted before — the mail is not "no file" and never failed: 'received' / 'deleted' (quiet)
    let gone = keeper.deleted > 0;
    // a bulk forward over several runs: what an earlier run found already there (a duplicate, or a file the owner deleted —
    // both counted in bulk_duplicates) is this mail's too — never "no file": 'received' / 'duplicate' (its row has duplicate
    // ids) or 'deleted' (none — only deleted files)
    if (!gone && resuming && !stored && !dup && !linked) {
      const { data: row } = await db.from('mail_invoice_messages').select('bulk_duplicates, duplicate_file_ids').eq('business_id', business).eq('id', msg.id).maybeSingle();
      if (Number((row as any)?.bulk_duplicates) > 0) {
        if (Array.isArray((row as any)?.duplicate_file_ids) && (row as any).duplicate_file_ids.length) dup = 1; else gone = true;
      }
    }
    // 2.169.0: a bulk mail whose forwarded mails were read on an earlier run and kept nothing (its cursor at the end) — the owner's
    // "שמירה כ-PDF" (or the timer) runs it again: each forwarded mail opened once more, only for a receipt in its body
    // (files other than its own '#body' ones — the mail kept something else: not this pass; '#body' ones — an earlier run of this pass)
    const otherFiles = [...done.ids].some((x) => !x.endsWith('#body'));
    if (resuming && emls.length && bulk.done >= emls.length && !stored && !dup && !linked && !gone && !otherFiles && !failedReason && !keeper.bodyOff) {
      const ids = emls.map((e, k) => (typeof e.id === 'string' && e.id ? e.id : `eml${k}`));
      for (let k = 0; k < emls.length && !keeper.bodyOff; k++) {
        // out of time, or a passing download failure: the timer tries the mail again (never "no file" with its receipt unread)
        if (done.ids.has(`${ids[k].slice(0, 180)}#body`)) { stored++; continue; }   // kept by an earlier run of this pass
        if (timeUp()) return stop('timeout');
        let got: ReturnType<typeof mimeFiles> | null = null;
        try { got = mimeFiles(await deps.download(emls[k].download_url, EML_MAX_BYTES)); } catch (e) { if (downloadPassing(e)) return stop('download'); got = null; }
        // as on its first read: a forwarded mail with a file or a link of its own is not a body receipt
        if (!got || planAttachments(got.files.map((f, i) => ({ ...f, i }))).keep.length || !looksLikeBodyInvoice(textOfBodies(got.bodies))
          || linksOfBodies(got.bodies, got.froms, got.subjects).length) continue;
        const r = await keepBody(got.bodies.filter((x) => x.html).map((x) => x.text).join('\n'), got.bodies.filter((x) => !x.html).map((x) => x.text).join('\n'),
          got.froms[0] ?? '', got.subjects[0] ?? '', `${ids[k].slice(0, 180)}#body`, got.dates[0] || undefined);
        if (r === 'fail') return stop('storage');
        if (r === 'limit') return 'done';
        if (r === 'stored') stored++; else if (r === 'dup') dup++; else if (r === 'deleted') gone = true; else bodyInvoices++;
      }
    }
    // a link the database refused (no row to show): the mail itself goes to a person — "דרושה בדיקה ידנית", never a silent "no file"
    let bodyInvoice = !stored && !dup && !linked && !gone && (bodyInvoices > 0 || linkRejected > 0 || looksLikeBodyInvoice(mainText));
    // 2.169.0: the mail's own body reads as a receipt (and no link was refused — that one a person checks): kept as a PDF of the body
    if (bodyInvoice && !bodyInvoices && !linkRejected && !keeper.bodyOff && looksLikeBodyInvoice(mainText)) {
      if (!done.ids.has('body') && timeUp()) return stop('timeout');   // the timer tries again (never "for a person" for want of time)
      const r = done.ids.has('body') ? 'stored' : await keepBody(mainHtml, mainPlain, text(msg.from, 320) ?? '', decodeWords(text(msg.subject, 300) ?? ''), 'body', msg.receivedAt);
      if (r === 'fail') return stop('storage');
      if (r === 'limit') return 'done';
      if (r === 'stored') stored++; else if (r === 'dup') dup++; else if (r === 'deleted') gone = true;
      if (stored || dup || gone) bodyInvoice = false;
    }
    if (await finish(stored || dup || linked || gone ? 'received' : 'no_file',
      stored ? null : dup ? 'duplicate' : linked ? 'link' : gone ? 'deleted' : bodyInvoice ? 'body_invoice' : null)) return 'done';
    return !stored && !dup && (await finish('received', null)) ? 'done' : 'busy';   // its files were kept on an earlier try
  } catch (e: any) {
    log(`stopped ${String(e?.code ?? e?.name ?? 'error').slice(0, 40)}`);
    return (await finish('failed', deps.until - now() < FILE_BUDGET_MS ? 'timeout' : 'provider').catch(() => false)) ? 'stopped' : 'busy';
  }
}

/**
 * The timer's retry of mails that did not finish (a passing failure, or 'processing' after its lease — the server was stopped):
 * mail_invoice_messages_claim leases them (3 tries at most), and each is handled again with a fresh list of its attachments.
 */
export async function retryMessages(db: SupabaseClient, o: { env: MailEnv | null; get?: ResendGet; download?: (url: string, maxBytes?: number) => Promise<Uint8Array>;
  until: number; now?: () => number; limit?: number; linkDeps?: PublicFetchDeps }): Promise<{ skipped?: string; done: number; stopped: number }> {
  const now = o.now ?? Date.now;
  if (!o.env) return { skipped: 'not_configured', done: 0, stopped: 0 };
  if (o.until - now() < FILE_BUDGET_MS) return { skipped: 'time', done: 0, stopped: 0 };
  const deps: ReceiveDeps = { db, env: o.env, get: o.get ?? resendGet(o.env.apiKey), download: o.download ?? ((u, max) => downloadPublic(u, 15_000, max)), until: o.until, now, linkDeps: o.linkDeps };
  let done = 0, stopped = 0;
  // one mail at a time, and only while there is time to work on it — a claim is a try (3 at most): never spent on no download
  for (let k = 0; k < (o.limit ?? 3) && o.until - now() >= FILE_BUDGET_MS; k++) {
    const { data, error } = await db.rpc(FN.messagesClaim, { p_limit: 1 });
    if (error) {
      if (k === 0) return notReady(error) ? { skipped: 'migration', done: 0, stopped: 0 } : (log(`mail claim failed ${String(error.code ?? '')}`), { skipped: 'error', done: 0, stopped: 0 });
      break;
    }
    const c = (Array.isArray(data) ? data : [])[0] as any;
    if (!c) break;
    const { data: row } = await db.from('mail_invoice_messages').select('*').eq('business_id', c.business_id).eq('id', c.id).maybeSingle();
    const r = await processMessage({ id: String(c.id), business: String(c.business_id), inbox: String(c.inbox_id), emailId: String(c.provider_email_id),
      from: (row as any)?.from_addr, subject: (row as any)?.subject, receivedAt: String((row as any)?.received_at ?? new Date(now()).toISOString()), bulk: bulkOf(row), attempt: Number(c.attempt) || 1 }, deps);
    if (r === 'done') done++; else stopped++;
  }
  if (done || stopped) log(`retried ${done + stopped} mail(s): ${done} done`);
  return { done, stopped };
}

/** a link is started by the timer only with this much time left (its fetch — LINK_TIMEOUT_MS a hop — and the upload) */
export const LINK_BUDGET_MS = 18_000;
/** one more link is started only with this much time before `until` (its fetch gets the time left less 3 seconds) */
export const LINK_START_MS = 6_000;
/**
 * 2.163.0 — the timer's links (mail_invoice_links_claim — a 2-minute lease, 3 tries, fair between businesses): each judged again
 * before any fetch — its host still a confirmed one of its vendor, and its mail's sender that vendor's (a link a person sent back
 * with "נסה שוב" never skips the rules) — then linkDownload, one after another while there is time (a claim is a try).
 */
/** 2.165.0 — the owner approved this link (approved_at, migration 10000); before 10000 / an error — never */
async function linkApproved(db: SupabaseClient, business: string, link: string): Promise<'yes' | 'no' | 'error'> {
  const { data, error } = await db.from('mail_invoice_links').select('approved_by, approved_at').eq('business_id', business).eq('id', link).maybeSingle();
  // before 10000 the column is not there (42703) — never approved
  if (error) return notReady(error) || error.code === '42703' ? 'no' : 'error';
  return (data as any)?.approved_by && (data as any)?.approved_at ? 'yes' : 'no';
}
export async function retryLinks(db: SupabaseClient, o: { until: number; now?: () => number; limit?: number; linkDeps?: PublicFetchDeps }):
  Promise<{ skipped?: string; done: number; waiting: number }> {
  const now = o.now ?? Date.now;
  let done = 0, waiting = 0;
  if (o.until - now() < LINK_BUDGET_MS) return { skipped: 'time', done, waiting };
  // ONE claim (a link given back is 'pending' again — a second claim in the same run would hand it out again), of only as many
  // links as the time can start (each needs LINK_START_MS)
  const fits = Math.max(1, Math.floor((o.until - now()) / LINK_START_MS));
  const { data, error } = await db.rpc(FN.linksClaim, { p_limit: Math.max(1, Math.min(20, o.limit ?? 5, fits)) });
  if (error) return notReady(error) ? { skipped: 'migration', done, waiting } : (log(`link claim failed ${String(error.code ?? '')}`), { skipped: 'error', done, waiting });
  for (const c of (Array.isArray(data) ? data : []) as any[]) {
    const end = (status: string, reason: string | null) => linkEnd(db, String(c.id), status, reason);
    // no time left to start it: given back NOW with p_retry_at — the claim's attempt not counted (the next run takes it)
    if (o.until - now() < LINK_START_MS) { await linkEnd(db, String(c.id), 'pending', null, null, new Date(now()).toISOString()); waiting++; continue; }
    const { data: m } = await db.from('mail_invoice_messages').select('*').eq('business_id', c.business_id).eq('id', c.message_id).maybeSingle();
    if (!m) { await end('failed', 'no_mail'); continue; }
    // its mail is still being handled (the webhook / another run holds it — a forwarded mail's step not saved yet): not now —
    // given back to the end of that lease, the attempt not counted (that run downloads it, or the next one here)
    const lease = Date.parse(String((m as any).processing_until ?? ''));
    if ((m as any).status === 'processing' && lease > now()) {
      await linkEnd(db, String(c.id), 'pending', null, null, new Date(lease).toISOString()); waiting++; continue;
    }
    const host = adapterOfHost(String(c.host ?? ''), ADAPTERS);
    if (!host || !host.verified) { await end('needs_review', host ? 'unverified' : 'host'); continue; }
    // a confirmed host written as another vendor's / 'generic' — its sender was not that vendor's when it was written
    if (host.adapter.id !== c.vendor) { await end('needs_review', 'sender'); continue; }
    // the sender: the mail's own — or, in a forward of mails (.eml, bulk_done), the forwarded mail's, checked when the link was
    // written (its vendor is written only then); the forwarded mail itself is not read again here
    const outerOk = adapterOfSender((m as any).from_addr)?.id === host.adapter.id;
    // 2.165.0 (migration 10000): or the OWNER approved it ("הורדת החשבונית" — mail_invoice_link_approve_as, which set its vendor
    // to the one of its confirmed host; the host was checked again just above)
    if (!outerOk && !(Number((m as any).bulk_done) > 0)) {
      const ok = await linkApproved(db, String(c.business_id), String(c.id));
      // the approval could not be read now: given back for a later run (the attempt not counted) — never "sender" for a link
      // the owner may have approved
      if (ok === 'error') { await linkEnd(db, String(c.id), 'pending', null, null, new Date(now() + 2 * 60_000).toISOString()); waiting++; continue; }
      if (ok === 'no') { await end('needs_review', 'sender'); continue; }
    }
    const receivedAt = String((m as any).received_at ?? new Date(now()).toISOString());
    const keeper = makeKeep(db, String(c.business_id), String(c.message_id), monthOf(null, receivedAt));
    const r = await linkDownload(db, keeper, { id: String(c.id), url: String(c.url), adapter: host.adapter, attempt: Number(c.attempt) || 1 },
      { receivedAt, now, linkDeps: o.linkDeps, timer: true, timeoutMs: Math.max(1_000, Math.min(LINK_TIMEOUT_MS, o.until - now() - 3_000)) });
    if (r === 'waiting') waiting++; else done++;
  }
  if (done || waiting) log(`links: ${done} finished, ${waiting} waiting`);
  return { done, waiting };
}

// ---- reading by AI (the timer) ----------------------------------------------------------------------------------------------
/** the two keys the mail asks besides the expense's — in the SAME call, the same prompt (supplier-doc-reader.ts) */
export const MAIL_EXTRA_KEYS: ExtraKey[] = [
  { key: 'currency', shape: 'string | null', note: 'the ISO 4217 code of the total\'s currency (₪ / ש"ח / NIS = "ILS")' },
  { key: 'mailCategory', shape: `${MAIL_CATEGORIES.map((c) => `"${c.id}"`).join(' | ')}`,
    note: `always one of: ${MAIL_CATEGORIES.map((c) => `${c.id} = ${c.label}`).join(', ')}; a utility bill — electricity, water, gas, phone, internet, arnona (municipal tax) — is "utilities"; paid advertising — Meta / Facebook / Instagram ads, Google Ads, TikTok ads, any ads platform — is "advertising"; "other" when none fits` },
];
export const AI_PER_RUN = 4;
/** the AI call of one file is started only with this much time left; its timeout = the time left, and no retry */
export const AI_MIN_MS = 15_000;
/** files the AI can not read (a picture format it does not take, more than 8 MB) — never "קריאה מחדש" */
export const aiCanRead = (contentType: string, size: number) => SCAN_TYPES.has(contentType) && size <= SCAN_MAX_BYTES;

export interface AiRun { id: string; result: 'done' | 'failed' | 'skipped_quota' | 'later' }
type SpendDb = Parameters<typeof spendGate>[0];
/**
 * A few 'pending' files, leased by the database (mail_invoice_files_claim — 10 minutes; two runs never get the same file; after 3
 * tries 'failed'), read with the scan's prompt + sanitizeExtraction. Counted against the BUSINESS's AI cap only (spendGate with the
 * business — never a person's quota; the spec): over the cap → 'skipped_quota' ("קריאה מחדש" later). A file claimed and not
 * started (time ran out, the cap could not be checked) is given back (mail_invoice_file_release — its attempt not counted). The
 * answer goes in only through mail_invoice_file_ai_finish, which never overwrites a value a person set (edited_fields).
 */
export async function runAi(db: SupabaseClient, o: { key: string | undefined; until: number; now?: () => number; limit?: number; spendDb?: SpendDb }):
  Promise<{ skipped?: string; runs: AiRun[] }> {
  const now = o.now ?? Date.now;
  if (!o.key) return { skipped: 'no_key', runs: [] };
  if (o.until - now() < AI_MIN_MS) return { skipped: 'time', runs: [] };
  const { data, error } = await db.rpc(FN.filesClaim, { p_limit: o.limit ?? AI_PER_RUN });
  if (error) return notReady(error) ? { skipped: 'migration', runs: [] } : (log(`ai claim failed ${String(error.code ?? '')}`), { skipped: 'error', runs: [] });
  const runs: AiRun[] = [];
  let identity = true;
  const finishAi = async (id: string, status: 'done' | 'failed' | 'skipped_quota', v: Record<string, unknown> = {}, err: string | null = null) => {
    const args = { p_file: id, p_status: status, p_supplier: v.supplier ?? null, p_doc_date: v.doc_date ?? null,
      p_total_agorot: v.total_agorot ?? null, p_currency: v.currency ?? null, p_category: v.category ?? null, p_error: err };
    // 9800: the document's identity too (the database marks one invoice counted once by it); before 9800 — the eight of 9600
    let { error: e } = identity
      ? await db.rpc(FN.aiFinish, { ...args, p_supplier_tax_id: v.supplier_tax_id ?? null, p_invoice_number: v.invoice_number ?? null, p_doc_type: v.doc_type ?? null,
        p_before_vat_agorot: v.before_vat_agorot ?? null, p_vat_agorot: v.vat_agorot ?? null })
      : await db.rpc(FN.aiFinish, args);
    if (e && identity && notReady(e)) { identity = false; ({ error: e } = await db.rpc(FN.aiFinish, args)); }
    if (e) log(`ai finish failed ${String(e.code ?? '')}`);
  };
  const release = async (id: string) => {
    const { error: e } = await db.rpc(FN.fileRelease, { p_file: id });
    if (e && !notReady(e)) log(`release failed ${String(e.code ?? '')}`);
    runs.push({ id, result: 'later' });
  };
  // the cap's database: the service role (tests inject theirs as for lib/server/quota.ts)
  const spend: SpendDb = o.spendDb ?? (globalThis as any).__DP_TEST_QUOTA_DB__ ?? db;
  for (const f of (Array.isArray(data) ? data : []) as any[]) {
    if (o.until - now() < AI_MIN_MS) { await release(f.id); continue; }
    if (!aiCanRead(String(f.content_type), Number(f.size))) {
      await finishAi(f.id, 'failed', {}, SCAN_TYPES.has(String(f.content_type)) ? 'too_large' : 'type'); runs.push({ id: f.id, result: 'failed' }); continue;
    }
    const gate = await spendGate(spend, f.business_id, estimateUsd('text', 1, { task: 'mail_invoice_scan' }));
    if (gate.denied) {
      const code = String(((await gate.denied.json().catch(() => ({}))) as any)?.code ?? '');
      if (code === 'business_cap' || code === 'platform_cap') { await finishAi(f.id, 'skipped_quota', {}, code); runs.push({ id: f.id, result: 'skipped_quota' }); continue; }
      await release(f.id);   // the cap could not be checked now — not started, a later run
      continue;
    }
    let hold: string | null = gate.check?.hold_id ?? null;
    const started = now();
    const estimate = estimateUsd('text', 1, { task: 'mail_invoice_scan' });
    let calling = false;
    try {
      const file = await db.storage.from(BUCKET).download(String(f.storage_path));
      if (file.error || !file.data) throw Object.assign(new Error('storage'), { code: 'storage' });
      const bytes = new Uint8Array(await file.data.arrayBuffer());
      const today = israelParts(now()).date;
      const left = Math.max(5_000, o.until - now());
      calling = true;
      const read = await readSupplierDocument({ key: o.key, mime: String(f.content_type), bytes, prompt: supplierDocPrompt(today, MAIL_EXTRA_KEYS), timeoutMs: left, maxRetries: 0 });
      calling = false;
      const cost = read.costUsd;
      // the ledger row (with the business — what the cap counts) first, then the hold goes (S-1: never counted as nothing)
      await logGeneration({ userId: null, businessId: f.business_id, contentId: null, type: 'text', provider: 'anthropic', model: read.model, status: 'succeeded',
        inputUnits: read.tin, outputUnits: read.tout, estimatedCostUsd: cost, actualCostUsd: cost, latencyMs: now() - started, meta: { task: 'mail_invoice_scan' } });
      await releaseHold(spend, hold); hold = null;
      if (read.refused || !read.raw) { await finishAi(f.id, 'failed', {}, read.refused ? 'refused' : 'unreadable'); runs.push({ id: f.id, result: 'failed' }); continue; }
      const { fields } = sanitizeExtraction(read.raw, today);
      // a credit note printed with a minus: the scan's sanitizeExtraction keeps no negative total (its rule — unchanged); the mail
      // reads the model's own total of a credit note (its size — aiValues makes it negative)
      const raw = read.raw as Record<string, unknown>;
      const creditTotal = (fields as any).supplierDocType === 'credit' && typeof (fields as any).total !== 'number' && typeof raw.total === 'number'
        && Number.isFinite(raw.total) && raw.total < 0 && raw.total >= -1e8 ? Math.abs(raw.total) : undefined;
      await finishAi(f.id, 'done', aiValues({ ...(fields as any), ...(creditTotal !== undefined ? { total: creditTotal } : {}) },
        { currency: read.raw.currency, mailCategory: read.raw.mailCategory }));
      runs.push({ id: f.id, result: 'done' });
    } catch (e: any) {
      // our timeout stopped a call the model may already have billed: a 'failed' row with the estimated cost (the cap counts
      // coalesce(actual, estimated) of every row not 'cancelled' — migration 20261224009200), before the hold goes
      // the SDK's own timeout is an APIConnectionTimeoutError — name 'Error', message 'Request timed out.'
      const what = `${String(e?.constructor?.name ?? '')} ${String(e?.name ?? '')} ${String(e?.message ?? '')}`;
      const timedOut = /timeout|timed out|abort/i.test(what);
      if (calling && timedOut) {
        await logGeneration({ userId: null, businessId: f.business_id, contentId: null, type: 'text', provider: 'anthropic', model: SCAN_MODEL, status: 'failed',
          estimatedCostUsd: estimate, actualCostUsd: null, latencyMs: now() - started, error: 'timeout', meta: { task: 'mail_invoice_scan' } });
      }
      if (hold) await releaseHold(spend, hold);
      // busy / a network or storage failure / out of time: the lease runs out and a later run tries again (3 tries — the database)
      const later = e?.status === 429 || Number(e?.status) >= 500 || timedOut || /ECONN|fetch|connection/i.test(what) || e?.code === 'storage';
      if (later) runs.push({ id: f.id, result: 'later' });
      else { await finishAi(f.id, 'failed', {}, 'ai_error'); runs.push({ id: f.id, result: 'failed' }); }
    }
  }
  return { runs };
}

// ---- who (the screen's routes) ------------------------------------------------------------------------------------------------
export type MailRole = 'owner' | 'write' | 'read';
export type MailCaller = { ok: true; userId: string; businessId: string; role: MailRole } | { ok: false; status: number; body: Record<string, unknown> };
const NO_ACCESS = { code: 'no_access', message: 'אין לך גישה לחשבוניות מהמייל של העסק הזה.' };
/**
 * The routes of "חשבוניות מהמייל" — an archive of its own: NOT the money's gate (financeCaller) — a business without the money's
 * module uses it too. The session's user; a locked business, a cashier, a calendar / agenda member — refused (readBlockedFor,
 * or blockedFor for a change); the business they work in (workBusiness); and the database's word (mail_invoice_role — owner /
 * write / read; none for a member limited to locations, an inactive business, a super admin without an open access).
 */
export async function mailCaller(req: Request, o: { write?: boolean } = {}): Promise<MailCaller> {
  const userId = await userFromRequest(req);
  if (!userId) return { ok: false, status: 401, body: { code: 'unauthorized', message: 'צריך להתחבר.' } };
  const blocked = o.write ? await blockedFor(userId) : await readBlockedFor(userId);
  if (blocked) return { ok: false, status: 403, body: blocked as unknown as Record<string, unknown> };
  const businessId = await workBusiness(userId);
  if (!(await canUseBusiness(userId, businessId))) return { ok: false, status: 403, body: NO_ACCESS };
  const { role, error } = await roleOf(adminDb(), userId, businessId);
  if (error) {
    return notReady(error) ? { ok: false, status: 404, body: { code: 'not_ready', message: MAIL_MIGRATION } }
      : { ok: false, status: 503, body: { code: 'unavailable', message: 'לא ניתן לבדוק הרשאה כרגע. נסו שוב בעוד רגע.' } };
  }
  if (!role) return { ok: false, status: 403, body: NO_ACCESS };
  return { ok: true, userId, businessId, role };
}

// ---- the screen's data -------------------------------------------------------------------------------------------------------
const FILE_COLS = 'id, message_id, filename, content_type, size, month, category, supplier, doc_date, total_agorot, currency, ai_status, ai_at, edited_at, edited_fields, hidden, created_at';
/** all rows of a query, a thousand at a time (PostgREST's page), up to `max` */
async function allRows<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>, max = 40_000): Promise<{ rows: T[]; error: any }> {
  const rows: T[] = [];
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) return { rows, error };
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return { rows, error: null };
}
/** the person's part (the database's mail_invoice_role): 'owner' | 'write' | 'read' | null (nothing — e.g. a member limited to locations) */
export async function roleOf(db: SupabaseClient, user: string, business: string): Promise<{ role: 'owner' | 'write' | 'read' | null; error: any }> {
  const { data, error } = await db.rpc(FN.role, { p_user: user, p_business: business });
  const r = firstRow(data);
  return { role: r === 'owner' || r === 'write' || r === 'read' ? r : null, error };
}
/** the active address and its Gmail confirmation — the owner's only (mail_invoice_inbox_as refuses anyone else) */
export async function readInbox(db: SupabaseClient, user: string, business: string) {
  const { data, error } = await db.rpc(FN.inboxRead, { p_user: user, p_business: business });
  const r = firstRow(data) as any;
  if (error || !r || !r.id) return { data: r, error };
  // 2.171.0 — has a mail (not Gmail's confirmation) reached THIS address? Only then is the business "connected": after "כתובת
  // חדשה" Gmail's filters still forward to the old one, and the screen goes back to the steps. Not Gmail's confirmation time —
  // a business can be connected without one (it confirmed before the confirmation was kept)
  const m = await db.from('mail_invoice_messages').select('id').eq('business_id', business).eq('inbox_id', String(r.id))
    .in('status', ['received', 'no_file']).or('reason.is.null,reason.neq.gmail').limit(1);
  // only a mail that was taken in (not one still in process or failed — e.g. Gmail's confirmation the provider failed on); an error
  // → no field, the screen falls back to its summaries (never the whole screen refused for this one question)
  if (m.error) return { data: r, error: null };
  return { data: { ...r, mailed: (m.data ?? []).length > 0 }, error: null };
}
export const inboxJson = (r: any, env: MailEnv | null) => {
  if (!r || !r.code) return null;
  // the database's flag (mail_invoice_inbox_as → gmail_confirm_verified); the link — only of a verified mail
  const verified = r.gmail_confirm_verified === true;
  return {
    address: env && CODE_RE.test(String(r.code)) ? inboxAddress(String(r.code), env.domain) : null, createdAt: r.created_at,
    // 2.171.0 — a mail (not Gmail's confirmation) reached the active address (readInbox)
    mailed: r.mailed === true,
    gmail: r.gmail_confirm_at ? { code: r.gmail_confirm_code ?? null, url: verified ? (r.gmail_confirm_url ?? null) : null, at: r.gmail_confirm_at, verified } : null,
  };
};
/** every month's summary (the list and the 12-month graph) — the database's (mail_invoice_summary_as), never all the rows */
export async function readSummaries(db: SupabaseClient, user: string, business: string) {
  const { data, error } = await db.rpc(FN.summary, { p_user: user, p_business: business });
  if (error) return { summaries: [], error };
  const summaries = summariesFromDb(data);
  const rows = (Array.isArray(data) ? data : []) as any[];
  // 9700 on the database: its summary leaves Gmail's confirmations out and counts the files not read yet (pending_files)
  if (!rows.length || rows.some((r) => r && r.pending_files !== undefined)) {
    return { summaries: summaries.filter((m) => m.count || m.hidden || m.noFile || m.failed || m.pending), error: null };
  }
  // before 9700: Gmail's confirmations are not "mails without a file", and the files not read yet are counted apart ("בקריאה…" —
  // their month may still change)
  const [gm, pend] = await Promise.all([
    db.from('mail_invoice_messages').select('received_at').eq('business_id', business).eq('status', 'no_file').eq('reason', 'gmail').limit(1000),
    db.from('mail_invoice_files').select('month').eq('business_id', business).eq('ai_status', 'pending').eq('hidden', false).limit(5000),
  ]);
  const by = new Map(summaries.map((m) => [m.month, m]));
  for (const r of (gm.error ? [] : gm.data ?? []) as any[]) {
    const m = by.get(monthOf(null, String(r.received_at)));
    if (m && m.noFile) m.noFile -= 1;
  }
  for (const r of (pend.error ? [] : pend.data ?? []) as any[]) { const m = by.get(String(r.month)); if (m) m.pending = (m.pending ?? 0) + 1; }
  // a month that had nothing but Gmail's confirmations — not a month of the archive
  return { summaries: summaries.filter((m) => m.count || m.hidden || m.noFile || m.failed || m.pending), error: null };
}
/** a month: its files (hidden ones too — the screen lists them apart) and the mails of that month with no file / that failed */
/** 9800's columns of a file (the screen's): how it came, the duplicate, why to check, the document's number and type */
const FILE_COLS_9800 = `${FILE_COLS}, source, duplicate_of, review_reason, invoice_number, doc_type`;
export async function readMonth(db: SupabaseClient, business: string, month: string) {
  const page = (cols: string) => (from: number, to: number) => db.from('mail_invoice_files').select(cols).eq('business_id', business).eq('month', month)
    .order('doc_date', { ascending: true }).order('created_at', { ascending: true }).range(from, to) as any;
  let files = await allRows<any>(page(FILE_COLS_9800), ZIP_MAX_FILES * 10);
  // before 9800 the columns are not there (42703 / PGRST204): the files as before
  if (files.error && (files.error.code === '42703' || files.error.code === 'PGRST204')) files = await allRows<any>(page(FILE_COLS), ZIP_MAX_FILES * 10);
  if (files.error) return { error: files.error };
  const { from, to } = monthRange(month);
  const msgs = await db.from('mail_invoice_messages').select('*')
    .eq('business_id', business).or('status.in.(no_file,failed,processing),reason.in.(duplicate,link),skipped_files.gt.0,bulk_done.gt.0').or('reason.is.null,reason.neq.gmail').gte('received_at', from).lt('received_at', to).order('received_at', { ascending: false }).limit(500);
  if (msgs.error) return { error: msgs.error };
  // 2.162.0: a bulk forward is listed by its cursor (bulk_done) — its counts are the mail's columns (toMailMessage)
  const messages = (msgs.data ?? []).map(toMailMessage);
  return { files: files.rows.map(toMailFile), messages, error: null };
}
/** 2.163.0 — the links of a month's mails, for the screen (mail_invoice_links_as — any reader of the business; never the url);
 *  before 9800 — none */
export async function readLinks(db: SupabaseClient, user: string, business: string, month: string): Promise<{ links: MailLink[]; error: any }> {
  // 2.167.0: with each link's origin (10200); before it — the same list without it
  let { data, error } = await db.rpc(FN.linksReadOrigin, { p_user: user, p_business: business, p_month: month });
  if (error && notReady(error)) ({ data, error } = await db.rpc(FN.linksRead, { p_user: user, p_business: business, p_month: month }));
  if (error) return notReady(error) ? { links: [], error: null } : { links: [], error };
  // 2.165.0: whether its host is a vendor's CONFIRMED one (the screen offers "הורדת החשבונית" only then — the route checks again)
  return { links: (Array.isArray(data) ? data : []).map((r: any) => ({ ...toMailLink(r), confirmedHost: adapterOfHost(String(r.host ?? ''), ADAPTERS)?.verified === true })), error: null };
}

// ---- 2.164.0: the owner's delete, and "קריאה מחדש" of everything (migration 9900) ---------------------------------------------
export type DeleteResult = { ok: true; id: string; storageRemoved: boolean } | { ok: false; problem: 'not_found' | 'not_ready' | 'not_allowed' | 'error'; error?: any };
/**
 * The owner deletes a file for good: mail_invoice_file_delete_as (the owner only — the database decides again; the file's sha
 * remembered, so the same file forwarded again is never kept) — then its object in the bucket. The row is already gone when the
 * storage fails: logged by its code only (never a name), still a success.
 */
export async function deleteFile(db: SupabaseClient, user: string, business: string, file: string): Promise<DeleteResult> {
  const { data, error } = await db.rpc(FN.fileDelete, { p_user: user, p_business: business, p_file: file });
  if (error) {
    if (notReady(error)) return { ok: false, problem: 'not_ready' };
    if (error.code === 'P0002') return { ok: false, problem: 'not_found' };
    if (error.code === '42501') return { ok: false, problem: 'not_allowed' };
    return { ok: false, problem: 'error', error };
  }
  const row = firstRow(data);
  if (!row || row.deleted !== true) return { ok: false, problem: 'not_found' };
  const path = String(row.storage_path ?? '');
  let storageRemoved = false;
  if (path && path.startsWith(`${business}/`) && !path.includes('..')) {
    const rm = await db.storage.from(BUCKET).remove([path]).catch((e: any) => ({ error: e }));
    if (rm.error) log(`delete: 1 stored file not removed ${String((rm.error as any)?.statusCode ?? (rm.error as any)?.code ?? 'error').slice(0, 20)}`);
    else storageRemoved = true;
  } else if (path) log('delete: a storage path not of the business — not removed');
  return { ok: true, id: String(row.id ?? file), storageRemoved };
}
/** "קריאה מחדש של כל החשבוניות" (owner / write): the readable files back to 'pending' — how many (the database's) */
export async function rereadAll(db: SupabaseClient, user: string, business: string): Promise<{ count: number; error: any }> {
  const { data, error } = await db.rpc(FN.filesRereadAll, { p_user: user, p_business: business });
  if (error) return { count: 0, error };
  const n = Number(firstRow(data));
  return { count: Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0, error: null };
}

// ---- the ZIP of a month ------------------------------------------------------------------------------------------------------
const receivedDay = (f: MailFile) => (f.createdAt ? israelParts(new Date(f.createdAt)).date : '');
/**
 * The month's files of this business (not hidden; one category's when asked), in folders by category, and סיכום.csv — streamed,
 * one file in memory at a time. Refused above ZIP_MAX_FILES / ZIP_MAX_BYTES (the screen offers a folder at a time).
 */
export async function zipMonth(db: SupabaseClient, business: string, month: string, category: string | null):
  Promise<{ stream: ReadableStream<Uint8Array>; count: number } | { problem: 'empty' | 'too_large' | 'error' }> {
  if (!isMonth(month)) return { problem: 'error' };
  const r = await readMonth(db, business, month);
  if (r.error || !r.files) return { problem: 'error' };
  // a duplicate of an older file (9800 — the same document) is not in the ZIP: one invoice, once
  const files = r.files.filter((f) => !f.hidden && !f.duplicateOf && !isOwnDocument(f) && (category == null || (category === 'none' ? f.category === null : f.category === category)));
  if (!files.length) return { problem: 'empty' };
  if (files.length > ZIP_MAX_FILES || files.reduce((s, f) => s + f.size, 0) > ZIP_MAX_BYTES) return { problem: 'too_large' };
  const plan = zipPlan(files, receivedDay);
  const p = israelParts(Date.now());
  const [y, mo, d] = p.date.split('-').map(Number), [h, mi] = p.time.split(':').map(Number);
  const zip = zipWriter(dosTime({ y, mo, d, h, mi, s: 0 }));
  const paths = new Map<string, string>();
  const { data: rows } = await db.from('mail_invoice_files').select('id, storage_path').eq('business_id', business).in('id', files.map((f) => f.id));
  for (const row of rows ?? []) paths.set(String((row as any).id), String((row as any).storage_path));
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        if (i < plan.length) {
          const e = plan[i++];
          const path = paths.get(e.file.id);
          const got = path && path.startsWith(`${business}/`) ? await db.storage.from(BUCKET).download(path) : null;
          if (!got || got.error || !got.data) throw new Error('storage');
          c.enqueue(zip.add(`${e.folder}/${e.name}`, new Uint8Array(await got.data.arrayBuffer())));
          return;
        }
        if (i === plan.length) { i++; c.enqueue(zip.add(SUMMARY_NAME, new TextEncoder().encode(summaryCsv(plan, receivedDay)))); return; }
        c.enqueue(zip.end()); c.close();
      } catch (e) { log(`zip stopped ${String((e as any)?.code ?? (e as Error)?.name ?? 'error').slice(0, 40)}`); c.error(e); }
    },
  });
  return { stream, count: plan.length };
}

