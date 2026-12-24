import type { NextConfig } from 'next';
import { withBotId } from 'botid/next/config';

/**
 * The storefront: one app for every business's store, chosen by the domain (src/proxy.ts). Every page is rendered on
 * request — a change of a price, a picture or stock shows at once — and reads the database only through sf_* (src/lib/data.ts).
 */
// 2.155.0: Vercel BotID is OFF unless the project sets BOTID=1 (a build on Vercel only) — the same switch as isBot()
const BOTID_ON = process.env.VERCEL === '1' && process.env.BOTID === '1';

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // metadata (title, canonical, verification) always in <head>, for every crawler — and a 404 keeps its status
  htmlLimitedBots: /.*/,
  // pg is for the local tests only (SF_DATA=pg); never bundled
  serverExternalPackages: ['pg'],
  // the browser tests run on *.test hosts (Chromium maps them to this machine)
  allowedDevOrigins: ['*.test'],
  // 2.155.0: '1' only with BOTID=1 in a build made on Vercel — the browser marks the form requests for BotID then only
  env: { NEXT_PUBLIC_BOTID: BOTID_ON ? '1' : '' },
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
      ],
    }];
  },
};

// 2.155.0: Vercel BotID — only when switched on (BOTID_ON): its script and requests are routed by the platform, and the
// wrapper adds the same routes for a deployment where they are not (src/proxy.ts leaves their address alone). Off = the
// config exactly as before.
export default BOTID_ON ? withBotId(config) : config;
