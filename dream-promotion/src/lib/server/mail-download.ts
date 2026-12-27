/** 2.162.0 — a failed download of the mail invoices, for good or for now (mail-invoices.ts, mail-links.ts) */
import { BlockedUrlError } from './safe-fetch';

/** a download that failed: `passing` — worth another try later (5xx, 408/429, the network, the time); otherwise for good (4xx, too big, a blocked link) */
export class DownloadError extends Error {
  constructor(message: string, readonly passing: boolean) { super(message); this.name = 'DownloadError'; }
}
const PASSING_CODES = /^(ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|UND_ERR_[A-Z_]+)$/;
/**
 * Is a failed download worth another try (a 5xx, 408 / 429, the network, the time)? A 4xx, a file over the size cap or a link that
 * is not allowed — no: it will fail the same way. An error of an unknown kind is taken as for good (a step is not held up forever).
 */
export function downloadPassing(e: unknown): boolean {
  if (e instanceof DownloadError) return e.passing;
  const x = e as any;
  if (x instanceof BlockedUrlError) return /^(timeout|cannot resolve)/.test(String(x.message));
  if (x?.name === 'AbortError' || x?.name === 'TimeoutError') return true;
  const code = String(x?.code ?? x?.cause?.code ?? '');
  return PASSING_CODES.test(code) || (x?.name === 'TypeError' && /fetch failed|network/i.test(String(x?.message)));
}
