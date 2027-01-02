'use client';
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Button, Card, Field, Input, PageHead, Select } from '@/components/ui/primitives';
import { EmptyState, Modal, Spinner } from '@/components/ui/feedback';
import { Copy, DownloadSimple, EnvelopeSimple } from '@/components/ui/Icon';
import { formatIL, israelParts } from '@/lib/il-time';
import {
  MAIL_CATEGORIES, MAIL_MIGRATION, NO_CATEGORY_LABEL, agorotText, aiStatusNote, canReread, changedFields, categoryBars, foldersOf, ilsAgorot, isEstimate, isMonth,
  bulkNote, changeText, compareMonths, lastMonths, fileDateText, leftOutText, shekelsShort, PRIVATE_CATEGORY, type MonthLeftOut, mailCategoryLabel, messageNote, monthLabel, readEdit, skippedNote, yearBars, zipFileName, type Bar, type EditForm, type Folder, type MailFile, type MailMessage,
  type MonthSummary, DOC_STATUS_LABEL, GMAIL_FILTER, GMAIL_LINK_FILTER, GMAIL_OLD_LINK_SEARCH, GMAIL_OLD_SEARCH, fileReviewNote, fileStatus, shortHost, messageToList, linkCanRetry, linkCanApprove, linkNote, linkOrigin, linkStatus,
  linksToShow, isOwnDocument, isPossibleDuplicate, possibleDuplicateOf, type DocStatus, type MailLink, yearTable, summaryYears, latestYearOf,
} from './mail-invoices';
import {
  deleteFile, downloadZip, editFile, fileLink, hideFile, loadMonth, loadOverview, markReviewed, notDuplicate, rereadAllFiles, rereadFile, retryLink, approveLink, bodyAgain, setupInbox, type InboxView, type Overview,
} from './data';

/**
 * 2.161.0 — "חשבוניות מהמייל" (/invoices, migration 20261228009600). An archive of its own — NOT the money's area (a business
 * without the money's module uses it too): the invoices forwarded to the business's own address, by month → category, a ZIP of a
 * month (to pass on to the accounting software) and graphs. Nothing here creates an expense, a document or a payment. Who: the
 * database's mail_invoice_role — owner / write / read (never a cashier, a calendar / agenda member or a member limited to
 * locations); write edits; only the owner opens / replaces the address. The AI's values are "הערכה" until a person checked them.
 */
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const todayIL = () => israelParts(Date.now()).date;
const ddmmyyyy = (d: string | null | undefined) => (d ? d.split('-').reverse().join('/') : '');
function Pill({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'info' }) {
  return <span className={cx('inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-bold', tone === 'info' ? 'bg-primary-soft text-primary-text' : 'bg-surface-2 text-muted')}>{children}</span>;
}
function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return <p className={cx('rounded-2xl p-3 text-sm', tone === 'warn' ? 'bg-warn/10 text-warn' : 'bg-surface-2 text-ink-2')}>{children}</p>;
}
function LoadFailed({ message, onRetry }: { message?: string | null; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-2xl bg-surface-2 p-4 text-center text-sm">
      <p className="font-semibold">{message || 'הנתונים לא נטענו.'}</p>
      <button type="button" onClick={onRetry} className="mt-2 min-h-11 rounded-full border border-line px-5 font-semibold">לנסות שוב</button>
    </div>
  );
}
/** a short line after an action ("נשמר") or what went wrong — the screen's own (not the money's) */
type Flash = { fail: (m: string) => void; say: (m: string) => void };
const FlashCtx = createContext<Flash>({ fail: () => {}, say: () => {} });
const useFlash = () => useContext(FlashCtx);

export { GMAIL_FILTER, GMAIL_LINK_FILTER, GMAIL_OLD_LINK_SEARCH, GMAIL_OLD_SEARCH };
/** a status of a document (Aviv's list) — "דרושה בדיקה ידנית" / "קישור פג תוקף" stand out */
/** a file's amount on a row ('' when none read) */
const amountOf = (f: MailFile) => (f.totalAgorot == null ? '' : f.currency === 'ILS' ? ilsAgorot(f.totalAgorot) : `${agorotText(f.totalAgorot)} ${f.currency}`);
function StatusPill({ s }: { s: DocStatus }) {
  const warn = s === 'review' || s === 'expired';
  return <span data-testid="mail-status" className={cx('inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-xs font-bold', warn ? 'bg-warn/10 text-warn' : s === 'kept' || s === 'downloaded' ? 'bg-ok/10 text-ok' : 'bg-surface-2 text-muted')}>{DOC_STATUS_LABEL[s]}</span>;
}
/** a Gmail search to copy */
function Search({ value, label }: { value: string; label: string }) {
  return <span className="mt-1 flex flex-wrap items-center gap-2"><bdi dir="ltr" className="break-all rounded-lg bg-surface px-2 py-1 font-mono text-xs">{value}</bdi><CopyButton value={value} label={label} /></span>;
}
const CURRENCIES = ['ILS', 'USD', 'EUR', 'GBP'];

export function MailInvoices() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const month = params.get('month');
  const [ov, setOv] = useState<Overview | null>(null);
  const [error, setError] = useState<{ text: string; notReady: boolean } | null>(null);
  const [flash, setFlash] = useState<{ text: string; bad: boolean } | null>(null);
  // 2.171.0 — the tab of the summaries card: here, so coming back from a month keeps it
  const [view, setView] = useState<InsightView>('months');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((text: string, bad: boolean) => {
    setFlash({ text, bad });
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(null), bad ? 8000 : 3500);
  }, []);
  const flashApi = useMemo<Flash>(() => ({ fail: (m) => show(m, true), say: (m) => show(m, false) }), [show]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  // a reload that fails after the screen is shown (a refresh while files are read, after an edit) keeps the screen — a short note only
  const shown = useRef(false);
  const load = useCallback(async () => {
    if (!shown.current) setError(null);
    const r = await loadOverview();
    if (r.ok) { shown.current = true; setOv(r.data); setError(null); return; }
    if (shown.current) { show('לא הצלחנו לעדכן את הסיכום — נסו שוב בעוד רגע.', true); return; }
    setError({ text: r.code === 'not_ready' ? MAIL_MIGRATION : r.error, notReady: r.code === 'not_ready' });
  }, [show]);
  useEffect(() => { void load(); }, [load]);
  const open = (m: string | null) => router.push(m ? `${pathname}?month=${m}` : pathname, { scroll: true });

  let body: ReactNode;
  if (error) body = error.notReady ? <Note tone="warn">{error.text}</Note> : <LoadFailed message={error.text} onRetry={() => void load()} />;
  else if (!ov) body = <div className="py-10 text-center"><Spinner /></div>;
  else body = (
    <div className="stack-y-4">
      {!ov.configured && <Note tone="warn">קבלת חשבוניות מהמייל עוד לא מחוברת במערכת. כשהיא תחובר — תופיע כאן כתובת להעברה.</Note>}
      {ov.canSetup && ov.configured && !(month && isMonth(month)) && <SetupCard inbox={ov.inbox} hasMail={ov.summaries.length > 0} onChanged={(inbox) => setOv({ ...ov, inbox })} />}
      {month && isMonth(month)
        ? <MonthView month={month} summary={ov.summaries.find((s) => s.month === month)} canEdit={ov.canEdit} canDelete={ov.canDelete} onBack={() => open(null)} onChanged={() => void load()} />
        : <Months summaries={ov.summaries} onOpen={open} hasInbox={Boolean(ov.inbox)} view={view} onView={setView} />}
      {/* 2.164.0 — low on the screen, the OWNER only (once in 24 hours): the files read before the update (no number, no type) read again */}
      {!(month && isMonth(month)) && ov.canDelete && ov.summaries.length > 0 && <RereadAll onDone={() => void load()} />}
    </div>
  );
  return (
    <FlashCtx.Provider value={flashApi}>
      <PageHead title="חשבוניות מהמייל" sub="החשבוניות שמעבירים למייל של העסק — לפי חודש וקטגוריה." />
      <p className="-mt-2 mb-4 text-sm text-muted" data-testid="mail-archive-line">שמור כאן לארכיון — אפשר להוריד ולהעביר לתוכנת הנהלת החשבונות</p>
      {body}
      {flash && (
        <p role={flash.bad ? 'alert' : 'status'} className={cx('fixed inset-x-3 bottom-20 z-50 mx-auto max-w-md rounded-2xl p-3 text-center text-sm font-semibold shadow-lg sm:bottom-6',
          flash.bad ? 'bg-red-600 text-white' : 'bg-ink text-surface')}>{flash.text}</p>
      )}
    </FlashCtx.Provider>
  );
}
// ---- 2.164.0: "קריאה מחדש של חשבוניות ישנות" (the owner) --------------------------------------------------------------------------
function RereadAll({ onDone }: { onDone: () => void }) {
  const { fail, say } = useFlash();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const run = async () => {
    setBusy(true);
    const r = await rereadAllFiles();
    setBusy(false); setAsking(false);
    if (!r.ok) { fail(r.error); return; }
    say(r.data.count === 1 ? 'נשלחה חשבונית אחת לקריאה מחדש' : `נשלחו ${r.data.count} חשבוניות לקריאה מחדש`);
    onDone();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted" data-testid="mail-reread-all">
      <span>חשבוניות שנקראו לפני העדכון בלי מספר חשבונית? אפשר לשלוח אותן לקריאה אוטומטית שוב (פעם ב-24 שעות).</span>
      <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>קריאה מחדש של חשבוניות ישנות</Button>
      <Modal open={asking} onClose={() => setAsking(false)} labelledBy={titleId}>
        <h2 id={titleId} className="text-lg font-bold">קריאה מחדש של חשבוניות ישנות?</h2>
        <p className="mt-2 text-sm">הקריאה האוטומטית תקרא שוב חשבוניות שנקראו לפני העדכון, כדי למלא מספר חשבונית וסוג מסמך ולזהות כפילויות. זה לוקח זמן — כ-4 חשבוניות כל 2 דקות. ערכים שמילאת ביד לא ישתנו.</p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy} onClick={() => void run()}>קריאה מחדש</Button>
          <Button variant="ghost" onClick={() => setAsking(false)}>ביטול</Button>
        </div>
      </Modal>
    </div>
  );
}

