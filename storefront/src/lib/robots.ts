/**
 * robots.txt of a store's address (2.154.0 — out of the route, so it is tested). An open store invites the search engines
 * (Googlebot, Bing and the rest follow the "*" group) and names its sitemap; the AI crawlers and AI-training agents below get
 * their own group that closes the whole site — a crawler follows the group with its own name, never "*" as well. Anything that
 * is not open closes the door to everyone.
 */
export const AI_BOTS = [
  'GPTBot', 'CCBot', 'ClaudeBot', 'anthropic-ai', 'Google-Extended', 'Bytespider', 'Amazonbot',
  'meta-externalagent',
] as const;

export function robotsBody(open: boolean, origin: string): string {
  if (!open) return 'User-agent: *\nDisallow: /\n';
  return [
    'User-agent: *', 'Allow: /', 'Disallow: /search', 'Disallow: /cart', 'Disallow: /checkout', 'Disallow: /account', 'Disallow: /api/', '',
    ...AI_BOTS.flatMap((bot) => [`User-agent: ${bot}`, 'Disallow: /', '']),
    `Sitemap: ${origin}/sitemap.xml`, '',
  ].join('\n');
}
