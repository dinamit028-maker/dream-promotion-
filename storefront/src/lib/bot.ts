import { checkBotId } from 'botid/server';

/**
 * 2.155.0 — Vercel BotID on the public forms (no keys of any third party; the browser side is src/instrumentation-client.ts
 * with the paths of src/lib/botid-paths.ts).
 * OFF unless switched on: it runs only on Vercel (VERCEL=1, set by the platform) AND with the project's variable BOTID=1
 * (botidOn — the same switch as the build's NEXT_PUBLIC_BOTID in next.config). No variable = off: nothing is asked and
 * nothing is blocked — locally, in the tests and on Vercel. Turning it off = removing BOTID and redeploying.
 * A check that fails (no answer, OIDC off) or takes more than 2 seconds lets the request through ('[botid] check failed' /
 * '[botid] timeout', no details) — the address limits still hold.
 * true = a bot: the route answers the visible "reload the page" error (never a quiet success).
 */
type Check = () => Promise<{ isBot: boolean }>;
type Env = Record<string, string | undefined>;

export const botidOn = (env: Env = process.env) => env.VERCEL === '1' && env.BOTID === '1';
export const BOTID_TIMEOUT_MS = 2_000;

export async function isBot(deps: { check?: Check; env?: Env; timeoutMs?: number } = {}): Promise<boolean> {
  if (!botidOn(deps.env ?? process.env)) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'timeout'>((ok) => { timer = setTimeout(() => ok('timeout'), deps.timeoutMs ?? BOTID_TIMEOUT_MS); });
  try {
    const r = await Promise.race([(deps.check ?? (() => checkBotId()))(), late]);
    if (r === 'timeout') { console.error('[botid] timeout'); return false; }
    return r.isBot === true;
  } catch {
    console.error('[botid] check failed');
    return false;
  } finally {
    clearTimeout(timer);
  }
}
