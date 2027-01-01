/**
 * 2.163.0 — invoices sent as a link: finding, judging and fetching (mail-links.ts) on the real safeFetchPublic over a fake DNS and a
 * fake network. Every address, mail and file here is invented (example hosts; the vendors' hosts only as the registry's rules).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADAPTERS, adapterOfHost, adapterOfSender, findLinks, judgeLink, linksOfMail, looksLikeBodyInvoice, pageNeedsPerson, resolveLink, siteOf,
  type LinkAdapter } from '../src/lib/server/mail-links';
import { DownloadError } from '../src/lib/server/mail-invoices';
import { mimeFiles } from '../src/lib/server/mail-mime';
import { PDF, message } from './mail-eml-fixture';
import { LINK_REASON_HE } from '../src/features/mail-invoices/mail-invoices';

const EZ = ADAPTERS.find((a) => a.id === 'ezcount')!;
// Stripe is NOT confirmed (no real sample yet — it goes to a person, never fetched); the viewer-page logic is tested with a
// made-up vendor of the same shape, its hosts confirmed only in this test
const STRIPE_REAL = ADAPTERS.find((a) => a.id === 'stripe')!;
const STRIPE = { ...STRIPE_REAL, id: 'viewer_demo', hosts: [...(STRIPE_REAL.unverified ?? [])], unverified: [] };
const EZ_FROM = 'קבוצת דמו בע"מ <noreply@ezcount.co.il>';
/** like the real EZcount mail (the structure; every value invented) — the button "להורדת המסמך" */
const EZ_HTML = `<html dir="rtl"><body><table><tr><td><img src="https://www.ezcount.co.il/logo.png" alt="EZcount"></td></tr>
<tr><td>שלום, מצורפת חשבונית מס קבלה מספר 100001 מאת קבוצת דמו בע&quot;מ</td></tr>
<tr><td><a href="https://files.ezcount.co.il/demo/doc?k=AbC123&amp;t=1" style="background:#2a7" target="_blank">להורדת המסמך</a></td></tr>
<tr><td><a href="https://www.ezcount.co.il/">EZcount — מערכת חשבוניות</a> · <a href="https://www.ezcount.co.il/unsubscribe">הסרה מרשימת התפוצה</a></td></tr></table></body></html>`;

type Answer = { status: number; body?: Uint8Array | string; headers?: Record<string, string> };
/** a fake network: host → its addresses; URL → an answer. `asked` — every URL actually requested */
function net(routes: Record<string, Answer>, addrs: Record<string, string> = {}) {
  const asked: string[] = [];
  const deps = {
    lookup: async (host: string) => [{ address: addrs[host] ?? '203.0.113.10', family: 4 }],
    request: async (u: URL) => {
      asked.push(u.toString());
      const a = routes[u.toString()];
      if (!a) return new Response('not here', { status: 404 });
      const body = typeof a.body === 'string' ? new TextEncoder().encode(a.body) : a.body ?? null;
      return new Response(body as any, { status: a.status, headers: a.headers ?? {} });
    },
  };
  return { deps, asked };
}
const EZ_URL = 'https://files.ezcount.co.il/demo/doc?k=AbC123&t=1';
const fetchOf = (html: string, from: string) => { const v = linksOfMail(html, '', from).find((x) => x.status === 'fetch'); assert.ok(v && v.status === 'fetch'); return v; };

test('EZcount (link only): the button "להורדת המסמך" in EZcount\'s own mail — the one link fetched, the PDF kept by its bytes', async () => {
  const links = linksOfMail(EZ_HTML, '', EZ_FROM);
  assert.deepEqual(links.map((l) => [l.status, l.host]), [['fetch', 'files.ezcount.co.il']], 'the logo, the site and "unsubscribe" are not looked at');
  const v = fetchOf(EZ_HTML, EZ_FROM);
  assert.equal(v.url, EZ_URL, '&amp; decoded');
  const n = net({ [EZ_URL]: { status: 200, body: PDF('ezcount demo'), headers: { 'content-type': 'application/octet-stream' } } });
  const r = await resolveLink(v, { deps: n.deps });
  assert.equal(r.kind, 'file');
  assert.equal(r.kind === 'file' && r.type, 'application/pdf');
  assert.deepEqual(n.asked, [EZ_URL]);
});

