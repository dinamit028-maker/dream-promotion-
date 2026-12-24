'use client';
import { supabase } from '@/lib/supabase/client';
import { needsCode } from './mfa';

/**
 * 2.156.0: does this session still need the code of the authenticator app (a verified factor, an aal1 session)?
 * Read from the session itself (getAuthenticatorAssuranceLevel). An error → no: the screen opens, and the server and the
 * database still apply the super admin's rule.
 */
export async function sessionNeedsCode(): Promise<boolean> {
  try {
    const { data, error } = await supabase().auth.mfa.getAuthenticatorAssuranceLevel();
    return !error && needsCode(data);
  } catch { return false; }
}
