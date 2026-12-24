/**
 * 2.155.0 — the requests the browser marks for Vercel BotID (src/instrumentation-client.ts). Every path here is checked on
 * the server with isBot() (src/lib/server/bot-check.ts), and every isBot() is on a path here — a checked request without
 * the browser's mark reads as a bot. The path is the one the browser calls ('*' = any part).
 */
export const BOTID_PROTECT = [
  { path: '/api/book/*', method: 'POST' },   // the public booking page (/book/<slug>)
];