// ---- 2.164.0: the owner's "מחיקה" — for good, after a question -------------------------------------------------------------------
function DeleteButton({ file, onDelete, label = 'מחיקה' }: { file: MailFile; onDelete?: (f: MailFile) => void; label?: string }) {
  if (!onDelete) return null;
  return <Button size="sm" variant="ghost" className="text-(--danger)" onClick={() => onDelete(file)}>{label}</Button>;
}
function DeleteDialog({ file, onClose, onDeleted }: { file: MailFile; onClose: () => void; onDeleted: (f: MailFile) => void }) {
  const { fail } = useFlash();
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const run = async () => {
    setBusy(true);
    const r = await deleteFile(file.id);
    setBusy(false);
    if (!r.ok) { fail(r.error); onClose(); return; }
    onDeleted(file);
  };
  return (
    <Modal open onClose={onClose} labelledBy={titleId}>
      <h2 id={titleId} className="text-lg font-bold">למחוק את החשבונית לצמיתות?</h2>
      <p className="mt-2 text-sm">הקובץ יימחק מהארכיון ומהסיכומים. אם אותו קובץ יגיע שוב במייל — הוא לא ייקלט.</p>
      {/* which one — two lookalikes differ by the date, the number or the file's name */}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs" data-testid="mail-delete-which">
        <dt className="text-muted">ספק</dt><dd className="min-w-0 truncate"><bdi>{file.supplier ?? '—'}</bdi></dd>
        {amountOf(file) && <><dt className="text-muted">סכום</dt><dd><bdi dir="ltr">{amountOf(file)}</bdi></dd></>}
        {file.docDate && <><dt className="text-muted">תאריך</dt><dd>{fileDateText(file.docDate, ddmmyyyy)}</dd></>}
        {file.invoiceNumber && <><dt className="text-muted">מספר חשבונית</dt><dd className="min-w-0 truncate"><bdi dir="ltr">{file.invoiceNumber}</bdi></dd></>}
        <dt className="text-muted">קובץ</dt><dd className="min-w-0 truncate"><bdi dir="ltr">{file.filename || '—'}</bdi></dd>
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="ghost" className="text-(--danger)" disabled={busy} onClick={() => void run()}>מחיקה</Button>
        <Button variant="ghost" onClick={onClose}>ביטול</Button>
      </div>
    </Modal>
  );
}

// ---- the address and Gmail's steps (the owner) --------------------------------------------------------------------------------
/** `compact` (2.171.0) — the icon alone (the connected line on a phone); "הועתק" is still said (title and a live region) */
function CopyButton({ value, label, compact = false }: { value: string; label: string; compact?: boolean }) {
  const [done, setDone] = useState(false);
  return (
    <Button size="sm" variant="ghost" aria-label={label} title={compact ? (done ? 'הועתק' : 'העתקה') : undefined} className={compact ? 'shrink-0 px-3' : undefined} onClick={async () => {
      try { await navigator.clipboard.writeText(value); setDone(true); setTimeout(() => setDone(false), 2000); } catch { setDone(false); }
    }}><Copy aria-hidden />{compact ? <span className="sr-only" aria-live="polite">{done ? 'הועתק' : ''}</span> : done ? 'הועתק' : 'העתקה'}</Button>
  );
}

/** 2.171.0 — a step of the first connection: done ✓ / now (its explanation open) / later */
function Step({ n, state, title, doneSay = 'בוצע', children }: { n: number; state: 'done' | 'now' | 'later'; title: string; doneSay?: string; children?: ReactNode }) {
  return (
    <li className="flex gap-3" data-testid={`mail-step-${n}`} data-state={state}>
      <span aria-hidden="true" className={cx('grid h-7 w-7 shrink-0 place-items-center rounded-full text-sm font-bold',
        state === 'done' ? 'bg-primary text-white' : state === 'now' ? 'border-2 border-primary text-primary-text' : 'bg-surface-2 text-muted')}>{state === 'done' ? '✓' : n}</span>
      <div className="min-w-0 flex-1 stack-y-2 pt-0.5">
        <p className={cx('font-semibold', state === 'later' && 'text-muted')}>{title}<span className="sr-only">{state === 'done' ? ` — ${doneSay}` : state === 'now' ? ' — השלב הבא' : ''}</span></p>
        {children}
      </div>
    </li>
  );
}
function AddressLine({ address, compact = false }: { address: string; compact?: boolean }) {
  return (
    <div className={cx('flex items-center gap-2', compact ? 'min-w-0' : 'flex-wrap')}>
      <bdi dir="ltr" className="min-w-0 break-all rounded-xl bg-surface-2 px-3 py-2 font-mono text-sm" data-testid="mail-address">{address}</bdi>
      <CopyButton value={address} label="העתקת הכתובת" compact={compact} />
    </div>
  );
}
/** Gmail's confirmation mail (its code, and the link only when the mail is verified) */
function GmailConfirm({ gmail }: { gmail: NonNullable<InboxView['gmail']> }) {
  return (
    <div className="rounded-2xl border border-primary/40 bg-primary-soft p-3 text-sm" role="status">
      <p className="font-bold">הגיע אישור מ-<bdi>Gmail</bdi> ({formatIL(gmail.at, { dateStyle: 'short', timeStyle: 'short' })})</p>
      {gmail.code && <p className="mt-1">קוד האישור: <bdi dir="ltr" className="font-mono text-base font-bold" data-testid="gmail-code">{gmail.code}</bdi></p>}
      {gmail.verified && gmail.url
        ? <p className="mt-1">או: <a href={gmail.url} target="_blank" rel="noopener noreferrer" className="font-semibold underline">אישור ההעברה באתר של Google</a></p>
        : <p className="mt-1 text-xs" data-testid="gmail-unverified">לא הצלחנו לוודא שהמייל הזה באמת נשלח מ-Google, ולכן אין כאן קישור. בדקו את הקוד גם ב-Gmail, והקלידו אותו שם — רק אם ביקשתם להוסיף את הכתובת להעברה.</p>}
    </div>
  );
}
const GMAIL_ADD_STEPS = (
  <>
    <li>פותחים את Gmail במחשב ← גלגל השיניים ⚙ ← "הצגת כל ההגדרות" ← הלשונית "העברה ו-POP/IMAP".</li>
    <li>"הוספת כתובת להעברה" ← מדביקים את הכתובת של העסק ← "הבא" ← "המשך" ← "אישור".</li>
    <li>Gmail שולח קוד אישור לכתובת. תוך דקה או שתיים הוא מופיע כאן. מקלידים אותו ב-Gmail ← "אימות".</li>
  </>
);
function FilterSteps({ start }: { start: number }) {
  return (
    <>
      <ol className="list-decimal stack-y-2 ps-5 text-sm" start={start}>
        <li>לא מעבירים את כל המייל — רק חשבוניות, בשני מסננים. הראשון — חשבוניות שמגיעות בקישור ("להורדת המסמך"). מדביקים אותו קודם בשורת החיפוש של Gmail ← Enter, ובודקים שמופיעות רק חשבוניות וקבלות:
          <Search value={GMAIL_LINK_FILTER} label="העתקת המסנן הראשון" />
        </li>
        <li>אם מופיע משהו שהוא לא חשבונית (פרסומת, מסמך אישי) — לא ממשיכים, וכותבים לנו. אם הכול חשבוניות: סמל האפשרויות בשורת החיפוש ← "יצירת מסנן" ← מסמנים "העברה אל" ← בוחרים את הכתובת ← "יצירת מסנן".</li>
        <li>המסנן השני — חשבוניות שמגיעות כקובץ מצורף. אותו דבר: מדביקים בחיפוש, בודקים, ורק אז "יצירת מסנן" ← "העברה אל":
          <Search value={GMAIL_FILTER} label="העתקת המסנן השני" />
        </li>
        <li>מי שכבר יצר מסנן לפני כן: ב"הגדרות" ← "מסננים וכתובות חסומות" מוחקים את המסנן הישן, ויוצרים את שני אלה במקומו.</li>
      </ol>
      <p className="text-xs text-muted">חשבונית בקישור נשמרת רק מהאתר של תוכנת החשבוניות עצמה, ורק אם היא ברשימה שבדקנו. כל קישור אחר — "דרושה בדיקה ידנית", ולא נפתח.</p>
    </>
  );
}
function OldInvoicesHelp() {
  return (
    <div className="stack-y-2 text-sm" data-testid="mail-old-help">
      <p className="text-muted">המסננים ב-Gmail מעבירים רק מיילים חדשים. את החשבוניות של 4 החודשים האחרונים מעבירים פעם אחת — כל חיפוש בנפרד:</p>
      <ol className="list-decimal stack-y-2 ps-5">
        <li>פותחים את Gmail במחשב, ומדביקים בשורת החיפוש את החיפוש הראשון (חשבוניות בקישור):
          <Search value={GMAIL_OLD_LINK_SEARCH} label="העתקת החיפוש הראשון" />
        </li>
        <li>בודקים שברשימה רק חשבוניות. מסמנים את כל המיילים (תיבת הסימון שמעל הרשימה).</li>
        <li>לוחצים על ⋮ (עוד) ← "העבר כקובץ מצורף".</li>
        <li>בשדה "אל" מדביקים את הכתובת של העסק ← "שליחה".</li>
        <li>חוזרים על אותו דבר עם החיפוש השני (חשבוניות בקובץ מצורף):
          <Search value={GMAIL_OLD_SEARCH} label="העתקת החיפוש השני" />
        </li>
      </ol>
      <p className="text-xs text-muted">כל חשבונית נשמרת בנפרד, ואחרי הקריאה האוטומטית עוברת לחודש שלה. אם Gmail אומר שהקבצים גדולים מדי — מעבירים בכמה פעמים (למשל חודש בכל פעם). עד 200 מיילים בכל העברה. חשבונית שכבר נשמרה לא נשמרת שוב.</p>
    </div>
  );
}
type HelpTab = 'gmail' | 'old' | 'new';
const HELP_TABS: { key: HelpTab; label: string }[] = [{ key: 'gmail', label: 'חיבור Gmail' }, { key: 'old', label: 'חשבוניות ישנות' }, { key: 'new', label: 'כתובת חדשה' }];
/** a row of three tabs (one look for the summaries and the help) */
/**
 * a row of three tabs (one look for the summaries and the help) — the ARIA tabs pattern: one Tab stop (the chosen tab, tabIndex 0;
 * the others -1), the arrows move and choose (right to left: ArrowLeft = the next, ArrowRight = the one before; Home / End)
 */
