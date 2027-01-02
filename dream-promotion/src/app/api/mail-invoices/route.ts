import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { failed } from '@/lib/server/fail';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { ADAPTERS, adapterOfHost } from '@/lib/server/mail-links';
import { BUCKET, FN, aiCanRead, deleteFile, inboxJson, mailCaller, mailEnv, notReady, readInbox, readLinks, readMonth, readSummaries, rereadAll } from '@/lib/server/mail-invoices';
import { isUuid } from '@/features/client-file/photos';
import { MAIL_MIGRATION, MAIL_MIGRATION_9900, editPatch, linkCanApprove, isMonth, readEdit, readFields, toMailFile } from '@/features/mail-invoices/mail-invoices';
import { israelParts } from '@/lib/il-time';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 2.161.0 — "חשבוניות מהמייל" for the screen (migration 20261228009600) — an archive of its own, NOT the money's area: mailCaller
 * (the session's user, the business they work in, readBlockedFor / blockedFor, and the database's mail_invoice_role: owner / write /
 * read — never a cashier, a calendar / agenda member or a member limited to locations). Works for a business without the money's
 * module. ARCHIVE ONLY — nothing here touches an expense, a document, a payment or the books.
 *   GET ?who=1          → { ready, role } (the menu)
 *   GET                 → { ready, configured, inbox, canSetup, canEdit, summaries }
 *   GET ?month=YYYY-MM  → { files, messages, links } (links — 2.163.0: the host and the status, never the address)
 *   POST { action }: inbox.open · inbox.replace (the owner — role owner, access full; the database decides again in the _as
 *        function) · file.edit { id, category, supplier, docDate, total, currency[, fields] } (owner / write — all five + confirm; with fields — only those) · file.hide { id, hidden } ·
 *        file.reread { id } (a money writer; a file not read and not edited) · file.open { id } (a 60-second link to the file) ·
 *        link.retry { id } (2.163.0 — owner / write; a link failed / expired back to the queue, the same row) ·
 *        link.approve { id } (2.165.0, migration 10000 — the OWNER: a link held for 'sender' on a vendor's CONFIRMED host, back to
 *        the queue as that vendor's — the timer downloads it with every check; the address never leaves the server) ·
 *        file.notDuplicate { id } (owner / write — "לא כפילות": duplicate_of null, never marked again) ·
 *        file.reviewed { id } (owner / write — "נבדק": review_reason cleared; an own document then counts in the sums) ·
 *        file.delete { id } (2.164.0, migration 9900 — the OWNER only: the row gone for good, its sha remembered (never kept again),
 *        then its object in the bucket) · files.rereadAll (the OWNER — files read before 9800 or not read, back to the AI; once in 24 hours → 429; → { count })
 */
const W = 'mail-invoices';
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const NOT_READY = { code: 'not_ready', message: MAIL_MIGRATION };
const NOT_OWNER = { code: 'not_owner', message: 'רק בעלי העסק קובעים את כתובת המייל.' };
const NOT_WRITER = { code: 'view_only', message: 'הרשאת צפייה בלבד — אפשר לראות, לא לשנות.' };
const NOT_OWNER_DELETE = { code: 'not_owner', message: 'רק בעלי העסק יכולים למחוק חשבונית.' };
const NOT_OWNER_APPROVE = { code: 'not_owner', message: 'רק בעלי העסק יכולים לאשר הורדה של חשבונית מקישור.' };
const NOT_READY_10300 = { code: 'not_ready', message: 'צריך להריץ את מיגרציה 20270102010300 כדי לשמור קבלה מגוף המייל.' };
const NOT_READY_10000 = { code: 'not_ready', message: 'צריך להריץ את מיגרציה 20261228010000 כדי לאשר הורדה מקישור.' };
const NOT_READY_9900 = { code: 'not_ready', message: MAIL_MIGRATION_9900 };
const NOT_OWNER_REREAD = { code: 'not_owner', message: 'רק בעלי העסק יכולים להפעיל קריאה מחדש של חשבוניות ישנות.' };
/** "אפשר שוב ב-…" — the time the database gave (ISO, UTC) in Israel time; without a readable time — the rule alone */
const rereadAgainAt = (at: unknown) => {
  const rule = 'אפשר להפעיל קריאה מחדש פעם ב-24 שעות.';
  const t = typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(t)) return rule;
  const p = israelParts(t), [, m, d] = p.date.split('-');
  return `${rule} אפשר שוב ב-${Number(d)}.${Number(m)} בשעה ${p.time}.`;
};

