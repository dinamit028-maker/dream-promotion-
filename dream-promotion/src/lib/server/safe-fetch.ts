import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/**
 * The only way the server downloads a file from a URL it was handed (render inputs, archive,
 * TikTok upload). A plain fetch(url) would let anyone make the server call its own network,
 * localhost or the cloud metadata service (SSRF). Here:
 *  - https only (data: URLs are handled by callers, never fetched)
 *  - the host must be on the allowlist: this project's Supabase storage, fal.ai's CDN,
 *    plus anything in ASSET_HOSTS (comma separated, "*.example.com" for subdomains)
 *  - every address the host resolves to must be public (no loopback, private, link-local,
 *    carrier-grade NAT, multicast or metadata ranges — IPv4 and IPv6)
 *  - redirects are followed by hand, and every hop is checked again
 *  - the body is capped (maxBytes)
 */

// fal's CDN, and Alibaba Model Studio's result storage (video_url of a finished Wan task)
// + the free-music sources Openverse indexes (Jamendo, Freesound, Wikimedia)
const BUILT_IN = ['*.fal.media', 'fal.media', '*.fal.ai', '*.oss-accelerate.aliyuncs.com', '*.aliyuncs.com',
  '*.jamendo.com', 'cdn.freesound.org', 'freesound.org', 'upload.wikimedia.org',
  // Instagram / Facebook media CDNs (stories, posts and reels the importer copies)
  '*.cdninstagram.com', '*.fbcdn.net',
  // Higgsfield outputs (if their files come from another CDN, add it to ASSET_HOSTS)
  '*.higgsfield.ai'];

function allowedHosts(): string[] {
  const list = [...BUILT_IN];
  try {
    const sb = process.env.NEXT_PUBLIC_SUPABASE_URL;
    if (sb) list.push(new URL(sb).hostname);
  } catch { /* no supabase url */ }
  for (const h of (process.env.ASSET_HOSTS || '').split(',')) if (h.trim()) list.push(h.trim().toLowerCase());
  return list;
}

export function hostAllowed(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return allowedHosts().some((rule) => (rule.startsWith('*.') ? h.endsWith(rule.slice(1)) && h.length > rule.length - 1 : h === rule));
}

function privateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 // this-network, private, loopback, multicast/reserved
    || (a === 100 && b >= 64 && b <= 127)             // carrier-grade NAT
    || (a === 169 && b === 254)                       // link-local + cloud metadata (169.254.169.254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0)                         // 192.0.0.0/24, 192.0.2.0/24
    || (a === 198 && (b === 18 || b === 19));         // benchmarking
}
function privateV6(ip: string): boolean {
  const x = ip.toLowerCase();
  if (x === '::' || x === '::1') return true;
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return privateV4(mapped[1]);
  return /^(fc|fd)/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('ff') || x.startsWith('64:ff9b:');
}
export function ipIsPrivate(ip: string): boolean {
  const v = isIP(ip);
  return v === 4 ? privateV4(ip) : v === 6 ? privateV6(ip) : true;
}

export class BlockedUrlError extends Error {
  code = 'blocked_url';
}

async function assertSafe(raw: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new BlockedUrlError('invalid url'); }
  if (u.protocol !== 'https:') throw new BlockedUrlError('only https is allowed');
  if (u.username || u.password) throw new BlockedUrlError('credentials in url');
  if (u.port && u.port !== '443') throw new BlockedUrlError('non-standard port');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) throw new BlockedUrlError('ip addresses are not allowed');
  if (!hostAllowed(host)) throw new BlockedUrlError(`host not allowed: ${host}`);
  const addrs = await lookup(host, { all: true }).catch(() => []);
  if (!addrs.length) throw new BlockedUrlError(`cannot resolve ${host}`);
  if (addrs.some((a) => ipIsPrivate(a.address))) throw new BlockedUrlError(`${host} resolves to a private address`);
  return u;
}

/** Is this URL one the server may fetch? (quick check for request validation, no network) */
export function urlLooksAllowed(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && !isIP(u.hostname.replace(/^\[|\]$/g, '')) && hostAllowed(u.hostname);
  } catch { return false; }
}

/**
 * fetch() for untrusted URLs. Returns the final response (after at most 3 checked redirects),
 * with its body wrapped so reading more than maxBytes fails.
 */
export async function safeFetch(raw: string, opts: { maxBytes?: number; timeoutMs?: number } = {}): Promise<Response> {
  const maxBytes = opts.maxBytes ?? 300 * 1024 * 1024;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 120_000);
  try {
    let url = raw;
    for (let hop = 0; hop < 4; hop++) {
      const u = await assertSafe(url);
      const res = await fetch(u, { redirect: 'manual', signal: ctrl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) throw new BlockedUrlError('redirect without location');
        url = new URL(loc, u).toString();
        continue;
      }
      const len = Number(res.headers.get('content-length') || 0);
      if (len > maxBytes) throw new BlockedUrlError(`file too large (${Math.round(len / 1e6)} MB)`);
      if (!res.body) return res;
      let seen = 0;
      const capped = res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, c) {
          seen += chunk.byteLength;
          if (seen > maxBytes) { c.error(new BlockedUrlError('file too large')); return; }
          c.enqueue(chunk);
        },
      }));
      clearTimeout(timer);
      return new Response(capped, { status: res.status, headers: res.headers });
    }
    throw new BlockedUrlError('too many redirects');
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