test('the registry: confirmed hosts are fetched, a known vendor\'s unconfirmed host goes to a person, login sites are never looked at', () => {
  assert.equal(adapterOfHost('files.ezcount.co.il')?.verified, true);
  assert.equal(adapterOfHost('evil-files.ezcount.co.il'), null, 'an exact host is exact');
  assert.equal(adapterOfHost('app.greeninvoice.co.il')?.verified, false);
  assert.equal(adapterOfHost('greeninvoice.co.il'), null, '"*." is a host under it, not the domain itself');
  assert.equal(adapterOfSender('Billing <noreply@mail.ezcount.co.il>')?.id, 'ezcount');
  assert.equal(adapterOfSender('x@ezcount.co.il.evil.example'), null);
  assert.deepEqual(ADAPTERS.filter((a) => a.hosts.length).map((a) => a.id), ['ezcount', 'payplus'], 'only vendors confirmed from a real sample fetch (EZcount; PayPlus — 2.168.0)');
  assert.equal(adapterOfHost('invoice.stripe.com')?.verified, false, 'Stripe: unverified until a real sample');
  const stripe = linksOfMail('<a href="https://invoice.stripe.com/i/acct_demo/x">View invoice</a>', '', 'Demo <invoice+statements@stripe.com>');
  assert.deepEqual(stripe.map((l) => [l.status, l.status === 'review' && l.reason]), [['review', 'unverified']], 'a Stripe link goes to a person');
  for (const a of ADAPTERS) assert.ok(a.source.length > 20, `${a.id}: the source of its rule`);
  const morning = linksOfMail('<a href="https://app.greeninvoice.co.il/d/x1">לצפייה במסמך</a>', '', 'Morning <noreply@greeninvoice.co.il>');
  assert.deepEqual(morning.map((l) => [l.status, l.status === 'review' && l.reason]), [['review', 'unverified']]);
  assert.deepEqual(linksOfMail('<a href="https://accounts.google.com/x">View invoice</a><a href="https://www.paypal.com/inv">Download invoice</a>', '', 'billing@google.com'), []);
  assert.equal(siteOf('a.b.example.co.il'), 'example.co.il'); assert.equal(siteOf('pay.stripe.com'), 'stripe.com');
});

test('malicious links: not on the list (host shown, never fetched), another vendor\'s host from an unknown sender, text naming another site, a password in the address', () => {
  const j = (html: string, from = EZ_FROM) => linksOfMail(html, '', from).map((l) => [l.status, (l as any).reason ?? null, l.host]);
  assert.deepEqual(j('<a href="https://invoices-download.example/x.pdf">להורדת החשבונית</a>'), [['review', 'host', 'invoices-download.example']]);
  assert.deepEqual(j(EZ_HTML, 'Support <help@bank-alerts.example>'), [['review', 'sender', 'files.ezcount.co.il']], 'an EZcount link in a mail not from EZcount');
  assert.deepEqual(j('<a href="https://files.ezcount.co.il.attacker.example/doc">files.ezcount.co.il/doc</a>'), [['blocked', 'text_mismatch', 'files.ezcount.co.il.attacker.example']]);
  assert.deepEqual(j('<a href="https://evil.example/d">https://files.ezcount.co.il/demo</a>'), [['blocked', 'text_mismatch', 'evil.example']]);
  assert.deepEqual(j('<a href="https://user:pw@files.ezcount.co.il/d">להורדת המסמך</a>'), [['blocked', 'credentials', 'files.ezcount.co.il']]);
  assert.deepEqual(j('<a href="http://files.ezcount.co.il/d">להורדת המסמך</a>'), [['review', 'not_https', 'files.ezcount.co.il']]);
  assert.deepEqual(j('<a href="https://news.example/w">להרשמה לוובינר</a><a href="https://shop.example/">לחנות</a>'), [], 'not a download button — not looked at');
});

