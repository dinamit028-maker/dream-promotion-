'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Chip } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { cx } from '@/lib/utils';
import { formatIL, israelParts } from '@/lib/il-time';
import { authHeaders } from '@/lib/services/http';
import { useApp } from '@/lib/store';
import { waLink } from '@/features/crm/crm';
import { CLIENT_FILE_CHANGED } from './photos';
import { REQUEST_LABEL, copyMessage, declarationMessage, initialPick, requestState, validOn, type RequestStatus } from './declarations';
import { PhoneAsk } from '@/features/links/PhoneAsk';
import { PHONE_NEEDED, cardPhoneOk } from '@/features/links/factor';
import { ScrubCheckbox, useLedgerOwner } from '@/features/staff-ledger/ScrubChoice';
import { scrubLedgerClient } from '@/features/staff-ledger/ledger-data';

/**
 * Health declarations in the client card (docs/CLIENT FILE ENGINEERING HE.md §5.2, 5.4): a badge at the top ("בתוקף
 * עד…" / "אין הצהרה בתוקף"), "📝 שלח הצהרת בריאות" with the approved declarations by treatment type (those of the
 * customer's open treatment pre-selected), the links sent (sent / opened / signed / expired, with "שלח שוב" and "בטל"),
 * and the signed declarations with "צפה ב-PDF" (the view is written in the log first).
 * Shown only to the owner and the practitioners the owner marked, and only once migration 4100 is in the database.
 */
interface Tpl { id: string; family_id: string; title: string; treatment_type_ids: string[]; version: number; status: string; valid_days: number | null }
interface Req { id: string; template_ids: string[]; status: RequestStatus; sent_at: string; opened_at: string | null; signed_at: string | null; expires_at: string }
interface Decl { id: string; template_id: string; template_version: number; signer_name: string; signed_at: string; valid_until: string | null; marketing_ok: boolean; flags: string[] }
interface Copy { id: string; declaration_id: string; created_at: string; expires_at: string; opened_at: string | null; open_count: number }
interface Data { requests: Req[]; declarations: Decl[]; copies?: Copy[]; templates: Tpl[]; types: { id: string; name: string }[]; openTypes: string[]; business: string; owner?: boolean }

