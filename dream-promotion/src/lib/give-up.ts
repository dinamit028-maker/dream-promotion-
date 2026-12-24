/**
 * 2.155.0 — a protected public submit (the booking page) never spins forever: after `ms` it gives up with 'slow' and the page
 * says "reload the page and try again". Raced, not only aborted: BotID's check runs before the request itself leaves.
 */
export const SUBMIT_TIMEOUT_MS = 15_000;
export const SLOW_TEXT_HE = 'זה לוקח יותר מדי זמן. רעננו את הדף ונסו שוב.';

export async function giveUpAfter<T>(work: (signal: AbortSignal) => Promise<T>, ms = SUBMIT_TIMEOUT_MS): Promise<T | 'slow'> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<'slow'>((ok) => { timer = setTimeout(() => { ctl.abort(); ok('slow'); }, ms); });
  try { return await Promise.race([work(ctl.signal), slow]); } finally { clearTimeout(timer); }
}
