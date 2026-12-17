'use client';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { Button, Input, Pill, SmallSelect } from '@/components/ui/primitives';
import { Spinner } from '@/components/ui/feedback';
import { Switch } from '@/features/catalog/PublishSwitch';
import { loadCatalog } from '@/features/catalog/data';
import { updateStore, type StoreBundle } from './data';
import { SiteTranslate } from './SiteTranslate';
import { useAiAvailable } from './TrAi';
import { translateTargets } from './site-translate';
import { LangTabs, TrFields } from './LangTabs';
import {
  cleanGlossary, cleanText, cleanTr, countShown, GLOSSARY, LANG_DIR, LANG_IN, LANG_LABEL, LANGS, languagesForPick, languagesProblem, languagesWithDefault, linkStatus,
  MISSING_TR_HE, TR_STATUS, trProblem, trStatus, withLang, type Lang, type Tr, type TrCount, type TrLang,
} from './i18n';
import { storeHref } from './routes';
import type { StoreRow } from './store';
import { Block, Notice } from './ui';
import { draftOf } from './theme-fields';
import { themeTrCount } from './theme-i18n';

type GlossRow = { term: string; tr: string };
const glossRows = (tr: Tr, l: Lang): GlossRow[] => Object.entries(cleanGlossary(tr[l]?.glossary)).map(([term, t]) => ({ term, tr: t }));

/**
 * "שפות האתר" (2.137): the store's default language (only while it is a draft — its addresses are not yet known to anyone),
 * the other languages (up to 2), how far each one is translated (with links to the screens), the store's details in each, and
 * its glossary (option names and values: "צבע" → "Color"). Saved by its own button, through updateStore (the site refreshes).
 */
