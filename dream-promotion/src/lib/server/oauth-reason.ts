/**
 * 2.154.0: what an OAuth callback (TikTok, Meta) may put in ?reason= — a code from this list, never the provider's free text
 * (anyone can send a link to the callback with any error_description; the screen showed it as is). The screens show the
 * Hebrew sentence of the code (REASONS), and for anything else the sentence of 'failed'.
 */
export const OAUTH_REASONS = ['access_denied', 'user_denied', 'expired', 'denied', 'other_business', 'admin_only', 'no_pages', 'failed'] as const;
export type OAuthReason = (typeof OAUTH_REASONS)[number];

/** a provider's error code → one of ours; anything unknown is 'failed' */
export function oauthReason(code: string | null | undefined): OAuthReason {
  const c = String(code ?? '').trim().toLowerCase();
  return (OAUTH_REASONS as readonly string[]).includes(c) ? (c as OAuthReason) : 'failed';
}
