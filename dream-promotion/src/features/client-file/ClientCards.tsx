'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Field, Input, Textarea } from '@/components/ui/primitives';
import { CloseButton, Modal, Spinner } from '@/components/ui/feedback';
import { cx } from '@/lib/utils';
import { israelParts } from '@/lib/il-time';
import { SignaturePad } from './DeclarationForm';
import { CLIENT_FILE_CHANGED } from './photos';
import {
  CARD_MAX_NAME, CARD_MAX_NOTES, CARD_MAX_SESSIONS, CARD_STATE_HE, ROW_MAX_AREAS, ROW_MAX_NOTES, cardProblems, dmy, draftOf, leftLine,
  rowDay, rowParams, type Card, type CardRow, type RowDraft,
} from './cards';
import {
  cardsChanged, clearRowSignature, loadCardRows, loadCards, openRowSignature, recordCard, saveCardRow, setCardServices, signRow,
  type CardService,
} from './cards-data';
import { PACKAGES_CHANGED, packagesChanged } from '@/features/finance/packages-data';

/**
 * 2.158.0 — "🎟️ כרטיסיות" in the client card (migration 20261226009300). Everyone who may open the client's card sees the
 * cards and records one (the owner, the full members, "יומן ולידים" / "יומן בלבד" for a client in the calendar) — counts only:
 * "נשארו 4 מתוך 6", never a price or money (the price field is shown only to a member with money access). A punch comes off
 * by itself (the database) when an appointment of a covered service has ended. The tracking table ("מעקב טיפולים") is the
 * client file's: only its people open it (the server refuses anyone else, and logs the opening).
 * Shown only once the server answers (before the migration: nothing).
 */
