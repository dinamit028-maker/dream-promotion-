import { readFileSync } from 'node:fs';
import { withBotId } from 'botid/next/config';
/** @type {import('next').NextConfig} */
const BUILD_ID = process.env.VERCEL_GIT_COMMIT_SHA || String(Date.now());
const APP_VERSION = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;
const BUILD_DATE = new Date().toISOString().slice(0, 10);
// 2.155.0: Vercel BotID is OFF unless the project sets BOTID=1 (a build on Vercel only) — the same switch as isBot()
const BOTID_ON = process.env.VERCEL === '1' && process.env.BOTID === '1';

/**
 * 2.154.0 — security headers on every page and API answer. Next applies every block whose source matches, and when two
 * blocks set the same key the LATER one wins — so this global block is first, and the stricter blocks of /pay, /h, /hc
 * (DENY, their own CSP, no-referrer) come after it and override it there.
 *  - frame-ancestors 'self' / SAMEORIGIN: no other site may frame the dashboard (clickjacking). The dashboard itself frames
 *    the storefront (StoreVisual) — that is the storefront's own CSP, not this one. Nothing frames the dashboard.
 *  - Permissions-Policy: the clock's QR scanner and the barcode scan (camera), the voice button (microphone), the clock's
 *    location (geolocation) — this site only; no Payment Request (the /pay link redirects to the provider's page).
 *  - HSTS without includeSubDomains: other hosts under the same domain are not ours to force.
 */
const SECURITY_HEADERS = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=(self), payment=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000' },
];

const nextConfig = {
  reactStrictMode: true,
  // no "X-Powered-By: Next.js" (2.154.0)
  poweredByHeader: false,
  // Next 15's dev badge sits over the bottom bar's corner button ("תפריט") on a phone — and the e2e taps it
  devIndicators: false,
  // next/image is not used: no remote image optimizer (an open remotePatterns '**' let anyone use the server as an image proxy)
  images: { unoptimized: true },
  // the final-reel renderer runs the ffmpeg binary and burns captions with the bundled Hebrew font
  // (Next 15: both options left `experimental`)
  serverExternalPackages: ['ffmpeg-static'],
  outputFileTracingIncludes: {
    '/api/reel/render': ['./node_modules/ffmpeg-static/ffmpeg', './assets/fonts/**'],
    // the signed PDF of a document is drawn with the bundled Hebrew font (static Rubik, OFL)
    '/api/doc/[token]/pdf': ['./assets/fonts/Rubik-Regular.ttf', './assets/fonts/Rubik-Bold.ttf'],
    // the signed health declaration (client file) — the same font
    '/api/h/[token]': ['./assets/fonts/Rubik-Regular.ttf', './assets/fonts/Rubik-Bold.ttf'],
  },
  // the client compares this with /api/version and reloads itself after every deploy
  // NEXT_PUBLIC_VERCEL_ENV (2.154.0): the settings screen hides the access-code field in production, where the server ignores it
  // NEXT_PUBLIC_BOTID (2.155.0): '1' only with BOTID=1 in a build made on Vercel — the browser marks the booking requests then only
  env: { NEXT_PUBLIC_BUILD_ID: BUILD_ID, NEXT_PUBLIC_APP_VERSION: APP_VERSION, NEXT_PUBLIC_BUILD_DATE: BUILD_DATE, NEXT_PUBLIC_VERCEL_ENV: process.env.VERCEL_ENV ?? '',
    NEXT_PUBLIC_BOTID: BOTID_ON ? '1' : '' },
  async headers() {
    return [
      {
        // pages and API: never served from browser cache, so a new deploy shows up immediately.
        // hashed files under /_next/static stay cached — they change name on every build.
        source: '/((?!_next/static|_next/image|favicon.ico).*)',
        headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }],
      },
      { source: '/:path*', headers: SECURITY_HEADERS },
      {
        // 2.154.0: the public link pages — a shared document / quote (/d, /q), form 101 (/f), an invite (/join), the
        // employee's clock (/clock, /c): never indexed, and their address (a token) never leaves in a Referer
        source: '/:dir(d|q|f|join|clock|c)/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
      {
        // the public booking page (/book/<slug>) is the business's own page, shared and maybe found in search: indexed as
        // before, only its address never leaves in a Referer
        source: '/book/:path*',
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
      },
      {
        // the answers of the public document / quote links (2.154.0)
        source: '/api/:dir(doc|quote)/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex' }],
      },
      {
        // a customer's payment link (/pay/<ref>, 2.88): never indexed, never framed, and its address never leaves in a Referer
        source: '/pay/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          // 2.154.0: browsers follow frame-ancestors over X-Frame-Options — without this the global 'self' would apply here
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
        ],
      },
      {
        // a customer's health declaration (/h/<token>): never indexed, never framed, no script, style or connection
        // from anywhere but this site (Next's own inline scripts need 'unsafe-inline'; development also needs eval)
        source: '/:dir(h|hc)/:path*',   // 2.147: also the customer's copy (/hc/<token>)
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: [
            "default-src 'self'", `script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === 'production' ? '' : " 'unsafe-eval'"}`,
            "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'",
            "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
          ].join('; ') },
        ],
      },
    ];
  },
};
// 2.155.0: Vercel BotID — only when switched on (BOTID_ON): its script and requests are routed by the platform, and the
// wrapper adds the same routes (unframed) for a deployment where they are not. Off = the config exactly as before.
export default BOTID_ON ? withBotId(nextConfig) : nextConfig;
