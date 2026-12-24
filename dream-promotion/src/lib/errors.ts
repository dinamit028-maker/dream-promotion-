/** Turns provider error codes into something a marketer can act on. */
export function videoErrorMessage(raw?: string, code?: string): { title: string; body: string } {
  // 2.157.0: the monthly AI caps — the server's words, never a provider's
  if (code === 'business_cap' || code === 'platform_cap') return { title: AI_CAP_MESSAGE[code], body: code === 'business_cap' ? 'המכסה מתחדשת בתחילת החודש. מנהל המערכת יכול להגדיל אותה.' : '' };
  const t = `${code ?? ''} ${raw ?? ''}`.toLowerCase();
  if (t.includes('quota_exceeded')) {
    return { title: 'הגעתם למכסת הווידאו החודשית', body: raw && !raw.startsWith('quota') ? raw : 'המכסה מתאפסת בתחילת החודש, או שאפשר להגדיל אותה במשתני הסביבה בשרת.' };
  }
  if (t.includes('content_policy') || t.includes('flagged') || t.includes('safety') || t.includes('nsfw')) {
    return {
      title: 'המודל חסם את הסצנה',
      body: 'בדיקת התוכן של מנוע הווידאו דחתה את התיאור. זה קורה הרבה עם מפות עולם, רשתות נתונים ומסכים שמציגים ממשקים. לחצו "סצנה אחרת" ותקבלו כיוון ויזואלי חלופי.',
    };
  }
  if (t.includes('balance') || t.includes('402') || t.includes('credit') || t.includes('payment')) {
    return { title: 'אין יתרה בחשבון fal', body: 'הקרדיט נגמר. טענו עוד ב-fal.ai ונסו שוב — הקליף הזה לא חויב.' };
  }
  if (t.includes('access_denied') || t.includes('401')) {
    return { title: 'צריך להתחבר', body: 'ההתחברות חסרה או פגה. התחברו מחדש ונסו שוב.' };
  }
  if (t.includes('no_fal_key') || t.includes('503')) {
    return { title: 'מנוע הווידאו לא מוגדר', body: 'חסר FAL_KEY במשתני הסביבה, או שלא בוצעה פריסה מחדש אחרי שהוספתם אותו.' };
  }
  if (t.includes('rate') || t.includes('429')) {
    return { title: 'יותר מדי בקשות', body: 'המנוע עמוס כרגע. המתינו דקה ונסו שוב.' };
  }
  if (t.includes('timeout_cancelled')) {
    return { title: 'התור של fal עמוס מדי', body: 'הקליפ לא יצא מהתור ובוטל — לא חויבתם. נסו שוב מאוחר יותר, או בחרו תמונה לסצנה.' };
  }
  if (t.includes('timeout')) {
    return { title: 'הקליפ עדיין ברינדור', body: 'הוא ימשיך ברקע ויישמר בספריית המדיה כשיסתיים. אפשר לשבץ אותו משם בסצנה.' };
  }
  if (t.includes('aborted')) return { title: 'היצירה בוטלה', body: '' };
  return { title: 'היצירה נכשלה', body: raw ? raw.slice(0, 220) : 'שגיאה לא מזוהה מהמנוע.' };
}

/** What the AI provider answered, as a code the screens can explain (the provider's words never reach the screen). */
export function aiProviderCode(status?: number, message?: string): string {
  if (typeof status !== 'number') return 'ai_error';   // not the provider's answer (a bug of ours, the database) — never a guess
  const t = String(message ?? '').toLowerCase();
  if (status === 401) return 'ai_key_invalid';
  if (t.includes('credit balance') || t.includes('billing')) return 'ai_no_credit';
  if (status === 403) return 'ai_key_invalid';
  if (status === 404) return 'ai_model_missing';
  if (status === 429) return 'rate_limited';
  if (status === 529) return 'ai_overloaded';
  return 'ai_error';
}

/** 2.157.0 (migration 9200): the monthly AI caps — the server's words for them (lib/server/ai/spend.ts CAP_MESSAGE, the same) */
export const AI_CAP_MESSAGE: Record<'business_cap' | 'platform_cap', string> = {
  business_cap: 'נגמרה מכסת ה-AI של העסק לחודש הזה',
  platform_cap: 'שירות ה-AI עמוס כרגע, נסו שוב מאוחר יותר',
};
export const isAiCapCode = (code: unknown): code is 'business_cap' | 'platform_cap' => code === 'business_cap' || code === 'platform_cap';

/** Hebrew words the server sent (a refusal of ours — never a provider's English) */
const hebrew = (m: unknown): m is string => typeof m === 'string' && /[\u0590-\u05FF]/.test(m);

/**
 * the words of a failed AI call, from its code. `serverMessage` — the server's own words: shown for the monthly caps
 * (business_cap / platform_cap — 2.157.0) and the quota refusals when they are Hebrew, never a provider's text.
 */
export function aiErrorMessage(code?: string, serverMessage?: unknown): string {
  const t = (code ?? '').toLowerCase();
  if (t === 'business_cap' || t === 'platform_cap') return hebrew(serverMessage) ? serverMessage : AI_CAP_MESSAGE[t];
  if ((t === 'quota_unavailable' || t === 'quota_exceeded') && hebrew(serverMessage)) return serverMessage;
  if (t === 'quota_unavailable') return 'לא ניתן לבדוק את המכסה כרגע. נסו שוב בעוד רגע.';
  if (t === 'ai_key_invalid') return 'מפתח ה-AI של המערכת לא תקין. פנו למנהל המערכת.';
  if (t === 'ai_no_credit') return 'נגמרה היתרה בחשבון ה-AI של המערכת. פנו למנהל המערכת.';
  if (t === 'ai_model_missing') return 'מודל ה-AI של המערכת לא זמין. פנו למנהל המערכת.';
  if (t === 'ai_overloaded') return 'מנוע ה-AI עמוס כרגע. נסו שוב בעוד דקה.';
  if (t === 'business_locked') return 'החשבון של העסק נעול. פנו למנהל המערכת.';
  if (t === 'view_only') return 'יש לכם הרשאת צפייה בלבד.';
  if (t === 'register_only' || t === 'calendar_only' || t === 'agenda_only') return 'להרשאה שלכם אין גישה לכלי ה-AI.';
  if (t === 'unavailable') return 'השירות אינו זמין כרגע.';
  if (t === 'too_large') return 'הבקשה ארוכה מדי. קצרו את הטקסט ונסו שוב.';
  if (t.includes('quota_exceeded')) return 'הגעתם למכסה החודשית. היא מתאפסת בתחילת החודש.';
  if (t.includes('no_api_key')) return 'מנוע ה-AI לא מוגדר — חסר ANTHROPIC_API_KEY בשרת.';
  if (t.includes('access_denied')) return 'קוד הגישה שגוי. עדכנו אותו במסך ההגדרות.';
  if (t.includes('rate')) return 'יותר מדי בקשות כרגע. נסו שוב בעוד רגע.';
  if (t.includes('invalid_json')) return 'המודל החזיר תשובה לא תקינה. נסו שוב עם בריף מפורט יותר.';
  return 'הפעולה נכשלה. נסו שוב.';
}