export function ClientCards({ leadId }: { leadId: string }) {
  const [shown, setShown] = useState<'loading' | 'hidden' | 'ready'>('loading');
  const [cards, setCards] = useState<Card[]>([]);
  const [services, setServices] = useState<CardService[]>([]);
  const [money, setMoney] = useState(false);
  const [dialog, setDialog] = useState<{ kind: 'add' } | { kind: 'services'; card: Card } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await loadCards(leadId);
    if (!r.ok) { setShown((s) => (s === 'ready' && r.status === 0 ? s : 'hidden')); return; }
    setCards(r.data.cards ?? []); setServices(r.data.services ?? []); setMoney(Boolean(r.data.money)); setShown('ready');
  }, [leadId]);
  useEffect(() => { setShown('loading'); setDialog(null); setOpen(null); void load(); }, [load]);
  useEffect(() => {
    const again = (e: Event) => { if ((e as CustomEvent<string>).detail === leadId) void load(); };
    window.addEventListener(PACKAGES_CHANGED, again);
    window.addEventListener(CLIENT_FILE_CHANGED, again);
    return () => { window.removeEventListener(PACKAGES_CHANGED, again); window.removeEventListener(CLIENT_FILE_CHANGED, again); };
  }, [leadId, load]);
  const say = (m: string) => { setFlash(m); setTimeout(() => setFlash((x) => (x === m ? null : x)), 4000); };
  const serviceName = useMemo(() => new Map(services.map((s) => [s.id, s.name])), [services]);
  if (shown !== 'ready') return null;

  const live = cards.filter((c) => c.state === 'active');
  const list = all ? cards : live;
  const rest = cards.length - live.length;
  const changed = () => { void load(); cardsChanged(leadId); packagesChanged(leadId); };
  return (
    <section aria-labelledby={`cards-${leadId}`} className="mb-4 rounded-2xl border border-line p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h4 id={`cards-${leadId}`} className="text-sm font-bold">🎟️ כרטיסיות</h4>
        <Button size="sm" variant="primary" onClick={() => setDialog({ kind: 'add' })}>+ כרטיסייה</Button>
      </div>
      {flash && <p role="status" className="mb-2 rounded-xl bg-emerald-500/15 px-3 py-2 text-sm font-semibold">✓ {flash}</p>}
      {!list.length ? (
        <p className="text-xs text-muted">{cards.length ? 'אין כרטיסייה פעילה.' : 'אין כרטיסיות. סדרה ששולמה (למשל 6 טיפולי לייזר) נרשמת כאן — ותור של השירות מוריד ניקוב לבד אחרי שהסתיים.'}</p>
      ) : (
        <ul className="grid min-w-0 gap-2">
          {list.map((c) => {
            const names = c.serviceIds.map((id) => serviceName.get(id)).filter(Boolean) as string[];
            return (
              <li key={c.id} className="min-w-0 rounded-xl bg-surface-2 p-3 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <strong className="block" dir="auto">{c.name}</strong>
                    <span className="block text-base font-bold tabular-nums">{leftLine(c)}</span>
                  </div>
                  {c.state !== 'active' && (
                    <span className={cx('shrink-0 rounded-full px-2.5 py-0.5 text-xs font-bold',
                      c.state === 'cancelled' ? 'bg-(--danger)/10 text-(--danger)' : 'bg-warn/10 text-warn')}>{CARD_STATE_HE[c.state]}</span>
                  )}
                </div>
                <p className="mt-1 text-xs text-ink-2">
                  {c.validUntil ? `בתוקף עד ${dmy(c.validUntil)}` : 'בלי הגבלת תוקף'}
                  {c.kind === 'record' ? ' · רישום בלבד' : ''}
                </p>
                {/* services (and the auto punch) belong to recorded cards only — a sold package shows counts only */}
                {c.kind === 'record' && <p className="mt-0.5 text-xs text-muted">{names.length ? `יורד לבד אחרי תור של: ${names.join(', ')}` : 'לא משויכים שירותים — לא יורד ניקוב לבד.'}</p>}
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  <button type="button" className="min-h-9 text-xs font-semibold text-primary-text" aria-expanded={open === c.id} onClick={() => setOpen((x) => (x === c.id ? null : c.id))}>
                    {open === c.id ? 'סגירת מעקב הטיפולים' : 'מעקב טיפולים'}
                  </button>
                  {c.status === 'active' && c.kind === 'record' && <button type="button" className="min-h-9 text-xs font-semibold text-ink-2 hover:text-primary" onClick={() => setDialog({ kind: 'services', card: c })}>שירותים</button>}
                </div>
                {open === c.id && <CardTable card={c} onChanged={() => void load()} />}
              </li>
            );
          })}
        </ul>
      )}
      {rest > 0 && (
        <button type="button" className="mt-1.5 min-h-9 text-xs font-semibold text-primary" onClick={() => setAll((a) => !a)}>
          {all ? 'רק הכרטיסיות הפעילות' : `גם ${rest === 1 ? 'כרטיסייה אחת שנוצלה, פגה או בוטלה' : `${rest} כרטיסיות שנוצלו, פגו או בוטלו`}`}
        </button>
      )}

      {dialog?.kind === 'add' && <AddCard leadId={leadId} services={services} money={money} onClose={() => setDialog(null)}
        onDone={(name) => { setDialog(null); say(`הכרטיסייה "${name}" נרשמה`); changed(); }} />}
      {dialog?.kind === 'services' && <EditServices card={dialog.card} services={services} onClose={() => setDialog(null)}
        onDone={() => { setDialog(null); say('השירותים של הכרטיסייה עודכנו'); changed(); }} />}
    </section>
  );
}

