import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { financeCaller } from '@/lib/server/finance';
import { failed } from '@/lib/server/fail';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { BUCKET, FN, inboxJson, mailEnv, notReady, readInbox, readMonth, readSummaries, roleOf } from '@/lib/server/mail-invoices';
import { isUuid } from '@/features/client-file/photos';
import { MAIL_MIGRATION, editPatch, isMonth, readEdit, toMailFile } from '@/features/finance/mail-invoices';
import { israelParts } from '@/lib/il-time';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * 2.161.0 — "חשבוניות מהמייל" for the screen (migration 20261228009600). financeCaller: a member who sees money (never a cashier,
 * a calendar / agenda member), the business of the server; a viewer reads only. ARCHIVE ONLY — nothing here touches an expense, a
 * document, a payment or the books.
 *   GET                 → { ready, configured, inbox, canSetup, canEdit, summaries }
 *   GET ?month=YYYY-MM  → { files, messages }
 *   POST { action }: inbox.open · inbox.replace (the owner — role owner, access full; the database decides again in the _as
 *        function) · file.edit { id, category, supplier, docDate, total, currency, hidden } (a money writer — mail_invoice_file_edit_as) ·
 *        file.reread { id } (a money writer; a file not read and not edited) · file.open { id } (a 60-second link to the file)
 */
const W = 'mail-invoices';
const json = (status: number, body: unknown) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const NOT_READY = { code: 'not_ready', message: MAIL_MIGRATION };
const NOT_OWNER = { code: 'not_owner', message: 'רק בעלי העסק קובעים את כתובת המייל.' };
const NOT_WRITER = { code: 'view_only', message: 'הרשאת צפייה בלבד — אפשר לראות, לא לשנות.' };
const NO_ACCESS = { code: 'no_access', message: 'אין לך גישה לחשבוניות מהמייל של העסק הזה.' };

const dbRefusal = (e: { code?: string; message?: string } | null | undefined) => {
  if (notReady(e)) return json(404, NOT_READY);
  if (e?.code === '42501') return json(403, { code: 'not_allowed', message: 'אין לך הרשאה לפעולה הזו.' });
  return failed(W, e);
};

export async function GET(req: Request) {
  const limited = rateLimited(req, W, 240, MINUTE);
  if (limited) return limited;
  const c = await financeCaller(req);
  if (!c.ok) return json(c.status, c.body);
  const db = adminDb();
  // the database's word on who (a member limited to locations, an inactive business — nothing)
  const { role, error: roleErr } = await roleOf(db, c.userId, c.businessId);
  if (roleErr) return dbRefusal(roleErr);
  if (!role) return json(403, NO_ACCESS);
  const month = new URL(req.url).searchParams.get('month');
  if (month != null) {
    if (!isMonth(month)) return json(400, { code: 'bad_request', message: 'החודש לא תקין.' });
    const r = await readMonth(db, c.businessId, month);
    if (r.error) return dbRefusal(r.error);
    return json(200, { files: r.files, messages: r.messages });
  }
  const env = mailEnv();
  const inbox = role === 'owner' ? await readInbox(db, c.userId, c.businessId) : { data: null, error: null };
  if (inbox.error) return dbRefusal(inbox.error);
  const s = await readSummaries(db, c.businessId);
  if (s.error) return dbRefusal(s.error);
  return json(200, { ready: true, configured: Boolean(env), inbox: inboxJson(inbox.data, env), canSetup: role === 'owner', canEdit: role === 'owner' || role === 'write',
    summaries: s.summaries });
}

export async function POST(req: Request) {
  const limited = rateLimited(req, W, 120, MINUTE);
  if (limited) return limited;
  let b: any;
  try { b = await req.json(); } catch { return json(400, { code: 'bad_request', message: 'בקשה לא תקינה.' }); }
  const action = String(b?.action ?? '');
  // opening a file is reading; everything else writes
  const c = await financeCaller(req, { write: action !== 'file.open' });
  if (!c.ok) return json(c.status, c.body);
  const db = adminDb();
  const base = { p_user: c.userId, p_business: c.businessId };
  const { role, error: roleErr } = await roleOf(db, c.userId, c.businessId);
  if (roleErr) return dbRefusal(roleErr);
  if (!role) return json(403, NO_ACCESS);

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

  if (role !== 'owner' && role !== 'write') return json(403, NOT_WRITER);

  if (action === 'file.edit' || action === 'file.hide') {
    let patch: Record<string, unknown>;
    if (action === 'file.hide') patch = { hidden: b.hidden === true };
    else {
      const r = readEdit({ category: String(b.category ?? ''), supplier: String(b.supplier ?? ''), docDate: String(b.docDate ?? ''), total: String(b.total ?? ''),
        currency: String(b.currency ?? 'ILS') }, israelParts(Date.now()).date);
      if ('problem' in r) return json(400, { code: 'bad_request', message: r.problem });
      const { data: before, error: readErr } = await db.from('mail_invoice_files').select('category, supplier, doc_date, total_agorot, currency, ai_status, edited_fields')
        .eq('business_id', c.businessId).eq('id', file).maybeSingle();
      if (readErr) return dbRefusal(readErr);
      if (!before) return json(404, { code: 'not_found', message: 'הקובץ לא נמצא.' });
      patch = editPatch(toMailFile({ ...before, id: file }), r.edit);
    }
    const { data, error } = await db.rpc(FN.fileEdit, { ...base, p_file: file, p_patch: patch });
    if (error) return dbRefusal(error);
    const row = Array.isArray(data) ? data[0] : data;
    return json(200, { file: row ? toMailFile(row) : null });
  }

  if (action === 'file.reread') {
    const { data, error } = await db.rpc(FN.fileReread, { ...base, p_file: file });
    if (error) return dbRefusal(error);
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.ai_status !== 'pending') return json(409, { code: 'not_now', message: 'הקובץ הזה כבר נקרא או ממתין לקריאה.' });
    return json(200, { file: toMailFile(row) });
  }

  return json(400, { code: 'bad_request', message: 'בקשה לא תקינה.' });
}
