import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanOrders, codeHash, CODE_RE, isSession, newCode, newSession, normEmail, sessionHash } from '../../src/lib/account';

test('account: normalizes emails and refuses what is not one', () => {
    assert.equal(normEmail('  Dana@Example.COM '), 'dana@example.com');
    assert.equal(normEmail('\u200fdana@example.com'), 'dana@example.com');
    assert.equal(normEmail('dana@'), null);
    assert.equal(normEmail('a b@example.com'), null);
    assert.equal(normEmail(5), null);
  });
test('account: makes 6-digit codes and 43-char sessions', () => {
    for (let i = 0; i < 50; i++) assert.equal(CODE_RE.test(newCode()), true);
    const s = newSession();
    assert.equal(isSession(s), true);
    assert.equal(isSession('short'), false);
    assert.notEqual(newSession(), s);
  });
test('account: hashes bind the store and the email', () => {
    const a = codeHash('s1', 'a@example.com', '123456');
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.notEqual(codeHash('s2', 'a@example.com', '123456'), a);
    assert.notEqual(codeHash('s1', 'b@example.com', '123456'), a);
    assert.notEqual(sessionHash('x'), sessionHash('y'));
  });
test('account: cleanOrders keeps only well-formed rows', () => {
    const out = cleanOrders({ ok: true, orders: [
      { id: 'o1', number: 7, created_at: '2026-12-01T10:00:00Z', status: 'shipped', total: 120, currency: 'ILS', is_test: true, items: 2 },
      { id: 5, number: 8, created_at: 'x' }, null, 'bad',
    ] });
    assert.deepEqual(out, [{ id: 'o1', number: 7, created_at: '2026-12-01T10:00:00Z', status: 'shipped', total: 120, currency: 'ILS', is_test: true, items: 2 }]);
    assert.deepEqual(cleanOrders(null), []);
  });

