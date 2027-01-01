/**
 * 2.168.0 — PayPlus (confirmed from a real sample, 01.01.2027) and Amazon SES click-tracking links (awstrack.me).
 * The viewer page https://inv.payplus.co.il/view/<uid> is a script app; the file is PayPlus's own direct address on
 * restapi.payplus.co.il. A tracking link is read, never opened. Every uid / address / file here is invented.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTERS, adapterOfHost, linksOfMail, resolveLink, unwrapTracking } from '../src/lib/server/mail-links';

const PP = ADAPTERS.find((a) => a.id === 'payplus')!;
const UID = 'DemoUid0000aaaaBBBBcccc1111dddd';
const VIEW = `https://inv.payplus.co.il/view/${UID}`;
const DIRECT = `https://restapi.payplus.co.il/api/inv/downloadDoc/${UID}/ORIGINAL?direct=true`;
const TRACK = `https://demo1234.r.eu-central-1.awstrack.me/L0/${encodeURIComponent(VIEW)}/2/0107-demo-000000/DemoSig=258`;
const PDF = new TextEncoder().encode('%PDF-1.4\n% demo\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
function deps(routes: Record<string, { status: number; body?: Uint8Array; type?: string }>) {
  const asked: string[] = [];
  return { asked, d: { lookup: async () => [{ address: '203.0.113.30', family: 4 }], request: async (u: URL) => {
    asked.push(u.toString());
    const a = routes[u.toString()];
    return new Response((a?.body ?? null) as any, { status: a?.status ?? 404, headers: a?.type ? { 'content-type': a.type } : {} });
  } } };
}

test('an SES tracking link is read, not opened — the real address inside it', () => {
  assert.equal(unwrapTracking(TRACK), VIEW);
  assert.equal(unwrapTracking(VIEW), null);
  // only that shape: another host, no "/L0/", an http address inside, a password inside — not unwrapped
  assert.equal(unwrapTracking(TRACK.replace('awstrack.me', 'awstrack.me.evil.example')), null);
  assert.equal(unwrapTracking(`https://demo1234.r.eu-central-1.awstrack.me/L1/${encodeURIComponent(VIEW)}/2/x`), null);
  assert.equal(unwrapTracking(`https://demo1234.r.eu-central-1.awstrack.me/L0/${encodeURIComponent('http://inv.payplus.co.il/view/x')}/2/x`), null);
  assert.equal(unwrapTracking(`https://demo1234.r.eu-central-1.awstrack.me/L0/${encodeURIComponent('https://a:b@inv.payplus.co.il/view/x')}/2/x`), null);
});

test('PayPlus hosts are confirmed — exactly those two; its other subdomains stay unverified', () => {
  assert.equal(adapterOfHost('inv.payplus.co.il')?.verified, true);
  assert.equal(adapterOfHost('restapi.payplus.co.il')?.verified, true);
  assert.equal(adapterOfHost('myaccount.payplus.co.il')?.verified, false);
  assert.equal(adapterOfHost('payplus.co.il.evil.example'), null);
});

test('a PayPlus mail with a tracked button: the real PayPlus link, fetched — the tracker never in the list', () => {
  const html = `<p>חשבונית מס קבלה</p><a href="${TRACK}">לצפייה במסמך</a>`;
  const v = linksOfMail(html, '', 'PayPlus <noreply@payplus.co.il>');
  assert.equal(v.length, 1);
  assert.equal(v[0].status, 'fetch');
  assert.equal(v[0].host, 'inv.payplus.co.il');
  assert.equal(v[0].url, VIEW);
});

test('a PayPlus link in a mail from the supplier itself (not payplus.co.il): the owner approves it with one press', () => {
  const v = linksOfMail(`<a href="${TRACK}">לצפייה במסמך</a>`, '', '"ספק לדוגמה" <billing@supplier.example>');
  assert.equal(v[0].status, 'review');
  assert.equal((v[0] as any).reason, 'sender');
});

test('the visible text naming the real site of a tracked link is not phishing', () => {
  const v = linksOfMail(`<a href="${TRACK}">inv.payplus.co.il</a>`, '', 'noreply@payplus.co.il');
  assert.equal(v[0].status, 'fetch');
  const bad = linksOfMail(`<a href="${TRACK}">www.bank.example</a>`, '', 'noreply@payplus.co.il');
  assert.equal(bad[0].status, 'blocked');
});

test('the viewer link → PayPlus\'s direct file → the PDF is kept (the script page never fetched)', async () => {
  const n = deps({ [DIRECT]: { status: 200, body: PDF, type: 'application/pdf' } });
  const r = await resolveLink({ url: VIEW, adapter: PP }, { deps: n.d });
  assert.equal((r as any).kind, 'file', JSON.stringify(r));
  assert.deepEqual(n.asked, [DIRECT]);
});

test('a document that asks a verification code (JSON, not a PDF) — a person checks it', async () => {
  const n = deps({ [DIRECT]: { status: 403, body: new TextEncoder().encode('{"results":{"error_code":631}}'), type: 'application/json' } });
  const r = await resolveLink({ url: VIEW, adapter: PP }, { deps: n.d });
  assert.equal((r as any).kind, 'review');
  const j = deps({ [DIRECT]: { status: 200, body: new TextEncoder().encode('{"results":{"error_code":631}}'), type: 'application/json' } });
  assert.equal(((await resolveLink({ url: VIEW, adapter: PP }, { deps: j.d })) as any).kind, 'review');
});

test('an expired PayPlus link (404) — expired, nothing kept', async () => {
  const n = deps({ [DIRECT]: { status: 404 } });
  assert.equal(((await resolveLink({ url: VIEW, adapter: PP }, { deps: n.d })) as any).kind, 'expired');
});

test('a PayPlus link that is not a viewer link is fetched as it is; an odd uid is never rewritten', async () => {
  const other = 'https://inv.payplus.co.il/other/path';
  assert.equal(PP.direct!(new URL(other)), null);
  assert.equal(PP.direct!(new URL('https://inv.payplus.co.il/view/../../api/x')), null);
  assert.equal(PP.direct!(new URL('https://inv.payplus.co.il/view/short')), null);
});

test('QA: a PayPlus address on another port / not https is never rewritten to the direct file', () => {
  assert.equal(PP.direct!(new URL(`https://inv.payplus.co.il:444/view/${UID}`)), null);
  assert.equal(PP.direct!(new URL(`http://inv.payplus.co.il/view/${UID}`)), null);
});

test('QA: a tracker link whose visible text is the tracker itself is not phishing', () => {
  const v = linksOfMail(`<a href="${TRACK}">${TRACK}</a>`, '', 'noreply@payplus.co.il');
  assert.equal(v[0].status, 'fetch');
  const d = linksOfMail(`<a href="${TRACK}">demo1234.r.eu-central-1.awstrack.me</a>`, '', 'noreply@payplus.co.il');
  assert.equal(d[0].status, 'fetch');
});

test('review: only the proved PayPlus paths are fetched — any other link on its hosts goes to a person', () => {
  const v = linksOfMail(`<a href="https://restapi.payplus.co.il/api/unsubscribe?token=demo">הסרה</a><a href="https://inv.payplus.co.il/settings">לצפייה במסמך</a>`, '', 'noreply@payplus.co.il');
  assert.deepEqual(v.map((x) => [x.status, (x as any).reason]), [['review', 'unverified'], ['review', 'unverified']]);
  assert.equal(PP.direct!(new URL(`https://inv.payplus.co.il./view/${UID}`)), DIRECT);
});

test('review: a not-https PayPlus link is never kept as PayPlus\'s (no retry can fetch it as a vendor link)', () => {
  const v = linksOfMail(`<a href="https://inv.payplus.co.il:444/view/${UID}">לצפייה במסמך</a>`, '', 'noreply@payplus.co.il');
  assert.equal((v[0] as any).reason, 'not_https');
  assert.equal((v[0] as any).adapter, null);
});

test('review: a PayPlus 404 right after the mail is "not yet", not expired', async () => {
  const n = deps({ [DIRECT]: { status: 404 } });
  await assert.rejects(resolveLink({ url: VIEW, adapter: PP }, { deps: n.d, receivedAt: new Date(1_000_000).toISOString(), now: () => 1_000_000 + 60_000 }), /not made yet/);
});
