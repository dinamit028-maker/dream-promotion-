'use client';
import { useState } from 'react';
import { Button, Select } from '@/components/ui/primitives';
import { Modal } from '@/components/ui/feedback';
import { CARD_LABEL_MAX, CARD_TEXT_MAX, CARD_TITLE_MAX, MAX_CARDS, richHref, type CardDraft } from './rich-text';
import { AreaRow, PicturePicker, TextRow } from './ui';

/**
 * "כרטיסים" in a page's editor (2.129): cards with a picture, a title, a short line and a link — written into the text as a
 * ":::cards … :::" block (formatCards). Opened on a block that is already there (the cursor inside it), it edits that block.
 * Pictures upload as every picture of the store does (PicturePicker → /api/store/media); links: a page of the store or any
 * address the site accepts (the storefront checks it again).
 */
export interface PageLink { title: string; slug: string }
const empty = (): CardDraft => ({ title: '', text: '', image: '', alt: '', href: '', label: '' });
const OTHER = '__other';

export function CardsDialog({ open, initial, pages, onClose, onSave }: {
  open: boolean; initial: CardDraft[] | null; pages: PageLink[]; onClose: () => void; onSave: (cards: CardDraft[]) => void;
}) {
  return (
    <Modal open={open} onClose={onClose} wide>
      {open && <Cards initial={initial} pages={pages} onClose={onClose} onSave={onSave} />}
    </Modal>
  );
}

function Cards({ initial, pages, onClose, onSave }: { initial: CardDraft[] | null; pages: PageLink[]; onClose: () => void; onSave: (cards: CardDraft[]) => void }) {
  const [cards, setCards] = useState<CardDraft[]>(initial?.length ? initial : [empty(), empty(), empty()]);
  const [error, setError] = useState('');
  const set = (i: number, patch: Partial<CardDraft>) => { setCards((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x))); setError(''); };
  const save = () => {
    const kept = cards.filter((c) => c.title.trim() || c.text.trim() || c.image);
    if (!kept.length) { setError('אין כרטיסים — כתבו כותרת לכרטיס אחד לפחות.'); return; }
    const n = kept.findIndex((c) => !c.title.trim());
    if (n >= 0) { setError(`לכרטיס ${n + 1} אין כותרת — בלי כותרת הוא לא יוצג.`); return; }
    const bad = kept.findIndex((c) => c.href.trim() && !richHref(c.href));
    if (bad >= 0) { setError(`הקישור של כרטיס ${bad + 1} לא תקין — עמוד באתר (/pages/…), קישור https, או whatsapp.`); return; }
    onSave(kept);
  };
  return (
    <div>
      <h2 className="mb-1 text-xl font-extrabold">כרטיסים</h2>
      <p className="mb-4 text-sm text-muted">כל כרטיס: תמונה, כותרת, שורה קצרה וקישור. באתר — שלושה בשורה במחשב, שניים בטאבלט ואחד בטלפון.</p>
      {error && <p role="alert" className="mb-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      <ol className="stack-y-4">
        {cards.map((c, i) => {
          const choice = !c.href ? '' : pages.some((p) => `/pages/${p.slug}` === c.href) ? c.href : OTHER;
          return (
            <li key={i} className="rounded-lg border border-line p-4">
              <div className="mb-2 flex items-center justify-between gap-2">
                <h3 className="font-bold">כרטיס {i + 1}</h3>
                <Button type="button" size="sm" variant="ghost" onClick={() => setCards((x) => x.filter((_, j) => j !== i))} aria-label={`הסרת כרטיס ${i + 1}`}>הסרה</Button>
              </div>
              <TextRow label="כותרת" value={c.title} max={CARD_TITLE_MAX} onChange={(v) => set(i, { title: v })} />
              <AreaRow label="שורה קצרה (לא חובה)" value={c.text} max={CARD_TEXT_MAX} rows={2} onChange={(v) => set(i, { text: v })} />
              <PicturePicker label="תמונה (לא חובה)" value={c.image} onChange={(url) => set(i, { image: url })} />
              {c.image && <TextRow label="תיאור התמונה (לקוראי מסך)" value={c.alt} max={200} onChange={(v) => set(i, { alt: v })} hint={c.href ? 'מה רואים בתמונה, במשפט קצר. בכרטיס עם קישור — רק אם זה מוסיף על הכותרת; תיאור זהה לכותרת לא יוקרא פעמיים.' : 'מה רואים בתמונה, במשפט קצר.'} />}
              <div className="mb-4">
                <label htmlFor={`card-link-${i}`} className="mb-2 block text-sm font-semibold text-ink-2">לאן הכרטיס מוביל (לא חובה)</label>
                <Select id={`card-link-${i}`} value={choice} onChange={(e) => set(i, { href: e.target.value === OTHER ? (choice === OTHER ? c.href : 'https://') : e.target.value })}>
                  <option value="">בלי קישור</option>
                  {pages.map((p) => <option key={p.slug} value={`/pages/${p.slug}`}>{p.title}</option>)}
                  <option value={OTHER}>כתובת אחרת…</option>
                </Select>
              </div>
              {choice === OTHER && <TextRow label="כתובת" value={c.href} dir="ltr" max={300} onChange={(v) => set(i, { href: v.trim() })} hint="כתובת באתר (/collections/all), קישור https, או whatsapp" />}
              {c.href && <TextRow label="מילים על הקישור" value={c.label} max={CARD_LABEL_MAX} onChange={(v) => set(i, { label: v })} placeholder="לפרטים" />}
            </li>
          );
        })}
      </ol>
      {cards.length < MAX_CARDS && <Button type="button" variant="soft" className="mt-3" onClick={() => setCards((c) => [...c, empty()])}>+ כרטיס</Button>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>ביטול</Button>
        <Button type="button" variant="primary" onClick={save}>שמירה בטקסט</Button>
      </div>
    </div>
  );
}
