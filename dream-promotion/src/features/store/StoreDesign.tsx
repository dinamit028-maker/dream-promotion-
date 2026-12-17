'use client';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { cx } from '@/lib/utils';
import { Button, PageHead, Select } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { Switch } from '@/features/catalog/PublishSwitch';
import { publishGuarded, saveDraftGuarded, type KitApplied, type StoreBundle } from './data';
import { baseOf, draftPrint, serialQueue } from './draft-guard';
import { DesignChoices, SectionLayout } from './StoreVariants';
import { kitById, kitPictureShown, kitSettings, type Kit } from './kits';
import { currentKit, KitGallery, KitReady, useKitContext } from './StoreKits';
import { contrast, draftErrors, draftOf, fieldShown, FONTS, SECTION_DEFS, TEMPLATES, type Draft, type FieldDef, type Section } from './theme-fields';
import { dropChangedFieldsTr, savedSettings, settingsSizeProblem, syncI18n, TR_LOST } from './theme-i18n';
import { GlobalTr, SectionTr } from './ThemeTr';
import { jpegStorePicture } from '@/features/catalog/images';
import type { CollectionRow, ThemeVersion } from './store';
import { PreviewButton } from './StoreSettings';
import { AreaRow, Block, DraftConflict, NeedsStore, Notice, PicturePicker, TextRow } from './ui';
import { useStoreData } from './useStoreData';
import { VisualEditor } from './StoreVisual';
import { ColumnsField } from './BlockEditor';
import { SectionStyle } from './SectionStyle';
import { BusinessEditor } from './StoreBusiness';

/**
 * "עיצוב" (2.55, the basic editor of stage 2): the template "שקיות ממותגות", its colours and corners, the bar at the top,
 * the home page's sections (shown / hidden, their order, their texts and pictures) and the product page's options.
 * Edits are saved as the one draft; "תצוגה מקדימה" shows the draft; "פרסום" puts it on the site — and an older version
 * can be published again. The storefront checks every value again.
 */
export function StoreDesign() {
  return <Suspense fallback={<div className="py-10 text-center"><Spinner /></div>}><Design /></Suspense>;
}

