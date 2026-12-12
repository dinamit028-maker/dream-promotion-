import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { safeFetchPublic, type PublicFetchDeps, type PublicResponse } from '@/lib/server/safe-fetch';
import { API_BLOCKED } from '@/features/site-import/detect';
import { CAPS } from '@/features/site-import/types';

/**
 * Site import (2.127.0) — every request the importer makes to the source site goes through here, and from here only through
 * safeFetchPublic (SSRF rules, DNS pinning, body deadline). On top of it:
 *  - politeness: one request at a time per host, at least 400ms apart; 429 / 503 → RetryLater with the site's Retry-After (≤ 10 min)
 *  - caps: JSON 8MB / 20s, HTML 3MB, a picture 15MB / 30s (and it must really be a picture); per job 20,000 requests and 2GB
 *  - a JSON endpoint that answers anything but JSON is "הגישה ל-API חסומה באתר" (a firewall's page, a login page)
 *  - User-Agent "Mozilla/5.0 (compatible; DreamSiteImport/1.0; +<app origin>)" — the site's owner can see who asked
 * SITE_IMPORT_FIXTURES=<dir> (tests only, never on Vercel): answers come from synthetic files (<dir>/<first label of the host>/
 * routes.json), pictures are drawn on the spot — no network at all.
 */
export class RetryLater extends Error { constructor(public seconds: number, message: string) { super(message); } }
export class FetchProblem extends Error { constructor(public status: number | null, message: string) { super(message); } }
export class CapReached extends Error {}

export interface FetchBudget { requests: number; bytes: number }
export interface Got { status: number; contentType: string; bytes: Uint8Array; url: string }

const lastAt = new Map<string, number>();
const queue = new Map<string, Promise<unknown>>();
export const GAP_MS = 400;
/** for tests */
export function resetPoliteness() { lastAt.clear(); queue.clear(); }

export const userAgent = (appOrigin: string) => `Mozilla/5.0 (compatible; DreamSiteImport/1.0; +${appOrigin || 'https://dream'})`;

/** the fixtures' folder — only when set, never on Vercel and never in a production build */
export function fixturesDir(): string | null {
  const d = process.env.SITE_IMPORT_FIXTURES;
  if (!d || process.env.VERCEL || process.env.NODE_ENV === 'production') return null;
  return path.resolve(d);
}

/** the seconds of a Retry-After (a number or an HTTP date), between 5 seconds and 10 minutes */
export function retryAfterSeconds(v: string | null, now = Date.now()): number {
  if (!v) return 60;
  const n = Number(v);
  const s = Number.isFinite(n) ? n : (Date.parse(v) - now) / 1000;
  return Math.min(600, Math.max(5, Math.ceil(Number.isFinite(s) ? s : 60)));
}

/** what a picture really is (JPEG, PNG, WebP, GIF), from its first bytes */
export function sniffImport(b: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return 'image/png';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 && (b[4] === 0x37 || b[4] === 0x39) && b[5] === 0x61) return 'image/gif';
  return null;
}

