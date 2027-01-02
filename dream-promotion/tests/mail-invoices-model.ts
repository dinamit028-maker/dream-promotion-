/**
 * 2.161.0 — an in-memory stand-in for the functions of migration 20261228009600 ("חשבוניות מהמייל", mail_invoice_*), as their SQL
 * reads — shared by tests/mail-invoices-server.test.ts and tests/e2e/fake-supabase.ts (flag mailInvoices9600). The database's own
 * rules are proven on Postgres (tests/sql/mail-invoices.check.sql); this is only so that the routes and the screen are tried against
 * the same answers. Also a service-role client for the routes (`mailServerDb`): REST / RPC through FakeSupabase.handle, and the
 * bucket mail-invoices kept here with its bytes (upload, download, remove, a signed link).
 */
import { GMAIL_LINK_SQL } from '../src/features/mail-invoices/mail-invoices';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

type Row = Record<string, any>;
export type MailTables = Record<string, Row[]>;
export type Answer = { data: any; error: { code: string; message: string; details?: string | null; hint?: string | null } | null };

/** the category ids of mail_invoice_categories() — 'advertising' ("פרסום") from 10400 (v10400) */
const catsNow = () => ['business', 'cleaning', 'equipment', 'renovation', 'utilities', ...(mailModel.v10400 ? ['advertising'] : []), 'private', 'other'];
/** 9700 (2.162.0) on the database: the summary's 10th column (pending_files), no Gmail confirmation counted, estimates = not all five checked */
/** v9700 / v9800 / v9900 — the migrations modelled (9800: links, the document's identity, one invoice once; 9900: the owner's
 *  delete with its memory (mail_invoice_deleted), a link 'deleted', "קריאה מחדש" of everything, the same file made again and a
 *  possible duplicate) */
/** v10300 (2.169.0): the source 'body' — a PDF made from a mail's body; v10400: the category 'advertising' ("פרסום") */
export const mailModel = { v9700: true, v9800: true, v9900: true, v10300: true, v10400: true };
const DOC_TYPES = ['tax_invoice', 'tax_invoice_receipt', 'receipt', 'invoice', 'credit_note', 'proforma', 'other'];
/** expense_norm_supplier / expense_norm_number (4400) */
const normSup = (x: unknown) => String(x ?? '').toLowerCase().replace(/[^0-9a-zא-ת]+/g, '');
const normNum = (x: unknown) => { const y = String(x ?? '').toLowerCase().replace(/[^0-9a-zא-ת]+/g, ''); return y ? y.replace(/^0+/, '') || '0' : ''; };
const TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'];
const ok = (data: any): Answer => ({ data, error: null });
const no = (code: string, message: string): Answer => ({ data: null, error: { code, message } });
const refuse = no('42501', 'not allowed');
const t = (tb: MailTables, k: string) => (tb[k] ||= []);
const ilDay = (iso: string | number | Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(iso));
const ilMonth = (iso: string | number | Date) => ilDay(iso).slice(0, 7);
const clean = (s: unknown, max: number) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);
let seq = 0;
const code10 = () => { let c = ''; while (c.length < 10) c += 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]; return c; };

export const MAIL_FUNCTIONS = /^mail_invoice_(role|inbox_lookup|inbox_open_as|inbox_replace_as|inbox_as|gmail_confirm_save|message_register|message_finish|file_by_sha|file_register|files_claim|file_release|file_ai_finish|file_edit_as|file_reread_as|messages_claim|summary_as|bulk_progress|link_register|links_claim|link_finish|links_as|link_retry_as|file_delete_as|files_reread_all_as|message_body_again_as)$/;

