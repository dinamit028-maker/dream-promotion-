import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/server/admin';
import { attachToCrm, undoCrmNote, bookingLocation, busyBetween, depositsOpen, hasLength, loadBusiness, rulesOf, upcomingForPhone } from '@/lib/server/booking';
import { appOrigin, sendPaylink } from '@/lib/server/paylinks';
import { isFree, openDays } from '@/features/booking/slots';
import { formatIL } from '@/lib/il-time';
import { phoneDigits } from '@/features/crm/crm';
import { UNAVAILABLE } from '@/lib/server/business';
import { BUSINESS_CAPS, capAllows, MINUTE, PUBLIC_LIMITS, sharedRateLimited, windowLeft } from '@/lib/server/rate-limit';
import { isBot } from '@/lib/server/bot-check';
import { createHash } from 'node:crypto';

export const runtime = 'nodejs';

/**
 * Public booking page API — no login. GET: the business card (name, address, services, open days).
 * POST: book. Every booking is re-validated here (service, time inside the rules, not taken), and
 * the database's no-overlap constraint is the last word if two people book the same second.
 * A service with a deposit (migration 4300), at a business that takes payment links now: the booking's answer carries the
 * deposit's link (the customer's /pay page; also by email when one was given). The deposit is the service's, never the
 * browser's; a link that could not be made leaves the booking as it is (the owner can send one from the appointment).
 * 2.155.0: the address limit is shared by every server instance (sharedRateLimited); a bot (Vercel BotID — only when
 * switched on, BOTID=1 on Vercel) gets a visible 403 "reload the page and try again", nothing written; a phone books at most
 * 5 times a day and a business takes at most 60 bookings an hour from its page (BUSINESS_CAPS, the database's counter —
 * the phone first, so one phone's attempts never use up the business's hour) — over them, nothing is written. A contact that already has this phone is only
 * linked: its stage and card stay as they are (attachToCrm).
 */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const params = await ctx.params;   // Next 15: the route's params arrive as a promise
  const limited = await sharedRateLimited(req, 'book-read', PUBLIC_LIMITS.bookRead, MINUTE);
  if (limited) return limited;
  const b = await loadBusiness(params.slug);
  if (!b) return NextResponse.json({ code: 'not_found' }, { status: 404 });
  if (b === 'locked') return NextResponse.json(UNAVAILABLE, { status: 403 });
  const s = b.settings;
  const deposits = b.services.some((x) => (x.deposit ?? 0) > 0) && await depositsOpen(s.business_id);
  return NextResponse.json({
    title: s.title, address: s.address, phone: s.phone, message: s.message,
    services: b.services.map((x) => ({ id: x.id, name: x.name, minutes: x.minutes, price: x.price, deposit: deposits && (x.deposit ?? 0) > 0 ? x.deposit : null })),
    days: openDays(rulesOf(s)),
  }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const params = await ctx.params;   // Next 15: the route's params arrive as a promise
  const limited = await sharedRateLimited(req, 'book-post', PUBLIC_LIMITS.bookPost, MINUTE);
  if (limited) return limited;
  const b = await loadBusiness(params.slug);
  if (!b) return NextResponse.json({ code: 'not_found', message: 'דף ההזמנות לא זמין' }, { status: 404 });
  if (b === 'locked') return NextResponse.json(UNAVAILABLE, { status: 403 });
  const body = await req.json().catch(() => ({}));
  if (body.website) return NextResponse.json({ ok: true }); // honeypot: bots fill hidden fields
  // 2.155.0: a visible "reload" — a real visitor on a tab opened before the deploy is never told "booked" for nothing
  if (await isBot()) return NextResponse.json({ code: 'reload', message: 'משהו השתבש. רעננו את הדף ונסו שוב.' }, { status: 403 });
  const name = String(body.name ?? '').trim().slice(0, 80);
  const phone = String(body.phone ?? '').trim().slice(0, 30);
  const email = String(body.email ?? '').trim().slice(0, 120);
  const note = String(body.note ?? '').trim().slice(0, 500);
  if (!name || phoneDigits(phone).length < 9) return NextResponse.json({ code: 'bad_input', message: 'נא למלא שם וטלפון תקין' }, { status: 400 });
  // 2.160.0 (migration 9500): a service with no length ("ללא משך") is booked only in the dashboard — the page never offers it
  // (loadBusiness keeps it out of the services); asked for anyway (a page opened before its length was cleared) — said so
  const noLength = () => NextResponse.json({ code: 'no_length', message: 'את השירות הזה קובעים מול העסק. בחרו שירות אחר.' }, { status: 400 });
  if (b.noLength.includes(String(body.serviceId ?? ''))) return noLength();
  const service = b.services.find((x) => x.id === body.serviceId);
  if (!service) return NextResponse.json({ code: 'bad_input', message: 'השירות לא נמצא' }, { status: 400 });
  if (!hasLength(service.minutes)) return noLength();
  const start = new Date(String(body.start ?? ''));
  if (Number.isNaN(+start)) return NextResponse.json({ code: 'bad_input', message: 'זמן לא תקין' }, { status: 400 });
  const end = new Date(+start + service.minutes * 60_000);
  const s = b.settings, userId = s.user_id as string, businessId = s.business_id as string;

  // several locations (2.91): the page books at the main one — its free hours, and the appointment goes there
  const where = await bookingLocation(businessId);
  const busy = await busyBetween(businessId, new Date(+start - 864e5).toISOString(), new Date(+end + 864e5).toISOString(), where);
  if (!isFree(start.toISOString(), service.minutes, rulesOf(s), busy)) {
    return NextResponse.json({ code: 'slot_taken', message: 'השעה הזו כבר לא פנויה. בחרו שעה אחרת.' }, { status: 409 });
  }
  // a little protection: at most 3 upcoming bookings for the same phone at one business (a query on this phone only)
  const tooMany = () => NextResponse.json({ code: 'too_many', message: 'יש כבר כמה תורים עתידיים למספר הזה. לשינוי — פנו לעסק.' }, { status: 429 });
  if (await upcomingForPhone(businessId, phone) >= 3) return tooMany();
  // 2.155.0: one phone in a day, then the whole business in an hour — counted in the database, before anything is written
  const phoneKey = createHash('sha256').update(phoneDigits(phone)).digest('hex').slice(0, 32);   // no phone is stored as is
  if (!(await capAllows(`book-phone:${businessId}:${phoneKey}`, BUSINESS_CAPS.bookingsPerPhoneDay, 86_400))) {
    return NextResponse.json({ code: 'too_many', message: 'נעשו היום כמה ניסיונות לקבוע תור עם המספר הזה. לתור נוסף — פנו ישירות לעסק.' },
      { status: 429, headers: { 'Retry-After': String(windowLeft(86_400)) } });
  }
  if (!(await capAllows(`book-biz:${businessId}`, BUSINESS_CAPS.bookingsPerHour, 3600))) {
    return NextResponse.json({ code: 'busy', message: 'יש כרגע עומס בקביעת תורים אונליין. נסו שוב מאוחר יותר, או פנו ישירות לעסק.' },
      { status: 429, headers: { 'Retry-After': String(windowLeft(3600)) } });
  }

  const whenHe = formatIL(start, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  const crm = await attachToCrm(userId, businessId, { name, phone, email, serviceName: service.name,
    summary: `נקבע תור אונליין: ${service.name} · ${whenHe}${note ? ` · "${note}"` : ''}` });
  const ins = await adminDb().from('appointments').insert({
    user_id: userId, business_id: businessId, service_id: service.id, service_name: service.name, lead_id: crm.id ?? null,
    name, phone, email, note, start_at: start.toISOString(), end_at: end.toISOString(), status: 'booked', source: 'public',
    ...(where ? { location_id: where } : {}),
  }).select('id').single();
  if (ins.error) {
    // 2.160.0: the owner cleared the service's length between the read and the insert (the database refuses it — 9500):
    // the card's "נקבע תור אונליין" line is taken back (the contact stays). Any other failure — as before, nothing undone
    if (ins.error.code === '22023' || /service_no_length/.test(ins.error.message ?? '')) {
      await undoCrmNote(businessId, crm.activityId);
      return NextResponse.json({ code: 'no_length', message: 'את השירות הזה כבר לא קובעים אונליין. בחרו שירות אחר.' }, { status: 409 });
    }
    if (ins.error.code === '23P01') return NextResponse.json({ code: 'slot_taken', message: 'השעה הזו נתפסה הרגע. בחרו שעה אחרת.' }, { status: 409 });
    console.error('[book]', ins.error.message);
    return NextResponse.json({ code: 'error', message: 'לא הצלחנו לקבוע את התור. נסו שוב.' }, { status: 500 });
  }
  let deposit: { amount: number; url: string } | null = null;
  if ((service.deposit ?? 0) > 0 && await depositsOpen(businessId)) {
    const days = Math.min(7, Math.max(1, Math.ceil((+start - Date.now()) / 864e5)));
    const r = await sendPaylink({ businessId, userId: null }, { kind: 'deposit', target: ins.data.id, amount: Number(service.deposit), days, via: email ? 'email' : 'link' }, appOrigin(req))
      .catch((e) => { console.error('[book] deposit', e?.message ?? e); return null; });
    if (r?.ok) deposit = { amount: Number(r.link.amount), url: r.url };
  }
  return NextResponse.json({ ok: true, id: ins.data.id, start: start.toISOString(), end: end.toISOString(), service: service.name, whenHe, title: s.title, address: s.address, deposit });
}
