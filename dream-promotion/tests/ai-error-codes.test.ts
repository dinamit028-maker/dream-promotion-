/**
 * 2.149: an AI provider failure reaches the screen as a code that says what to fix (the reels studio showed "הפעולה נכשלה"
 * for two months while the key was refused — 22.12.2026). The /api/ai route end to end with a fake provider
 * (__DP_TEST_AI_FETCH__ — no network, no real key), and every code has a Hebrew sentence. Fictitious data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { aiErrorMessage, aiProviderCode } from '../src/lib/errors';
import { emptyBrand } from '../src/lib/store';

let status = 401;
let errorType = 'authentication_error';
let message = 'invalid x-api-key';

before(() => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  (globalThis as any).__DP_TEST_AI_FETCH__ = async () =>
    new Response(JSON.stringify({ type: 'error', error: { type: errorType, message } }), { status, headers: { 'content-type': 'application/json' } });
});
after(() => { delete (globalThis as any).__DP_TEST_AI_FETCH__; });

const post = async () => {
  const { POST } = await import('../src/app/api/ai/route');
  const res = await POST(new Request('http://localhost/api/ai', { method: 'POST',
    body: JSON.stringify({ task: 'storyboard', payload: { brand: { ...emptyBrand, name: 'סטודיו לדוגמה' }, brief: 'ריל קצר על קרם ידיים', duration: 15 } }) }));
  return { status: res.status, body: await res.json() as any };
};

test('/api/ai: the provider\'s refusal becomes a code that says what to fix', async () => {
  for (const [s, type, msg, code] of [
    [401, 'authentication_error', 'invalid x-api-key', 'ai_key_invalid'],
    [400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.', 'ai_no_credit'],
    [404, 'not_found_error', 'model: claude-old', 'ai_model_missing'],
    [529, 'overloaded_error', 'Overloaded', 'ai_overloaded'],
    [429, 'rate_limit_error', 'slow down', 'rate_limited'],
    [500, 'api_error', 'Internal server error', 'ai_error'],
  ] as const) {
    status = s; errorType = type; message = msg;
    const r = await post();
    assert.equal(r.status, 500, `${s}`);
    assert.equal(r.body.code, code, `${s} ${msg} → ${JSON.stringify(r.body)}`);
  }
});

test('aiProviderCode: by status, and by the words when the status says nothing', () => {
  assert.equal(aiProviderCode(401, ''), 'ai_key_invalid');
  assert.equal(aiProviderCode(403, 'permission_error'), 'ai_key_invalid');
  assert.equal(aiProviderCode(undefined, '401 invalid x-api-key'), 'ai_error', 'no status — not the provider, never a guess');
  assert.equal(aiProviderCode(undefined, 'billing overloaded'), 'ai_error');
  assert.equal(aiProviderCode(400, 'credit balance is too low'), 'ai_no_credit');
  assert.equal(aiProviderCode(undefined, 'fetch failed'), 'ai_error');
});

test('aiErrorMessage: every code the server sends has its own sentence — never the generic one', () => {
  const generic = aiErrorMessage('something_else');
  assert.equal(generic, 'הפעולה נכשלה. נסו שוב.');
  for (const code of ['ai_key_invalid', 'ai_no_credit', 'ai_model_missing', 'ai_overloaded', 'business_locked', 'view_only',
    'register_only', 'calendar_only', 'agenda_only', 'too_large', 'unavailable', 'quota_exceeded', 'no_api_key', 'rate_limited', 'invalid_json']) {
    const m = aiErrorMessage(code);
    assert.notEqual(m, generic, code);
    assert.match(m, /[א-ת]/, code);
  }
  assert.match(aiErrorMessage('ai_key_invalid'), /מפתח/);
});
