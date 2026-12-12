'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { authHeaders } from '@/lib/services/http';
import { keepAwake } from '@/lib/keep-awake';
import { cx } from '@/lib/utils';
import { Button, Card, Chip, Field, Input, Select } from '@/components/ui/primitives';
import { AdapterNote, Spinner } from '@/components/ui/feedback';
import {
  ACTIVE_STATUSES, CONSENT_NOTE_MAX, DEFAULT_OPTIONS, JOB_STATUS_HE, PLATFORM_HE, stepPause, type ImportOptions, type JobStatus, type Platform,
} from '@/features/site-import/types';
import { SiteImportReport, type JobDetails } from './SiteImportReport';

/**
 * "ייבוא אתר" (2.127.0, CLAUDE.md "ייבוא אתר") — the platform owner copies a WooCommerce / Shopify store into a business's Dream
 * store, with the site owner's consent: scan (nothing is written) → a preview → "ייבוא כטיוטות" → progress → a report. Everything
 * goes in as drafts (not on the site); the server does the work (/api/admin/site-import), and the cron goes on every minute when
 * this screen is closed. While it is open, the screen asks for the next piece of work itself, so it goes faster.
 */
type Biz = { id: string; name: string };
type StoreInfo = { id: string; status: string; slug: string | null; currency: string } | null;
type JobRow = { id: string; platform: Platform; source_origin: string; status: JobStatus; created_at: string; finished_at: string | null; last_error: string | null; progress: any };

async function api(path: string, init: RequestInit = {}) {
  const r = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', ...(await authHeaders()), ...(init.headers ?? {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.message || j.code || 'שגיאה'), { code: j.code });
  return j;
}
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' }) : '');

