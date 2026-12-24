/**
 * 2.156.0 — two-step sign-in (TOTP, Supabase Auth MFA): the rules of the screens, pure (no client, no React), so they are
 * tested in tests/mfa.test.ts. The screens: MfaChallenge (the code after the password), AccountSecurity (settings card),
 * MfaNudge (the super admin's banner).
 */

/** the apps the screens name — in plain words, the two most people have */
export const AUTH_APPS_HE = 'Google Authenticator או Microsoft Authenticator';
export const CODE_LENGTH = 6;
/** where the settings card is (the nudge links here) */
export const SECURITY_HREF = '/settings#account-security';
export const NUDGE_TEXT = 'מומלץ מאוד להפעיל אימות דו-שלבי — החשבון שלך רואה את כל העסקים';

export interface AalState { currentLevel: string | null; nextLevel: string | null }
/** a verified factor exists, and this session did not enter its code yet → the code screen before the app */
export function needsCode(aal: AalState | null | undefined): boolean {
  return Boolean(aal && aal.nextLevel === 'aal2' && aal.currentLevel !== 'aal2');
}

/** what was typed → digits only (a phone's Arabic-Indic / Persian digits too, spaces and dashes dropped), at most 6 */
export function cleanCode(input: string): string {
  return String(input ?? '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0))
    .replace(/\D/g, '')
    .slice(0, CODE_LENGTH);
}
export const codeReady = (code: string) => new RegExp(`^\\d{${CODE_LENGTH}}$`).test(code);

export interface FactorLike { id: string; factor_type?: string; status?: string; created_at?: string }
/** the verified TOTP factors of a listFactors() answer (`all` holds the unverified ones too) */
export function verifiedTotp(list: { all?: FactorLike[]; totp?: FactorLike[] } | null | undefined): FactorLike[] {
  const all = list?.all ?? list?.totp ?? [];
  return all.filter((f) => f.factor_type === 'totp' && f.status === 'verified');
}
/** TOTP factors that were started and never confirmed — removed before a new start (they would pile up) */
export function pendingTotp(list: { all?: FactorLike[] } | null | undefined): FactorLike[] {
  return (list?.all ?? []).filter((f) => f.factor_type === 'totp' && f.status !== 'verified');
}

/** the secret, in groups of four — easier to copy by hand */
/** the secret in groups of 4 — each group shown whole (never broken inside it) */
export const secretChunks = (secret: string) => secret.replace(/\s+/g, '').match(/.{1,4}/g) ?? [];
export const secretGroups = (secret: string) => secretChunks(secret).join(' ');

/** the super admin's banner: on the home screen and in /admin, only when there is certainly no verified factor */
export function showMfaNudge(s: { superAdmin: boolean; hasFactor: boolean | null; path: string }): boolean {
  if (!s.superAdmin || s.hasFactor !== false) return false;
  return s.path === '/dashboard' || s.path === '/admin' || s.path.startsWith('/admin/');
}

export const MFA_DISABLED_HE = 'אימות דו-שלבי לא מופעל כרגע במערכת. פנו למנהל המערכת.';
export const WRONG_CODE_HE = 'הקוד שגוי. הקלידו את הקוד שמופיע עכשיו באפליקציה ונסו שוב.';

/** what Supabase Auth answered → Hebrew (the English stays in the console, never on the screen) */
export function explainMfaError(e: { code?: string; message?: string } | null | undefined): string {
  const code = e?.code ?? '';
  const m = (e?.message ?? '').toLowerCase();
  if (/^mfa_totp_(enroll|verify)_not_enabled$/.test(code) || ((m.includes('mfa') || m.includes('totp')) && (m.includes('disabled') || m.includes('not enabled'))))
    return MFA_DISABLED_HE;
  if (code === 'mfa_verification_failed' || code === 'mfa_verification_rejected' || m.includes('invalid totp') || m.includes('invalid code'))
    return WRONG_CODE_HE;
  if (code === 'mfa_challenge_expired' || (m.includes('challenge') && m.includes('expired'))) return 'עבר יותר מדי זמן. הקלידו את הקוד החדש שמופיע באפליקציה.';
  if (code === 'too_many_enrolled_mfa_factors') return 'יש בחשבון יותר מדי ניסיונות הפעלה שלא הושלמו. רעננו את הדף ונסו שוב.';
  if (code === 'mfa_factor_not_found') return 'האימות הדו-שלבי לא נמצא בחשבון. רעננו את הדף ונסו שוב.';
  if (code === 'insufficient_aal' || m.includes('aal2')) return 'כדי לעשות את זה צריך קודם להקליד קוד מהאפליקציה.';
  if (code === 'over_request_rate_limit' || m.includes('rate limit') || m.includes('too many')) return 'יותר מדי ניסיונות. המתינו כדקה ונסו שוב.';
  if (code === 'session_not_found' || code === 'session_expired' || (m.includes('session') && (m.includes('missing') || m.includes('expired'))))
    return 'פג תוקף ההתחברות. התחברו מחדש.';
  if (m.includes('failed to fetch') || m.includes('network') || m.includes('load failed')) return 'אין חיבור לשרת. בדקו את החיבור לאינטרנט ונסו שוב.';
  if (typeof console !== 'undefined') console.error('mfa:', code || m);
  return 'משהו השתבש. נסו שוב בעוד רגע.';
}
