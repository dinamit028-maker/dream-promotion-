/**
 * The storefront tells the dashboard's server that an order was paid, so the sale, the document, the owner's alert and the
 * customer's email happen now (Dream Commerce stage 4). Env: DASHBOARD_URL and COMMERCE_SECRET (the same value in both
 * Vercel projects). Never waited on by the shopper, never fatal: the dashboard's cron finishes whatever this missed.
 */
export async function notifyPaid(orderId: string): Promise<boolean> {
  const base = (process.env.DASHBOARD_URL ?? '').replace(/\/+$/, '');
  const secret = process.env.COMMERCE_SECRET ?? '';
  if (!/^https?:\/\//.test(base) || secret.length < 16) return false;
  try {
    const r = await fetch(`${base}/api/commerce/finalize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-commerce-secret': secret },
      body: JSON.stringify({ orderId }), cache: 'no-store', signal: AbortSignal.timeout(25_000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * A payment link was paid for real (migration 4300): the dashboard's server issues its receipt now (or keeps it for the owner's
 * approval). Never waited on by the customer, never fatal: the dashboard's cron issues whatever this missed.
 */
export async function notifyPaylinkPaid(requestId: string): Promise<boolean> {
  const base = (process.env.DASHBOARD_URL ?? '').replace(/\/+$/, '');
  const secret = process.env.COMMERCE_SECRET ?? '';
  if (!/^https?:\/\//.test(base) || secret.length < 16) return false;
  try {
    const r = await fetch(`${base}/api/finance/paylinks/finalize`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-commerce-secret': secret },
      body: JSON.stringify({ requestId }), cache: 'no-store', signal: AbortSignal.timeout(25_000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/**
 * A request of the site was recorded in the leads (2.102): the dashboard's server routes it now — the department, the person
 * responsible and the WhatsApp message to them. Never waited on by the shopper, never fatal: the dashboard's cron routes
 * whatever this missed.
 */
export async function notifyLead(requestId: string): Promise<boolean> {
  const base = (process.env.DASHBOARD_URL ?? '').replace(/\/+$/, '');
  const secret = process.env.COMMERCE_SECRET ?? '';
  if (!/^https?:\/\//.test(base) || secret.length < 16) return false;
  try {
    const r = await fetch(`${base}/api/leads/site`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-commerce-secret': secret },
      body: JSON.stringify({ requestId }), cache: 'no-store', signal: AbortSignal.timeout(25_000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** the document's PDF, from the dashboard, by its share token — served on the business's own domain (2.119: recorded there as a delivery of channel 'storefront') */
// 2.135: the words when the document waits for its allocation number — the dictionaries' (orders.docAwaitingFile)
// 2.119: 'awaiting' — the document waits for its allocation number from the Tax Authority (the dashboard answers 409
// awaiting_allocation and nothing of the document); it reaches the customer once the business recorded the number
export async function documentPdf(docToken: string): Promise<Response | 'awaiting' | null> {
  const base = (process.env.DASHBOARD_URL ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(base) || !/^[0-9a-f]{32,128}$/.test(docToken)) return null;
  // 2.154.0: the dashboard counts ?via=storefront only with the shared secret (else it is the plain PDF channel)
  const secret = process.env.COMMERCE_SECRET ?? '';
  try {
    const r = await fetch(`${base}/api/doc/${docToken}/pdf?via=storefront`, {
      cache: 'no-store', signal: AbortSignal.timeout(20_000), ...(secret.length >= 16 ? { headers: { 'x-commerce-secret': secret } } : {}),
    });
    if (r.status === 409) { const j = await r.json().catch(() => ({})); return j?.code === 'awaiting_allocation' ? 'awaiting' : null; }
    return r.ok ? r : null;
  } catch {
    return null;
  }
}

/**
 * 2.145: a shopper asked for a code to "החשבון שלי" — the dashboard's server emails it now (Resend, the store's sender). It
 * checks the code against the hash the database keeps for this request, so this call cannot send any other text. Waited on (the
 * shopper is waiting for the email), but never fatal: false = not sent, and the page says to try again.
 */
export async function sendAccountCode(requestId: string, code: string): Promise<boolean> {
  const base = (process.env.DASHBOARD_URL ?? '').replace(/\/+$/, '');
  const secret = process.env.COMMERCE_SECRET ?? '';
  if (!/^https?:\/\//.test(base) || secret.length < 16) return false;
  try {
    const r = await fetch(`${base}/api/store/account-code`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-commerce-secret': secret },
      body: JSON.stringify({ requestId, code }), cache: 'no-store', signal: AbortSignal.timeout(20_000),
    });
    return r.ok;
  } catch {
    return false;
  }
}
