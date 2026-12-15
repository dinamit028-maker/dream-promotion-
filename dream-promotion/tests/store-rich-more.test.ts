/**
 * 2.133 — "קטע מתקפל" in the page editor (StorePages.tsx RichTools): the template ":::more <title>" goes in at the cursor on
 * lines of its own and has nothing to warn about; the editor's checks (rich-text.ts, the storefront's file word for word —
 * site-lead-mail.test.ts) report an unclosed, untitled, empty or nested folded part.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { insertBlock, MORE_TEMPLATE, parseRich, richProblems } from '../src/features/store/rich-text';

test('"קטע מתקפל": the toolbar button puts the template at the cursor; it parses as one folded part, no warning', () => {
  const src = readFileSync(join(__dirname, '../src/features/store/StorePages.tsx'), 'utf8');
  assert.match(src, /put\(insertBlock\(text, cursor\(\), MORE_TEMPLATE\)\); \}\}>קטע מתקפל<\/Button>/);
  assert.match(MORE_TEMPLATE, /^:::more \S/);
  const r = insertBlock('פתיח\nעוד שורה', 4, MORE_TEMPLATE);
  assert.equal(r.text, `פתיח\n\n${MORE_TEMPLATE}\n\nעוד שורה`);
  assert.deepEqual(richProblems(r.text, null), []);
  assert.deepEqual(parseRich(MORE_TEMPLATE, { mediaBase: null, rich: true }).map((n) => n.t), ['more']);
});

test('the editor warns: unclosed, without a title, empty, a block inside', () => {
  assert.match(richProblems(':::more אזורים\n- חיפה', null)[0].message, /לא נסגר/);
  assert.match(richProblems(':::more\n- חיפה\n:::', null)[0].message, /אין כותרת/);
  assert.match(richProblems(':::more אזורים\n:::', null)[0].message, /ריק/);
  assert.match(richProblems(':::more אזורים\n:::cards\n:::', null)[0].message, /בלוק בתוך בלוק/);
});
