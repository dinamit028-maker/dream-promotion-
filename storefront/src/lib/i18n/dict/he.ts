/**
 * 2.134: the site's own words (the system strings — never the business's content) in Hebrew. The source of truth: `Dict` is
 * this object's type, and en.ts / ar.ts must satisfy it (tests/unit/i18n.test.ts: the same keys, no empty value, the same
 * functions). A value that depends on a number or a name is a function; a count says its plural through plural() (Intl).
 * `client` is the part the browser's components read (lib/i18n/client.tsx) — kept apart so the rest never reaches the browser.
 * Every Hebrew text here is exactly what the site wrote before 2.134.
 */
import { formatNumber } from '../format';
import { heClient } from './he.client';


export const he = {
  /** the frame of every page: the header, the footer, 404, "בקרוב" */
  shell: {
    skip: 'דלגו לתוכן',
    notFoundTitle: 'העמוד לא נמצא',
    notFoundText: 'ייתכן שהכתובת השתנתה או שהדף הוסר.',
    toHome: 'לדף הבית',
    toCatalog: 'לקטלוג',
    announcement: 'הודעה',
    openMenu: 'פתיחת התפריט',
    mainMenu: 'תפריט ראשי',
    homeOf: (store: string) => `${store} — דף הבית`,
    searchSite: 'חיפוש באתר',
    searchPlaceholder: 'מה מחפשים?',
    search: 'חיפוש',
    allProducts: 'כל המוצרים',
    contactUs: 'צרו קשר',
    footerShop: 'חנות',
    footerInfo: 'מידע',
    accessibility: 'נגישות',
    cancelDeal: 'ביטול עסקה',
    contact: 'יצירת קשר',
    whatsapp: 'וואטסאפ',
    map: 'מפה והגעה',
    openingHours: 'שעות פתיחה',
    policyTitles: { returns: 'ביטולים והחזרות', privacy: 'מדיניות פרטיות', accessibility: 'הצהרת נגישות', terms: 'תנאי שימוש', shipping: 'משלוחים' },
    /** the WhatsApp bar's default words (theme.ts STICKY_CTA_TEXT in Hebrew) */
    stickyCta: 'שאלה בוואטסאפ',
    comingSoon: 'בקרוב',
    comingSoonText: 'האתר בהכנה. נשמח לראות אתכם כאן ממש בקרוב.',
    /** 2.135: the plain-text answer of an address that leads nowhere (/s/<slug> of no store) */
    notFoundPlain: 'לא נמצא',
    /** 2.136: the site in more than one language — the switcher, the suggestion bar, a page not translated yet */
    lang: {
      switcher: 'שפת האתר',
      available: (name: string) => `האתר זמין גם ב${name}`,
      switchTo: (name: string) => `מעבר ל${name}`,
      close: 'סגירה',
      names: { he: 'עברית', en: 'אנגלית', ar: 'ערבית' },
      bar: 'הצעת שפה',
      notTranslated: (name: string) => `העמוד הזה עוד לא תורגם — הוא מוצג ב${name}.`,
    },
  },
  /** the home page's sections — their default titles and what the owner's preview shows before there is content */
  home: {
    collections: 'קולקציות',
    products: 'מוצרים',
    toAllProducts: 'לכל המוצרים',
    contact: 'יצירת קשר',
    whatsapp: 'וואטסאפ',
    productCount: (n: number) => (n === 1 ? 'מוצר אחד' : `${n} מוצרים`),
    pictures: 'תמונות',
    picture: 'תמונה',
    details: 'לפרטים',
    catalog: 'קטלוג',
    beforeAfter: 'לפני ואחרי',
    testimonials: 'המלצות',
    testimonialList: 'רשימת ההמלצות',
    rating: (n: number) => `דירוג: ${n} מתוך 5`,
    /** the owner's preview only: where the content will be */
    place: {
      collectionsList: 'מקום לסוגי המוצרים',
      collection: 'כאן יופיע סוג מוצרים',
      productsList: 'מקום למוצרים',
      product: 'כאן יופיע מוצר',
      galleryList: 'מקום לתמונות',
      yourPicture: 'כאן תופיע תמונה שלכם',
      picture: 'כאן תופיע תמונה',
      model: 'כאן יופיע דגם',
      compareList: 'מקום להשוואות',
      compare: 'כאן תופיע השוואה: תמונה לפני ותמונה אחרי',
      trustList: 'מקום למספרים',
      trust: ['כאן יופיעו שנים', 'כאן יופיעו לקוחות', 'כאן יופיעו תעודות'] as string[],
      testimonialList: 'מקום להמלצות',
      testimonial: 'כאן תופיע המלצה של לקוח/ה — במילים שלהם, עם שם.',
    },
  },
  /** a page's text (RichText) — the words the site adds around the business's own */
  rich: {
    details: 'לפרטים',
    formTitle: 'השאירו פרטים',
    formAbout: 'בנושא:',
    preferWriting: 'מעדיפים לכתוב לנו?',
    whatsapp: 'וואטסאפ',
    updated: 'עודכן:',
  },
  /** the catalog: lists, filters, a product's page */
  catalog: {
    collections: 'קולקציות',
    /** 2.142: the row of the store's categories above a list of products */
    categories: 'קטגוריות',
    allProducts: 'כל המוצרים',
    allProductsDesc: (store: string) => `כל המוצרים של ${store} במקום אחד: מחירים, זמינות ופרטים על כל מוצר.`,
    home: 'דף הבית',
    breadcrumbs: 'פירורי לחם',
    sorts: { manual: 'מומלץ', newest: 'חדש באתר', price_asc: 'מחיר: מהנמוך', price_desc: 'מחיר: מהגבוה', name: 'לפי שם' },
    filters: 'סינון ומיון',
    search: 'חיפוש',
    searchPlaceholder: 'מה מחפשים?',
    sort: 'מיון',
    priceRange: 'מחיר (₪)',
    priceFrom: 'מ-',
    priceTo: 'עד',
    inStockOnly: 'רק מה שבמלאי',
    show: 'הצגה',
    clear: 'ניקוי',
    pages: 'עמודים',
    prev: 'הקודם',
    next: 'הבא',
    pageOf: (page: number, pages: number) => `עמוד ${page} מתוך ${pages}`,
    pageN: (page: number) => `עמוד ${page}`,
    count: (n: number) => (n === 1 ? 'מוצר אחד' : `${n} מוצרים`),
    empty: 'לא נמצאו מוצרים. אפשר לנסות סינון אחר.',
    searchTitle: 'חיפוש',
    /** 2.145: the page of the looks (Shop the Look) and its tabs */
    accountTitle: 'החשבון שלי',
    wishTitle: 'המועדפים שלי',
    looksTitle: 'Shop the Look',
    looksIntro: 'בחרו לוק, ובחרו מידה וצבע לכל פריט שבו.',
    looksTabs: 'קולקציות הלוקים',
    looksAudience: { all: 'הכול', women: 'נשים', men: 'גברים', mixed: 'קמפיין משולב' } as Record<string, string>,
    looksEmpty: 'עוד אין לוקים להצגה.',
    searchFor: 'חיפוש:',
    searchEmpty: 'מה מחפשים? אפשר לכתוב שם של מוצר, סוג או מק״ט.',
    soldOut: 'אזל',
    sale: 'מבצע',
    productImages: 'תמונות המוצר',
    imageN: (name: string, n: number) => `${name} — תמונה ${n}`,
    manufacturer: 'יצרן',
    origin: 'ארץ ייצור',
    related: 'אולי יעניין אותך גם',
  },
  /** 2.135: the checkout's page, the way back from paying, the customer's order page and its document */
  orders: {
    checkoutTitle: 'תשלום',
    checkoutHeading: 'פרטים ותשלום',
    items: (n: number) => `${n} פריטים`,
    editCart: 'עריכת הסל',
    yourOrder: 'ההזמנה שלך',
    /** /cancel ("ביטול עסקה" — its title is shell.cancelDeal) */
    cancelIntro: (store: string) => `הזמנתם ב${store} ורוצים לבטל או להחזיר? מלאו את מספר ההזמנה ואת האימייל שאיתו הזמנתם. הבקשה נשלחת לחנות, והיא תחזור אליכם.`,
    /** "הפרטים המלאים ב<מדיניות הביטולים וההחזרות>." */
    cancelPolicyBefore: 'הפרטים המלאים ב',
    cancelPolicyAfter: '.',
    returnsPolicy: 'מדיניות הביטולים וההחזרות',
    /** back from paying (checkout/return) */
    received: 'ההזמנה התקבלה',
    /** "תודה, <name>! מספר ההזמנה: <number>." */
    thanks: (name: string) => `תודה, ${name}! מספר ההזמנה: `,
    thanksAfter: '.',
    testOrder: 'זו הזמנת בדיקה: לא חויב כסף, לא נוצרה מכירה ולא הופק מסמך.',
    failed: 'התשלום לא הושלם',
    failedText: 'לא חויב כסף. המוצרים מחכים לכם בסל.',
    expired: 'הזמן לתשלום עבר',
    expiredText: 'לא קיבלנו אישור תשלום. אם חויבתם — צרו איתנו קשר ונבדוק. אפשר גם לנסות שוב מהסל.',
    checking: 'בודקים את התשלום…',
    checkingText: 'זה לוקח בדרך כלל כמה שניות. אם חזרתם מעמוד התשלום לפני שסיימתם — אפשר לחזור לסל.',
    refresh: 'רענון',
    backToCart: 'חזרה לסל',
    toOrderPage: 'לעמוד ההזמנה',
    /** after "לעמוד ההזמנה": an order whose invoice the business emails itself, then any other */
    orderPageExternal: ' — שם יופיע מצב המשלוח, ואפשר לבקש ביטול. ',
    orderPageDoc: ' — שם יופיעו המסמך, מצב המשלוח, ואפשר לבקש ביטול.',
    backToStore: 'חזרה לחנות',
    /** 2.128: an order whose invoice the business issues and emails itself — the same words as its "thank you" email */
    externalInvoice: 'החשבונית תישלח אלייך במייל לאחר שליחת ההזמנה.',
    /** the customer's order page (orders/<ref>) */
    order: 'הזמנה',
    refundedNote: 'ההזמנה הוחזרה, והכסף הוחזר לכרטיס שבו שילמתם.',
    notPaid: 'ההזמנה עוד לא שולמה.',
    status: 'מה המצב',
    fulfillment: {
      unfulfilled: 'ההזמנה התקבלה ומחכה לטיפול.', processing: 'ההזמנה בהכנה.', ready: 'ההזמנה מוכנה לאיסוף.',
      shipped: 'ההזמנה נשלחה.', delivered: 'ההזמנה נמסרה.', returned: 'ההזמנה הוחזרה.',
    } as Record<string, string>,
    tracking: 'מספר מעקב:',
    trackShipment: 'מעקב אחר המשלוח',
    docAwaiting: 'המסמך ממתין למספר הקצאה מרשות המסים. הוא יופיע כאן מיד אחרי שהעסק יקבל את המספר.',
    docLink: 'המסמך של ההזמנה (PDF)',
    docSoon: 'החשבונית תופיע כאן בקרוב.',
    requestTitle: 'ביטול או החזרה',
    /** a request already recorded, by its kind */
    requested: { cancel: 'התקבלה בקשה לביטול. נחזור אליכם.', return: 'התקבלה בקשה להחזרה. נחזור אליכם.' } as Record<string, string>,
    /** "לפי <מדיניות הביטולים וההחזרות>. הבקשה נשלחת לחנות, והיא תחזור אליכם." */
    requestPolicyBefore: 'לפי ',
    requestPolicyAfter: '. הבקשה נשלחת לחנות, והיא תחזור אליכם.',
    /** an order's lines and sums (OrderSummary) */
    orderNo: (n: number) => `הזמנה ${n}`,
    total: 'סה״כ',
    refunded: 'הוחזר',
    /** the document's address (orders/<ref>/document), as plain text */
    docNotFound: 'המסמך לא נמצא.',
    /** the words when the document waits for its allocation number (2.119) — the same as the dashboard's page of the customer's link */
    docAwaitingFile: 'המסמך ממתין למספר הקצאה מרשות המסים. הוא יהיה זמין כאן מיד אחרי שהעסק יקבל את המספר.',
    /** what the customer pays for, on the provider's payment page — in the store's own language */
    providerItem: (n: number, store: string) => `הזמנה ${n} — ${store}`,
  },
  client: heClient,
};

export type Dict = typeof he;
export type { ClientDict } from './he.client';
