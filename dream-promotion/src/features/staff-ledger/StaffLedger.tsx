'use client';
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { Button, Chip, Field, Input, Select, Textarea } from '@/components/ui/primitives';
import { CloseButton, Modal, Spinner } from '@/components/ui/feedback';
import { cx } from '@/lib/utils';
import { israelParts } from '@/lib/il-time';
import {
  APPT_STATUS_HE, LEDGER_MAX_FEE, LEDGER_MAX_NAME, LEDGER_MAX_NOTE, LEDGER_MAX_REASON, LEDGER_METHODS, amountProblem, dayLabel, daysCount, dm, ilsAg,
  isDay, LEDGER_RECEIVERS, OWNER_LABEL_MAX, lineProblems, linesOf, methodHe, movedLines, monthLabel, monthOf, notHeld, ownerLabelProblem, reasonProblem, receiverName,
  shiftDay, shiftMonth, totalsOf, usedMethods, type LedgerAppt, type LedgerReceiver, type LedgerDay, type LedgerLine, type LedgerMe, type LedgerMonth, type Totals,
} from './ledger';
import {
  addLine, approveMonth, cancelLine, loadLedgerDay, loadLedgerMe, loadLedgerMonth, reopenMonth, saveLedgerSettings, setDayFee, setWorked,
} from './ledger-data';

/**
 * 2.159.0 — "סגירת יום" in the appointments screen (docs/IDEAS_HE.md §1, migration 20261227009400). Shown only when the
 * business has it on and the user may open a practitioner (the owner — all of them; the practitioner — her own only).
 * An internal record: the day she worked (with its fee), the money she took per appointment (several lines allowed) or of a
 * client not in the calendar, cancelled lines kept with their reason; the month — days × fee, the money by method, the lines
 * and the punches (the basis of the manual reckoning), approved and locked by the owner.
 */
const hm = (iso: string) => (iso ? israelParts(new Date(iso)).time : '');
/** a number / an amount inside a Hebrew line: kept left-to-right */
const Ltr = ({ children, className }: { children: ReactNode; className?: string }) => <span dir="ltr" className={cx('tabular-nums', className)}>{children}</span>;
/** the two sides' names: the practitioner's, and the owner's label (2.159.0 — who received the money) */
type Who = { staff: string; owner: string };
const nameOf = (r: LedgerReceiver, who: Who) => receiverName(r, who.staff, who.owner);
/** who received a line — a small tag with the name */
function ReceiverTag({ r, who }: { r: LedgerReceiver; who: Who }) {
  return (
    <span className={cx('ms-1.5 inline-block rounded-full border border-line px-2 py-0.5 text-xs font-semibold', r === 'owner' ? 'text-primary-text' : 'text-ink-2')} dir="auto">
      {nameOf(r, who)}
    </span>
  );
}