function TabRow<K extends string>({ tabs, value, onChange, label, idBase, focusFirst = false }: { tabs: { key: K; label: string }[]; value: K; onChange: (k: K) => void; label: string; idBase: string; focusFirst?: boolean }) {
  const list = useRef<HTMLDivElement>(null);
  // the help window: the focus into it when it opens (its first tab) — this screen's own, the shared Modal does not move focus
  useEffect(() => { if (focusFirst) list.current?.querySelector<HTMLElement>('[role="tab"]')?.focus(); }, [focusFirst]);
  const keys = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.key === value), last = tabs.length - 1;
    const rtl = (list.current ? getComputedStyle(list.current).direction : 'rtl') === 'rtl';
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? last
      : e.key === (rtl ? 'ArrowLeft' : 'ArrowRight') ? (i + 1) % tabs.length : e.key === (rtl ? 'ArrowRight' : 'ArrowLeft') ? (i - 1 + tabs.length) % tabs.length : -1;
    if (to < 0) return;
    e.preventDefault();
    onChange(tabs[to].key);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
  };
  return (
    <div ref={list} className="grid grid-cols-3 rounded-xl bg-bg-2 p-1" role="tablist" aria-label={label} onKeyDown={keys}>
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" id={`${idBase}-tab-${t.key}`} aria-controls={`${idBase}-panel`} aria-selected={value === t.key} tabIndex={value === t.key ? 0 : -1} onClick={() => onChange(t.key)}
          className={cx('min-h-10 rounded-lg px-2 text-sm font-semibold', value === t.key ? 'bg-surface text-ink shadow-sm' : 'text-ink-2')}>{t.label}</button>
      ))}
    </div>
  );
}
const RECENT_GMAIL_MS = 48 * 3600_000;
/**
 * 2.171.0 — the business's address. Not yet connected (no address, or no mail has reached THIS address yet): three steps with
 * ✓ — the address, Gmail's confirmation (its code arrived — or a mail already did), the filters (✓ when a mail reached the
 * address). Connected: the label, then the address + a copy icon, and "עזרה והגדרות" (Gmail, old invoices, a new address — in a
 * window, out of the screen's way). "Connected" = `inbox.mailed` (the server: a mail, not Gmail's confirmation, to the ACTIVE
 * address) — so after "כתובת חדשה" the steps come back (step 2 now: Gmail's forwarding still goes to the old address). Never
 * Gmail's confirmation time (a business can be connected without one). An older server without the field: any summary.
 */