export function mailRpc(tb: MailTables, fn: string, a: Row, now = () => Date.now()): Answer {
  const iso = () => new Date(now()).toISOString();
  const active = (b: string) => (t(tb, 'businesses').find((x) => x.id === b)?.status ?? 'active') === 'active';
  const role = (u: string, b: string): 'owner' | 'write' | 'read' | null => {
    if (!u || !b || !active(b)) return null;
    const m = t(tb, 'business_members').find((x) => x.business_id === b && x.user_id === u);
    if (m) {
      if ((m.access ?? 'full') !== 'full' || m.locations) return null;
      return m.role === 'owner' ? 'owner' : m.role === 'editor' ? 'write' : m.role === 'viewer' ? 'read' : null;
    }
    const sa = t(tb, 'profiles').find((p) => p.id === u)?.is_super_admin;
    const g = t(tb, 'finance_access_grants').find((x) => x.business_id === b && x.user_id === u && !x.revoked_at && x.expires_at > iso());
    return sa && g ? 'write' : null;
  };
  const inboxes = () => t(tb, 'mail_invoice_inboxes'), msgs = () => t(tb, 'mail_invoice_messages'), files = () => t(tb, 'mail_invoice_files');
  // 9900: mail_invoice_possible_duplicate's rule — x a possible partner of f (a visible original, not an own document, not kept
  // apart by a person; the same supplier, total (not 0) and currency; doc_date a day apart at most)
  const dayOf = (d: string) => Math.round(Date.parse(`${d}T12:00:00Z`) / 864e5);
  const possibleOf = (f: Row, x: Row) => x.business_id === f.business_id && x.id !== f.id && !x.hidden && !x.duplicate_of
    && !x.edited_fields.includes('duplicate_of') && !x.edited_fields.includes('not_possible_duplicate') && x.review_reason !== 'own_document'
    && f.supplier && x.supplier && normSup(f.supplier) !== '' && normSup(x.supplier) === normSup(f.supplier)
    && f.total_agorot != null && f.total_agorot !== 0 && x.total_agorot === f.total_agorot && x.currency === f.currency
    && f.doc_date && x.doc_date && Math.abs(dayOf(x.doc_date) - dayOf(f.doc_date)) <= 1;
  // mail_invoice_possible_recheck: f deleted / hidden — the files flagged with no partner left are not flagged any more
  const possibleRecheck = (f: Row) => {
    for (const q of files()) {
      if (q.business_id !== f.business_id || q.id === f.id || q.review_reason !== 'possible_duplicate') continue;
      if (!(f.supplier && q.supplier && normSup(f.supplier) !== '' && normSup(q.supplier) === normSup(f.supplier) && f.total_agorot != null
        && q.total_agorot === f.total_agorot && q.currency === f.currency && f.doc_date && q.doc_date && Math.abs(dayOf(q.doc_date) - dayOf(f.doc_date)) <= 1)) continue;
      if (!files().some((x) => possibleOf(q, x))) q.review_reason = null;
    }
  };
  const newInbox = (b: string, u: string) => {
    let c = code10(); while (inboxes().some((x) => x.code === c)) c = code10();
    inboxes().push({ id: randomUUID(), business_id: b, code: c, active: true, created_by: u, created_at: iso(), replaced_at: null,
      gmail_confirm_code: null, gmail_confirm_url: null, gmail_confirm_verified: null, gmail_confirm_at: null });
    return c;
  };
  const msgJson = (m: Row, created: boolean) => ({ id: m.id, business_id: m.business_id, status: m.status, reason: m.reason, files_count: m.files_count,
    processing_until: m.processing_until ?? null, created, stored: true, skipped_files: m.skipped_files ?? 0,
    ...(mailModel.v9700 ? { bulk_done: m.bulk_done ?? 0, bulk_files: m.bulk_files ?? 0, bulk_duplicates: m.bulk_duplicates ?? 0 } : {}) });
  const lease = () => new Date(now() + 90_000).toISOString();
  const count = (m: Row) => { m.files_count = Math.min(1000, files().filter((f) => f.message_id === m.id).length + m.duplicate_file_ids.length); };
  const dayStart = () => `${ilDay(now())}`, monthStart = () => ilMonth(now());
  switch (fn) {
    case 'mail_invoice_role': return ok(role(a.p_user, a.p_business));
    case 'mail_invoice_inbox_open_as': {
      if (role(a.p_user, a.p_business) !== 'owner') return refuse;
      const x = inboxes().find((i) => i.business_id === a.p_business && i.active);
      return ok(x ? x.code : newInbox(a.p_business, a.p_user));
    }
    case 'mail_invoice_inbox_replace_as': {
      if (role(a.p_user, a.p_business) !== 'owner') return refuse;
      for (const i of inboxes()) if (i.business_id === a.p_business && i.active) { i.active = false; i.replaced_at = iso(); }
      return ok(newInbox(a.p_business, a.p_user));
    }
    case 'mail_invoice_inbox_as': {
      if (role(a.p_user, a.p_business) !== 'owner') return refuse;
      const r = inboxes().find((i) => i.business_id === a.p_business && i.active);
      return ok(r ? { id: r.id, code: r.code, created_at: r.created_at, gmail_confirm_code: r.gmail_confirm_code, gmail_confirm_url: r.gmail_confirm_url,
        gmail_confirm_verified: r.gmail_confirm_verified, gmail_confirm_at: r.gmail_confirm_at } : null);
    }
    case 'mail_invoice_inbox_lookup': {
      const c = String(a.p_code ?? '').trim().toLowerCase();
      return ok(inboxes().filter((i) => i.code === c && i.active && active(i.business_id)).map((i) => ({ inbox_id: i.id, business_id: i.business_id })));
    }
    case 'mail_invoice_gmail_confirm_save': {
      // as the migration: the link only of a verified mail, on mail / mail-settings.google.com, path /mail/vf-
      const v = a.p_verified === true;
      let c = String(a.p_code ?? '').trim() || null, u = String(a.p_url ?? '').trim() || null;
      if (c && !/^[0-9]{4,20}$/.test(c)) c = null;
      if (u && (!v || u.length > 2000 || !new RegExp(GMAIL_LINK_SQL.replace('[^[:space:]]', '\\S')).test(u))) u = null;
      if (!c && !u) return ok(false);
      const i = inboxes().find((x) => x.id === a.p_inbox && x.active);
      if (!i) return ok(false);
      // only a verified one of the last 24 hours blocks, and only an unverified save (a fake first mail never locks the real one out)
      if (!v && i.gmail_confirm_verified && i.gmail_confirm_at > new Date(now() - 864e5).toISOString()) return ok(false);
      Object.assign(i, { gmail_confirm_code: c, gmail_confirm_url: u, gmail_confirm_verified: v, gmail_confirm_at: iso() });
      return ok(true);
    }
    case 'mail_invoice_message_register': {
      const pid = String(a.p_provider_email_id ?? '').trim();
      if (!pid || pid.length > 200) return no('22023', 'mail_message: id');
      const ib = inboxes().find((x) => x.id === a.p_inbox);
      if (!ib) return no('P0002', 'mail_inbox: no such address');
      const m0 = msgs().find((x) => x.business_id === ib.business_id && x.provider_email_id === pid);
      if (m0) {
        // another call's lease ran out (the server stopped): this call takes it over
        if (m0.status === 'processing' && m0.processing_until <= iso()) { m0.processing_until = lease(); return ok({ ...msgJson(m0, false), retake: true }); }
        return ok(msgJson(m0, false));
      }
      if (!ib.active || !active(ib.business_id)) return no('P0002', 'mail_inbox: the address does not receive');
      const mails = msgs().filter((x) => x.business_id === ib.business_id && ilDay(x.created_at) >= dayStart()).length;
      if (mails >= 400) return ok({ id: null, business_id: ib.business_id, status: 'failed', reason: 'limit', files_count: 0, created: false, stored: false });
      const fcount = files().filter((x) => x.business_id === ib.business_id && ilMonth(x.created_at) >= monthStart()).length;
      const limited = mails >= 300 || fcount >= 3000;
      const m = { id: randomUUID(), business_id: ib.business_id, inbox_id: ib.id, provider_email_id: pid, from_addr: clean(a.p_from, 320), subject: clean(a.p_subject, 300),
        received_at: a.p_received_at ?? iso(), files_count: 0, status: limited ? 'failed' : 'processing', reason: limited ? 'limit' : null, duplicate_file_ids: [] as string[],
        processing_until: limited ? null : lease(), retry_attempts: 0, skipped_files: 0, bulk_done: 0, bulk_files: 0, bulk_duplicates: 0, created_at: iso(), updated_at: iso() };
      msgs().push(m);
      return ok(msgJson(m, true));
    }
    case 'mail_invoice_bulk_progress': {
      // 9700 (2c): the cursor of a bulk forward — forward only; the step's counts only when it moves; a move resets the tries
      if (!mailModel.v9700) return no('PGRST202', 'Could not find the function public.mail_invoice_bulk_progress');
      const d = a.p_done, fa = a.p_files_added, da = a.p_dups_added, sa = a.p_skips_added;
      if (!(Number.isInteger(d) && d >= 0 && d <= 1000)) return no('22023', 'mail_bulk: done is 0 to 1000');
      if (![fa, da, sa].every((x) => Number.isInteger(x) && x >= 0 && x <= 1000)) return no('22023', 'mail_bulk: files, duplicates and skips added are 0 to 1000');
      const m = msgs().find((x) => x.id === a.p_message);
      if (!m || !a.p_business || m.business_id !== a.p_business) return no('42501', 'not allowed');
      const moved = d > (m.bulk_done ?? 0);
      if (moved) Object.assign(m, { bulk_done: d, bulk_files: Math.min(100000, (m.bulk_files ?? 0) + fa), bulk_duplicates: Math.min(100000, (m.bulk_duplicates ?? 0) + da), retry_attempts: 0,
        skipped_files: Math.min(1000, (m.skipped_files ?? 0) + sa) });
      return ok({ id: m.id, bulk_done: m.bulk_done ?? 0, bulk_files: m.bulk_files ?? 0, bulk_duplicates: m.bulk_duplicates ?? 0, retry_attempts: m.retry_attempts ?? 0, advanced: moved,
        skipped_files: m.skipped_files ?? 0 });
    }
    // ---- 9800: the links (the url — the server only) ----------------------------------------------------------------------
    case 'mail_invoice_link_register': {
      if (!mailModel.v9800) return no('PGRST202', 'Could not find the function public.mail_invoice_link_register');
      const st = a.p_status ?? 'pending', u = String(a.p_url ?? '').trim();
      if (!['pending', 'blocked', 'needs_review'].includes(st)) return no('22023', 'mail_link: status');
      if (u.length < 12 || u.length > 2048 || !/^https:\/\//.test(u) || /[\s\u0000-\u001f]/.test(u)) return no('22023', 'mail_link: url');
      const h = (/^https:\/\/([^/:?#@]+)(?:[:/?#]|$)/.exec(u)?.[1] ?? '').toLowerCase();
      if (!h || /^https:\/\/[^/?#]*@/.test(u) || h !== String(a.p_host ?? '').trim().toLowerCase()) return no('22023', 'mail_link: host');
      if (/^[0-9.]+$/.test(h) || !h.includes('.')) return no('22023', 'mail_link: host by name');
      const v = String(a.p_vendor ?? '').trim().toLowerCase() || 'generic';
      if (!/^[a-z0-9_]{1,30}$/.test(v)) return no('22023', 'mail_link: vendor');
      const why = clean(a.p_reason, 200) || null;                          // 9800 (review round): why — kept on the row
      const m = msgs().find((x) => x.id === a.p_message);
      if (!m) return no('P0002', 'mail_message: no such mail');
      const links = t(tb, 'mail_invoice_links');
      const l0 = links.find((x) => x.message_id === m.id && x.url === u);
      if (l0) return ok({ id: l0.id, status: l0.status, reason: l0.reason, vendor: l0.vendor, host: l0.host, attempts: l0.attempts, created: false });
      if ((m.status === 'failed' && m.reason === 'limit') || links.filter((x) => x.message_id === m.id).length >= 50) return ok({ id: null, status: 'limit', created: false });
      const l = { id: randomUUID(), business_id: m.business_id, message_id: m.id, url: u, host: h, vendor: v, status: st, reason: why, attempts: 0, not_ready_count: 0, next_try_at: null, file_id: null,
        processing_until: null, created_at: new Date(now() + ++seq).toISOString(), updated_at: iso() };
      links.push(l);
      return ok({ id: l.id, status: l.status, reason: l.reason, vendor: l.vendor, host: l.host, attempts: 0, created: true });
    }
    case 'mail_invoice_links_claim': {
      if (!mailModel.v9800) return no('PGRST202', 'Could not find the function public.mail_invoice_links_claim');
      const lim = Number(a.p_limit ?? 5);
      if (!(lim >= 1 && lim <= 20)) return no('22023', 'mail_link: limit');
      const links = t(tb, 'mail_invoice_links');
      for (const l of links) if (l.status === 'downloading' && l.processing_until <= iso() && l.attempts >= 3) Object.assign(l, { status: 'failed', reason: 'attempts', processing_until: null });
      const picked = links.filter((l) => l.attempts < 3 && active(l.business_id)
        && ((l.status === 'pending' && (!l.next_try_at || l.next_try_at <= iso())) || (l.status === 'downloading' && l.processing_until <= iso())))
        .sort((x, y) => x.created_at.localeCompare(y.created_at)).slice(0, lim);
      for (const l of picked) Object.assign(l, { status: 'downloading', reason: null, processing_until: new Date(now() + 120_000).toISOString(), attempts: l.attempts + 1, next_try_at: null });
      return ok(picked.map((l) => ({ id: l.id, business_id: l.business_id, message_id: l.message_id, url: l.url, host: l.host, vendor: l.vendor, attempt: l.attempts })));
    }
    case 'mail_invoice_link_finish': {
      if (!mailModel.v9800) return no('PGRST202', 'Could not find the function public.mail_invoice_link_finish');
      const st = a.p_status, r = String(a.p_reason ?? '').trim() || null;
      if (![...['pending', 'downloaded', 'duplicate', 'expired', 'needs_review', 'blocked', 'failed'], ...(mailModel.v9900 ? ['deleted'] : [])].includes(st)) return no('22023', 'mail_link: status');
      if (st === 'deleted' && a.p_file) return no('22023', 'mail_link: deleted names no file (the owner deleted it)');   // 9900
      if (r && !/^[a-z0-9_]{1,40}$/.test(r)) return no('22023', 'mail_link: reason');
      if (['downloaded', 'duplicate'].includes(st) && !a.p_file) return no('22023', 'mail_link: file');
      const l = t(tb, 'mail_invoice_links').find((x) => x.id === a.p_link);
      if (!l) return no('P0002', 'mail_link: no such link');
      if (a.p_file && !files().some((f) => f.id === a.p_file && f.business_id === l.business_id)) return refuse;
      if (a.p_retry_at != null && st !== 'pending') return no('22023', 'mail_link: a retry time is for pending only');
      if (!['pending', 'downloading'].includes(l.status)) return ok({ id: l.id, status: l.status, reason: l.reason, attempts: l.attempts, file_id: l.file_id, next_try_at: l.next_try_at, not_ready: false, changed: false });
      // pending + p_retry_at: "not ready yet" — back at that time, the attempt NOT counted (12 times, within 24 hours of the row);
      // a pending counted (or past those) with 3 attempts spent — failed / 'attempts' (never stuck)
      let status = st, reason = r, att = l.attempts, nt: string | null = null, nr = false;
      if (st === 'pending') {
        if (a.p_retry_at != null) {
          const created = Date.parse(l.created_at);
          nr = (l.not_ready_count ?? 0) < 12 && now() < created + 24 * 3_600_000;
          let t = Math.min(Math.max(Date.parse(a.p_retry_at), now()), now() + 6 * 3_600_000);
          if (nr) { t = Math.min(t, created + 24 * 3_600_000); if (l.status === 'downloading') att = Math.max(att - 1, 0); }
          nt = new Date(t).toISOString();
        }
        if (!nr && att >= 3) { status = 'failed'; reason = reason ?? 'attempts'; nt = null; }
      }
      Object.assign(l, { status, reason, attempts: att, processing_until: null, next_try_at: status === 'pending' ? nt : null,
        not_ready_count: (l.not_ready_count ?? 0) + (nr ? 1 : 0), file_id: ['downloaded', 'duplicate'].includes(status) ? a.p_file : status === 'deleted' ? null : l.file_id, updated_at: iso() });
      return ok({ id: l.id, status: l.status, reason: l.reason, attempts: l.attempts, file_id: l.file_id, next_try_at: l.next_try_at, not_ready: nr, changed: true });
    }
    case 'mail_invoice_links_as': {
      if (!mailModel.v9800) return no('PGRST202', 'Could not find the function public.mail_invoice_links_as');
      if (!role(a.p_user, a.p_business)) return refuse;
      if (a.p_month != null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(a.p_month)) return no('22023', 'mail_link: month');
      return ok(t(tb, 'mail_invoice_links').filter((l) => l.business_id === a.p_business
        && (a.p_month == null || ilMonth(msgs().find((m) => m.id === l.message_id)?.received_at ?? l.created_at) === a.p_month))
        .sort((x, y) => y.created_at.localeCompare(x.created_at)).slice(0, 500)
        .map((l) => ({ id: l.id, message_id: l.message_id, host: l.host, vendor: l.vendor, status: l.status, reason: l.reason, attempts: l.attempts, file_id: l.file_id, created_at: l.created_at })));
    }
    case 'mail_invoice_link_retry_as': {
      if (!mailModel.v9800) return no('PGRST202', 'Could not find the function public.mail_invoice_link_retry_as');
      const r = role(a.p_user, a.p_business);
      if (!r || r === 'read') return refuse;
      const l = t(tb, 'mail_invoice_links').find((x) => x.id === a.p_link && x.business_id === a.p_business);
      if (!l) return refuse;
      const ch = ['failed', 'expired', 'needs_review'].includes(l.status);
      if (ch) Object.assign(l, { status: 'pending', reason: null, attempts: 0, processing_until: null, next_try_at: null, not_ready_count: 0 });
      return ok({ id: l.id, status: l.status, reason: l.reason, attempts: l.attempts, changed: ch });
    }
    case 'mail_invoice_message_finish': {
      const r = String(a.p_reason ?? '').trim() || null;
      if (!['received', 'no_file', 'failed'].includes(a.p_status)) return no('22023', 'mail_message: status');
      if (r && !/^[a-z0-9_]{1,40}$/.test(r)) return no('22023', 'mail_message: reason');
      if (a.p_status === 'failed' && !r) return no('22023', 'mail_message: a failure has a reason');
      const m = msgs().find((x) => x.id === a.p_message);
      if (!m) return no('P0002', 'mail_message: no such mail');
      if (m.status === 'failed' && m.reason === 'limit') return ok(msgJson(m, false));
      if (a.p_status === 'no_file' && (files().some((f) => f.message_id === m.id) || m.duplicate_file_ids.length)) return no('22023', 'mail_message: a mail with files is not no_file');
      // p_skipped (default 0): attachments not kept, 0..1000 — set by each finish
      const sk = a.p_skipped ?? 0;
      if (!(Number.isInteger(sk) && sk >= 0 && sk <= 1000)) return no('22023', 'mail_message: skipped');
      m.skipped_files = sk;
      m.status = a.p_status; m.reason = r; m.processing_until = null; m.updated_at = iso(); count(m);
      return ok(msgJson(m, false));
    }
    case 'mail_invoice_message_body_again_as': {
      if (!mailModel.v10300) return no('PGRST202', 'Could not find the function public.mail_invoice_message_body_again_as');
      if (role(a.p_user, a.p_business) !== 'owner') return refuse;
      const m = msgs().find((x) => x.id === a.p_message && x.business_id === a.p_business);
      if (!m) return no('P0002', 'mail_message: no such mail');
      if (m.status === 'processing') return ok({ id: m.id, status: m.status });
      if (m.status !== 'no_file' || m.reason !== 'body_invoice') return no('22023', 'mail_body_again: only body_invoice');
      Object.assign(m, { status: 'processing', reason: null, processing_until: iso(), retry_attempts: 0 });
      return ok({ id: m.id, status: m.status });
    }
    case 'mail_invoice_messages_claim': {
      const lim = Number(a.p_limit ?? 3);
      if (!(lim >= 1 && lim <= 20)) return no('22023', 'mail_claim: limit');
      const picked = msgs().filter((m) => (m.retry_attempts ?? 0) < 3 && active(m.business_id)
        && ((m.status === 'failed' && ['timeout', 'download', 'provider', 'storage'].includes(m.reason)) || (m.status === 'processing' && m.processing_until <= iso())))
        .sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id)).slice(0, lim);
      for (const m of picked) Object.assign(m, { status: 'processing', reason: null, processing_until: lease(), retry_attempts: (m.retry_attempts ?? 0) + 1 });
      return ok(picked.map((m) => ({ id: m.id, business_id: m.business_id, inbox_id: m.inbox_id, provider_email_id: m.provider_email_id, attempt: m.retry_attempts })));
    }
    case 'mail_invoice_file_release': {
      const f = files().find((x) => x.id === a.p_file && x.ai_status === 'pending' && x.ai_lease_until);
      if (!f) return ok(false);
      f.ai_lease_until = null; f.ai_attempts = Math.max(0, f.ai_attempts - 1);
      return ok(true);
    }
    case 'mail_invoice_summary_as': {
      if (!role(a.p_user, a.p_business)) return refuse;
      const mine = files().filter((f) => f.business_id === a.p_business);
      const fk = new Map<string, Row>();
      for (const f of mine.filter((x) => !x.hidden && !(mailModel.v9800 && (x.duplicate_of || x.review_reason === 'own_document')))) {
        const k = `${f.month}|${f.category ?? ''}`;
        const r = fk.get(k) ?? { month: f.month, category: f.category ?? null, files: 0, total_agorot: 0, estimates: 0, foreign_files: 0, ...(mailModel.v9700 ? { pending_files: 0 } : {}) };
        r.files++; if (f.currency === 'ILS') r.total_agorot += f.total_agorot ?? 0; else r.foreign_files++;
        if (mailModel.v9700) {
          if (f.ai_status === 'done' && !['category', 'supplier', 'doc_date', 'total_agorot', 'currency'].every((x) => f.edited_fields.includes(x))) r.estimates++;
          if (f.ai_status === 'pending') r.pending_files++;
        } else if (!f.edited_fields.length) r.estimates++;
        fk.set(k, r);
      }
      const per = new Map<string, { h: number; n: number; fl: number; rv: number; dd: number }>();
      const at = (mo: string) => { const x = per.get(mo) ?? { h: 0, n: 0, fl: 0, rv: 0, dd: 0 }; per.set(mo, x); return x; };
      for (const f of mine.filter((x) => x.hidden)) at(f.month).h++;
      if (mailModel.v9800) {
        for (const f of mine.filter((x) => !x.hidden && x.duplicate_of)) at(f.month).dd++;
        for (const f of mine.filter((x) => !x.hidden && !x.duplicate_of && x.review_reason)) at(f.month).rv++;
        for (const l of t(tb, 'mail_invoice_links').filter((x) => x.business_id === a.p_business && ['needs_review', 'expired', 'failed', 'blocked'].includes(x.status))) {
          const m = msgs().find((x) => x.id === l.message_id);
          if (m) at(ilMonth(m.received_at)).rv++;
        }
      }
      for (const m of msgs().filter((x) => x.business_id === a.p_business && !(mailModel.v9700 && x.reason === 'gmail'))) { if (m.status === 'no_file') at(ilMonth(m.received_at)).n++; if (m.status === 'failed') at(ilMonth(m.received_at)).fl++; }
      const months = [...new Set([...[...fk.values()].map((r) => r.month), ...per.keys()])].sort().reverse();
      const out: Row[] = [];
      for (const mo of months) {
        const p = per.get(mo) ?? { h: 0, n: 0, fl: 0, rv: 0, dd: 0 };
        const rows = [...fk.values()].filter((r) => r.month === mo);
        for (const r of rows.length ? rows : [{ month: mo, category: null, files: 0, total_agorot: 0, estimates: 0, foreign_files: 0, ...(mailModel.v9700 ? { pending_files: 0 } : {}) }]) {
          out.push({ ...r, hidden_files: p.h, no_file_messages: p.n, failed_messages: p.fl, ...(mailModel.v9800 ? { review_files: p.rv, duplicate_files: p.dd } : {}) });
        }
      }
      return ok(out);
    }
    case 'mail_invoice_file_by_sha':
      return ok(files().find((f) => f.business_id === a.p_business && f.sha256 === String(a.p_sha256 ?? '').toLowerCase())?.id ?? null);
    case 'mail_invoice_file_register': {
      const m = msgs().find((x) => x.id === a.p_message);
      if (!m) return no('P0002', 'mail_message: no such mail');
      const sha = String(a.p_sha256 ?? '').toLowerCase(), ct = String(a.p_content_type ?? '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(sha)) return no('22023', 'mail_file: sha256');
      if (!TYPES.includes(ct)) return no('22023', 'mail_file: type');
      if (!(a.p_size >= 1 && a.p_size <= 15728640)) return no('22023', 'mail_file: size');
      const src = a.p_source ?? 'attachment';
      if (mailModel.v9800 && !['attachment', 'eml', 'link', 'raw', ...(mailModel.v10300 ? ['body'] : [])].includes(src)) return no('22023', 'mail_file: source');
      if (!mailModel.v9800 && 'p_source' in a) return no('PGRST202', 'Could not find the function public.mail_invoice_file_register');
      const re = new RegExp(`^${m.business_id}/[0-9]{4}-(0[1-9]|1[0-2])/[0-9a-f-]{36}\\.(pdf|jpg|jpeg|png|webp|heic)$`);
      if (!re.test(String(a.p_storage_path ?? ''))) return no('22023', 'mail_file: the path');
      // 9900: a file the owner deleted (its sha) — never stored again: nothing kept, nothing counted
      if (mailModel.v9900 && t(tb, 'mail_invoice_deleted').some((x) => x.business_id === m.business_id && x.sha256 === sha)) return ok({ id: null, status: 'deleted', created: false });
      const att = String(a.p_provider_attachment_id ?? '').trim() || null;
      const fa = att ? files().find((x) => x.message_id === m.id && x.provider_attachment_id === att) : null;
      if (fa) return ok({ id: fa.id, status: 'stored', created: false });
      const f0 = files().find((x) => x.business_id === m.business_id && x.sha256 === sha);
      if (f0) {
        if (f0.message_id === m.id) return ok({ id: f0.id, status: 'stored', created: false });
        if (!m.duplicate_file_ids.includes(f0.id) && m.duplicate_file_ids.length < 100) { m.duplicate_file_ids.push(f0.id); count(m); }
        return ok({ id: f0.id, status: 'duplicate', created: false });
      }
      if (m.status === 'failed' && m.reason === 'limit') return ok({ id: null, status: 'refused', created: false });
      if (files().filter((x) => x.business_id === m.business_id && ilMonth(x.created_at) >= monthStart()).length >= 3000) {
        m.status = 'failed'; m.reason = 'limit'; return ok({ id: null, status: 'limit', created: false });
      }
      const f = { id: randomUUID(), business_id: m.business_id, message_id: m.id, storage_path: a.p_storage_path, filename: clean(a.p_filename, 255), content_type: ct,
        size: a.p_size, sha256: sha, provider_attachment_id: a.p_provider_attachment_id ?? null, month: ilMonth(m.received_at), category: null, supplier: null, doc_date: null, total_agorot: null, currency: 'ILS', ai_status: 'pending',
        ai_at: null, ai_lease_until: null, ai_attempts: 0, ai_error: null, edited_by: null, edited_at: null, edited_fields: [] as string[], hidden: false,
        ...(mailModel.v9800 ? { source: src, supplier_tax_id: null, invoice_number: null, doc_type: null, amount_before_vat_agorot: null, vat_agorot: null, duplicate_of: null, review_reason: null } : {}),
        created_at: new Date(now() + ++seq).toISOString() };
      files().push(f); count(m);
      if (mailModel.v9700) m.retry_attempts = 0;                       // 9700: a new file is progress — the timer's tries start again
      return ok({ id: f.id, status: 'stored', created: true });
    }
    case 'mail_invoice_files_claim': {
      const lim = Number(a.p_limit ?? 5);
      if (!(lim >= 1 && lim <= 50)) return no('22023', 'mail_claim: limit');
      for (const f of files()) if (f.ai_status === 'pending' && f.ai_attempts >= 3 && (!f.ai_lease_until || f.ai_lease_until < iso())) {
        Object.assign(f, { ai_status: 'failed', ai_error: 'attempts', ai_at: iso(), ai_lease_until: null });
      }
      const picked = files().filter((f) => f.ai_status === 'pending' && !f.hidden && (!f.ai_lease_until || f.ai_lease_until < iso()) && active(f.business_id))
        .sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id)).slice(0, lim);
      for (const f of picked) { f.ai_lease_until = new Date(now() + 10 * 60_000).toISOString(); f.ai_attempts += 1; }
      return ok(picked.map((f) => ({ id: f.id, business_id: f.business_id, storage_path: f.storage_path, content_type: f.content_type, size: f.size, filename: f.filename, attempt: f.ai_attempts })));
    }
    case 'mail_invoice_file_ai_finish': {
      if (!['done', 'failed', 'skipped_quota'].includes(a.p_status)) return no('22023', 'mail_ai: status');
      const f = files().find((x) => x.id === a.p_file);
      if (!f) return no('P0002', 'mail_file: no such file');
      const NEW = ['p_supplier_tax_id', 'p_invoice_number', 'p_doc_type', 'p_before_vat_agorot', 'p_vat_agorot'];
      if (!mailModel.v9800 && NEW.some((k) => k in a)) return no('PGRST202', 'Could not find the function public.mail_invoice_file_ai_finish');
      const out = () => ok({ id: f.id, changed: true, ai_status: f.ai_status, ...(mailModel.v9800 ? { duplicate_of: f.duplicate_of, review_reason: f.review_reason } : {}) });
      if (f.ai_status !== 'pending') return ok({ id: f.id, changed: false, ai_status: f.ai_status });
      if (a.p_status !== 'done') { Object.assign(f, { ai_status: a.p_status, ai_at: iso(), ai_lease_until: null, ai_error: clean(a.p_error, 200) || null }); return out(); }
      const e: string[] = f.edited_fields;
      const sup = clean(a.p_supplier, 120) || null;
      let d: string | null = a.p_doc_date ?? null;
      if (mailModel.v9800) {
        // 9800: a date before 2015 or more than a year ahead — not kept, review 'doc_date_out_of_range' (a later good date clears it)
        let rr = f.review_reason;
        if (d && (d < '2015-01-01' || d > ilDay(now() + 365 * 864e5))) { rr = 'doc_date_out_of_range'; d = null; } else if (d && rr === 'doc_date_out_of_range') rr = null;
        if (!e.includes('doc_date')) f.review_reason = rr;
        const tax = String(a.p_supplier_tax_id ?? '').replace(/\D/g, '');
        const num = clean(a.p_invoice_number, 40) || null;
        const dt = DOC_TYPES.includes(String(a.p_doc_type ?? '').toLowerCase()) ? String(a.p_doc_type).toLowerCase() : null;
        if (!e.includes('supplier_tax_id') && /^\d{9}$/.test(tax)) f.supplier_tax_id = tax;
        if (!e.includes('invoice_number') && num) f.invoice_number = num;
        if (!e.includes('doc_type') && dt) f.doc_type = dt;
        for (const [k, col] of [['p_before_vat_agorot', 'amount_before_vat_agorot'], ['p_vat_agorot', 'vat_agorot']] as const) {
          if (!e.includes(col) && a[k] != null && Math.abs(a[k]) <= 1e10) f[col] = a[k];
        }
      } else if (d && (d < '2000-01-01' || d > ilDay(now() + 366 * 864e5))) d = null;
      const cur = /^[A-Z]{3}$/.test(String(a.p_currency ?? '').trim().toUpperCase()) ? String(a.p_currency).trim().toUpperCase() : null;
      if (!e.includes('supplier')) f.supplier = sup ?? f.supplier;
      if (!e.includes('doc_date') && d) { f.doc_date = d; f.month = d.slice(0, 7); }
      if (!e.includes('total_agorot') && a.p_total_agorot != null && Math.abs(a.p_total_agorot) <= 1e10) f.total_agorot = a.p_total_agorot;
      if (!e.includes('currency')) f.currency = cur ?? f.currency;
      if (!e.includes('category') && catsNow().includes(a.p_category)) f.category = a.p_category;
      Object.assign(f, { ai_status: 'done', ai_at: iso(), ai_lease_until: null, ai_error: null });
      // 9800: the business's own document (its tax id — register_settings.dealer_number / company_number)
      if (mailModel.v9800 && f.supplier_tax_id && !f.edited_fields.includes('supplier_tax_id')
        && t(tb, 'register_settings').some((r) => r.business_id === f.business_id && [r.dealer_number, r.company_number].filter(Boolean).includes(f.supplier_tax_id))) f.review_reason = 'own_document';
      if (mailModel.v9800 && !f.hidden && !f.duplicate_of && !f.edited_fields.includes('duplicate_of') && f.review_reason !== 'own_document') {
        // mail_invoice_same_document: the oldest visible original of the business with the same document
        const sameSup = (o: Row) => f.supplier && o.supplier && normSup(f.supplier) !== '' && normSup(o.supplier) === normSup(f.supplier);
        const visible = (o: Row) => o.business_id === f.business_id && o.id !== f.id && !o.hidden && !o.duplicate_of && !o.edited_fields.includes('duplicate_of') && o.review_reason !== 'own_document';
        const same = (o: Row) => visible(o) && ((f.invoice_number && o.invoice_number && normNum(o.invoice_number) === normNum(f.invoice_number) && normNum(f.invoice_number) !== ''
          && ((f.supplier_tax_id && o.supplier_tax_id && o.supplier_tax_id === f.supplier_tax_id && f.doc_type && o.doc_type === f.doc_type
              && ((f.total_agorot != null && o.total_agorot === f.total_agorot) || (f.doc_date && o.doc_date === f.doc_date)))
            || ((!f.supplier_tax_id || !o.supplier_tax_id) && sameSup(o)
              && f.doc_date && o.doc_date === f.doc_date && f.total_agorot != null && o.total_agorot === f.total_agorot)))
          // 9900: the same file made again (other bytes): the same name (trimmed, any case) and size, supplier, date and total
          || (mailModel.v9900 && String(f.filename ?? '').trim() !== '' && String(o.filename ?? '').trim().toLowerCase() === String(f.filename).trim().toLowerCase()
            && o.size === f.size && sameSup(o) && f.doc_date && o.doc_date === f.doc_date && f.total_agorot != null && o.total_agorot === f.total_agorot));
        const o = files().filter(same).sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id))[0];
        const older = (x: Row, y: Row) => x.created_at < y.created_at || (x.created_at === y.created_at && x.id < y.id);
        if (o) {
          if (older(o, f)) {
            f.duplicate_of = o.id;
            if (mailModel.v9900) for (const x of files()) if (x.duplicate_of === f.id && x.business_id === f.business_id) x.duplicate_of = o.id;   // never a chain
          } else { o.duplicate_of = f.id; for (const x of files()) if (x.duplicate_of === o.id && x.business_id === f.business_id) x.duplicate_of = f.id; }
        } else if (mailModel.v9900 && !f.edited_fields.includes('not_possible_duplicate')) {
          // 9900: a POSSIBLE duplicate — the same supplier, the same total (not 0) in the same currency, dates a day apart at most,
          // not kept apart by a person: the newer to review
          const pd = files().filter((x) => possibleOf(f, x)).sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id))[0];
          if (pd) { if (older(pd, f)) { if (!f.review_reason) f.review_reason = 'possible_duplicate'; } else if (!pd.review_reason) pd.review_reason = 'possible_duplicate'; }
        }
      }
      return out();
    }
    case 'mail_invoice_file_edit_as': {
      const r = role(a.p_user, a.p_business);
      if (!r || r === 'read') return refuse;
      const p = a.p_patch;
      if (!p || typeof p !== 'object' || Array.isArray(p) || !Object.keys(p).length) return no('22023', 'mail_edit: nothing to change');
      const f = files().find((x) => x.id === a.p_file && x.business_id === a.p_business);
      if (!f) return refuse;
      const next = { ...f }, e = new Set<string>(f.edited_fields);
      for (const [k, v] of Object.entries(p)) {
        if (k === 'category') { if (v !== null && !catsNow().includes(v as string)) return no('22023', 'mail_edit: category'); next.category = v; e.add(k); }
        else if (k === 'supplier') { if (v !== null && typeof v !== 'string') return no('22023', 'mail_edit: supplier'); next.supplier = clean(v, 120) || null; e.add(k); }
        else if (k === 'doc_date') {
          if (v !== null && !(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= '2000-01-01')) return no('22023', 'mail_edit: doc_date');
          next.doc_date = v; next.month = v ? (v as string).slice(0, 7) : ilMonth(msgs().find((m) => m.id === f.message_id)?.received_at ?? f.created_at); e.add(k);
        } else if (k === 'total_agorot') {
          if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 1e10)) return no('22023', 'mail_edit: total_agorot'); next.total_agorot = v; e.add(k);
        } else if (k === 'currency') { if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v.toUpperCase())) return no('22023', 'mail_edit: currency'); next.currency = v.toUpperCase(); e.add(k); }
        else if (k === 'hidden') { if (typeof v !== 'boolean') return no('22023', 'mail_edit: hidden'); next.hidden = v; }
        else if (k === 'confirm') { if (v !== true) return no('22023', 'mail_edit: confirm'); for (const x of ['category', 'supplier', 'doc_date', 'total_agorot', 'currency', ...(mailModel.v9800 ? ['supplier_tax_id', 'invoice_number', 'doc_type', 'amount_before_vat_agorot', 'vat_agorot'] : [])]) e.add(x); }
        else if (mailModel.v9800 && k === 'supplier_tax_id') { const d = String(v ?? '').replace(/\D/g, ''); if (v !== null && !(typeof v === 'string' && /^[0-9 -]+$/.test(v) && d.length === 9)) return no('22023', 'mail_edit: supplier_tax_id'); next.supplier_tax_id = v === null ? null : d; e.add(k); }
        else if (mailModel.v9800 && k === 'invoice_number') { if (v !== null && typeof v !== 'string') return no('22023', 'mail_edit: invoice_number'); next.invoice_number = clean(v, 40) || null; e.add(k); }
        else if (mailModel.v9800 && k === 'doc_type') { if (v !== null && !DOC_TYPES.includes(v as string)) return no('22023', 'mail_edit: doc_type'); next.doc_type = v; e.add(k); }
        else if (mailModel.v9800 && (k === 'amount_before_vat_agorot' || k === 'vat_agorot')) { if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 1e10)) return no('22023', `mail_edit: ${k}`); next[k] = v; e.add(k); }
        else if (mailModel.v9800 && k === 'duplicate_of') {
          if (v !== null) {
            const o = files().find((x) => x.id === v && x.business_id === a.p_business && !x.duplicate_of && !x.hidden);
            if (!o || v === f.id) return no('22023', 'mail_edit: duplicate_of is a visible original of this business');
            if (files().some((x) => x.duplicate_of === f.id)) return no('22023', 'mail_edit: other files are duplicates of this one');
          }
          const wasDup = next.duplicate_of;
          next.duplicate_of = v;
          if (mailModel.v9900 && next.review_reason === 'possible_duplicate' && v === null && !wasDup) {
            // 9900: "not a duplicate" of a possible duplicate — only the marker (still an original for automatic duplicates)
            next.review_reason = null; e.add('not_possible_duplicate');
          } else {
            if (mailModel.v9900 && next.review_reason === 'possible_duplicate') next.review_reason = null;   // 9900: the person decided
            e.add(k);
          }
        } else if (mailModel.v9800 && k === 'reviewed') {
          if (v !== true) return no('22023', 'mail_edit: reviewed');
          // 9900: "נבדק" remembers — a possible duplicate: not one ('not_possible_duplicate'); an own document: the tax id is the person's
          if (mailModel.v9900 && next.review_reason === 'possible_duplicate') e.add('not_possible_duplicate');
          else if (mailModel.v9900 && next.review_reason === 'own_document') e.add('supplier_tax_id');
          next.review_reason = null;
        }
        else return no('22023', `mail_edit: unknown field ${k}`);
      }
      const wasHidden = f.hidden;
      Object.assign(f, next, { edited_fields: [...e].sort(), edited_by: a.p_user, edited_at: iso() });
      if (mailModel.v9900 && f.hidden && !wasHidden) possibleRecheck(f);   // 9900: a possible duplicate whose only partner it was — not any more
      return ok({ ...f });
    }
    case 'mail_invoice_file_reread_as': {
      const r = role(a.p_user, a.p_business);
      if (!r || r === 'read') return refuse;
      const f = files().find((x) => x.id === a.p_file && x.business_id === a.p_business);
      if (!f) return refuse;
      if (f.ai_status === 'failed' || f.ai_status === 'skipped_quota') Object.assign(f, { ai_status: 'pending', ai_attempts: 0, ai_lease_until: null, ai_error: null });
      return ok({ ...f });
    }
    // ---- 9900: the owner's delete (its sha remembered) and "קריאה מחדש" of every readable file ------------------------------
    case 'mail_invoice_file_delete_as': {
      if (!mailModel.v9900) return no('PGRST202', 'Could not find the function public.mail_invoice_file_delete_as');
      if (role(a.p_user, a.p_business) !== 'owner') return refuse;
      const f = files().find((x) => x.id === a.p_file && x.business_id === a.p_business);
      if (!f) return refuse;
      const del = t(tb, 'mail_invoice_deleted');
      if (!del.some((x) => x.business_id === f.business_id && x.sha256 === f.sha256)) {
        // only what keeps the file out — never its name, supplier or amounts
        del.push({ id: randomUUID(), business_id: f.business_id, sha256: f.sha256, file_id: f.id, deleted_by: a.p_user, deleted_at: iso() });
      }
      if (f.duplicate_of) {
        // a duplicate itself: what points to it points to its original (never promoted, never a chain)
        for (const x of files()) if (x.duplicate_of === f.id && x.business_id === f.business_id) x.duplicate_of = f.duplicate_of;
      } else {
        // its duplicates count again: the oldest (a visible one first) the original, the others point to it
        const d0 = files().filter((x) => x.duplicate_of === f.id).sort((x, y) => Number(x.hidden) - Number(y.hidden) || x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id))[0];
        if (d0) { d0.duplicate_of = null; for (const x of files()) if (x.duplicate_of === f.id) x.duplicate_of = d0.id; }
      }
      for (const l of t(tb, 'mail_invoice_links')) if (l.file_id === f.id && l.business_id === f.business_id) Object.assign(l, { status: 'deleted', file_id: null, processing_until: null });
      const touched = msgs().filter((m) => m.business_id === f.business_id && (m.id === f.message_id || m.duplicate_file_ids.includes(f.id)));
      for (const m of touched) m.duplicate_file_ids = m.duplicate_file_ids.filter((x: string) => x !== f.id);
      files().splice(files().indexOf(f), 1);
      for (const m of touched) count(m);
      possibleRecheck(f);   // its possible-duplicate partners with no other partner left — not flagged any more
      return ok({ id: f.id, storage_path: f.storage_path, deleted: true });
    }
    case 'mail_invoice_files_reread_all_as': {
      if (!mailModel.v9900) return no('PGRST202', 'Could not find the function public.mail_invoice_files_reread_all_as');
      // the OWNER only, once in 24 hours per business (mail_invoice_reread_runs)
      if (role(a.p_user, a.p_business) !== 'owner') return refuse;
      const runs = t(tb, 'mail_invoice_reread_runs'), run = runs.find((x) => x.business_id === a.p_business);
      if (run && Date.parse(run.last_at) > now() - 24 * 3_600_000) {
        return { data: null, error: { code: 'P0001', message: 'mail_reread_recent: once in 24 hours',
          details: new Date(Date.parse(run.last_at) + 24 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z'), hint: null } };
      }
      const ALL = ['category', 'supplier', 'doc_date', 'total_agorot', 'currency', 'supplier_tax_id', 'invoice_number', 'doc_type', 'amount_before_vat_agorot', 'vat_agorot'];
      let n = 0;
      for (const f of files()) {
        if (f.business_id !== a.p_business || f.hidden || f.duplicate_of) continue;
        // read before 9800 (done, no number and no type) or not read; never a file a person confirmed (all ten)
        if (!((f.ai_status === 'done' && !f.invoice_number && !f.doc_type) || ['failed', 'skipped_quota'].includes(f.ai_status))) continue;
        if (ALL.every((k) => f.edited_fields.includes(k))) continue;
        if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(f.content_type) || f.size > 8 * 1024 * 1024) continue;
        Object.assign(f, { ai_status: 'pending', ai_attempts: 0, ai_lease_until: null, ai_error: null }); n++;
      }
      // a call that found nothing to read does not hold the next one for 24 hours
      if (n > 0) { if (run) Object.assign(run, { last_at: iso(), last_by: a.p_user }); else runs.push({ business_id: a.p_business, last_at: iso(), last_by: a.p_user }); }
      return ok(n);
    }
  }
  return no('PGRST202', `Could not find the function public.${fn}`);
}

