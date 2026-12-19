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
    text: (tools: string) => `נשמח למדוד בעזרת ${tools} איך משתמשים באתר ואילו פרסומות מביאות פניות, כדי לשפר אותו. זה יקרה רק אם תאשרו. אפשר לשנות את הבחירה בכל רגע מתחתית העמוד.`,
    and: ' ו-',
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
    /** 2.135: the cart's page (CartView) and the header's link (CartBadge) */
    title: 'סל הקניות',
    link: (n: number) => (n ? `סל הקניות, ${n} פריטים` : 'סל הקניות'),
    empty: 'הסל ריק.',
    toAll: 'לכל המוצרים',
    /** a line the shopper must fix (sf_cart_view's `problem`) */
    problem: {
      gone: 'המוצר כבר לא זמין — הסירו אותו מהסל.',
      out: 'אזל מהמלאי — הסירו אותו מהסל.',
      short: 'אין מספיק במלאי — הקטינו את הכמות.',
    } as Record<string, string>,
    shortLeft: (n: number) => ` (נשארו ${n})`,
    qtyOf: (name: string) => `כמות: ${name}`,
    less: 'פחות אחד',
    more: 'עוד אחד',
    remove: 'הסרה',
    summary: 'סיכום',
    couponLabel: 'קוד קופון',
    apply: 'החלה',
    couponApplied: (code: string) => `הקופון ${code} הוחל`,
    /** the cart's own line under the coupon: the minimum as a price ("₪100") */
    couponFrom: (amount: string) => `הקופון תקף מסכום של ${amount}.`,
    subtotal: 'סכום המוצרים',
    discount: 'הנחה',
    shipping: 'משלוח',
    pickup: 'איסוף עצמי',
    free: 'חינם',
    freeOver: 'משלוח חינם מעל',
    test: 'חנות בבדיקה: התשלום הוא תשלום ניסיון, ולא יחויב כסף.',
    toCheckout: 'להמשך לתשלום',
    fixLines: 'יש בסל מוצרים שצריך לעדכן',
    cannotPay: 'אי אפשר לשלם באתר כרגע',
    /** the cart's server answers a code (api/cart — `error`); these are its words */
    errors: {
      gone: 'המוצר הזה כבר לא זמין באתר.',
      variant: 'צריך לבחור מידה / צבע.',
      not_enough: 'אין מספיק במלאי.',
      max_qty: 'אפשר עד 20 יחידות מכל מוצר.',
      max_lines: 'בסל יש כבר 30 מוצרים שונים.',
      cart: 'הסל התחלף. נסו שוב.',
      store: 'החנות לא מוכרת כרגע באתר.',
      bad_request: 'משהו בבקשה לא תקין. נסו שוב.',
      empty: 'הסל ריק.',
      rate: 'יותר מדי בקשות. חכו דקה ונסו שוב.',
    } as Record<string, string>,
    /** not_enough with the count the database gave */
    onlyLeft: (n: number) => `נשארו רק ${n} במלאי.`,
    soldOut: 'המוצר אזל מהמלאי.',
  },
  /** 2.135: a coupon's refusal (sf_cart_coupon / sf_checkout_start `reason`) */
  coupon: {
    errors: {
      not_found: 'הקופון הזה לא קיים.',
      not_started: 'הקופון עוד לא בתוקף.',
      ended: 'הקופון כבר לא בתוקף.',
      used_up: 'הקופון כבר נוצל.',
      min_subtotal: 'הקופון תקף מסכום מינימלי',
    } as Record<string, string>,
    /** min_subtotal with its minimum (the server's words since stage 3 — the number and "₪") */
    minSubtotal: (min: number) => `הקופון תקף מסכום מינימלי של ${min} ₪.`,
  },
  /** 2.135: the checkout's form (CheckoutForm) */
  checkout: {
    labels: {
      name: 'שם מלא', phone: 'טלפון', email: 'אימייל', method: 'איך מקבלים את ההזמנה', city: 'עיר', street: 'רחוב', house: 'מספר בית',
      apartment: 'דירה', notes: 'הערות', terms: 'אישור התקנון ומדיניות הביטולים',
    } as Record<string, string>,
    /** what to fix, under a field the server refused (`fields`) */
    fix: {
      name: 'שם מלא, בין 2 ל-80 תווים.', phone: 'מספר טלפון ישראלי (למשל 050-1234567) או בינלאומי עם +.', email: 'כתובת אימייל, לשם נשלח האישור.',
      method: 'בחרו איסוף או משלוח.', city: 'עיר.', street: 'רחוב.', house: 'מספר בית.', apartment: 'עד 10 תווים.', notes: 'עד 500 תווים.',
      terms: 'צריך לאשר את התקנון ואת מדיניות הביטולים.',
    } as Record<string, string>,
    optional: ' (לא חובה)',
    details: 'פרטים',
    address: 'כתובת למשלוח',
    trap: 'אתר',
    /** "קראתי ואני מאשר/ת את <התקנון> ואת <מדיניות הביטולים וההחזרות>" */
    termsRead: 'קראתי ואני מאשר/ת את ',
    terms: 'התקנון',
    termsAnd: ' ואת ',
    returns: 'מדיניות הביטולים וההחזרות',
    total: 'לתשלום',
    left: (n: number) => `נשארו ${n}`,
    out: 'אזל',
    toCart: 'לעדכון הסל',
    test: 'חנות בבדיקה: זה תשלום ניסיון בסביבת הבדיקה של ספק הסליקה. לא יחויב כסף, ולא תיווצר מכירה.',
    opening: 'פותחים את עמוד התשלום…',
    pay: (amount: string) => `לתשלום מאובטח · ${amount}`,
    cardNote: 'פרטי הכרטיס מוזנים בעמוד של חברת הסליקה, ולא נשמרים אצלנו.',
    /** the checkout's server answers a code (api/checkout — `error`): the cart's codes and its own */
    errors: {
      gone: 'המוצר הזה כבר לא זמין באתר.',
      variant: 'צריך לבחור מידה / צבע.',
      not_enough: 'אין מספיק במלאי.',
      max_qty: 'אפשר עד 20 יחידות מכל מוצר.',
      max_lines: 'בסל יש כבר 30 מוצרים שונים.',
      cart: 'הסל התחלף. נסו שוב.',
      store: 'החנות לא מוכרת כרגע באתר.',
      bad_request: 'משהו בבקשה לא תקין. נסו שוב.',
      empty: 'הסל ריק.',
      rate: 'יותר מדי בקשות. חכו דקה ונסו שוב.',
      checkout_off: 'החנות לא מקבלת הזמנות באתר כרגע.',
      payment: 'אי אפשר לשלם באתר כרגע. נסו שוב מאוחר יותר.',
      live_not_yet: 'אי אפשר לשלם באתר כרגע. נסו שוב מאוחר יותר.',
      // 2.128: the store sells for real, but its terminal is not ready right now (never a quiet test instead)
      live_not_ready: 'אי אפשר לשלם באתר כרגע. נסו שוב מאוחר יותר, או צרו איתנו קשר.',
      details: 'יש פרטים שצריך לתקן.',
      too_many_open: 'יש כבר כמה הזמנות פתוחות מהמכשיר הזה. סיימו אחת מהן, או חכו רבע שעה.',
      stock: 'חלק מהמוצרים כבר לא במלאי בכמות שבחרתם. עדכנו את הסל.',
      coupon: 'יש בעיה בקופון.',
      zero_total: 'הסכום לתשלום הוא 0. צרו איתנו קשר להשלמת ההזמנה.',
      provider: 'לא הצלחנו לפתוח את עמוד התשלום. נסו שוב בעוד רגע.',
      bot: 'משהו בבקשה לא תקין. נסו שוב.',
    } as Record<string, string>,
  },
  /** 2.135: "ביטול / החזרה" (OrderRequest) — the order's page and /cancel */
  orderRequest: {
    number: 'מספר הזמנה',
    email: 'האימייל שאיתו הזמנתם',
    legend: 'מה מבקשים',
    cancel: 'ביטול ההזמנה',
    return: 'החזרת מוצר',
    note: 'פרטים (לא חובה)',
    trap: 'אתר',
    sending: 'שולח…',
    send: 'שליחת הבקשה',
    received: 'הבקשה התקבלה.',
    /** what was recorded, by the kind asked */
    done: {
      cancel: 'בקשת הביטול התקבלה. נחזור אליכם בהקדם.',
      return: 'בקשת ההחזרה התקבלה. נחזור אליכם עם הפרטים.',
    } as Record<string, string>,
    /** the server answers a code (api/order-request — `error`) */
    errors: {
      bad_request: 'משהו בבקשה לא תקין. נסו שוב.',
      not_found: 'לא מצאנו הזמנה עם הפרטים האלה. בדקו את מספר ההזמנה ואת האימייל שאיתו הוזמן.',
      not_paid: 'אפשר לבקש ביטול או החזרה רק על הזמנה ששולמה. בשאלות — צרו איתנו קשר.',
      already: 'כבר התקבלה בקשה על ההזמנה הזו. נחזור אליכם.',
      rate: 'יותר מדי בקשות. חכו כמה דקות ונסו שוב.',
      bot: 'משהו בבקשה לא תקין. נסו שוב.',
    } as Record<string, string>,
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
    /** 2.142: under the button — the store's privacy policy (shown only when it is published) */
    privacyBefore: 'הפרטים שנשלחים מטופלים לפי ',
    privacyLink: 'מדיניות הפרטיות',
    privacyAfter: '.',
  },
  /** a request that got no answer (no connection) or an answer that is not the server's (2.134) */
  net: {
    offline: 'אין חיבור לאינטרנט. נסו שוב.',
    error: 'משהו השתבש. נסו שוב.',
  },
};

export type ClientDict = typeof heClient;
