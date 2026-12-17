/**
 * 2.139: the inputs of the Hebrew order emails as they were in 2.138 — every kind, a test order, an external invoice (יש חשבונית),
 * pickup / delivery, with and without links, tracking, a discount, a variant, unit prices. Fictitious data only.
 * he-2.138.json is what 2.138's orderEmail produced for each (generated once, before 2.139 changed the code): a Hebrew order's
 * email must stay byte-identical (tests/order-email-i18n.test.ts).
 */
const KINDS = ['order_confirmation', 'order_ready', 'order_shipped', 'order_refunded'] as const;
const store = { name: 'חנות הדוגמה', phone: '03-5555555', email: 'hi@shop.example.test', address: 'הרצל 1, תל אביב', pickupNote: 'א׳–ה׳ 10–18', baseUrl: 'https://shop.example.test' };
const bare = { name: 'Shop <b>', phone: '', email: '', address: '', pickupNote: '', baseUrl: null };
const order = {
  number: 1001, isTest: false, currency: 'ILS', subtotal: 180, discount: 20, shipping: 30, total: 190, customerName: 'דנה <script>alert(1)</script>',
  deliveryMethod: 'delivery', address: { city: 'תל אביב', street: 'הרצל', house: '1', apartment: '4' },
  lines: [{ name: 'שקית בד', variantLabel: 'אדום', qty: 2, lineTotal: 80, unitPrice: 40 }, { name: 'ספל "קרמיקה"', variantLabel: '', qty: 1, lineTotal: 100.5 }],
  trackingNumber: 'RR000001IL', trackingUrl: 'https://track.example.test/RR000001IL',
};
type Case = { id: string; kind: (typeof KINDS)[number]; store: typeof store | typeof bare; order: Record<string, unknown>; x: { orderUrl: string | null; refundAmount?: number } };
export const CASES: Case[] = [];
for (const kind of KINDS) {
  for (const [v, o] of Object.entries({
    plain: order,
    test: { ...order, isTest: true },
    pickup: { ...order, deliveryMethod: 'pickup', shipping: 0, discount: 0, trackingNumber: '', trackingUrl: '' },
    freeShip: { ...order, shipping: 0, currency: 'USD' },
    external: { ...order, invoiceExternal: true },
    externalTest: { ...order, invoiceExternal: true, isTest: true },
    externalPickup: { ...order, invoiceExternal: true, deliveryMethod: 'pickup' },
  })) {
    CASES.push({ id: `${kind}:${v}`, kind, store, order: o, x: { orderUrl: 'https://shop.example.test/orders/abc.def', refundAmount: 40.5 } });
    CASES.push({ id: `${kind}:${v}:bare`, kind, store: bare, order: o, x: { orderUrl: null } });
  }
}