test('a redirect: off the vendor\'s hosts → a person (that hop\'s host, never requested); to a private address → blocked; more than 3 hops → a person', async () => {
  const v = { url: EZ_URL, adapter: EZ };
  const off = net({ [EZ_URL]: { status: 302, headers: { location: 'https://evil.example/steal' } } });
  assert.deepEqual(await resolveLink(v, { deps: off.deps }), { kind: 'review', reason: 'redirect', host: 'evil.example' });
  assert.deepEqual(off.asked, [EZ_URL], 'the hop off the list is never requested');
  const priv = net({ [EZ_URL]: { status: 200, body: PDF('x') } }, { 'files.ezcount.co.il': '10.0.0.7' });
  assert.deepEqual(await resolveLink(v, { deps: priv.deps }), { kind: 'blocked', reason: 'private' });
  assert.deepEqual(priv.asked, [], 'a host that resolves to a private address is never connected to');
  const hops = net({ [EZ_URL]: { status: 302, headers: { location: `${EZ_URL}&h=1` } }, [`${EZ_URL}&h=1`]: { status: 302, headers: { location: `${EZ_URL}&h=2` } },
    [`${EZ_URL}&h=2`]: { status: 302, headers: { location: `${EZ_URL}&h=3` } }, [`${EZ_URL}&h=3`]: { status: 302, headers: { location: `${EZ_URL}&h=4` } } });
  assert.deepEqual(await resolveLink(v, { deps: hops.deps }), { kind: 'review', reason: 'redirect' });
});

test('expired: 404 / 410, Stripe\'s 400, a page that says so; EZcount\'s 404 in the first 30 minutes is "not made yet" — the timer tries again', async () => {
  const v = { url: EZ_URL, adapter: EZ };
  const at = Date.parse('2026-12-25T10:00:00Z');
  assert.deepEqual(await resolveLink(v, { deps: net({ [EZ_URL]: { status: 404 } }).deps, receivedAt: '2026-12-25T08:00:00Z', now: () => at }), { kind: 'expired' });
  assert.deepEqual(await resolveLink(v, { deps: net({ [EZ_URL]: { status: 410 } }).deps }), { kind: 'expired' });
  await assert.rejects(resolveLink(v, { deps: net({ [EZ_URL]: { status: 404 } }).deps, receivedAt: '2026-12-25T09:50:00Z', now: () => at }),
    (e: unknown) => e instanceof DownloadError && e.passing);
  await assert.rejects(resolveLink(v, { deps: net({ [EZ_URL]: { status: 503 } }).deps }), (e: unknown) => e instanceof DownloadError && e.passing);
  const page = '<html><body><h1>הקישור פג תוקף</h1><p>יש לפנות לשולח המסמך</p></body></html>';
  assert.deepEqual(await resolveLink(v, { deps: net({ [EZ_URL]: { status: 200, body: page, headers: { 'content-type': 'text/html' } } }).deps }), { kind: 'expired' });
  const s = 'https://invoice.stripe.com/i/acct_demo/test_demo';
  assert.deepEqual(await resolveLink({ url: s, adapter: STRIPE }, { deps: net({ [s]: { status: 400 } }).deps }), { kind: 'expired' });
});

test('a viewer page: ONE link to the document on the vendor\'s own hosts is followed; a login, a consent, an off-list link — a person', async () => {
  const s = 'https://invoice.stripe.com/i/acct_demo/live_demo', pdf = 'https://pay.stripe.com/invoice/acct_demo/live_demo/pdf';
  const viewer = `<html><body><h1>Invoice from Demo Ltd</h1><a href="https://stripe.com/">Powered by Stripe</a><a href="${pdf}">Download invoice</a></body></html>`;
  const n = net({ [s]: { status: 200, body: viewer, headers: { 'content-type': 'text/html' } }, [pdf]: { status: 200, body: PDF('stripe demo') } });
  const r = await resolveLink({ url: s, adapter: STRIPE }, { deps: n.deps });
  assert.equal(r.kind, 'file'); assert.deepEqual(n.asked, [s, pdf]);
  const rel = net({ [s]: { status: 200, body: '<a href="/i/acct_demo/live_demo/pdf">Download receipt</a>', headers: { 'content-type': 'text/html' } },
    ['https://invoice.stripe.com/i/acct_demo/live_demo/pdf']: { status: 200, body: PDF('rel') } });
  assert.equal((await resolveLink({ url: s, adapter: STRIPE }, { deps: rel.deps })).kind, 'file', 'a relative link on the page');
  const login = '<form action="/login"><input name="email"><input type="password" name="p"><button>Sign in</button></form><a href="https://pay.stripe.com/x.pdf">Download</a>';
  const lg = net({ [s]: { status: 200, body: login, headers: { 'content-type': 'text/html' } } });
  assert.deepEqual(await resolveLink({ url: s, adapter: STRIPE }, { deps: lg.deps }), { kind: 'review', reason: 'login' });
  assert.deepEqual(lg.asked, [s], 'the login page\'s links are not followed');
  const consent = '<label><input type="checkbox" name="t"> I agree to the terms</label><a href="https://pay.stripe.com/x.pdf">Download</a>';
  assert.deepEqual(await resolveLink({ url: s, adapter: STRIPE }, { deps: net({ [s]: { status: 200, body: consent, headers: { 'content-type': 'text/html' } } }).deps }), { kind: 'review', reason: 'consent' });
  const off = net({ [s]: { status: 200, body: '<a href="https://files.example/x.pdf">Download invoice</a>', headers: { 'content-type': 'text/html' } } });
  assert.deepEqual(await resolveLink({ url: s, adapter: STRIPE }, { deps: off.deps }), { kind: 'review', reason: 'no_document' });
  assert.deepEqual(off.asked, [s]);
  const two = net({ [s]: { status: 200, body: `<a href="${pdf}">Download invoice</a>`, headers: { 'content-type': 'text/html' } }, [pdf]: { status: 200, body: '<a href="https://pay.stripe.com/y.pdf">Download</a>', headers: { 'content-type': 'text/html' } } });
  assert.deepEqual(await resolveLink({ url: s, adapter: STRIPE }, { deps: two.deps }), { kind: 'review', reason: 'no_document' }, 'never a second page');
  assert.equal((await resolveLink({ url: s, adapter: STRIPE }, { deps: net({ [s]: { status: 200, body: Buffer.from('PK\u0003\u0004zip') } }).deps })).kind, 'review', 'not a document by its bytes');
  assert.equal(pageNeedsPerson('<p>שלום</p>'), null);
});