const dbRefusal = (e: { code?: string; message?: string } | null | undefined) => {
  if (notReady(e)) return json(404, NOT_READY);
  if (e?.code === '42501') return json(403, { code: 'not_allowed', message: 'אין לך הרשאה לפעולה הזו.' });
  return failed(W, e);
};

export async function GET(req: Request) {
  const limited = rateLimited(req, W, 240, MINUTE);
  if (limited) return limited;
  const c = await mailCaller(req);
  if (!c.ok) return json(c.status, c.body);
  const db = adminDb();
  const role = c.role;
  const q = new URL(req.url).searchParams;
  if (q.get('who') === '1') return json(200, { ready: true, role });
  const month = q.get('month');
  if (month != null) {
    if (!isMonth(month)) return json(400, { code: 'bad_request', message: 'החודש לא תקין.' });
    const r = await readMonth(db, c.businessId, month);
    if (r.error) return dbRefusal(r.error);
    const l = await readLinks(db, c.userId, c.businessId, month);
    if (l.error) return dbRefusal(l.error);
    return json(200, { files: r.files, messages: r.messages, links: l.links });
  }
  const env = mailEnv();
  const inbox = role === 'owner' ? await readInbox(db, c.userId, c.businessId) : { data: null, error: null };
  if (inbox.error) return dbRefusal(inbox.error);
  const s = await readSummaries(db, c.userId, c.businessId);
  if (s.error) return dbRefusal(s.error);
  return json(200, { ready: true, configured: Boolean(env), inbox: inboxJson(inbox.data, env), canSetup: role === 'owner', canEdit: role === 'owner' || role === 'write',
    canDelete: role === 'owner', summaries: s.summaries });
}