// ---- 2.127.0: any public site (the site import) ----------------------------------------------------------------------------
/**
 * safeFetchPublic — for the site import, which reads a site the platform owner names (not on the allowlist above). The same
 * rules as safeFetch, minus the allowlist, plus:
 *  - DNS pinning: the host is resolved once, every address checked, and the connection made only to those addresses (an undici
 *    Agent whose connect.lookup answers with them) — a second, different answer of the DNS (rebinding) is never used
 *  - the deadline covers the body too (a server that sends the headers and then drips the body is cut at timeoutMs)
 *  - the whole body is read here, capped at maxBytes, and handed back as bytes
 * Never for a URL of our own systems; never with credentials (no cookies, no auth headers from the caller).
 */
export interface PublicResponse { status: number; url: string; headers: Headers; bytes: Uint8Array }
type LookupAll = (host: string) => Promise<{ address: string; family: number }[]>;
type Requester = (url: URL, init: { headers: Record<string, string>; signal: AbortSignal; pinned: { address: string; family: number }[] }) => Promise<Response>;
export interface PublicFetchDeps { lookup?: LookupAll; request?: Requester }

/** an address the site import may connect to: public, also when written as an IPv4-mapped IPv6 in hex (::ffff:7f00:1) */
/** the 8 groups of an IPv6 address (a dotted IPv4 tail becomes two groups); null when it is not one */
function ipv6Groups(x: string): number[] | null {
  if (isIP(x) !== 6) return null;
  let s = x.replace(/%.*$/, '');
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number);
    s = s.slice(0, dotted.index) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
  const fill = tail === null ? [] : Array(8 - h.length - t.length).fill('0');
  const all = [...h, ...fill, ...t].map((g) => parseInt(g || '0', 16));
  return all.length === 8 && all.every((n) => n >= 0 && n <= 0xffff) ? all : null;
}

const v4of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** true only for an address a public site can live on. IPv6 forms that carry an IPv4 inside (mapped, compatible,
 *  SIIT, NAT64, 6to4) are judged by that IPv4; link-local and the old site-local ranges are private. */
export function publicAddress(ip: string): boolean {
  const x = ip.toLowerCase();
  const g = ipv6Groups(x);
  if (g) {
    if (g[0] >= 0xfe80 && g[0] <= 0xfeff) return false; // fe80::/10 link-local, fec0::/10 site-local
    const zero = (from: number, to: number) => g.slice(from, to).every((n) => n === 0);
    if (zero(0, 5) && (g[5] === 0 || g[5] === 0xffff)) return !ipIsPrivate(v4of(g[6], g[7])) && !(g[5] === 0 && g[6] === 0); // ::a.b.c.d, ::ffff:a.b.c.d, ::, ::1
    if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return !ipIsPrivate(v4of(g[6], g[7])); // ::ffff:0:a.b.c.d (SIIT)
    if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return !ipIsPrivate(v4of(g[6], g[7])); // 64:ff9b::/96 NAT64
    if (g[0] === 0x2002) return !ipIsPrivate(v4of(g[1], g[2])); // 2002::/16 6to4
  }
  return !ipIsPrivate(x);
}

/** the lookup the connection uses: the addresses checked before, for that host only */
export function pinnedLookup(host: string, addrs: { address: string; family: number }[]) {
  return (hostname: string, options: any, cb?: any) => {
    const callback = typeof options === 'function' ? options : cb;
    const opts = typeof options === 'object' && options ? options : {};
    if (hostname.toLowerCase().replace(/\.$/, '') !== host || !addrs.length) {
      callback(Object.assign(new Error(`not the pinned host: ${hostname}`), { code: 'ENOTFOUND' }));
      return;
    }
    const fam = Number(opts.family) || 0;
    const list = fam ? addrs.filter((a) => a.family === fam) : addrs;
    if (!list.length) { callback(Object.assign(new Error('no pinned address of that family'), { code: 'ENOTFOUND' })); return; }
    if (opts.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  };
}

const defaultLookup: LookupAll = (host) => lookup(host, { all: true, verbatim: true });
/**
 * The body is handed back as a stream (never read whole here): safeFetchPublic's capped reader counts the bytes as they come
 * and cancels past maxBytes. undici decompresses gzip / br on the fly, so a small compressed answer could be a huge body —
 * "accept-encoding: identity" asks for none, and the cap counts the decoded bytes anyway. The agent closes when the body ends,
 * fails or is cancelled.
 */
const defaultRequest: Requester = async (url, init) => {
  const { Agent, fetch: uFetch } = await import('undici');
  const agent = new Agent({ connect: { lookup: pinnedLookup(url.hostname.replace(/^\[|\]$/g, '').toLowerCase(), init.pinned) as any }, keepAliveTimeout: 1000, connections: 1 });
  const close = () => { agent.close().catch(() => {}); };
  try {
    const res = await uFetch(url, { headers: { ...init.headers, 'accept-encoding': 'identity' }, redirect: 'manual', signal: init.signal, dispatcher: agent });
    const headers = res.headers as unknown as HeadersInit;
    if (res.status === 204 || res.status === 304 || !res.body) {
      await res.body?.cancel().catch(() => {});
      close();
      return new Response(null, { status: res.status, headers });
    }
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(c) {
        try {
          const { done, value } = await reader.read();
          if (done) { c.close(); close(); } else c.enqueue(value);
        } catch (e) { c.error(e); close(); }
      },
      async cancel(reason) { await reader.cancel(reason).catch(() => {}); close(); },
    });
    return new Response(body, { status: res.status, headers });
  } catch (e) { close(); throw e; }
};
/** the real requester, for a test against a local server (tests/site-import-review.test.ts) */
export const undiciRequest = defaultRequest;

