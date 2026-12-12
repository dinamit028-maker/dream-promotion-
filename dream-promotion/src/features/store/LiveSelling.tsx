'use client';
import { useState } from 'react';
import { Button, Pill } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { Switch } from '@/features/catalog/PublishSwitch';
import { formatIL } from '@/lib/il-time';
import { checkTerminal, type TerminalInfo } from './checkout';
import { checkLiveTerminal, confirmLive, connectLiveTerminal, disconnectLiveTerminal, liveOff, setExternalInvoices } from './data';
import { LIVE_ACK_HE, liveConditions, liveConfirmable, liveStatus, type LiveState } from './live';
import { Block, Notice, TextRow } from './ui';

/**
 * 2.128 (migration 20261214007700) in "מכירה באתר" — shown only once the migration is in the database (StoreSelling passes a state):
 *   InvoicingBlock      "חשבוניות במערכת חיצונית (יש חשבונית)" — the owner's switch (store_external_invoices_set). Dream then
 *                       issues no document for the site's orders; it keeps only the number typed in by hand. No connection to
 *                       יש חשבונית of any kind.
 *   LiveTerminalBlock   the store's own PRODUCTION PayPlus terminal, beside the test one (which stays as it is): connected by the
 *                       owner only, sealed on the server, never shown again — "מחובר" and 4 characters; "בדיקת חיבור".
 *   LiveSellingBlock    real selling of this store: only when the platform opened it (the allow-list); the conditions, and the
 *                       confirmation screen (LiveConfirm) — the database's text shown as it is, confirmed with LIVE_ACK_HE
 *                       (store_live_confirm); "כיבוי מכירה אמיתית" (store_live_off). The platform's own switch has no screen.
 */
type Msg = { tone: 'ok' | 'error' | 'warn' | 'info'; text: string } | null;
const OWNER_ONLY = 'רק הבעלים של העסק (בעלות מלאה) משנים את זה.';

