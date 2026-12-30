'use client';
/**
 * 2.166.0 — "⭐ בקשת ביקורת" in the booking page tab: the business's Google review link and the WhatsApp text. The owner only
 * (the screen shows it to the owner; migration 20261230010100 refuses anyone else). Empty link = no button on the appointments.
 */
import { useEffect, useState } from 'react';
import { Button, Card, Field, Input, Textarea } from '@/components/ui/primitives';
import { BookingAPI } from './booking.service';
import { DEFAULT_REVIEW_MESSAGE, REVIEW_LINK_TOKEN, REVIEW_MESSAGE_MAX, REVIEW_URL_MAX, reviewMessageProblem, reviewUrlProblem } from './review';

export function ReviewSettings({ userId, url, message, onSaved, onError }: {
  userId: string; url: string; message: string;
  onSaved: (url: string, message: string) => void; onError: (e: unknown) => void;
}) {
  const [u, setU] = useState(url);
  const [m, setM] = useState(message || DEFAULT_REVIEW_MESSAGE);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setU(url); setM(message || DEFAULT_REVIEW_MESSAGE); }, [url, message]);
  const problem = reviewUrlProblem(u) ?? reviewMessageProblem(m);
  const changed = u.trim() !== url || m !== (message || DEFAULT_REVIEW_MESSAGE);

  async function save() {
    if (problem || busy) return;
    setBusy(true);
    try { await BookingAPI.saveReview(userId, u, m); onSaved(u.trim(), m); }
    catch (e) { onError(e); }
    finally { setBusy(false); }
  }

  return (
    <div className="mt-4" data-testid="review-settings"><Card className="p-4">
      <h3 className="mb-1 font-display text-lg font-extrabold">⭐ בקשת ביקורת בגוגל</h3>
      <p className="mb-3 text-xs text-muted">אחרי "הגיע/ה" מופיע בתור כפתור "בקשת ביקורת": הוא פותח וואטסאפ ללקוח/ה עם ההודעה והקישור, מהוואטסאפ של מי שלוחץ/ת. בלי קישור — הכפתור לא מוצג.</p>
      <Field label="קישור לביקורת בגוגל">
        <Input value={u} onChange={(e) => setU(e.target.value.slice(0, REVIEW_URL_MAX))} dir="ltr" inputMode="url" placeholder="https://g.page/r/…/review" />
      </Field>
      <p className="-mt-2 mb-3 text-xs text-muted">ב"פרופיל העסק" בגוגל ← "קבלת ביקורות" (Ask for reviews) ← העתקת הקישור.</p>
      <Field label="נוסח ההודעה">
        <Textarea value={m} onChange={(e) => setM(e.target.value.slice(0, REVIEW_MESSAGE_MAX))} className="min-h-[140px]" />
      </Field>
      <p className="-mt-2 mb-3 text-xs text-muted">{REVIEW_LINK_TOKEN} — המקום של הקישור בהודעה. בלי {REVIEW_LINK_TOKEN} — הקישור נכנס בסוף.</p>
      {problem && u.trim() && <p className="mb-2 text-sm text-red-600 dark:text-red-400" role="alert">{problem}</p>}
      <Button variant="primary" onClick={() => void save()} disabled={!!problem || busy || !changed}>{busy ? 'שומר…' : 'שמירה'}</Button>
    </Card></div>
  );
}
