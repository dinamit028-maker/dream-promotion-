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
    allProducts: 'כל המוצרים',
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
    count: (n: number) => (n === 1 ? 'מוצר אחד' : `${n} מוצרים`),
    empty: 'לא נמצאו מוצרים. אפשר לנסות סינון אחר.',
    searchTitle: 'חיפוש',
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
  client: heClient,
};

export type Dict = typeof he;
export type { ClientDict } from './he.client';