test('an invoice only in the body: invoice words AND an amount — a person checks; a mail without either is not', () => {
  assert.equal(looksLikeBodyInvoice('תודה על הרכישה! קבלה מספר 55. סה"כ לתשלום: 118.00 ש"ח'), true);
  assert.equal(looksLikeBodyInvoice('Your receipt from Demo — Total $12.00'), true);
  assert.equal(looksLikeBodyInvoice('Invoice #12 — 250.00 ₪'), true);
  assert.equal(looksLikeBodyInvoice('שלום, נשמח לראותך בכנס ב-12.5'), false, 'no invoice words');
  assert.equal(looksLikeBodyInvoice('החשבונית תישלח בהמשך'), false, 'no amount');
});

test('finding links: entities, single quotes and bare links; "<abbr>" is not an anchor; 40 at most; hostile HTML in linear time', () => {
  const l = findLinks(`<abbr href="https://x.example/a">x</abbr><A HREF='https://a.example/1?x=1&amp;y=2'><b>להורדת</b>&nbsp;המסמך</A>`, 'see https://b.example/2.pdf.');
  assert.deepEqual(l.map((x) => [x.url, x.text, x.via]), [['https://a.example/1?x=1&y=2', 'להורדת המסמך', 'anchor'], ['https://b.example/2.pdf', '', 'text']]);
  assert.equal(findLinks(Array.from({ length: 100 }, (_, i) => `<a href="https://a.example/${i}">x</a>`).join(''), '').length, 40);
  const t0 = performance.now();
  findLinks(`${'<a '.repeat(100_000)}${'<a href="'.repeat(20_000)}`, 'https://'.repeat(50_000));
  assert.ok(performance.now() - t0 < 1500, 'linear');
  // 40,000 anchors with no "</a" — each one used to look for "</a" to the end of the body (quadratic)
  const t1 = performance.now();
  findLinks('<a href=x>'.repeat(40_000), '');
  linksOfMail('<a href=x>'.repeat(40_000), '', EZ_FROM);
  assert.ok(performance.now() - t1 < 1500, `"<a href=x>" × 40,000 — linear (${Math.round(performance.now() - t1)} ms)`);
  const v = judgeLink({ url: 'https://files.ezcount.co.il/x', host: 'files.ezcount.co.il', text: '', via: 'text' }, EZ_FROM);
  assert.equal(v?.status, 'fetch', 'a bare link of the vendor in its own mail');
});

test('a forwarded mail (.eml): its HTML body and its own sender are read — the link judged by the forwarded mail\'s sender', () => {
  const eml = message('חשבונית', [{ type: 'text/html; charset=utf-8', text: EZ_HTML }]).replace('billing@supplier.example', 'noreply@ezcount.co.il');
  const r = mimeFiles(Buffer.from(eml));
  assert.equal(r.files.length, 0);
  assert.equal(r.bodies.length, 1); assert.equal(r.bodies[0].html, true);
  assert.match(r.froms[0], /noreply@ezcount\.co\.il/);
  assert.deepEqual(linksOfMail(r.bodies[0].text, '', r.froms[0]).map((x) => x.status), ['fetch']);
});

