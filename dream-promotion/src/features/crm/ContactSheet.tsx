'use client';
import { useEffect, useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { calendarAccess } from '@/components/shell/limited-access';
import { AIService } from '@/lib/services';
import { Button, Chip, Field, Input, Textarea } from '@/components/ui/primitives';
import { CloseButton, Modal, Spinner } from '@/components/ui/feedback';
import { cx } from '@/lib/utils';
import { formatIL, israelParts, israelToIso } from '@/lib/il-time';
import type { Lead, LeadActivityKind, LeadStatus } from '@/types';
import { ACTIVITY_HE, STAGES, followupState, parseTags, stageOf, telLink, waLink } from './crm';
import { channelOfSource } from './meta-inbox';
import { authHeaders } from '@/lib/services/http';
import { isCloudConfigured, supabase } from '@/lib/supabase/client';
import { CrmFinance } from './CrmFinance';
import { LeadRoutingPanel } from './LeadRoutingPanel';
import { KEPT_BOOKED_NOTE, OUTCOMES, formAnswers, outcomeIsCurrent, outcomeKeepsStage, showClientFile } from './lead-board';
import { BACK_TO_NEW_NOTE } from './lead-routing';
import { useLeadRouting } from './lead-routing-data';
import { ClientPhotos } from '@/features/client-file/ClientPhotos';
import { ClientDeclarations } from '@/features/client-file/ClientDeclarations';
import { ClientTimeline } from '@/features/client-file/ClientTimeline';
import { ClientSessions } from '@/features/client-file/ClientSessions';
import { ClientCards } from '@/features/client-file/ClientCards';
import { DELETE_SCRUB_HINT, DELETE_SCRUB_LABEL, ScrubCheckbox, deleteContact, deleteRouteReady, ledgerOwner } from '@/features/staff-ledger/ScrubChoice';
import { isBusinessOwner } from '@/features/finance/plans-data';

/** what the reply box says it answers in, per inbox channel */
const REPLY_IN = { messenger: 'תשובה במסנג׳ר', fb: 'תשובה לתגובה בפייסבוק', ig: 'תשובה לתגובה באינסטגרם' } as const;

const LOG_KINDS: LeadActivityKind[] = ['note', 'call', 'whatsapp', 'meeting', 'purchase'];

/** One contact: details, stage, next follow-up, timeline, quick actions and an AI follow-up message. */
/**
 * leadView (2.151, from the "לידים" screen): the card of a lead, in the order of a call — name and department, call / WhatsApp,
 * the form's answers, "מה קרה בשיחה", the follow-up reminder, moving it, the history; money, treatments and photos only for a
 * customer or when something is already there (otherwise folded). Without it — the card exactly as before.
 */
export function ContactSheet({ leadId, onClose, leadView = false }: { leadId: string | null; onClose: () => void; leadView?: boolean }) {
  const { leads, activities, brand, updateLead, deleteLead, forgetLead, addActivity, deleteActivity } = useApp();
  // 2.109: a calendar member ("יומן ולידים") — 2.111: the whole card but money (the owner of the system, 31.10.2026): the
  // client file, the AI follow-up and the messages are theirs too; no money, routing (the owner's) or deleting
  const calendarOnly = useApp((x) => calendarAccess(x.access));
  const full = isCloudConfigured && !calendarOnly;
  const lead = leads.find((l) => l.id === leadId) ?? null;
  const history = useMemo(() => activities.filter((a) => a.leadId === leadId), [activities, leadId]);
  const [lastOutcome, setLastOutcome] = useState({ id: '', at: 0 });

  const [draft, setDraft] = useState<Lead | null>(lead);
  const [tagsText, setTagsText] = useState('');
  const [logKind, setLogKind] = useState<LeadActivityKind>('note');
  const [logText, setLogText] = useState('');
  const [amount, setAmount] = useState('');
  const [fu, setFu] = useState({ date: '', time: '10:00' });
  const [ai, setAi] = useState<{ busy: boolean; text: string; error: string | null }>({ busy: false, text: '', error: null });
  // the posts this contact commented on — picture, text and link (inbox contacts only)
  const [posts, setPosts] = useState<{ url: string; text: string; image: string }[]>([]);
  const [reply, setReply] = useState<{ text: string; busy: boolean; error: string | null; sent: boolean }>({ text: '', busy: false, error: null, sent: false });

  useEffect(() => {
    setDraft(lead);
    setTagsText((lead?.tags ?? []).join(', '));
    const p = lead?.nextFollowup ? israelParts(new Date(lead.nextFollowup)) : null;
    setFu(p ? { date: p.date, time: p.time } : { date: '', time: '10:00' });
    setAi({ busy: false, text: '', error: null }); setLogText(''); setAmount('');
    setReply({ text: '', busy: false, error: null, sent: false });
    setPosts([]);
    if (leadId && isCloudConfigured && channelOfSource(lead?.source)) {
      supabase().from('social_messages').select('thread_id, post_url, post_text, post_image, sent_at').eq('lead_id', leadId).neq('post_url', '')
        .order('sent_at', { ascending: true }).then(({ data }) => {
          const byPost = new Map<string, { url: string; text: string; image: string }>();
          for (const m of (data ?? []) as { thread_id: string; post_url: string; post_text: string; post_image: string | null }[]) {
            if (!byPost.has(m.thread_id)) byPost.set(m.thread_id, { url: m.post_url, text: m.post_text, image: m.post_image ?? '' });
          }
          setPosts([...byPost.values()]);
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leadId]);

  if (!lead || !draft) return null;
  // only the fields of "פרטים" — a change elsewhere (the stage, the person responsible set by the server) is not an unsaved edit
  const editable = (l: Lead, tags: string[]) => JSON.stringify([l.name, l.phone, l.email ?? '', l.source, l.notes ?? '', Number(l.value) || 0, tags]);
  const dirty = editable(draft, parseTags(tagsText)) !== editable(lead, lead.tags ?? []);

  function save() {
    if (!draft || !draft.name.trim()) return;
    if (calendarOnly && lead!.phone.trim() && !draft.phone.trim()) return; // a phone is not taken away (the database refuses it too)
    updateLead(lead!.id, { name: draft.name.trim(), phone: draft.phone, email: draft.email, source: draft.source, notes: draft.notes, value: Number(draft.value) || 0, tags: parseTags(tagsText) });
  }
  function setStage(s: LeadStatus) {
    if (s === lead!.status) return;
    addActivity(lead!.id, 'status', `${stageOf(lead!.status).label} ← ${stageOf(s).label}`);
    updateLead(lead!.id, { status: s });
  }
  function setFollowup(date: string, time: string) {
    setFu({ date, time });
    updateLead(lead!.id, { nextFollowup: date ? israelToIso(date, time || '10:00') : null });
  }
  const quick = (days: number, time = '10:00') => { const d = israelParts(Date.now() + days * 864e5).date; setFollowup(d, time); };
  function log() {
    if (!logText.trim() && logKind !== 'purchase') return;
    const sum = Number(amount);
    const body = logKind === 'purchase' && sum ? `${logText.trim() || 'רכישה'} · ₪${sum.toLocaleString('he-IL')}` : logText.trim();
    addActivity(lead!.id, logKind, body);
    if (logKind === 'purchase' && sum) updateLead(lead!.id, { value: (lead!.value ?? 0) + sum, status: 'נסגר' });
    setLogText(''); setAmount('');
  }
  async function suggest() {
    setAi({ busy: true, text: '', error: null });
    try {
      const r = await AIService.followup(brand, {
        name: lead!.name, stage: stageOf(lead!.status).label, source: lead!.source, notes: lead!.notes,
        history: history.slice(0, 10).map((a) => `${ACTIVITY_HE[a.kind].label} (${formatIL(a.at, { dateStyle: 'short' })}): ${a.body}`),
      });
      setAi({ busy: false, text: r.message ?? '', error: null });
    } catch { setAi({ busy: false, text: '', error: 'לא הצלחנו לנסח הודעה כרגע. נסו שוב.' }); }
  }
  function sendWhatsApp(text: string) {
    const url = waLink(lead!.phone, text);
    if (!url) return;
    window.open(url, '_blank', 'noopener');
    addActivity(lead!.id, 'whatsapp', text.slice(0, 300));
  }
  /** "מה קרה בשיחה" — a stage answer moves the lead (and is logged once); "לא ענתה" is logged and the lead stays where it is */
  function outcome(o: (typeof OUTCOMES)[number]) {
    const t = Date.now();
    if (lastOutcome.id === o.id && t - lastOutcome.at < 700) return; // a double tap is one answer (a quick correction is not)
    setLastOutcome({ id: o.id, at: t });
    if (o.status === null) { addActivity(lead!.id, o.kind, o.body); return; }
    if (outcomeIsCurrent(o, lead!.status)) return;
    if (outcomeKeepsStage(o, lead!.status)) { addActivity(lead!.id, 'call', KEPT_BOOKED_NOTE); return; }
    // a customer does not go back a stage by one tap
    if (lead!.status === 'נסגר' && !window.confirm(`${lead!.name} כבר לקוח/ה. להעביר ל"${stageOf(o.status).label}"?`)) return;
    addActivity(lead!.id, 'status', o.body);
    updateLead(lead!.id, o.id === 'irrelevant' ? { status: o.status } : { status: o.status, lastContact: new Date().toISOString() });
  }
  const fuState = followupState(lead);
  const inbox = channelOfSource(lead.source);
  const answers = leadView ? formAnswers(lead.notes, 8) : [];
  /** answers on Messenger / under the comment, through Meta — the server writes it into the history */
  async function sendReply() {
    const text = reply.text.trim();
    if (!text || reply.busy) return;
    setReply({ ...reply, busy: true, error: null, sent: false });
    try {
      const r = await fetch('/api/meta/inbox/reply', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ leadId: lead!.id, text }) });
      const j = await r.json().catch(() => null);
      if (!r.ok) { setReply((x) => ({ ...x, busy: false, error: j?.message ?? 'השליחה לא הצליחה. נסו שוב בעוד רגע.' })); return; }
      setReply({ text: '', busy: false, error: null, sent: true });
      const { userId, businessId, hydrate } = useApp.getState();
      if (userId) await hydrate(userId, businessId);
    } catch { setReply((x) => ({ ...x, busy: false, error: 'אין חיבור כרגע. נסו שוב.' })); }
  }

  return (
    <Modal open={Boolean(leadId)} onClose={onClose} wide>
      {leadView ? <>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-display text-xl font-extrabold">{lead.name}</h3>
          <p className="text-xs text-muted">
            {lead.source || 'ידני'} · נוסף {lead.date}{lead.lastContact ? ` · קשר אחרון ${formatIL(lead.lastContact, { dateStyle: 'short' })}` : ''}
            {lead.value && !calendarOnly ? ` · ₪${Number(lead.value).toLocaleString('he-IL')}` : ''}
          </p>
        </div>
        <CloseButton onClick={onClose} />
      </div>

      {full && <DeptLine departmentId={lead.departmentId ?? null} />}

      {/* quick actions */}
      <div className="mb-4 flex flex-wrap gap-2">
        {lead.phone && <a href={telLink(lead.phone)} onClick={() => addActivity(lead.id, 'call', 'התקשרתי')} className="inline-flex min-h-11 items-center rounded-full border border-line px-4 text-sm font-semibold hover:border-primary">📞 התקשרות</a>}
        {waLink(lead.phone) && <a href={waLink(lead.phone)} target="_blank" rel="noopener" onClick={() => addActivity(lead.id, 'whatsapp', 'פתחתי שיחת וואטסאפ')} className="inline-flex min-h-11 items-center rounded-full border border-line px-4 text-sm font-semibold hover:border-primary">💬 וואטסאפ</a>}
        {lead.email && <a href={`mailto:${lead.email}`} onClick={() => addActivity(lead.id, 'email', 'שלחתי מייל')} className="inline-flex min-h-11 items-center rounded-full border border-line px-4 text-sm font-semibold hover:border-primary">✉️ מייל</a>}
        <Button size="sm" variant="ghost" onClick={suggest} disabled={ai.busy}>{ai.busy ? <><Spinner />מנסח…</> : '✨ הצעת הודעת המשך'}</Button>
      </div>

      {(ai.text || ai.error) && (
        <div className="mb-4 rounded-2xl bg-primary-soft p-3">
          {ai.error ? <p className="text-sm text-warn">{ai.error}</p> : (
            <>
              <Textarea value={ai.text} onChange={(e) => setAi({ ...ai, text: e.target.value })} className="min-h-[90px] bg-surface" aria-label="הודעת המשך" />
              <div className="mt-2 flex flex-wrap gap-2">
                {waLink(lead.phone) && <Button size="sm" variant="primary" onClick={() => sendWhatsApp(ai.text)}>שליחה בוואטסאפ</Button>}
                <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(ai.text)}>העתקה</Button>
                <Button size="sm" variant="ghost" onClick={suggest}>נוסח אחר</Button>
              </div>
            </>
          )}
        </div>
      )}

      {inbox && (
        <div className="mb-4 rounded-2xl border border-line p-3">
          <p className="mb-1.5 text-sm font-semibold">↩️ {REPLY_IN[inbox]}</p>
          <Textarea value={reply.text} onChange={(e) => setReply({ ...reply, text: e.target.value, sent: false })} className="min-h-[70px]"
            placeholder="כתבו כאן את התשובה — היא תישלח ישירות אליו/ה" aria-label={REPLY_IN[inbox]} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" onClick={sendReply} disabled={reply.busy || !reply.text.trim()}>{reply.busy ? <><Spinner />שולח…</> : 'שליחה'}</Button>
            {reply.sent && <span className="text-xs font-semibold text-(--ok,#16a34a)">נשלח ✓ ונשמר בהיסטוריה</span>}
          </div>
          {reply.error && <p className="mt-2 text-sm text-warn">{reply.error}</p>}
          {inbox === 'messenger' && <p className="mt-1.5 text-xs text-muted">במסנג׳ר אפשר לענות עד 24 שעות מההודעה האחרונה של הלקוח/ה.</p>}
        </div>
      )}

      {posts.length > 0 && (
        <div className="mb-4">
          <p className="mb-1.5 text-sm font-semibold">הגיב/ה על {posts.length === 1 ? 'הפוסט' : 'הפוסטים'}</p>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {posts.map((p) => (
              <a key={p.url} href={p.url} target="_blank" rel="noopener" className="w-40 shrink-0 overflow-hidden rounded-xl border border-line hover:border-primary">
                {p.image
                  ? <img src={p.image} alt="" loading="lazy" className="h-40 w-40 object-cover" />
                  : <span className="flex h-20 w-40 items-center justify-center bg-primary-soft text-2xl">🖼️</span>}
                <span className="line-clamp-2 block p-1.5 text-xs text-ink-2" dir="auto">{p.text || 'פתיחת הפוסט'}</span>
              </a>
            ))}
          </div>
        </div>
      )}

      {/* the form's answers (2.151) */}
      {answers.length > 0 && (
        <section aria-label="תשובות בטופס" className="mb-4 rounded-2xl bg-surface-2 p-3">
          <p className="mb-1.5 text-sm font-semibold">תשובות בטופס</p>
          <dl className="grid gap-1.5 text-sm">
            {answers.map((x, i) => <div key={i}><dt className="text-right text-xs text-muted" dir="auto">{x.q}</dt><dd className="text-right font-semibold" dir="auto">{x.a}</dd></div>)}
          </dl>
        </section>
      )}

      {/* what happened on the call (2.151) */}
      <p className="mb-1.5 text-sm font-semibold">מה קרה בשיחה?</p>
      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {OUTCOMES.map((o) => {
          const on = outcomeIsCurrent(o, lead.status);
          return (
            <button key={o.id} type="button" onClick={() => outcome(o)} aria-pressed={on}
              className={cx('min-h-11 rounded-xl border px-3 text-sm font-bold text-ink', on ? 'border-primary bg-primary/15' : 'border-line hover:border-primary')}>
              {o.label}
            </button>
          );
        })}
      </div>

      {/* follow-up */}
      <p className="mb-1.5 text-sm font-semibold">
        תזכורת לחזור אליו/ה
        {fuState === 'overdue' && <span className="ms-2 text-xs font-bold text-(--danger)">עבר הזמן</span>}
        {fuState === 'today' && <span className="ms-2 text-xs font-bold text-warn">היום</span>}
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input type="date" value={fu.date} onChange={(e) => setFollowup(e.target.value, fu.time)} className="h-11 w-auto py-1" aria-label="תאריך" />
        <Input type="time" value={fu.time} onChange={(e) => fu.date && setFollowup(fu.date, e.target.value)} className="h-11 w-auto py-1" aria-label="שעה" />
        <Chip on={false} onClick={() => quick(1)}>מחר</Chip>
        <Chip on={false} onClick={() => quick(3)}>בעוד 3 ימים</Chip>
        <Chip on={false} onClick={() => quick(7)}>בעוד שבוע</Chip>
        {lead.nextFollowup && <button type="button" className="min-h-11 text-xs text-muted underline" onClick={() => setFollowup('', fu.time)}>ביטול</button>}
      </div>

      <details className="mb-4 rounded-2xl border border-line p-3">
        <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">שלב: {stageOf(lead.status).label}</summary>
        <div className="mt-2 flex flex-wrap gap-2">
          {STAGES.map((s) => <Chip key={s.id} on={lead.status === s.id} onClick={() => setStage(s.id)}>{s.label}</Chip>)}
        </div>
      </details>

      {/* its department and the person responsible, and the WhatsApp messages about it (2.99) */}
      {full && <LeadRoutingPanel lead={lead} />}

      {/* timeline: CRM activities + the client file and appointments (§6) */}
      {isCloudConfigured
        ? <ClientTimeline leadId={lead.id} history={history} onDelete={calendarOnly ? undefined : deleteActivity} />
        : history.length > 0 && (
          <div className="mb-5">
            <p className="mb-2 text-sm font-semibold">היסטוריה</p>
            <ol className="grid max-h-60 gap-2 overflow-y-auto pe-1">
              {history.map((a) => (
                <li key={a.id} className="flex items-start gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
                  <span aria-hidden>{ACTIVITY_HE[a.kind].icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="text-xs text-muted">{ACTIVITY_HE[a.kind].label} · {formatIL(a.at)}</span>
                    {a.body && <span className="block whitespace-pre-wrap" dir="auto">{a.body}</span>}
                  </span>
                  {!calendarOnly && <button type="button" onClick={() => deleteActivity(a.id)} className="text-xs text-muted hover:text-(--danger)" aria-label="מחיקה">✕</button>}
                </li>
              ))}
            </ol>
          </div>
        )}

      {/* log something */}
      <div className="mb-4 rounded-2xl border border-line p-3">
        <div className="mb-2 flex flex-wrap gap-1.5">
          {LOG_KINDS.filter((k) => !calendarOnly || k !== 'purchase').map((k) => <Chip key={k} on={logKind === k} onClick={() => setLogKind(k)}>{ACTIVITY_HE[k].icon} {ACTIVITY_HE[k].label}</Chip>)}
        </div>
        <Textarea value={logText} onChange={(e) => setLogText(e.target.value)} className="min-h-[64px]"
          placeholder={logKind === 'purchase' ? 'מה נקנה (לא חובה)' : 'מה קרה? למשל: מתעניינת בטיפול לייזר, ביקשה מחיר'} aria-label="תיעוד" />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {logKind === 'purchase' && <Input type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="סכום ₪" className="h-9 w-32 py-1" aria-label="סכום" />}
          <Button size="sm" variant="primary" onClick={log}>הוספה לתיעוד</Button>
        </div>
      </div>

      {showClientFile(lead, history.some((a) => a.body === BACK_TO_NEW_NOTE)) ? <>
      {/* the contact's money (2.51; T7 — 2.97): what is owed, documents, payments, a plan's payments, quotes, recurring charges,
            links — and their packages (2.87), shown in the same box also while it is closed */}
        {full && <CrmFinance leadId={lead.id} />}
  
        {/* the client file: declarations and photos (owner and marked practitioners only — nothing is shown to anyone else) */}
        {isCloudConfigured && <ClientDeclarations leadId={lead.id} />}
        {isCloudConfigured && <ClientSessions leadId={lead.id} />}
        {isCloudConfigured && <ClientCards leadId={lead.id} />}
        {isCloudConfigured && <ClientPhotos leadId={lead.id} />}
  
      </> : (
        <details className="mb-4 rounded-2xl border border-line p-3">
          <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">תיק לקוח{full ? ' וכספים' : ''}</summary>
          <div className="mt-3">
      {/* the contact's money (2.51; T7 — 2.97): what is owed, documents, payments, a plan's payments, quotes, recurring charges,
                links — and their packages (2.87), shown in the same box also while it is closed */}
            {full && <CrmFinance leadId={lead.id} />}
      
            {/* the client file: declarations and photos (owner and marked practitioners only — nothing is shown to anyone else) */}
            {isCloudConfigured && <ClientDeclarations leadId={lead.id} />}
            {isCloudConfigured && <ClientSessions leadId={lead.id} />}
            {isCloudConfigured && <ClientCards leadId={lead.id} />}
            {isCloudConfigured && <ClientPhotos leadId={lead.id} />}
      
          </div>
        </details>
      )}
      {/* details */}
      <details className="mb-4 rounded-2xl border border-line p-3" open={!lead.phone}>
        <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">פרטים</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="שם"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label="טלפון"><Input value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} inputMode="tel" dir="ltr" /></Field>
          <Field label="אימייל"><Input value={draft.email ?? ''} onChange={(e) => setDraft({ ...draft, email: e.target.value })} inputMode="email" dir="ltr" /></Field>
          <Field label="מקור"><Input value={draft.source} onChange={(e) => setDraft({ ...draft, source: e.target.value })} placeholder="אינסטגרם, המלצה, אתר…" /></Field>
          <Field label="תגיות (מופרדות בפסיק)"><Input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="VIP, לייזר" /></Field>
          {!calendarOnly && <Field label="ערך לקוח ₪"><Input type="number" inputMode="decimal" value={draft.value ?? 0} onChange={(e) => setDraft({ ...draft, value: Number(e.target.value) })} /></Field>}
        </div>
        <Field label="הערות"><Textarea value={draft.notes ?? ''} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} className="min-h-[70px]" /></Field>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" variant="primary" onClick={save} disabled={!dirty}>{dirty ? 'שמירת פרטים' : 'נשמר'}</Button>
          {!calendarOnly && <DeleteContact className="min-h-11 text-xs text-(--danger) hover:underline" id={lead.id} name={lead.name}
            onDelete={() => { deleteLead(lead.id); onClose(); }}
            onDeleted={() => { forgetLead(lead.id); onClose(); }} />}
        </div>
      </details>
      </> : <>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate font-display text-xl font-extrabold">{lead.name}</h3>
          <p className="text-xs text-muted">
            {lead.source || 'ידני'} · נוסף {lead.date}{lead.lastContact ? ` · קשר אחרון ${formatIL(lead.lastContact, { dateStyle: 'short' })}` : ''}
            {lead.value && !calendarOnly ? ` · ₪${Number(lead.value).toLocaleString('he-IL')}` : ''}
          </p>
        </div>
        <CloseButton onClick={onClose} />
      </div>

      {/* quick actions */}
      <div className="mb-4 flex flex-wrap gap-2">
        {lead.phone && <a href={telLink(lead.phone)} onClick={() => addActivity(lead.id, 'call', 'התקשרתי')} className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold hover:border-primary">📞 התקשרות</a>}
        {waLink(lead.phone) && <a href={waLink(lead.phone)} target="_blank" rel="noopener" onClick={() => addActivity(lead.id, 'whatsapp', 'פתחתי שיחת וואטסאפ')} className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold hover:border-primary">💬 וואטסאפ</a>}
        {lead.email && <a href={`mailto:${lead.email}`} onClick={() => addActivity(lead.id, 'email', 'שלחתי מייל')} className="rounded-full border border-line px-3 py-1.5 text-sm font-semibold hover:border-primary">✉️ מייל</a>}
        <Button size="sm" variant="ghost" onClick={suggest} disabled={ai.busy}>{ai.busy ? <><Spinner />מנסח…</> : '✨ הצעת הודעת המשך'}</Button>
      </div>

      {/* its department and the person responsible, and the WhatsApp messages about it (2.99) */}
      {full && <LeadRoutingPanel lead={lead} />}

      {/* the contact's money (2.51; T7 — 2.97): what is owed, documents, payments, a plan's payments, quotes, recurring charges,
          links — and their packages (2.87), shown in the same box also while it is closed */}
      {full && <CrmFinance leadId={lead.id} />}

      {/* the client file: declarations and photos (owner and marked practitioners only — nothing is shown to anyone else) */}
      {isCloudConfigured && <ClientDeclarations leadId={lead.id} />}
      {isCloudConfigured && <ClientSessions leadId={lead.id} />}
      {isCloudConfigured && <ClientCards leadId={lead.id} />}
      {isCloudConfigured && <ClientPhotos leadId={lead.id} />}

      {posts.length > 0 && (
        <div className="mb-4">
          <p className="mb-1.5 text-sm font-semibold">הגיב/ה על {posts.length === 1 ? 'הפוסט' : 'הפוסטים'}</p>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {posts.map((p) => (
              <a key={p.url} href={p.url} target="_blank" rel="noopener" className="w-40 shrink-0 overflow-hidden rounded-xl border border-line hover:border-primary">
                {p.image
                  ? <img src={p.image} alt="" loading="lazy" className="h-40 w-40 object-cover" />
                  : <span className="flex h-20 w-40 items-center justify-center bg-primary-soft text-2xl">🖼️</span>}
                <span className="line-clamp-2 block p-1.5 text-xs text-ink-2" dir="auto">{p.text || 'פתיחת הפוסט'}</span>
              </a>
            ))}
          </div>
        </div>
      )}

      {inbox && (
        <div className="mb-4 rounded-2xl border border-line p-3">
          <p className="mb-1.5 text-sm font-semibold">↩️ {REPLY_IN[inbox]}</p>
          <Textarea value={reply.text} onChange={(e) => setReply({ ...reply, text: e.target.value, sent: false })} className="min-h-[70px]"
            placeholder="כתבו כאן את התשובה — היא תישלח ישירות אליו/ה" aria-label={REPLY_IN[inbox]} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" variant="primary" onClick={sendReply} disabled={reply.busy || !reply.text.trim()}>{reply.busy ? <><Spinner />שולח…</> : 'שליחה'}</Button>
            {reply.sent && <span className="text-xs font-semibold text-(--ok,#16a34a)">נשלח ✓ ונשמר בהיסטוריה</span>}
          </div>
          {reply.error && <p className="mt-2 text-sm text-warn">{reply.error}</p>}
          {inbox === 'messenger' && <p className="mt-1.5 text-xs text-muted">במסנג׳ר אפשר לענות עד 24 שעות מההודעה האחרונה של הלקוח/ה.</p>}
        </div>
      )}

      {(ai.text || ai.error) && (
        <div className="mb-4 rounded-2xl bg-primary-soft p-3">
          {ai.error ? <p className="text-sm text-warn">{ai.error}</p> : (
            <>
              <Textarea value={ai.text} onChange={(e) => setAi({ ...ai, text: e.target.value })} className="min-h-[90px] bg-surface" aria-label="הודעת המשך" />
              <div className="mt-2 flex flex-wrap gap-2">
                {waLink(lead.phone) && <Button size="sm" variant="primary" onClick={() => sendWhatsApp(ai.text)}>שליחה בוואטסאפ</Button>}
                <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(ai.text)}>העתקה</Button>
                <Button size="sm" variant="ghost" onClick={suggest}>נוסח אחר</Button>
              </div>
            </>
          )}
        </div>
      )}

      {/* stage */}
      <p className="mb-1.5 text-sm font-semibold">שלב</p>
      <div className="mb-4 flex flex-wrap gap-2">
        {STAGES.map((s) => <Chip key={s.id} on={lead.status === s.id} onClick={() => setStage(s.id)}>{s.label}</Chip>)}
      </div>

      {/* follow-up */}
      <p className="mb-1.5 text-sm font-semibold">
        תזכורת לחזור אליו/ה
        {fuState === 'overdue' && <span className="ms-2 text-xs font-bold text-(--danger)">עבר הזמן</span>}
        {fuState === 'today' && <span className="ms-2 text-xs font-bold text-warn">היום</span>}
      </p>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Input type="date" value={fu.date} onChange={(e) => setFollowup(e.target.value, fu.time)} className="h-9 w-auto py-1" aria-label="תאריך" />
        <Input type="time" value={fu.time} onChange={(e) => fu.date && setFollowup(fu.date, e.target.value)} className="h-9 w-auto py-1" aria-label="שעה" />
        <Chip on={false} onClick={() => quick(1)}>מחר</Chip>
        <Chip on={false} onClick={() => quick(3)}>בעוד 3 ימים</Chip>
        <Chip on={false} onClick={() => quick(7)}>בעוד שבוע</Chip>
        {lead.nextFollowup && <button type="button" className="text-xs text-muted underline" onClick={() => setFollowup('', fu.time)}>ביטול</button>}
      </div>

      {/* log something */}
      <div className="mb-4 rounded-2xl border border-line p-3">
        <div className="mb-2 flex flex-wrap gap-1.5">
          {LOG_KINDS.filter((k) => !calendarOnly || k !== 'purchase').map((k) => <Chip key={k} on={logKind === k} onClick={() => setLogKind(k)}>{ACTIVITY_HE[k].icon} {ACTIVITY_HE[k].label}</Chip>)}
        </div>
        <Textarea value={logText} onChange={(e) => setLogText(e.target.value)} className="min-h-[64px]"
          placeholder={logKind === 'purchase' ? 'מה נקנה (לא חובה)' : 'מה קרה? למשל: מתעניינת בטיפול לייזר, ביקשה מחיר'} aria-label="תיעוד" />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {logKind === 'purchase' && <Input type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="סכום ₪" className="h-9 w-32 py-1" aria-label="סכום" />}
          <Button size="sm" variant="primary" onClick={log}>הוספה לתיעוד</Button>
        </div>
      </div>

      {/* timeline: CRM activities + the client file and appointments (§6) */}
      {isCloudConfigured
        ? <ClientTimeline leadId={lead.id} history={history} onDelete={calendarOnly ? undefined : deleteActivity} />
        : history.length > 0 && (
          <div className="mb-5">
            <p className="mb-2 text-sm font-semibold">היסטוריה</p>
            <ol className="grid max-h-60 gap-2 overflow-y-auto pe-1">
              {history.map((a) => (
                <li key={a.id} className="flex items-start gap-2 rounded-xl bg-surface-2 px-3 py-2 text-sm">
                  <span aria-hidden>{ACTIVITY_HE[a.kind].icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="text-xs text-muted">{ACTIVITY_HE[a.kind].label} · {formatIL(a.at)}</span>
                    {a.body && <span className="block whitespace-pre-wrap" dir="auto">{a.body}</span>}
                  </span>
                  {!calendarOnly && <button type="button" onClick={() => deleteActivity(a.id)} className="text-xs text-muted hover:text-(--danger)" aria-label="מחיקה">✕</button>}
                </li>
              ))}
            </ol>
          </div>
        )}

      {/* details */}
      <details className="mb-4 rounded-2xl border border-line p-3" open={!lead.phone}>
        <summary className="cursor-pointer text-sm font-semibold">פרטים</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="שם"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
          <Field label="טלפון"><Input value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} inputMode="tel" dir="ltr" /></Field>
          <Field label="אימייל"><Input value={draft.email ?? ''} onChange={(e) => setDraft({ ...draft, email: e.target.value })} inputMode="email" dir="ltr" /></Field>
          <Field label="מקור"><Input value={draft.source} onChange={(e) => setDraft({ ...draft, source: e.target.value })} placeholder="אינסטגרם, המלצה, אתר…" /></Field>
          <Field label="תגיות (מופרדות בפסיק)"><Input value={tagsText} onChange={(e) => setTagsText(e.target.value)} placeholder="VIP, לייזר" /></Field>
          {!calendarOnly && <Field label="ערך לקוח ₪"><Input type="number" inputMode="decimal" value={draft.value ?? 0} onChange={(e) => setDraft({ ...draft, value: Number(e.target.value) })} /></Field>}
        </div>
        <Field label="הערות"><Textarea value={draft.notes ?? ''} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} className="min-h-[70px]" /></Field>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" variant="primary" onClick={save} disabled={!dirty}>{dirty ? 'שמירת פרטים' : 'נשמר'}</Button>
          {!calendarOnly && <DeleteContact className="text-xs text-(--danger) hover:underline" id={lead.id} name={lead.name}
            onDelete={() => { deleteLead(lead.id); onClose(); }}
            onDeleted={() => { forgetLead(lead.id); onClose(); }} />}
        </div>
      </details>
      </>}
      <p className={cx('text-xs text-muted')}>כל מה שנרשם כאן גלוי רק לכם.</p>
    </Modal>
  );
}