function SetupCard({ inbox, hasMail, onChanged }: { inbox: InboxView | null; hasMail: boolean; onChanged: (i: InboxView | null) => void }) {
  const { fail, say } = useFlash();
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [help, setHelp] = useState<HelpTab | null>(null);
  const titleId = useId();
  const tabsId = useId();
  const run = async (replace: boolean) => {
    // a double click: the second is stopped before the first's await (the state alone is a render late)
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const r = await setupInbox(replace);
    busyRef.current = false; setBusy(false);
    if (!r.ok) { fail(r.error); return; }
    setHelp(null);
    onChanged(r.data);
    say(replace ? 'נוצרה כתובת חדשה — הקודמת כבר לא מקבלת מיילים. עכשיו מוסיפים ב-Gmail את הכתובת החדשה.' : 'הכתובת מוכנה');
  };
  const mailed = inbox ? (inbox.mailed ?? hasMail) : false;
  const helpButton = (compact: boolean) => (
    <Button size="sm" variant="ghost" onClick={() => setHelp('gmail')} data-testid="mail-help" className={compact ? 'shrink-0 px-3' : undefined}>עזרה והגדרות</Button>
  );
  const helpWindow = inbox?.address && (
    <Modal open={help !== null} onClose={() => setHelp(null)} labelledBy={titleId} wide>
      <h2 id={titleId} className="text-lg font-bold">עזרה והגדרות — המייל של העסק</h2>
      <div className="mt-3 stack-y-3">
        <TabRow tabs={HELP_TABS} value={help ?? 'gmail'} onChange={setHelp} label="עזרה" idBase={tabsId} focusFirst />
        <div id={`${tabsId}-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${tabsId}-tab-${help ?? 'gmail'}`} className="stack-y-3 rounded-lg focus-visible:outline-2 focus-visible:outline-primary">
          {help === 'gmail' && <>
            {inbox.gmail && <GmailConfirm gmail={inbox.gmail} />}
            <ol className="list-decimal stack-y-2 ps-5 text-sm">{GMAIL_ADD_STEPS}</ol>
            <FilterSteps start={4} />
          </>}
          {help === 'old' && <OldInvoicesHelp />}
          {help === 'new' && <>
            <p className="text-sm">הכתובת הנוכחית תפסיק לקבל מיילים מיד:</p>
            <p><bdi dir="ltr" className="break-all rounded-lg bg-surface-2 px-2 py-1 font-mono text-sm" data-testid="mail-replace-old">{inbox.address}</bdi></p>
            <p className="text-sm">אחרי זה צריך לעדכן ב-Gmail את ההעברה לכתובת החדשה (ולאשר שוב עם קוד), ולבחור אותה במסננים.</p>
            <div>
              {/* its own button, not Button's ghost — the ghost's border-line wins over a border colour from outside (CLAUDE.md) */}
              <button type="button" disabled={busy} onClick={() => void run(true)} data-testid="mail-replace"
                className="inline-flex min-h-9 items-center justify-center rounded-full border border-(--danger) bg-surface px-4 text-sm font-semibold text-(--danger) transition-[background-color,opacity] hover:bg-surface-2 active:opacity-80 disabled:pointer-events-none disabled:opacity-50">כן, כתובת חדשה</button>
            </div>
          </>}
        </div>
        <div className="flex justify-end"><Button variant="ghost" onClick={() => setHelp(null)}>סגירה</Button></div>
      </div>
    </Modal>
  );
  // connected: the label, then the address + copy and "עזרה והגדרות" (two rows on a phone, one on a desktop); Gmail's code when
  // it came in the last two days (a new confirmation)
  if (inbox?.address && mailed) {
    const fresh = inbox.gmail && Date.now() - Date.parse(inbox.gmail.at) < RECENT_GMAIL_MS;
    return (
      <div data-testid="mail-setup" data-state="connected"><Card className="stack-y-3 p-3">
        {/* a phone: the label and "עזרה והגדרות" on the first row, the address + copy on the second; a desktop: one row (the
            order in the page — label, address, help — stays the reading and Tab order) */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="order-1 text-sm font-semibold">הכתובת של העסק</span>
          <div className="order-3 min-w-0 basis-full sm:order-2 sm:basis-auto"><AddressLine address={inbox.address} compact /></div>
          <div className="order-2 ms-auto sm:order-3">{helpButton(true)}</div>
        </div>
        {fresh && inbox.gmail && <GmailConfirm gmail={inbox.gmail} />}
        {helpWindow}
      </Card></div>
    );
  }
  const gmailIn = Boolean(inbox?.gmail);
  // step 2 is done when Gmail's code arrived, or a mail already reached the address (the forwarding works)
  const done = (n: 1 | 2 | 3) => (n === 1 ? Boolean(inbox?.address) : n === 2 ? gmailIn || mailed : mailed);
  const st = (n: 1 | 2 | 3): 'done' | 'now' | 'later' => {
    if (done(n)) return 'done';
    const first = !done(1) ? 1 : !done(2) ? 2 : 3;
    return first === n ? 'now' : 'later';
  };
  return (
    <div data-testid="mail-setup" data-state="steps"><Card className="stack-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">חיבור המייל של העסק</h2>
        {inbox?.address && helpButton(false)}
      </div>
      <p className="text-sm text-muted">לעסק כתובת מייל משלו. מעבירים אליה מ-Gmail את החשבוניות של הספקים, והן נשמרות כאן. שלושה שלבים, פעם אחת.</p>
      <ol className="stack-y-4">
        <Step n={1} state={st(1)} title={inbox?.address ? 'הכתובת של העסק' : 'יצירת כתובת'}>
          {inbox?.address ? <AddressLine address={inbox.address} /> : <div><Button variant="primary" disabled={busy} onClick={() => void run(false)}>יצירת כתובת</Button></div>}
        </Step>
        <Step n={2} state={st(2)} title={gmailIn && !mailed ? 'הקוד מ-Gmail הגיע — מקלידים אותו ב-Gmail' : 'הוספת הכתובת ב-Gmail'} doneSay={mailed ? 'בוצע' : 'הקוד הגיע'}>
          {inbox?.gmail && !mailed && <GmailConfirm gmail={inbox.gmail} />}
          {st(2) === 'now' && <>
            <ol className="list-decimal stack-y-2 ps-5 text-sm">{GMAIL_ADD_STEPS}</ol>
            <p className="text-xs text-muted" data-testid="mail-code-help">הקוד לא הגיע? בודקים שהכתובת הודבקה ב-Gmail בדיוק (בלי רווח), מחכים 2 דקות, ומנסים שוב "הוספת כתובת להעברה".</p>
          </>}
        </Step>
        <Step n={3} state={st(3)} title="מסננים ב-Gmail — רק חשבוניות">
          {st(3) === 'now' && <><FilterSteps start={1} /><p className="text-xs text-muted">השלב יסומן ✓ כשתגיע החשבונית הראשונה.</p></>}
        </Step>
      </ol>
      {helpWindow}
    </Card></div>
  );
}

// ---- bars (Hebrew, right to left; amounts in agorot) -----------------------------------------------------------------------
/**
 * 2.171.0 — one grid for all the rows (each row a subgrid): the amount's column is as wide as the widest amount in every row, so
 * a bar's 100% is the same length in all of them. `empty` — rows with no file: "—" (a screen reader: "אין"), never ₪0
 */
function Bars({ bars, label, empty }: { bars: Bar[]; label: string; empty?: ReadonlySet<string> }) {
  if (!bars.some((b) => b.totalAgorot !== 0)) return <p className="text-sm text-muted">אין עדיין סכומים להצגה.</p>;
  return (
    <ul className="grid grid-cols-[5.5rem_1fr_auto] gap-x-2 gap-y-1.5" aria-label={label}>
      {bars.map((b) => (
        <li key={b.key} className="col-span-3 grid grid-cols-subgrid items-center text-sm" data-testid="mail-bar">
          <span className="min-w-0 truncate">{b.label}</span>
          <span className="h-3 overflow-hidden rounded-full bg-surface-2" aria-hidden><span className={cx('block h-full rounded-full', b.totalAgorot < 0 ? 'bg-amber-500' : 'bg-primary')} style={{ width: `${Math.max(b.totalAgorot ? 2 : 0, b.pct)}%` }} /></span>
          {empty?.has(b.key) && b.totalAgorot === 0
            ? <span className="text-end"><span aria-hidden="true" className="text-muted">—</span><span className="sr-only">אין</span></span>
            : <strong className="text-end tabular-nums whitespace-nowrap">{ilsAgorot(b.totalAgorot)}</strong>}
        </li>
      ))}
    </ul>
  );
}

/** "3 קבצים · 2 מיילים בלי קובץ · 1 סומן 'לא חשבונית'" */
export function monthLine(s: MonthSummary): string {
  const parts = [`${s.count} ${s.count === 1 ? 'קובץ' : 'קבצים'}`];
  const n = (s.noFile ?? 0) + (s.failed ?? 0);
  if (n) parts.push(`${n} ${n === 1 ? 'מייל' : 'מיילים'} בלי קובץ`);
  if (s.hidden) parts.push(`${s.hidden} ${s.hidden === 1 ? 'סומן' : 'סומנו'} "לא חשבונית"`);
  if (s.pending) parts.push(`${s.pending} בקריאה…`);
  if (s.review) parts.push(`${s.review} לבדיקה ידנית`);
  if (s.duplicates) parts.push(`${s.duplicates} ${s.duplicates === 1 ? 'כפילות' : 'כפילויות'}`);
  return parts.join(' · ');
}

// ---- the months -------------------------------------------------------------------------------------------------------------
type InsightView = 'months' | 'compare' | 'year';
const INSIGHT_TABS: { key: InsightView; label: string }[] = [{ key: 'months', label: '12 חודשים' }, { key: 'compare', label: 'חודש מול חודש' }, { key: 'year', label: 'שנתי' }];
/** 2.171.0 — the three summaries in one card, a tab each (the months themselves right under it) */
function Insights({ summaries, view, onView }: { summaries: MonthSummary[]; view: InsightView; onView: (v: InsightView) => void }) {
  const id = useId();
  return (
    <div data-testid="mail-insights"><Card className="stack-y-3 p-4">
      <TabRow tabs={INSIGHT_TABS} value={view} onChange={onView} label="סיכומים" idBase={id} />
      <div id={`${id}-panel`} role="tabpanel" tabIndex={0} aria-labelledby={`${id}-tab-${view}`} className="rounded-lg focus-visible:outline-2 focus-visible:outline-primary">
        {view === 'months' && <LastMonths summaries={summaries} />}
        {view === 'compare' && <Compare summaries={summaries} />}
        {view === 'year' && <YearSummary summaries={summaries} />}
      </div>
    </Card></div>
  );
}
function LastMonths({ summaries }: { summaries: MonthSummary[] }) {
  const last = summaries[0]?.month ?? todayIL().slice(0, 7);
  const [cat, setCat] = useState<string>('');
  const year = useMemo(() => yearBars(summaries, todayIL().slice(0, 7) > last ? todayIL().slice(0, 7) : last, cat || null), [summaries, last, cat]);
  // the months of the bars with no file (of the category) — "—", never ₪0 (yearBars' numbers themselves unchanged)
  const empty = useMemo(() => {
    const by = new Map(summaries.map((s) => [s.month, s]));
    return new Set(year.filter((b) => { const s = by.get(b.key); return !s || !(cat ? s.byCategory[cat]?.count : s.count); }).map((b) => b.key));
  }, [summaries, year, cat]);
  return (
    <section className="stack-y-3" aria-label="12 החודשים האחרונים">
      <h2 className="sr-only">12 החודשים האחרונים</h2>
      <Select aria-label="קטגוריה בגרף" value={cat} onChange={(e) => setCat(e.target.value)} className="py-2 text-sm sm:max-w-xs">
        <option value="">כל הקטגוריות</option>
        {MAIL_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        <option value="none">{NO_CATEGORY_LABEL}</option>
      </Select>
      <Bars bars={year} label="סכום לפי חודש" empty={empty} />
      <p className="text-xs text-muted">בשקלים, לפי מה שנקרא מהחשבוניות. זיכוי — במינוס; מטבע אחר — לא בסכום.</p>
    </section>
  );
}
function Months({ summaries, onOpen, hasInbox, view, onView }: { summaries: MonthSummary[]; onOpen: (m: string) => void; hasInbox: boolean; view: InsightView; onView: (v: InsightView) => void }) {
  if (!summaries.length) {
    return <EmptyState icon={<EnvelopeSimple />} title="עוד לא הגיעו חשבוניות" body={hasInbox ? 'כשתגיע חשבונית לכתובת של העסק — היא תופיע כאן, בחודש שלה.' : 'בעלי העסק יוצרים כתובת, ומעבירים אליה חשבוניות מ-Gmail.'} />;
  }
  return (
    <>
      <Insights summaries={summaries} view={view} onView={onView} />
      <ul className="grid gap-2 sm:grid-cols-2" aria-label="חודשים">
        {summaries.map((s) => (
          <li key={s.month}>
            <button type="button" onClick={() => onOpen(s.month)} className="flex min-h-14 w-full items-center justify-between gap-2 rounded-2xl border border-line bg-surface p-3 text-start hover:border-primary">
              <span className="min-w-0"><strong className="block">{monthLabel(s.month)}</strong><span className="block text-xs text-muted">{monthLine(s)}</span></span>
              {/* every file of the month not read yet: no amount (its total is not known — never ₪0) */}
              <strong className="tabular-nums">{s.pending && s.pending >= s.count ? <span className="text-sm font-semibold text-muted">בקריאה…</span> : ilsAgorot(s.totalAgorot)}</strong>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

// ---- a year of one category (2.170.0) ---------------------------------------------------------------------------------------
const ADVERTISING = 'advertising';
function YearSummary({ summaries }: { summaries: MonthSummary[] }) {
  const thisYear = Number(todayIL().slice(0, 4));
  const years = useMemo(() => summaryYears(summaries, thisYear), [summaries, thisYear]);
  // "פרסום" first when any month has it (the owner's request), otherwise all; the year — the newest with a file of it (in January
  // this year is still empty)
  const [cat, setCat] = useState<string>(() => (summaries.some((s) => s.byCategory[ADVERTISING]?.count) ? ADVERTISING : ''));
  const [year, setYear] = useState(() => latestYearOf(summaries, cat || null, thisYear));
  const t = useMemo(() => yearTable(summaries, year, cat || null), [summaries, year, cat]);
  const star = (e: boolean) => (e ? <><span aria-hidden="true" title="כולל הערכה">*</span><span className="sr-only">כולל הערכה</span></> : null);
  const notIn = t.rows.filter((r) => r.pending || r.foreign);
  const name = cat ? mailCategoryLabel(cat === 'none' ? null : cat) : 'כל הקטגוריות';
  const max = Math.max(0, ...t.rows.map((r) => Math.abs(r.totalAgorot)));
  const shown = (r: (typeof t.rows)[number]) => r.has && (r.totalAgorot !== 0 || (!r.pending && !r.foreign));
  return (
    <section data-testid="mail-year" aria-label="סיכום שנתי" className="stack-y-3">
      <h2 className="sr-only">סיכום שנתי</h2>
      <div className="grid grid-cols-2 gap-2">
        <Select aria-label="קטגוריה בסיכום השנתי" value={cat} onChange={(e) => setCat(e.target.value)} className="py-2 text-sm" data-testid="mail-year-category">
          <option value="">כל הקטגוריות</option>
          {MAIL_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          <option value="none">{NO_CATEGORY_LABEL}</option>
        </Select>
        <Select aria-label="השנה" value={String(year)} onChange={(e) => setYear(Number(e.target.value))} className="py-2 text-sm" data-testid="mail-year-year">
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </Select>
      </div>
      <div className="rounded-2xl bg-surface-2 p-3" data-testid="mail-year-total">
        <p className="text-sm text-muted">סה״כ {name} {year}</p>
        <p className="font-display text-2xl font-bold tabular-nums" data-testid="mail-year-total-sum">{ilsAgorot(t.totalAgorot)}{star(t.estimate)}</p>
        <p className="text-xs text-muted" data-testid="mail-year-total-count">{t.count === 1 ? 'חשבונית אחת' : `${t.count} חשבוניות`}</p>
      </div>
      {/* one grid, a subgrid per row: the sum's column as wide as the widest — every bar's 100% the same length */}
      <ul className="grid grid-cols-[4.25rem_1fr_auto] gap-x-2 gap-y-1.5" aria-label={`${name} ${year} לפי חודשים`} data-testid="mail-year-months">
        {t.rows.map((r) => (
          <li key={r.month} className="col-span-3 grid grid-cols-subgrid items-center text-sm" data-testid="mail-year-row" data-count={shown(r) ? r.count : undefined}>
            <span className="min-w-0 truncate">{monthLabel(r.month).split(' ')[0]}</span>
            <span className="h-3 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
              {shown(r) && max > 0 && <span className={cx('block h-full rounded-full', r.totalAgorot < 0 ? 'bg-amber-500' : 'bg-primary')} style={{ width: `${Math.max(r.totalAgorot ? 2 : 0, Math.round((Math.abs(r.totalAgorot) / max) * 100))}%` }} />}
            </span>
            <span className="whitespace-nowrap text-end tabular-nums">
              {shown(r)
                ? <><strong>{ilsAgorot(r.totalAgorot)}</strong>{star(r.estimate)}<span className="ms-1.5 text-xs text-muted" data-testid="mail-year-count">{r.count === 1 ? 'חשבונית אחת' : `${r.count} חשבוניות`}</span></>
                : <><span aria-hidden="true" className="text-muted">—</span><span className="sr-only">אין</span></>}
            </span>
          </li>
        ))}
      </ul>
      {notIn.length > 0 && (
        <p className="text-xs text-muted" data-testid="mail-year-left-out">לא בסכום (בכל החודש): {notIn.map((r) => `${monthLabel(r.month).split(' ')[0]} — ${[r.pending ? `${r.pending} בקריאה` : '', r.foreign ? `${r.foreign} במטבע אחר` : ''].filter(Boolean).join(', ')}`).join(' · ')}</p>
      )}
      <details className="text-xs text-muted">
        <summary className="min-h-11 cursor-pointer content-center font-semibold">מה נספר?</summary>
        <p>{name}: בשקלים, לפי החודש של כל חשבונית. כפילויות, מה שסומן "לא חשבונית" וחשבוניות במטבע אחר — לא בסכום.{cat ? '' : ' קניות פרטיות — לא ב"כל הקטגוריות".'}{t.estimate ? ' * — כולל ערכים שנקראו אוטומטית ועוד לא נבדקו (הערכה).' : ''}</p>
      </details>
    </section>
  );
}

// ---- month vs month (2.162.0) -------------------------------------------------------------------------------------------------
/** "12/26" */
const shortMonth = (m: string) => `${m.slice(5)}/${m.slice(2, 4)}`;
const PRIVATE_LABEL = mailCategoryLabel(PRIVATE_CATEGORY);
function Compare({ summaries }: { summaries: MonthSummary[] }) {
  const today = todayIL().slice(0, 7);
  const choices = useMemo(() => [...new Set([today, ...summaries.map((s) => s.month)])].filter((m) => m <= today).sort().reverse().slice(0, 24), [summaries, today]);
  const [month, setMonth] = useState(today);
  const c = useMemo(() => compareMonths(summaries, month), [summaries, month]);
  const four = useMemo(() => lastMonths(summaries, month, 4), [summaries, month]);
  const tone = (d: number) => (Math.round(d / 100) === 0 ? 'text-muted' : d > 0 ? 'text-warn' : 'text-ok');
  const star = (e: boolean) => (e ? <span aria-label="כולל הערכה" title="כולל הערכה">*</span> : null);
  const NONE = 'אין נתונים';
  const five = four.months.length + 1;
  /** a month with no file: "אין נתונים", never ₪0; a change only between two months of data */
  const money = (has: boolean, v: number) => (has ? shekelsShort(v) : NONE);
  const change = (d: number) => (c.has.cur && c.has.prev ? changeText(d) : '—');
  const toneOf = (d: number) => (c.has.cur && c.has.prev ? tone(d) : 'text-muted');
  return (
    <section data-testid="mail-compare" aria-label="חודש מול חודש" className="stack-y-3">
      <h2 className="sr-only">חודש מול חודש</h2>
      <Select aria-label="החודש להשוואה" value={month} onChange={(e) => setMonth(e.target.value)} className="py-2 text-sm sm:max-w-xs">
        {choices.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
      </Select>
      {!c.rows.length && !c.private ? <p className="text-sm text-muted">אין עדיין סכומים ב{monthLabel(month)} או ב{monthLabel(c.prev)}.</p> : (
        <table className="w-full text-sm" aria-label={`${monthLabel(month)} מול ${monthLabel(c.prev)}`}>
          <thead><tr className="text-xs text-muted">
            <th scope="col" className="py-1 text-start font-normal">קטגוריה</th>
            <th scope="col" className="min-w-[4.5rem] whitespace-nowrap ps-2 py-1 text-end font-normal">{shortMonth(month)}</th>
            <th scope="col" className="min-w-[4.5rem] whitespace-nowrap ps-2 py-1 text-end font-normal">{shortMonth(c.prev)}</th>
            <th scope="col" className="ps-2 py-1 text-end font-normal">שינוי</th>
          </tr></thead>
          <tbody>
            {/* a month of private purchases only: the business's total is ₪0 — said, and the private line under it */}
            {!c.rows.length && <tr className="border-t border-line"><td colSpan={4} className="py-1.5 text-start text-muted">אין הוצאות עסק</td></tr>}
            {c.rows.map((r) => (
              <tr key={r.key} className="border-t border-line">
                <th scope="row" className="max-w-[6rem] truncate py-1.5 text-start font-normal">{r.label}{star(r.estimate)}</th>
                <td className="whitespace-nowrap ps-3 py-1.5 text-end tabular-nums">{money(c.has.cur, r.cur)}</td>
                <td className="whitespace-nowrap ps-3 py-1.5 text-end tabular-nums text-muted">{money(c.has.prev, r.prev)}</td>
                <td className={cx('ps-3 py-1.5 text-end tabular-nums whitespace-nowrap', toneOf(r.diff))}>{change(r.diff)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-line font-bold" data-testid="mail-compare-total">
              <th scope="row" className="py-1.5 text-start">סה״כ{star(c.total.estimate)}</th>
              <td className="whitespace-nowrap ps-3 py-1.5 text-end tabular-nums">{money(c.has.cur, c.total.cur)}</td>
              <td className="whitespace-nowrap ps-3 py-1.5 text-end tabular-nums text-muted">{money(c.has.prev, c.total.prev)}</td>
              <td className={cx('ps-3 py-1.5 text-end tabular-nums whitespace-nowrap', toneOf(c.total.diff))}>{change(c.total.diff)}</td>
            </tr>
            {c.private && (
              <tr className="text-muted" data-testid="mail-compare-private">
                <th scope="row" className="py-1.5 text-start font-normal">{PRIVATE_LABEL} — לא בסה״כ{star(c.private.estimate)}</th>
                <td className="whitespace-nowrap ps-3 py-1.5 text-end tabular-nums">{money(c.has.cur, c.private.cur)}</td>
                <td className="whitespace-nowrap ps-3 py-1.5 text-end tabular-nums">{money(c.has.prev, c.private.prev)}</td>
                <td className="ps-3 py-1.5 text-end tabular-nums whitespace-nowrap">{change(c.private.diff)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {[[month, c.leftOut.cur], [c.prev, c.leftOut.prev]].map(([m, l]) => {
        const t = leftOutText(l as MonthLeftOut);
        return t ? <p key={m as string} className="text-xs text-muted" data-testid="mail-compare-left-out">{monthLabel(m as string)}: {t}</p> : null;
      })}
      {(four.rows.length > 0 || four.privateValues) && (
        <details className="rounded-2xl bg-surface-2 p-3 text-sm">
          <summary className="min-h-11 cursor-pointer content-center font-semibold">4 חודשים</summary>
          <table className="mt-2 w-full text-xs" aria-label="4 חודשים לפי קטגוריה">
            <thead><tr className="text-muted">
              <th scope="col" className="py-1 text-start font-normal">קטגוריה</th>
              {four.months.map((m) => <th key={m} scope="col" className="whitespace-nowrap ps-2 py-1 text-end font-normal">{shortMonth(m)}</th>)}
            </tr></thead>
            <tbody>
              {!four.rows.length && <tr className="border-t border-line"><td colSpan={five} className="py-1 text-start text-muted">אין הוצאות עסק</td></tr>}
              {four.rows.map((r) => (
                <tr key={r.key} className="border-t border-line">
                  <th scope="row" className="max-w-[5.5rem] truncate py-1 text-start font-normal">{r.label}{star(r.estimate)}</th>
                  {r.values.map((v, i) => <td key={four.months[i]} className="whitespace-nowrap ps-2 py-1 text-end tabular-nums">{four.has[i] ? shekelsShort(v) : <><span aria-hidden="true">—</span><span className="sr-only">{NONE}</span></>}</td>)}
                </tr>
              ))}
              <tr className="border-t-2 border-line font-bold">
                <th scope="row" className="py-1 text-start">סה״כ{star(four.totalEstimate)}</th>
                {four.totals.map((v, i) => <td key={four.months[i]} className="whitespace-nowrap ps-2 py-1 text-end tabular-nums">{four.has[i] ? shekelsShort(v) : <><span aria-hidden="true">—</span><span className="sr-only">{NONE}</span></>}</td>)}
              </tr>
              {four.privateValues && (
                <tr className="text-muted">
                  <th scope="row" className="py-1 text-start font-normal">{PRIVATE_LABEL} — לא בסה״כ</th>
                  {four.privateValues.map((v, i) => <td key={four.months[i]} className="whitespace-nowrap ps-2 py-1 text-end tabular-nums">{four.has[i] ? shekelsShort(v) : <><span aria-hidden="true">—</span><span className="sr-only">{NONE}</span></>}</td>)}
                </tr>
              )}
              {four.leftOut.some((l) => l.foreign || l.pending) && (
                <tr className="text-muted">
                  <th scope="row" className="py-1 text-start font-normal">לא בסכום</th>
                  {four.leftOut.map((l, i) => <td key={four.months[i]} className="ps-2 py-1 text-end">{[l.foreign ? `${l.foreign} מט״ח` : '', l.pending ? `${l.pending} בקריאה` : ''].filter(Boolean).join(' ') || '—'}</td>)}
                </tr>
              )}
            </tbody>
          </table>
        </details>
      )}
      <details className="text-xs text-muted">
        <summary className="min-h-11 cursor-pointer content-center font-semibold">מה נספר?</summary>
        <p>רק חשבוניות שנקראו ויש להן סכום בשקלים, מעוגל לשקל — חשבוניות במטבע אחר לא בסכום; קניות פרטיות לא בסה״כ; "אין נתונים" (בטבלת 4 החודשים: —) — חודש בלי חשבוניות. ▲ — הוצאתם יותר, ▼ — פחות.{c.total.estimate || four.rows.some((r) => r.estimate) ? ' * — כולל ערכים שנקראו אוטומטית ועוד לא נבדקו (הערכה).' : ''}</p>
      </details>
    </section>
  );
}

// ---- a month ----------------------------------------------------------------------------------------------------------------
const READING_POLL_MS = 20_000;
const READING_POLLS = 15;

function MonthView({ month, summary, canEdit, canDelete, onBack, onChanged }: { month: string; summary?: MonthSummary; canEdit: boolean; canDelete: boolean; onBack: () => void; onChanged: () => void }) {
  const { fail, say } = useFlash();
  const [data, setData] = useState<{ files: MailFile[]; messages: MailMessage[]; links: MailLink[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<MailFile | null>(null);
  const [zipping, setZipping] = useState<string | null>(null);
  // 2.164.0: the file the owner asked to delete (the question open); none for anyone else
  const [deleting, setDeleting] = useState<MailFile | null>(null);
  const onDelete = canDelete ? setDeleting : undefined;
  const load = useCallback(async () => {
    setError(null);
    const r = await loadMonth(month);
    if (r.ok) setData(r.data); else setError(r.error);
  }, [month]);
  useEffect(() => { void load(); }, [load]);
  // not read yet: apart ("בקריאה…" — no amount, no folder), in the month received until the AI reads the document's date
  const reading = useMemo(() => (data ? data.files.filter((f) => !f.hidden && !f.duplicateOf && f.aiStatus === 'pending') : []), [data]);
  const folders = useMemo(() => (data ? foldersOf(data.files.filter((f) => f.aiStatus !== 'pending')) : []), [data]);
  // while files are being read: asked again every 20 seconds (a file whose date is another month leaves this one) — not while the
  // tab is hidden, and at most READING_POLLS times (≈5 minutes); then "רענון" asks again by hand and starts the count over
  const [polls, setPolls] = useState(0);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    on();
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  useEffect(() => { setPolls(0); }, [month]);
  const refresh = useCallback(async () => {
    const r = await loadMonth(month);
    if (r.ok) { setData(r.data); onChanged(); }
  }, [month, onChanged]);
  useEffect(() => {
    // links waiting for the timer too ("ממתין להורדה")
    const waiting = reading.length > 0 || (data?.links ?? []).some((l) => l.status === 'pending' || l.status === 'downloading');
    if (!waiting || !visible || polls >= READING_POLLS) return;
    const t = setTimeout(() => { setPolls((n) => n + 1); void refresh(); }, READING_POLL_MS);
    return () => clearTimeout(t);
  }, [reading, data, visible, polls, refresh]);
  const hidden = useMemo(() => (data ? data.files.filter((f) => f.hidden) : []), [data]);
  // 2.163.0: the same document as an older file — apart, out of the sums and the ZIP; the links not downloaded (host only)
  const dups = useMemo(() => (data ? data.files.filter((f) => !f.hidden && f.duplicateOf) : []), [data]);
  const own = useMemo(() => (data ? data.files.filter((f) => !f.hidden && !f.duplicateOf && isOwnDocument(f)) : []), [data]);
  // 2.164.0 (9900): "ייתכן שזו כפילות" — each with the other file it may be (found among this month's files; none — not loaded)
  const possible = useMemo(() => (data ? data.files.filter((f) => !f.hidden && !f.duplicateOf && isPossibleDuplicate(f)).map((f) => ({ f, other: possibleDuplicateOf(f, data.files) })) : []), [data]);
  const deleted = async (f: MailFile) => {
    setDeleting(null);
    setData((d) => (d ? { ...d, files: d.files.filter((x) => x.id !== f.id) } : d));
    say('נמחק');
    // the database may have changed others (a duplicate of it, a link) — the month and the sums again
    const r = await loadMonth(month);
    if (r.ok) setData(r.data);
    onChanged();
  };
  const different = async (f: MailFile) => {
    const r = await notDuplicate(f.id);
    if (!r.ok) { fail(r.error); return; }
    changed(r.data); say('סומן "חשבונית אחרת" — נשארת בתיקייה ובסכומים');
  };
  const reviewed = async (f: MailFile) => {
    const r = await markReviewed(f.id);
    if (!r.ok) { fail(r.error); return; }
    changed(r.data); say('סומן "נבדק" — הקובץ נכנס לתיקייה שלו ולסכומים');
  };
  const links = useMemo(() => (data ? linksToShow(data.links) : []), [data]);
  // a link-only mail is in "חשבוניות בקישור" — not again in "מיילים בלי קובץ חדש" (messageToList)
  const listed = useMemo(() => (data ? data.messages.filter(messageToList) : []), [data]);
  const retry = async (l: MailLink) => {
    const r = await retryLink(l.id);
    if (!r.ok) { fail(r.error); return; }
    say('נשלח להורדה שוב — זה לוקח כמה דקות');
    void refresh();
  };
  const [approving, setApproving] = useState<string | null>(null);
  const approve = async (l: MailLink) => {
    if (approving) return;
    setApproving(l.id);
    const r = await approveLink(l.id);
    if (!r.ok) { setApproving(null); fail(r.error); return; }
    say('אושר — החשבונית תורד ותיקרא בדקות הקרובות');
    // the button stays locked until the list shows the link pending (a second tap never answers "כבר טופל")
    await refresh();
    setApproving(null);
  };
  const [bodying, setBodying] = useState<string | null>(null);
  const saveBody = async (m: MailMessage) => {
    if (bodying) return;
    setBodying(m.id);
    const r = await bodyAgain(m.id);
    if (!r.ok) { setBodying(null); fail(r.error); return; }
    say('נשמר לטיפול — הקבלה תישמר כ-PDF ותיקרא בדקות הקרובות');
    await refresh();
    setBodying(null);
  };
  const keepApart = async (f: MailFile) => {
    const r = await notDuplicate(f.id);
    if (!r.ok) { fail(r.error); return; }
    changed(r.data); say('סומן "לא כפילות" — הקובץ חזר לתיקייה שלו');
  };
  const zip = async (category: string | null) => {
    setZipping(category ?? 'all');
    const m = await downloadZip(month, category, zipFileName(month, category));
    setZipping(null);
    if (m) fail(m);
  };
  // a file whose date moved it to another month leaves this month at once (the database moved it — month by the document's date)
  const changed = (f: MailFile | null) => {
    if (f && data) setData({ ...data, files: f.month && f.month !== month ? data.files.filter((x) => x.id !== f.id) : data.files.map((x) => (x.id === f.id ? f : x)) });
    onChanged();
  };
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
        {(folders.length > 0 || reading.length > 0) && <Button variant="primary" disabled={zipping !== null} onClick={() => void zip(null)}><DownloadSimple aria-hidden />{zipping === 'all' ? 'מכין…' : 'הורדת החודש'}</Button>}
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
          {reading.length > 0 && (
            <section data-testid="mail-reading" aria-label="בקריאה"><Card className="stack-y-2 p-4">
              <h3 className="font-bold">בקריאה… ({reading.length})</h3>
              <p className="text-xs text-muted">הקריאה האוטומטית לוקחת כמה דקות. אחרי שהתאריך שבחשבונית נקרא, הקובץ עובר לחודש של החשבונית ולתיקייה שלו.</p>
              {/* 2.164.0: "קריאה מחדש של חשבוניות ישנות" — files read before are here again (out of their folders and sums) until read */}
              {reading.some((f) => f.aiAt) && (
                <p className="text-xs text-muted" data-testid="mail-reading-again">חלק מהחשבוניות כאן נקראות שוב (קריאה מחדש). עד שהקריאה תסתיים הן לא בתיקיות ולא בסכומים — ואז יחזרו אליהם.</p>
              )}
              {polls >= READING_POLLS && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                  <span>הדף הפסיק להתעדכן לבד.</span>
                  <Button size="sm" variant="ghost" onClick={() => { setPolls(0); void refresh(); }}>רענון</Button>
                </div>
              )}
              {/* still a file of the archive: opened, filled by hand (a person's value wins over the reading — edited_fields) or hidden */}
              <ul className="grid grid-cols-1 gap-2">{reading.map((f) => (
                <FileItem key={f.id} file={f} reading canEdit={canEdit} onEdit={setEditing} onHide={(x) => void setHidden(x, true)} onReread={(x) => void reread(x)} onDelete={onDelete} />
              ))}</ul>
            </Card></section>
          )}
          {links.length > 0 && (
            <section data-testid="mail-links" aria-label="חשבוניות בקישור"><Card className="stack-y-2 p-4">
              <h3 className="font-bold">חשבוניות בקישור ({links.length})</h3>
              <p className="text-xs text-muted">מיילים שהחשבונית בהם היא קישור ולא קובץ. מוצג רק שם האתר — לא הקישור עצמו. מה שלא ירד אוטומטית — פותחים את המייל המקורי ב-Gmail.</p>
              <ul className="grid grid-cols-1 gap-2 text-sm">{links.map((l) => {
                const m = data.messages.find((x) => x.id === l.messageId);
                const o = linkOrigin(l, m?.subject);
                return (
                  <li key={l.id} className="min-w-0 overflow-hidden rounded-xl bg-surface-2 p-2" data-testid="mail-link">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <bdi dir="ltr" className="min-w-0 break-all font-mono text-xs font-semibold" data-testid="mail-link-host" title={l.host}>{shortHost(l.host)}</bdi>
                      <StatusPill s={linkStatus(l)} />
                    </div>
                    {o.sender && <span className="block truncate text-xs font-semibold" data-testid="mail-link-sender">מאת: <bdi>{o.sender}</bdi></span>}
                    {(m || o.subject) && <span className="block truncate text-xs text-muted"><bdi data-testid="mail-link-subject">{o.subject || '(בלי נושא)'}</bdi>{m && <> · <span className="tabular-nums">{formatIL(m.receivedAt, { dateStyle: 'short' })}</span></>}</span>}
                    {linkNote(l) && <span className="block text-xs">{linkNote(l)}</span>}
                    {canEdit && linkCanRetry(l) && <div className="mt-1"><Button size="sm" variant="ghost" onClick={() => void retry(l)}>נסה שוב</Button></div>}
                    {canDelete && linkCanApprove(l) && l.confirmedHost && (
                      <div className="mt-1 stack-y-1" data-testid="mail-link-approve">
                        <p className="text-xs text-muted">אם בדקתם במייל המקורי שהחשבונית באמת מהספק הזה — אפשר לאשר, והמערכת תוריד אותה מהאתר של הספק ותבדוק אותה כמו כל חשבונית.</p>
                        <Button size="sm" variant="primary" disabled={approving !== null} onClick={() => void approve(l)}>{approving === l.id ? 'שולח…' : 'הורדת החשבונית'}</Button>
                      </div>
                    )}
                  </li>
                );
              })}</ul>
            </Card></section>
          )}
          {!folders.length && !reading.length && !listed.length && !links.length && !own.length && !dups.length && !hidden.length && <p className="text-sm text-muted">אין קבצים בחודש הזה.</p>}
          {folders.map((g) => <FolderBox key={g.category ?? 'none'} folder={g} canEdit={canEdit} zipping={zipping === (g.category ?? 'none')}
            onZip={() => void zip(g.category ?? 'none')} onEdit={setEditing} onHide={(f) => void setHidden(f, true)} onReread={(f) => void reread(f)} onReviewed={(f) => void reviewed(f)} onDelete={onDelete} />)}
          {own.length > 0 && (
            <section data-testid="mail-own" aria-label="מסמכים שהעסק הוציא"><Card className="stack-y-2 p-4">
              <h3 className="font-bold">מסמכים שהעסק הוציא — לבדיקה ({own.length})</h3>
              <p className="text-xs text-muted">מספר העוסק במסמך הוא של העסק עצמו — כנראה עותק של חשבונית שהעסק הוציא ללקוח, ולא הוצאה. הם לא נספרים בסכומים ולא בהורדה. אם זו כן הוצאה — "נבדק — זו הוצאה".</p>
              <p className="text-xs text-muted" data-testid="mail-own-misread">ייתכן שזו טעות בקריאה: ה-AI אולי קרא את מספר העוסק של הלקוח (העסק) במקום של הספק. כדאי לפתוח את המסמך ולבדוק.</p>
              <ul className="grid gap-2 text-sm">{own.map((f) => (
                <li key={f.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-2 p-2" data-testid="mail-own-file">
                  <span className="min-w-0 max-w-full truncate"><bdi>{f.supplier ?? (f.filename || 'קובץ')}</bdi>{f.invoiceNumber ? <> · <bdi>{f.invoiceNumber}</bdi></> : null}</span>
                  <span className="flex flex-wrap gap-2"><StatusPill s="review" /><OpenButton id={f.id} />
                    {canEdit && <Button size="sm" variant="ghost" onClick={() => void setHidden(f, true)}>לא הוצאה — הסתרה</Button>}
                    {canEdit && <Button size="sm" variant="ghost" onClick={() => void reviewed(f)}>נבדק — זו הוצאה</Button>}
                    <DeleteButton file={f} onDelete={onDelete} />
                  </span>
                </li>
              ))}</ul>
            </Card></section>
          )}
          {possible.length > 0 && (
            <section data-testid="mail-possible" aria-label="ייתכן שזו כפילות"><Card className="stack-y-2 p-4">
              <h3 className="font-bold">ייתכן שזו כפילות ({possible.length})</h3>
              <p className="text-xs text-muted">אותו ספק ואותו סכום, בהפרש של יום לכל היותר — למשל חשבונית וקבלה על אותה נסיעה, או אותו קובץ שהועבר פעמיים. עד שתחליטו הם נספרים בסכומים.</p>
              <ul className="grid gap-2 text-sm">{possible.map(({ f, other }) => (
                <li key={f.id} className="min-w-0 overflow-hidden rounded-xl bg-surface-2 p-2" data-testid="mail-possible-file">
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-semibold"><bdi>{f.supplier ?? (f.filename || 'קובץ')}</bdi></span>
                    <strong className="shrink-0 tabular-nums"><bdi dir="ltr">{amountOf(f) || '—'}</bdi></strong>
                  </div>
                  <span className="block text-xs text-muted">{fileDateText(f.docDate, ddmmyyyy)}{f.invoiceNumber ? <> · <bdi>{f.invoiceNumber}</bdi></> : null}</span>
                  {other ? (
                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs" data-testid="mail-possible-other">
                      <span className="min-w-0 truncate">ואולי אותה חשבונית כמו: <bdi>{other.supplier ?? (other.filename || 'קובץ')}</bdi> · {fileDateText(other.docDate, ddmmyyyy)}{other.invoiceNumber ? <> · <bdi>{other.invoiceNumber}</bdi></> : null}</span>
                      <OpenButton id={other.id} label="פתיחת השנייה" />
                    </div>
                  ) : <span className="mt-1 block text-xs text-muted">החשבונית הדומה בחודש אחר — אפשר לפתוח את החודש שלה ולהשוות.</span>}
                  <div className="mt-1 flex flex-wrap gap-2">
                    <OpenButton id={f.id} />
                    {onDelete ? <DeleteButton file={f} onDelete={onDelete} label="זו כפילות — מחיקה" />
                      : canEdit && <Button size="sm" variant="ghost" onClick={() => void setHidden(f, true)}>זו כפילות — הסתרה</Button>}
                    {canEdit && <Button size="sm" variant="ghost" onClick={() => void different(f)}>זו חשבונית אחרת</Button>}
                  </div>
                </li>
              ))}</ul>
            </Card></section>
          )}
          {dups.length > 0 && (
            <details className="rounded-2xl border border-line p-3 text-sm" data-testid="mail-duplicates">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">כפילויות ({dups.length}) — לא בסכומים ולא בהורדה</summary>
              <p className="mt-1 text-xs text-muted">אותה חשבונית (אותו ספק ומספר) כבר שמורה מקובץ אחר. אם זה בכל זאת מסמך אחר — "לא כפילות".</p>
              <ul className="mt-2 grid gap-2">{dups.map((f) => (
                <li key={f.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2" data-testid="mail-duplicate-file">
                  <span className="min-w-0 max-w-full truncate"><bdi>{f.supplier ?? (f.filename || 'קובץ')}</bdi>{f.invoiceNumber ? <> · <bdi>{f.invoiceNumber}</bdi></> : null}</span>
                  <span className="flex flex-wrap gap-2"><StatusPill s="duplicate" /><OpenButton id={f.id} />{canEdit && <Button size="sm" variant="ghost" onClick={() => void keepApart(f)}>לא כפילות</Button>}<DeleteButton file={f} onDelete={onDelete} /></span>
                </li>
              ))}</ul>
            </details>
          )}
          {hidden.length > 0 && (
            <details className="rounded-2xl border border-line p-3 text-sm">
              <summary className="min-h-11 cursor-pointer content-center font-semibold">הצגת מה שסומן "לא חשבונית" ({hidden.length})</summary>
              <ul className="mt-2 grid gap-2">{hidden.map((f) => (
                <li key={f.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2" data-testid="mail-hidden-file">
                  <span className="min-w-0 max-w-full truncate"><bdi>{f.supplier ?? (f.filename || 'קובץ')}</bdi></span>
                  <span className="flex flex-wrap gap-2"><OpenButton id={f.id} />{canEdit && <Button size="sm" variant="ghost" onClick={() => void setHidden(f, false)}>החזרה לתיקיות</Button>}<DeleteButton file={f} onDelete={onDelete} /></span>
                </li>
              ))}</ul>
            </details>
          )}
          {listed.length > 0 && (
            <Card className="stack-y-2 p-4">
              <h3 className="font-bold">{listed.every((m) => m.bulk) ? 'העברות מרוכזות של חשבוניות' : 'מיילים בלי קובץ חדש, העברות מרוכזות, ומיילים שחלק מהקבצים שלהם לא נשמרו'}</h3>
              <ul className="grid grid-cols-1 gap-2 text-sm">{listed.map((m) => (
                <li key={m.id} className="min-w-0 overflow-hidden rounded-xl bg-surface-2 p-2">
                  <span className="block truncate font-semibold"><bdi>{m.subject || '(בלי נושא)'}</bdi></span>
                  {/* the date first and never cut; the sender takes what is left */}
                  <span className="flex min-w-0 items-baseline gap-1 text-xs text-muted">
                    <span className="shrink-0 tabular-nums">{formatIL(m.receivedAt, { dateStyle: 'short', timeStyle: 'short' })}</span>
                    <span aria-hidden>·</span>
                    <bdi dir="ltr" className="min-w-0 truncate">{m.from}</bdi>
                  </span>
                  {m.bulk && <span className="block text-xs font-semibold" data-testid="mail-bulk">{bulkNote(m.bulk)}</span>}
                  {(m.status !== 'received' || m.reason === 'duplicate' || m.reason === 'link') && <span className="block text-xs">{m.reason === 'duplicate' && m.duplicates > 1 ? `${m.duplicates} הקבצים כבר נשמרו ממייל קודם (כפילות)` : messageNote(m)}</span>}
                  {m.skipped > 0 && <span className="block text-xs text-warn" data-testid="mail-skipped">{skippedNote(m.skipped)}</span>}
                  {canDelete && m.status === 'no_file' && m.reason === 'body_invoice' && (
                    <Button size="sm" variant="ghost" className="mt-1" disabled={bodying === m.id} onClick={() => void saveBody(m)} data-testid="mail-body-again">שמירה כ-PDF</Button>
                  )}
                </li>
              ))}</ul>
            </Card>
          )}
        </>
      )}
      {deleting && <DeleteDialog file={deleting} onClose={() => setDeleting(null)} onDeleted={(f) => void deleted(f)} />}
      {editing && <EditDialog file={editing} onClose={() => setEditing(null)} onSaved={(f) => { setEditing(null); changed(f); say(f && f.month && f.month !== month ? `נשמר — הקובץ עבר ל${monthLabel(f.month)}` : 'נשמר'); }} />}
    </div>
  );
}

function OpenButton({ id, label = 'פתיחה' }: { id: string; label?: string }) {
  const { fail } = useFlash();
  return (
    <Button size="sm" variant="ghost" onClick={async () => {
      // the window opens in the click itself (a phone blocks one opened after a request); the 60-second link goes into it
      const w = window.open('', '_blank');
      const r = await fileLink(id);
      if (w && r.ok && r.data) w.location.href = r.data; else { w?.close(); if (!r.ok) fail(r.error); }
    }}>{label}</Button>
  );
}

function FolderBox({ folder, canEdit, zipping, onZip, onEdit, onHide, onReread, onReviewed, onDelete }: {
  folder: Folder; canEdit: boolean; zipping: boolean; onZip: () => void; onEdit: (f: MailFile) => void; onHide: (f: MailFile) => void; onReread: (f: MailFile) => void;
  onReviewed: (f: MailFile) => void; onDelete?: (f: MailFile) => void;
}) {
  return (
    <details className="rounded-2xl border border-line bg-surface p-3" open>
      <summary className="flex min-h-11 min-w-0 cursor-pointer list-none flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 font-bold">📁 {folder.label} <span className="text-sm font-normal text-muted">· {folder.count}</span></span>
        <strong className="tabular-nums">{ilsAgorot(folder.totalAgorot)}{folder.otherCurrency ? <span className="text-xs font-normal text-muted"> + {folder.otherCurrency} במטבע אחר</span> : null}</strong>
      </summary>
      <ul className="mt-2 grid grid-cols-1 gap-2">
        {folder.files.map((f) => <FileItem key={f.id} file={f} canEdit={canEdit} onEdit={onEdit} onHide={onHide} onReread={onReread} onReviewed={onReviewed} onDelete={onDelete} />)}
      </ul>
      <div className="mt-2"><Button size="sm" variant="ghost" disabled={zipping} onClick={onZip}><DownloadSimple aria-hidden />{zipping ? 'מכין…' : 'הורדת התיקייה'}</Button></div>
    </details>
  );
}

/** one file — in a folder, or in "בקריאה…" (`reading`: no amount and no "הערכה" — nothing is read yet; what a person typed is shown) */
/** `onDelete` — the owner only (2.164.0): "מחיקה" for good, after a question */
function FileItem({ file: f, reading, canEdit, onEdit, onHide, onReread, onReviewed, onDelete }: {
  file: MailFile; reading?: boolean; canEdit: boolean; onEdit: (f: MailFile) => void; onHide: (f: MailFile) => void; onReread: (f: MailFile) => void;
  onReviewed?: (f: MailFile) => void; onDelete?: (f: MailFile) => void;
}) {
  return (
          <li className="min-w-0 overflow-hidden rounded-xl bg-surface-2 p-2 text-sm" data-testid="mail-file">
            <div className="flex min-w-0 items-center justify-between gap-2">
              <span className="min-w-0 flex-1">
                <strong className="block truncate"><bdi>{f.supplier ?? (f.filename || 'ספק לא ידוע')}</bdi></strong>
                <span className="text-xs text-muted">{fileDateText(f.docDate, ddmmyyyy)}</span>
              </span>
              {!reading && (
                <span className="flex shrink-0 items-center gap-2">
                  {isEstimate(f) && <Pill tone="info">הערכה</Pill>}
                  <strong className="tabular-nums">{f.totalAgorot == null ? '—' : f.currency === 'ILS' ? ilsAgorot(f.totalAgorot) : <bdi dir="ltr">{agorotText(f.totalAgorot)} {f.currency}</bdi>}</strong>
                </span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <StatusPill s={fileStatus(f)} />
              {f.source === 'link' && <span className="text-xs text-muted">הורד מקישור במייל</span>}
              {f.source === 'body' && <span className="text-xs text-muted" data-testid="mail-file-body">מתוך גוף המייל</span>}
            </div>
            {f.reviewReason && <p className="mt-1 text-xs text-warn" data-testid="mail-file-review">{fileReviewNote(f.reviewReason)}</p>}
            {/* "בקריאה" once: the pill says it — the note only for what the pill does not (failed, over the cap, a link's file reading) */}
            {f.aiStatus !== 'done' && fileStatus(f) !== 'reading' && <p className="mt-1 text-xs text-muted">{aiStatusNote(f)}</p>}
            <div className="mt-1 flex flex-wrap gap-2">
              <OpenButton id={f.id} />
              {canEdit && <Button size="sm" variant="ghost" onClick={() => onEdit(f)}>עריכה</Button>}
              {canEdit && canReread(f) && <Button size="sm" variant="ghost" onClick={() => onReread(f)}>קריאה מחדש</Button>}
              {canEdit && f.reviewReason && onReviewed && <Button size="sm" variant="ghost" onClick={() => onReviewed(f)}>נבדק</Button>}
              {canEdit && <Button size="sm" variant="ghost" onClick={() => { if (confirm('לסמן שזו לא חשבונית? הקובץ יוסתר מהתיקיות, מההורדה ומהגרף (אפשר להחזיר).')) onHide(f); }}>לא חשבונית</Button>}
              <DeleteButton file={f} onDelete={onDelete} />
            </div>
          </li>
  );
}

const formOf = (f: MailFile): EditForm => ({ category: f.category ?? '', supplier: f.supplier ?? '', docDate: f.docDate ?? '', total: f.totalAgorot == null ? '' : agorotText(f.totalAgorot),
  currency: f.currency || 'ILS' });

function EditDialog({ file, onClose, onSaved }: { file: MailFile; onClose: () => void; onSaved: (f: MailFile | null) => void }) {
  // a file "בקריאה…" when the form opened: only what the person changes is saved (no confirm) — the rest the AI fills, as "הערכה",
  // and a value it wrote while the form was open is never blanked by a field the person did not touch
  const [shown] = useState(() => formOf(file));
  const reading = file.aiStatus === 'pending';
  const [f, setF] = useState(() => formOf(file));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  const save = async () => {
    const r = readEdit(f, todayIL());
    if ('problem' in r) { setProblem(r.problem); return; }
    const fields = reading ? changedFields(shown, f) : undefined;
    if (fields && !fields.length) { onClose(); return; }
    setBusy(true);
    const s = await editFile(file.id, f, fields);
    setBusy(false);
    if (!s.ok) { setProblem(s.error); return; }
    onSaved(s.data);
  };
  return (
    <Modal open onClose={onClose} labelledBy={titleId}>
      <h2 id={titleId} className="text-lg font-bold">עריכת חשבונית</h2>
      {reading && <p className="mt-1 text-sm text-muted">הקובץ עוד בקריאה — נשמר רק מה שתמלאו או תשנו. את השאר הקריאה האוטומטית תמלא (כ"הערכה"), ולא תשנה את מה שמילאתם.</p>}
      {isEstimate(file) && <p className="mt-1 text-sm text-muted">הערכים נקראו אוטומטית — בודקים ומתקנים. אחרי שמירה הם כבר לא "הערכה", והקריאה האוטומטית לא תשנה אותם.</p>}
      <div className="mt-3 grid gap-3">
        <Field label="קטגוריה"><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          <option value="">{NO_CATEGORY_LABEL}</option>
          {MAIL_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
        </Select></Field>
        <Field label="ספק"><Input value={f.supplier} maxLength={120} onChange={(e) => setF({ ...f, supplier: e.target.value })} /></Field>
        <Field label="תאריך המסמך"><Input type="date" value={f.docDate} max={todayIL()} onChange={(e) => setF({ ...f, docDate: e.target.value })} /></Field>
        <div className="grid grid-cols-[1fr_7rem] gap-2">
          <Field label="סכום כולל"><Input inputMode="text" dir="ltr" value={f.total} onChange={(e) => setF({ ...f, total: e.target.value })} /></Field>
          <Field label="מטבע"><Select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>
            {[...new Set([...CURRENCIES, f.currency])].map((c) => <option key={c} value={c}>{c === 'ILS' ? '₪ שקל' : c}</option>)}
          </Select></Field>
        </div>
        <p className="min-w-0 truncate text-xs text-muted">{mailCategoryLabel(f.category || null)} · <bdi>{file.filename}</bdi></p>
        <p className="text-xs text-muted">חשבונית זיכוי — סכום במינוס (למשל ‎-120‎).</p>
      </div>
      {problem && <p role="alert" className="mt-3 text-sm font-semibold text-warn">{problem}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>שמירה</Button>
        <Button variant="ghost" onClick={onClose}>ביטול</Button>
      </div>
    </Modal>
  );
}
