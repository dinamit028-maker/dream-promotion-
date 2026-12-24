import { businessOpen } from '@/lib/server/business';
import { MINUTE, PUBLIC_LIMITS, sharedRateLimited } from '@/lib/server/rate-limit';
import { hashToken, isToken } from '@/lib/server/declarations';
import { adminDb } from '@/lib/server/admin';
import { formPage, linkGone, openRequest } from '@/lib/server/form101';
import { answerFromJson, checkFactor, factorRefusal, factorUnavailable } from '@/lib/server/link-factor';

export const runtime = 'nodejs';

/**
 * 2.157.0 — the employee's form 101 after the second factor: POST { answer } (the last 4 digits of the phone the link was sent
 * to — in the body, never the address). 'ok' from link_factor_check (the database marks the link opened and counts the opening)
 * → the prefilled form, as GET gave it before 9200. A wrong answer says how many tries are left; the 5th locks the link. Before
 * the migration — the form, as GET gives it.
 */
export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const limited = await sharedRateLimited(req, 'form101-read', PUBLIC_LIMITS.form101Read, MINUTE);
  if (limited) return limited;
  if (!isToken(token)) return linkGone('not_found');
  const { answer } = await answerFromJson(req);
  const got = await openRequest(hashToken(token), businessOpen);
  if ('error' in got) return got.error;
  const check = await checkFactor(adminDb(), 'f101', hashToken(token), answer);
  if ('error' in check) return factorUnavailable();
  if (check.legacy) return formPage(got.r, true);
  if (check.answer.result !== 'ok') return factorRefusal(check.answer.result === 'ask' ? { ...check.answer, result: 'bad_answer' } : check.answer);
  return formPage(got.r, false);
}
