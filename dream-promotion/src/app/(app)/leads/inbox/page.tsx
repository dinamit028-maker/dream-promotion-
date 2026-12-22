'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { isCloudConfigured } from '@/lib/supabase/client';
import { calendarAccess } from '@/components/shell/limited-access';
import { Button, Field, Input, PageHead } from '@/components/ui/primitives';
import { Modal } from '@/components/ui/feedback';
import { cx, today } from '@/lib/utils';
import type { Lead, LeadActivity, LeadStatus } from '@/types';
import { followupState, matches, telLink, waLink } from '@/features/crm/crm';
import { ContactSheet } from '@/features/crm/ContactSheet';
import { customerProblem } from '@/features/booking/new-customer';
import { loadLeadRouting, useLeadRouting } from '@/features/crm/lead-routing-data';
import { Repo } from '@/lib/repo';
import {
  LEAD_TAG, NONE, STAGE_GROUPS, buildBoard, formAnswers, readQuery, sections, total, waitingFor, writeQuery, type StageId,
} from '@/features/crm/lead-board';

/**
 * "לידים" (2.150) — only real leads (Meta forms, the site, and leads added here), cut by department and stage.
 * The counts and the lists come from one pass (buildBoard), the choice lives in the address, and every row of filters keeps
 * its place from the first paint — nothing jumps under a finger.
 *
 * Colors: text is always `text-ink` on a light tint (the app's own tokens follow its light / dark setting; Tailwind's `dark:`
 * follows the device), so the contrast holds in both.
 */
const UNDO_MS = 6000;
const TALKED_NOTE = 'דיברנו — עבר ל"נוצר קשר"';
/** a second tap right after the first lands on the next card (the first one left the list) — ignored */
const TAP_GAP_MS = 700;
/**
 * The writes of "✓ דיברתי" and its "ביטול" go out one after the other (not side by side): an undo on a slow phone must never
 * reach the database before what it undoes (a delete before the insert, the old status before the new one).
 */
let writes: Promise<unknown> = Promise.resolve();
const inOrder = (f: () => Promise<unknown>) => {
  // a write from another business (switched meanwhile — the page reloads) never goes out
  const biz = useApp.getState().businessId ?? null;
  const run = () => (useApp.getState().businessId ?? null) === biz ? f() : null;
  writes = writes.then(run, run).catch(() => null); // Repo already told the person; the chain goes on
  return writes;
};
const tag = 'rounded-full px-2 py-0.5 text-[11px] font-bold text-ink';
const pill = 'inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-sm font-semibold';

type Ctx = { now: number; stage: StageId; deptLabel: (l: Lead) => string; open: (id: string) => void; talked: (l: Lead) => void };

function LeadCard({ l, ctx, showDept }: { l: Lead; ctx: Ctx; showDept?: boolean }) {
  const fs = followupState(l, ctx.now);
  const answers = formAnswers(l.notes, 2);
  const wa = waLink(l.phone);
  const waiting = ctx.stage === 'waiting';
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-surface p-3">
      <button type="button" onClick={() => ctx.open(l.id)} className="block w-full min-w-0 text-start">
        <span className="flex flex-wrap items-center gap-2">
          <strong className="min-w-0 truncate">{l.name}</strong>
          {waiting && <span className={cx(tag, 'bg-sky-500/15')}>מחכה {waitingFor(l, ctx.now)}</span>}
          {fs === 'overdue' && <span className={cx(tag, 'border border-(--danger) bg-(--danger)/10')}>לחזור — עבר הזמן</span>}
          {fs === 'today' && <span className={cx(tag, 'bg-amber-500/20')}>לחזור היום</span>}
          {showDept && <span className={cx(tag, 'bg-zinc-500/15')}>{ctx.deptLabel(l)}</span>}
        </span>
        {answers.length > 0 && (
          <span className="mt-1 block text-xs text-ink-2" dir="auto">
            {answers.map((x) => <span key={x.q} className="block truncate"><span className="text-muted">{x.q}:</span> {x.a}</span>)}
          </span>
        )}
      </button>
      <div className="mt-2 flex flex-wrap gap-2">
        {l.phone && <a href={telLink(l.phone)} className={cx(pill, 'border-line hover:border-primary')} aria-label={`חיוג ל${l.name}`}>📞 חיוג</a>}
        {wa && <a href={wa} target="_blank" rel="noopener" className={cx(pill, 'border-line hover:border-primary')} aria-label={`וואטסאפ ל${l.name}`}>💬 וואטסאפ</a>}
        {waiting && <button type="button" onClick={() => ctx.talked(l)} className={cx(pill, 'border-primary bg-primary/15 font-bold text-ink')}>✓ דיברתי</button>}
      </div>
    </div>
  );
}