async function api<T>(body: Record<string, unknown>): Promise<{ ok: true; data: T } | { ok: false; code: string; error: string }> {
  try {
    const r = await fetch('/api/client-file/declarations', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    return r.ok ? { ok: true, data: j as T } : { ok: false, code: j?.code ?? 'error', error: j?.message ?? 'משהו השתבש — נסו שוב.' };
  } catch { return { ok: false, code: 'offline', error: 'אין חיבור כרגע.' }; }
}
const ddmmyyyy = (d: string) => d.split('-').reverse().join('/');
/** 2.148: how long after signing the card offers the copy at the top */
const FRESH_MS = 30 * 60_000;

export function ClientDeclarations({ leadId }: { leadId: string }) {
  const addActivity = useApp((s) => s.addActivity);
  const [data, setData] = useState<Data | null>(null);
  const [hidden, setHidden] = useState(false);
  const [picking, setPicking] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; link?: string } | null>(null);
  const [purging, setPurging] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  // 2.159.0: "למחוק גם מהרישומים של הצוות" — asked only once the purge's confirmation is open, shown only to the owner with "סגירת יום" on
  const ledgerOwnerNow = useLedgerOwner(purging);
  const [scrub, setScrub] = useState(false);
  // 2.157.0: the copy link opens only with the last 4 digits of the phone it is sent to — no phone on the card: ask first
  const [askCopy, setAskCopy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<Data>({ action: 'lead', leadId });
    if (!r.ok) { if (['no_access', 'not_ready', 'no_session', 'no_business', 'business_locked'].includes(r.code)) setHidden(true); else setMsg({ text: r.error }); return; }
    setData(r.data);
  }, [leadId]);
  useEffect(() => { setData(null); setHidden(false); setPicking(null); setMsg(null); load(); }, [load]);
  // 2.147: back from the tab where the declaration was signed on the tablet — the card shows it at once
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') void load(); };
    window.addEventListener('focus', again); document.addEventListener('visibilitychange', again);
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again); };
  }, [load]);

  const title = useMemo(() => new Map((data?.templates ?? []).map((t) => [t.id, t])), [data]);
  if (hidden || !data) return null;

  const today = israelParts(Date.now()).date;
  const valid = data.declarations.filter((d) => validOn(d.valid_until, today));
  const best = valid.some((d) => d.valid_until === null) ? null : valid.map((d) => d.valid_until!).sort().at(-1);
  const approved = data.templates.filter((t) => t.status === 'approved');
  // the picker's groups: each treatment type, then the general declarations
  const groups = [
    ...data.types.map((y) => ({ name: y.name, list: approved.filter((t) => t.treatment_type_ids.includes(y.id)) })),
    { name: 'כללית — לכל טיפול', list: approved.filter((t) => !t.treatment_type_ids.length) },
  ].filter((g) => g.list.length);
  const names = (ids: string[]) => ids.map((id) => title.get(id)?.title ?? 'הצהרה').join(' + ');

  /** the link goes out on WhatsApp — the window is opened in the tap itself (phones block one opened after a request) */
  async function send(body: Record<string, unknown>) {
    const phone = useApp.getState().leads.find((l) => l.id === leadId)?.phone ?? '';
    const win = waLink(phone) ? window.open('', '_blank') : null;
    setBusy(true); setMsg(null);
    const r = await api<{ token: string; request: Req; firstName: string; phone: string; business: string }>(body);
    setBusy(false);
    if (!r.ok) { win?.close(); setMsg({ text: r.error }); return; }
    const link = `${window.location.origin}/h/${r.data.token}`;
    const text = declarationMessage(r.data.business, r.data.firstName, link, r.data.request.template_ids.length);
    const url = waLink(r.data.phone, text);
    if (win && url) { win.location.href = url; setMsg({ text: 'נפתח וואטסאפ עם ההודעה והקישור.' }); }
    else { win?.close(); setMsg({ text: 'אין מספר וואטסאפ ללקוח/ה — העתיקו את הקישור ושלחו אותו בעצמכם:', link }); }
    addActivity(leadId, 'whatsapp', `נשלחה הצהרת בריאות: ${names(r.data.request.template_ids)}`);
    setPicking(null);
    await load();
  }
  /** 2.147: the declaration filled here, on the clinic's tablet — the same link and page as the customer's phone, opened
   *  in a new tab (in the tap itself); after signing, the copy goes out from the card ("העתק בוואטסאפ") */
  async function fillHere(ids: string[]) {
    const win = window.open('', '_blank');
    // no window — no link is made (a link nobody opened would show as "sent")
    if (!win) { setMsg({ text: 'הדפדפן חסם את החלון החדש. אפשרו חלונות קופצים לאתר ונסו שוב.' }); return; }
    win.opener = null;   // the declaration's tab cannot reach this one
    setBusy(true); setMsg(null);
    const r = await api<{ token: string; request: Req }>({ action: 'send', leadId, templateIds: ids, here: true });
    setBusy(false);
    if (!r.ok) { win.close(); setMsg({ text: r.error }); await load(); return; }
    win.location.href = `/h/${r.data.token}?here=1`;
    setMsg({ text: 'ההצהרה נפתחה בלשונית חדשה למילוי וחתימה כאן. אחרי החתימה לוחצים "לצוות: סיום וחזרה לתוכנה", וכאן יופיע "📲 שליחת העתק".' });
    addActivity(leadId, 'note', `נפתחה הצהרת בריאות למילוי בקליניקה: ${names(r.data.request.template_ids)}`);
    setPicking(null);
    await load();
  }
  /** 2.147: a personal link to the copy of one signed declaration, on WhatsApp to the customer's number (the window is
   *  opened in the tap itself). 2.157.0: no phone on the card — "לאיזה מספר נשלח הקישור?" first (`sendTo`, the server sets it
   *  as the link's factor); a link the server could not secure is not given */
  async function sendCopy(id: string, sendTo?: string) {
    const card = useApp.getState().leads.find((l) => l.id === leadId)?.phone ?? '';
    // the same rule as the server (cardPhoneOk — 4 digits or more): "אין" or "12" on the card is no phone
    const phone = sendTo || (cardPhoneOk(card) ? card : '');
    if (!phone) { setMsg(null); setAskCopy(id); return; }
    const tried = Boolean(waLink(phone));
    const win = tried ? window.open('', '_blank') : null;
    setBusy(true); setMsg(null);
    const r = await api<{ token: string; phone: string; firstName: string; business: string; title: string }>({ action: 'copy', declarationId: id, ...(sendTo ? { phone: sendTo } : {}) });
    setBusy(false);
    if (!r.ok && r.code === PHONE_NEEDED.code) { win?.close(); setAskCopy(id); return; }
    setAskCopy(null);
    if (!r.ok) { win?.close(); setMsg({ text: r.error }); return; }
    const link = `${window.location.origin}/hc/${r.data.token}`;
    const url = waLink(r.data.phone, copyMessage(r.data.business, r.data.firstName, link));
    if (win && url) {
      win.location.href = url; setMsg({ text: 'נפתח וואטסאפ עם ההעתק ללקוח/ה.' });
      addActivity(leadId, 'whatsapp', `נשלח העתק של הצהרת הבריאות: ${r.data.title}`);   // only when WhatsApp really opened
    } else { win?.close(); setMsg({ text: !url ? 'אין מספר וואטסאפ ללקוח/ה — העתיקו את הקישור ושלחו אותו בעצמכם:' : tried ? 'הדפדפן חסם את החלון — העתיקו את הקישור ושלחו אותו בעצמכם:' : 'העתיקו את הקישור ושלחו אותו בעצמכם:', link }); }
    await load();
  }
  async function cancelCopy(id: string) {
    if (!window.confirm('לבטל את הקישור להעתק? מי שקיבל/ה אותו לא יוכל/תוכל לפתוח אותו.')) return;
    const r = await api({ action: 'copy-cancel', copyId: id });
    if (!r.ok) setMsg({ text: r.error });
    await load();
  }
  async function openPdf(id: string) {
    const win = window.open('', '_blank');
    const r = await api<{ url: string }>({ action: 'open', declarationId: id });
    if (!r.ok || !win) { win?.close(); setMsg({ text: r.ok ? 'הדפדפן חסם את החלון החדש.' : r.error }); return; }
    win.location.href = r.data.url;
  }
  async function cancel(id: string) {
    if (!window.confirm('לבטל את הקישור? הלקוח/ה לא יוכלו לחתום עליו.')) return;
    const r = await api({ action: 'cancel', requestId: id });
    if (!r.ok) setMsg({ text: r.error });
    await load();
  }

  async function purge() {
    const name = useApp.getState().leads.find((l) => l.id === leadId)?.name ?? '';
    setBusy(true);
    // 2.159.0: "delete from everyone" — the name off the staff's end-of-day lines first; a failure stops the purge
    if (ledgerOwnerNow && scrub) {
      const s = await scrubLedgerClient(leadId);
      if (!s.ok) { setBusy(false); setMsg({ text: `${s.error} תיק הלקוח לא נמחק.` }); return; }
    }
    try {
      const r = await fetch('/api/client-file/purge', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) }, body: JSON.stringify({ leadId, confirmName: confirmName }) });
      const j = await r.json().catch(() => null);
      if (!r.ok) { setMsg({ text: j?.message ?? 'המחיקה לא הצליחה — נסו שוב.' }); return; }
      setMsg({ text: `תיק הלקוח של ${name} נמחק: ${j.counts.photos} צילומים, ${j.counts.declarations} הצהרות, ${j.counts.treatments} טיפולים. המחיקה נרשמה ביומן, בלי התוכן. עותק מוצפן נשאר בגיבוי עד 12 חודשים, ואז נמחק.` });
      setConfirmName(''); setPurging(false); setScrub(false);
      window.dispatchEvent(new CustomEvent(CLIENT_FILE_CHANGED, { detail: leadId }));
      const { userId, businessId, hydrate } = useApp.getState();
      if (userId) void hydrate(userId, businessId);   // the timeline note
      await load();
    } catch { setMsg({ text: 'אין חיבור כרגע.' }); } finally { setBusy(false); }
  }

  return (
    <div className="mb-4 rounded-2xl border border-line p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-semibold">📝 הצהרות בריאות</p>
        <span className={cx('rounded-full px-2.5 py-0.5 text-xs font-bold', valid.length ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-700 dark:text-amber-300')}>
          {valid.length ? (best ? `הצהרה בתוקף עד ${ddmmyyyy(best)}` : 'הצהרה בתוקף') : 'אין הצהרה בתוקף'}
        </span>
      </div>

      {picking === null ? (
        <Button size="sm" variant="primary" disabled={!approved.length}
          onClick={() => setPicking(initialPick(approved, data.openTypes))}>
          📝 שלח הצהרת בריאות
        </Button>
      ) : (
        <div className="rounded-xl border border-line p-3">
          <p className="mb-2 text-sm font-semibold">סמנו את ההצהרות לשליחה (אפשר כמה בקישור אחד)</p>
          {groups.map((g) => (
            <div key={g.name} className="mb-2">
              <p className="mb-1 text-xs font-semibold text-muted">{g.name}</p>
              <div className="flex flex-wrap gap-1.5">
                {g.list.map((t) => (
                  <Chip key={t.id} on={picking.includes(t.id)} aria-pressed={picking.includes(t.id)}
                    onClick={() => setPicking(picking.includes(t.id) ? picking.filter((x) => x !== t.id) : [...picking, t.id])}>
                    <span aria-hidden className="me-1">{picking.includes(t.id) ? '☑' : '☐'}</span>{t.title}
                  </Chip>
                ))}
              </div>
            </div>
          ))}
          {!picking.length && <p className="mt-1 text-xs font-semibold text-amber-700 dark:text-amber-300">👆 לחצו על שם ההצהרה כדי לסמן אותה, ואז "שלח בוואטסאפ" — או "מילוי כאן, בטאבלט".</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="primary" disabled={!picking.length || busy} onClick={() => send({ action: 'send', leadId, templateIds: picking })}>
              {busy ? <><Spinner />שולח…</> : 'שלח בוואטסאפ'}
            </Button>
            <Button size="sm" variant="soft" disabled={!picking.length || busy} onClick={() => fillHere(picking)}>📝 מילוי כאן, בטאבלט</Button>
            <Button size="sm" variant="ghost" onClick={() => setPicking(null)}>ביטול</Button>
          </div>
        </div>
      )}
      {!approved.length && <p className="mt-1.5 text-xs text-muted">עוד אין הצהרה מאושרת. בונים ומאשרים אותה במסך "הצהרות בריאות".</p>}
      {msg && (
        <div className="mt-2 text-sm" role="status">
          <p>{msg.text}</p>
          {msg.link && <div className="mt-1 flex gap-2"><code className="min-w-0 flex-1 truncate rounded bg-surface-2 px-2 py-1 text-xs" dir="ltr">{msg.link}</code>
            <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(msg.link!)}>העתקה</Button></div>}
        </div>
      )}

      {(() => {
        // 2.148: back from the tablet — a declaration signed in the last 30 minutes, with no copy yet: the copy is one tap
        // away (WhatsApp opens on the customer's number with the message ready; it is sent from the clinic's WhatsApp)
        // only what was signed HERE, on the tablet: a signed tablet link (it lives 2 hours — a phone's, 7 days), and the
        // declaration signed while it was open
        const tablet = data.requests.filter((r) => r.status === 'signed' && Date.parse(r.expires_at) - Date.parse(r.sent_at) <= 3 * 3_600_000);
        const fresh = data.declarations.filter((d) => Date.now() - Date.parse(d.signed_at) < FRESH_MS
          && tablet.some((r) => Date.parse(r.sent_at) <= Date.parse(d.signed_at) && Date.parse(d.signed_at) <= Date.parse(r.expires_at))
          && !(data.copies ?? []).some((c) => c.declaration_id === d.id));
        if (!fresh.length) return null;
        return (
          <div className="mt-3 rounded-2xl border-2 border-primary/40 bg-primary/5 p-3 text-sm" role="status">
            <p className="font-bold">✓ ההצהרה נחתמה עכשיו</p>
            <p className="mb-2 text-xs text-muted">שולחים ללקוח/ה העתק לוואטסאפ: נפתח וואטסאפ עם ההודעה והקישור — לוחצים "שליחה".</p>
            <div className="flex flex-wrap gap-2">
              {fresh.map((d) => (
                <Button key={d.id} size="sm" variant="primary" disabled={busy} onClick={() => sendCopy(d.id)}>
                  📲 שליחת העתק{fresh.length > 1 ? `: ${title.get(d.template_id)?.title ?? 'הצהרה'}` : ' בוואטסאפ'}
                </Button>
              ))}
            </div>
          </div>
        );
      })()}

      {data.declarations.length > 0 && (
        <ul className="mt-3 grid gap-2">
          {data.declarations.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 basis-56">
                <span className="block font-semibold">{title.get(d.template_id)?.title ?? 'הצהרה'} · גרסה {d.template_version}</span>
                <span className="block text-xs text-muted">
                  נחתמה {formatIL(d.signed_at)} · {d.valid_until ? (validOn(d.valid_until, today) ? `בתוקף עד ${ddmmyyyy(d.valid_until)}` : `פגה ב-${ddmmyyyy(d.valid_until)}`) : 'בלי הגבלת תוקף'}
                  {d.marketing_ok ? ' · הסכים/ה לשימוש בתמונות לפרסום' : ''}
                </span>
                {d.flags?.length > 0 && (
                  <span className="mt-1 block rounded-lg bg-amber-500/15 px-2 py-1 text-xs font-semibold text-amber-800 dark:text-amber-200">
                    ⚠️ לתשומת לב — "כן" בהתווית נגד: {d.flags.join(' · ')}
                  </span>
                )}
              </span>
              <span className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={() => openPdf(d.id)}>צפה ב-PDF</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => sendCopy(d.id)}>📲 העתק בוואטסאפ</Button>
              </span>
              {(data.copies ?? []).filter((c) => c.declaration_id === d.id).slice(0, 3).map((c) => {
                const live = Date.parse(c.expires_at) > Date.now();
                return (
                  <span key={c.id} className="flex w-full flex-wrap items-center gap-2 text-xs text-muted">
                    <span className="min-w-0 flex-1">📲 העתק נשלח {formatIL(c.created_at, { dateStyle: 'short' })} · {c.open_count ? `נפתח ${c.open_count === 1 ? 'פעם אחת' : `${c.open_count} פעמים`}` : 'עוד לא נפתח'} · {live ? `בתוקף עד ${formatIL(c.expires_at, { dateStyle: 'short' })}` : 'לא בתוקף'}</span>
                    {live && <button type="button" className="text-muted hover:text-(--danger)" onClick={() => cancelCopy(c.id)}>בטל קישור</button>}
                  </span>
                );
              })}
            </li>
          ))}
        </ul>
      )}

      {data.requests.filter((r) => r.status !== 'signed').length > 0 && (
        <ul className="mt-3 grid gap-2">
          {data.requests.filter((r) => r.status !== 'signed').slice(0, 5).map((r) => {
            const st = requestState(r);
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-full bg-surface-2 px-2 py-0.5 font-semibold">{REQUEST_LABEL[st]}</span>
                <span className="min-w-0 flex-1 truncate text-muted">{names(r.template_ids)} · נשלח {formatIL(r.sent_at, { dateStyle: 'short' })}</span>
                <button type="button" className="font-semibold text-primary hover:underline" disabled={busy} onClick={() => send({ action: 'resend', requestId: r.id })}>שלח שוב</button>
                {(st === 'sent' || st === 'opened') && <button type="button" className="text-muted hover:text-(--danger)" onClick={() => cancel(r.id)}>בטל</button>}
              </li>
            );
          })}
        </ul>
      )}
      <PhoneAsk open={askCopy !== null} busy={busy} onCancel={() => setAskCopy(null)} onSend={(p) => { if (askCopy) void sendCopy(askCopy, p); }}
        note="אין מספר טלפון בכרטיס הלקוח/ה. ההעתק נפתח רק עם 4 הספרות האחרונות של המספר שאליו נשלח הקישור." />
      {data.owner && (
        <div className="mt-4 border-t border-line pt-3">
          {!purging ? (
            <button type="button" className="text-xs text-(--danger) hover:underline" onClick={() => setPurging(true)}>🗑️ מחיקת תיק הלקוח (לבקשת הלקוח/ה)…</button>
          ) : (
            <div className="rounded-xl bg-red-500/10 p-3 text-sm">
              <p className="mb-2 font-semibold">כל הצילומים, הטיפולים וההצהרות החתומות של הלקוח/ה יימחקו מהמערכת, כולל הקבצים. אי אפשר להחזיר אותם מהמסך.</p>
              <p className="mb-2 text-xs text-ink-2">עותק מוצפן נשאר בגיבוי עד 12 חודשים, ואז נמחק לצמיתות. אף אחד לא רואה אותו במערכת.</p>
              <p className="mb-2 text-xs text-muted">המחיקה נרשמת ביומן (מי ומתי), בלי התוכן. פרטי הקשר וההיסטוריה בכרטיס נשארים.</p>
              <input value={confirmName} onChange={(e) => setConfirmName(e.target.value)} placeholder="הקלידו את שם הלקוח/ה לאישור"
                className="mb-2 w-full rounded-xl border border-line bg-surface px-3 py-2" aria-label="שם הלקוח/ה לאישור המחיקה" />
              {ledgerOwnerNow && <ScrubCheckbox checked={scrub} disabled={busy} onChange={setScrub} />}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" className="bg-red-600 shadow-none" disabled={busy || !confirmName.trim()} onClick={purge}>{busy ? <><Spinner />מוחק…</> : 'מחיקה מהמערכת'}</Button>
                <Button size="sm" variant="ghost" onClick={() => { setPurging(false); setConfirmName(''); setScrub(false); }}>ביטול</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
