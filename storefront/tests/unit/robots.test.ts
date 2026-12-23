/** 2.154.0: robots.txt — search engines as before, the AI crawlers closed out of an open store; a closed store closed to all */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_BOTS, robotsBody } from '../../src/lib/robots';

/** the rules of the group a crawler follows: the group with its own name, else "*" (as the robots.txt standard says) */
function groupFor(body: string, agent: string): string[] {
  const groups: { agents: string[]; rules: string[] }[] = [];
  let cur: { agents: string[]; rules: string[] } | null = null;
  for (const line of body.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [k, ...rest] = line.split(':'); const v = rest.join(':').trim();
    if (k.toLowerCase() === 'user-agent') { if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); } cur.agents.push(v.toLowerCase()); }
    else if (cur && /^(allow|disallow)$/i.test(k)) cur.rules.push(`${k}: ${v}`);
  }
  const own = groups.find((g) => g.agents.includes(agent.toLowerCase()));
  return (own ?? groups.find((g) => g.agents.includes('*')))?.rules ?? [];
}

test('an open store: Googlebot and the others crawl as before, with the sitemap', () => {
  const body = robotsBody(true, 'https://shop.example.com');
  for (const bot of ['Googlebot', 'Bingbot', 'DuckDuckBot']) {
    const rules = groupFor(body, bot);
    assert.ok(rules.includes('Allow: /'), bot);
    assert.ok(!rules.includes('Disallow: /'), `${bot} is not closed out`);
    assert.ok(rules.includes('Disallow: /checkout'));
  }
  assert.match(body, /^Sitemap: https:\/\/shop\.example\.com\/sitemap\.xml$/m);
});

test('an open store: every AI crawler has its own group that closes the whole site', () => {
  const body = robotsBody(true, 'https://shop.example.com');
  for (const bot of ['GPTBot', 'CCBot', 'ClaudeBot', 'anthropic-ai', 'Google-Extended', 'Bytespider', 'Amazonbot', 'meta-externalagent']) {
    assert.ok((AI_BOTS as readonly string[]).includes(bot), bot);
    assert.deepEqual(groupFor(body, bot), ['Disallow: /'], bot);
  }
});

test('a store that is not open: closed to everyone, no sitemap', () => {
  const body = robotsBody(false, 'https://shop.example.com');
  assert.equal(body, 'User-agent: *\nDisallow: /\n');
  assert.deepEqual(groupFor(body, 'Googlebot'), ['Disallow: /']);
  assert.deepEqual(groupFor(body, 'GPTBot'), ['Disallow: /']);
});
