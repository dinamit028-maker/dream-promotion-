/**
 * 2.141.3 (qa) — Offer.shippingDetails in a product page's JSON-LD, against the REAL database (sf_store_shipping, migration 8400).
 * It reads the database that `npm run test:e2e` leaves behind (sf_e2e) — missing → this fails, run `npm run test:e2e` first
 * (it needs the build too: `npm run build`). It starts its own `next start` on port 3243 and puts back what it changed.
 * Run: npx tsx tests/e2e/shipping-jsonld.e2e.ts
 */
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';

const ROOT = path.resolve(__dirname, '../..');
const PORT = Number(process.env.SF_SHIP_PORT ?? 3243);
const DB = process.env.SF_E2E_DB ?? 'sf_e2e';
const FOLLOWME = 'aaaaaaaa-0000-4000-8000-0000000000a1';
const BIZ = 'aaaaaaaa-0000-4000-8000-00000000000a';
const SHOES = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const ITEM = 'aaaaaaaa-0000-4000-8000-0000000001b8';

function psql(sql: string): string {
  const args = ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-At', '-d', DB];
  const r = process.getuid?.() === 0 ? spawnSync('su', ['postgres', '-c', `psql ${args.join(' ')}`], { input: sql, encoding: 'utf8' }) : spawnSync('psql', args, { input: sql, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`psql failed (is the ${DB} database there? run npm run test:e2e first): ${r.stderr}`);
  return r.stdout.trim();
}
function get(host: string, p: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: PORT, path: p, headers: { host: `${host}:${PORT}` } }, (res) => {
      let body = ''; res.setEncoding('utf8'); res.on('data', (c) => { body += c; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    }).on('error', reject);
  });
}
const products = (html: string) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flatMap((j) => (j['@graph'] ?? [j])).filter((j: any) => j['@type'] === 'Product');
const offers = (p: any): any[] => [p.offers].flat().filter(Boolean);

async function main() {
  const fnThere = psql(`select to_regprocedure('public.sf_store_shipping(uuid)') is not null`) === 't';
  const old = psql(`select coalesce(online_price::text, 'null') from public.catalog_items where business_id = '${BIZ}' and slug = 'paper-bag'`);
  psql(`update public.catalog_items set online_price = 120 where business_id = '${BIZ}' and slug = 'paper-bag';
        delete from public.catalog_items where id = '${ITEM}';
        insert into public.catalog_items (id, user_id, business_id, name, price, kind, slug, publish_online, active, sku, description, quote_mode, quote_from, quote_currency, quote_min_qty)
        values ('${ITEM}', 'aaaaaaaa-0000-4000-8000-0000000000f1', '${BIZ}', 'שקית נייר – דגם 078', 0, 'product', 'bag-078', true, true, 'bag-078', 'נייר ממוחזר.', true, 3.5, 'ILS', 500)`);
  const shoesWas = psql(`select delivery_enabled || '|' || delivery_price from public.stores where id = '${SHOES}'`).split('|');
  // Shoes: delivery ON but it cannot sell (no checkout, no payment account) — sf_can_buy is false → no shippingDetails
  psql(`update public.stores set delivery_enabled = true, delivery_price = 10 where id = '${SHOES}'`);
  const server = spawn('npx', ['next', 'start', '-p', String(PORT)], { cwd: ROOT, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1',
    SF_DATA: 'pg', SF_DATABASE_URL: `postgres://sf_e2e:sf_e2e@127.0.0.1:5432/${DB}`, STOREFRONT_PREVIEW_SECRET: 'e2e-preview-secret-0123456789abcdef', STORE_ROOT_DOMAIN: 'stores.test' } });
  let out = '';
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`next start did not start (is it built? npm run build):\n${out.slice(-2000)}`)), 120_000);
      const on = (b: Buffer) => { out += b.toString(); if (/Ready|started server|Local:/i.test(out)) { clearTimeout(t); resolve(); } };
      server.stdout?.on('data', on); server.stderr?.on('data', on);
    });
    assert.ok(fnThere, 'migration 20261218008400 (sf_store_shipping) is in the database — the e2e applies every migration of the repository');
    const sh = (o: any) => o.shippingDetails;

    // FollowMe delivers (30, free over 100, IL / ILS): tote-bag's variants (20…) pay 30; paper-bag (now 120) is free
    const tote = await get('followme.test', '/products/tote-bag');
    assert.equal(tote.status, 200);
    const [pt] = products(tote.body);
    assert.ok(offers(pt).length >= 1);
    for (const o of offers(pt)) {
      assert.ok(Number(o.price) < 100, `tote offer ${o.price}`);
      assert.deepEqual(sh(o), { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: 30, currency: 'ILS' }, shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'IL' } }, `offer ${o.price}`);
    }
    const [pp] = products((await get('followme.test', '/products/paper-bag')).body);
    assert.equal(Number(offers(pp)[0].price), 120);
    assert.equal(sh(offers(pp)[0]).shippingRate.value, 0, 'a unit at or over free_over: 0');
    assert.equal(sh(offers(pp)[0]).shippingDestination.addressCountry, 'IL');

    // a quote product: AggregateOffer, no shippingDetails
    const quote = await get('followme.test', '/products/bag-078');
    assert.equal(quote.status, 200);
    const [pq] = products(quote.body);
    assert.equal(offers(pq)[0]['@type'], 'AggregateOffer');
    assert.ok(!JSON.stringify(pq).includes('shippingDetails'), 'a quote has no shippingDetails');

    // a store with delivery on that cannot sell (Shoes): none, and the page renders
    const shoes = await get('shoes.test', '/products/tote-bag');
    assert.equal(shoes.status, 200);
    const [ps] = products(shoes.body);
    assert.ok(ps && offers(ps).length >= 1);
    assert.ok(!JSON.stringify(ps).includes('shippingDetails'), 'delivery on but the store cannot sell (sf_can_buy false): none');
    console.log('ok - shippingDetails: price / 0 over free_over / country; none for a quote and for a store without delivery');
  } finally {
    try { process.kill(-server.pid!, 'SIGTERM'); } catch { /* gone */ }
    psql(`update public.stores set delivery_enabled = ${shoesWas[0] === 't'}, delivery_price = ${shoesWas[1]} where id = '${SHOES}'; delete from public.catalog_items where id = '${ITEM}'; update public.catalog_items set online_price = ${old} where business_id = '${BIZ}' and slug = 'paper-bag'`);
  }
}
main().then(() => process.exit(0), (e) => { console.error(`not ok - ${e.message}`); process.exit(1); });
