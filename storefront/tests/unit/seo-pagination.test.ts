/** 2.141.1: a list's further page has its own canonical and hreflang (?page=N in every language); a card's picture whose words
 *  are only the product's name is decoration (the link says the name once) */
import test from 'node:test';
import assert from 'node:assert/strict';
import { withPage } from '../../src/lib/i18n/paths';
import { cardAlt } from '../../src/components/ui';
import { he } from '../../src/lib/i18n/dict/he';
import { en } from '../../src/lib/i18n/dict/en';
import { ar } from '../../src/lib/i18n/dict/ar';

test('withPage: page 1 is unchanged', () => {
  const alt = { canonical: '/en/collections/x', languages: { he: '/collections/x', en: '/en/collections/x', 'x-default': '/collections/x' } };
  assert.deepEqual(withPage(alt, 1), alt);
});

test('withPage: page 2 — canonical and every language carry ?page=2', () => {
  const alt = { canonical: '/ar/collections/x', languages: { he: '/collections/x', en: '/en/collections/x', ar: '/ar/collections/x', 'x-default': '/collections/x' } };
  assert.deepEqual(withPage(alt, 2), {
    canonical: '/ar/collections/x?page=2',
    languages: { he: '/collections/x?page=2', en: '/en/collections/x?page=2', ar: '/ar/collections/x?page=2', 'x-default': '/collections/x?page=2' },
  });
});

test('withPage: one language (no languages map) — only the canonical', () => {
  assert.deepEqual(withPage({ canonical: '/collections/x' }, 3), { canonical: '/collections/x?page=3' });
});

test('pageN in three languages', () => {
  assert.equal(he.catalog.pageN(2), 'עמוד 2');
  assert.equal(en.catalog.pageN(2), 'Page 2');
  assert.equal(ar.catalog.pageN(2), 'صفحة 2');
});

test('cardAlt: the same words as the name are decoration; words of its own stay', () => {
  assert.equal(cardAlt('Natural Blush', 'Natural Blush'), '');
  assert.equal(cardAlt('  natural   blush ', 'Natural Blush'), '');
  assert.equal(cardAlt('', 'Natural Blush'), '');
  assert.equal(cardAlt(null, 'Natural Blush'), '');
  assert.equal(cardAlt('בקבוק פיגמנט ורוד על רקע לבן', 'Natural Blush'), 'בקבוק פיגמנט ורוד על רקע לבן');
});