function Design() {
  const { data, error, loading, reload } = useStoreData();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [kits, setKits] = useState(false);
  const [applied, setApplied] = useState<{ kit: Kit; done: KitApplied } | null>(null);
  const [rev, setRev] = useState(0);
  // "החלפת ערכה" from anywhere (?kits=1)
  useEffect(() => { if (params?.get('kits') === '1') { setKits(true); router.replace(pathname, { scroll: false }); } }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  if (loading) return <><PageHead title="עיצוב" /><p className="flex items-center gap-2 text-muted"><Spinner /> טוען…</p></>;
  if (error && !data) return <><PageHead title="עיצוב" /><Notice tone="error">{error}</Notice></>;
  if (!data?.store) return <><PageHead title="עיצוב" /><NeedsStore /></>;
  // 2.133.0: the draft changed somewhere else — load it again, and the editor starts over from it
  // only when it loaded: a failed load keeps the screen (and its conflict notice) and says what went wrong
  const refresh = async () => {
    const r = await reload();
    if (r.ok) setRev((n) => n + 1);
    return r;   // DraftConflict shows r.error when it did not load
  };
  // the template is the version's (a kit moves the draft to "kit"), the store's own only before any version
  const shown = data.versions.find((v) => v.status === 'draft') ?? data.versions.find((v) => v.status === 'published');
  // "עריכה על האתר" (2.61): the store's page itself, click to edit (?visual=1)
  if (params?.get('visual') === '1') {
    return <VisualEditor key={rev} bundle={data} template={shown?.template ?? data.store.template} versions={data.versions} reload={reload} onRefresh={refresh}
      onClassic={() => { setRev((n) => n + 1); void reload(); router.replace(pathname, { scroll: false }); }} />;
  }
  return (
    <>
      {applied && <KitReady kit={applied.kit} done={applied.done} />}
      {kits && <KitGallery bundle={data} onRefresh={reload} onClose={() => setKits(false)} onApplied={async (kit, done) => {
        await reload(); setKits(false); setApplied({ kit, done }); setRev((n) => n + 1); window.scrollTo({ top: 0, behavior: 'smooth' });
      }} />}
      <Editor key={rev} bundle={data} storeId={data.store.id} template={shown?.template ?? data.store.template} versions={data.versions} collections={data.collections}
        reload={reload} onRefresh={refresh} onKits={() => { setApplied(null); setKits(true); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
    </>
  );
}

function Editor({ bundle, storeId, template, versions, collections, reload, onRefresh, onKits }: {
  bundle: StoreBundle; storeId: string; template: string; versions: ThemeVersion[]; collections: CollectionRow[]; reload: () => Promise<unknown>;
  onRefresh: () => Promise<unknown>; onKits: () => void;
}) {
  const router = useRouter();
  const draftRow = versions.find((v) => v.status === 'draft') ?? null;
  const published = versions.find((v) => v.status === 'published') ?? null;
  const { ctx } = useKitContext(bundle.store);
  const kit = currentKit(bundle);
  const [d, setD] = useState<Draft>(() => draftOf(template, (draftRow ?? published)?.settings ?? {}));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  // 2.133.0: the draft this screen is based on (as loaded, then as this screen saved it) — every write checks it first
  const base = useRef(baseOf(versions));
  // 2.133.0 (review): one write at a time, each reading the base after the one before it; the content of saves with no
  // answer yet is this screen's own (draft-guard.ts — serialQueue, draftConflict)
  const queue = useRef(serialQueue());
  const unanswered = useRef<string[]>([]);
  const [conflict, setConflict] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>('hero');
  const errors = useMemo(() => draftErrors(d), [d]);
  // "חזרה לטקסט / לצבעים": the kit's own values (with the store's name) on a kit, else the template's
  const origin: Draft = useMemo(() => {
    const k = d.kit ? kitById(d.kit) : null;
    return k && ctx ? draftOf('kit', kitSettings(k, ctx)) : draftOf(template, {});
  }, [d.kit, ctx, template]);
  useEffect(() => { const warn = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); }; window.addEventListener('beforeunload', warn); return () => window.removeEventListener('beforeunload', warn); }, [dirty]);
  // 2.138: the translations follow the structure (theme-i18n.ts syncI18n) — a list replaced loses the rows' that changed, and says so
  const change = (next: Draft, lost = false) => { const s = syncI18n(d, next); setD(s.draft); setDirty(true); setMsg(s.lost || lost ? { tone: 'warn', text: TR_LOST } : null); };
  const languages = bundle.store?.languages ?? [];
  const own = bundle.store?.lang ?? 'he';
  const setSection = (id: string, s: Partial<Section>) => change({ ...d, sections: d.sections.map((x) => (x.id === id ? { ...x, ...s } : x)) });
  const move = (i: number, by: number) => {
    const j = i + by; if (j < 0 || j >= d.sections.length) return;
    const list = d.sections.slice(); [list[i], list[j]] = [list[j], list[i]]; change({ ...d, sections: list });
  };

  const save = async (): Promise<ThemeVersion | null> => {
    if (errors.length) { setMsg({ tone: 'error', text: errors[0] }); return null; }
    const settings = savedSettings(d);
    const big = settingsSizeProblem(settings);
    if (big) { setMsg({ tone: 'error', text: big }); return null; }
    setBusy(true);
    const r = await queue.current(async () => {
      const print = draftPrint({ template, settings });
      const own = unanswered.current;
      unanswered.current = [...own.filter((x) => x !== print), print].slice(-5);
      const g = await saveDraftGuarded(storeId, template, settings, base.current, own);
      if (g.ok) { base.current = g.base; unanswered.current = []; }
      return g;
    });
    setBusy(false);
    if (!r.ok) { if (r.conflict) { setConflict(r.error); setMsg(null); } else setMsg({ tone: 'error', text: r.error }); return null; }
    setDirty(false); await reload();
    return r.data;
  };
  const publishQueued = (id: string) => queue.current(async () => {
    const p = await publishGuarded(storeId, id, base.current, unanswered.current);
    if (p.ok) { base.current = p.base; unanswered.current = []; }
    return p;
  });
  const publish = async () => {
    // the draft this screen is based on (not whatever the last load brought): unchanged — published as it is, after the check
    const based = base.current.draftId ? versions.find((v) => v.id === base.current.draftId) ?? null : null;
    const v = dirty || !based ? await save() : based;
    if (!v) return;
    setBusy(true);
    const r = await publishQueued(v.id);
    setBusy(false);
    if (!r.ok) { if (r.conflict) { setConflict(r.error); setMsg(null); } else setMsg({ tone: 'error', text: r.error }); return; }
    setMsg({ tone: 'ok', text: `גרסה ${v.version} פורסמה באתר.` }); await reload();
  };

  return (
    <>
      <PageHead title="עיצוב" sub={`${kit ? `ערכה: ${kit.name}` : `תבנית: ${TEMPLATES[template]?.name ?? template}`}${published ? ` · באתר: גרסה ${published.version}` : ' · עוד לא פורסם עיצוב (האתר מציג את התבנית כמו שהיא)'}`}
        action={<span className="flex flex-wrap gap-2"><Button variant="primary" onClick={async () => {
          if (dirty && !(await save())) return;
          router.push('/store/design?visual=1');
        }}>✏️ עריכה על האתר</Button><Button variant="ghost" onClick={onKits}>החלפת ערכה</Button><PreviewButton label="תצוגה מקדימה של הטיוטה" /></span>} />
      {conflict && <DraftConflict text={conflict} onRefresh={onRefresh} />}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <Notice tone="info">הטקסטים של התבנית הם דוגמה — כדאי לעבור עליהם ולהתאים לעסק. "תצוגה מקדימה" מראה את הטיוטה השמורה.</Notice>

      <Block title="צבעים ופינות">
        <div className="grid gap-3 sm:grid-cols-2">
          {([['primary', 'כפתורים'], ['accent', 'צבע הדגשה'], ['background', 'רקע'], ['text', 'טקסט']] as const).map(([k, label]) => (
            <label key={k} className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-line px-3">
              <span className="text-sm font-semibold">{label}</span>
              <span className="flex items-center gap-2"><span dir="ltr" className="font-mono text-xs text-muted">{d.colors[k]}</span>
                <input type="color" aria-label={label} value={d.colors[k]} onChange={(e) => change({ ...d, colors: { ...d.colors, [k]: e.target.value } })} className="h-9 w-12 cursor-pointer rounded border border-line bg-transparent" /></span>
            </label>
          ))}
        </div>
        {contrast(d.colors.text, d.colors.background) < 4.5 && <Notice tone="warn">הטקסט והרקע קרובים מדי — קשה לקרוא. כך אי אפשר לשמור: בחרו זוג צבעים עם יותר ניגוד.</Notice>}
        <label className="mt-3 block max-w-xs">
          <span className="mb-2 block text-sm font-semibold text-ink-2">פינות</span>
          <Select value={d.radius} onChange={(e) => change({ ...d, radius: e.target.value as Draft['radius'] })}>
            <option value="none">ישרות</option><option value="small">מעט עגולות</option><option value="medium">עגולות</option><option value="large">עגולות מאוד</option>
          </Select>
        </label>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-2 block text-sm font-semibold text-ink-2">גופן</span>
            <Select value={d.font} onChange={(e) => change({ ...d, font: e.target.value as Draft['font'] })}>
              {FONTS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </Select>
          </label>
          <label className="block">
            <span className="mb-2 block text-sm font-semibold text-ink-2">איפה שעוד אין תמונה</span>
            <Select value={d.art} onChange={(e) => change({ ...d, art: e.target.value as Draft['art'] })}>
              <option value="plain">צורה פשוטה בצבעי האתר</option><option value="bag">שקית מצוירת</option>
            </Select>
          </label>
        </div>
        <button type="button" className="mt-3 text-sm font-semibold text-primary underline underline-offset-2" onClick={() => change({ ...d, colors: { ...origin.colors }, radius: origin.radius, font: origin.font, art: origin.art })}>{d.kit ? 'חזרה לצבעים של הערכה' : 'חזרה לצבעי התבנית'}</button>
      </Block>

      <Block title="עיצוב האתר" sub="ראש האתר, תחתית, כרטיסי מוצר, ריווח וכפתורים. מה שתבחרו גובר על הערכה, ואפשר תמיד לחזור לברירת המחדל שלה.">
        <DesignChoices d={d} change={change} logo={bundle.store?.logoUrl} whatsapp={bundle.store?.whatsapp} />
      </Block>

      <Block title="הודעה בראש האתר">
        <label className="mb-3 flex min-h-11 items-center justify-between gap-3">
          <span className="text-sm font-semibold">להציג הודעה</span>
          <Switch on={d.announcement.enabled} onClick={() => change({ ...d, announcement: { ...d.announcement, enabled: !d.announcement.enabled } })} label="להציג הודעה בראש האתר" />
        </label>
        {d.announcement.enabled && <>
          <TextRow label="הטקסט" value={d.announcement.text} onChange={(v) => change({ ...d, announcement: { ...d.announcement, text: v } })} max={120} />
          <TextRow label="קישור (לא חובה)" value={d.announcement.href} onChange={(v) => change({ ...d, announcement: { ...d.announcement, href: v } })} dir="ltr" placeholder="/collections/all" />
        </>}
      </Block>

      <Block title="עסק מקומי (לגוגל)" id="local-business" sub="סוג העסק, שעות הפתיחה והאזור — כדי שגוגל יציג את העסק בחיפוש מקומי ובמפות. השעות מופיעות גם בתחתית האתר. לא חובה.">
        <BusinessEditor d={d} change={change} phone={bundle.store?.phone} address={bundle.store?.address} />
      </Block>

      <GlobalTr d={d} keys={['announcement', 'ctaText', 'area']} languages={languages} own={own} onChange={(next) => change(next)} />

      <Block title="עמוד הבית" sub="החלקים לפי הסדר. אפשר להסתיר, להזיז ולערוך כל אחד.">
        <ol className="stack-y-2">
          {d.sections.map((s, i) => {
            const def = SECTION_DEFS[s.type];
            const isOpen = open === s.id;
            return (
              <li key={s.id} className={cx('rounded-md border border-line', s.hidden && 'opacity-70')}>
                <div className="flex items-center gap-2 p-2">
                  <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center text-start font-semibold" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : s.id)}>
                    <span className="shrink-0">{def.label}</span>{typeof s.settings.title === 'string' && s.settings.title && def.label !== s.settings.title && <span aria-hidden="true" className="ms-2 min-w-0 truncate text-sm font-normal text-muted">— {s.settings.title}</span>}
                    {s.hidden && <span className="ms-2 text-xs font-normal text-muted">(מוסתר)</span>}
                  </button>
                  <Switch on={!s.hidden} onClick={() => setSection(s.id, { hidden: !s.hidden })} label={`להציג: ${def.label}`} />
                  <Button type="button" variant="soft" size="sm" aria-label={`להזיז למעלה: ${def.label}`} disabled={i === 0} onClick={() => move(i, -1)}>▲</Button>
                  <Button type="button" variant="soft" size="sm" aria-label={`להזיז למטה: ${def.label}`} disabled={i === d.sections.length - 1} onClick={() => move(i, 1)}>▼</Button>
                </div>
                {isOpen && (
                  <div className="border-t border-line p-3">
                    {def.soon && <Notice tone="info">{def.soon}</Notice>}
                    <SectionLayout d={d} section={s} change={change} />
                    <SectionStyle d={d} section={s} device="base" change={(next) => change(next)} />
                    {def.fields.filter((f) => fieldShown(f, s.settings)).map((f) => <FieldInput key={f.key} f={f} value={s.settings[f.key]} collections={collections} kitPicture={kitPictureShown(d.kit, s.type, f.key) && !(f.kind === 'kitpick' && s.settings.image)}
                      onChange={(v) => setSection(s.id, { settings: { ...s.settings, [f.key]: v } })} />)}
                    {s.type === 'custom' && <ColumnsField columns={s.columns ?? []} onChange={(columns) => setSection(s.id, { columns })} />}
                    {def.list && <ListInput def={def.list} rows={(Array.isArray(s.settings.items) ? s.settings.items : []) as Record<string, unknown>[]}
                      onChange={(rows) => setSection(s.id, { settings: { ...s.settings, items: rows } })} />}
                    <SectionTr d={d} section={s} languages={languages} own={own} onChange={(next) => change(next)} />
                    <button type="button" className="text-sm font-semibold text-primary underline underline-offset-2"
                      onClick={() => {
                        // 2.138 review: the words that change lose their translations (an old translation never shows over new words)
                        const next = { ...d, sections: d.sections.map((x) => (x.id === s.id ? { ...x, settings: { ...(origin.sections.find((o) => o.id === s.id)?.settings ?? {}) } } : x)) };
                        const r = dropChangedFieldsTr(d, next, s.id);
                        change(r.draft, r.lost);
                      }}>{d.kit ? 'חזרה לטקסט של הערכה' : 'חזרה לטקסט של התבנית'}</button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </Block>

      <Block title="עמוד מוצר">
        <label className="mb-2 flex min-h-11 items-center justify-between gap-3">
          <span className="text-sm font-semibold">כפתור "לפרטים והזמנה בוואטסאפ" (כשיש מספר וואטסאפ)</span>
          <Switch on={d.product.whatsapp} onClick={() => change({ ...d, product: { ...d.product, whatsapp: !d.product.whatsapp } })} label="כפתור וואטסאפ בעמוד מוצר" />
        </label>
        <label className="flex min-h-11 items-center justify-between gap-3">
          <span className="text-sm font-semibold">"אולי יעניין אותך גם" — מוצרים דומים</span>
          <Switch on={d.product.related} onClick={() => change({ ...d, product: { ...d.product, related: !d.product.related } })} label="מוצרים דומים בעמוד מוצר" />
        </label>
      </Block>

      <Versions versions={versions} busy={busy} onPublish={async (v) => {
        if (dirty && !window.confirm('יש שינויים שלא נשמרו בטיוטה. לפרסם בכל זאת את הגרסה הישנה?')) return;
        setBusy(true); const r = await publishQueued(v.id); setBusy(false);
        if (!r.ok) { if (r.conflict) { setConflict(r.error); setMsg(null); } else setMsg({ tone: 'error', text: r.error }); } else { setMsg({ tone: 'ok', text: `גרסה ${v.version} חזרה לאתר.` }); await reload(); }
      }} />

      <div className="sticky bottom-20 z-10 flex flex-wrap justify-end gap-2 rounded-lg bg-(--glass) py-2 backdrop-blur-sm sm:bottom-4">
        {dirty && <span className="me-auto self-center text-sm text-muted">יש שינויים שלא נשמרו</span>}
        <Button variant="ghost" disabled={busy || !dirty} onClick={async () => { if (await save()) setMsg({ tone: 'ok', text: 'הטיוטה נשמרה. הלקוחות עדיין רואים את הגרסה שפורסמה.' }); }}>שמירת טיוטה</Button>
        <Button variant="primary" disabled={busy} onClick={() => void publish()}>{busy ? <><Spinner /> רגע…</> : 'פרסום באתר'}</Button>
      </div>
    </>
  );
}

export function FieldInput({ f, value, onChange, collections, kitPicture }: { f: FieldDef; value: unknown; onChange: (v: unknown) => void; collections: CollectionRow[]; kitPicture?: boolean }) {
  const v = typeof value === 'string' ? value : value == null ? '' : String(value);
  // 2.130: a cut-out saved as JPEG by this browser (no WebP) lost its transparency — say so (the bucket takes WebP / JPEG only)
  if (f.kind === 'image') return <PicturePicker label={f.label} value={v} onChange={onChange} kitPicture={kitPicture}
    warning={f.cutout && jpegStorePicture(v) ? 'הדפדפן הזה שומר את התמונה עם רקע לבן — נסו Chrome' : undefined} />;
  // 2.66: the kit's two wide pictures — only while the business has no picture of its own (kitPicture), else nothing to choose
  if (f.kind === 'kitpick') {
    if (!kitPicture) return null;
    return (
      <label className="mb-4 block max-w-[16rem]">
        <span className="mb-2 block text-sm font-semibold text-ink-2">{f.label}</span>
        <Select value={value === 2 ? '2' : '1'} onChange={(e) => onChange(e.target.value === '2' ? 2 : '')}>
          <option value="1">הראשונה</option><option value="2">השנייה</option>
        </Select>
      </label>
    );
  }
  if (f.kind === 'longtext') return <AreaRow label={f.label} value={v} onChange={onChange} max={f.max} hint={f.hint} />;
  // 2.132: a testimonial's stars — 1 to 5, or none (kept as a number; empty = no stars on the site)
  if (f.kind === 'rating') {
    return (
      <label className="mb-4 block max-w-48">
        <span className="mb-2 block text-sm font-semibold text-ink-2">{f.label}</span>
        <Select value={v} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')}>
          <option value="">בלי כוכבים</option>
          {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} מתוך 5</option>)}
        </Select>
      </label>
    );
  }
  if (f.kind === 'number') {
    return (
      <label className="mb-4 block max-w-40">
        <span className="mb-2 block text-sm font-semibold text-ink-2">{f.label}</span>
        <Select value={v || '8'} onChange={(e) => onChange(Number(e.target.value))}>{[2, 3, 4, 6, 8, 12].map((n) => <option key={n} value={n}>{n}</option>)}</Select>
      </label>
    );
  }
  if (f.kind === 'side') {
    return (
      <label className="mb-4 block max-w-48">
        <span className="mb-2 block text-sm font-semibold text-ink-2">{f.label}</span>
        <Select value={v || 'start'} onChange={(e) => onChange(e.target.value)}><option value="start">ימין</option><option value="end">שמאל</option></Select>
      </label>
    );
  }
  // 2.130: one of a fixed list (the top picture's side and way in); empty = the first
  if (f.kind === 'choice' && f.options?.length) {
    return (
      <label className="mb-4 block max-w-[16rem]">
        <span className="mb-2 block text-sm font-semibold text-ink-2">{f.label}</span>
        <Select value={v || f.options[0].value} onChange={(e) => onChange(e.target.value)} aria-describedby={f.hint ? `choice-${f.key}-hint` : undefined}>
          {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
        {f.hint && <span id={`choice-${f.key}-hint`} className="mt-1 block text-xs text-muted">{f.hint}</span>}
      </label>
    );
  }
  // 2.101: a model's brand colour (its drawing while it has no picture) — the colour picker; empty = a dark default
  if (f.kind === 'color') {
    const hex = /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : '';
    return (
      <div className="mb-4 flex min-h-11 items-center justify-between gap-3 rounded-md border border-line px-3">
        <span className="text-sm font-semibold text-ink-2">{f.label}</span>
        <span className="flex items-center gap-2">
          <span dir="ltr" className="font-mono text-xs text-muted">{hex || 'ללא'}</span>
          <input type="color" aria-label={f.label} value={hex || '#2a2622'} onChange={(e) => onChange(e.target.value.toLowerCase())} className="h-9 w-12 cursor-pointer rounded border border-line bg-transparent" />
          {hex && <button type="button" className="text-xs font-semibold text-primary underline underline-offset-2" onClick={() => onChange('')}>ניקוי</button>}
        </span>
      </div>
    );
  }
  // 2.102: a switch — 'on' or '' (the contact section's request form)
  if (f.kind === 'toggle') {
    return (
      <label className="mb-4 flex min-h-11 cursor-pointer items-center gap-3 rounded-md border border-line px-3">
        <input type="checkbox" checked={value === 'on'} onChange={(e) => onChange(e.target.checked ? 'on' : '')} className="h-5 w-5 shrink-0" />
        <span className="text-sm font-semibold text-ink-2">{f.label}</span>
      </label>
    );
  }
  // 2.101: a minimum order — a whole number, kept as a number (empty = none)
  if (f.kind === 'qty') {
    return <TextRow label={f.label} value={v} type="number" dir="ltr" onChange={(x) => onChange(/^\d{1,7}$/.test(x.trim()) ? Number(x.trim()) : x.trim() === '' ? '' : x)} />;
  }
  if (f.kind === 'collection') {
    return (
      <label className="mb-4 block">
        <span className="mb-2 block text-sm font-semibold text-ink-2">{f.label}</span>
        <Select value={v} onChange={(e) => onChange(e.target.value)}>
          <option value="">החדשים באתר</option>
          {collections.map((c) => <option key={c.id} value={c.slug}>{c.title}{c.publishOnline ? '' : ' (לא באתר)'}</option>)}
        </Select>
      </label>
    );
  }
  return <TextRow label={f.label} value={v} onChange={onChange} max={f.max} hint={f.hint} dir={f.kind === 'link' || f.kind === 'kitfile' ? 'ltr' : undefined} />;
}

export function ListInput({ def, rows, onChange }: { def: NonNullable<(typeof SECTION_DEFS)[keyof typeof SECTION_DEFS]['list']>; rows: Record<string, unknown>[]; onChange: (rows: Record<string, unknown>[]) => void }) {
  const fields = (row: Record<string, unknown>, i: number) => (
    <>
      {def.fields.map((f) => <FieldInput key={f.key} f={f} value={row[f.key]} collections={[]} onChange={(v) => onChange(rows.map((r, j) => (j === i ? { ...r, [f.key]: v } : r)))} />)}
      <button type="button" className="text-sm font-semibold text-red-700 underline underline-offset-2" onClick={() => onChange(rows.filter((_, j) => j !== i))}>הסרה</button>
    </>
  );
  return (
    <fieldset className="mb-4">
      <legend className="mb-2 text-sm font-semibold text-ink-2">{def.label}{def.fold && rows.length > 0 && <span className="font-normal text-muted"> ({rows.length} מתוך {def.max})</span>}</legend>
      {rows.map((row, i) => def.fold ? (
        // 2.101: a long list (a catalog's models) — each row closed under its name, opened one at a time
        <details key={i} className="mb-2 rounded-md bg-surface-2">
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm font-semibold">
            <span className="text-muted">{i + 1}.</span><span className="min-w-0 truncate">{String(row[def.fold] ?? '') || 'בלי שם'}</span>
          </summary>
          <div className="border-t border-line p-3">{fields(row, i)}</div>
        </details>
      ) : (
        <div key={i} className="mb-3 rounded-md bg-surface-2 p-3">{fields(row, i)}</div>
      ))}
      {rows.length < def.max && <Button type="button" variant="soft" size="sm" onClick={() => onChange([...rows, Object.fromEntries(def.fields.map((f) => [f.key, '']))])}>{def.add}</Button>}
    </fieldset>
  );
}

function Versions({ versions, busy, onPublish }: { versions: ThemeVersion[]; busy: boolean; onPublish: (v: ThemeVersion) => void }) {
  const done = versions.filter((v) => v.status !== 'draft');
  if (!done.length) return null;
  return (
    <Block title="גרסאות" sub="אפשר להחזיר לאתר גרסה קודמת. הטיוטה נשארת כמו שהיא.">
      <ul className="stack-y-2">
        {done.map((v) => (
          <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line px-3 py-2">
            <span><span className="font-semibold">גרסה {v.version}</span> <span className="text-sm text-muted">{v.publishedAt ? new Date(v.publishedAt).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' }) : ''}</span></span>
            {v.status === 'published' ? <span className="text-sm font-semibold text-ok">באתר עכשיו</span>
              : <Button variant="ghost" size="sm" disabled={busy} onClick={() => onPublish(v)}>להחזיר לאתר</Button>}
          </li>
        ))}
      </ul>
    </Block>
  );
}
