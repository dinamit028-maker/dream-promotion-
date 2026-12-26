import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { israelParts } from '@/lib/il-time';
import { sanitizeExtraction } from '@/features/finance/expenses';
import {
  AI_STATUS_LABEL, CODE_RE, KEEP_TYPES, MAIL_CATEGORIES, MAX_FILE_BYTES, ZIP_MAX_BYTES, ZIP_MAX_FILES, aiValues, cleanDomain, codesFor, extOf, inboxAddress,
  isGmailConfirmation, isMonth, keptAttachments, monthOf, monthRange, monthSummaries, parseGmailConfirmation, sniffType, summaryCsv, toMailFile, toMailMessage,
  zipPlan, SUMMARY_NAME, type MailFile, type SummaryRow,
} from '@/features/finance/mail-invoices';
import { safeFetchPublic } from './safe-fetch';
import { SCAN_MAX_BYTES, SCAN_TYPES, readSupplierDocument, supplierDocPrompt, type ExtraKey } from './supplier-doc-reader';
import { commitUsage, releaseUsage, reserveUsage } from './quota';
import { logGeneration } from './ai/ledger';
import { dosTime, zipWriter } from './zip-store';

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
  filesClaim: 'mail_invoice_files_claim',
  aiFinish: 'mail_invoice_file_ai_finish',
  fileEdit: 'mail_invoice_file_edit_as',
  fileReread: 'mail_invoice_file_reread_as',
} as const;

export interface MailEnv { domain: string; secret: string; apiKey: string }
/** the three settings of Vercel (never in code or a log): without all of them nothing is received and the screen says so */
export function mailEnv(env: Record<string, string | undefined> = process.env): MailEnv | null {
  const domain = cleanDomain(env.MAIL_INVOICES_DOMAIN), secret = String(env.RESEND_INBOUND_WEBHOOK_SECRET ?? '').trim(), apiKey = String(env.RESEND_API_KEY ?? '').trim();
  return domain && secret && apiKey ? { domain, secret, apiKey } : null;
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
export const downloadPublic = async (url: string, timeoutMs: number): Promise<Uint8Array> => {
  const r = await safeFetchPublic(url, { maxBytes: MAX_FILE_BYTES, timeoutMs });
  if (r.status !== 200) throw new Error(`download ${r.status}`);
  return r.bytes;
};

export interface ReceiveDeps {
  db: SupabaseClient; env: MailEnv; get: ResendGet;
  download: (url: string) => Promise<Uint8Array>;
  /** the moment past which no new file is started (the webhook's time budget) */
  until: number;
  now?: () => number;
}
const EMAIL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const firstRow = (data: any) => (Array.isArray(data) ? data[0] : data) ?? null;
const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
const stripHtml = (h: string) => h.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, ' ').replace(/<a\s[^>]*href="([^"]+)"[^>]*>/gi, ' $1 ')
  .replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));

export interface ReceiveResult { status: number; body: Record<string, unknown> }
/**
 * One `email.received` event. 200 = nothing more to do (ignored, done, or a retry of a mail that is done); 503 = not finished — the
 * message is marked 'failed' with the reason, and Resend's retry is idempotent (the same provider_email_id is the same message row,
 * the same file — by its sha256 — is stored once; mail_invoice_message_register / _file_register).
 */
export async function receive(event: any, deps: ReceiveDeps): Promise<ReceiveResult> {
  if (event?.type !== 'email.received') return { status: 200, body: { ok: true, ignored: 'type' } };
  const d = event.data ?? {};
  const emailId = String(d.email_id ?? '');
  if (!EMAIL_ID.test(emailId)) return { status: 200, body: { ok: true, ignored: 'id' } };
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
  let unfinished = 0;
  for (const inbox of inboxes) if (!(await receiveFor(inbox, d, emailId, deps))) unfinished++;
  return unfinished ? { status: 503, body: { ok: false, unfinished } } : { status: 200, body: { ok: true, businesses: inboxes.length } };
}