export function StaffLedger({ me: given, practitioners }: { me: LedgerMe; practitioners: { id: string; name: string }[] }) {
  // the screen's own copy: read again after the settings are saved, so what is shown (and the settings reopened) is what was saved
  const [me, setMe] = useState(given);
  useEffect(() => { setMe(given); }, [given]);
  const [rev, setRev] = useState(0);
  const today = israelParts(Date.now()).date;
  const [mode, setMode] = useState<'day' | 'month'>('day');
  const [staff, setStaff] = useState(me.staff[0]?.id ?? '');
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(monthOf(today));
  const [flash, setFlash] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => { if (!me.staff.some((s) => s.id === staff)) setStaff(me.staff[0]?.id ?? ''); }, [me.staff, staff]);
  const say = useCallback((m: string) => { setFlash(m); setTimeout(() => setFlash((x) => (x === m ? null : x)), 4000); }, []);
  const name = me.staff.find((s) => s.id === staff)?.name ?? '';

  return (
    <section aria-labelledby="ledger-title" className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="ledger-title" className="font-display text-xl font-extrabold">סגירת יום{!me.isOwner && name ? ` — ${name}` : ''}</h3>
        <div className="flex gap-1.5" role="group" aria-label="תצוגה">
          <Chip on={mode === 'day'} onClick={() => setMode('day')}>יום</Chip>
          <Chip on={mode === 'month'} onClick={() => { setMonth(monthOf(day)); setMode('month'); }}>חודש</Chip>
        </div>
      </div>
      <p className="text-sm text-ink-2">רישום פנימי בלבד — לא מסמך, לא קבלה ולא חלק מהכספים של העסק.</p>
      {me.isOwner && me.staff.length > 1 && (
        <div className="max-w-xs"><Field label="מטפלת">
          <Select value={staff} onChange={(e) => setStaff(e.target.value)}>
            {me.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field></div>
      )}
      {flash && <p role="status" className="rounded-xl bg-(--ok-soft) px-3 py-2 text-sm font-semibold text-ok">✓ {flash}</p>}
      {staff && mode === 'day' && <DayLedger key={`${staff}:${day}:${rev}`} staff={staff} staffName={name} day={day} today={today} me={me} onDay={setDay} say={say} />}
      {staff && mode === 'month' && <MonthLedger key={`${staff}:${month}:${rev}`} staff={staff} staffName={name} month={month} today={today} me={me} onMonth={setMonth}
        onDay={(d) => { setDay(d); setMode('day'); }} say={say} />}
      {me.isOwner && (
        <div>
          <button type="button" className="min-h-11 text-sm font-semibold text-primary-text" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((x) => !x)}>
            {settingsOpen ? 'סגירת ההגדרות' : 'הגדרות סגירת יום'}
          </button>
          {settingsOpen && <LedgerSettings me={me} practitioners={practitioners} onSaved={async () => {
            setSettingsOpen(false);
            const r = await loadLedgerMe();
            if (r.ok && r.data.enabled) setMe(r.data);
            setRev((x) => x + 1);
            say('ההגדרות נשמרו');
          }} />}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------------- a day --
function DayLedger({ staff, staffName, day, today, me, onDay, say }: {
  staff: string; staffName: string; day: string; today: string; me: LedgerMe; onDay: (d: string) => void; say: (m: string) => void;
}) {
  const [data, setData] = useState<LedgerDay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<{ kind: 'add'; appt: LedgerAppt | null } | { kind: 'cancel'; line: LedgerLine } | { kind: 'fee' } | { kind: 'unwork' } | null>(null);
  const load = useCallback(async () => {
    const r = await loadLedgerDay(staff, day);
    if (!r.ok) { setError(r.error); return; }
    setError(null); setData(r.data.day);
  }, [staff, day]);
  useEffect(() => { void load(); }, [load]);

  const totals = useMemo(() => totalsOf(data?.lines ?? []), [data]);
  const fee = data?.dayFee ?? me.dayFee;
  const who: Who = { staff: staffName, owner: data?.ownerLabel ?? me.ownerLabel };
  async function work(on: boolean, reason = '') {
    // shown at once (the tap answers the finger); put back if the database refused
    setBusy(true); setData((d) => (d ? { ...d, worked: on } : d));
    const r = await setWorked(staff, day, on, reason);
    setBusy(false);
    if (!r.ok) { setError(r.error); setData((d) => (d ? { ...d, worked: !on } : d)); return false; }
    say(on ? 'נרשם יום עבודה' : 'יום העבודה בוטל'); await load(); return true;
  }

  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex items-center gap-2">
        <Button variant="ghost" className="shrink-0" aria-label="היום הקודם" onClick={() => onDay(shiftDay(day, -1))}>→</Button>
        <label className="sr-only" htmlFor="ledger-day">תאריך</label>
        <div className="min-w-0 flex-1 sm:max-w-56">
          <Input id="ledger-day" type="date" value={day} max={today} onChange={(e) => { if (isDay(e.target.value) && e.target.value <= today) onDay(e.target.value); }} />
        </div>
        <Button variant="ghost" className="shrink-0" aria-label="היום הבא" disabled={day >= today} onClick={() => onDay(shiftDay(day, 1))}>←</Button>
        {day !== today && <Button variant="soft" className="shrink-0" onClick={() => onDay(today)}>היום</Button>}
      </div>
      <p className="font-semibold">{dayLabel(day)}</p>
      {error && <p role="alert" className="rounded-xl bg-(--warn-soft) px-3 py-2 text-sm text-warn">{error}</p>}
      {!data ? (!error && <div className="py-6 text-center"><Spinner /></div>) : (<>
        {data.locked && <LockedNote />}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-3">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px] font-semibold">
            <input type="checkbox" className="h-6 w-6 accent-(--primary-strong)" checked={data.worked} disabled={data.locked || busy}
              onChange={(e) => { if (e.target.checked) void work(true); else setSheet({ kind: 'unwork' }); }} />
            עבדתי היום
          </label>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-ink-2">דמי יום: <Ltr className="font-bold text-ink">{ilsAg(fee)}</Ltr></span>
            {me.isOwner && data.worked && !data.locked && <Button variant="ghost" onClick={() => setSheet({ kind: 'fee' })}>שינוי</Button>}
          </div>
        </div>

        <div className="grid gap-2">
          <h4 className="text-sm font-bold">התורים של היום</h4>
          {!data.appointments.length && <p className="text-sm text-muted">אין תורים ביומן ביום הזה.</p>}
          <ul className="grid min-w-0 gap-2">
            {data.appointments.map((a) => {
              const off = notHeld(a.status);
              return (
                <li key={a.id} className={cx('min-w-0 rounded-2xl border border-line p-3', off ? 'bg-surface-2' : 'bg-surface')}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className={cx('min-w-0', off && 'text-muted')}>
                      <span className="me-2 font-bold"><Ltr>{hm(a.start)}</Ltr></span>
                      <strong dir="auto">{a.client || 'לקוח/ה'}</strong>
                      {a.service && <span className="block text-sm" dir="auto">{a.service}</span>}
                      <span className="mt-1 flex flex-wrap gap-1.5">
                        {a.card && <span className="rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-bold text-primary-text" title={a.card}>סדרה</span>}
                        {off && <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-bold text-ink-2">{APPT_STATUS_HE[a.status]}</span>}
                      </span>
                    </div>
                    {!data.locked && <Button variant="soft" onClick={() => setSheet({ kind: 'add', appt: a })}>+ סכום</Button>}
                  </div>
                  <Lines lines={linesOf(data.lines, a.id).filter((l) => !l.moved)} who={who} locked={data.locked} onCancel={(l) => setSheet({ kind: 'cancel', line: l })} />
                </li>
              );
            })}
          </ul>
        </div>

        {(() => {
          // a line whose appointment was moved to another day / practitioner after it was written: on its day, never hidden
          const moved = movedLines(data.lines, data.appointments);
          return moved.length > 0 && (
            <div className="grid gap-2">
              <h4 className="text-sm font-bold">תורים שהוזזו</h4>
              <p className="text-xs text-ink-2">התור עבר ליום או למטפלת אחרים אחרי שהסכום נרשם. השורה נשארת ביום שבו נרשמה.</p>
              <div className="rounded-2xl border border-line bg-surface p-3"><Lines lines={moved} who={who} locked={data.locked} showClient onCancel={(l) => setSheet({ kind: 'cancel', line: l })} /></div>
            </div>
          );
        })()}

        <div className="grid gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold">לקוחות שלא ביומן</h4>
            {!data.locked && <Button variant="soft" onClick={() => setSheet({ kind: 'add', appt: null })}>+ שורה</Button>}
          </div>
          {(() => {
            const extra = linesOf(data.lines, null);
            return extra.length ? <div className="rounded-2xl border border-line bg-surface p-3"><Lines lines={extra} who={who} locked={data.locked} showClient onCancel={(l) => setSheet({ kind: 'cancel', line: l })} /></div>
              : <p className="text-sm text-muted">מישהו התקשר ובא בלי תור? &quot;+ שורה&quot; עם השם.</p>;
          })()}
        </div>

        <TotalsBox totals={totals} who={who} title="סה״כ היום" />
      </>)}

      {sheet?.kind === 'add' && data && <AddLine staff={staff} day={day} appt={sheet.appt} who={who} onClose={() => setSheet(null)}
        onDone={() => { setSheet(null); say('השורה נרשמה'); void load(); }} />}
      {sheet?.kind === 'cancel' && <CancelLine line={sheet.line} onClose={() => setSheet(null)} onDone={() => { setSheet(null); say('השורה בוטלה'); void load(); }} />}
      {sheet?.kind === 'fee' && data && <FeeSheet staff={staff} day={day} fee={fee} onClose={() => setSheet(null)} onDone={() => { setSheet(null); say('דמי היום עודכנו'); void load(); }} />}
      {sheet?.kind === 'unwork' && (
        <ReasonSheet title="לבטל את יום העבודה?" body="דמי היום של התאריך הזה לא ייספרו בחודש. השורות של הכסף נשארות." action="ביטול יום העבודה"
          required={false} onClose={() => setSheet(null)} onSubmit={async (reason) => { const ok = await work(false, reason); if (ok) setSheet(null); return ok ? null : 'הפעולה נכשלה. נסו שוב.'; }} />
      )}
    </div>
  );
}

function LockedNote() {
  return <p role="note" className="rounded-xl bg-(--warn-soft) px-3 py-2 text-sm font-semibold text-warn">🔒 החודש אושר ונעול — אפשר רק לצפות.</p>;
}

function Lines({ lines, who, locked, showClient, onCancel }: { lines: LedgerLine[]; who: Who; locked: boolean; showClient?: boolean; onCancel: (l: LedgerLine) => void }) {
  if (!lines.length) return null;
  return (
    <ul className={cx('grid gap-1.5', !showClient && 'mt-2 border-t border-dashed border-line pt-2')}>
      {lines.map((l) => (
        <li key={l.id} className={cx('flex flex-wrap items-center justify-between gap-2 text-sm', l.cancelledAt && 'text-muted')}>
          <span className="min-w-0">
            <Ltr className={cx('font-bold', l.cancelledAt && 'line-through')}>{ilsAg(l.amount)}</Ltr>
            <span className="ms-1.5">{methodHe(l.method)}</span>
            <ReceiverTag r={l.receivedBy} who={who} />
            {showClient && l.client && <span className="ms-1.5" dir="auto">· {l.client}</span>}
            {l.note && <span className="ms-1.5 text-ink-2" dir="auto">· {l.note}</span>}
            {l.cancelledAt && <span className="ms-1.5 block text-xs">בוטלה{l.cancelReason ? `: ${l.cancelReason}` : ''}</span>}
          </span>
          {!l.cancelledAt && !locked && (
            <button type="button" className="min-h-11 px-2 text-sm font-semibold text-(--danger)" onClick={() => onCancel(l)}
              aria-label={`ביטול השורה ${ilsAg(l.amount)} ${methodHe(l.method)} — ${nameOf(l.receivedBy, who)}`}>ביטול</button>
          )}
        </li>
      ))}
    </ul>
  );
}

function TotalsBox({ totals, who, title, extra }: { totals: Totals; who: Who; title: string; extra?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-surface-2 p-3">
      <h4 className="mb-2 text-sm font-bold">{title}</h4>
      {extra}
      {!totals.count ? <p className="text-sm text-muted">עוד לא נרשם כסף.</p> : (
        <div className="grid gap-2 text-sm">
          {/* who received what — the practitioner, then the owner: the day's tracking of the money (both, even ₪0) */}
          {LEDGER_RECEIVERS.map((r) => {
            const t = totals.byReceiver[r];
            return (
              <div key={r} role="group" aria-label={`${nameOf(r, who)} קיבלה`} className="rounded-xl border border-line bg-surface p-2">
                <dl className="grid gap-1">
                  <div className="flex justify-between gap-2 font-bold"><dt dir="auto">{nameOf(r, who)} קיבלה</dt><dd><Ltr>{ilsAg(t.total)}</Ltr></dd></div>
                  {usedMethods(t).map((m) => (
                    <div key={m.id} className="flex justify-between gap-2 text-ink-2"><dt>{m.label}</dt><dd><Ltr>{ilsAg(t.byMethod[m.id])}</Ltr></dd></div>
                  ))}
                </dl>
              </div>
            );
          })}
          <dl className="grid gap-1">
            {usedMethods(totals).map((m) => (
              <div key={m.id} className="flex justify-between gap-2"><dt>{m.label}</dt><dd><Ltr className="font-semibold">{ilsAg(totals.byMethod[m.id])}</Ltr></dd></div>
            ))}
            <div className="mt-1 flex justify-between gap-2 border-t border-line pt-1.5 text-base font-extrabold"><dt>סה״כ שנלקח</dt><dd><Ltr>{ilsAg(totals.total)}</Ltr></dd></div>
          </dl>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- sheets --
function SheetHead({ id, title, onClose }: { id: string; title: string; onClose: () => void }) {
  return (
    <div className="mb-3 flex items-start justify-between gap-2">
      <h3 id={id} className="font-display text-lg font-extrabold">{title}</h3>
      <CloseButton onClick={onClose} />
    </div>
  );
}

function AddLine({ staff, day, appt, who, onClose, onDone }: { staff: string; day: string; appt: LedgerAppt | null; who: Who; onClose: () => void; onDone: () => void }) {
  // the line's id, fixed when the sheet opens: a retry after an answer lost on the way back is the same line
  const [id] = useState(() => crypto.randomUUID());
  const [client, setClient] = useState('');
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('');
  const [note, setNote] = useState('');
  // who received the money — the practitioner unless chosen otherwise; the choice is always on screen
  const [receivedBy, setReceivedBy] = useState<LedgerReceiver>('staff');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  async function save() {
    const draft = { appointmentId: appt?.id ?? null, client: appt ? appt.client : client, amount, method, note, receivedBy };
    const p = lineProblems(draft);
    if (p.length) { setErrors(p); return; }
    setBusy(true); setErrors([]);
    const r = await addLine({ id, staff, day, appointmentId: appt?.id ?? null, leadId: appt?.leadId ?? null, client: draft.client.trim(), amount: amount.trim(), method, note: note.trim(), receivedBy });
    setBusy(false);
    if (!r.ok) { setErrors([r.error]); return; }
    onDone();
  }
  return (
    <Modal open onClose={onClose} labelledBy="ledger-add-title">
      <SheetHead id="ledger-add-title" title={appt ? `סכום — ${appt.client || 'לקוח/ה'}` : 'שורה ללקוח/ה שלא ביומן'} onClose={onClose} />
      {appt && <p className="-mt-1 mb-3 text-sm text-ink-2"><Ltr>{hm(appt.start)}</Ltr>{appt.service ? ` · ${appt.service}` : ''}</p>}
      <div className="grid gap-1">
        {!appt && <Field label="שם הלקוח/ה"><Input value={client} maxLength={LEDGER_MAX_NAME} onChange={(e) => setClient(e.target.value)} dir="auto" autoComplete="off" /></Field>}
        <Field label="סכום ₪"><Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" dir="ltr" className="text-start" placeholder="0" autoComplete="off" /></Field>
        <RadioChips label="איך שולם" value={method} onChange={setMethod} options={LEDGER_METHODS.map((m) => ({ id: m.id, label: m.label }))} />
        <RadioChips label="מי קיבל/ה?" value={receivedBy} onChange={(v) => setReceivedBy(v as LedgerReceiver)}
          options={LEDGER_RECEIVERS.map((r) => ({ id: r, label: <span dir="auto">{nameOf(r, who)}</span> }))} />
        <Field label="הערה (לא חובה)"><Input value={note} maxLength={LEDGER_MAX_NOTE} onChange={(e) => setNote(e.target.value)} dir="auto" /></Field>
        {errors.length > 0 && <div role="alert" className="mb-2 text-sm text-(--danger)">{errors.map((e) => <p key={e}>{e}</p>)}</div>}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : 'רישום'}</Button>
          <Button variant="ghost" onClick={onClose}>ביטול</Button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * one choice of a few chips: a radio group named by its visible label (once — no second aria-label), one stop for Tab (the
 * chosen chip, else the first), the arrow keys move and choose (right-to-left: ← is the next one), Home / End
 */
function RadioChips({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { id: string; label: ReactNode }[] }) {
  const id = useId();
  const at = Math.max(0, options.findIndex((o) => o.id === value));
  function key(e: React.KeyboardEvent<HTMLDivElement>) {
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl';
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: rtl ? 1 : -1, ArrowRight: rtl ? -1 : 1 }[e.key];
    const n = options.length;
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : step === undefined ? null : (at + step + n) % n;
    if (next === null) return;
    e.preventDefault();
    onChange(options[next].id);
    (e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=radio]')[next])?.focus();
  }
  return (
    <div className="mb-4">
      <p id={id} className="mb-2 text-sm font-semibold text-ink-2">{label}</p>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-labelledby={id} onKeyDown={key}>
        {options.map((o, i) => (
          <Chip key={o.id} role="radio" aria-checked={value === o.id} on={value === o.id} tabIndex={i === at ? 0 : -1} onClick={() => onChange(o.id)}>{o.label}</Chip>
        ))}
      </div>
    </div>
  );
}

function ReasonSheet({ title, body, action, required, onClose, onSubmit }: {
  title: string; body: string; action: string; required: boolean; onClose: () => void; onSubmit: (reason: string) => Promise<string | null>;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    const p = reasonProblem(reason, required);
    if (p) { setError(p); return; }
    setBusy(true); setError(null);
    const e = await onSubmit(reason.trim());
    setBusy(false);
    if (e) setError(e);
  }
  return (
    <Modal open onClose={onClose} labelledBy="ledger-reason-title">
      <SheetHead id="ledger-reason-title" title={title} onClose={onClose} />
      <p className="mb-3 text-sm text-ink-2">{body}</p>
      <Field label={required ? 'סיבה' : 'סיבה (לא חובה)'}><Textarea value={reason} maxLength={LEDGER_MAX_REASON} onChange={(e) => setReason(e.target.value)} className="min-h-20" dir="auto" /></Field>
      {error && <p role="alert" className="mb-2 text-sm text-(--danger)">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void go()}>{busy ? <Spinner /> : action}</Button>
        <Button variant="ghost" onClick={onClose}>חזרה</Button>
      </div>
    </Modal>
  );
}

function CancelLine({ line, onClose, onDone }: { line: LedgerLine; onClose: () => void; onDone: () => void }) {
  return (
    <ReasonSheet title="ביטול שורה" body={`${ilsAg(line.amount)} · ${methodHe(line.method)}${line.client ? ` · ${line.client}` : ''} — השורה נשארת ברשימה, מסומנת "בוטלה", ולא נספרת.`}
      action="ביטול השורה" required={false} onClose={onClose}
      onSubmit={async (reason) => { const r = await cancelLine(line.id, reason); if (!r.ok) return r.error; onDone(); return null; }} />
  );
}

function FeeSheet({ staff, day, fee, onClose, onDone }: { staff: string; day: string; fee: number; onClose: () => void; onDone: () => void }) {
  const [value, setValue] = useState(String(fee / 100));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    const p = amountProblem(value, { zero: true, max: LEDGER_MAX_FEE }) ?? reasonProblem(reason, false);
    if (p) { setError(p); return; }
    setBusy(true); setError(null);
    const r = await setDayFee(staff, day, value.trim(), reason.trim());
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    onDone();
  }
  return (
    <Modal open onClose={onClose} labelledBy="ledger-fee-title">
      <SheetHead id="ledger-fee-title" title={`דמי היום — ${dayLabel(day)}`} onClose={onClose} />
      <p className="mb-3 text-sm text-ink-2">רק ליום הזה. ימים אחרים נשארים כמו שהם.</p>
      <Field label="דמי יום ₪"><Input value={value} onChange={(e) => setValue(e.target.value)} inputMode="decimal" dir="ltr" className="text-start" /></Field>
      <Field label="סיבה (לא חובה)"><Input value={reason} maxLength={LEDGER_MAX_REASON} onChange={(e) => setReason(e.target.value)} dir="auto" /></Field>
      {error && <p role="alert" className="mb-2 text-sm text-(--danger)">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : 'שמירה'}</Button>
        <Button variant="ghost" onClick={onClose}>ביטול</Button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------------------------------------------- a month --
function MonthLedger({ staff, staffName, month, today, me, onMonth, onDay, say }: {
  staff: string; staffName: string; month: string; today: string; me: LedgerMe; onMonth: (m: string) => void; onDay: (d: string) => void; say: (m: string) => void;
}) {
  const [data, setData] = useState<LedgerMonth | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reopen, setReopen] = useState(false);
  const [cancelling, setCancelling] = useState<LedgerLine | null>(null);
  const load = useCallback(async () => {
    const r = await loadLedgerMonth(staff, month);
    if (!r.ok) { setError(r.error); return; }
    setError(null); setData(r.data.month);
  }, [staff, month]);
  useEffect(() => { void load(); }, [load]);
  const thisMonth = monthOf(today);
  const who: Who = { staff: staffName, owner: data?.ownerLabel ?? me.ownerLabel };
  async function approve() {
    if (!window.confirm(`לאשר את ${monthLabel(month)}? אחרי האישור החודש נעול — תיקון רק בפתיחה מחדש עם סיבה.`)) return;
    setBusy(true);
    const r = await approveMonth(staff, month);
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    say('החודש אושר וננעל'); void load();
  }
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" aria-label="החודש הקודם" onClick={() => onMonth(shiftMonth(month, -1))}>→</Button>
        <p className="min-w-32 text-center font-semibold">{monthLabel(month)}</p>
        <Button variant="ghost" aria-label="החודש הבא" disabled={month >= thisMonth} onClick={() => onMonth(shiftMonth(month, 1))}>←</Button>
      </div>
      {error && <p role="alert" className="rounded-xl bg-(--warn-soft) px-3 py-2 text-sm text-warn">{error}</p>}
      {!data ? (!error && <div className="py-6 text-center"><Spinner /></div>) : (<>
        {data.locked && <LockedNote />}
        <TotalsBox totals={data.totals} who={who} title="סיכום החודש" extra={(
          <dl className="mb-2 grid gap-1 border-b border-line pb-2 text-sm">
            <div className="flex justify-between gap-2"><dt>ימי עבודה</dt><dd>{daysCount(data.count)}</dd></div>
            <div className="flex justify-between gap-2 font-semibold"><dt dir="auto">דמי יום (ל{who.owner})</dt><dd><Ltr>{ilsAg(data.fees)}</Ltr></dd></div>
          </dl>
        )} />

        <Block title="ימי עבודה" empty="לא נרשמו ימי עבודה בחודש הזה." items={data.days.map((d) => (
          <li key={d.date} className="flex items-center justify-between gap-2 text-sm">
            <button type="button" className="min-h-11 font-semibold text-primary-text" onClick={() => onDay(d.date)}>{dayLabel(d.date)}</button>
            <Ltr>{ilsAg(d.fee)}</Ltr>
          </li>
        ))} />

        <Block title="הכסף שנלקח" empty="לא נרשמו סכומים בחודש הזה." items={data.lines.map((l) => (
          <li key={l.id} className={cx('flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-1 text-sm', l.cancelledAt && 'text-muted')}>
            <span className="min-w-0"><span className="me-2"><Ltr className="text-ink-2">{dm(l.date)}</Ltr></span><span dir="auto">{l.client || 'לקוח/ה'}</span>
              {l.note && <span className="text-ink-2" dir="auto"> · {l.note}</span>}
              {l.cancelledAt && <span className="block text-xs">בוטלה{l.cancelReason ? `: ${l.cancelReason}` : ''}</span>}</span>
            <span className="flex flex-wrap items-center gap-x-1">
              <span><Ltr className={cx('font-semibold', l.cancelledAt && 'line-through')}>{ilsAg(l.amount)}</Ltr> {methodHe(l.method)}<ReceiverTag r={l.receivedBy} who={who} /></span>
              {!l.cancelledAt && !data.locked && (
                <button type="button" className="min-h-11 px-2 text-sm font-semibold text-(--danger)" onClick={() => setCancelling(l)}
                  aria-label={`ביטול השורה ${ilsAg(l.amount)} ${methodHe(l.method)} — ${nameOf(l.receivedBy, who)}`}>ביטול</button>
              )}
            </span>
          </li>
        ))} />

        <Block title="ניקובים מכרטיסיות (הבסיס להתחשבנות)" empty="אין ניקובים בחודש הזה." items={data.punches.map((p, i) => (
          <li key={`${p.date}-${i}`} className="flex flex-wrap justify-between gap-x-2 py-1 text-sm">
            <span><span className="me-2"><Ltr className="text-ink-2">{dm(p.date)}</Ltr></span><span dir="auto">{p.client}</span></span>
            <span className="text-ink-2" dir="auto">{p.card}</span>
          </li>
        ))} />

        {me.isOwner && (
          <div className="flex flex-wrap gap-2">
            {!data.approved && <Button variant="primary" disabled={busy || month > thisMonth} onClick={() => void approve()}>{busy ? <Spinner /> : 'אישור החודש'}</Button>}
            {data.approved && <Button variant="ghost" onClick={() => setReopen(true)}>פתיחה מחדש</Button>}
          </div>
        )}
      </>)}
      {cancelling && <CancelLine line={cancelling} onClose={() => setCancelling(null)} onDone={() => { setCancelling(null); say('השורה בוטלה'); void load(); }} />}
      {reopen && (
        <ReasonSheet title={`פתיחה מחדש — ${monthLabel(month)}`} body="אחרי הפתיחה אפשר לתקן שורות וימים. הסיבה נשמרת." action="פתיחה מחדש" required
          onClose={() => setReopen(false)} onSubmit={async (reason) => { const r = await reopenMonth(staff, month, reason); if (!r.ok) return r.error; setReopen(false); say('החודש נפתח מחדש'); void load(); return null; }} />
      )}
    </div>
  );
}

function Block({ title, empty, items }: { title: string; empty: string; items: ReactNode[] }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-3">
      <h4 className="mb-1 text-sm font-bold">{title}</h4>
      {items.length ? <ul className="grid divide-y divide-line">{items}</ul> : <p className="text-sm text-muted">{empty}</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------- settings --
function LedgerSettings({ me, practitioners, onSaved }: { me: LedgerMe; practitioners: { id: string; name: string }[]; onSaved: () => void | Promise<void> }) {
  const [fee, setFee] = useState(String(me.dayFee / 100));
  const [ids, setIds] = useState<string[]>(() => me.staff.map((s) => s.id));
  const [label, setLabel] = useState(me.ownerLabel);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useMemo(() => {
    const all = new Map(practitioners.map((p) => [p.id, p.name]));
    for (const s of me.staff) if (!all.has(s.id)) all.set(s.id, s.name);
    return [...all].map(([id, name]) => ({ id, name }));
  }, [practitioners, me.staff]);
  async function save() {
    const p = amountProblem(fee, { zero: true, max: LEDGER_MAX_FEE });
    if (p) { setError(p); return; }
    const lp = ownerLabelProblem(label);
    if (lp) { setError(lp); return; }
    // nobody checked would close "סגירת יום" for everyone, the owner too (only the SQL Editor could bring it back)
    if (!ids.length) { setError('סמנו לפחות מטפלת אחת — בלי מטפלת סגירת היום נסגרת לכולם.'); return; }
    setBusy(true); setError(null);
    const r = await saveLedgerSettings(fee.trim(), ids, label.trim());
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    await onSaved();
  }
  return (
    <div className="mt-2 grid gap-1 rounded-2xl border border-line bg-surface p-3">
      <Field label="דמי יום ₪ (ברירת מחדל ליום חדש)"><Input value={fee} onChange={(e) => setFee(e.target.value)} inputMode="decimal" dir="ltr" className="text-start" /></Field>
      <Field label="השם שלך בסגירת היום">
        <Input value={label} maxLength={OWNER_LABEL_MAX} onChange={(e) => setLabel(e.target.value)} dir="auto" autoComplete="off" aria-describedby="ledger-owner-label-hint" />
      </Field>
      <p id="ledger-owner-label-hint" className="-mt-2 mb-3 text-xs text-ink-2">כך יופיע השם ליד כסף שאת/ה קיבלת (למשל: שגית).</p>
      <fieldset className="mb-3">
        <legend className="mb-2 text-sm font-semibold text-ink-2">מי רושמת סגירת יום</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {list.map((s) => (
            <label key={s.id} className="flex min-h-11 items-center gap-2 rounded-xl border border-line px-3 text-sm">
              <input type="checkbox" className="h-5 w-5" checked={ids.includes(s.id)} onChange={(e) => setIds(e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id))} />
              <span dir="auto">{s.name}</span>
            </label>
          ))}
        </div>
        <p className="mt-1.5 text-xs text-ink-2">ימים שכבר נרשמו שומרים את דמי היום שלהם.</p>
      </fieldset>
      {error && <p role="alert" className="mb-2 text-sm text-(--danger)">{error}</p>}
      <div><Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? <Spinner /> : 'שמירת ההגדרות'}</Button></div>
    </div>
  );
}