export async function POST(req: Request) {
  const limited = rateLimited(req, W, 120, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return json(400, { code: 'bad_request', message: 'בקשה לא תקינה.' }); }
  const action = String(b?.action ?? '');
  // opening a file is reading; everything else writes
  const c = await mailCaller(req, { write: action !== 'file.open' });
  if (!c.ok) return json(c.status, c.body);
  const db = adminDb();
  const base = { p_user: c.userId, p_business: c.businessId };
  const role = c.role;

  if (action === 'inbox.open' || action === 'inbox.replace') {
    if (role !== 'owner') return json(403, NOT_OWNER);
    const env = mailEnv();
    if (!env) return json(409, { code: 'not_configured', message: 'קבלת המיילים עוד לא מחוברת במערכת — אין עדיין כתובת.' });
    const { error } = await db.rpc(action === 'inbox.open' ? FN.inboxOpen : FN.inboxReplace, base);
    if (error) return dbRefusal(error);
    const inbox = await readInbox(db, c.userId, c.businessId);
    if (inbox.error) return dbRefusal(inbox.error);
    return json(200, { inbox: inboxJson(inbox.data, env) });
  }

  if (action === 'files.rereadAll') {
    if (role !== 'owner') return json(403, NOT_OWNER_REREAD);
    const r = await rereadAll(db, c.userId, c.businessId);
    if (r.error) {
      if (notReady(r.error)) return json(404, NOT_READY_9900);
      // once in 24 hours per business (the database decides): detail — when it may run again (ISO, UTC)
      if (r.error.code === 'P0001' && String(r.error.message ?? '').startsWith('mail_reread_recent')) {
        return json(429, { code: 'recent', message: rereadAgainAt(r.error.details ?? r.error.detail) });
      }
      return dbRefusal(r.error);
    }
    if (!r.count) return json(409, { code: 'nothing', message: 'אין כרגע חשבוניות ישנות לקריאה מחדש — כל החשבוניות כבר נקראו אחרי העדכון. אפשר לנסות שוב מאוחר יותר.' });
    return json(200, { count: r.count });
  }

  if (!isUuid(b?.id)) return json(400, { code: 'bad_request', message: 'קובץ לא תקין.' });
  const file = b.id as string;

  if (action === 'file.open') {
    const { data, error } = await db.from('mail_invoice_files').select('storage_path').eq('business_id', c.businessId).eq('id', file).maybeSingle();
    if (error) return dbRefusal(error);
    const path = String((data as any)?.storage_path ?? '');
    if (!path || !path.startsWith(`${c.businessId}/`) || path.includes('..')) return json(404, { code: 'not_found', message: 'הקובץ לא נמצא.' });
    const s = await db.storage.from(BUCKET).createSignedUrl(path, 60);
    if (s.error || !s.data?.signedUrl) return failed(W, s.error);
    return json(200, { url: s.data.signedUrl });
  }

  if (action === 'file.delete') {
    // the owner only (the database's mail_invoice_file_delete_as decides again); the business — the server's, never the request's
    if (role !== 'owner') return json(403, NOT_OWNER_DELETE);
    // a file of this business first (delete_as answers 'not allowed' for one that is not there — here "not found")
    const { data: had, error: readErr } = await db.from('mail_invoice_files').select('id').eq('business_id', c.businessId).eq('id', file).maybeSingle();
    if (readErr) return dbRefusal(readErr);
    if (!had) return json(404, { code: 'not_found', message: 'הקובץ לא נמצא.' });
    const r = await deleteFile(db, c.userId, c.businessId, file);
    if (r.ok) return json(200, { deleted: true, id: r.id });
    // the caller is the owner (above): a refusal of the database here is a file not of this business — "not found", never more
    if (r.problem === 'not_found' || r.problem === 'not_allowed') return json(404, { code: 'not_found', message: 'הקובץ לא נמצא.' });
    if (r.problem === 'not_ready') return json(404, NOT_READY_9900);
    return failed(W, r.error);
  }

  if (role !== 'owner' && role !== 'write') return json(403, NOT_WRITER);

  if (action === 'file.edit' || action === 'file.hide') {
    let patch: Record<string, unknown>;
    if (action === 'file.hide') patch = { hidden: b.hidden === true };
    else {
      const r = readEdit({ category: String(b.category ?? ''), supplier: String(b.supplier ?? ''), docDate: String(b.docDate ?? ''), total: String(b.total ?? ''),
        currency: String(b.currency ?? 'ILS') }, israelParts(Date.now()).date);
      if ('problem' in r) return json(400, { code: 'bad_request', message: r.problem });
      // a file read: the five values as the form shows them, and confirm (checked — the AI never writes over them). A file the form
      // opened "בקריאה…": `fields` — only what the person changed, no confirm (the AI fills the rest, and never blanks over it)
      let fields: ReturnType<typeof readFields> | undefined;
      if (b.fields !== undefined) {
        fields = readFields(b.fields);
        if (!fields) return json(400, { code: 'bad_request', message: 'השדות לא תקינים.' });
        if (!fields.length) return json(400, { code: 'bad_request', message: 'לא שונה דבר.' });
      }
      patch = editPatch(r.edit, fields ?? undefined);
    }
    const { data, error } = await db.rpc(FN.fileEdit, { ...base, p_file: file, p_patch: patch });
    if (error) return dbRefusal(error);
    const row = Array.isArray(data) ? data[0] : data;
    return json(200, { file: row ? toMailFile(row) : null });
  }

  if (action === 'link.retry') {
    const { data, error } = await db.rpc(FN.linkRetry, { ...base, p_link: file });
    if (error) return dbRefusal(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.changed !== true) return json(409, { code: 'not_now', message: 'את הקישור הזה אי אפשר לנסות שוב עכשיו.' });
    return json(200, { link: { id: row.id, status: row.status, reason: row.reason ?? null, attempts: Number(row.attempts ?? 0) } });
  }

  // 2.169.0 — "שמירה כ-PDF": a mail whose receipt is only in its words, back to the timer (it keeps the body as a PDF) — the owner
  if (action === 'message.bodyAgain') {
    if (role !== 'owner') return json(403, { code: 'not_owner', message: 'רק בעלי העסק יכולים לשמור קבלה מגוף המייל.' });
    const { data, error } = await db.rpc(FN.bodyAgain, { ...base, p_message: file });
    if (error) {
      if (notReady(error)) return json(404, NOT_READY_10300);
      if (error.code === 'P0002') return json(404, { code: 'not_found', message: 'המייל לא נמצא.' });
      if (error.code === '22023') return json(409, { code: 'not_now', message: 'את המייל הזה אי אפשר לשמור כ-PDF — הוא כבר טופל.' });
      return dbRefusal(error);
    }
    const row = Array.isArray(data) ? data[0] : data;
    return json(200, { message: { id: row?.id ?? file, status: String(row?.status ?? '') } });
  }

  if (action === 'link.approve') {
    if (role !== 'owner') return json(403, NOT_OWNER_APPROVE);
    // the link of THIS business (the server's); its host — a vendor's CONFIRMED host (the same list the timer checks again)
    const { data: l, error: readErr } = await db.from('mail_invoice_links').select('host, status, reason').eq('business_id', c.businessId).eq('id', file).maybeSingle();
    if (readErr) return dbRefusal(readErr);
    if (!l) return json(404, { code: 'not_found', message: 'הקישור לא נמצא.' });
    const vendor = adapterOfHost(String((l as any).host ?? ''), ADAPTERS);
    if (!linkCanApprove({ status: String((l as any).status ?? ''), reason: (l as any).reason ?? null }) || !vendor?.verified) {
      return json(409, { code: 'not_now', message: 'את הקישור הזה אי אפשר לאשר — הוא לא של ספק מאומת, או שכבר טופל.' });
    }
    const { data, error } = await db.rpc(FN.linkApprove, { ...base, p_link: file, p_vendor: vendor.adapter.id });
    if (error) return notReady(error) ? json(404, NOT_READY_10000) : dbRefusal(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.changed !== true) return json(409, { code: 'not_now', message: 'את הקישור הזה אי אפשר לאשר — הוא כבר טופל.' });
    return json(200, { link: { id: row.id, status: row.status, reason: row.reason ?? null, attempts: Number(row.attempts ?? 0) } });
  }

  if (action === 'file.notDuplicate' || action === 'file.reviewed') {
    const patch = action === 'file.notDuplicate' ? { duplicate_of: null } : { reviewed: true };
    const { data, error } = await db.rpc(FN.fileEdit, { ...base, p_file: file, p_patch: patch });
    if (error) return dbRefusal(error);
    const row = Array.isArray(data) ? data[0] : data;
    return json(200, { file: row ? toMailFile(row) : null });
  }

  if (action === 'file.reread') {
    const { data: f, error: readErr } = await db.from('mail_invoice_files').select('content_type, size').eq('business_id', c.businessId).eq('id', file).maybeSingle();
    if (readErr) return dbRefusal(readErr);
    if (!f) return json(404, { code: 'not_found', message: 'הקובץ לא נמצא.' });
    if (!aiCanRead(String((f as any).content_type), Number((f as any).size))) return json(409, { code: 'not_readable', message: 'את הקובץ הזה הקריאה האוטומטית לא קוראת — אפשר למלא ביד.' });
    const { data, error } = await db.rpc(FN.fileReread, { ...base, p_file: file });
    if (error) return dbRefusal(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.ai_status !== 'pending') return json(409, { code: 'not_now', message: 'הקובץ הזה כבר נקרא או ממתין לקריאה.' });
    return json(200, { file: toMailFile(row) });
  }

  return json(400, { code: 'bad_request', message: 'בקשה לא תקינה.' });
}
