import test from 'node:test';
import assert from 'node:assert/strict';
import { telHref } from '../../src/lib/format';

test('2.140.5: a phone link works from abroad — an Israeli local number gets +972, others as written', () => {
  assert.equal(telHref('050-910-6969', 'IL'), 'tel:+972509106969');
  assert.equal(telHref('03-1234567', ''), 'tel:+97231234567');
  assert.equal(telHref('+972 50 910 6969', 'IL'), 'tel:+972509106969');
  assert.equal(telHref('+1 (212) 555-0100', 'US'), 'tel:+12125550100');
  assert.equal(telHref('0509106969', 'US'), 'tel:0509106969', 'another country: never guessed Israeli');
});
