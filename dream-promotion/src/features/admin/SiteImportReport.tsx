'use client';
import { useEffect, useState } from 'react';
import { authHeaders } from '@/lib/services/http';
import { cx } from '@/lib/utils';
import { Button, Chip } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { STATE_HE, type ItemState, type JobStatus, type Platform } from '@/features/site-import/types';

/**
 * The report of a site import (2.127.0): what happened to every product, category, page, picture and redirect — Dream read back
 * and compared with the source ("השוואה") — filtered by kind and state, and as CSV. Only reads.
 */
export interface JobDetails {
  job: {
    id: string; platform: Platform; source_origin: string; status: JobStatus; consent_note: string; consent_at: string; created_at: string;
    started_at: string | null; finished_at: string | null; next_run_at: string; last_error: string | null; progress: any; scan: any; stage: string | null; step: string | null;
    /** a running job waiting for an earlier step's lease to end (the server says so in Hebrew) */
    waiting?: string | null;
  };
  counts: Record<string, Record<string, number>>;
  items: { id: string; kind: string; name: string; source_url: string | null; state: ItemState; reason: string | null; compare: any }[];
  page: number; more: boolean;
}

const KINDS: [string, string][] = [['product', 'מוצרים'], ['variant', 'וריאנטים'], ['image', 'תמונות מוצר'], ['collection', 'קטגוריות'], ['page', 'עמודים'],
  ['page_image', 'תמונות מעמודים'], ['redirect', 'הפניות'], ['setting', 'פרטי החנות'], ['form', 'טפסים']];
const STATES: ItemState[] = ['created', 'updated', 'unchanged', 'linked', 'skipped', 'failed', 'pending'];

function compareText(c: any): string {
  if (!c) return '';
  if (Array.isArray(c.mismatches)) return c.mismatches.length ? `לא תואם: ${c.mismatches.join(', ')}` : 'תואם למקור';
  if (Array.isArray(c.suggestions) || Array.isArray(c.applied)) return [...(c.applied?.length ? [`הוחל: ${c.applied.join(', ')}`] : []), ...(c.suggestions ?? [])].join(' · ');
  if (c.url) return `הועתקה: ${c.url}`;
  return '';
}

export function SiteImportReport({ id, first }: { id: string; first: JobDetails }) {
  const [kind, setKind] = useState('product');
  const [state, setState] = useState<ItemState | ''>('');
  const [page, setPage] = useState(0);
  const [d, setD] = useState<JobDetails>(first);
  const [loading, setLoading] = useState(false);
  const [csvBusy, setCsvBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let on = true;
    (async () => {
      setLoading(true);
      try {
        const q = new URLSearchParams({ kind, page: String(page), ...(state ? { state } : {}) });
        const r = await fetch(`/api/admin/site-import/${id}?${q}`, { headers: await authHeaders() });
        const j = await r.json();
        if (!r.ok) throw new Error(j.message || j.code);
        if (on) { setD(j); setError(null); }
      } catch (e: any) { if (on) setError(e.message); } finally { if (on) setLoading(false); }
    })();
    return () => { on = false; };
  }, [id, kind, state, page]);

  async function csv() {
    setCsvBusy(true); setError(null);
    try {
      const r = await fetch(`/api/admin/site-import/${id}/report`, { headers: await authHeaders() });
      if (!r.ok) throw new Error('הדוח לא נוצר');
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url; a.download = `site-import-${d.job.source_origin.replace(/^https:\/\//, '')}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e: any) { setError(e.message); } finally { setCsvBusy(false); }
  }

  const total = (k: string) => Object.values(d.counts[k] ?? {}).reduce((a, b) => a + b, 0);
  return (
    <div className="stack-y-3" data-testid="site-import-report">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>דוח הייבוא</strong>
        <Button size="sm" variant="ghost" onClick={csv} disabled={csvBusy}>{csvBusy ? <><Spinner />מכין…</> : 'הורדת הדוח (CSV)'}</Button>
      </div>
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="סיכום הייבוא לפי סוג">
        <table className="w-full min-w-[520px] text-sm">
          <thead className="text-xs text-muted"><tr><th className="px-2 py-1 text-start font-semibold">סוג</th>
            {STATES.filter((s) => s !== 'pending').map((s) => <th key={s} className="px-2 py-1 text-start font-semibold">{STATE_HE[s]}</th>)}</tr></thead>
          <tbody>
            {KINDS.filter(([k]) => total(k)).map(([k, label]) => (
              <tr key={k} className="border-t border-line">
                <td className="px-2 py-1">{label}</td>
                {STATES.filter((s) => s !== 'pending').map((s) => <td key={s} className={cx('px-2 py-1 tabular-nums', s === 'failed' && d.counts[k]?.[s] ? 'font-bold text-(--danger)' : '')}>{d.counts[k]?.[s] ?? 0}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-2">
        {KINDS.filter(([k]) => total(k)).map(([k, label]) => <Chip key={k} on={kind === k} onClick={() => { setKind(k); setPage(0); }}>{label}</Chip>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Chip on={!state} onClick={() => { setState(''); setPage(0); }}>הכול</Chip>
        {STATES.filter((s) => d.counts[kind]?.[s]).map((s) => <Chip key={s} on={state === s} onClick={() => { setState(s); setPage(0); }}>{STATE_HE[s]}</Chip>)}
      </div>
      {loading && <span className="flex items-center gap-2 text-sm text-muted"><Spinner />טוען…</span>}
      <ul className="grid gap-1.5">
        {d.items.map((i) => (
          <li key={i.id} className="rounded-xl border border-line px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold" dir="auto">{i.name}</span>
              <span className={cx('text-xs font-bold', i.state === 'failed' ? 'text-(--danger)' : i.state === 'skipped' ? 'text-warn' : 'text-muted')}>{STATE_HE[i.state]}</span>
            </div>
            {i.reason && <p className="mt-0.5 text-xs text-muted">{i.reason}</p>}
            {compareText(i.compare) && <p className={cx('mt-0.5 text-xs', i.compare?.ok === false ? 'text-warn' : 'text-muted')} dir="auto">{compareText(i.compare)}</p>}
          </li>
        ))}
        {!d.items.length && !loading && <li className="text-sm text-muted">אין פריטים.</li>}
      </ul>
      {(page > 0 || d.more) && (
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>הקודמים</Button>
          <Button size="sm" variant="ghost" disabled={!d.more} onClick={() => setPage(page + 1)}>הבאים</Button>
        </div>
      )}
      {error && <p className="text-sm text-warn" role="alert">{error}</p>}
    </div>
  );
}