/** true when the mail is done for this business */
async function receiveFor(inbox: { inbox_id: string; business_id: string }, d: any, emailId: string, deps: ReceiveDeps): Promise<boolean> {
  const { db } = deps;
  const business = inbox.business_id;
  const now = deps.now ?? Date.now;
  const receivedAt = !Number.isNaN(Date.parse(String(d.created_at))) ? new Date(String(d.created_at)).toISOString() : new Date(now()).toISOString();
  const reg = await db.rpc(FN.messageRegister, {
    p_inbox: inbox.inbox_id, p_provider_email_id: emailId, p_from: text(d.from, 320), p_subject: text(d.subject, 300), p_received_at: receivedAt,
  });
  if (reg.error) {
    // P0002: the address stopped receiving between the lookup and now (replaced, a locked business) — nothing to do
    if (reg.error.code === 'P0002') return true;
    log(`register failed ${String(reg.error.code ?? '')}`); return false;
  }
  const m = firstRow(reg.data);
  // over the limits (the database decided): kept as 'failed' / 'limit' (or, past 400 mails a day, not even kept) — nothing more
  if (m?.reason === 'limit' || m?.stored === false) { log('1 mail over the limit'); return true; }
  const messageId = String(m?.id ?? '');
  if (!messageId) { log('register answered no id'); return false; }
  // a retry of a mail that is done
  if (m?.created === false && (m?.status === 'received' || m?.status === 'no_file')) return true;

  const finish = async (s: 'received' | 'no_file' | 'failed', r: string | null) => {
    const { error } = await db.rpc(FN.messageFinish, { p_message: messageId, p_status: s, p_reason: r });
    if (error) log(`finish failed ${String(error.code ?? '')}`);
    return !error;
  };

  try {
    // Gmail's forwarding confirmation: the code and the link go on the address (the database keeps only an https google.com link)
    if (isGmailConfirmation(d.from)) {
      const r = await deps.get(`/emails/receiving/${encodeURIComponent(emailId)}`);
      if (r.status < 200 || r.status >= 300) { await finish('failed', 'provider'); return false; }
      const body = `${text(r.json?.subject ?? d.subject, 300)}\n${typeof r.json?.text === 'string' && r.json.text ? r.json.text : stripHtml(String(r.json?.html ?? ''))}`;
      const got = parseGmailConfirmation(body);
      if (got.code || got.url) {
        const { error } = await db.rpc(FN.gmailSave, { p_inbox: inbox.inbox_id, p_code: got.code, p_url: got.url });
        if (error) { log(`gmail save failed ${String(error.code ?? '')}`); await finish('failed', 'storage'); return false; }
      }
      log(`gmail confirmation ${got.code ? 'with' : 'without'} a code`);
      return finish('no_file', 'gmail');
    }

    const list = await deps.get(`/emails/receiving/${encodeURIComponent(emailId)}/attachments?limit=100`);
    if (list.status < 200 || list.status >= 300) { await finish('failed', 'provider'); return false; }
    const all = Array.isArray(list.json?.data) ? list.json.data : [];
    const kept = keptAttachments(all as any[]).filter((a: any) => typeof a.download_url === 'string');
    if (!kept.length) { log(`mail without a usable file (${all.length} attachment(s))`); return finish('no_file', null); }
    const month = monthOf(null, receivedAt);
    let stored = 0, dup = 0, limited = 0;
    let failedReason: string | null = null;
    for (const a of kept) {
      if (now() > deps.until) { failedReason = 'timeout'; break; }
      let bytes: Uint8Array;
      try { bytes = await deps.download(a.download_url); } catch { failedReason ??= 'download'; continue; }
      const type = sniffType(bytes);
      if (!type || !KEEP_TYPES[type] || !bytes.length || bytes.length > MAX_FILE_BYTES) continue;      // not what it says — not kept
      const sha = sha256(bytes);
      const path = `${business}/${month}/${randomUUID()}.${extOf(type)}`;
      const known = await db.rpc(FN.fileBySha, { p_business: business, p_sha256: sha });
      if (known.error) { failedReason ??= 'storage'; continue; }
      // a file the business has: registered without an upload (the database points this mail to it — "כפילות")
      const uploaded = !known.data;
      if (uploaded) {
        const up = await db.storage.from(BUCKET).upload(path, bytes, { contentType: type, upsert: false });
        if (up.error) { failedReason ??= 'storage'; continue; }
      }
      const fr = await db.rpc(FN.fileRegister, {
        p_message: messageId, p_storage_path: path, p_filename: text(a.filename, 255), p_content_type: type, p_size: bytes.length, p_sha256: sha,
      });
      const f = firstRow(fr.data);
      if (uploaded && (fr.error || f?.created !== true)) await db.storage.from(BUCKET).remove([path]);
      if (fr.error || !f) { failedReason ??= 'storage'; continue; }
      if (f.status === 'duplicate') dup++;
      else if (f.status === 'limit' || f.status === 'refused') { limited++; break; }
      else stored++;
    }
    log(`mail: ${stored} stored, ${dup} duplicate(s)${limited ? ', over the limit' : ''}${failedReason ? `, unfinished (${failedReason})` : ''}`);
    if (limited) return true;                                   // the database marked the mail failed / 'limit'
    if (failedReason) { await finish('failed', failedReason); return false; }
    // stored, a duplicate, or this mail's own file of an earlier try: received; nothing usable in the end (not what it said) — no_file
    const fin = await finish(stored || dup ? 'received' : 'no_file', stored ? null : dup ? 'duplicate' : null);
    if (!fin && !stored && !dup) return finish('received', null);   // its files were kept on an earlier try
    return fin;
  } catch (e: any) {
    log(`stopped ${String(e?.code ?? e?.name ?? 'error').slice(0, 40)}`);
    await finish('failed', now() > deps.until ? 'timeout' : 'provider').catch(() => false);
    return false;
  }
}