async function fromFixtures(dir: string, url: string): Promise<PublicResponse> {
  const u = new URL(url);
  // the same first rule as safeFetchPublic, so a test sees what production would
  if (u.protocol !== 'https:') throw new Error('only https is allowed');
  const key = `${u.pathname}${u.search}`;
  const site = path.join(dir, u.hostname.split('.')[0]);
  const routesFile = path.join(site, 'routes.json');
  const routes: Record<string, unknown> = existsSync(routesFile) ? JSON.parse(readFileSync(routesFile, 'utf8')) : {};
  const v = routes[key];
  const reply = (status: number, type: string, body: string | Uint8Array) =>
    ({ status, url, headers: new Headers({ 'content-type': type }), bytes: typeof body === 'string' ? new TextEncoder().encode(body) : body });
  if (typeof v === 'number') return reply(v, 'text/html', '<html>not found</html>');
  if (typeof v === 'string' && /^[[{]/.test(v)) return reply(200, 'application/json; charset=UTF-8', v);
  if (typeof v === 'string') {
    const file = path.join(site, path.basename(v));
    return reply(200, v.endsWith('.json') ? 'application/json; charset=UTF-8' : 'text/html; charset=UTF-8', readFileSync(file));
  }
  if (/\.(jpe?g|png|webp|gif)$/i.test(u.pathname)) {
    const sharp = (await import('sharp')).default;
    let h = 0; for (const ch of u.pathname) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const png = await sharp({ create: { width: 1200, height: 900, channels: 3, background: { r: h & 255, g: (h >> 8) & 255, b: (h >> 16) & 255 } } }).png().toBuffer();
    return reply(200, 'image/png', new Uint8Array(png));
  }
  return reply(404, 'text/html', '<html>not found</html>');
}

export class SiteFetcher {
  private sleep: (ms: number) => Promise<void>;
  private gap: number;
  constructor(private o: { appOrigin: string; budget: FetchBudget; deps?: PublicFetchDeps; sleep?: (ms: number) => Promise<void>; gapMs?: number }) {
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.gap = o.gapMs ?? (fixturesDir() ? 0 : GAP_MS);
  }
  get budget() { return this.o.budget; }

  /** one request, in the host's line, after the gap */
  async get(url: string, kind: 'json' | 'html' | 'image'): Promise<Got> {
    if (this.o.budget.requests >= CAPS.requests) throw new CapReached(`הגענו למגבלה של ${CAPS.requests} בקשות לייבוא אחד`);
    if (this.o.budget.bytes >= CAPS.bytes) throw new CapReached('הגענו למגבלת הנפח של ייבוא אחד (2GB)');
    let host = '';
    try { host = new URL(url).hostname; } catch { throw new FetchProblem(null, 'כתובת לא תקינה'); }
    const prev = queue.get(host) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(async () => {
      const wait = (lastAt.get(host) ?? 0) + this.gap - Date.now();
      if (wait > 0) await this.sleep(wait);
      try { return await this.once(url, kind); } finally { lastAt.set(host, Date.now()); }
    });
    queue.set(host, run);
    return run;
  }

  private async once(url: string, kind: 'json' | 'html' | 'image'): Promise<Got> {
    const caps = kind === 'json' ? { maxBytes: CAPS.jsonBytes, timeoutMs: CAPS.jsonMs } : kind === 'html' ? { maxBytes: CAPS.htmlBytes, timeoutMs: CAPS.htmlMs }
      : { maxBytes: CAPS.imageBytes, timeoutMs: CAPS.imageMs };
    const accept = kind === 'json' ? 'application/json' : kind === 'html' ? 'text/html,application/xhtml+xml' : 'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5';
    this.o.budget.requests++;
    const dir = fixturesDir();
    let r: PublicResponse;
    try {
      r = dir ? await fromFixtures(dir, url) : await safeFetchPublic(url, { ...caps, accept, headers: { 'user-agent': userAgent(this.o.appOrigin), 'accept-language': 'he,en;q=0.8' } }, this.o.deps);
    } catch (e: any) {
      throw new FetchProblem(null, e?.message === 'timeout' ? 'האתר לא ענה בזמן' : `לא ניתן לקרוא את הכתובת (${String(e?.message ?? e).slice(0, 120)})`);
    }
    this.o.budget.bytes += r.bytes.byteLength;
    if (r.status === 429 || r.status === 503) {
      const s = retryAfterSeconds(r.headers.get('retry-after'));
      throw new RetryLater(s, `האתר ביקש להאט (${r.status}) — ממשיכים בעוד ${s} שניות`);
    }
    return { status: r.status, contentType: r.headers.get('content-type') ?? '', bytes: r.bytes, url: r.url };
  }

  /** JSON of a public endpoint: 200 + JSON → the body; 401 / 403 / 404 → { status, body: null } (the caller decides); else a problem */
  async json(url: string): Promise<{ status: number; body: unknown }> {
    const g = await this.get(url, 'json');
    if ([401, 403, 404, 410].includes(g.status)) return { status: g.status, body: null };
    if (g.status !== 200) throw new FetchProblem(g.status, `האתר החזיר שגיאה ${g.status}`);
    if (!/application\/(?:[\w.+-]+\+)?json/i.test(g.contentType)) throw new FetchProblem(g.status, API_BLOCKED);
    try { return { status: 200, body: JSON.parse(new TextDecoder().decode(g.bytes)) }; } catch { throw new FetchProblem(g.status, API_BLOCKED); }
  }
  async html(url: string): Promise<{ status: number; text: string }> {
    const g = await this.get(url, 'html');
    return { status: g.status, text: g.status === 200 ? new TextDecoder().decode(g.bytes) : '' };
  }
  async image(url: string): Promise<{ bytes: Uint8Array; type: string }> {
    const g = await this.get(url, 'image');
    if (g.status !== 200) throw new FetchProblem(g.status, `התמונה לא נמצאה (${g.status})`);
    const type = sniffImport(g.bytes);
    if (!type) throw new FetchProblem(200, 'הקובץ אינו תמונה (JPEG, PNG, WebP או GIF)');
    return { bytes: g.bytes, type };
  }
}
