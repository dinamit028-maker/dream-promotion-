import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { businessName, clientFileCaller, isClientFileOwner, notInstalled, NOT_READY, calendarLeads, leadOpenTo } from '@/lib/server/client-file';
import { newToken } from '@/lib/server/declarations';
import { cardPhoneOk, setLinkPhone } from '@/lib/server/link-phone';
import { FACTOR_SET_FAILED, PHONE_NEEDED, sendPhone } from '@/features/links/factor';
import { canApprove, cleanAcks, cleanFields, COPY_LINK_DAYS, declarationGap, firstName, flagged, LIMITS, type Field } from '@/features/client-file/declarations';
import { CLIENT_BUCKET, PHOTO_LINK_SECONDS, isUuid } from '@/features/client-file/photos';

export const runtime = 'nodejs';

/**
 * Health declarations — the business's side (docs/CLIENT FILE ENGINEERING HE.md §5.1, 5.2, 5.4), for the owner and the
 * practitioners the owner marked (clientFileCaller). The database enforces the same rules again (migration 4100).
 *   templates        every template of the business (all versions) + the clinic's treatment types
 *   type-add         a treatment type (free text — the clinic's own list)
 *   template-save    a new draft, a new version (a draft) of an approved template, or a change to a draft
 *   template-approve the owner only, after "הנוסח נבדק ומאושר לשימוש"; the version before it is archived
 *   template-archive the owner only; template-delete: a draft only
 *   lead             a customer's links (never their token) and signed declarations (never a path)
 *   send             a new link for approved templates: the token is returned ONCE (for the WhatsApp message), only its
 *                    hash is kept; resend = the old link cancelled + a new one; cancel
 *   open             a signed declaration's PDF: the view is written in the log first, then a link for 5 minutes
 *   copy             (2.147) a personal link (/hc/<token>) to the copy of one signed declaration, for the customer's
 *                    WhatsApp: the token is returned ONCE, only its hash is kept; with the phone of the card;
 *                    copy-cancel: the link expires now (a copy sent to a wrong number)
 */
const json = (status: number, body: unknown) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const bad = (message: string, code = 'bad_request', status = 400) => json(status, { code, message });
const TEMPLATE_COLUMNS = 'id, family_id, title, treatment_type_ids, version, status, fields, acks, valid_days, source_file_path, created_at, approved_by, approved_at, archived_at';
const REQUEST_COLUMNS = 'id, lead_id, template_ids, template_versions, status, sent_at, opened_at, signed_at, cancelled_at, expires_at';
const DECLARATION_COLUMNS = 'id, lead_id, request_id, template_id, template_version, signer_name, signed_at, valid_until, marketing_ok, pdf_sha256, answers';
const READS = new Set(['templates', 'lead', 'open', 'gaps', 'timeline']);
const OWNER_ONLY = new Set(['template-approve', 'template-archive']);

