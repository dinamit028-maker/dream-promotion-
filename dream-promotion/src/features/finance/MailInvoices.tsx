'use client';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Button, Card, Field, Input, Select } from '@/components/ui/primitives';
import { EmptyState, Modal, Spinner } from '@/components/ui/feedback';
import { Copy, DownloadSimple, EnvelopeSimple } from '@/components/ui/Icon';
import { formatIL } from '@/lib/il-time';
import { useFinance } from './FinanceScreen';
import { LoadFailed, Note, Pill, todayIL, ddmmyyyy } from './ui';
import {
  AI_STATUS_LABEL, MAIL_CATEGORIES, MAIL_MIGRATION, NO_CATEGORY_LABEL, agorotText, canReread, categoryBars, foldersOf, ilsAgorot, isEstimate, isMonth,
  mailCategoryLabel, messageNote, monthLabel, readEdit, yearBars, zipFileName, type Bar, type EditForm, type Folder, type MailFile, type MailMessage, type MonthSummary,
} from './mail-invoices';
import {
  downloadZip, editFile, fileLink, hideFile, loadMonth, loadOverview, rereadFile, setupInbox, useMailInvoicesReady, type InboxView, type Overview,
} from './mail-invoices-data';

/**
 * 2.161.0 — "חשבוניות מהמייל" (/finance/mail-invoices, migration 20261228009600). An archive: the invoices forwarded to the
 * business's own address, by month → category, with a ZIP of a month and graphs. Nothing here creates an expense, a document or a
 * payment. Who: whoever sees the money reads (the module's gate — never a cashier or a calendar member); a money writer edits; only
 * the owner opens / replaces the address. The AI's values are "הערכה" until a person edited them.
 */
export const GMAIL_FILTER = 'has:attachment (חשבונית OR קבלה OR invoice OR receipt)';
const CURRENCIES = ['ILS', 'USD', 'EUR', 'GBP'];

export function MailInvoices() {
  const { params, go } = useFinance();
  const ready = useMailInvoicesReady();
  const month = params.get('month');
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    const r = await loadOverview();
    if (r.ok) setOv(r.data); else setError(r.code === 'not_ready' ? MAIL_MIGRATION : r.error);
  }, []);
  useEffect(() => { if (ready) void load(); }, [ready, load]);

  if (ready === null) return <div className="py-10 text-center"><Spinner /></div>;
  if (!ready) return <Note tone="warn">{MAIL_MIGRATION}</Note>;
  if (error) return <LoadFailed message={error} onRetry={() => void load()} />;
  if (!ov) return <div className="py-10 text-center"><Spinner /></div>;
  const open = (m: string | null) => go('mail', m ? { month: m } : {});
  return (
    <div className="stack-y-4">
      <p className="text-sm text-muted">ארכיון בלבד: החשבוניות שמגיעות במייל נשמרות כאן לפי חודש וקטגוריה. שום הוצאה או מסמך לא נוצרים מהן.</p>
      {!ov.configured && <Note tone="warn">קבלת חשבוניות מהמייל עוד לא מחוברת במערכת. כשהיא תחובר — תופיע כאן כתובת להעברה.</Note>}
      {ov.canSetup && ov.configured && <SetupCard inbox={ov.inbox} onChanged={(inbox) => setOv({ ...ov, inbox })} />}
      {month && isMonth(month)
        ? <MonthView month={month} summary={ov.summaries.find((s) => s.month === month)} canEdit={ov.canEdit} onBack={() => open(null)} onChanged={() => void load()} />
        : <Months summaries={ov.summaries} onOpen={open} hasInbox={Boolean(ov.inbox)} />}
    </div>
  );
}

// ---- the address and Gmail's steps (the owner) --------------------------------------------------------------------------------
function CopyButton({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button size="sm" variant="ghost" aria-label={label} onClick={async () => {
      try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 2000); } catch { setDone(false); }
    }}><Copy aria-hidden />{done ? 'הועתק' : 'העתקה'}</Button>
  );
}

