/**
 * 2.140: the /api/ai task "storeTranslate" end to end, with a fake provider (the route's test seam __DP_TEST_AI_FETCH__ — the
 * Anthropic client's HTTP; no network, no key of anyone): the request is cleaned before anything is spent, the prompt carries the
 * texts, the glossary and the rules, and every returned key is checked (an unknown key dropped, a lost link / token refused, a
 * value longer than its field refused — never cut; an answer cut by the output budget gets its own code). No database env: the quota runs its local path, as in every other route test. Fictitious data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

let reply: unknown = {};
let calls: { model: string; max_tokens: number; prompt: string }[] = [];
let status = 200;
let stopReason = 'end_turn';

before(() => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  (globalThis as any).__DP_TEST_AI_FETCH__ = async (_url: string, init: { body: string }) => {
    const body = JSON.parse(String(init.body));
    calls.push({ model: body.model, max_tokens: body.max_tokens, prompt: body.messages[0].content });
    if (status !== 200) return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }), { status, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: stopReason, stop_sequence: null,
      content: [{ type: 'text', text: typeof reply === 'string' ? reply : `Here you go:\n${JSON.stringify(reply)}` }],
      usage: { input_tokens: 100, output_tokens: 50 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
});
after(() => { delete (globalThis as any).__DP_TEST_AI_FETCH__; });

const post = async (payload: unknown, task = 'storeTranslate') => {
  const { POST } = await import('../src/app/api/ai/route');
  const res = await POST(new Request('http://localhost/api/ai', { method: 'POST', body: JSON.stringify({ task, payload }) }));
  return { status: res.status, body: await res.json() as any };
};

test('storeTranslate: the answer is checked key by key — unknown keys dropped, a lost link / token refused, too long refused', async () => {
  calls = []; status = 200;
  reply = {
    'item.name.0': 'Clay mug',
    'item.description.1': 'Handmade. [Details](/pages/other)',   // the link's target changed
    'page.body.2': '## About\nWe are {legal_name}.',
    'menu.3': 'A very long menu link name that goes well past forty characters',
    'store.name.99': 'Not asked',
  };
  const r = await post({ lang: 'en', source: 'he', glossary: { צבע: 'Color' },
    fields: { 'item.name.0': 'כוס חרס', 'item.description.1': 'עבודת יד. [לפרטים](/pages/about)', 'page.body.2': '## עלינו\nאנחנו {legal_name}.', 'menu.3': 'חנות' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.translations, { 'item.name.0': 'Clay mug', 'page.body.2': '## About\nWe are {legal_name}.', });
  assert.deepEqual(r.body.rejected, { 'item.description.1': 'url', 'menu.3': 'too_long' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].max_tokens, 8000);
  const p = calls[0].prompt;
  assert.match(p, /from Hebrew into English/);
  assert.match(p, /צבע → Color/);
  assert.match(p, /never change the target/);
  assert.match(p, /\{email\}/);
  assert.match(p, /no medical or health claims/);
  // each field's limit goes to the model (from our keys)
  assert.ok(p.includes(JSON.stringify({ 'item.name.0': 80, 'item.description.1': 5000, 'page.body.2': 30000, 'menu.3': 40 })), p);
  assert.match(p, /never stop in the middle of a word/);
  assert.ok(p.includes(JSON.stringify({ 'item.name.0': 'כוס חרס', 'item.description.1': 'עבודת יד. [לפרטים](/pages/about)', 'page.body.2': '## עלינו\nאנחנו {legal_name}.', 'menu.3': 'חנות' })));
});

test('storeTranslate: Arabic asks for Modern Standard Arabic with Western digits', async () => {
  calls = []; status = 200; reply = { 'collection.title.0': 'كريمات' };
  const r = await post({ lang: 'ar', source: 'he', fields: { 'collection.title.0': 'קרמים' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.translations, { 'collection.title.0': 'كريمات' });
  assert.match(calls[0].prompt, /Western digits/);
});

test('storeTranslate: a bad request is refused before the provider is called (nothing spent)', async () => {
  calls = []; status = 200;
  for (const payload of [
    { lang: 'he', source: 'en', fields: { 'item.name.0': 'x' } },
    { lang: 'en', source: 'he', fields: { 'orders.total.0': 'x' } },
    { lang: 'en', source: 'he', fields: {} },
    { lang: 'en', source: 'en', fields: { 'item.name.0': 'x' } },
  ]) {
    const r = await post(payload);
    assert.equal(r.status, 400, JSON.stringify(payload));
    assert.equal(r.body.code, 'bad_request');
  }
  assert.equal(calls.length, 0);
});

test('storeTranslate: not JSON back → 502 invalid_json; the provider failing → 500 (the browser fails that batch only)', async () => {
  calls = []; status = 200; reply = 'Sorry, I cannot.';
  const a = await post({ lang: 'en', source: 'he', fields: { 'item.name.0': 'כוס' } });
  assert.equal(a.status, 502);
  assert.equal(a.body.code, 'invalid_json');
  status = 400;
  const b = await post({ lang: 'en', source: 'he', fields: { 'item.name.0': 'כוס' } });
  assert.equal(b.status, 500);
  status = 200;
});

test('storeTranslate: an answer cut by the output budget (max_tokens) — its own code, not "invalid JSON"', async () => {
  calls = []; status = 200; stopReason = 'max_tokens'; reply = '{"item.name.0": "Clay m';
  try {
    const r = await post({ lang: 'en', source: 'he', fields: { 'item.name.0': 'כוס חרס' } });
    assert.equal(r.status, 422);
    assert.equal(r.body.code, 'answer_too_long');
  } finally { stopReason = 'end_turn'; }
});