/** the business's booking services to pick from (the hidden ones only when already chosen) */
function ServicePick({ services, value, onChange }: { services: CardService[]; value: string[]; onChange: (ids: string[]) => void }) {
  const shown = services.filter((s) => s.active || value.includes(s.id));
  return (
    <fieldset className="grid gap-1.5">
      <legend className="mb-1 text-sm font-bold">שירותים <span aria-hidden className="text-(--danger)">*</span></legend>
      <p className="text-xs text-muted">תור של השירותים האלה יוריד ניקוב לבד אחרי שהסתיים. ביטול, &quot;לא הגיע/ה&quot; או הזזה — מחזירים אותו לבד. תור שכבר נגמר לפני השיוך לא מנוקב — רושמים אותו ידנית ב"רישום טיפול שבוצע".</p>
      {!shown.length ? <p className="text-sm text-muted">אין עדיין שירותים בעסק. מוסיפים שירות ביומן (&quot;+ שירות חדש&quot;).</p> : (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {shown.map((s) => (
            <label key={s.id} className="flex min-h-11 items-center gap-2 rounded-xl border border-line bg-surface px-3 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={value.includes(s.id)}
                onChange={(e) => onChange(e.target.checked ? [...value, s.id] : value.filter((x) => x !== s.id))} />
              <span dir="auto">{s.name}{s.active ? '' : ' (מוסתר)'}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function AddCard({ leadId, services, money, onClose, onDone }: {
  leadId: string; services: CardService[]; money: boolean; onClose: () => void; onDone: (name: string) => void;
}) {
  const today = israelParts(Date.now()).date;
  // the card's id, fixed when the dialog opens: a retry after an answer lost on the way back is the same card
  const [id] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [sessions, setSessions] = useState('6');
  const [serviceIds, setServiceIds] = useState<string[]>([]);
  const [validUntil, setValidUntil] = useState('');
  const [notes, setNotes] = useState('');
  const [price, setPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  async function save() {
    const draft = { name, sessions, serviceIds, validUntil, notes, price: money ? price : '' };
    const p = cardProblems(draft, today);
    if (p.length) { setErrors(p); return; }
    setBusy(true); setErrors([]);
    const r = await recordCard({ id, leadId, name: name.trim(), sessions: sessions.trim(), serviceIds, validUntil, notes: notes.trim(), price: money && price.trim() ? price.trim() : null });
    setBusy(false);
    if (!r.ok) { setErrors([r.error]); return; }
    onDone(name.trim());
  }
  return (
    <Modal open onClose={onClose} labelledBy="add-card-title">
      <div className="mb-3 flex items-start justify-between gap-2">
        <h3 id="add-card-title" className="font-display text-lg font-extrabold">כרטיסייה חדשה</h3>
        <CloseButton onClick={onClose} />
      </div>
      <p className="mb-3 text-xs text-muted">רישום בלבד — בלי חשבונית ובלי תשלום ב-Dream (הסדרה שולמה בנפרד).</p>
      <div className="grid gap-3">
        <Field label="שם הכרטיסייה"><Input value={name} maxLength={CARD_MAX_NAME} onChange={(e) => setName(e.target.value)} placeholder="למשל: לייזר רגליים" dir="auto" /></Field>
        <Field label={`מספר טיפולים (1–${CARD_MAX_SESSIONS})`}><Input type="number" inputMode="numeric" min={1} max={CARD_MAX_SESSIONS} step={1} value={sessions} onChange={(e) => setSessions(e.target.value)} className="w-32" /></Field>
        <ServicePick services={services} value={serviceIds} onChange={setServiceIds} />
        <Field label="בתוקף עד (לא חובה)"><Input type="date" value={validUntil} min={today} onChange={(e) => setValidUntil(e.target.value)} className="w-44" /></Field>
        <Field label="הערות (לא חובה)"><Textarea value={notes} maxLength={CARD_MAX_NOTES} onChange={(e) => setNotes(e.target.value)} className="min-h-16" /></Field>
        {money && <Field label="מחיר ששולם ₪ (לא חובה — לידיעה בלבד)"><Input type="text" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} className="w-40" dir="ltr" /></Field>}
        {errors.length > 0 && <div role="alert" className="text-sm text-(--danger)">{errors.map((e) => <p key={e}>{e}</p>)}</div>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : 'רישום הכרטיסייה'}</Button>
          <Button variant="ghost" onClick={onClose}>ביטול</Button>
        </div>
      </div>
    </Modal>
  );
}

function EditServices({ card, services, onClose, onDone }: { card: Card; services: CardService[]; onClose: () => void; onDone: () => void }) {
  // a service deleted from the business since is dropped (not shown, not saved back)
  const [ids, setIds] = useState<string[]>(() => card.serviceIds.filter((id) => services.some((s) => s.id === id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (!ids.length) { setError('בחרו לפחות שירות אחד.'); return; }
    setBusy(true); setError(null);
    const r = await setCardServices(card.id, ids);
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    onDone();
  }
  return (
    <Modal open onClose={onClose} labelledBy="card-services-title">
      <div className="mb-3 flex items-start justify-between gap-2">
        <h3 id="card-services-title" className="font-display text-lg font-extrabold">השירותים של &quot;{card.name}&quot;</h3>
        <CloseButton onClick={onClose} />
      </div>
      <ServicePick services={services} value={ids} onChange={setIds} />
      <p className="mt-2 text-xs text-muted">ניקובים שכבר ירדו לא משתנים.</p>
      {error && <p role="alert" className="mt-2 text-sm text-(--danger)">{error}</p>}
      <div className="mt-3 flex gap-2"><Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : 'שמירה'}</Button><Button variant="ghost" onClick={onClose}>ביטול</Button></div>
    </Modal>
  );
}

/** the clinic's tracking form of the card: one row per punch, in order (returned ones greyed, with the reason) */
function CardTable({ card, onChanged }: { card: Card; onChanged: () => void }) {
  const [rows, setRows] = useState<CardRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [edit, setEdit] = useState<CardRow | null>(null);
  const load = useCallback(async () => {
    const r = await loadCardRows(card.id);
    if (!r.ok) { setError(r.status === 403 ? 'מעקב הטיפולים פתוח רק לבעלי העסק ולמטפלים שהבעלים סימן.' : r.error); setRows([]); return; }
    setError(null); setRows(r.data.rows ?? []);
  }, [card.id]);
  useEffect(() => { void load(); }, [load]);
  if (rows === null) return <div className="py-2"><Spinner /></div>;
  if (error) return <p className="mt-2 text-xs text-muted">{error}</p>;
  if (!rows.length) return <p className="mt-2 text-xs text-muted">עוד לא ירד ניקוב. אחרי תור של השירות — השורה מופיעה כאן, עם התאריך והמטפל/ת.</p>;
  const n = (v: number | undefined) => (v == null ? '' : String(v));
  return (
    <div className="mt-2 min-w-0">
      <div className="-mx-3 max-w-[calc(100%+1.5rem)] overflow-x-auto px-3">
        <table className="w-full min-w-[640px] border-collapse text-xs">
          <caption className="sr-only">מעקב טיפולים — {card.name}</caption>
          <thead>
            <tr className="border-b border-line text-start text-muted">
              {['#', 'תאריך', 'מטפל/ת', 'אזורי טיפול', 'J/cm²', 'kJ', 'Hz', 'הערות', 'חתימה'].map((h) => <th key={h} scope="col" className="px-1.5 py-1.5 text-start font-semibold">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const can = Boolean(r.sessionId) && !r.returnedAt;
              return (
                <tr key={r.useId} className={cx('border-b border-dashed border-line last:border-0', r.returnedAt && 'text-muted', can && 'cursor-pointer hover:bg-surface')}
                  onClick={can ? () => setEdit(r) : undefined}>
                  <td className="px-1.5 py-2 font-bold tabular-nums">
                    {can ? <button type="button" className="min-h-9 min-w-9 font-bold text-primary" aria-label={`עריכת טיפול ${r.number ?? ''} מ-${rowDay(r.at)}`} onClick={(e) => { e.stopPropagation(); setEdit(r); }}>{r.number ?? '—'}</button> : (r.number ?? '—')}
                  </td>
                  <td className={cx('px-1.5 py-2 tabular-nums', r.returnedAt && 'line-through')}>
                    {rowDay(r.at)}
                    {r.auto && <span className="ms-1 rounded-full bg-primary-soft px-1.5 py-0.5 text-[10px] font-bold text-primary-text">אוטומטי</span>}
                  </td>
                  <td className="px-1.5 py-2" dir="auto">{r.staffName}</td>
                  <td className="px-1.5 py-2" dir="auto">{r.params.areas ?? ''}</td>
                  <td className="px-1.5 py-2 tabular-nums" dir="ltr">{n(r.params.fluence)}</td>
                  <td className="px-1.5 py-2 tabular-nums" dir="ltr">{n(r.params.energy)}</td>
                  <td className="px-1.5 py-2 tabular-nums" dir="ltr">{n(r.params.hz)}</td>
                  <td className="max-w-40 truncate px-1.5 py-2" dir="auto">{r.returnedAt ? `הוחזר${r.returnReason ? `: ${r.returnReason}` : ''}` : r.notes}</td>
                  <td className="px-1.5 py-2">{r.signed ? <span aria-label="חתום">✍️</span> : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[11px] text-muted">לחיצה על שורה — מילוי האזורים, הפרמטרים, הערות וחתימה.</p>
      {edit && <RowSheet card={card} row={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); void load(); onChanged(); }} />}
    </div>
  );
}

function RowSheet({ card, row, onClose, onDone }: { card: Card; row: CardRow; onClose: () => void; onDone: () => void }) {
  const [draft, setDraft] = useState<RowDraft>(() => draftOf(row.params));
  const [notes, setNotes] = useState(row.notes);
  const [pad, setPad] = useState('');
  const [signed, setSigned] = useState(row.signed);
  const [shownSig, setShownSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // a double tap before the button greys out is still one save (one signature file)
  const saving = useRef(false);
  const [errors, setErrors] = useState<string[]>([]);
  const set = (k: keyof RowDraft) => (e: React.ChangeEvent<HTMLInputElement>) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const sessionId = row.sessionId!;

  async function save() {
    const p = rowParams(draft);
    if (!p.ok) { setErrors(p.problems); return; }
    if (saving.current) return;
    saving.current = true; setBusy(true); setErrors([]);
    try {
      const r = await saveCardRow(sessionId, p.params, notes.slice(0, ROW_MAX_NOTES));
      if (!r.ok) { setErrors([r.error]); return; }
      if (pad) {
        const s = await signRow(sessionId, pad);
        if (!s.ok) { setErrors([`הפרטים נשמרו, אבל החתימה לא: ${s.error}`]); return; }
      }
      onDone();
    } finally { saving.current = false; setBusy(false); }
  }
  async function clearSig() {
    if (!window.confirm('למחוק את החתימה מהשורה?')) return;
    setBusy(true);
    const r = await clearRowSignature(sessionId);
    setBusy(false);
    if (!r.ok) { setErrors([r.error]); return; }
    setSigned(false); setShownSig(null);
  }
  async function showSig() {
    const r = await openRowSignature(sessionId);
    if (!r.ok) { setErrors([r.error]); return; }
    setShownSig(r.data.url);
  }
  const num = 'w-full';
  return (
    <Modal open onClose={onClose} labelledBy="card-row-title">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id="card-row-title" className="font-display text-lg font-extrabold">טיפול {row.number ?? ''} · {rowDay(row.at)}</h3>
          <p className="text-sm text-muted" dir="auto">{card.name}{row.staffName ? ` · ${row.staffName}` : ''}{row.auto ? ' · ירד אוטומטית מהתור' : ''}</p>
        </div>
        <CloseButton onClick={onClose} />
      </div>
      <div className="grid gap-3">
        <Field label="אזורי טיפול"><Input value={draft.areas} maxLength={ROW_MAX_AREAS} onChange={set('areas')} placeholder="למשל: רגליים, בית שחי" dir="auto" /></Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="עוצמה J/cm²"><Input className={num} inputMode="decimal" dir="ltr" value={draft.fluence} onChange={set('fluence')} /></Field>
          <Field label="אנרגיה kJ"><Input className={num} inputMode="decimal" dir="ltr" value={draft.energy} onChange={set('energy')} /></Field>
          <Field label="תדירות Hz"><Input className={num} inputMode="decimal" dir="ltr" value={draft.hz} onChange={set('hz')} /></Field>
        </div>
        <Field label="הערות"><Textarea value={notes} maxLength={ROW_MAX_NOTES} onChange={(e) => setNotes(e.target.value)} className="min-h-16" dir="auto" /></Field>
        <div>
          <p className="mb-1 text-sm font-bold">חתימת המטופל/ת <span className="text-xs font-normal text-muted">(לא חובה)</span></p>
          {signed && !pad && (
            <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
              <span>✍️ חתום</span>
              <button type="button" className="min-h-9 text-xs font-semibold text-primary" onClick={() => void showSig()}>הצגה</button>
              <button type="button" className="min-h-9 text-xs text-muted hover:text-(--danger)" disabled={busy} onClick={() => void clearSig()}>מחיקת החתימה</button>
            </div>
          )}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {shownSig && <img src={shownSig} alt="החתימה של המטופל/ת" className="mb-2 h-24 w-auto rounded-xl border border-line bg-white" />}
          <p className="mb-1 text-xs text-muted">{signed ? 'חתימה חדשה מחליפה את הקודמת.' : 'המטופל/ת חותם/ת באצבע על המסך.'}</p>
          <SignaturePad value={pad} onChange={setPad} invalid={false} clearClassName="mt-1 min-h-9 text-sm font-semibold text-ink-2 underline" />
        </div>
        {errors.length > 0 && <div role="alert" className="text-sm text-(--danger)">{errors.map((e) => <p key={e}>{e}</p>)}</div>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : 'שמירה'}</Button>
          <Button variant="ghost" onClick={onClose}>ביטול</Button>
        </div>
      </div>
    </Modal>
  );
}