function Column({ list, ctx, showDept }: { list: Lead[]; ctx: Ctx; showDept?: boolean }) {
  if (!list.length) return <p className="rounded-2xl border border-dashed border-line p-4 text-center text-sm text-muted">אין לידים כאן.</p>;
  const s = sections(list, ctx.stage, ctx.now);
  const block = (key: string, title: string, rows: Lead[]) => rows.length > 0 && (
    <div key={key} className="stack-y-2">
      {title && <p className="px-1 text-xs font-bold text-muted">{title} · {rows.length}</p>}
      {rows.map((l) => <LeadCard key={l.id} l={l} ctx={ctx} showDept={showDept} />)}
    </div>
  );
  return (
    <div className="stack-y-4">
      {block('due', 'לחזור עכשיו', s.due)}
      {block('fresh', 'חדשים, עד 3 ימים', s.fresh)}
      {block('older', 'ממתינים מעל 3 ימים', s.older)}
      {block('rest', '', s.rest)}
    </div>
  );
}

export default function LeadsInboxPage() {
  const { leads, addLead } = useApp();
  const calendarOnly = useApp((x) => calendarAccess(x.access));
  const { view: routing, notReady, error: routingError, errorStatus } = useLeadRouting();
  // the departments' names: the server answers the owner and full members ("יומן ולידים" — 403: the leads without departments).
  // Any answer — or no cloud at all — ends the wait; only a real view brings the departments.
  const loaded = Boolean(routing || notReady || routingError || !isCloudConfigured);
  const [sel, setSel] = useState<{ dept: string; stage: StageId; q: string }>({ dept: 'all', stage: 'waiting', q: '' });
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '', source: '' });
  const [undo, setUndo] = useState<{ leadId: string; name: string; status: LeadStatus; lastContact: string | null; actId: string; count: number } | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTap = useRef(0);
  const undoBtn = useRef<HTMLButtonElement | null>(null);
  const saving = useRef(false);
  const deptRow = useRef<HTMLDivElement | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // the address is the source of the choice: read once, then every change is written back (a refresh / "back" keeps it)
  useEffect(() => {
    setSel(readQuery(window.location.search));
    const id = new URLSearchParams(window.location.search).get('lead');
    if (id) setOpenId(id);
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => { clearInterval(t); if (undoTimer.current) clearTimeout(undoTimer.current); };
  }, []);
  const choose = (patch: Partial<typeof sel>) => {
    const next = { ...sel, ...patch };
    setSel(next);
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${writeQuery(next)}`);
  };

  const depts = useMemo(() => (routing?.departments ?? []).filter((d) => d.active).sort((a, b) => a.position - b.position), [routing]);
  const activeIds = useMemo(() => new Set(depts.map((d) => d.id)), [depts]);
  // "לא משויך" means something only when the business has departments (and the person may see them)
  const hasDepts = depts.length > 0;
  const staffName = (id: string | null | undefined) => (id && routing?.staff.find((s) => s.id === id)?.name) || '';
  const deptName = (key: string) => (key === NONE ? (hasDepts ? 'לא משויך' : 'כל הלידים') : depts.find((d) => d.id === key)?.name ?? '');

  // a department that is gone (or not known) is not a choice — "כל המחלקות"
  const dept = sel.dept === 'all' || (hasDepts && sel.dept === NONE) || activeIds.has(sel.dept) ? sel.dept : 'all';
  const board = useMemo(
    () => buildBoard(leads, activeIds, dept, sel.stage, (l) => matches(l, sel.q)),
    [leads, activeIds, dept, sel.stage, sel.q],
  );
  const noneCount = total(board.byDept.get(NONE));
  const waitingAll = [...board.byDept.values()].reduce((a, c) => a + c.waiting, 0);
  // the columns: every active department (its person on top), and "לא משויך" when it has rows; without departments — one list
  const colKeys = dept === 'all' ? [...depts.map((d) => d.id), ...(noneCount || !depts.length ? [NONE] : [])] : [dept];

  // the screen changes at once; the database gets the same changes, in order (inOrder) — only with a signed-in person, as the store does
  function setLead(id: string, patch: Partial<Lead>) {
    useApp.setState((s) => ({ leads: s.leads.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
    if (useApp.getState().userId) void inOrder(() => Repo.updateLead(id, patch));
  }
  // one row of departments (fixed height, any count); after a refresh the chosen one is brought into view
  useEffect(() => {
    if (!loaded) return;
    const el = deptRow.current?.querySelector<HTMLElement>(`[data-dept="${CSS.escape(dept)}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [loaded, dept]);

  function talked(l: Lead) {
    const t = Date.now();
    if (t - lastTap.current < TAP_GAP_MS) return;
    lastTap.current = t;
    const prev = { status: l.status, lastContact: l.lastContact ?? null };
    const at = new Date().toISOString();
    const act: LeadActivity = { id: crypto.randomUUID(), leadId: l.id, kind: 'status', body: TALKED_NOTE, at };
    setLead(l.id, { status: 'נוצר קשר', lastContact: at });
    useApp.setState((s) => ({ activities: [act, ...s.activities] }));
    const u = useApp.getState().userId;
    if (u) void inOrder(() => Repo.saveActivity(u, act));
    if (undoTimer.current) clearTimeout(undoTimer.current);
    // "ביטול" undoes the last one; the toast says when there were more
    setUndo((o) => ({ leadId: l.id, name: l.name, ...prev, actId: act.id, count: (o?.count ?? 0) + 1 }));
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
    // the card left the list — the focus goes to "ביטול" (not lost to the page)
    requestAnimationFrame(() => undoBtn.current?.focus());
  }
  function undoTalked() {
    if (!undo) return;
    setLead(undo.leadId, { status: undo.status, lastContact: undo.lastContact });
    useApp.setState((s) => ({ activities: s.activities.filter((a) => a.id !== undo.actId) }));
    if (useApp.getState().userId) void inOrder(() => Repo.deleteActivity(undo.actId));
    if (undoTimer.current) clearTimeout(undoTimer.current);
    setUndo(null);
  }

  const ctx: Ctx = {
    // opening a card ends the undo (a change made there must not be overwritten by a late "ביטול")
    now, stage: sel.stage, open: (id) => { setUndo(null); setOpenId(id); }, talked,
    deptLabel: (l) => deptName(l.departmentId && activeIds.has(l.departmentId) ? l.departmentId : NONE),
  };

  const newProblem = customerProblem([], form, calendarOnly);
  function create() {
    if (newProblem || saving.current) return;
    saving.current = true;
    setTimeout(() => { saving.current = false; }, 1000);
    const id = addLead({
      name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim(), source: form.source.trim() || 'ידני',
      tags: [LEAD_TAG], date: today(), status: 'חדש', value: 0,
      // shown only (never saved — the database sets its own): "מחכה" counts from now, not from midnight
      createdAt: new Date().toISOString(),
    });
    setForm({ name: '', phone: '', email: '', source: '' });
    setAdding(false); setOpenId(id);
  }

  const deptCard = (key: string, label: string, sub: string, alert = false) => (
    <button key={key} type="button" onClick={() => choose({ dept: key })} aria-pressed={dept === key}
      data-dept={key} className={cx('flex min-h-16 w-44 shrink-0 flex-col justify-center rounded-2xl border px-4 py-2 text-start md:w-52',
        dept === key ? 'border-primary bg-primary/10' : alert ? 'border-amber-500 bg-amber-500/15' : 'border-line bg-surface hover:border-primary')}>
      <strong className="truncate text-sm text-ink">{alert ? '⚠️ ' : ''}{label}</strong>
      <span className="truncate text-xs text-ink-2">{sub}</span>
    </button>
  );

  return (
    <>
      {/* the actions are there from the first paint (a link that appears later would wrap the title — a jump) */}
      <PageHead title="לידים" sub="מי פנה, מי מחכה, ולאיזו מחלקה"
        action={<div className="flex flex-wrap gap-2">
          {!calendarOnly && (
            <Link href="/leads/departments" className="inline-flex min-h-11 items-center rounded-full border border-line px-4 text-sm font-semibold hover:border-primary">🏷️ מחלקות</Link>
          )}
          <Button variant="primary" onClick={() => setAdding(true)}>+ ליד חדש</Button>
        </div>} />

      <div className="mb-4">
        <Input value={sel.q} onChange={(e) => choose({ q: e.target.value.slice(0, 80) })} placeholder="חיפוש לפי שם, טלפון או תשובה…" aria-label="חיפוש לידים" />
      </div>

      {routingError && errorStatus !== 403 && (
        <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-500 bg-amber-500/15 px-4 py-2 text-sm text-ink">
          <span>לא הצלחנו לטעון את המחלקות, אז כל הלידים ברשימה אחת.</span>
          <button type="button" onClick={() => void loadLeadRouting(true)} className="min-h-11 rounded-full px-3 font-bold underline">נסו שוב</button>
        </div>
      )}
      {/* the departments — the skeleton keeps their place until the names arrive */}
      <div ref={deptRow} className="mb-3 flex min-h-16 gap-2 overflow-x-auto pb-1">
          {loaded ? (
            <>
              {deptCard('all', hasDepts ? 'כל המחלקות' : 'כל הלידים', `${waitingAll} ממתינים מתוך ${board.leads.length}`)}
              {depts.map((d) => {
                const c = board.byDept.get(d.id);
                return deptCard(d.id, d.name, `${c?.waiting ?? 0} ממתינים מתוך ${total(c)}`);
              })}
              {hasDepts && noneCount > 0 && deptCard(NONE, 'לא משויך', `${board.byDept.get(NONE)?.waiting ?? 0} ממתינים מתוך ${noneCount}`, true)}
            </>
          ) : (
            [0, 1, 2].map((i) => <div key={i} className="min-h-16 w-44 shrink-0 animate-pulse rounded-2xl border border-line bg-surface md:w-52" aria-hidden />)
          )}
      </div>

      {/* the stages — one row, the counts of the chosen department */}
      <div className="mb-4 flex min-h-11 gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="שלב">
        {STAGE_GROUPS.map((g) => (
          <button key={g.id} type="button" role="tab" aria-selected={sel.stage === g.id} onClick={() => choose({ stage: g.id })}
            className={cx('inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-sm font-semibold text-ink',
              sel.stage === g.id ? 'border-primary bg-primary/15 font-bold' : 'border-line bg-surface hover:border-primary')}>
            {g.label} <span className="rounded-full bg-zinc-500/15 px-1.5 text-xs">{board.stageCounts[g.id]}</span>
          </button>
        ))}
      </div>

      {!loaded ? (
        <div className="min-h-40 animate-pulse rounded-2xl border border-line bg-surface" aria-hidden />
      ) : (
        <>
          {/* phone: one list at a time (the chosen department, or all of them with the department on each card) */}
          <div className="md:hidden">
            <Column ctx={ctx} showDept={dept === 'all' && hasDepts}
              list={dept === 'all' ? colKeys.flatMap((k) => board.columns.get(k) ?? []) : board.columns.get(dept) ?? []} />
          </div>
          {/* computer: a column per department, its person on top; one department — the whole width */}
          <div className={cx('hidden gap-4 md:grid', colKeys.length > 1 && 'md:grid-cols-2 xl:grid-cols-3')}>
            {colKeys.map((k) => {
              const d = depts.find((x) => x.id === k);
              const person = d ? staffName(d.staffId) : '';
              return (
                <section key={k} className="min-w-0">
                  <h2 className="mb-2 flex items-baseline justify-between gap-2 px-1">
                    <span className="truncate font-display text-lg font-extrabold text-ink">{k === NONE && hasDepts ? '⚠️ ' : ''}{deptName(k)}</span>
                    {person && <span className="shrink-0 text-xs text-ink-2">אחראי/ת: {person}</span>}
                  </h2>
                  <Column list={board.columns.get(k) ?? []} ctx={ctx} />
                </section>
              );
            })}
          </div>
        </>
      )}

      {undo && (
        <div role="status" className="fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-md items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-ink shadow-lg md:bottom-6">
          <span className="min-w-0 truncate">{undo.count > 1 ? `${undo.count} לידים עברו ל"דיברנו" — הביטול מחזיר את ${undo.name}` : `${undo.name} — עבר ל"דיברנו"`}</span>
          <button ref={undoBtn} type="button" onClick={undoTalked} className="min-h-11 shrink-0 rounded-full px-3 font-bold underline">ביטול</button>
        </div>
      )}

      <Modal open={adding} onClose={() => setAdding(false)}>
        <h3 className="mb-4 font-display text-xl font-extrabold">ליד חדש</h3>
        <Field label="שם"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></Field>
        <Field label={calendarOnly ? 'טלפון (חובה)' : 'טלפון'}><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} inputMode="tel" dir="ltr" /></Field>
        <Field label="אימייל (לא חובה)"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} inputMode="email" dir="ltr" /></Field>
        <Field label="מאיפה הגיע/ה"><Input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} placeholder="טלפון, המלצה, אינסטגרם…" /></Field>
        <div className="flex gap-3">
          <Button variant="primary" onClick={create} disabled={Boolean(newProblem)}>הוספה</Button>
          <Button variant="ghost" onClick={() => setAdding(false)}>ביטול</Button>
        </div>
      </Modal>

      <ContactSheet leadId={openId} onClose={() => setOpenId(null)} leadView />
    </>
  );
}