function SetupCard({ inbox, onChanged }: { inbox: InboxView | null; onChanged: (i: InboxView | null) => void }) {
  const { fail, say } = useFinance();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const titleId = useId();
  const run = async (replace: boolean) => {
    setBusy(true);
    const r = await setupInbox(replace);
    setBusy(false); setAsking(false);
    if (!r.ok) { fail(r.error); return; }
    onChanged(r.data);
    say(replace ? 'נוצרה כתובת חדשה — הקודמת כבר לא מקבלת מיילים' : 'הכתובת מוכנה');
  };
  if (!inbox?.address) {
    return (
      <Card className="stack-y-3 p-4">
        <h2 className="font-bold">כתובת להעברת חשבוניות</h2>
        <p className="text-sm text-muted">לעסק מקבלים כתובת מייל משלו. מעבירים אליה מ-Gmail את החשבוניות של הספקים, והן נשמרות כאן.</p>
        <Button variant="primary" disabled={busy} onClick={() => void run(false)}>יצירת כתובת</Button>
      </Card>
    );
  }
  return (
    <Card className="stack-y-3 p-4">
      <h2 className="font-bold">הכתובת של העסק</h2>
      <div className="flex flex-wrap items-center gap-2">
        <bdi dir="ltr" className="min-w-0 break-all rounded-xl bg-surface-2 px-3 py-2 font-mono text-sm" data-testid="mail-address">{inbox.address}</bdi>
        <CopyButton value={inbox.address} label="העתקת הכתובת" />
      </div>
      {inbox.gmail && (
        <div className="rounded-2xl border border-primary/40 bg-primary-soft p-3 text-sm" role="status">
          <p className="font-bold">הגיע אישור מ-Gmail ({formatIL(inbox.gmail.at, { dateStyle: 'short', timeStyle: 'short' })})</p>
          {inbox.gmail.code && <p className="mt-1">קוד האישור: <bdi dir="ltr" className="font-mono text-base font-bold" data-testid="gmail-code">{inbox.gmail.code}</bdi></p>}
          {inbox.gmail.url && <p className="mt-1">או: <a href={inbox.gmail.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">אישור ההעברה באתר של Google</a></p>}
        </div>
      )}
      <details className="rounded-2xl bg-surface-2 p-3 text-sm" open={!inbox.gmail}>
        <summary className="min-h-11 cursor-pointer content-center font-semibold">איך מעבירים מ-Gmail — צעד אחרי צעד</summary>
        <ol className="mt-2 list-decimal stack-y-2 ps-5">
          <li>פותחים את Gmail במחשב ← גלגל השיניים ⚙ ← "הצגת כל ההגדרות" ← הלשונית "העברה ו-POP/IMAP".</li>
          <li>"הוספת כתובת להעברה" ← מדביקים את הכתובת שלמעלה ← "הבא" ← "המשך" ← "אישור".</li>
          <li>Gmail שולח קוד אישור לכתובת. תוך דקה או שתיים הוא מופיע כאן, בכרטיס הזה. מקלידים אותו ב-Gmail ← "אימות".</li>
          <li>לא מעבירים את כל המייל — רק חשבוניות: בשורת החיפוש של Gmail לוחצים על סמל האפשרויות ← בשדה "מכיל את המילים" מדביקים:
            <span className="mt-1 flex flex-wrap items-center gap-2"><bdi dir="ltr" className="break-all rounded-lg bg-surface px-2 py-1 font-mono text-xs">{GMAIL_FILTER}</bdi><CopyButton value={GMAIL_FILTER} label="העתקת המסנן" /></span>
          </li>
          <li>"יצירת מסנן" ← מסמנים "העברה אל" ← בוחרים את הכתובת ← "יצירת מסנן". מעכשיו כל חשבונית שמגיעה נשמרת כאן.</li>
        </ol>
      </details>
      <div><Button size="sm" variant="ghost" onClick={() => setAsking(true)}>כתובת חדשה</Button></div>
      <Modal open={asking} onClose={() => setAsking(false)} labelledBy={titleId}>
        <h2 id={titleId} className="text-lg font-bold">כתובת חדשה?</h2>
        <p className="mt-2 text-sm">הכתובת הנוכחית תפסיק לקבל מיילים מיד. אחרי זה צריך לעדכן ב-Gmail את ההעברה לכתובת החדשה (ולאשר שוב עם קוד).</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void run(true)}>כן, כתובת חדשה</Button>
          <Button variant="ghost" onClick={() => setAsking(false)}>ביטול</Button>
        </div>
      </Modal>
    </Card>
  );
}

// ---- bars (Hebrew, right to left; amounts in agorot) -----------------------------------------------------------------------
function Bars({ bars, label }: { bars: Bar[]; label: string }) {
  if (!bars.some((b) => b.totalAgorot > 0)) return <p className="text-sm text-muted">אין עדיין סכומים להצגה.</p>;
  return (
    <ul className="grid gap-1.5" aria-label={label}>
      {bars.map((b) => (
        <li key={b.key} className="grid grid-cols-[5.5rem_1fr_auto] items-center gap-2 text-sm">
          <span className="truncate">{b.label}</span>
          <span className="h-3 overflow-hidden rounded-full bg-surface-2" aria-hidden><span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(b.totalAgorot ? 2 : 0, b.pct)}%` }} /></span>
          <strong className="tabular-nums">{ilsAgorot(b.totalAgorot)}</strong>
        </li>
      ))}
    </ul>
  );
}

// ---- the months -------------------------------------------------------------------------------------------------------------
function Months({ summaries, onOpen, hasInbox }: { summaries: MonthSummary[]; onOpen: (m: string) => void; hasInbox: boolean }) {
  const last = summaries[0]?.month ?? todayIL().slice(0, 7);
  const [cat, setCat] = useState<string>('');
  const year = useMemo(() => yearBars(summaries, todayIL().slice(0, 7) > last ? todayIL().slice(0, 7) : last, cat || null), [summaries, last, cat]);
  if (!summaries.length) {
    return <EmptyState icon={<EnvelopeSimple />} title="עוד לא הגיעו חשבוניות" body={hasInbox ? 'כשתגיע חשבונית לכתובת של העסק — היא תופיע כאן, בחודש שלה.' : 'בעלי העסק יוצרים כתובת, ומעבירים אליה חשבוניות מ-Gmail.'} />;
  }
  return (
    <>
      <Card className="stack-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold">12 החודשים האחרונים</h2>
          <Select aria-label="קטגוריה בגרף" value={cat} onChange={(e) => setCat(e.target.value)} className="w-auto py-2 text-sm">
            <option value="">כל הקטגוריות</option>
            {MAIL_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            <option value="none">{NO_CATEGORY_LABEL}</option>
          </Select>
        </div>
        <Bars bars={year} label="סכום לפי חודש" />
        <p className="text-xs text-muted">הסכומים בשקלים, לפי מה שנקרא מהחשבוניות (הערכה עד שנבדק). חשבוניות במטבע אחר — לא בסכום.</p>
      </Card>
      <ul className="grid gap-2 sm:grid-cols-2" aria-label="חודשים">
        {summaries.map((s) => (
          <li key={s.month}>
            <button type="button" onClick={() => onOpen(s.month)} className="flex min-h-14 w-full items-center justify-between gap-2 rounded-2xl border border-line bg-surface p-3 text-start hover:border-primary">
              <span><strong className="block">{monthLabel(s.month)}</strong><span className="text-xs text-muted">{s.count} {s.count === 1 ? 'קובץ' : 'קבצים'}</span></span>
              <strong className="tabular-nums">{ilsAgorot(s.totalAgorot)}</strong>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---- a month ----------------------------------------------------------------------------------------------------------------
function MonthView({ month, summary, canEdit, onBack, onChanged }: { month: string; summary?: MonthSummary; canEdit: boolean; onBack: () => void; onChanged: () => void }) {
  const { fail, say } = useFinance();
  const [data, setData] = useState<{ files: MailFile[]; messages: MailMessage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<MailFile | null>(null);
  const [zipping, setZipping] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    const r = await loadMonth(month);
    if (r.ok) setData(r.data); else setError(r.error);
  }, [month]);
  useEffect(() => { void load(); }, [load]);
  const folders = useMemo(() => (data ? foldersOf(data.files) : []), [data]);
  const hidden = useMemo(() => (data ? data.files.filter((f) => f.hidden) : []), [data]);
  const zip = async (category: string | null) => {
    setZipping(category ?? 'all');
    const m = await downloadZip(month, category, zipFileName(month, category));
    setZipping(null);
    if (m) fail(m);
  };
  const changed = (f: MailFile | null) => { if (f && data) setData({ ...data, files: data.files.map((x) => (x.id === f.id ? f : x)) }); onChanged(); };
  const setHidden = async (f: MailFile, hide: boolean) => {
    const r = await hideFile(f.id, hide);
    if (!r.ok) { fail(r.error); return; }
    changed(r.data); say(hide ? 'סומן "לא חשבונית" — הוסתר מהתיקיות' : 'הוחזר לתיקיות');
  };
  const reread = async (f: MailFile) => {
    const r = await rereadFile(f.id);
    if (!r.ok) { fail(r.error); return; }
    changed(r.data ?? { ...f, aiStatus: 'pending' }); say('נשלח לקריאה מחדש — זה לוקח כמה דקות');
  };

  return (
    <div className="stack-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <button type="button" onClick={onBack} className="min-h-11 text-sm font-semibold text-primary underline">כל החודשים</button>
          <h2 className="text-lg font-bold">{monthLabel(month)}</h2>
        </div>
        {folders.length > 0 && <Button variant="primary" disabled={zipping !== null} onClick={() => void zip(null)}><DownloadSimple aria-hidden />{zipping === 'all' ? 'מכין…' : 'הורדת החודש'}</Button>}
      </div>
      {error && <LoadFailed message={error} onRetry={() => void load()} />}
      {!data && !error && <div className="py-6 text-center"><Spinner /></div>}
      {data && (
        <>
          {summary && (
            <Card className="stack-y-2 p-4">
              <h3 className="font-bold">לפי קטגוריה</h3>
              <Bars bars={categoryBars(summary)} label="סכום לפי קטגוריה" />
            </Card>
          )}
          {!folders.length && !data.messages.length && <p className="text-sm text-muted">אין קבצים בחודש הזה.</p>}
          {folders.map((g) => <FolderBox key={g.category ?? 'none'} folder={g} canEdit={canEdit} zipping={zipping === (g.category ?? 'none')}
            onZip={() => void zip(g.category ?? 'none')} onEdit={setEditing} onHide={(f) => void setHidden(f, true)} onReread={(f) => void reread(f)} />)}
          {hidden.length > 0 && (
            <details className="rounded-2xl border border-line p-3 text-sm">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">סומנו "לא חשבונית" ({hidden.length})</summary>
              <ul className="mt-2 grid gap-2">{hidden.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 truncate">{f.supplier ?? f.filename ?? 'קובץ'}</span>
                  <span className="flex gap-2"><OpenButton id={f.id} />{canEdit && <Button size="sm" variant="ghost" onClick={() => void setHidden(f, false)}>החזרה לתיקיות</Button>}</span>
                </li>
              ))}</ul>
            </details>
          )}
          {data.messages.length > 0 && (
            <Card className="stack-y-2 p-4">
              <h3 className="font-bold">מיילים בלי קובץ חדש</h3>
              <ul className="grid grid-cols-1 gap-2 text-sm">{data.messages.map((m) => (
                <li key={m.id} className="min-w-0 overflow-hidden rounded-xl bg-surface-2 p-2">
                  <span className="block truncate font-semibold"><bdi>{m.subject || '(בלי נושא)'}</bdi></span>
                  <span className="block truncate text-xs text-muted"><bdi dir="ltr">{m.from}</bdi> · {formatIL(m.receivedAt, { dateStyle: 'short', timeStyle: 'short' })}</span>
                  <span className="block text-xs">{m.reason === 'duplicate' && m.duplicates > 1 ? `${m.duplicates} הקבצים כבר נשמרו ממייל קודם (כפילות)` : messageNote(m)}</span>
                </li>
              ))}</ul>
            </Card>
          )}
        </>
      )}
      {editing && <EditDialog file={editing} onClose={() => setEditing(null)} onSaved={(f) => { setEditing(null); changed(f); say('נשמר'); }} />}
    </div>
  );
}

function OpenButton({ id }: { id: string }) {
  const { fail } = useFinance();
  return (
    <Button size="sm" variant="ghost" onClick={async () => {
      // the window opens in the click itself (a phone blocks one opened after a request); the 60-second link goes into it
      const w = window.open('', '_blank');
      const r = await fileLink(id);
      if (w && r.ok && r.data) w.location.href = r.data; else { w?.close(); if (!r.ok) fail(r.error); }
    }}>פתיחה</Button>
  );
}

function FolderBox({ folder, canEdit, zipping, onZip, onEdit, onHide, onReread }: {
  folder: Folder; canEdit: boolean; zipping: boolean; onZip: () => void; onEdit: (f: MailFile) => void; onHide: (f: MailFile) => void; onReread: (f: MailFile) => void;
}) {
  return (
    <details className="rounded-2xl border border-line bg-surface p-3" open>
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <span className="font-bold">📁 {folder.label} <span className="text-sm font-normal text-muted">· {folder.count}</span></span>
        <strong className="tabular-nums">{ilsAgorot(folder.totalAgorot)}{folder.otherCurrency ? <span className="text-xs font-normal text-muted"> + {folder.otherCurrency} במטבע אחר</span> : null}</strong>
      </summary>
      <ul className="mt-2 grid gap-2">
        {folder.files.map((f) => (
          <li key={f.id} className="rounded-xl bg-surface-2 p-2 text-sm" data-testid="mail-file">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0">
                <strong className="block truncate"><bdi>{f.supplier ?? (f.filename || 'ספק לא ידוע')}</bdi></strong>
                <span className="text-xs text-muted">{f.docDate ? ddmmyyyy(f.docDate) : 'בלי תאריך'}</span>
              </span>
              <span className="flex items-center gap-2">
                {isEstimate(f) && <Pill tone="info">הערכה</Pill>}
                <strong className="tabular-nums">{f.totalAgorot == null ? '—' : f.currency === 'ILS' ? ilsAgorot(f.totalAgorot) : <bdi dir="ltr">{agorotText(f.totalAgorot)} {f.currency}</bdi>}</strong>
              </span>
            </div>
            {f.aiStatus !== 'done' && <p className="mt-1 text-xs text-muted">{AI_STATUS_LABEL[f.aiStatus]}</p>}
            <div className="mt-1 flex flex-wrap gap-2">
              <OpenButton id={f.id} />
              {canEdit && <Button size="sm" variant="ghost" onClick={() => onEdit(f)}>עריכה</Button>}
              {canEdit && canReread(f) && <Button size="sm" variant="ghost" onClick={() => onReread(f)}>קריאה מחדש</Button>}
              {canEdit && <Button size="sm" variant="ghost" onClick={() => { if (confirm('לסמן שזו לא חשבונית? הקובץ יוסתר מהתיקיות, מההורדה ומהגרף (אפשר להחזיר).')) onHide(f); }}>לא חשבונית</Button>}
            </div>
          </li>
        ))}
      </ul>
      <div className="mt-2"><Button size="sm" variant="ghost" disabled={zipping} onClick={onZip}><DownloadSimple aria-hidden />{zipping ? 'מכין…' : 'הורדת התיקייה'}</Button></div>
    </details>
  );
}

const formOf = (f: MailFile): EditForm => ({ category: f.category ?? '', supplier: f.supplier ?? '', docDate: f.docDate ?? '', total: f.totalAgorot == null ? '' : agorotText(f.totalAgorot),
  currency: f.currency || 'ILS' });

function EditDialog({ file, onClose, onSaved }: { file: MailFile; onClose: () => void; onSaved: (f: MailFile | null) => void }) {
  const [f, setF] = useState(() => formOf(file));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const save = async () => {
    const r = readEdit(f, todayIL());
    if ('problem' in r) { setProblem(r.problem); return; }
    setBusy(true);
    const s = await editFile(file.id, f);
    setBusy(false);
    if (!s.ok) { setProblem(s.error); return; }
    onSaved(s.data);
  };
  return (
    <Modal open onClose={onClose} labelledBy={titleId}>
      <h2 id={titleId} className="text-lg font-bold">עריכת חשבונית</h2>
      {isEstimate(file) && <p className="mt-1 text-sm text-muted">הערכים נקראו אוטומטית — בודקים ומתקנים. אחרי שמירה הם כבר לא "הערכה", והקריאה האוטומטית לא תשנה אותם.</p>}
      <div className="mt-3 grid gap-3">
        <Field label="קטגוריה"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          <option value="">{NO_CATEGORY_LABEL}</option>
          {MAIL_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select></Field>
        <Field label="ספק"><Input value={f.supplier} maxLength={120} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></Field>
        <Field label="תאריך המסמך"><Input type="date" value={f.docDate} max={todayIL()} onChange={(e) => setF({ ...f, docDate: e.target.value })} /></Field>
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <Field label="סכום כולל"><Input inputMode="decimal" dir="ltr" value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></Field>
          <Field label="מטבע"><Select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>
            {[...new Set([...CURRENCIES, f.currency])].map((c) => <option key={c} value={c}>{c === 'ILS' ? '₪ שקל' : c}</option>)}
          </Select></Field>
        </div>
        <p className="text-xs text-muted">{mailCategoryLabel(f.category || null)} · {file.filename}</p>
      </div>
      {problem && <p role="alert" className="mt-3 text-sm font-semibold text-warn">{problem}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>שמירה</Button>
        <Button variant="ghost" onClick={onClose}>ביטול</Button>
      </div>
    </Modal>
  );
}