test('a vendor added later: one entry — its links fetched only from its mails, its hosts only', () => {
  const demo: LinkAdapter = { id: 'demo', label: 'דמו', senders: ['vendor.example'], hosts: ['docs.vendor.example'], source: 'a test vendor' };
  const list = [...ADAPTERS, demo];
  assert.equal(linksOfMail('<a href="https://docs.vendor.example/a">להורדת המסמך</a>', '', 'x@vendor.example', list)[0].status, 'fetch');
  assert.equal(linksOfMail('<a href="https://docs.vendor.example/a">להורדת המסמך</a>', '', 'x@vendor.example')[0].status, 'review');
});

test('a file name is not a site: "Invoice-1518979.pdf" as the button\'s text is fetched, not blocked as phishing; a real other site still is', () => {
  const j = (text: string) => linksOfMail(`<a href="${EZ_URL.replace(/&/g, '&amp;')}">${text}</a>`, '', EZ_FROM).map((l) => [l.status, (l as any).reason ?? null]);
  for (const name of ['Invoice-1518979.pdf', 'חשבונית 1518979.PDF', 'scan.jpeg', 'doc.docx', 'report.xlsx', 'a.htm', 'b.zip', 'c.csv', 'd.txt', 'e.png'])
    assert.deepEqual(j(`להורדת המסמך ${name}`), [['fetch', null]], name);
  assert.deepEqual(j('Invoice-1518979.pdf on evil.example'), [['blocked', 'text_mismatch']], 'a site after the file name — still the shown site');
  assert.deepEqual(j('files.ezcount.co.il/Invoice-1518979.pdf'), [['fetch', null]], 'the vendor\'s own site in the text');
});

test('the address as the database keeps it: lower-case scheme and host, punycode — the same link written twice is one', () => {
  const l = findLinks('<a href="HTTPS://Files.EZcount.co.il/demo/doc?k=AbC123">x</a><a href="https://files.ezcount.co.il/demo/doc?k=AbC123">y</a><a href="https://bücher.example/x.pdf">z</a>', '');
  assert.deepEqual(l.map((x) => [x.url, x.host]), [['https://files.ezcount.co.il/demo/doc?k=AbC123', 'files.ezcount.co.il'], ['https://xn--bcher-kva.example/x.pdf', 'xn--bcher-kva.example']]);
});

test('http: a link and a redirect to http — "not https" (its own words), never fetched over http', async () => {
  const v = { url: EZ_URL, adapter: EZ };
  const n = net({ [EZ_URL]: { status: 302, headers: { location: 'http://files.ezcount.co.il/demo/doc' } } });
  assert.deepEqual(await resolveLink(v, { deps: n.deps }), { kind: 'review', reason: 'not_https' });
  assert.deepEqual(n.asked, [EZ_URL]);
  assert.equal(LINK_REASON_HE.not_https, 'קישור לא מאובטח (לא https)');
  assert.notEqual(LINK_REASON_HE.not_https, LINK_REASON_HE.redirect);
});

test('one deadline for the whole link: the viewer page and the file share it (never a full timeout each)', async () => {
  const s = 'https://invoice.stripe.com/i/acct_demo/slow', pdf = 'https://pay.stripe.com/invoice/acct_demo/slow/pdf';
  const asked: string[] = [];
  const deps = {
    lookup: async () => [{ address: '203.0.113.10', family: 4 }],
    request: async (u: URL) => {
      asked.push(u.toString());
      await new Promise((r) => setTimeout(r, 300));
      return u.toString() === s ? new Response(`<a href="${pdf}">Download invoice</a>`, { status: 200, headers: { 'content-type': 'text/html' } }) : new Response(PDF('slow') as any, { status: 200 });
    },
  };
  const t0 = Date.now();
  await assert.rejects(resolveLink({ url: s, adapter: STRIPE }, { deps, timeoutMs: 700 }), (e: unknown) => e instanceof DownloadError && e.passing);
  assert.deepEqual(asked, [s], 'the file is not started with the little time left');
  assert.ok(Date.now() - t0 < 1000);
  asked.length = 0;
  assert.equal((await resolveLink({ url: s, adapter: STRIPE }, { deps, timeoutMs: 3_000 })).kind, 'file', 'with the time — both');
});