export function SiteImportPanel() {
  const [businesses, setBusinesses] = useState<Biz[] | null>(null);
  const [businessId, setBusinessId] = useState('');
  const [info, setInfo] = useState<{ store: StoreInfo; jobs: JobRow[] } | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        await api('/api/admin/site-import');
      } catch (e: any) { if (e.code === 'migration_missing') { setMissing(e.message); return; } }
      try {
        const j = await api('/api/admin/businesses');
        setBusinesses((j.businesses ?? []).map((b: any) => ({ id: b.id, name: b.name })));
      } catch (e: any) { setError(e.message); }
    })();
  }, []);

  const loadBusiness = useCallback(async (id: string) => {
    setError(null);
    if (!id) { setInfo(null); setJobId(null); return; }
    try {
      const j = await api(`/api/admin/site-import?businessId=${encodeURIComponent(id)}`);
      setInfo(j); setMissing(null);
      const active = (j.jobs as JobRow[]).find((x) => ACTIVE_STATUSES.includes(x.status));
      setJobId((cur) => (cur && (j.jobs as JobRow[]).some((x) => x.id === cur) ? cur : active?.id ?? null));
    } catch (e: any) {
      if (e.code === 'migration_missing') setMissing(e.message); else setError(e.message);
    }
  }, []);
  useEffect(() => { void loadBusiness(businessId); }, [businessId, loadBusiness]);

  if (missing) return <AdapterNote title="ייבוא אתר עוד לא זמין.">{missing}</AdapterNote>;
  const store = info?.store ?? null;
  const active = info?.jobs.find((x) => ACTIVE_STATUSES.includes(x.status));

  return (
    <div className="stack-y-4">
      <Card>
        <strong className="block">ייבוא אתר</strong>
        <p className="mt-1 text-sm text-muted">
          העתקת מוצרים, קטגוריות ועמודים מאתר WooCommerce או Shopify לחנות של עסק — רק באישור של בעל/ת האתר. הכול נכנס כטיוטות: שום דבר לא עולה לאתר,
          ושום דבר לא נכתב לפני "ייבוא כטיוטות".
        </p>
        <div className="mt-4 max-w-md">
          <Field label="לאיזה עסק">
            <Select value={businessId} onChange={(e) => { setJobId(null); setBusinessId(e.target.value); }} aria-label="עסק">
              <option value="">{businesses ? 'בחירת עסק…' : 'טוען…'}</option>
              {(businesses ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
        </div>
        {businessId && info && !store && <p className="mt-3 text-sm text-warn">לעסק הזה אין עדיין חנות — צריך קודם לפתוח חנות ב"מכירה באתר".</p>}
        {store && store.status !== 'draft' && (
          <p className="mt-3 rounded-xl bg-(--warn-bg,#fff7e6) px-3 py-2 text-sm text-warn">
            החנות של העסק כבר באוויר. המוצרים ייכנסו כטיוטות (לא באתר) — אבל לוגו, פרטי קשר וצבעים לא יוחלו, רק יוצעו.
          </p>
        )}
        {error && <p className="mt-3 text-sm text-warn" role="alert">{error}</p>}
      </Card>

      {businessId && store && !active && !jobId && <NewJob businessId={businessId} onCreated={(id) => { setJobId(id); void loadBusiness(businessId); }} />}
      {jobId && <JobView key={jobId} id={jobId} storeStatus={store?.status ?? null} onChanged={(next) => { if (next) setJobId(next); void loadBusiness(businessId); }}
        onClose={active?.id === jobId ? undefined : () => setJobId(null)} />}

      {info && info.jobs.length > 0 && (
        <Card>
          <strong className="block">היסטוריה</strong>
          <div className="mt-3 grid gap-2">
            {info.jobs.map((x) => (
              <button key={x.id} type="button" onClick={() => setJobId(x.id)}
                className={cx('flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start text-sm', x.id === jobId ? 'border-primary' : 'border-line')}>
                <span><span dir="ltr">{x.source_origin.replace(/^https:\/\//, '')}</span> · {PLATFORM_HE[x.platform]}</span>
                <span className="text-xs text-muted">{JOB_STATUS_HE[x.status]} · {when(x.created_at)}</span>
              </button>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function NewJob({ businessId, onCreated }: { businessId: string; onCreated: (id: string) => void }) {
  const [url, setUrl] = useState('');
  const [consent, setConsent] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function scan() {
    setBusy(true); setError(null);
    try {
      const j = await api('/api/admin/site-import', { method: 'POST', body: JSON.stringify({ businessId, url, consent, consentNote: note }) });
      onCreated(j.job.id);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  return (
    <Card>
      <strong className="block">סריקת אתר</strong>
      <div className="mt-3 grid max-w-xl gap-3">
        <Field label="כתובת האתר">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} dir="ltr" inputMode="url" placeholder="https://example.co.il" aria-label="כתובת האתר" />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-5 w-5 accent-(--primary)" />
          <span>בעל/ת האתר אישר/ה להעתיק את התוכן שלו ל-Dream.</span>
        </label>
        <Field label="מי אישר ואיך">
          <Input value={note} maxLength={CONSENT_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="למשל: שגית, בוואטסאפ, 12.12" aria-label="מי אישר ואיך" />
        </Field>
        <div>
          <Button variant="primary" onClick={scan} disabled={busy || !url.trim() || !consent || !note.trim()}>{busy ? <><Spinner />בודק את האתר…</> : 'סריקה'}</Button>
        </div>
        <p className="text-xs text-muted">הסריקה רק קוראת את האתר — שום דבר לא נכתב ב-Dream. היא נמשכת כמה דקות, ואפשר לסגור את המסך בזמן שהיא רצה.</p>
        {error && <p className="text-sm text-warn" role="alert">{error}</p>}
      </div>
    </Card>
  );
}

function JobView({ id, storeStatus, onChanged, onClose }: { id: string; storeStatus: string | null; onChanged: (next?: string) => void; onClose?: () => void }) {
  const [d, setD] = useState<JobDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [options, setOptions] = useState<ImportOptions>(DEFAULT_OPTIONS);
  const [confirm, setConfirm] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try { const j = await api(`/api/admin/site-import/${id}`); if (alive.current) { setD(j); setError(null); } return j as JobDetails; }
    catch (e: any) { if (alive.current) setError(e.message); return null; }
  }, [id]);

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const runningNow = d?.job.status === 'scanning' || d?.job.status === 'importing';
  // while the screen is open and the job runs: the next piece of work at once (the cron does it every minute otherwise).
  // One loop per effect run (`on`), so a restart never leaves two loops asking for work.
  useEffect(() => {
    let on = true;
    let release: (() => void) | null = null;
    (async () => {
      let j = await load();
      while (on && j && (j.job.status === 'scanning' || j.job.status === 'importing')) {
        release ??= keepAwake();
        try {
          const s = await api(`/api/admin/site-import/${id}/step`, { method: 'POST' });
          // another runner (the cron) holds the job, or it is not due yet: wait a little before asking again — never a tight loop
          const pause = stepPause(s?.run);
          if (pause) await new Promise((r) => setTimeout(r, pause));
        } catch { await new Promise((r) => setTimeout(r, 15_000)); }
        if (!on) break;
        j = await load();
        const wait = j ? Date.parse(j.job.next_run_at) - Date.now() : 0;
        if (on && wait > 0) await new Promise((r) => setTimeout(r, Math.min(wait, 60_000)));
      }
      release?.(); release = null;
      if (on && j && runningNow) onChanged();
    })();
    return () => { on = false; release?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, load, runningNow]);

  async function act(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true); setError(null);
    try {
      const j = await api(`/api/admin/site-import/${id}`, { method: 'PATCH', body: JSON.stringify({ action, ...extra }) });
      if (j.job.id !== id) onChanged(j.job.id); else { await load(); onChanged(); }
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }

  if (!d) return <Card>{error ? <p className="text-sm text-warn">{error}</p> : <span className="flex items-center gap-2 text-muted"><Spinner />טוען…</span>}</Card>;
  const job = d.job;
  const running = job.status === 'scanning' || job.status === 'importing';
  const draftStore = storeStatus === 'draft';

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong><span dir="ltr">{job.source_origin.replace(/^https:\/\//, '')}</span> · {PLATFORM_HE[job.platform]}</strong>
        <span className={cx('text-sm font-bold', job.status === 'failed' ? 'text-(--danger)' : job.status === 'done' ? 'text-ok' : 'text-muted')} data-status={job.status}>
          {running && <Spinner />} {JOB_STATUS_HE[job.status]}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">אישור: {job.consent_note} · {when(job.consent_at)}</p>
      {job.progress?.message && <p className="mt-2 text-sm text-muted">{job.progress.message}</p>}
      {job.waiting && <p className="mt-2 text-sm text-muted" role="status">{job.waiting}</p>}
      {job.last_error && job.status === 'failed' && <p className="mt-2 text-sm text-(--danger)">{job.last_error}</p>}

      {running && (
        <div className="mt-4 stack-y-3">
          <Progress d={d} />
          <p className="text-sm text-muted">אפשר לסגור — ממשיך ברקע כל דקה.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => act('pause')} disabled={busy}>השהיה</Button>
            <Button size="sm" variant="ghost" onClick={() => act('cancel')} disabled={busy}>ביטול</Button>
          </div>
        </div>
      )}
      {job.status === 'paused' && (
        <div className="mt-4 stack-y-3">
          <Progress d={d} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" onClick={() => act('resume')} disabled={busy}>המשך</Button>
            <Button size="sm" variant="ghost" onClick={() => act('cancel')} disabled={busy}>ביטול</Button>
          </div>
        </div>
      )}

      {job.status === 'scanned' && job.scan && (
        <div className="mt-4 stack-y-4">
          <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm font-semibold">תצוגה מקדימה — שום דבר לא נכתב עדיין.</p>
          <Preview scan={job.scan} />
          {!job.scan.blocked && (
            <div className="stack-y-2">
              <strong className="block text-sm">אפשרויות</strong>
              <Opt on={options.active} set={(v) => setOptions({ ...options, active: v })}>המוצרים פעילים בקופה (מומלץ)</Opt>
              <Opt on={options.updateBySku} set={(v) => setOptions({ ...options, updateBySku: v })}>לעדכן מוצרים שכבר קיימים ב-Dream עם אותו מק״ט</Opt>
              <Opt on={options.applyLogo} disabled={!draftStore} set={(v) => setOptions({ ...options, applyLogo: v })}>להעתיק את הלוגו (רק אם אין לוגו)</Opt>
              <Opt on={options.applyContact} disabled={!draftStore} set={(v) => setOptions({ ...options, applyContact: v })}>להעתיק טלפון, וואטסאפ ומייל (רק לשדות ריקים)</Opt>
              <Opt on={options.applyColors} disabled={!draftStore} set={(v) => setOptions({ ...options, applyColors: v })}>להעתיק צבעים לטיוטת העיצוב (רק בניגוד מספיק)</Opt>
              {!draftStore && <p className="text-xs text-muted">החנות באוויר — לוגו, פרטי קשר וצבעים יוצגו בדוח כהצעה בלבד.</p>}
              <label className="flex items-start gap-2 pt-2 text-sm">
                <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} className="mt-0.5 h-5 w-5 accent-(--primary)" />
                <span>בדקתי את התצוגה המקדימה. המוצרים, הקטגוריות והעמודים ייכנסו כטיוטות — לא באתר.</span>
              </label>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {!job.scan.blocked && <Button variant="primary" onClick={() => act('start', { confirm, options })} disabled={busy || !confirm}>{busy ? <><Spinner />מתחיל…</> : 'ייבוא כטיוטות'}</Button>}
            <Button variant="ghost" onClick={() => act('rescan')} disabled={busy}>סריקה מחדש</Button>
            <Button variant="ghost" onClick={() => act('cancel')} disabled={busy}>ביטול</Button>
          </div>
        </div>
      )}

      {(job.status === 'done' || job.status === 'failed' || job.status === 'cancelled') && (
        <div className="mt-4 stack-y-4">
          <SiteImportReport id={id} first={d} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => act('rescan')} disabled={busy}>ייבוא חוזר (מעדכן, לא משכפל)</Button>
            {onClose && <Button size="sm" variant="ghost" onClick={onClose}>סגירה</Button>}
          </div>
        </div>
      )}
      {error && <p className="mt-3 text-sm text-warn" role="alert">{error}</p>}
    </Card>
  );
}

function Opt({ on, set, disabled, children }: { on: boolean; set: (v: boolean) => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <label className={cx('flex items-start gap-2 text-sm', disabled && 'opacity-50')}>
      <input type="checkbox" checked={on && !disabled} disabled={disabled} onChange={(e) => set(e.target.checked)} className="mt-0.5 h-5 w-5 accent-(--primary)" />
      <span>{children}</span>
    </label>
  );
}

const KIND_ORDER: [string, string][] = [['collection', 'קטגוריות'], ['product', 'מוצרים'], ['variant', 'וריאנטים'], ['image', 'תמונות מוצר'], ['page', 'עמודים'], ['page_image', 'תמונות מעמודים'], ['redirect', 'הפניות']];
function Progress({ d }: { d: JobDetails }) {
  const rows = KIND_ORDER.filter(([k]) => d.counts[k]).map(([k, label]) => {
    const c = d.counts[k];
    const total = Object.values(c).reduce((a, b) => a + b, 0);
    return { k, label, total, done: total - (c.pending ?? 0), failed: c.failed ?? 0 };
  });
  if (!rows.length) return <p className="text-sm text-muted">{d.job.stage === 'scan' ? 'קורא את האתר…' : 'מתכנן…'}</p>;
  return (
    <div className="grid gap-2">
      {rows.map((r) => (
        <div key={r.k} className="text-sm">
          <div className="flex justify-between gap-2"><span>{r.label}</span><span className="tabular-nums text-muted">{r.done}/{r.total}{r.failed ? ` · ${r.failed} נכשלו` : ''}</span></div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-primary" style={{ width: `${r.total ? (r.done / r.total) * 100 : 0}%` }} /></div>
        </div>
      ))}
    </div>
  );
}

function Preview({ scan }: { scan: any }) {
  const c = scan.counts ?? {};
  const plan = scan.plan ?? {};
  const line = (p: any) => (p ? [p.create && `${p.create} חדשים`, p.update && `${p.update} יעודכנו`, p.unchanged && `${p.unchanged} ללא שינוי`, p.link && `${p.link} יקושרו לקיימים`, p.skip && `${p.skip} ידולגו`].filter(Boolean).join(' · ') : '');
  return (
    <div className="stack-y-4">
      <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <Num label="מוצרים" n={c.products} sub={line(plan.product)} />
        <Num label="וריאנטים" n={c.variants} />
        <Num label="תמונות" n={c.images} />
        <Num label="קטגוריות" n={c.collections} sub={line(plan.collection)} />
        <Num label="עמודים" n={c.pages} sub={line(plan.page)} />
        <Num label="תמונות בעמודים" n={c.pageImages} />
        <Num label="טפסים" n={c.forms} />
      </div>
      {(scan.findings ?? []).length > 0 && (
        <ul className="grid gap-1.5">
          {scan.findings.map((f: any, k: number) => (
            <li key={k} className={cx('rounded-xl px-3 py-2 text-sm', f.level === 'block' ? 'bg-(--danger)/10 font-semibold text-(--danger)' : f.level === 'warn' ? 'bg-surface-2 text-warn' : 'bg-surface-2')}>
              {f.level === 'block' ? 'חוסם: ' : ''}{f.text}
            </li>
          ))}
        </ul>
      )}
      {(scan.sample ?? []).length > 0 && (
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="תצוגה מקדימה של המוצרים">
          <table className="w-full min-w-[560px] text-sm">
            <thead className="text-xs text-muted"><tr>{['מוצר', 'מחיר', 'מק״ט', 'תמונות', 'וריאנטים', 'מה יקרה'].map((h) => <th key={h} className="px-2 py-1.5 text-start font-semibold">{h}</th>)}</tr></thead>
            <tbody>
              {scan.sample.map((p: any, k: number) => (
                <tr key={k} className="border-t border-line align-top">
                  <td className="max-w-[220px] px-2 py-1.5">{p.name}{p.notes?.length ? <span className="block text-xs text-muted">{p.notes.join(' · ')}</span> : null}</td>
                  <td className="px-2 py-1.5 tabular-nums" dir="ltr">{p.price ?? '—'}{p.regular && p.regular !== p.price ? <s className="ms-1 text-muted">{p.regular}</s> : null}</td>
                  <td className="px-2 py-1.5" dir="ltr">{p.sku || '—'}</td>
                  <td className="px-2 py-1.5">{p.images}</td>
                  <td className="px-2 py-1.5">{p.variants}</td>
                  <td className="px-2 py-1.5">{p.actionHe}{p.reason ? <span className="block text-xs text-muted">{p.reason}</span> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(scan.skipped ?? []).length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">ידולגו ({scan.skipped.length})</summary>
          <ul className="mt-2 grid gap-1">{scan.skipped.map((s: any, k: number) => <li key={k}>{s.kind}: {s.name} — <span className="text-muted">{s.reason}</span></li>)}</ul>
        </details>
      )}
      {scan.settings?.found && (
        <details className="text-sm">
          <summary className="cursor-pointer font-semibold">פרטי החנות שנמצאו באתר</summary>
          <ul className="mt-2 grid gap-1" dir="auto">
            {scan.settings.found.logo && <li>לוגו: <span dir="ltr">{scan.settings.found.logo}</span></li>}
            {scan.settings.found.phone && <li>טלפון: <span dir="ltr">{scan.settings.found.phone}</span></li>}
            {scan.settings.found.whatsapp && <li>וואטסאפ: <span dir="ltr">{scan.settings.found.whatsapp}</span></li>}
            {scan.settings.found.email && <li>מייל: <span dir="ltr">{scan.settings.found.email}</span></li>}
            {Object.entries(scan.settings.found.colors ?? {}).filter(([, v]) => v).map(([k, v]) => <li key={k}>צבע {k === 'primary' ? 'ראשי' : 'משני'}: <span dir="ltr">{String(v)}</span></li>)}
          </ul>
        </details>
      )}
      {(scan.forms ?? []).length > 0 && <p className="text-xs text-muted">טפסים לא מועתקים — אפשר להפעיל טופס יצירת קשר בעורך האתר.</p>}
    </div>
  );
}
function Num({ label, n, sub }: { label: string; n?: number; sub?: string }) {
  return (
    <div className="rounded-xl bg-surface-2 px-3 py-2">
      <p className="text-xs text-muted">{label}</p>
      <p className="font-display text-xl font-extrabold tabular-nums">{n ?? 0}</p>
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </div>
  );
}
