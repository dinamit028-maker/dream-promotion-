'use client';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Chip, Input, PageHead, Pill } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { Switch } from '@/features/catalog/PublishSwitch';
import type { CatalogItem, CatalogVariant } from '@/features/catalog/catalog';
import { loadCatalog } from '@/features/catalog/data';
import { uploadStorePicture } from '@/features/catalog/upload';
import { AreaRow, NeedsStore, Notice, TextRow } from './ui';
import { useStoreData } from './useStoreData';
import {
  audienceLabel, draftOfLook, emptyLook, LOOK_AUDIENCES, LOOK_LIMITS, LOOKS_PER_AUDIENCE, lookable, lookProblem, moveItem,
  type LookAudience, type LookDraft, type LookRow,
} from './looks';
import { deleteLook, loadLooks, orderLooks, saveLook, setLookPublished } from './looks-data';

/**
 * "לוקים" (2.145, Shop the Look): a picture of a model and the products in it — by collection (women, men, a mixed campaign),
 * in an order of their own. The site shows them in a carousel at /looks, with each product's own price, colors, sizes and
 * stock (never a variant the look makes up). Not on the site until "באתר" is on.
 */
export function StoreLooks() {
  return <Suspense fallback={<div className="py-10 text-center"><Spinner /></div>}><Looks /></Suspense>;
}

