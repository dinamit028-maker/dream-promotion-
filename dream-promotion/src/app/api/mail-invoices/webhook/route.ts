import { adminDb } from '@/lib/server/admin';
import { MINUTE, rateLimited } from '@/lib/server/rate-limit';
import { downloadPublic, mailEnv, receive, resendGet, verifySignature } from '@/lib/server/mail-invoices';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * 2.161.0 — "חשבוניות מהמייל": Resend's webhook (event `email.received`). Public — no user: the signature (Standard Webhooks,
 * RESEND_INBOUND_WEBHOOK_SECRET) on the raw body is the only way in. Only the addresses of our subdomain (MAIL_INVOICES_DOMAIN)
 * count, each to the business of its active inbox; an unknown or replaced one is answered 200 and ignored (a count in the log).
 * The work and its rules — lib/server/mail-invoices.ts (receive). Without the three settings: 503, nothing is received.
 * The log: counts and codes only — never a sender, a subject or a file name.
 */
const MAX_BODY = 256 * 1024;
const BUDGET_MS = 45_000;

export async function POST(req: Request) {
  const limited = rateLimited(req, 'mail-invoices-webhook', 600, MINUTE);
  if (limited) return limited;
  const env = mailEnv();
  if (!env) return Response.json({ code: 'not_configured' }, { status: 503 });
  const raw = await req.text().catch(() => '');
  if (!raw || raw.length > MAX_BODY) return Response.json({ code: 'bad_request' }, { status: 400 });
  const check = verifySignature(raw, req.headers, env.secret);
  if (check !== 'ok') return Response.json({ code: 'bad_signature' }, { status: 401 });
  let event: unknown;
  try { event = JSON.parse(raw); } catch { return Response.json({ code: 'bad_request' }, { status: 400 }); }
  const started = Date.now();
  try {
    const r = await receive(event, { db: adminDb(), env, get: resendGet(env.apiKey), download: (u, max) => downloadPublic(u, 15_000, max), until: started + BUDGET_MS });
    return Response.json(r.body, { status: r.status, headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.log(`[mail-invoices] webhook stopped ${String((e as any)?.code ?? (e as Error)?.name ?? 'error').slice(0, 40)}`);
    return Response.json({ ok: false }, { status: 503 });
  }
}
