'use client';
import { useCallback, useEffect, useId, useState } from 'react';
import { Button, SmallSelect } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { cx } from '@/lib/utils';
import type { Lead } from '@/types';
import { useApp } from '@/lib/store';
import { NO_DEPARTMENT, REPEAT_PREFIX, WA_NOT_CONNECTED, noticeLine, type NoticeView } from './lead-routing';
import { loadCard, patchLeadRouting, postAssignment, useLeadRouting, type CardRouting } from './lead-routing-data';

const TONE = { ok: 'text-(--ok,#16a34a)', wait: 'text-ink-2', bad: 'text-(--danger)', off: 'text-muted' } as const;

/**
 * The contact card's department, person and WhatsApp messages (2.99): which department, who is responsible ("אחראי"), why
 * (the form / the campaign / the question), when the message went out — or why not, with Meta's code. The owner moves the lead
 * to another person (and may send it to them on WhatsApp), and sends again a message that failed or was skipped.
 * Shown only in a business that uses departments (a team, or a contact that was routed).
 */
export function LeadRoutingPanel({ lead }: { lead: Lead }) {
  const { view } = useLeadRouting();
  const ids = useId();
  const [card, setCard] = useState<CardRouting | null>(null);
  const [to, setTo] = useState('');
  const [toDept, setToDept] = useState('');
  const [send, setSend] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const uses = Boolean(view && (view.staff.length || lead.routedAt || lead.assignedStaffId));

  const load = useCallback(async () => {
    const r = await loadCard(lead.id);
    if (r.ok && r.body?.ready) { setCard(r.body); patchLeadRouting(r.body.lead); }
  }, [lead.id]);
  useEffect(() => {
    setCard(null); setMsg(null); setTo(''); setToDept(''); setSend(true);
    if (uses) void load();
  }, [lead.id, uses, load]);

  if (!view || !uses) return null;
  const staffName = (id: string | null | undefined) => view.staff.find((s) => s.id === id)?.name ?? '';
  const dept = view.departments.find((d) => d.id === lead.departmentId);
  const active = view.staff.filter((s) => s.active);
  const notices = card?.notifications ?? [];

  async function act(key: string, body: Record<string, unknown>) {
    setBusy(key); setMsg(null);
    const r = await postAssignment(body);
    setBusy(null);
    if (!r.ok) { setMsg({ ok: false, text: r.body?.message ?? 'הפעולה לא הצליחה.' }); return; }
    if (r.body?.lead) { setCard(r.body); patchLeadRouting(r.body.lead); }
    // the server wrote a note in the history — show it on the open card (only that row: a reload could drop a write still on its way)
    const note = r.body?.note as { id: string; at: string; body: string } | null | undefined;
    if (note?.id) useApp.setState((s) => (s.activities.some((a) => a.id === note.id) ? s
      : { activities: [{ id: note.id, leadId: lead.id, kind: 'note', body: note.body, at: note.at }, ...s.activities] }));
    const sent = r.body?.sent;
    if (sent?.status === 'sent') setMsg({ ok: true, text: 'נשלח בוואטסאפ ✓' });
    else if (sent?.status === 'failed') setMsg({ ok: false, text: `לא נשלח — קוד ${sent.code}` });
    else if (sent?.message) setMsg({ ok: false, text: sent.message });
    else if (r.body?.warning) setMsg({ ok: false, text: r.body.warning });
    else setMsg({ ok: true, text: 'נשמר ✓' });
  }

  return (
    <section aria-label="מחלקה ואחראי" className="mb-4 rounded-2xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="font-semibold">🏷️ {dept ? `מחלקה: ${dept.name}${dept.active ? '' : ' (הוסרה)'}` : lead.routedAt ? NO_DEPARTMENT : 'מחלקה: —'}</span>
        <span className="font-semibold">👤 אחראי: {staffName(lead.assignedStaffId) || '—'}</span>
      </div>
      {lead.routedBy && <p className="mt-0.5 text-xs text-muted" dir="auto">{lead.routedBy.startsWith(REPEAT_PREFIX) ? `פנייה אחרונה: ${lead.routedBy.slice(REPEAT_PREFIX.length)}` : `לפי ${lead.routedBy}`}</p>}

      {notices.length > 0 && (
        <ul className="mt-2 grid gap-1.5">
          {notices.map((n: NoticeView) => {
            const line = noticeLine(n);
            return (
              <li key={n.id} className="text-sm">
                <span className={cx('font-semibold', TONE[line.tone])}>{line.text}</span>
                {line.hint && <span className="block text-xs text-ink-2">{line.hint}</span>}
                {n.error?.message && n.status === 'failed' && <span className="block text-xs text-muted" dir="ltr">{n.error.message}{n.error.fbtrace ? ` · fbtrace ${n.error.fbtrace}` : ''}</span>}
                {view.owner && line.resend && (
                  <button type="button" disabled={Boolean(busy) || !view.connected} onClick={() => act(n.id, { action: 'resend', id: n.id })}
                    className="min-h-9 text-xs font-semibold text-primary underline disabled:text-muted disabled:no-underline">
                    {busy === n.id ? 'בשליחה…' : n.status === 'failed' ? 'לשלוח שוב' : 'לשלוח עכשיו'}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!view.connected && notices.length === 0 && <p className="mt-1 text-xs text-muted">{WA_NOT_CONNECTED} — הלידים משויכים, אבל הודעות לא נשלחות.</p>}

      {/* 2.151: another department — its person becomes responsible; no WhatsApp message (that is "העברה לאחראי אחר") */}
      {view.owner && view.departments.some((d) => d.active && d.id !== lead.departmentId) && (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
          <div className="grid min-w-0 gap-1">
            <label htmlFor={`${ids}-dept`} className="text-xs font-semibold text-ink-2">מחלקה אחרת</label>
            <SmallSelect id={`${ids}-dept`} value={toDept} onChange={(e) => setToDept(e.target.value)} className="h-11 w-48">
              <option value="">בחירה…</option>
              {view.departments.filter((d) => d.active && d.id !== lead.departmentId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </SmallSelect>
          </div>
          <Button size="sm" variant="primary" disabled={!toDept || Boolean(busy)}
            onClick={async () => { await act('dept', { action: 'department', leadId: lead.id, departmentId: toDept }); setToDept(''); }}>
            {busy === 'dept' ? <><Spinner />משנה…</> : 'שינוי מחלקה'}
          </Button>
        </div>
      )}

      {view.owner && active.length > 0 && (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
          <div className="grid min-w-0 gap-1">
            <label htmlFor={`${ids}-to`} className="text-xs font-semibold text-ink-2">העברה לאחראי אחר</label>
            <SmallSelect id={`${ids}-to`} value={to} onChange={(e) => setTo(e.target.value)} className="h-11 w-48">
              <option value="">בחירה…</option>
              {/* the person responsible now too — only to send them the lead (e.g. after "שינוי מחלקה", which sends nothing) */}
              {active.map((s) => <option key={s.id} value={s.id}>{s.name}{s.id === lead.assignedStaffId ? ' (אחראי/ת עכשיו)' : ''}</option>)}
              {lead.assignedStaffId && <option value="none">בלי אחראי</option>}
            </SmallSelect>
          </div>
          {to && to !== 'none' && (
            <label className="flex min-h-10 items-center gap-1.5 text-sm">
              <input type="checkbox" checked={send} onChange={(e) => setSend(e.target.checked)} className="h-4 w-4" />
              לשלוח את הליד בוואטסאפ
            </label>
          )}
          <Button size="sm" variant="primary" disabled={!to || Boolean(busy) || (to === lead.assignedStaffId && !send)}
            onClick={() => act('assign', { action: 'assign', leadId: lead.id, staffId: to === 'none' ? null : to, send: to !== 'none' && send })}>
            {busy === 'assign' ? <><Spinner />בהעברה…</> : to && to === lead.assignedStaffId ? 'שליחה בוואטסאפ' : 'העברה'}
          </Button>
        </div>
      )}
      {msg && <p role="status" className={cx('mt-2 text-sm font-semibold', msg.ok ? 'text-(--ok,#16a34a)' : 'text-warn')}>{msg.text}</p>}
    </section>
  );
}