/** the lead's department under its name (the "לידים" screen) — only where the departments are read anyway */
function DeptLine({ departmentId }: { departmentId: string | null }) {
  const { view } = useLeadRouting();
  if (!view || view.departments.length === 0) return null;
  const d = view.departments.find((x) => x.id === departmentId);
  return <p className="-mt-3 mb-3 text-sm font-semibold text-ink-2">🏷️ {d ? `${d.name}${d.active ? '' : ' (הוסרה)'}` : 'בלי מחלקה'}</p>;
}

/**
 * "מחיקת איש הקשר" — the owner only (2.159.0, the owner's decision 26.12.2026; the database refuses anyone else).
 * With migration 9410 the server deletes (/api/leads/delete → client_delete_as, in one go): the screen waits for its answer,
 * and only then takes the contact off (forgetLead) and closes; a refusal stays in the confirmation, nothing removed. The owner
 * of a business with "סגירת יום" on gets "למחוק גם מהרישומים של הצוות ומהיומן" (unchecked) in a small confirmation; every
 * other owner — the browser's confirmation as before. Before 9410 — the browser's deletion as before, never the box.
 */
function DeleteContact({ id, name, className, onDelete, onDeleted }: {
  id: string; name: string; className: string; onDelete: () => void; onDeleted: () => void;
}) {
  const userId = useApp((x) => x.userId), businessId = useApp((x) => x.businessId);
  const [owner, setOwner] = useState(!isCloudConfigured);
  useEffect(() => {
    if (!isCloudConfigured || !userId) return;
    let live = true;
    isBusinessOwner(userId, businessId).then((v) => { if (live) setOwner(v); }, () => { if (live) setOwner(false); });
    return () => { live = false; };
  }, [userId, businessId]);
  const [ask, setAsk] = useState<{ box: boolean; scrub: boolean; busy: boolean; error: string | null } | null>(null);
  const question = `למחוק את ${name} וכל ההיסטוריה שלו/ה?`;
  async function viaServer(scrub: boolean, box: boolean) {
    setAsk({ box, scrub, busy: true, error: null });
    const r = await deleteContact(id, scrub);
    if (r.ok) { onDeleted(); return; }
    if (r.code === 'not_ready' && !scrub) { setAsk(null); onDelete(); return; }   // 9410 not there after all: as before
    setAsk({ box, scrub, busy: false, error: `${r.error}${r.code === 'client_has_journal' || r.code === 'client_has_records' ? '' : ' איש הקשר לא נמחק.'}` });
  }
  async function start() {
    const [server, ledger] = await Promise.all([deleteRouteReady(), ledgerOwner()]);
    if (server && ledger) { setAsk({ box: true, scrub: false, busy: false, error: null }); return; }
    if (!window.confirm(question)) return;
    if (server) await viaServer(false, false); else onDelete();
  }
  if (!owner) return null;
  if (!ask) return <button type="button" className={className} onClick={() => void start()}>מחיקת איש הקשר</button>;
  return (
    <div role="group" aria-label="אישור מחיקה" className="w-full rounded-xl bg-(--warn-soft) p-3 text-sm">
      <p className="mb-2 font-semibold">{question}</p>
      {ask.box && <>
        <ScrubCheckbox checked={ask.scrub} disabled={ask.busy} onChange={(on) => setAsk({ ...ask, scrub: on })} label={DELETE_SCRUB_LABEL} hint={DELETE_SCRUB_HINT} />
        {!ask.scrub && <p className="mb-2 text-xs text-ink-2">בלי הסימון — השם נשאר ברישומים של סגירת היום של הצוות.</p>}
      </>}
      {ask.error && <p role="alert" className="mb-2 text-(--danger)">{ask.error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" className="bg-red-600 shadow-none" disabled={ask.busy} onClick={() => void viaServer(ask.scrub, ask.box)}>{ask.busy ? <Spinner /> : 'מחיקה'}</Button>
        <Button variant="ghost" disabled={ask.busy} onClick={() => setAsk(null)}>ביטול</Button>
      </div>
    </div>
  );
}
