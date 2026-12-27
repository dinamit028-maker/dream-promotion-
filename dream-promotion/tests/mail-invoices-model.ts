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
export type Answer = { data: any; error: { code: string; message: string } | null };

const CATS = ['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other'];
/** 9700 (2.162.0) on the database: the summary's 10th column (pending_files), no Gmail confirmation counted, estimates = not all five checked */
export const mailModel = { v9700: true };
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

export const MAIL_FUNCTIONS = /^mail_invoice_(role|inbox_lookup|inbox_open_as|inbox_replace_as|inbox_as|gmail_confirm_save|message_register|message_finish|file_by_sha|file_register|files_claim|file_release|file_ai_finish|file_edit_as|file_reread_as|messages_claim|summary_as|bulk_progress)$/;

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
      for (const f of mine.filter((x) => !x.hidden)) {
        const k = `${f.month}|${f.category ?? ''}`;
        const r = fk.get(k) ?? { month: f.month, category: f.category ?? null, files: 0, total_agorot: 0, estimates: 0, foreign_files: 0, ...(mailModel.v9700 ? { pending_files: 0 } : {}) };
        r.files++; if (f.currency === 'ILS') r.total_agorot += f.total_agorot ?? 0; else r.foreign_files++;
        if (mailModel.v9700) {
          if (f.ai_status === 'done' && !['category', 'supplier', 'doc_date', 'total_agorot', 'currency'].every((x) => f.edited_fields.includes(x))) r.estimates++;
          if (f.ai_status === 'pending') r.pending_files++;
        } else if (!f.edited_fields.length) r.estimates++;
        fk.set(k, r);
      }
      const per = new Map<string, { h: number; n: number; fl: number }>();
      const at = (mo: string) => { const x = per.get(mo) ?? { h: 0, n: 0, fl: 0 }; per.set(mo, x); return x; };
      for (const f of mine.filter((x) => x.hidden)) at(f.month).h++;
      for (const m of msgs().filter((x) => x.business_id === a.p_business && !(mailModel.v9700 && x.reason === 'gmail'))) { if (m.status === 'no_file') at(ilMonth(m.received_at)).n++; if (m.status === 'failed') at(ilMonth(m.received_at)).fl++; }
      const months = [...new Set([...[...fk.values()].map((r) => r.month), ...per.keys()])].sort().reverse();
      const out: Row[] = [];
      for (const mo of months) {
        const p = per.get(mo) ?? { h: 0, n: 0, fl: 0 };
        const rows = [...fk.values()].filter((r) => r.month === mo);
        for (const r of rows.length ? rows : [{ month: mo, category: null, files: 0, total_agorot: 0, estimates: 0, foreign_files: 0, ...(mailModel.v9700 ? { pending_files: 0 } : {}) }]) {
          out.push({ ...r, hidden_files: p.h, no_file_messages: p.n, failed_messages: p.fl });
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
      const re = new RegExp(`^${m.business_id}/[0-9]{4}-(0[1-9]|1[0-2])/[0-9a-f-]{36}\\.(pdf|jpg|jpeg|png|webp|heic)$`);
      if (!re.test(String(a.p_storage_path ?? ''))) return no('22023', 'mail_file: the path');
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
      if (f.ai_status !== 'pending') return ok({ id: f.id, changed: false, ai_status: f.ai_status });
      if (a.p_status !== 'done') { Object.assign(f, { ai_status: a.p_status, ai_at: iso(), ai_lease_until: null, ai_error: clean(a.p_error, 200) || null }); return ok({ id: f.id, changed: true, ai_status: a.p_status }); }
      const e: string[] = f.edited_fields;
      const sup = clean(a.p_supplier, 120) || null;
      let d: string | null = a.p_doc_date ?? null;
      if (d && (d < '2000-01-01' || d > ilDay(now() + 366 * 864e5))) d = null;
      const cur = /^[A-Z]{3}$/.test(String(a.p_currency ?? '').trim().toUpperCase()) ? String(a.p_currency).trim().toUpperCase() : null;
      if (!e.includes('supplier')) f.supplier = sup ?? f.supplier;
      if (!e.includes('doc_date') && d) { f.doc_date = d; f.month = d.slice(0, 7); }
      if (!e.includes('total_agorot') && a.p_total_agorot != null && Math.abs(a.p_total_agorot) <= 1e10) f.total_agorot = a.p_total_agorot;
      if (!e.includes('currency')) f.currency = cur ?? f.currency;
      if (!e.includes('category') && CATS.includes(a.p_category)) f.category = a.p_category;
      Object.assign(f, { ai_status: 'done', ai_at: iso(), ai_lease_until: null, ai_error: null });
      return ok({ id: f.id, changed: true, ai_status: 'done' });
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
        if (k === 'category') { if (v !== null && !CATS.includes(v as string)) return no('22023', 'mail_edit: category'); next.category = v; e.add(k); }
        else if (k === 'supplier') { if (v !== null && typeof v !== 'string') return no('22023', 'mail_edit: supplier'); next.supplier = clean(v, 120) || null; e.add(k); }
        else if (k === 'doc_date') {
          if (v !== null && !(typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= '2000-01-01')) return no('22023', 'mail_edit: doc_date');
          next.doc_date = v; next.month = v ? (v as string).slice(0, 7) : ilMonth(msgs().find((m) => m.id === f.message_id)?.received_at ?? f.created_at); e.add(k);
        } else if (k === 'total_agorot') {
          if (v !== null && !(typeof v === 'number' && Number.isInteger(v) && Math.abs(v) <= 1e10)) return no('22023', 'mail_edit: total_agorot'); next.total_agorot = v; e.add(k);
        } else if (k === 'currency') { if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v.toUpperCase())) return no('22023', 'mail_edit: currency'); next.currency = v.toUpperCase(); e.add(k); }
        else if (k === 'hidden') { if (typeof v !== 'boolean') return no('22023', 'mail_edit: hidden'); next.hidden = v; }
        else if (k === 'confirm') { if (v !== true) return no('22023', 'mail_edit: confirm'); for (const x of ['category', 'supplier', 'doc_date', 'total_agorot', 'currency']) e.add(x); }
        else return no('22023', `mail_edit: unknown field ${k}`);
      }
      Object.assign(f, next, { edited_fields: [...e].sort(), edited_by: a.p_user, edited_at: iso() });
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