// ---- reading by AI (the timer) ----------------------------------------------------------------------------------------------
/** the two keys the mail asks besides the expense's — in the SAME call, the same prompt (supplier-doc-reader.ts) */
export const MAIL_EXTRA_KEYS: ExtraKey[] = [
  { key: 'currency', shape: 'string | null', note: 'the ISO 4217 code of the total\'s currency (₪ / ש"ח / NIS = "ILS")' },
  { key: 'mailCategory', shape: `${MAIL_CATEGORIES.map((c) => `"${c.id}"`).join(' | ')} | null`,
    note: `one of: ${MAIL_CATEGORIES.map((c) => `${c.id} = ${c.label}`).join(', ')}; null when not clear` },
];
export const AI_PER_RUN = 4;
const QUOTA_CODES = new Set(['quota_exceeded', 'business_cap', 'platform_cap']);

export interface AiRun { id: string; result: 'done' | 'failed' | 'skipped_quota' | 'later' }
/**
 * A few 'pending' files, leased by the database (mail_invoice_files_claim — 10 minutes; two runs never get the same file; after 3
 * tries 'failed'), read with the scan's prompt + sanitizeExtraction, counted against the business's AI quota (reserveUsage with the
 * business; the person — whoever opened the address). Over the cap → 'skipped_quota' ("קריאה מחדש" later). The answer goes in only
 * through mail_invoice_file_ai_finish, which never overwrites a value a person set (edited_fields).
 */
