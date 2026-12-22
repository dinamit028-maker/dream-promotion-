import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOOKED_BY_MAX, bookedByProblem, cleanBookedBy, rememberName, whoBooked } from '../src/features/booking/booked-by';

test('2.148 who booked: required, one line, up to 40 characters', () => {
  assert.equal(bookedByProblem(''), 'כתבו מי קבע/ה את התור.');
  assert.equal(bookedByProblem('   \n '), 'כתבו מי קבע/ה את התור.');
  assert.equal(bookedByProblem('דנה'), null);
  assert.equal(bookedByProblem('א'.repeat(BOOKED_BY_MAX)), null);
  assert.match(bookedByProblem('א'.repeat(BOOKED_BY_MAX + 1)) ?? '', /ארוך מדי/);
  assert.equal(cleanBookedBy('  דנה \n  לוי\t'), 'דנה לוי');
});

test('2.148 the names of this tablet: newest first, no repeats, at most 8', () => {
  let l: string[] = [];
  for (const n of ['דנה', 'מיטל', 'גל', ' דנה ']) l = rememberName(l, n);
  assert.deepEqual(l, ['דנה', 'גל', 'מיטל']);
  assert.deepEqual(rememberName(l, ''), l);
  for (let i = 0; i < 12; i++) l = rememberName(l, `n${i}`);
  assert.equal(l.length, 8);
  assert.equal(l[0], 'n11');
  assert.deepEqual(rememberName(['Dana'], 'dana'), ['dana']);
});

test('2.148 the history: "אופיס (דנה)"', () => {
  assert.equal(whoBooked('אופיס', 'דנה'), 'אופיס (דנה)');
  assert.equal(whoBooked('אופיס', null), 'אופיס');
  assert.equal(whoBooked('', 'דנה'), 'דנה');
});

test('2.148 after review: control characters from a pasted name are cleaned like the database asks', () => {
  assert.equal(cleanBookedBy('דנה\u0085לוי\u0007'), 'דנה לוי');
  assert.equal(cleanBookedBy('\u2028דנה\u2029'), 'דנה');
  assert.equal(bookedByProblem('\u0007\u0085'), 'כתבו מי קבע/ה את התור.');
});