/** the bucket mail-invoices, kept here with its bytes */
export type Bucket = Map<string, { bytes: Uint8Array; type: string }>;
type Handler = { handle(method: string, href: string, headers: Record<string, string>, body: string | null): { status: number; body?: string; headers?: Record<string, string> } };
/**
 * A service-role client (supabase-js, as the routes use it) on a FakeSupabase: REST / RPC through its handle; the storage of the
 * bucket mail-invoices here (upload — no overwrite, download, remove, a signed link). getUser reads the token's sub.
 */
export function mailServerDb(fake: Handler, bucket: Bucket) {
  const db: any = createClient('http://sb.test', 'service-test-key', {
    auth: { persistSession: false },
    global: {
      fetch: (async (input: any, init: any = {}) => {
        const url = new URL(String(input?.url ?? input)), method = String(init.method ?? 'GET').toUpperCase();
        const headers: Record<string, string> = {};
        new Headers(init.headers ?? {}).forEach((v, k) => { headers[k] = v; });
        const js = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        const obj = /^\/storage\/v1\/object\/(?:(sign)\/)?mail-invoices\/(.+)$/.exec(url.pathname);
        if (obj) {
          const key = decodeURIComponent(obj[2]);
          if (obj[1] === 'sign') return bucket.has(key) ? js(200, { signedURL: `/object/sign/mail-invoices/${obj[2]}?token=t-${randomUUID()}` }) : js(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
          if (method === 'POST' || method === 'PUT') {
            if (bucket.has(key)) return js(400, { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' });
            const raw = init.body;
            const bytes = raw instanceof Uint8Array ? new Uint8Array(raw) : raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw instanceof Blob ? new Uint8Array(await raw.arrayBuffer())
              : typeof raw === 'string' ? new TextEncoder().encode(raw) : raw?.getAll ? new Uint8Array(await (raw.get('') ?? raw.getAll('')[0])?.arrayBuffer?.() ?? []) : new Uint8Array();
            bucket.set(key, { bytes, type: headers['content-type'] ?? '' });
            return js(200, { Key: `mail-invoices/${key}`, Id: randomUUID() });
          }
          if (method === 'GET') {
            const f = bucket.get(key);
            return f ? new Response(new Blob([f.bytes as BlobPart], { type: f.type }), { status: 200, headers: { 'content-type': f.type } }) : js(400, { statusCode: '404', error: 'not_found', message: 'Object not found' });
          }
        }
        if (url.pathname === '/storage/v1/object/mail-invoices' && method === 'DELETE') {
          const gone = (JSON.parse(String(init.body ?? '{}')).prefixes ?? []).filter((p: string) => bucket.delete(p));
          return js(200, gone.map((name: string) => ({ name })));
        }
        const r = fake.handle(method, url.toString(), headers, typeof init.body === 'string' ? init.body : null);
        return new Response(r.status === 204 ? null : r.body ?? '', { status: r.status, headers: r.headers });
      }) as typeof fetch,
    },
  });
  db.auth.getUser = async (token: string) => {
    try { return { data: { user: { id: JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub } }, error: null }; }
    catch { return { data: { user: null }, error: { message: 'bad token' } }; }
  };
  return db;
}