export async function runAi(db: SupabaseClient, o: { key: string | undefined; until: number; now?: () => number; limit?: number }):
  Promise<{ skipped?: string; runs: AiRun[] }> {
  const now = o.now ?? Date.now;
  if (!o.key) return { skipped: 'no_key', runs: [] };
  const { data, error } = await db.rpc(FN.filesClaim, { p_limit: o.limit ?? AI_PER_RUN });
  if (error) return notReady(error) ? { skipped: 'migration', runs: [] } : (log(`ai claim failed ${String(error.code ?? '')}`), { skipped: 'error', runs: [] });
  const runs: AiRun[] = [];
  const finishAi = async (id: string, status: 'done' | 'failed' | 'skipped_quota', v: Record<string, unknown> = {}, err: string | null = null) => {
    const { error: e } = await db.rpc(FN.aiFinish, { p_file: id, p_status: status, p_supplier: v.supplier ?? null, p_doc_date: v.doc_date ?? null,
      p_total_agorot: v.total_agorot ?? null, p_currency: v.currency ?? null, p_category: v.category ?? null, p_error: err });
    if (e) log(`ai finish failed ${String(e.code ?? '')}`);
  };
  const openers = new Map<string, string | null>();
  for (const f of (Array.isArray(data) ? data : []) as any[]) {
    // past the run's time: the lease runs out and the next run takes it
    if (now() > o.until) { runs.push({ id: f.id, result: 'later' }); continue; }
    if (!SCAN_TYPES.has(String(f.content_type)) || Number(f.size) > SCAN_MAX_BYTES) {
      await finishAi(f.id, 'failed', {}, SCAN_TYPES.has(String(f.content_type)) ? 'too_large' : 'type'); runs.push({ id: f.id, result: 'failed' }); continue;
    }
    if (!openers.has(f.business_id)) {
      const { data: ib } = await db.from('mail_invoice_inboxes').select('created_by').eq('business_id', f.business_id).order('created_at', { ascending: false }).limit(1);
      openers.set(f.business_id, (ib?.[0] as any)?.created_by ?? null);
    }
    const userId = openers.get(f.business_id) ?? null;
    const r = await reserveUsage(userId, 'text', 1, { task: 'mail_invoice_scan' }, { business: f.business_id });
    if (r.denied) {
      const code = String(((await r.denied.json().catch(() => ({}))) as any)?.code ?? '');
      if (QUOTA_CODES.has(code)) { await finishAi(f.id, 'skipped_quota', {}, code); runs.push({ id: f.id, result: 'skipped_quota' }); continue; }
      runs.push({ id: f.id, result: 'later' });   // the quota could not be checked now (or too many at once) — the lease runs out, a later run
      continue;
    }
    let slot: typeof r.reservation | null = r.reservation;
    const started = now();
    try {
      const file = await db.storage.from(BUCKET).download(String(f.storage_path));
      if (file.error || !file.data) throw Object.assign(new Error('storage'), { code: 'storage' });
      const bytes = new Uint8Array(await file.data.arrayBuffer());
      const today = israelParts(now()).date;
      const read = await readSupplierDocument({ key: o.key, mime: String(f.content_type), bytes, prompt: supplierDocPrompt(today, MAIL_EXTRA_KEYS) });
      const cost = read.costUsd;
      // the ledger row first, then the commit that releases the spend hold (S-1, as the scan route)
      await logGeneration({ userId, businessId: f.business_id, contentId: null, type: 'text', provider: 'anthropic', model: read.model, status: 'succeeded',
        inputUnits: read.tin, outputUnits: read.tout, estimatedCostUsd: cost, actualCostUsd: cost, latencyMs: now() - started, meta: { task: 'mail_invoice_scan' } });
      await commitUsage(slot!, { status: 'done', costUsd: cost, meta: { provider: 'anthropic', task: 'mail_invoice_scan', tin: read.tin, tout: read.tout } });
      slot = null;
      if (read.refused || !read.raw) { await finishAi(f.id, 'failed', {}, read.refused ? 'refused' : 'unreadable'); runs.push({ id: f.id, result: 'failed' }); continue; }
      const { fields } = sanitizeExtraction(read.raw, today);
      await finishAi(f.id, 'done', aiValues(fields, { currency: read.raw.currency, mailCategory: read.raw.mailCategory }));
      runs.push({ id: f.id, result: 'done' });
    } catch (e: any) {
      if (slot) await releaseUsage(slot, String(e?.code ?? e?.name ?? 'error').slice(0, 60));
      // busy / a network or storage failure: the lease runs out and a later run tries again (3 tries — the database); else by hand
      const later = e?.status === 429 || Number(e?.status) >= 500 || /timeout|ECONN|fetch/i.test(String(e?.name ?? '') + String(e?.message ?? '')) || e?.code === 'storage';
      if (later) runs.push({ id: f.id, result: 'later' });
      else { await finishAi(f.id, 'failed', {}, 'ai_error'); runs.push({ id: f.id, result: 'failed' }); }
    }
  }
  return { runs };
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
  return { data: firstRow(data), error };
}
export const inboxJson = (r: any, env: MailEnv | null) => (r && r.code ? {
  address: env && CODE_RE.test(String(r.code)) ? inboxAddress(String(r.code), env.domain) : null, createdAt: r.created_at,
  gmail: r.gmail_confirm_at ? { code: r.gmail_confirm_code ?? null, url: r.gmail_confirm_url ?? null, at: r.gmail_confirm_at } : null,
} : null);
/** every month's summary (for the list and the 12-month graph) — hidden files left out */
export async function readSummaries(db: SupabaseClient, business: string) {
  const r = await allRows<SummaryRow>((from, to) => db.from('mail_invoice_files').select('month, category, total_agorot, currency, hidden')
    .eq('business_id', business).order('month', { ascending: false }).range(from, to) as any);
  return { summaries: monthSummaries(r.rows), error: r.error };
}
/** a month: its files (hidden ones too — the screen lists them apart) and the mails of that month with no file / that failed */
export async function readMonth(db: SupabaseClient, business: string, month: string) {
  const files = await allRows<any>((from, to) => db.from('mail_invoice_files').select(FILE_COLS).eq('business_id', business).eq('month', month)
    .order('doc_date', { ascending: true }).order('created_at', { ascending: true }).range(from, to) as any, ZIP_MAX_FILES * 10);
  if (files.error) return { error: files.error };
  const { from, to } = monthRange(month);
  const msgs = await db.from('mail_invoice_messages').select('id, from_addr, subject, received_at, files_count, status, reason, duplicate_file_ids, created_at')
    .eq('business_id', business).or('status.in.(no_file,failed),reason.eq.duplicate').gte('received_at', from).lt('received_at', to).order('received_at', { ascending: false }).limit(500);
  if (msgs.error) return { error: msgs.error };
  return { files: files.rows.map(toMailFile), messages: (msgs.data ?? []).map(toMailMessage), error: null };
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
  const files = r.files.filter((f) => !f.hidden && (category == null || (category === 'none' ? f.category === null : f.category === category)));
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
      } catch (e) { log(`zip stopped ${String((e as Error)?.message ?? 'error').slice(0, 40)}`); c.error(e); }
    },
  });
  return { stream, count: plan.length };
}