async function assertPublic(raw: string, lookupAll: LookupAll): Promise<{ u: URL; pinned: { address: string; family: number }[] }> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new BlockedUrlError('invalid url'); }
  if (u.protocol !== 'https:') throw new BlockedUrlError('only https is allowed');
  if (u.username || u.password) throw new BlockedUrlError('credentials in url');
  if (u.port && u.port !== '443') throw new BlockedUrlError('non-standard port');
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, '');
  if (isIP(host)) throw new BlockedUrlError('ip addresses are not allowed');
  if (!host.includes('.') || /(^|\.)(localhost|local|localdomain|internal)$/.test(host)) throw new BlockedUrlError(`internal host: ${host}`);
  const addrs = await lookupAll(host).catch(() => []);
  if (!addrs.length) throw new BlockedUrlError(`cannot resolve ${host}`);
  if (addrs.some((a) => !publicAddress(a.address))) throw new BlockedUrlError(`${host} resolves to a private address`);
  return { u, pinned: addrs };
}

/** a hop refused by the caller's own list of hosts (safeFetchPublic's `hostAllowed`) — `host` is the hop's */
export class HostNotAllowedError extends BlockedUrlError {
  constructor(readonly host: string) { super(`host off the list: ${host}`); this.name = 'HostNotAllowedError'; }
}
/**
 * `hostAllowed` (2.163.0, optional): the caller's own list — every hop (the first and each redirect) must pass it, before it is
 * looked up or fetched (HostNotAllowedError); without it, as before.
 */
export async function safeFetchPublic(raw: string, opts: { maxBytes: number; timeoutMs: number; headers?: Record<string, string>; accept?: string;
  hostAllowed?: (host: string) => boolean },
  deps: PublicFetchDeps = {}): Promise<PublicResponse> {
  const lookupAll = deps.lookup ?? defaultLookup, request = deps.request ?? defaultRequest;
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, opts.timeoutMs);
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.headers ?? {})) if (!/^(cookie|authorization|proxy-authorization)$/i.test(k)) headers[k] = v;
  if (opts.accept) headers.accept = opts.accept;
  try {
    let url = raw;
    for (let hop = 0; hop < 4; hop++) {
      if (opts.hostAllowed) {
        let host = '';
        let proto = '';
        try { const x = new URL(url); proto = x.protocol; host = x.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.$/, ''); } catch { throw new BlockedUrlError('invalid url'); }
        // a hop to http is "not https" before it is "off the list" (the caller tells them apart)
        if (proto !== 'https:') throw new BlockedUrlError('only https is allowed');
        if (!opts.hostAllowed(host)) throw new HostNotAllowedError(host);
      }
      const { u, pinned } = await assertPublic(url, lookupAll);
      const res = await request(u, { headers, signal: ctrl.signal, pinned });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        const loc = res.headers.get('location');
        await res.body?.cancel().catch(() => {});
        if (!loc) throw new BlockedUrlError('redirect without location');
        if (hop === 3) throw new BlockedUrlError('too many redirects');
        url = new URL(loc, u).toString();
        continue;
      }
      const len = Number(res.headers.get('content-length') || 0);
      if (len > opts.maxBytes) { await res.body?.cancel().catch(() => {}); throw new BlockedUrlError(`file too large (${Math.round(len / 1e6)} MB)`); }
      const chunks: Uint8Array[] = []; let seen = 0;
      if (res.body) {
        const reader = res.body.getReader();
        const aborted = new Promise<never>((_, rej) => ctrl.signal.addEventListener('abort', () => rej(new BlockedUrlError('timeout')), { once: true }));
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), aborted]);
          if (done) break;
          seen += value.byteLength;
          if (seen > opts.maxBytes) { await reader.cancel().catch(() => {}); throw new BlockedUrlError('file too large'); }
          chunks.push(value);
        }
      }
      const bytes = new Uint8Array(seen);
      let at = 0;
      for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
      return { status: res.status, url: u.toString(), headers: res.headers, bytes };
    }
    throw new BlockedUrlError('too many redirects');
  } catch (e) {
    if (timedOut) throw new BlockedUrlError('timeout');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