export async function POST(req: Request) {
  const limited = rateLimited(req, 'client-declarations', 120, MINUTE);
  if (limited) return limited;
  let body: any;
  try { body = await req.json(); } catch { return bad('בקשה לא תקינה.'); }
  const action = String(body?.action ?? '');
  const caller = await clientFileCaller(req, { write: !READS.has(action) });
  if (!caller.ok) return json(caller.status, caller.body);
  const { userId, business } = caller;
  if (OWNER_ONLY.has(action) && !(await isClientFileOwner(userId, business))) {
    return bad('רק בעל/ת העסק מאשר/ת או מעביר/ה לארכיון הצהרה.', 'owner_only', 403);
  }
  const db = adminDb();

  const ownLead = async (id: unknown) => {
    if (!isUuid(id)) return null;
    const { data } = await db.from('leads').select('id, name, phone').eq('id', id).eq('business_id', business).maybeSingle();
    const found = data as { id: string; name: string; phone: string } | null;
    // 2.115: "יומן בלבד" — only a client with an appointment in the calendar
    return found && (await leadOpenTo(caller, found.id)) ? found : null;
  };
  const ownTemplate = async (id: unknown) => {
    if (!isUuid(id)) return null;
    const { data } = await db.from('declaration_templates').select(TEMPLATE_COLUMNS).eq('id', id).eq('business_id', business).maybeSingle();
    return data as any;
  };
  /** a link for these templates (all approved, of this business): the token once, its hash kept */
  const createRequest = async (lead: string, ids: string[], ttlMs = 7 * 86_400_000) => {
    const { data: ts } = await db.from('declaration_templates').select('id, version, status').eq('business_id', business).in('id', ids);
    const rows = (ts ?? []) as { id: string; version: number; status: string }[];
    if (rows.length !== ids.length || rows.some((t) => t.status !== 'approved')) return null;
    const { token, hash } = newToken();
    const { data, error } = await db.from('declaration_requests').insert({
      id: crypto.randomUUID(), business_id: business, lead_id: lead, template_ids: ids, template_versions: ids.map((id) => rows.find((t) => t.id === id)!.version),
      token_hash: hash, status: 'sent', sent_by: userId, expires_at: new Date(Date.now() + ttlMs).toISOString(),
    }).select(REQUEST_COLUMNS).single();
    if (error || !data) return null;
    const { token_hash: _hash, ...request } = data as Record<string, unknown>;   // never back to the browser, even as a hash
    return { request, token };
  };

  try {
    if (action === 'templates') {
      const [t, y] = await Promise.all([
        db.from('declaration_templates').select(TEMPLATE_COLUMNS).eq('business_id', business).order('created_at', { ascending: false }),
        db.from('treatment_types').select('id, name, active, sort').eq('business_id', business).order('sort', { ascending: true }),
      ]);
      if (notInstalled(t.error ?? y.error)) return json(404, NOT_READY);
      return json(200, { templates: t.data ?? [], types: y.data ?? [], owner: await isClientFileOwner(userId, business) });
    }

    if (action === 'type-add') {
      const name = String(body.name ?? '').trim().slice(0, 80);
      if (!name) return bad('תנו שם לסוג הטיפול.');
      const { data: have } = await db.from('treatment_types').select('id, name').eq('business_id', business);
      if (((have ?? []) as { name: string }[]).some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) return bad('סוג הטיפול הזה כבר קיים.', 'exists', 409);
      const { data, error } = await db.from('treatment_types').insert({ business_id: business, name, sort: ((have ?? []) as unknown[]).length })
        .select('id, name, active, sort').single();
      if (error || !data) return bad('סוג הטיפול לא נשמר — נסו שוב.', 'row_failed', 500);
      return json(200, { type: data });
    }

    if (action === 'template-save') {
      const title = String(body.title ?? '').trim().slice(0, LIMITS.title);
      if (!title) return bad('תנו שם להצהרה.');
      const f = cleanFields(body.fields);
      if (!f.ok) return bad(f.error);
      const a = cleanAcks(body.acks);
      if (!a.ok) return bad(a.error);
      const days = body.validDays == null || body.validDays === '' ? null : Number(body.validDays);
      if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= 3650)) return bad('תוקף: מספר ימים בין 1 ל-3650, או בלי הגבלה.');
      const typeIds: string[] = Array.isArray(body.treatmentTypeIds) ? [...new Set(body.treatmentTypeIds.filter(isUuid) as string[])] : [];
      if (typeIds.length) {
        const { data: ys } = await db.from('treatment_types').select('id').eq('business_id', business).in('id', typeIds);
        if (((ys ?? []) as unknown[]).length !== typeIds.length) return bad('סוג טיפול לא מוכר.');
      }
      const content = { title, treatment_type_ids: typeIds, fields: f.fields, acks: a.acks, valid_days: days };

      if (body.id) {   // a change to a draft
        const t = await ownTemplate(body.id);
        if (!t) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
        if (t.status !== 'draft') return bad('הצהרה מאושרת לא נערכת — "עריכה" יוצרת גרסה חדשה.', 'not_draft', 409);
        const { data, error } = await db.from('declaration_templates').update(content).eq('id', t.id).eq('business_id', business).select(TEMPLATE_COLUMNS).maybeSingle();
        if (error || !data) return bad('השמירה לא הצליחה — נסו שוב.', 'save_failed', 500);
        return json(200, { template: data });
      }
      let family: string | null = null, version = 1;
      if (body.familyOf) {   // a new version of an approved (or archived) template
        const base = await ownTemplate(body.familyOf);
        if (!base) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
        family = base.family_id ?? base.id;
        const { data: fam } = await db.from('declaration_templates').select('version, status').eq('business_id', business).eq('family_id', family);
        const list = (fam ?? []) as { version: number; status: string }[];
        if (list.some((x) => x.status === 'draft')) return bad('כבר יש טיוטה של ההצהרה הזו — המשיכו אותה.', 'draft_exists', 409);
        version = Math.max(0, ...list.map((x) => x.version)) + 1;
      }
      const id = crypto.randomUUID();
      const { data, error } = await db.from('declaration_templates').insert({
        id, business_id: business, family_id: family ?? id, version, status: 'draft', created_by: userId, ...content,
      }).select(TEMPLATE_COLUMNS).single();
      if (error || !data) return bad('השמירה לא הצליחה — נסו שוב.', 'save_failed', 500);
      return json(200, { template: data });
    }

    if (action === 'template-approve') {
      if (body.confirmed !== true) return bad('סמנו "הנוסח נבדק ומאושר לשימוש" לפני האישור.');
      const t = await ownTemplate(body.id);
      if (!t) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
      if (t.status !== 'draft') return bad('ההצהרה כבר אושרה.', 'not_draft', 409);
      if (!canApprove(t.fields ?? [], t.acks ?? [])) return bad('הצהרה ריקה לא מאושרת — הוסיפו שאלה או אישור.');
      // the version before it is archived by the database in this same step (b_declaration_templates_check)
      const { data, error } = await db.from('declaration_templates').update({ status: 'approved', approved_by: userId, approved_at: new Date().toISOString() })
        .eq('id', t.id).eq('business_id', business).eq('status', 'draft').select(TEMPLATE_COLUMNS).maybeSingle();
      if (error || !data) return bad('האישור לא נשמר — נסו שוב.', 'approve_failed', 500);
      return json(200, { template: data });
    }

    if (action === 'template-archive') {
      const t = await ownTemplate(body.id);
      if (!t) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
      if (t.status !== 'approved') return bad('רק הצהרה מאושרת עוברת לארכיון.', 'not_approved', 409);
      const { data, error } = await db.from('declaration_templates').update({ status: 'archived', archived_at: new Date().toISOString() })
        .eq('id', t.id).eq('business_id', business).select(TEMPLATE_COLUMNS).maybeSingle();
      if (error || !data) return bad('לא הצלחנו להעביר לארכיון — נסו שוב.', 'archive_failed', 500);
      return json(200, { template: data });
    }

    if (action === 'template-delete') {
      const t = await ownTemplate(body.id);
      if (!t) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
      if (t.status !== 'draft') return bad('הצהרה מאושרת לא נמחקת — אפשר להעביר לארכיון.', 'not_draft', 409);
      const { error } = await db.from('declaration_templates').delete().eq('id', t.id).eq('business_id', business).eq('status', 'draft');
      if (error) return bad('המחיקה לא הצליחה — נסו שוב.', 'delete_failed', 500);
      return json(200, { ok: true });
    }

    if (action === 'lead') {
      const lead = await ownLead(body.leadId);
      if (!lead) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
      const [r, d, t, tr, y] = await Promise.all([
        db.from('declaration_requests').select(REQUEST_COLUMNS).eq('business_id', business).eq('lead_id', lead.id).order('sent_at', { ascending: false }),
        db.from('declarations').select(DECLARATION_COLUMNS).eq('business_id', business).eq('lead_id', lead.id).order('signed_at', { ascending: false }),
        db.from('declaration_templates').select('id, family_id, title, treatment_type_ids, version, status, valid_days, fields').eq('business_id', business),
        db.from('client_treatments').select('id, treatment_type_id, status').eq('business_id', business).eq('lead_id', lead.id),
        db.from('treatment_types').select('id, name, active, sort').eq('business_id', business).order('sort', { ascending: true }),
      ]);
      const err = r.error ?? d.error ?? t.error ?? tr.error ?? y.error;
      if (notInstalled(err)) return json(404, NOT_READY);
      if (err) return bad('לא הצלחנו לטעון את ההצהרות — נסו שוב.', 'load_failed', 500);
      // the types of the customer's open treatments: their declarations are pre-selected when sending
      const openTypes = [...new Set(((tr.data ?? []) as { treatment_type_id: string | null; status: string }[])
        .filter((x) => x.status === 'active' && x.treatment_type_id).map((x) => x.treatment_type_id!))];
      const requests = ((r.data ?? []) as Record<string, unknown>[]).map(({ token_hash: _hash, ...x }) => x);   // never the hash
      // the answers stay on the server: the card gets only the questions marked as contraindications that were answered "כן"
      const fieldsOf = new Map(((t.data ?? []) as { id: string; fields: Field[] }[]).map((x) => [x.id, x.fields ?? []]));
      const declarations = ((d.data ?? []) as Record<string, any>[]).map(({ pdf_path: _p, signature_path: _s, answers, ip: _i, user_agent: _u, ...x }) =>
        ({ ...x, flags: flagged(fieldsOf.get(x.template_id) ?? [], answers ?? {}) }));
      const templates = ((t.data ?? []) as Record<string, unknown>[]).map(({ fields: _f, ...x }) => x);
      // 2.147: the copy links sent to the customer (never the token or its hash) — before migration 8900, none
      const cl = await db.from('declaration_copy_links').select('id, declaration_id, created_at, expires_at, opened_at, open_count')
        .eq('business_id', business).eq('lead_id', lead.id).order('created_at', { ascending: false }).limit(20);
      const copies = cl.error ? [] : ((cl.data ?? []) as Record<string, unknown>[]).map((x) => ({
        id: x.id, declaration_id: x.declaration_id, created_at: x.created_at, expires_at: x.expires_at, opened_at: x.opened_at, open_count: x.open_count ?? 0 }));
      return json(200, { requests, declarations, templates, copies, types: y.data ?? [], openTypes, business: await businessName(business), owner: await isClientFileOwner(userId, business) });
    }

    if (action === 'send') {
      const lead = await ownLead(body.leadId);
      if (!lead) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
      const ids: string[] = Array.isArray(body.templateIds) ? [...new Set(body.templateIds.filter(isUuid) as string[])] : [];
      if (!ids.length || ids.length > 20) return bad('בחרו הצהרה אחת לפחות.');
      // 2.147: filled here, on the clinic's tablet — the link lasts 2 hours (it stays in the tablet's history)
      const made = await createRequest(lead.id, ids, body.here === true ? 2 * 3_600_000 : undefined);
      if (!made) return bad('אפשר לשלוח רק הצהרות מאושרות של העסק.', 'not_approved', 409);
      return json(200, { ...made, firstName: firstName(lead.name), phone: lead.phone, business: await businessName(business) });
    }

    if (action === 'resend' || action === 'cancel') {
      if (!isUuid(body.requestId)) return bad('קישור לא מוכר.');
      const { data: r } = await db.from('declaration_requests').select('id, lead_id, template_ids, status, expires_at').eq('id', body.requestId).eq('business_id', business).maybeSingle();
      const old = r as { id: string; lead_id: string; template_ids: string[]; status: string; expires_at: string } | null;
      if (!old) return bad('הקישור לא נמצא.', 'not_found', 404);
      if (old.status === 'signed') return bad('ההצהרה כבר נחתמה.', 'signed', 409);
      if (old.status === 'sent' || old.status === 'opened') {
        const { error } = await db.from('declaration_requests').update({ status: 'cancelled' }).eq('id', old.id).eq('business_id', business).in('status', ['sent', 'opened']);
        if (error) return bad('לא הצלחנו לבטל את הקישור — נסו שוב.', 'cancel_failed', 500);
      }
      if (action === 'cancel') return json(200, { ok: true });
      const lead = await ownLead(old.lead_id);
      if (!lead) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
      const made = await createRequest(lead.id, old.template_ids);
      if (!made) return bad('אחת ההצהרות עודכנה או הועברה לארכיון מאז — בחרו מחדש ב"שלח הצהרת בריאות".', 'not_approved', 409);
      return json(200, { ...made, firstName: firstName(lead.name), phone: lead.phone, business: await businessName(business) });
    }

    if (action === 'timeline') {
      // §6: one timeline in the card — treatments, sessions, photos (by day), declarations, links and appointments; the
      // card adds its own CRM activities. Titles only: no answers, no paths, no links to pictures.
      const lead = await ownLead(body.leadId);
      if (!lead) return bad('הלקוח לא נמצא בעסק הזה.', 'not_found', 404);
      // sessions with their cancellation (migration 20261010004200); before it, as they were
      const sessionsOf = async () => {
        const full = await db.from('client_sessions').select('id, treatment_id, at, notes, cancelled_at, cancel_reason').eq('business_id', business).eq('lead_id', lead.id);
        if (!full.error || !/cancel/.test(`${full.error.message ?? ''}`)) return full;
        return db.from('client_sessions').select('id, treatment_id, at, notes').eq('business_id', business).eq('lead_id', lead.id);
      };
      const [tr, se, ph, de, rq, tp, ap, pu, pk] = await Promise.all([
        db.from('client_treatments').select('id, title, area, started_at, status, created_at').eq('business_id', business).eq('lead_id', lead.id),
        sessionsOf(),
        db.from('client_photos').select('id, treatment_id, stage, taken_at').eq('business_id', business).eq('lead_id', lead.id),
        db.from('declarations').select('id, template_id, template_version, signed_at, valid_until').eq('business_id', business).eq('lead_id', lead.id),
        db.from('declaration_requests').select('id, template_ids, status, sent_at').eq('business_id', business).eq('lead_id', lead.id),
        db.from('declaration_templates').select('id, title').eq('business_id', business),
        db.from('appointments').select('id, service_name, start_at, status').eq('business_id', business).eq('lead_id', lead.id),
        // which package a session was taken from (2.87) — only its name; nothing when the migration is not in the database
        db.from('client_package_uses').select('session_id, package_id, returned_at').eq('business_id', business).eq('lead_id', lead.id),
        db.from('client_packages').select('id, name').eq('business_id', business).eq('lead_id', lead.id),
      ]);
      const err = tr.error ?? se.error ?? ph.error ?? de.error ?? rq.error ?? tp.error;
      if (notInstalled(err)) return json(404, NOT_READY);
      if (err) return bad('לא הצלחנו לטעון את ההיסטוריה — נסו שוב.', 'load_failed', 500);
      const title = new Map(((tp.data ?? []) as { id: string; title: string }[]).map((x) => [x.id, x.title]));
      const treatments = (tr.data ?? []) as { id: string; title: string; area: string; started_at: string; status: string; created_at: string }[];
      const tname = new Map(treatments.map((t) => [t.id, [t.title || 'טיפול', t.area].filter(Boolean).join(' · ')]));
      type Ev = { at: string; kind: 'treatment' | 'session' | 'photo' | 'declaration' | 'appointment'; title: string; sub?: string; treatmentId?: string | null };
      const events: Ev[] = [];
      for (const t of treatments) events.push({ at: t.created_at, kind: 'treatment', title: `טיפול חדש: ${tname.get(t.id)}`, sub: `מ-${t.started_at}`, treatmentId: t.id });
      const pname = new Map(pk.error ? [] : ((pk.data ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]));
      const taken = new Map<string, string>();   // session → the package it was taken from (a deduction that still counts)
      if (!pu.error) for (const u of (pu.data ?? []) as { session_id: string | null; package_id: string; returned_at: string | null }[]) {
        if (u.session_id && !u.returned_at) taken.set(u.session_id, pname.get(u.package_id) ?? 'חבילה');
      }
      for (const x of (se.data ?? []) as { id: string; treatment_id: string; at: string; notes: string; cancelled_at?: string | null; cancel_reason?: string }[]) {
        const name = tname.get(x.treatment_id) ?? 'טיפול';
        if (x.cancelled_at) {
          events.push({ at: x.at, kind: 'session', title: `סשן בוטל · ${name}`, sub: x.cancel_reason ? x.cancel_reason.slice(0, 140) : undefined, treatmentId: x.treatment_id });
          continue;
        }
        const sub = [x.notes ? x.notes.slice(0, 140) : '', taken.has(x.id) ? `נוכה מהחבילה "${taken.get(x.id)}"` : ''].filter(Boolean).join(' · ');
        events.push({ at: x.at, kind: 'session', title: `סשן · ${name}`, sub: sub || undefined, treatmentId: x.treatment_id });
      }
      // photos: one line per day and treatment ("3 צילומים: לפני ×2, אחרי ×1")
      const days = new Map<string, { at: string; treatmentId: string | null; stages: Record<string, number> }>();
      for (const x of (ph.data ?? []) as { treatment_id: string | null; stage: string; taken_at: string }[]) {
        const key = `${x.taken_at.slice(0, 10)}|${x.treatment_id ?? ''}`;
        const g = days.get(key) ?? { at: x.taken_at, treatmentId: x.treatment_id, stages: {} };
        g.stages[x.stage] = (g.stages[x.stage] ?? 0) + 1;
        if (x.taken_at > g.at) g.at = x.taken_at;
        days.set(key, g);
      }
      const STAGE: Record<string, string> = { before: 'לפני', process: 'תהליך', after: 'אחרי' };
      for (const g of days.values()) {
        const n = Object.values(g.stages).reduce((a, b) => a + b, 0);
        events.push({ at: g.at, kind: 'photo', title: `${n === 1 ? 'צילום' : `${n} צילומים`}${g.treatmentId ? ` · ${tname.get(g.treatmentId) ?? 'טיפול'}` : ''}`,
          sub: Object.entries(g.stages).map(([k, v]) => `${STAGE[k] ?? k} ×${v}`).join(', '), treatmentId: g.treatmentId });
      }
      for (const x of (de.data ?? []) as { template_id: string; template_version: number; signed_at: string; valid_until: string | null }[]) {
        events.push({ at: x.signed_at, kind: 'declaration', title: `הצהרה נחתמה: ${title.get(x.template_id) ?? 'הצהרה'}`, sub: x.valid_until ? `בתוקף עד ${x.valid_until.split('-').reverse().join('/')}` : 'בלי הגבלת תוקף' });
      }
      for (const x of (rq.data ?? []) as { template_ids: string[]; status: string; sent_at: string }[]) {
        events.push({ at: x.sent_at, kind: 'declaration', title: `נשלח קישור להצהרה: ${x.template_ids.map((id) => title.get(id) ?? 'הצהרה').join(' + ')}` });
      }
      const APPT: Record<string, string> = { booked: 'נקבע', confirmed: 'אושר', done: 'הגיע/ה', no_show: 'לא הגיע/ה', cancelled: 'בוטל' };
      if (!ap.error) for (const x of (ap.data ?? []) as { service_name: string; start_at: string; status: string }[]) {
        events.push({ at: x.start_at, kind: 'appointment', title: `תור: ${x.service_name || 'טיפול'}`, sub: APPT[x.status] ?? x.status });
      }
      const dated = events.filter((e) => typeof e.at === 'string' && e.at);   // a row without a time is left out, never breaks the list
      dated.sort((a, b) => b.at.localeCompare(a.at));
      return json(200, { events: dated.slice(0, 500) });
    }

    if (action === 'gaps') {
      // the appointments screen: for each upcoming appointment, is a valid declaration missing? (no answers, no names)
      const list: { id: string; leadId: string; service: string; day: string }[] = (Array.isArray(body.appointments) ? body.appointments : [])
        .filter((a: any) => a && isUuid(a.leadId) && typeof a.id === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(a.day)))
        .slice(0, 300).map((a: any) => ({ id: String(a.id).slice(0, 80), leadId: a.leadId, service: String(a.service ?? '').slice(0, 200), day: a.day }));
      if (!list.length) return json(200, { gaps: {} });
      const open = caller.agenda ? await calendarLeads(business, list.map((a) => a.leadId)) : null;
      const leads = [...new Set(list.map((a) => a.leadId))].filter((l) => !open || open.has(l));
      if (!leads.length) return json(200, { gaps: {} });
      const [d, t, y] = await Promise.all([
        db.from('declarations').select('lead_id, template_id, valid_until').eq('business_id', business).in('lead_id', leads),
        db.from('declaration_templates').select('id, treatment_type_ids').eq('business_id', business),
        db.from('treatment_types').select('id, name').eq('business_id', business),
      ]);
      if (notInstalled(d.error ?? t.error ?? y.error)) return json(404, NOT_READY);
      const typesOf = new Map(((t.data ?? []) as { id: string; treatment_type_ids: string[] }[]).map((x) => [x.id, x.treatment_type_ids ?? []]));
      const byLead = new Map<string, { template_types: string[]; valid_until: string | null }[]>();
      for (const x of (d.data ?? []) as { lead_id: string; template_id: string; valid_until: string | null }[]) {
        byLead.set(x.lead_id, [...(byLead.get(x.lead_id) ?? []), { template_types: typesOf.get(x.template_id) ?? [], valid_until: x.valid_until }]);
      }
      const types = (y.data ?? []) as { id: string; name: string }[];
      const gaps: Record<string, { type: string | null }> = {};
      for (const a of list) {
        if (open && !open.has(a.leadId)) continue;
        const g = declarationGap(a.service, a.day, types, byLead.get(a.leadId) ?? []);
        if (!g.ok) gaps[a.id] = { type: g.type };
      }
      return json(200, { gaps });
    }

    // 2.147: a personal link to the copy of ONE signed declaration, for the customer's WhatsApp — the token once (only its
    // hash is kept, migration 8900), COPY_LINK_DAYS days; the customer's phone comes from the card, never from the browser.
    // 2.157.0 (migration 9200): the phone is the link's second factor. No phone on the card: the staff are asked to which
    // number it is sent (body.phone — 409 phone_needed before anything is made), and that number is set on the link
    // (link_factor_set) right after it is made; if that fails the link is cancelled and not handed out. Never logged.
    if (action === 'copy') {
      if (!isUuid(body.declarationId)) return bad('הצהרה לא מוכרת.');
      const { data: d } = await db.from('declarations').select('id, lead_id, template_id, pdf_path').eq('id', body.declarationId).eq('business_id', business).maybeSingle();
      const row = d as { id: string; lead_id: string; template_id: string; pdf_path: string } | null;
      if (!row || !row.pdf_path.startsWith(`${business}/${row.lead_id}/`)) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
      const lead = await ownLead(row.lead_id);
      if (!lead) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
      const onCard = cardPhoneOk(lead.phone);
      const typed = onCard ? '' : sendPhone(body.phone);
      if (!onCard && !typed) {
        return body.phone ? bad('מספר הטלפון לא תקין.', 'bad_phone') : bad(PHONE_NEEDED.message, PHONE_NEEDED.code, 409);
      }
      const { token, hash } = newToken();
      const now = Date.now();
      const id = crypto.randomUUID();
      const { error } = await db.from('declaration_copy_links').insert({
        id, business_id: business, lead_id: lead.id, declaration_id: row.id, token_hash: hash,
        created_by: userId, open_count: 0, created_at: new Date(now).toISOString(), expires_at: new Date(now + COPY_LINK_DAYS * 86_400_000).toISOString(),
      });
      if (notInstalled(error)) return bad('צריך להריץ את מיגרציה 20261222008900 כדי לשלוח העתק.', 'copy_not_ready', 409);
      if (error) return bad('לא הצלחנו להכין את הקישור להעתק — נסו שוב.', 'copy_failed', 500);
      if (typed && (await setLinkPhone(db, 'hc', hash, typed)) === 'failed') {
        // not handed out: the link stops at once (after created_at, as the check asks)
        await db.from('declaration_copy_links').update({ expires_at: new Date(now + 1).toISOString() }).eq('id', id).eq('business_id', business);
        return bad(FACTOR_SET_FAILED.message, FACTOR_SET_FAILED.code, 500);
      }
      const { data: t } = await db.from('declaration_templates').select('title').eq('id', row.template_id).eq('business_id', business).maybeSingle();
      return json(200, { token, phone: typed || lead.phone, firstName: firstName(lead.name), business: await businessName(business), title: (t as { title: string } | null)?.title ?? 'הצהרת בריאות' });
    }

    // 2.147: a copy link sent by mistake (an old number in the card) stops working at once: it expires now
    if (action === 'copy-cancel') {
      if (!isUuid(body.copyId)) return bad('קישור לא מוכר.');
      const { data: c } = await db.from('declaration_copy_links').select('id, lead_id, created_at, expires_at').eq('id', body.copyId).eq('business_id', business).maybeSingle();
      const row = c as { id: string; lead_id: string; created_at: string; expires_at: string } | null;
      if (!row || !(await ownLead(row.lead_id))) return bad('הקישור לא נמצא.', 'not_found', 404);
      if (Date.parse(row.expires_at) > Date.now()) {
        const { error } = await db.from('declaration_copy_links').update({ expires_at: new Date(Math.max(Date.now(), Date.parse(row.created_at) + 1)).toISOString() })   // after created_at, as the check asks, whatever the server's clock.eq('id', row.id).eq('business_id', business);
        if (error) return bad('לא הצלחנו לבטל את הקישור — נסו שוב.', 'cancel_failed', 500);
      }
      return json(200, { ok: true });
    }

    if (action === 'open') {
      if (!isUuid(body.declarationId)) return bad('הצהרה לא מוכרת.');
      const { data: d } = await db.from('declarations').select('id, lead_id, pdf_path').eq('id', body.declarationId).eq('business_id', business).maybeSingle();
      const row = d as { id: string; lead_id: string; pdf_path: string } | null;
      if (!row || !row.pdf_path.startsWith(`${business}/${row.lead_id}/`) || !(await leadOpenTo(caller, row.lead_id))) return bad('ההצהרה לא נמצאה.', 'not_found', 404);
      const { error: logErr } = await db.rpc('client_file_log_view', { p_user: userId, p_business: business, p_object: 'declaration', p_id: row.id });
      if (logErr) return bad('לא הצלחנו לרשום את הצפייה ביומן, ולכן ההצהרה לא נפתחה. נסו שוב.', 'log_failed', 500);
      const { data } = await db.storage.from(CLIENT_BUCKET).createSignedUrl(row.pdf_path, PHOTO_LINK_SECONDS);
      if (!data?.signedUrl) return bad('לא הצלחנו לפתוח את הקובץ — נסו שוב.', 'sign_failed', 502);
      return json(200, { url: data.signedUrl, expiresIn: PHOTO_LINK_SECONDS });
    }

    return bad('פעולה לא מוכרת.');
  } catch {
    return bad('משהו השתבש — נסו שוב.', 'server_error', 500);
  }
}