export function InvoicingBlock({ st, onChange }: { st: LiveState; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const allowed = st.isOwner && st.canWrite;
  const toggle = async () => {
    const on = !st.external;
    if (!on && st.confirmedAt && !window.confirm('כיבוי ההגדרה מבטל גם את המכירה האמיתית: האתר יחזור למצב בדיקה. להמשיך?')) return;
    setBusy(true); setMsg(null);
    const r = await setExternalInvoices(on);
    setBusy(false);
    if (!r.ok) { setMsg({ tone: 'error', text: r.error }); return; }
    setMsg({ tone: 'ok', text: on ? "נשמר: החשבוניות של ההזמנות מהאתר מופקות ב'יש חשבונית'." : 'נשמר: המערכת מפיקה את המסמך של כל הזמנה אמיתית מהאתר.' });
    onChange();
  };
  return (
    <Block title="חשבוניות" id="invoicing" sub="איפה מופקת החשבונית של הזמנה מהאתר.">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <label className="flex min-h-11 items-center justify-between gap-3">
        <span className="text-sm font-semibold text-ink-2">חשבוניות במערכת חיצונית (יש חשבונית)</span>
        <Switch on={st.external} onClick={() => void toggle()} disabled={busy || !allowed} label="חשבוניות במערכת חיצונית (יש חשבונית)" />
      </label>
      {!allowed && <p className="mt-1 text-sm text-muted">{st.isOwner ? 'אין הרשאה לשנות (הרשאת צפייה בלבד).' : OWNER_ONLY}</p>}
      <div className="mt-2 stack-y-1 text-sm text-muted">
        {st.external ? <>
          <p>החשבונית של כל הזמנה אמיתית מהאתר מופקת ידנית ב&apos;יש חשבונית&apos;. המערכת לא מפיקה לה שום מסמך ולא משתמשת במספור המסמכים.</p>
          <p>בכל הזמנה ששולמה נשלח אליכם במייל העתק עם כל הפרטים להפקת החשבונית, ובהזמנה יש שדה לרשום את מספר החשבונית.</p>
        </> : <p>כבוי: המערכת מפיקה את המסמך של כל הזמנה אמיתית מהאתר.</p>}
        <p>המערכת לא מתחברת ל&apos;יש חשבונית&apos; — היא רק שומרת את המספר שמקלידים. הקופה לא משתנה: היא ממשיכה להפיק מסמכים.</p>
      </div>
    </Block>
  );
}

export function LiveTerminalBlock({ st, terminal, onChange }: { st: LiveState; terminal: TerminalInfo | null; onChange: (t?: TerminalInfo) => void }) {
  const [f, setF] = useState({ apiKey: '', secretKey: '', pageUid: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const t = terminal?.live ?? st.terminal;
  const connect = async () => {
    const k = checkTerminal(f);
    if (!k.ok) { setMsg({ tone: 'error', text: k.error }); return; }
    setBusy(true); setMsg(null);
    const r = await connectLiveTerminal(k.keys.api_key, k.keys.secret_key, k.pageUid);
    setBusy(false);
    if (!r.ok) { setMsg({ tone: 'error', text: r.error }); return; }
    setF({ apiKey: '', secretKey: '', pageUid: '' });
    setMsg({ tone: 'ok', text: 'המסוף האמיתי נשמר. עכשיו "בדיקת חיבור" — כדי לוודא ש-PayPlus מקבל את המפתחות.' });
    onChange(r.data);
  };
  const check = async () => {
    setBusy(true); setMsg(null);
    const r = await checkLiveTerminal();
    setBusy(false);
    if (!r.ok) { setMsg({ tone: 'error', text: r.error }); return; }
    setMsg({ tone: 'ok', text: 'PayPlus קיבל את המפתחות של המסוף האמיתי — המסוף מאומת.' });
    onChange(r.data);
  };
  const remove = async () => {
    if (!window.confirm('להסיר את המסוף האמיתי? אם המכירה האמיתית פעילה — היא תיכבה, והאתר יחזור למצב בדיקה.')) return;
    setBusy(true); setMsg(null);
    const r = await disconnectLiveTerminal();
    setBusy(false);
    if (!r.ok) {
      // held by real orders that may still be paid: real selling WAS switched off — reload, so the screen never says "active"
      const held = r.error.startsWith('המכירה האמיתית כובתה');
      setMsg({ tone: held ? 'warn' : 'error', text: r.error });
      if (held) onChange();
      return;
    }
    setMsg({ tone: 'ok', text: 'המסוף האמיתי הוסר.' });
    onChange(r.data);
  };
  return (
    <Block title="מסוף אמיתי — PayPlus (Production)" id="live-terminal"
      sub="המסוף שמחייב את הקונים באמת. מסוף הבדיקה נשאר כמו שהוא — לתצוגה המקדימה ולהזמנות בדיקה. PayPlus לא מפיק חשבונית.">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {t.connected ? (
        <div className="stack-y-3">
          <p className="flex flex-wrap items-center gap-1.5 text-sm">
            <Pill tone="ok">מחובר</Pill>
            {t.verifiedAt ? <Pill tone="ok">מאומת</Pill> : <Pill tone="warn">לא נבדק</Pill>}
            <span className="text-muted">PayPlus · אמיתי · מפתח שמסתיים ב-<bdi dir="ltr">{t.hint}</bdi></span>
          </p>
          <p className="text-xs text-muted">
            {t.verifiedAt ? `נבדק מול PayPlus ב-${formatIL(t.verifiedAt)}. מפתחות חדשים — בודקים שוב.`
              : '"בדיקת חיבור" יוצרת עמוד תשלום של ₪1 במסוף האמיתי (אף אחד לא משלם בו) — כך יודעים שהמפתחות עובדים. בלי בדיקה אין מכירה אמיתית.'}
          </p>
          {st.canWrite && (
            <div className="flex flex-wrap gap-2">
              <Button variant={t.verifiedAt ? 'ghost' : 'primary'} disabled={busy} onClick={() => void check()}>{busy ? <><Spinner /> בודק…</> : 'בדיקת חיבור'}</Button>
              {st.isOwner && <Button variant="ghost" disabled={busy} onClick={() => void remove()}>הסרת המסוף האמיתי</Button>}
            </div>
          )}
        </div>
      ) : !st.isOwner ? (
        <p className="text-sm text-muted">עוד לא מחובר מסוף אמיתי. רק הבעלים של העסק (בעלות מלאה) מחברים אותו.</p>
      ) : (
        <form className="stack-y-1" onSubmit={(e) => { e.preventDefault(); void connect(); }} autoComplete="off">
          {terminal && !terminal.ready && <Notice tone="warn">השרת עוד לא מוכן לשמור מפתחות סליקה: צריך להגדיר PAYMENT_SEAL_KEY ב-Vercel (בשני הפרויקטים, אותו ערך).</Notice>}
          <p className="mb-2 text-sm text-muted">ב-PayPlus (החשבון האמיתי, לא חשבון הבדיקה): הגדרות ← API. מעתיקים לכאן את שלושת הערכים. הם נשמרים מוצפנים ולא מוצגים שוב.</p>
          <TextRow label="API key (מסוף אמיתי)" value={f.apiKey} onChange={(v) => setF((x) => ({ ...x, apiKey: v }))} dir="ltr" type="password" />
          <TextRow label="Secret key (מסוף אמיתי)" value={f.secretKey} onChange={(v) => setF((x) => ({ ...x, secretKey: v }))} dir="ltr" type="password" />
          <TextRow label="Payment page UID (מסוף אמיתי)" value={f.pageUid} onChange={(v) => setF((x) => ({ ...x, pageUid: v }))} dir="ltr" />
          <Button type="submit" variant="primary" disabled={busy || !f.apiKey || !f.secretKey || !f.pageUid}>{busy ? <><Spinner /> שומר…</> : 'חיבור המסוף האמיתי'}</Button>
        </form>
      )}
    </Block>
  );
}

export function LiveSellingBlock({ st, onChange }: { st: LiveState; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const status = liveStatus(st);
  const conds = liveConditions(st);
  const off = async () => {
    if (!window.confirm('לכבות את המכירה האמיתית? מעכשיו כל הזמנה באתר תהיה הזמנת בדיקה, עד שהבעלים יאשרו שוב.')) return;
    setBusy(true); setMsg(null);
    const r = await liveOff();
    setBusy(false);
    if (!r.ok) { setMsg({ tone: 'error', text: r.error }); return; }
    setMsg({ tone: 'ok', text: 'המכירה האמיתית כובתה. האתר במצב בדיקה.' });
    onChange();
  };
  if (open && !st.confirmedAt) {
    return <LiveConfirm st={st} onCancel={() => setOpen(false)} onDone={() => { setOpen(false); setMsg({ tone: 'ok', text: 'המכירה האמיתית אושרה.' }); onChange(); }} />;
  }
  return (
    <Block title="מכירה אמיתית" id="live" action={<Pill tone={status.tone}>{status.text}</Pill>}>
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <ul className="mb-3 stack-y-1 text-sm" aria-label="התנאים למכירה אמיתית">
        {conds.map((c) => (
          <li key={c.id} className="flex items-start gap-2">
            <span aria-hidden className={c.ok ? 'text-ok' : 'text-muted'}>{c.ok ? '✓' : '○'}</span>
            <span>{c.text}<span className="sr-only">{c.ok ? ' — יש' : ' — עוד לא'}</span></span>
          </li>
        ))}
      </ul>
      {st.confirmedAt ? <>
        <p className="mb-2 text-sm">הבעלים אישרו מכירה אמיתית ב-{formatIL(st.confirmedAt)}. כל הזמנה באתר מחייבת את הקונה באמת; החשבונית — ב&apos;יש חשבונית&apos;.</p>
        {!st.open && <Notice tone="warn">כרגע הקונים לא יכולים לשלם (אחד התנאים למעלה חסר). זה לא עובר לבדיקה לבד: משלימים את מה שחסר, או מכבים.</Notice>}
        {!st.isOwner && <p className="mb-2 text-sm text-muted">רק הבעלים של העסק מכבים מכירה אמיתית.</p>}
        {st.isOwner && st.canWrite && <Button variant="ghost" disabled={busy} onClick={() => void off()}>{busy ? <><Spinner /> מכבה…</> : 'כיבוי מכירה אמיתית'}</Button>}
      </> : <>
        <p className="mb-2 text-sm text-muted">עד שהבעלים מאשרים, כל הזמנה באתר היא הזמנת בדיקה — „שולם (בדיקה)“, בלי חיוב.</p>
        {!st.isOwner ? <p className="text-sm text-muted">רק הבעלים של העסק (בעלות מלאה) מאשרים מכירה אמיתית.</p>
          : <Button variant="primary" disabled={!liveConfirmable(st)} onClick={() => setOpen(true)}>למסך האישור</Button>}
        {st.isOwner && !liveConfirmable(st) && <p className="mt-1 text-sm text-muted">אפשר לאשר אחרי שכל התנאים למעלה מסומנים ✓.</p>}
      </>}
    </Block>
  );
}

/**
 * The owner's confirmation of real selling: what it means, the conditions, and the database's own text as it is (store_live_state's
 * ackText). The confirmation sends LIVE_ACK_HE — the same text (a test compares it with the migration); a differing text is refused
 * here first. Every refusal of the database is said in Hebrew (liveError).
 */
export function LiveConfirm({ st, onCancel, onDone }: { st: LiveState; onCancel: () => void; onDone: () => void }) {
  const [read, setRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const same = st.ackText === LIVE_ACK_HE;
  const confirm = async () => {
    setBusy(true); setErr('');
    const r = await confirmLive();
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }
    onDone();
  };
  return (
    <section aria-labelledby="live-confirm-title" className="mb-4 rounded-lg border-2 border-ink bg-surface p-4">
      <h2 id="live-confirm-title" className="mb-2 text-lg font-black">אישור מכירה אמיתית</h2>
      <p className="mb-2 text-sm font-semibold">מה זה אומר:</p>
      <ul className="mb-3 list-disc stack-y-1 ps-5 text-sm">
        <li>כל הזמנה באתר תחייב את הקונה באמת, במסוף האמיתי של PayPlus.</li>
        <li>החשבוניות להזמנות מהאתר מופקות ידנית ב&apos;יש חשבונית&apos; — המערכת לא מפיקה להן שום מסמך.</li>
        <li>בכל הזמנה תקבלו במייל העתק עם כל מה שצריך לחשבונית: הלקוח, המוצרים והמחירים, המשלוח, הסכום ומספר העסקה ב-PayPlus.</li>
        <li>אחרי שמפיקים את החשבונית — רושמים את המספר שלה בהזמנה. ברשימת ההזמנות יש תזכורת להזמנות שנשלחו ועוד אין להן מספר.</li>
        <li>הקונה מקבל מייל „תודה שקנית“ בלי חשבונית. את החשבונית שולחים אליו מ&apos;יש חשבונית&apos;.</li>
        <li>המלאי יורד והקונה נכנס ללקוחות, כמו בכל מכירה. הקופה לא משתנה.</li>
      </ul>
      <p className="mb-1 text-sm font-semibold">התנאים:</p>
      <ul className="mb-3 stack-y-1 text-sm">
        {liveConditions(st).map((c) => <li key={c.id}><span aria-hidden>{c.ok ? '✓ ' : '○ '}</span>{c.text}<span className="sr-only">{c.ok ? ' — יש' : ' — עוד לא'}</span></li>)}
      </ul>
      <p className="mb-1 text-sm font-semibold">נוסח האישור:</p>
      <blockquote className="mb-3 rounded-md bg-surface-2 p-3 text-sm leading-relaxed">{st.ackText}</blockquote>
      {!same && <Notice tone="error">הנוסח במערכת שונה מהנוסח במסך הזה — רעננו את העמוד לפני שמאשרים.</Notice>}
      <label className="mb-3 flex min-h-11 items-start gap-2 text-sm font-semibold">
        <input type="checkbox" checked={read} onChange={(e) => setRead(e.target.checked)} className="mt-1" />
        קראתי את הנוסח ואני מאשר/ת אותו
      </label>
      {err && <p className="mb-2 text-sm text-red-600" role="alert">{err}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || !read || !same} onClick={() => void confirm()}>{busy ? <><Spinner /> מאשר…</> : 'אישור מכירה אמיתית'}</Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>ביטול</Button>
      </div>
    </section>
  );
}
