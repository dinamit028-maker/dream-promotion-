import { timingSafeEqual } from 'node:crypto';

/** constant-time string compare (a different length is refused without comparing) */
export function safeEqual(got: string, want: string): boolean {
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The one check of every /api/cron/* route (2.154.0): CRON_SECRET, sent by Vercel Cron as "Authorization: Bearer <secret>"
 * and by Supabase's pg_cron as "x-cron-secret: <secret>". No secret set = every call refused. Compared in constant time.
 */
export function cronAllowed(req: Request, secret: string | undefined = process.env.CRON_SECRET): boolean {
  if (!secret) return false;
  return safeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)
    || safeEqual(req.headers.get('x-cron-secret') ?? '', secret);
}

/**
 * The storefront's own server (COMMERCE_SECRET in "x-commerce-secret", the same value in both Vercel projects — at least 16
 * characters), as fromStorefront in /api/leads/site. 2.154.0: also what makes /api/doc/<token>/pdf?via=storefront count as
 * the storefront's delivery — without it ?via= is ignored.
 */
export function storefrontAllowed(req: Request, secret: string | undefined = process.env.COMMERCE_SECRET): boolean {
  const want = secret ?? '';
  return want.length >= 16 && safeEqual(req.headers.get('x-commerce-secret') ?? '', want);
}