export function StoreLanguages({ store, bundle, onSaved, reload }: {
  store: StoreRow; bundle: StoreBundle; onSaved: (s: StoreRow) => void;
  /** 2.140: after "✨ תרגום כל האתר" — the store's data again (the card then shows what was saved) */
  reload?: () => Promise<{ ok: boolean; data?: StoreBundle }>;
}) {
  const [own, setOwn] = useState<Lang>(store.lang);
  const [langs, setLangs] = useState<Lang[]>(store.languages);
  // what the toggles chose, before any pick of a default language: picking a language and then going back restores it
  const [chosen, setChosen] = useState<Lang[]>(store.languages);
  const [tr, setTr] = useState<Tr>(store.translations);
  const [gloss, setGloss] = useState<Partial<Record<Lang, GlossRow[]>>>(() => Object.fromEntries(LANGS.map((l) => [l, glossRows(store.translations, l)])));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null);
  // 2.140: a change on this card that is not saved yet — the whole-site translation waits for it (it would be overwritten after)
  const [dirty, setDirty] = useState(false);
  const [tick, setTick] = useState(0);
  const draftStore = store.status === 'draft';
  const others = LANGS.filter((l) => l !== own);
  const active = langs.filter((l) => l !== own);

  // the products shown on the site, for the summary (only when there is a language to count)
  const [items, setItems] = useState<{ translations: Tr }[] | null>(null);
  useEffect(() => {
    if (!store.languages.length) return;
    let alive = true;
    void loadCatalog().then((r) => { if (alive) setItems(r.ok ? r.data.items.filter((i) => i.publishOnline) : []); });
    return () => { alive = false; };
  }, [store.languages.length, tick]);

  const toggle = (l: Lang) => { setDirty(true); const next = langs.includes(l) ? langs.filter((y) => y !== l) : [...langs, l]; setLangs(next); setChosen(LANGS.filter((x) => next.includes(x) || (x === own && chosen.includes(own)))); setMsg(null); };
  const setLangTr = (l: Lang, v: TrLang) => { setDirty(true); setTr((t) => withLang(t, l, { ...v, glossary: t[l]?.glossary ?? {} })); setMsg(null); };
  const setRows = (l: Lang, rows: GlossRow[]) => { setDirty(true); setGloss((g) => ({ ...g, [l]: rows })); setMsg(null); };

  const save = async () => {
    const languages = languagesWithDefault(active, own);
    const lp = languagesProblem(languages, own);
    if (lp) { setMsg({ tone: 'error', text: lp }); return; }
    // the glossary of each language from its rows (a row with an empty side is left out; a term twice — said)
    const withGloss: Tr = { ...tr };
    for (const l of LANGS) {
      const rows = (gloss[l] ?? []).map((r) => ({ term: cleanText(r.term), tr: cleanText(r.tr) })).filter((r) => r.term && r.tr);
      const dup = rows.find((r, i) => rows.findIndex((x) => x.term === r.term) !== i);
      if (dup) { setMsg({ tone: 'error', text: `במילון ${LANG_IN[l]} המילה "${dup.term}" מופיעה פעמיים.` }); return; }
      withGloss[l] = { ...(withGloss[l] ?? {}), glossary: Object.fromEntries(rows.map((r) => [r.term, r.tr])) };
    }
    const translations = cleanTr('store', withGloss);
    const tp = trProblem('store', translations);
    if (tp) { setMsg({ tone: 'error', text: tp }); return; }
    if (own !== store.lang && !window.confirm(`לשנות את שפת ברירת המחדל ל${LANG_LABEL[own]}? הטקסטים שכבר כתובים ייחשבו כתובים ב${LANG_LABEL[own]} — שום דבר לא מתורגם לבד.`)) return;
    setBusy(true); setMsg(null);
    const r = await updateStore(store.id, { ...(own !== store.lang ? { lang: own } : {}), languages, translations });
    setBusy(false);
    // a refusal (e.g. Arabic as the default language before the database allows it) saved nothing: the screen keeps what was typed
    if (!r.ok) { setMsg({ tone: 'error', text: r.error }); return; }
    onSaved(r.data); setDirty(false);
    setOwn(r.data.lang); setLangs(r.data.languages); setChosen(r.data.languages); setTr(r.data.translations);
    setGloss(Object.fromEntries(LANGS.map((l) => [l, glossRows(r.data.translations, l)])));
    setMsg({ tone: 'ok', text: 'השפות נשמרו. האתר מתעדכן תוך רגע.' });
  };

  // after a whole-site translation: the data again, and this card's own fields from what is saved now
  const translated = async () => {
    const r = reload ? await reload() : null;
    const s = r?.ok && r.data?.store ? r.data.store : null;
    if (s) { setTr(s.translations); setGloss(Object.fromEntries(LANGS.map((l) => [l, glossRows(s.translations, l)]))); setDirty(false); }
    setTick((t) => t + 1);
  };
  const aiOk = useAiAvailable();
  const targets = aiOk ? translateTargets(store.languages).filter((l) => l !== store.lang) : [];

  const base = { name: store.name, description: store.description, seo_title: store.seoTitle, address: store.address };
  const pagesOn = bundle.pages.filter((p) => p.published);
  const collectionsOn = bundle.collections.filter((c) => c.publishOnline);
  const links = [...bundle.menus.main, ...bundle.menus.footer];
  // 2.138: the design's texts — of the version on the site (before any is published: the draft)
  const theme = useMemo(() => {
    const v = bundle.versions.find((x) => x.status === 'published') ?? bundle.versions.find((x) => x.status === 'draft');
    return draftOf(v?.template ?? store.template, v?.settings ?? {});
  }, [bundle.versions, store.template]);

  return (
    <Block title="שפות האתר" id="languages" sub="האתר יכול להופיע בעוד עד שתי שפות. שפת ברירת המחדל בכתובת הרגילה, וכל שפה נוספת בכתובת משלה (/en, /ar).">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      <p className="mb-4 text-sm text-muted">{MISSING_TR_HE}</p>

      <label className="mb-1 flex min-h-11 items-center justify-between gap-3">
        <span className="text-sm font-semibold text-ink-2">שפת ברירת המחדל</span>
        <SmallSelect value={own} disabled={!draftStore || busy} className="w-auto" aria-label="שפת ברירת המחדל"
          onChange={(e) => { const l = e.target.value as Lang; setDirty(true); setOwn(l); setLangs(languagesForPick(chosen, l)); setMsg(null); }}>
          {LANGS.map((l) => <option key={l} value={l} lang={l}>{LANG_LABEL[l]}</option>)}
        </SmallSelect>
      </label>
      <p className="mb-4 text-xs text-muted">{draftStore
        ? 'אפשר לשנות רק כל עוד החנות בטיוטה. שינוי לא מתרגם שום דבר: הטקסטים שכבר כתובים ייחשבו כתובים בשפה שנבחרה.'
        : 'אפשר לשנות רק כשהחנות בטיוטה — אחרי שהאתר עלה, הכתובות שלו כבר מוכרות לגוגל וללקוחות.'}</p>

      <p className="mb-1 text-sm font-semibold text-ink-2">שפות נוספות</p>
      <ul className="mb-4 stack-y-1">
        {others.map((l) => (
          <li key={l}>
            <label className="flex min-h-11 items-center justify-between gap-3">
              <span className="text-sm"><bdi lang={l} dir={LANG_DIR[l]}>{LANG_LABEL[l]}</bdi> <span className="text-xs text-muted" dir="ltr">/{l}</span></span>
              <Switch on={active.includes(l)} disabled={busy} onClick={() => toggle(l)} label={`האתר גם ${LANG_IN[l]}`} />
            </label>
          </li>
        ))}
      </ul>

      {store.languages.length > 0 && (
        <div className="mb-4 rounded-md border border-line p-3">
          <p className="mb-2 text-sm font-semibold">כמה כבר תורגם (מה שמוצג באתר)</p>
          <ul className="stack-y-3">
            {store.languages.map((l) => {
              const rows: { label: string; count: TrCount | null; href: string }[] = [
                { label: 'מוצרים', count: items ? countShown(items, 'item', (i) => i.translations, l) : null, href: storeHref('products') },
                { label: 'קולקציות', count: countShown(collectionsOn, 'collection', (c) => c.translations, l), href: storeHref('collections') },
                { label: 'עמודים ומדיניות', count: countShown(pagesOn, 'page', (p) => p.translations, l), href: storeHref('pages') },
                { label: 'קישורים בתפריטים', count: { done: links.filter((x) => linkStatus(x.t, l) === 'done').length, total: links.length }, href: storeHref('navigation') },
                { label: 'עיצוב (טקסטים בעמוד הבית, כפי שבאתר — אחרי פרסום)', count: themeTrCount(theme, l), href: storeHref('design') },
              ];
              const details = TR_STATUS[trStatus('store', base, store.translations, l).status];
              return (
                <li key={l}>
                  <p className="mb-1 flex flex-wrap items-center gap-2 text-sm font-semibold">
                    <bdi lang={l} dir={LANG_DIR[l]}>{LANG_LABEL[l]}</bdi>
                    <span className="text-xs font-normal text-muted">פרטי החנות:</span> <Pill tone={details.tone}>{details.label}</Pill>
                  </p>
                  <ul className="grid gap-1 text-sm sm:grid-cols-2">
                    {rows.map((x) => (
                      <li key={x.label}>
                        <Link href={x.href} className="text-primary underline underline-offset-2">{x.label}</Link>{' '}
                        <span className="tabular-nums text-muted">{x.count ? `${x.count.done} מתוך ${x.count.total}` : '…'}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-muted">עמוד נחשב מתורגם כשיש לו כותרת וטקסט בשפה, והוא סומן "פורסם בשפה הזו".</p>
          {targets.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
              {targets.map((l) => <SiteTranslate key={l} lang={l} disabled={dirty || busy} onDone={translated} />)}
              {dirty && <span className="text-xs text-muted">קודם לשמור את השינויים בכרטיס הזה.</span>}
            </div>
          )}
        </div>
      )}

      <LangTabs languages={active} own={own} level={4} title="פרטי החנות ומילון בשפות הנוספות">
        {(l) => ({ status: trStatus('store', base, tr, l).status, panel: (
          <>
            <TrFields entity="store" lang={l} own={own} base={base} values={tr[l]} onChange={(v) => setLangTr(l, v)} />
            <Glossary lang={l} rows={gloss[l] ?? []} onChange={(rows) => setRows(l, rows)} />
          </>
        ) })}
      </LangTabs>

      <div className="flex justify-end">
        <Button variant="primary" disabled={busy} onClick={() => void save()}>{busy ? <><Spinner /> שומר…</> : 'שמירת השפות'}</Button>
      </div>
    </Block>
  );
}

/** the glossary of one language: a word of the store (an option's name or value) → its translation */
function Glossary({ lang, rows, onChange }: { lang: Lang; rows: GlossRow[]; onChange: (rows: GlossRow[]) => void }) {
  const filled = useMemo(() => rows.filter((r) => r.term.trim() && r.tr.trim()).length, [rows]);
  return (
    <div className="mt-4 rounded-md border border-line p-3">
      <p className="text-sm font-semibold">מילון {LANG_IN[lang]}</p>
      <p className="mb-3 text-xs text-muted">מילים שחוזרות במוצרים — שמות וערכים של אפשרויות (למשל צבע ← Color, אדום ← Red). עד {GLOSSARY.entries} מילים, כל אחת עד {GLOSSARY.max} תווים. {filled ? `${filled} מילים.` : ''}</p>
      {rows.length > 0 && (
        <ul className="mb-3 stack-y-2">
          {rows.map((r, i) => (
            <li key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-2">המילה באתר</span>
                <Input value={r.term} maxLength={GLOSSARY.max} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, term: e.target.value } : x)))} />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-ink-2">התרגום</span>
                <Input value={r.tr} maxLength={GLOSSARY.max} lang={lang} dir={LANG_DIR[lang]} onChange={(e) => onChange(rows.map((x, j) => (j === i ? { ...x, tr: e.target.value } : x)))} />
              </label>
              <Button variant="soft" size="sm" aria-label={`הסרה: ${r.term || 'שורה ריקה'}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>✕</Button>
            </li>
          ))}
        </ul>
      )}
      {rows.length < GLOSSARY.entries && <Button variant="soft" size="sm" onClick={() => onChange([...rows, { term: '', tr: '' }])}>+ מילה</Button>}
    </div>
  );
}
