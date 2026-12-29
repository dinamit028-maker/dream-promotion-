/**
 * 2.165.1 — EZcount's download link answers 302 to its own file store on S3 (seen on a real link, 29.12.2026). Only that exact
 * bucket host is allowed as a hop; any other S3 bucket / amazonaws host stays a redirect off the vendor (a person checks it).
 * Every address and file here is invented.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTERS, adapterOfHost, resolveLink } from '../src/lib/server/mail-links';

const EZ = ADAPTERS.find((a) => a.id === 'ezcount')!;
const S3 = 'ezcount-pdf-production.s3.eu-central-1.amazonaws.com';
const URL0 = 'https://files.ezcount.co.il/front/documents/get/demo-0000?email=demo@example.test';
const PDF = new TextEncoder().encode('%PDF-1.4\n% demo\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
function deps(routes: Record<string, { status: number; body?: Uint8Array; location?: string; type?: string }>) {
  const asked: string[] = [];
  return { asked, d: { lookup: async () => [{ address: '203.0.113.20', family: 4 }], request: async (u: URL) => {
    asked.push(u.host);
    const a = routes[u.toString()];
    const h: Record<string, string> = {};
    if (a?.location) h.location = a.location;
    if (a?.type) h['content-type'] = a.type;
    return new Response((a?.body ?? null) as any, { status: a?.status ?? 404, headers: h });
  } } };
}

test('the S3 bucket of EZcount is one of its confirmed hosts — exactly that host', () => {
  assert.equal(adapterOfHost(S3, ADAPTERS)?.adapter.id, 'ezcount');
  assert.equal(adapterOfHost(S3, ADAPTERS)?.verified, true);
  for (const h of ['other-bucket.s3.eu-central-1.amazonaws.com', 's3.eu-central-1.amazonaws.com', 'x.ezcount-pdf-production.s3.eu-central-1.amazonaws.com', 'amazonaws.com']) {
    assert.equal(adapterOfHost(h, ADAPTERS), null, h);
  }
});

test('files.ezcount.co.il → 302 to the EZcount bucket → the PDF is kept', async () => {
  const to = `https://${S3}/docs/demo.pdf?X-Amz-Signature=demo`;
  const n = deps({ [URL0]: { status: 302, location: to }, [to]: { status: 200, body: PDF, type: 'application/pdf' } });
  const r = await resolveLink({ url: URL0, adapter: EZ }, { deps: n.d });
  assert.equal((r as any).kind, 'file', JSON.stringify(r));
  assert.deepEqual(n.asked, ['files.ezcount.co.il', S3]);
});

test('a 302 to another bucket is still a redirect off the vendor (never fetched)', async () => {
  const to = 'https://someone-else.s3.eu-central-1.amazonaws.com/x.pdf';
  const n = deps({ [URL0]: { status: 302, location: to }, [to]: { status: 200, body: PDF, type: 'application/pdf' } });
  const r = await resolveLink({ url: URL0, adapter: EZ }, { deps: n.d });
  assert.deepEqual([(r as any).kind, (r as any).reason], ['review', 'redirect']);
  assert.deepEqual(n.asked, ['files.ezcount.co.il']);
});
