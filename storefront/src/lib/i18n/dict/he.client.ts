/**
 * 2.134: the browser's part of the he dictionary (heClient) — its own file, so a page's browser code never carries the
 * rest of the dictionaries (lib/i18n/client-dicts.ts).
 */
import { formatNumber } from '../format';

export const heClient = {
  /** the first line of a WhatsApp message the site opens */
  wa: {
    siteGreeting: (store: string) => `היי, הגעתי מהאתר של ${store}`,
    askAbout: (name: string) => `היי, אשמח לפרטים על ${name}`,
    askQuote: (name: string, code: string) => `היי, אשמח לקבל הצעת מחיר על ${name} (${code})`,
    askModel: (model: string, store: string) => `היי, אשמח לקבל הצעת מחיר על הדגם ${model} מהקטלוג באתר של ${store}.`,
  },
  stickyCta: { region: 'יצירת קשר בוואטסאפ' },
  /** the number of the company that runs the site (the line at the bottom of every page) */
  legalNumber: { company: 'ח.פ.', dealer: 'ע.מ.', ein: 'EIN' },
  a11y: {
    menu: 'תפריט נגישות',
    title: 'נגישות',
    close: 'סגירת תפריט הנגישות',
    textSize: 'גודל טקסט',
    sizes: ['רגיל', 'גדול', 'גדול יותר', 'גדול מאוד'] as string[],
    toggles: { contrast: 'ניגודיות גבוהה', links: 'הדגשת קישורים', font: 'פונט קריא', still: 'עצירת אנימציות', spacing: 'ריווח שורות מוגדל' },
    reset: 'איפוס הכול',
    resetDone: 'כל הבחירות בוטלו — האתר חזר לרגיל.',
    statement: 'הצהרת נגישות',
  },
  cookies: {
    title: 'עוגיות ומדידה',
    text: 'נשמח למדוד בעזרת Google Analytics איך משתמשים באתר, כדי לשפר אותו. זה יקרה רק אם תאשרו. אפשר לשנות את הבחירה בכל רגע מתחתית העמוד.',
    accept: 'אישור',
    decline: 'דחייה',
    settings: 'הגדרות עוגיות',
  },
  unlock: {
    label: 'יש לכם סיסמה? כניסה לאתר',
    trap: 'אתר',
    checking: 'בודק…',
    submit: 'כניסה',
    errors: {
      bad_request: 'משהו בבקשה לא תקין. נסו שוב.',
      no_password: 'אין כאן כניסה עם סיסמה.',
      rate: 'יותר מדי ניסיונות. חכו כמה דקות ונסו שוב.',
      wrong: 'הסיסמה לא נכונה.',
      error: 'משהו השתבש. נסו שוב.',
    },
  },
  beforeAfter: {
    before: 'לפני',
    after: 'אחרי',
    slider: 'השוואה לפני ואחרי',
    sliderOf: (alt: string) => `השוואה לפני ואחרי: ${alt}`,
    pictureOf: (alt: string, which: string) => `${alt} — ${which}`,
    value: (at: number) => `${at}% לפני, ${100 - at}% אחרי`,
  },
  price: { from: 'החל מ-', instead: 'במקום', perUnit: 'ליחידה', byQuote: 'בהצעת מחיר' },
  stock: {
    out: 'אזל המלאי',
    left: (n: number) => `נשארו ${n} במלאי`,
    in: 'במלאי',
  },
  variant: {
    notInCombo: ' (לא בשילוב הזה)',
    comboMissing: 'השילוב הזה לא קיים',
    askWhatsapp: 'שאלה בוואטסאפ',
    orderWhatsapp: 'לפרטים והזמנה בוואטסאפ',
    contact: 'ליצירת קשר',
  },
  cart: {
    added: 'נוסף לסל',
    failed: 'לא הצלחנו להוסיף לסל. נסו שוב.',
    adding: 'מוסיפים…',
    add: 'הוספה לסל',
    toCart: 'מעבר לסל',
  },
  quote: {
    tiersCaption: 'מחיר ליחידה לפי כמות',
    qty: 'כמות',
    unitPrice: 'מחיר ליחידה',
    request: 'בקשת הצעת מחיר',
    /** "מינימום 1,000 יח׳" */
    minQty: (n: number) => `מינימום ${formatNumber(n, 'he')} יח׳`,
  },
  showcase: {
    category: 'קטגוריה',
    all: 'הכול',
    noneInCombo: 'אין דגמים בשילוב הזה',
    handle: 'ידית',
    material: 'חומר',
    finish: 'גימור',
    shape: 'צורה',
    models: (n: number) => (n === 1 ? 'דגם אחד' : `${n} דגמים`),
    showing: (shown: number, total: number) => `מוצגים ${shown} מתוך ${total} דגמים`,
    clear: 'ניקוי הסינון',
    viaWhatsapp: ' (וואטסאפ, בחלון חדש)',
    more: (rest: number) => `עוד דגמים (${rest})`,
  },
  lead: {
    /** what to fix, under each field */
    fields: {
      name: 'נא לכתוב שם (2–80 תווים).',
      phone: 'נא לכתוב מספר טלפון תקין.',
      email: 'כתובת האימייל לא תקינה.',
      qty: 'הכמות צריכה להיות מספר שלם, מ-1 ומעלה.',
      topic: 'הנושא ארוך מדי.',
      notes: 'ההודעה ארוכה מדי (עד 1,000 תווים).',
      model: 'קוד הדגם לא תקין.',
      country: 'שם המדינה ארוך מדי (עד 60 תווים).',
    },
    /** the answer of a request that was not recorded */
    errors: {
      bad_request: 'משהו השתבש. נסו שוב.',
      bot: 'משהו השתבש. נסו שוב.',
      rate: 'נשלחו הרבה פניות בזמן קצר. נסו שוב בעוד כמה דקות.',
      too_many: 'נשלחו הרבה פניות בזמן קצר. נסו שוב בעוד כמה דקות.',
      store: 'האתר לא מקבל פניות כרגע.',
      item: 'אי אפשר לבקש הצעת מחיר על המוצר הזה כרגע.',
      details: 'יש פרטים שצריך לתקן.',
      error: 'לא הצלחנו לשלוח. נסו שוב בעוד רגע.',
    } as Record<string, string>,
    sent: {
      quote: 'הבקשה התקבלה. נחזור אליכם עם הצעת מחיר בהקדם.',
      contact: 'הפנייה התקבלה. נחזור אליכם בהקדם.',
    },
    modelCode: 'קוד דגם:',
    removeModel: 'הסרת קוד הדגם',
    name: 'שם',
    phone: 'טלפון',
    emailOptional: 'אימייל (לא חובה)',
    countryOptional: 'מדינה (לא חובה)',
    qty: 'כמות משוערת',
    qtyMin: (n: number) => ` (מינימום ${formatNumber(n, 'he')})`,
    topic: 'נושא',
    topicPick: 'בחירה (לא חובה)',
    notesQuote: 'מה חשוב לדעת (צבעים, מידה, לוגו) — לא חובה',
    notesContact: 'במה נוכל לעזור?',
    trap: 'אתר',
    sending: 'שולחים…',
    sendQuote: 'שליחת הבקשה',
    send: 'שליחה',
  },
  /** a request that got no answer (no connection) or an answer that is not the server's (2.134) */
  net: {
    offline: 'אין חיבור לאינטרנט. נסו שוב.',
    error: 'משהו השתבש. נסו שוב.',
  },
};

export type ClientDict = typeof heClient;
