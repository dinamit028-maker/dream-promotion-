import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { bearerOf, rememberVerified } from './jwt-claims';

let client: SupabaseClient | null = null;
/** Service-role client — server only. */
export function adminDb(): SupabaseClient {
  // tests inject an in-memory database here (tests/booking-api.test.ts); never set in production
  const injected = (globalThis as any).__DP_TEST_ADMIN_DB__;
  if (injected) return injected;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase is not configured');
  if (!client) client = createClient(url, key, { auth: { persistSession: false } });
  return client;
}
/**
 * The signed-in user behind a request's Bearer token, or null.
 * 2.156.0: a token Supabase accepted is remembered (until it expires), so its `aal` claim can be trusted — `userAal(req)`
 * and the super admin's two-step rule (`isSuperAdmin`, lib/server/mfa.ts) read it without asking Supabase again.
 */
export async function userFromRequest(req: Request): Promise<string | null> {
  const token = bearerOf(req.headers.get('authorization'));
  if (!token) return null;
  try {
    const { data } = await adminDb().auth.getUser(token);
    const id = data.user?.id ?? null;
    if (id) rememberVerified(token, id);
    return id;
  } catch { return null; }
}
