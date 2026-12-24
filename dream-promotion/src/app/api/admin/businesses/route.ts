import { NextResponse } from 'next/server';
import { failed } from '@/lib/server/fail';
import { adminDb } from '@/lib/server/admin';
import { requireAdmin } from '@/lib/server/admin-auth';
import { accessOf, isSuperAdmin, superAdminFlag, type Access } from '@/lib/server/business';
import { likeExact, signedUpUser } from '@/lib/server/admin-users';
import { israelToIso } from '@/lib/il-time';
import { bizView, cleanEmail, emailOk, extendMonth, passwordProblem, todayIL, validSlug, weakPasswordError } from '@/features/admin/business-state';
import { FIRST_OF, type Milestones } from '@/features/admin/milestones';
import { inviteWhatsapp } from '@/features/admin/invite';
import { phoneDigits } from '@/features/crm/crm';
import { createInvite, hashToken as inviteHash, invitesMissing, NO_INVITES } from '@/lib/server/invites';
import { setLinkPhone } from '@/lib/server/link-phone';
import { FACTOR_SET_FAILED, PHONE_NEEDED } from '@/features/links/factor';
import { appOrigin } from '@/lib/server/paylinks';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * The super admin's dashboard of businesses (admin → "עסקים"). Super admin only — an owner can never
 * change status, payment date, lock or members (the database refuses it too, stage 4).
 *  GET   → every business: state, payment, members, assets (+ disconnected), this month's posts / leads / cost, and the
 *          pilot milestones (dates only: opened, onboarded, first customer / appointment / sale / document / expense / quote)
 *  POST  { name, slug, ownerEmail?, paidUntil? } → a new business (+ its owner, who must already have signed up)
 *  PATCH { id, action: 'extend' | 'paid_until' | 'lock' | 'unlock' | 'enter', paidUntil?, reason? }
 *  PATCH { id, action: 'add_member', email, access: 'full' | 'register' | 'calendar' | 'agenda' } — a person who already signed up joins
 *        the business (register = "קופאי/ת": the register only; calendar = "יומן ולידים", 2.109: the appointments calendar and
 *        the leads only; agenda = "יומן בלבד", 2.113: the calendar only) and starts working in it; 'remove_member' { email }
 *  PATCH { id, action: 'create_user', email, password, access } — 2.109: the super admin opens the sign-in for a person who
 *        did not sign up (an email and a password the super admin chose, confirmed at once) and adds them as above. The
 *        password is never stored here, logged or sent back.
 *  PATCH { id, action: 'invite', email, phone?, access } — 2.114 (migration 6500): the person joins as above (a new sign-in with no
 *        password when there is none; an unconfirmed one is confirmed) and gets a link: /join/<token>, 48 hours, once — they choose
 *        their own password there. The answer: the link, and wa.me with the message when a phone was given (sent by a tap).
 *        Also for a member who forgot the password. Never for a super admin's account.
 *  PATCH { id, action: 'set_password', email, password } — 2.109.2: a new password for a member of the business (one the
 *        super admin gave, mistyped or forgotten). Never for a super admin's account. The same rules, never sent back.
 *  PATCH { id, action: 'member_shared_desk', email, on } — 2.148: a calendar member on a shared device (the office's tablet):
 *        every new appointment names who booked it (migration 9000).
 *  PATCH { id, action: 'member_locations', email, locations: string[] | null } — a member works only in these locations of the
 *        business (T12א, migration 4600; null = all of them). The database checks them and logs the change (member.locations).
 */
/** the super admin's id, or a ready refusal */
async function superAdminOnly(req: Request): Promise<string | Response> {
  const r = await requireAdmin(req);
  if (!r.admin) return r.denied ?? NextResponse.json({ code: 'forbidden' }, { status: 403 });
  if (!(await isSuperAdmin(r.admin.id))) return NextResponse.json({ code: 'forbidden', message: 'מנהל-על בלבד' }, { status: 403 });
  return r.admin.id;
}
const bad = (message: string, status = 400) => NextResponse.json({ code: 'bad_request', message }, { status });
const NO_LOCATIONS = 'צריך להריץ את מיגרציה 20261010004600 (סניפים וקופות).';
const NO_ATTENDANCE = 'צריך להריץ את מיגרציה 20261023005800 (נוכחות ועובדים).';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** a sign-in with this exact address that was never confirmed (the sign-in record decides, as in signedUpUser) */
async function unconfirmedUser(db: ReturnType<typeof adminDb>, email: string): Promise<string | null> {
  const { data } = await db.from('profiles').select('id').ilike('email', likeExact(email)).limit(10);
  for (const row of (data ?? []) as { id: string }[]) {
    const { data: found } = await db.auth.admin.getUserById(row.id);
    const u = found?.user;
    if (u && (u.email ?? '').toLowerCase() === email && !(u.email_confirmed_at || u.confirmed_at)) return u.id;
  }
  return null;
}

/** the person joins the business with this access and works in it from now on (a full member is its owner, as before) */
async function joinBusiness(db: ReturnType<typeof adminDb>, id: string, uid: string, access: Access) {
  return (await joinOnly(db, id, uid, access)) ?? NextResponse.json({ ok: true });
}
/** the same, the refusal or null */
async function joinOnly(db: ReturnType<typeof adminDb>, id: string, uid: string, access: Access): Promise<Response | null> {
  const { error } = await db.from('business_members').upsert(
    { business_id: id, user_id: uid, role: access === 'full' ? 'owner' : 'editor', access }, { onConflict: 'business_id,user_id' });
  if (error) return bad(!/access/.test(error.message) ? error.message
    : access === 'agenda' ? 'צריך להריץ את מיגרציה 20261105006400 (יומן בלבד).'
    : access === 'calendar' ? 'צריך להריץ את מיגרציה 20261028006000 (יומן ולידים).' : 'צריך להריץ את מיגרציה 20261004003000 (הרשאות קופה).');
  // 2.148: "a shared device" is only a calendar member's — any other access turns it off (before migration 9000 the column
  // is missing: the error is ignored, nothing to turn off)
  if (access !== 'calendar' && access !== 'agenda') await db.from('business_members').update({ shared_desk: false }).eq('business_id', id).eq('user_id', uid);
  // a new member works in this business from now on (a cashier or a calendar member has nowhere else to work)
  await db.from('profiles').update({ current_business_id: id }).eq('id', uid);
  return null;
}

export async function GET(req: Request) {
  const userId = await superAdminOnly(req);
  if (typeof userId !== 'string') return userId;
  const db = adminDb();
  const monthStart = israelToIso(`${todayIL().slice(0, 7)}-01`, '00:00');
  const [biz, members, mods, assets, posts, leads, costs, me, places] = await Promise.all([
    db.from('businesses').select('id, name, slug, status, paid_until, grace_days, lock_reason, notes, created_at').order('created_at'),
    db.from('business_members').select('*'),
    // 2.107 (migration 5800): what each business bought — before the migration the column is missing (null = everything)
    db.from('businesses').select('id, modules'),
    db.from('social_accounts').select('business_id, provider, display_name, status'),
    db.from('scheduled_posts').select('business_id').in('status', ['done', 'partial']).gte('last_run_at', monthStart),
    db.from('leads').select('business_id').gte('created_at', monthStart),
    db.from('ai_generations').select('business_id, actual_cost_usd, estimated_cost_usd, status').gte('created_at', monthStart).neq('status', 'cancelled'),
    db.from('profiles').select('current_business_id').eq('id', userId).maybeSingle(),
    // the businesses' locations (migration 4600 — before it, none: every business is one place)
    db.from('business_locations').select('id, business_id, name, active, sort, created_at').order('sort').order('created_at'),
  ]);
  if (biz.error) return failed('admin/businesses', biz.error, 'db');
  const ids = [...new Set((members.data ?? []).map((m) => m.user_id))];
  const { data: people } = await db.from('profiles').select('id, email, full_name').in('id', ids.length ? ids : ['00000000-0000-0000-0000-000000000000']);
  const person = new Map((people ?? []).map((p) => [p.id, p]));
  // pilot milestones: the date of the first row of each kind, per business — dates only, nothing else leaves the table
  const bizIds = (biz.data ?? []).map((b) => b.id);
  const brands = (await db.from('brands').select('business_id, onboarded, updated_at').in('business_id', bizIds.length ? bizIds : ['00000000-0000-0000-0000-000000000000'])).data ?? [];
  const firsts = await Promise.all(bizIds.flatMap((id) => Object.entries(FIRST_OF).map(async ([key, f]) => {
    const { data } = await db.from(f.table).select(f.column).eq('business_id', id).order(f.column, { ascending: true }).limit(1).maybeSingle();
    return { id, key, at: data ? String((data as unknown as Record<string, unknown>)[f.column] ?? '') || null : null };
  })));
  const milestonesOf = (b: { id: string; created_at: string }): Milestones => {
    const brand = brands.find((x: any) => x.business_id === b.id) as any;
    const m: Milestones = { created: b.created_at, onboarded: brand?.onboarded ? brand.updated_at ?? null : null };
    for (const f of firsts) if (f.id === b.id) (m as Record<string, string | null>)[f.key] = f.at;
    return m;
  };
  const count = (rows: { business_id: string | null }[] | null, id: string) => (rows ?? []).filter((r) => r.business_id === id).length;

  return NextResponse.json({
    current: me.data?.current_business_id ?? null,
    unassignedAssets: (assets.data ?? []).filter((s) => !s.business_id).length,
    businesses: (biz.data ?? []).map((b) => {
      const mine = (assets.data ?? []).filter((s) => s.business_id === b.id);
      const cost = (costs.data ?? []).filter((c) => c.business_id === b.id)
        .reduce((sum, c) => sum + Number(c.actual_cost_usd ?? c.estimated_cost_usd ?? 0), 0);
      return {
        id: b.id, name: b.name, slug: b.slug, status: b.status, paidUntil: b.paid_until, graceDays: b.grace_days,
        lockReason: b.lock_reason, ...bizView(b),
        modules: mods.error ? null : ((mods.data ?? []).find((x: any) => x.id === b.id) as any)?.modules ?? null,
        members: (members.data ?? []).filter((m) => m.business_id === b.id)
          .map((m: any) => ({ role: m.role, access: accessOf(m.access), attendanceRole: m.attendance_role ?? null,
            email: person.get(m.user_id)?.email ?? '', name: person.get(m.user_id)?.full_name ?? '',
            locations: Array.isArray(m.locations) ? m.locations.map(String) : null,
            // 2.148 (migration 9000): a shared device — before the migration, undefined
            sharedDesk: typeof m.shared_desk === 'boolean' ? m.shared_desk : undefined })),
        // the main location first (its id is the business's)
        locations: (places.error ? [] : places.data ?? []).filter((l: any) => l.business_id === b.id)
          .sort((x: any, y: any) => Number(y.id === b.id) - Number(x.id === b.id))
          .map((l: any) => ({ id: l.id, name: l.name, active: l.active !== false })),
        assets: mine.length,
        missing: mine.filter((s) => s.status === 'missing').map((s) => `${s.provider} · ${s.display_name ?? ''}`),
        month: { posts: count(posts.data, b.id), leads: count(leads.data, b.id), costUsd: Math.round(cost * 100) / 100 },
        milestones: milestonesOf(b),
      };
    }),
  });
}

export async function POST(req: Request) {
  const userId = await superAdminOnly(req);
  if (typeof userId !== 'string') return userId;
  const body = await req.json().catch(() => ({}));
  const name = String(body.name ?? '').trim().slice(0, 80);
  const slug = String(body.slug ?? '').trim().toLowerCase();
  const paidUntil = body.paidUntil ? String(body.paidUntil) : null;
  const ownerEmail = cleanEmail(body.ownerEmail);
  if (!name) return bad('נא לכתוב שם לעסק');
  if (!validSlug(slug)) return bad('מזהה באנגלית: אותיות קטנות, ספרות ומקפים (לפחות 2 תווים)');
  if (paidUntil && !DATE.test(paidUntil)) return bad('תאריך לא תקין');
  const db = adminDb();

  let ownerId: string | null = null;
  if (ownerEmail) {
    ownerId = await signedUpUser(db, ownerEmail);
    if (!ownerId) return bad(`המשתמש ${ownerEmail} עוד לא נרשם לאפליקציה (או שלא אישר את כתובת המייל). אפשר ליצור את העסק בלי בעלים ולהוסיף אחר כך.`);
  }
  const { data: b, error } = await db.from('businesses').insert({ name, slug, paid_until: paidUntil }).select('id').single();
  if (error) return bad(/duplicate|unique/i.test(error.message) ? 'המזהה כבר תפוס — בחרו אחר' : error.message);
  if (ownerId) {
    const m = await db.from('business_members').insert({ business_id: b.id, user_id: ownerId, role: 'owner' });
    if (m.error) return bad(`העסק נוצר, אבל הבעלים לא נוסף: ${m.error.message}`);
  }
  return NextResponse.json({ ok: true, id: b.id });
}

export async function PATCH(req: Request) {
  const userId = await superAdminOnly(req);
  if (typeof userId !== 'string') return userId;
  const body = await req.json().catch(() => ({}));
  const id = String(body.id ?? '');
  const db = adminDb();
  const { data: b } = await db.from('businesses').select('id, status, paid_until').eq('id', id).maybeSingle();
  if (!b) return NextResponse.json({ code: 'not_found', message: 'העסק לא נמצא' }, { status: 404 });

  let patch: Record<string, unknown>;
  switch (body.action) {
    case 'extend': {
      const next = extendMonth(b.paid_until);
      if (!next) return bad('לעסק הזה אין תאריך תפוגה — אין מה להאריך');
      patch = { paid_until: next };
      break;
    }
    case 'paid_until': {
      const d = body.paidUntil ? String(body.paidUntil) : null; // empty = no limit
      if (d && !DATE.test(d)) return bad('תאריך לא תקין');
      patch = { paid_until: d };
      break;
    }
    case 'lock': patch = { status: 'locked', lock_reason: String(body.reason ?? '').slice(0, 200) }; break;
    case 'unlock': patch = { status: 'active', lock_reason: '' }; break;
    case 'enter': {
      // the super admin works inside this business from now on (new rows are filed under it)
      const { error } = await db.from('profiles').update({ current_business_id: id }).eq('id', userId);
      return error ? bad(error.message) : NextResponse.json({ ok: true });
    }
    case 'add_member': {
      const email = cleanEmail(body.email);
      if (!email) return bad('נא לכתוב מייל');
      const uid = await signedUpUser(db, email);
      if (!uid) return bad(`${email} עוד לא נרשם/ה לאפליקציה (או שלא אישר/ה את כתובת המייל). אחרי ההרשמה אפשר להוסיף.`);
      return joinBusiness(db, id, uid, accessOf(body.access));
    }
    case 'create_user': {
      const email = cleanEmail(body.email);
      const password = typeof body.password === 'string' ? body.password : '';
      if (!emailOk(email)) return bad('נא לכתוב מייל תקין');
      const weak = passwordProblem(password);
      if (weak) return bad(weak);
      if (await signedUpUser(db, email)) return bad(`${email} כבר רשום/ה — מוסיפים בלי "חשבון חדש".`);
      // 2.112.3: one who signed up and never confirmed the address — the super admin's password and the confirmation make it
      // theirs (whatever was typed at the sign-up stops working); never a second sign-in for the same address
      const pending = await unconfirmedUser(db, email);
      if (pending) {
        const { error } = await db.auth.admin.updateUserById(pending, { password, email_confirm: true });
        if (error) return bad(weakPasswordError(error.message) ?? 'לא הצלחנו לשמור את הסיסמה. נסו שוב.');
        return joinBusiness(db, id, pending, accessOf(body.access));
      }
      const { data: made, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
      const uid = made?.user?.id;
      if (error || !uid) {
        const m = error?.message ?? '';
        return bad(/invalid format|validate email/i.test(m) ? 'כתובת המייל לא תקינה — בדקו שאין בה רווח או תו מיותר.'
          : weakPasswordError(m) ? weakPasswordError(m)!
          : /already|registered|exists/i.test(m) ? `${email} כבר רשום/ה — מוסיפים בלי "חשבון חדש".` : 'לא הצלחנו ליצור את המשתמש. נסו שוב.');
      }
      // the profile row comes from the sign-up trigger; it is written here too, in case the trigger is late
      await db.from('profiles').upsert({ id: uid, email }, { onConflict: 'id' });
      return joinBusiness(db, id, uid, accessOf(body.access));
    }
    case 'invite': {
      const email = cleanEmail(body.email);
      if (!emailOk(email)) return bad('נא לכתוב מייל תקין');
      const rawPhone = String(body.phone ?? '').trim();
      const phone = rawPhone ? phoneDigits(rawPhone) : '';
      // 2.157.0 (migration 9200): the invite opens only with the last 4 digits of the phone it is sent to — so never without one
      // (the screen asks "לאיזה מספר נשלח הקישור?"); the number is set on the link right after it is made. Never logged.
      if (!rawPhone) return NextResponse.json(PHONE_NEEDED, { status: 409 });
      if (!/^[1-9]\d{8,14}$/.test(phone)) return bad('מספר הטלפון לא תקין.');
      const access = accessOf(body.access);
      // the sign-in: theirs if confirmed; one never confirmed — confirmed now (whatever was typed at the sign-up stays theirs
      // until they choose a password); none — a new one with no password (only the link signs it in)
      let uid = await signedUpUser(db, email);
      if (!uid) {
        const pending = await unconfirmedUser(db, email);
        if (pending) {
          const { error } = await db.auth.admin.updateUserById(pending, { email_confirm: true });
          if (error) return bad('לא הצלחנו לאשר את החשבון. נסו שוב.');
          uid = pending;
        } else {
          const { data: made, error } = await db.auth.admin.createUser({ email, email_confirm: true });
          if (error || !made?.user?.id) {
            const m = error?.message ?? '';
            return bad(/invalid format|validate email/i.test(m) ? 'כתובת המייל לא תקינה — בדקו שאין בה רווח או תו מיותר.' : 'לא הצלחנו ליצור את המשתמש. נסו שוב.');
          }
          uid = made.user.id;
          await db.from('profiles').upsert({ id: uid, email }, { onConflict: 'id' });
        }
      }
      if (await superAdminFlag(uid)) return bad('מנהל-על לא מזמינים מכאן.');   // the account, not a session (2.156.0)
      const refused = await joinOnly(db, id, uid, access);
      if (refused) return refused;
      const made = await createInvite(db, { business: id, user: uid, access, phone: phone || null, by: userId });
      if ('error' in made) return bad(invitesMissing(made.error) ? NO_INVITES : 'לא הצלחנו ליצור את הקישור. נסו שוב.', invitesMissing(made.error) ? 409 : 500);
      if ((await setLinkPhone(db, 'join', inviteHash(made.token), phone)) === 'failed') {
        // not handed out: the link stops at once
        await db.from('member_invites').update({ revoked_at: new Date().toISOString() }).eq('token_hash', inviteHash(made.token)).is('used_at', null);
        return NextResponse.json(FACTOR_SET_FAILED, { status: 500 });
      }
      const { data: biz } = await db.from('businesses').select('name').eq('id', id).maybeSingle();
      const link = `${appOrigin(req)}/join/${made.token}`;
      return NextResponse.json({ ok: true, email, link, expiresAt: made.expiresAt,
        whatsapp: phone ? inviteWhatsapp(phone, (biz as { name?: string } | null)?.name ?? '', access, link) : '' });
    }
    case 'set_password': {
      const email = cleanEmail(body.email);
      const password = typeof body.password === 'string' ? body.password : '';
      const weak = passwordProblem(password);
      if (weak) return bad(weak);
      const uid = await signedUpUser(db, email);
      if (!uid) return bad('המשתמש לא נמצא');
      const { data: m } = await db.from('business_members').select('user_id').eq('business_id', id).eq('user_id', uid).maybeSingle();
      if (!m) return bad(`${email} לא חבר/ה בעסק הזה.`);
      if (await superAdminFlag(uid)) return bad('סיסמה של מנהל-על לא משנים מכאן.');
      const { error } = await db.auth.admin.updateUserById(uid, { password });
      return error ? bad(weakPasswordError(error.message) ?? 'לא הצלחנו לשמור את הסיסמה. נסו שוב.') : NextResponse.json({ ok: true });
    }
    case 'remove_member': {
      const email = cleanEmail(body.email);
      const uid = await signedUpUser(db, email);
      if (!uid) return bad('המשתמש לא נמצא');
      const p = { id: uid };
      const { error } = await db.from('business_members').delete().eq('business_id', id).eq('user_id', p.id);
      if (error) return bad(error.message);
      await db.from('profiles').update({ current_business_id: null }).eq('id', p.id).eq('current_business_id', id);
      return NextResponse.json({ ok: true });
    }
    // 2.107: what the business bought — Dream, attendance, or both (at least one)
    case 'modules': {
      const list = Array.isArray(body.modules) ? [...new Set(body.modules.map(String))] as string[] : [];
      if (!list.length || list.some((x) => x !== 'dream' && x !== 'attendance')) return bad('בוחרים לפחות מודול אחד: Dream או נוכחות ועובדים.');
      const { error } = await db.from('businesses').update({ modules: list }).eq('id', id);
      return error ? bad(/modules/.test(error.message) ? NO_ATTENDANCE : error.message) : NextResponse.json({ ok: true, modules: list });
    }
    // 2.107: a person's part in attendance — by the role (empty), or the attendance admin / an approver / payroll (the accountant)
    case 'member_attendance_role': {
      const email = cleanEmail(body.email);
      const r = body.role == null || body.role === '' ? null : String(body.role);
      if (r && !['admin', 'approver', 'payroll'].includes(r)) return bad('תפקיד לא מוכר');
      const uid = await signedUpUser(db, email);
      if (!uid) return bad('המשתמש לא נמצא');
      const { data: m, error } = await db.from('business_members').update({ attendance_role: r }).eq('business_id', id).eq('user_id', uid).select('user_id').maybeSingle();
      if (error) return bad(/attendance_role/.test(error.message) ? NO_ATTENDANCE : error.message);
      if (!m) return bad(`${email} לא חבר/ה בעסק הזה.`);
      return NextResponse.json({ ok: true });
    }
    case 'member_locations': {
      const email = cleanEmail(body.email);
      const uid = await signedUpUser(db, email);
      if (!uid) return bad('המשתמש לא נמצא');
      // null = every location; else at least one, each of this business
      const list = body.locations == null ? null : Array.isArray(body.locations) ? [...new Set(body.locations.map(String))] as string[] : undefined;
      if (list === undefined || (list && !list.length)) return bad('בוחרים לפחות סניף אחד, או "כל הסניפים".');
      if (list) {
        const { data: ls, error: le } = await db.from('business_locations').select('id').eq('business_id', id).in('id', list);
        if (le) return bad(NO_LOCATIONS);
        if ((ls ?? []).length !== list.length) return bad('אחד הסניפים לא שייך לעסק הזה.');
      }
      const { data: m, error } = await db.from('business_members').update({ locations: list }).eq('business_id', id).eq('user_id', uid).select('user_id').maybeSingle();
      if (error) return bad(/locations/.test(error.message) ? NO_LOCATIONS : error.message);
      if (!m) return bad(`${email} לא חבר/ה בעסק הזה.`);
      return NextResponse.json({ ok: true });
    }
    // 2.148: a shared device (the office's tablet) — every new appointment from it names who booked it. Only a calendar
    // member ("יומן בלבד" / "יומן ולידים"), never an owner: a person's own account always says who they are
    case 'member_shared_desk': {
      const email = cleanEmail(body.email);
      if (typeof body.on !== 'boolean') return bad('ערך לא תקין');
      const uid = await signedUpUser(db, email);
      if (!uid) return bad('המשתמש לא נמצא');
      const { data: cur } = await db.from('business_members').select('access').eq('business_id', id).eq('user_id', uid).maybeSingle();
      if (!cur) return bad(`${email} לא חבר/ה בעסק הזה.`);
      if (body.on && !['calendar', 'agenda'].includes(String((cur as { access?: string }).access))) return bad('מכשיר משותף — רק למשתמש "יומן בלבד" או "יומן ולידים".');
      let q = db.from('business_members').update({ shared_desk: body.on }).eq('business_id', id).eq('user_id', uid);
      if (body.on) q = q.in('access', ['calendar', 'agenda']);   // the access read above may have changed since
      const { error } = await q;
      if (error) return bad(/shared_desk/.test(error.message) ? 'צריך להריץ את מיגרציה 20261222009000 (מכשיר משותף) קודם.' : error.message);
      return NextResponse.json({ ok: true });
    }
    default: return bad('פעולה לא מוכרת');
  }
  const { error } = await db.from('businesses').update(patch).eq('id', id);
  if (error) return bad(error.message);
  return NextResponse.json({ ok: true, ...patch });
}
