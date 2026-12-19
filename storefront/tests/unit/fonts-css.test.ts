// 2.143.0: src/app/fonts.css is what scripts/fonts-css.mjs builds from the installed font packages, and the shekel sign
// is drawn only by the Hebrew files (not latin-ext, which cost one more font download on every Hebrew page with a price)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fontsCss, FONT_PACKAGES } from '../../scripts/fonts-css.mjs';

const css = readFileSync(new URL('../../src/app/fonts.css', import.meta.url), 'utf8');
const faces = css.split('@font-face').slice(1);

test('fonts.css matches the installed packages (after a package upgrade: node scripts/fonts-css.mjs)', () => {
  assert.equal(css, fontsCss());
});

test('every face of the four packages is kept, pointing at the package files', () => {
  for (const pkg of FONT_PACKAGES) {
    const own = readFileSync(new URL(`../../node_modules/@fontsource-variable/${pkg}/index.css`, import.meta.url), 'utf8');
    const n = own.split('@font-face').length - 1;
    assert.equal(faces.filter((f) => f.includes(`/@fontsource-variable/${pkg}/files/`)).length, n, pkg);
  }
  assert.ok(!css.includes('url(./files/'));
});

test('the shekel sign belongs to the Hebrew faces only', () => {
  const withShekel = faces.filter((f) => /U\+20AA\b/.test(f) || /U\+20A0-20AB/.test(f));
  assert.equal(withShekel.length, 4);
  for (const f of withShekel) assert.match(f, /-hebrew-wght-normal\.woff2/);
  for (const f of faces.filter((x) => x.includes('-latin-ext-wght-normal.woff2'))) assert.match(f, /U\+20A0-20A9,U\+20AB,/);
});
