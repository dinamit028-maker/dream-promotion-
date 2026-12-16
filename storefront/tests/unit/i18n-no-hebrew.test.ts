/**
 * The site's own words are the dictionaries' (lib/i18n/dict/he.ts is the Hebrew one): no file of src/ writes Hebrew in its code.
 * A static look at the source (the TypeScript parser) — like no-tables.test.ts. 2.134 checked the files it converted; from
 * 2.135 (the cart, the checkout and the orders — group D) every .ts / .tsx of src/, a new file included.
 * What is not a word on a page: a comment, and a regular expression (a rule that reads Hebrew the business or a provider wrote —
 * lib/content.ts, lib/feed.ts, lib/pay/payplus.ts, lib/theme.ts). The Hebrew `message` a server keeps for a tab loaded before
 * the deploy comes from the Hebrew dictionary (heClient), never a literal.
 * Hebrew on purpose — the allow-list below, each with its reason: the Hebrew dictionary itself, the owner's own words (group G:
 * the preview bars, the visual editor, the pretend payment page, the provider's connection check), the accessibility statement
 * (its three languages in one file, a copy of the dashboard's), and files that are twins of the dashboard's or the business's
 * starting content (translated with the design, 2.138).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const SRC = path.resolve(__dirname, '../../src');
const HEBREW = /[\u0590-\u05FF]/;

/** Hebrew on purpose: a file and why — every one must exist (a rename cannot leave a stale entry) */
const ALLOWED: Record<string, string> = {
  // the Hebrew dictionary
  'lib/i18n/dict/he.ts': 'the Hebrew dictionary (the source of Dict)',
  'lib/i18n/dict/he.client.ts': 'the Hebrew dictionary — the browser\'s part (ClientDict)',
  // a language's own name (NATIVE_NAMES — "עברית" in a switcher, never translated; written as \u escapes, still Hebrew)
  'lib/i18n/langs.ts': 'each language by its own name',
  // the accessibility statement: he / en / ar in one file, the same as the dashboard's copy (store-a11y.test.ts)
  'lib/a11y-statement.ts': 'three languages in one file, a twin of the dashboard\'s',
  // group G — what only the owner sees (lang="he" dir="rtl")
  'components/PreviewBar.tsx': 'the owner\'s preview bars',
  'components/EditBridge.tsx': 'the owner\'s visual editor ("לחץ לעריכה")',
  'app/site/[host]/pay-mock/[page]/page.tsx': 'the pretend payment page (tests and the owner only)',
  'lib/paylinks.ts': 'the owner\'s "בדיקת חיבור" on the provider\'s page (the dashboard\'s payment terminal)',
  // twins of the dashboard and the business's starting content — words of the editor and the theme (2.138: design translations)
  'lib/builder-registry.ts': 'the blocks\' editor labels — a twin of the dashboard\'s (store-blocks.test.ts)',
  'lib/rich-text.ts': 'the page editor\'s warnings and templates (the owner\'s)',
  'lib/theme.ts': 'STICKY_CTA_TEXT — a twin of the dashboard\'s; the site says the dictionary\'s',
  'templates/bags.ts': 'the template\'s starting content (the business\'s, edited in the dashboard)',
  'templates/kit.ts': 'the template\'s starting content (the business\'s, edited in the dashboard)',
};

/** every .ts / .tsx of src/ */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !f.endsWith('.d.ts') ? [p] : [];
  });
}

/** the Hebrew a file says in its code: strings, templates and JSX text — never a comment or a regular expression */
function hebrewIn(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isRegularExpressionLiteral(n)) return;
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n)
      || ts.isTemplateTail(n) || ts.isJsxText(n)) && HEBREW.test(n.text)) {
      out.push(`${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${n.text.trim().slice(0, 80)}`);
    }
    n.forEachChild(visit);
  };
  visit(sf);
  return out;
}

test('no file of src/ says anything in Hebrew itself — its words are the dictionaries\' (outside the allow-list)', () => {
  const all = files(SRC);
  assert.ok(all.length > 100, 'the files were found');
  const bad: string[] = [];
  for (const file of all) {
    const rel = path.relative(SRC, file).split(path.sep).join('/');
    if (rel in ALLOWED) continue;
    for (const line of hebrewIn(file)) bad.push(`${rel}:${line}`);
  }
  assert.deepEqual(bad, [], 'Hebrew outside the dictionaries');
});

test('the allow-list is exact: every file on it exists, and has Hebrew (else it leaves the list)', () => {
  for (const rel of Object.keys(ALLOWED)) {
    const file = path.join(SRC, rel);
    assert.ok(existsSync(file), `${rel} is missing — update the list`);
    assert.ok(hebrewIn(file).length > 0, `${rel} has no Hebrew any more — take it off the list`);
  }
});

test('the group D files (2.135) are not on the allow-list', () => {
  for (const rel of ['components/CartView.tsx', 'components/CartBadge.tsx', 'components/CheckoutForm.tsx', 'components/OrderSummary.tsx',
    'components/OrderRequest.tsx', 'components/cart-client.ts', 'components/AddToCart.tsx', 'lib/checkout.ts', 'lib/orders.ts',
    'lib/shop-messages.ts', 'lib/pay/payplus.ts', 'app/site/[host]/cart/page.tsx', 'app/site/[host]/checkout/page.tsx',
    'app/site/[host]/checkout/return/page.tsx', 'app/site/[host]/orders/[ref]/page.tsx', 'app/site/[host]/orders/[ref]/document/route.ts',
    'app/site/[host]/cancel/page.tsx', 'app/site/[host]/api/cart/route.ts', 'app/site/[host]/api/checkout/route.ts',
    'app/site/[host]/api/lead/route.ts', 'app/site/[host]/api/order-request/route.ts', 'app/layout.tsx']) {
    assert.ok(existsSync(path.join(SRC, rel)), `${rel} is missing`);
    assert.ok(!(rel in ALLOWED), `${rel} is checked`);
  }
});

test('the check sees Hebrew in code — a string, a template, JSX text — and not in a comment or a regular expression', () => {
  const tmp = path.join(__dirname, '.i18n-probe.tsx');
  try {
    writeFileSync(tmp, "// הערה\n/** עוד הערה */\nexport const a = 'ok'; // שלום\nexport const r = /^עודכן/;\nexport const B = () => <p>{/* כאן */}x</p>;\n");
    assert.deepEqual(hebrewIn(tmp), [], 'comments and a regex only');
    writeFileSync(tmp, "export const B = () => <p aria-label=\"x\">שלום</p>;\n");
    assert.equal(hebrewIn(tmp).length, 1, 'a word on the page');
    writeFileSync(tmp, "export const a = 'שלום';\nexport const f = (n: number) => `נשארו ${n} במלאי`;\nexport const B = () => <p title=\"כותרת\">x</p>;\n");
    assert.equal(hebrewIn(tmp).length, 4, 'a string, a template (its two parts), an attribute');
  } finally { rmSync(tmp, { force: true }); }
});
