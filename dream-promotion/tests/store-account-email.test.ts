import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountCodeEmail, accountLang } from '../src/features/store/account-email';

test('account code email (2.145): the code, the store, its language, escaped, no link', () => {
  const m = accountCodeEmail('<Shop> & Co', '012345', 'he');
  assert.ok(m.text.includes('012345'));
  assert.ok(m.html.includes('&lt;Shop&gt; &amp; Co'));
  assert.ok(!m.html.includes('<Shop>'));
  assert.ok(m.html.includes('dir="rtl"'));
  assert.ok(accountCodeEmail('S', '111111', 'en').html.includes('dir="ltr"'));
  assert.doesNotMatch(m.text, /https?:/);
});
test('account code email: Hebrew by default; a store name never breaks the subject', () => {
  assert.equal(accountLang('fr'), 'he');
  assert.equal(accountLang('ar'), 'ar');
  assert.doesNotMatch(accountCodeEmail('A\r\nBcc: x@y.z', '111111', 'en').subject, /[\r\n]/);
});
