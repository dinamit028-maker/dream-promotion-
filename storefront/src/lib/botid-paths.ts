/**
 * 2.155.0 — the requests the browser marks for Vercel BotID (src/instrumentation-client.ts). These are the addresses the
 * browser itself calls on the store's own host (/api/lead), not the /site/<host>/… the proxy rewrites them to. Every path
 * here is checked on the server with isBot() (src/lib/bot.ts), and every isBot() is on a path here — a checked request
 * without the browser's mark reads as a bot.
 */
export const BOTID_PROTECT = [
  { path: '/api/lead', method: 'POST' },            // "בקשת הצעת מחיר" and the contact form (LeadForm)
  { path: '/api/order-request', method: 'POST' },   // "ביטול / החזרה" (OrderRequest)
  { path: '/api/account/code', method: 'POST' },    // "החשבון שלי" — the code request only (verify / logout: /api/account, unchecked)
];

/** the first part of the address of BotID's own script and requests (botid's c.js / proxy) — never a store's page */
export const BOTID_PREFIX = '149e9513-01fa-4fb0-aad4-566afd725d1b';