function Looks() {
  const { data, error, loading } = useStoreData();
  const [looks, setLooks] = useState<LookRow[] | null>(null);
  const [catalog, setCatalog] = useState<{ items: CatalogItem[]; variants: CatalogVariant[] } | null>(null);
  const [edit, setEdit] = useState<LookDraft | null>(null);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const storeId = data?.store?.id ?? null;

  const reload = async () => {
    if (!storeId) return;
    const r = await loadLooks(storeId);
    if (r.ok) setLooks(r.data); else { setLooks([]); setMsg({ tone: 'error', text: r.error }); }
  };
  useEffect(() => { void reload(); }, [storeId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void loadCatalog({ media: true }).then((r) => setCatalog(r.ok ? { items: r.data.items, variants: r.data.variants } : { items: [], variants: [] })); }, []);

  if (loading) return <><PageHead title="לוקים" /><p className="flex items-center gap-2 text-muted"><Spinner /> טוען…</p></>;
  if (error && !data) return <><PageHead title="לוקים" /><Notice tone="error">{error}</Notice></>;
  if (!data?.store || !storeId) return <><PageHead title="לוקים" /><NeedsStore /></>;

  if (edit) {
    return <Editor draft={edit} storeId={storeId} catalog={catalog} onClose={() => { setEdit(null); void reload(); }}
      onSaved={async (text) => { await reload(); setEdit(null); setMsg({ tone: 'ok', text }); }} />;
  }

  const of = (a: LookAudience) => (looks ?? []).filter((l) => l.audience === a).sort((x, y) => x.position - y.position);
  const move = async (list: LookRow[], i: number, by: number) => {
    const next = moveItem(list, i, by);
    if (next === list) return;
    setBusy(true); setMsg(null);
    const r = await orderLooks(next);
    setBusy(false);
    if (!r.ok) setMsg({ tone: 'error', text: r.error });
    await reload();
  };
  const toggle = async (l: LookRow) => {
    if (!l.published) {
      const problem = lookProblem({ ...draftOfLook(l), published: true }, catalog?.items ?? null);
      if (problem) { setMsg({ tone: 'error', text: problem }); return; }
    }
    setBusy(true); setMsg(null);
    const r = await setLookPublished(l.id, !l.published);
    setBusy(false);
    if (!r.ok) setMsg({ tone: 'error', text: r.error });
    await reload();
  };

  return (
    <>
      <PageHead title="לוקים" sub="Shop the Look: תמונה של דוגמן או דוגמנית והמוצרים שבה. באתר הם מוצגים בקרוסלה, ומכל לוק אפשר לקנות פריט אחד או את כל הלוק."
        action={<Button variant="primary" onClick={() => { setMsg(null); setEdit(emptyLook()); }}>+ לוק חדש</Button>} />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {!looks ? <p className="flex items-center gap-2 text-muted"><Spinner /> טוען…</p> : LOOK_AUDIENCES.map(({ id, label }) => {
        const list = of(id);
        return (
          <section key={id} className="mb-6" aria-labelledby={`looks-${id}`}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 id={`looks-${id}`} className="text-lg font-bold">{label} <span className="text-sm font-normal text-muted">({list.length})</span></h2>
              <Button variant="soft" size="sm" onClick={() => { setMsg(null); setEdit(emptyLook(id)); }}>+ לוק ל{label}</Button>
            </div>
            {!list.length ? (
              <p className="rounded-lg border border-dashed border-line p-4 text-sm text-muted">עוד אין לוקים. בקרוסלה נראים הכי טוב {LOOKS_PER_AUDIENCE} לוקים בכל קולקציה.</p>
            ) : (
              <ol className="stack-y-2">
                {list.map((l, i) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-3">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={l.sizes['400'] || l.image} alt="" className="h-20 w-16 rounded-md border border-line object-cover" />
                    <button type="button" className="min-w-0 flex-1 text-start" onClick={() => { setMsg(null); setEdit(draftOfLook(l)); }}>
                      <span className="block font-semibold">{l.title || 'לוק בלי שם'}</span>
                      <span className="block text-sm text-muted">{l.items.length} מוצרים</span>
                    </button>
                    <span className="flex items-center gap-2">
                      <Pill tone={l.published ? 'ok' : 'default'}>{l.published ? 'באתר' : 'לא באתר'}</Pill>
                      <Switch on={l.published} disabled={busy} label={l.published ? `להוריד מהאתר: ${l.title || 'לוק'}` : `לפרסם באתר: ${l.title || 'לוק'}`} onClick={() => void toggle(l)} />
                    </span>
                    <span className="flex gap-1">
                      <Button variant="soft" size="sm" aria-label={`להזיז למעלה: ${l.title || 'לוק'}`} disabled={busy || i === 0} onClick={() => void move(list, i, -1)}>▲</Button>
                      <Button variant="soft" size="sm" aria-label={`להזיז למטה: ${l.title || 'לוק'}`} disabled={busy || i === list.length - 1} onClick={() => void move(list, i, 1)}>▼</Button>
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        );
      })}
    </>
  );
}

const variantName = (v: CatalogVariant) => [v.option1, v.option2, v.option3].filter(Boolean).join(' · ');

function Editor({ draft, storeId, catalog, onClose, onSaved }: {
  draft: LookDraft; storeId: string; catalog: { items: CatalogItem[]; variants: CatalogVariant[] } | null;
  onClose: () => void; onSaved: (text: string) => Promise<void>;
}) {
  const [d, setD] = useState<LookDraft>(draft);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<LookDraft>) => setD((x) => ({ ...x, ...patch }));
  const items = catalog?.items ?? [];
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const variantsOf = (id: string) => (catalog?.variants ?? []).filter((v) => v.itemId === id && v.active);
  const found = q.trim()
    ? items.filter((i) => lookable(i) && !d.items.some((x) => x.itemId === i.id) && i.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8)
    : [];

  const upload = async (files: FileList | null) => {
    const f = files?.[0];
    if (file.current) file.current.value = '';
    if (!f) return;
    setUploading(true); setError('');
    const r = await uploadStorePicture(f);
    setUploading(false);
    if (r.ok) set({ image: r.data.sizes[String(Math.max(...Object.keys(r.data.sizes).map(Number)))] || r.data.url, sizes: r.data.sizes });
    else setError(r.error);
  };
  const save = async () => {
    const problem = lookProblem(d, catalog?.items ?? null);
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    const r = await saveLook(storeId, d);
    setBusy(false);
    if (!r.ok) { if (r.id && !d.id) set({ id: r.id }); setError(r.error); return; }
    await onSaved(d.published ? 'הלוק נשמר ומוצג באתר.' : 'הלוק נשמר. הוא לא מוצג באתר עד שתדליקו "באתר".');
  };
  const remove = async () => {
    if (!d.id || !window.confirm('למחוק את הלוק? המוצרים עצמם לא נמחקים.')) return;
    setBusy(true);
    const r = await deleteLook(d.id);
    setBusy(false);
    if (!r.ok) { setError(r.error); return; }
    await onSaved('הלוק נמחק.');
  };

  return (
    <>
      <PageHead title={d.id ? 'עריכת לוק' : 'לוק חדש'} action={<Button variant="ghost" onClick={onClose}>חזרה</Button>} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div>
          <p className="mb-2 text-sm font-semibold text-ink-2">התמונה של הלוק</p>
          <div className="mb-2 flex flex-wrap items-end gap-3">
            {d.image
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={d.sizes['800'] || d.image} alt="" className="aspect-[3/4] w-40 rounded-md border border-line object-cover" />
              : <span className="grid aspect-[3/4] w-40 place-items-center rounded-md border border-dashed border-line text-xs text-muted">אין תמונה</span>}
            <input ref={file} type="file" accept="image/*" className="sr-only" aria-label="התמונה של הלוק" onChange={(e) => void upload(e.target.files)} />
            <Button type="button" variant="ghost" size="sm" disabled={uploading} onClick={() => file.current?.click()}>{uploading ? <><Spinner /> מעלה…</> : d.image ? 'החלפה' : 'העלאה'}</Button>
          </div>
          <p className="mb-4 text-xs text-muted">תמונה לאורך (3:4), מכף רגל ועד ראש. אותה מסגרת ואותו רקע בכל הלוקים נראים הכי טוב בקרוסלה.</p>
          <TextRow label="תיאור התמונה (לקוראי מסך)" value={d.alt} max={LOOK_LIMITS.alt} onChange={(v) => set({ alt: v })}
            hint="למשל: דוגמן בסט אוברשירט פיקה בז׳ ומכנס ישר" />
        </div>
        <div>
          <fieldset className="mb-4">
            <legend className="mb-2 text-sm font-semibold text-ink-2">למי הלוק</legend>
            <div className="flex flex-wrap gap-2">
              {LOOK_AUDIENCES.map((a) => <Chip key={a.id} type="button" on={d.audience === a.id} onClick={() => set({ audience: a.id })}>{a.label}</Chip>)}
            </div>
          </fieldset>
          <TextRow label="שם הלוק" value={d.title} max={LOOK_LIMITS.title} onChange={(v) => set({ title: v })} placeholder="למשל: קז׳ואל אלגנט" />
          <AreaRow label="תיאור קצר (לא חובה)" value={d.caption} max={LOOK_LIMITS.caption} rows={2} onChange={(v) => set({ caption: v })} />

          <p className="mb-2 mt-2 text-sm font-semibold text-ink-2">המוצרים בלוק ({d.items.length}/{LOOK_LIMITS.items})</p>
          {!catalog ? <p className="text-sm text-muted"><Spinner /> טוען מוצרים…</p> : (
            <>
              <ol className="mb-3 stack-y-2">
                {d.items.map((x, i) => {
                  const it = byId.get(x.itemId);
                  const vs = variantsOf(x.itemId);
                  return (
                    <li key={x.itemId} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface p-2">
                      <span className="min-w-0 flex-1">
                        <span className="block font-semibold">{it?.name ?? 'מוצר שנמחק'}</span>
                        {it && !(it.publishOnline && it.active) && <span className="block text-xs text-amber-800 dark:text-amber-200">לא מוצג באתר — הלקוחות לא יראו אותו בלוק</span>}
                      </span>
                      {vs.length > 0 && (
                        <label className="text-sm">
                          <span className="sr-only">הבחירה שמוצגת קודם: {it?.name}</span>
                          <select className="min-h-11 rounded-md border border-line bg-surface px-2" value={x.variantId ?? ''}
                            onChange={(e) => set({ items: d.items.map((y) => (y.itemId === x.itemId ? { ...y, variantId: e.target.value || null } : y)) })}>
                            <option value="">הבחירה הראשונה שבמלאי</option>
                            {vs.map((v) => <option key={v.id} value={v.id}>{variantName(v)}</option>)}
                          </select>
                        </label>
                      )}
                      <span className="flex gap-1">
                        <Button variant="soft" size="sm" aria-label={`למעלה: ${it?.name ?? ''}`} disabled={i === 0} onClick={() => set({ items: moveItem(d.items, i, -1) })}>▲</Button>
                        <Button variant="soft" size="sm" aria-label={`למטה: ${it?.name ?? ''}`} disabled={i === d.items.length - 1} onClick={() => set({ items: moveItem(d.items, i, 1) })}>▼</Button>
                        <Button variant="soft" size="sm" aria-label={`להסיר מהלוק: ${it?.name ?? ''}`} onClick={() => set({ items: d.items.filter((y) => y.itemId !== x.itemId) })}>✕</Button>
                      </span>
                    </li>
                  );
                })}
              </ol>
              {d.items.length < LOOK_LIMITS.items && (
                <div className="mb-4">
                  <label className="mb-1 block text-sm" htmlFor="look-find">הוספת מוצר</label>
                  <Input id="look-find" value={q} onChange={(e) => setQ(e.target.value)} placeholder="חיפוש לפי שם מוצר" autoComplete="off" />
                  {found.length > 0 && (
                    <ul className="mt-2 stack-y-1">
                      {found.map((i) => (
                        <li key={i.id}>
                          <button type="button" className="flex min-h-11 w-full items-center justify-between rounded-md border border-line px-3 text-start hover:bg-surface-2"
                            onClick={() => { set({ items: [...d.items, { itemId: i.id, variantId: null }] }); setQ(''); }}>
                            <span>{i.name}</span><span className="text-sm text-muted">+ הוספה</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {q.trim() && !found.length && <p className="mt-2 text-sm text-muted">לא נמצא מוצר בשם הזה.</p>}
                </div>
              )}
            </>
          )}
          <div className="mb-4 flex items-center gap-3">
            <Switch on={d.published} label="להציג את הלוק באתר" onClick={() => set({ published: !d.published })} />
            <span className="text-sm">{d.published ? 'מוצג באתר' : 'לא מוצג באתר'} · {audienceLabel(d.audience)}</span>
          </div>
          {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy || uploading} onClick={() => void save()}>{busy ? <><Spinner /> שומר…</> : 'שמירה'}</Button>
            <Button variant="ghost" disabled={busy} onClick={onClose}>ביטול</Button>
            {d.id && <Button variant="ghost" disabled={busy} onClick={() => void remove()}>מחיקת הלוק</Button>}
          </div>
        </div>
      </div>
    </>
  );
}
