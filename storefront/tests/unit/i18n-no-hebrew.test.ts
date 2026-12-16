/**
 * 2.134: the parts of the site that speak the store's language hold no Hebrew of their own — every word a shopper reads comes
 * from the dictionaries (lib/i18n/dict/he.ts is the Hebrew one). A static look at the source, outside comments (the TypeScript
 * printer drops them), like no-tables.test.ts. For now the files converted in 2.134 (groups A, B, C, E, F of the plan); the
 * cart, the checkout and the orders (group D) join in 2.135, and then every file of src/.
 * Never on the list — Hebrew on purpose: the owner's own words (group G: the preview bars, the visual editor, kit previews,
 * the pretend payment page), the accessibility statement (its three languages in one file, two identical copies), the
 * dictionary of Hebrew, and rules that read Hebrew the business wrote (a regex is not a word on the page).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const SRC = path.resolve(__dirname, '../../src');
const HEBREW = /[\u0590-\u05FF]/;

/** the files converted in 2.134 — every one must exist (a rename cannot drop a file from the check) */
const CONVERTED = [
  // A — the frame of every page
  'app/layout.tsx', 'app/not-found.tsx', 'components/chrome.tsx', 'components/HeaderStick.tsx', 'components/StickyCta.tsx',
  'components/A11yMenu.tsx', 'components/CookieConsent.tsx', 'lib/business.ts', 'lib/links.ts',
  // B — the home page and the content
  'app/site/[host]/page.tsx', 'components/sections/index.tsx', 'components/BeforeAfter.tsx', 'components/Showcase.tsx',
  'lib/showcase.ts', 'lib/showcase-items.ts', 'components/RichText.tsx',
  // C — the catalog
  'components/listing.tsx', 'components/ui.tsx', 'components/VariantPicker.tsx', 'components/AddToCart.tsx', 'components/QuoteBuy.tsx',
  'components/LeadForm.tsx', 'lib/leads.ts', 'lib/format.ts', 'lib/query.ts',
  'app/site/[host]/products/[slug]/page.tsx', 'app/site/[host]/collections/page.tsx', 'app/site/[host]/collections/[slug]/page.tsx',
  'app/site/[host]/search/page.tsx', 'app/site/[host]/pages/[slug]/page.tsx', 'app/site/[host]/policies/[kind]/page.tsx',
  'app/site/[host]/[...rest]/page.tsx',
  // E — search engines
  'lib/seo.ts', 'app/site/[host]/sitemap.xml/route.ts', 'app/site/[host]/feeds/google.xml/route.ts',
  // F — before the store opens
  'components/UnlockForm.tsx', 'app/site/[host]/api/unlock/route.ts',
  // the languages themselves (not the Hebrew dictionary)
  'lib/i18n/langs.ts', 'lib/i18n/format.ts', 'lib/i18n/t.ts', 'lib/i18n/client-dicts.ts', 'lib/i18n/client.tsx',
  'lib/i18n/dict/en.ts', 'lib/i18n/dict/ar.ts',
];

/** the code of a file without its comments */
function code(file: string): string {
  const src = readFileSync(file, 'utf8');
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createPrinter({ removeComments: true }).printFile(ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind));
}

test('the converted files say nothing in Hebrew themselves — their words are the dictionaries\'', () => {
  for (const rel of CONVERTED) {
    const file = path.join(SRC, rel);
    assert.ok(existsSync(file), `${rel} is missing — update the list`);
    const bad = code(file).split('\n').filter((l) => HEBREW.test(l));
    assert.deepEqual(bad, [], `${rel} has Hebrew outside its comments`);
  }
});

test('the check sees Hebrew in code, and not in a comment', () => {
  const tmp = path.join(__dirname, '.i18n-probe.tsx');
  try {
    writeFileSync(tmp, "// הערה\n/** עוד הערה */\nexport const a = 'ok'; // שלום\nexport const B = () => <p>{/* כאן */}x</p>;\n");
    assert.equal(code(tmp).split('\n').filter((l) => HEBREW.test(l)).length, 0, 'comments only');
    writeFileSync(tmp, "export const B = () => <p aria-label=\"x\">שלום</p>;\n");
    assert.equal(code(tmp).split('\n').filter((l) => HEBREW.test(l)).length, 1, 'a word on the page');
  } finally { rmSync(tmp, { force: true }); }
});
