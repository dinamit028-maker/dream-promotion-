/**
 * 2.140 QA — gaps named by the builder, at the server's door (/api/ai, task storeTranslate) with a fake provider:
 *   - a translation that drops or alters a URL, an email, a {placeholder}, a ::: block, a "##" heading or a [bracket] is refused (left empty);
 *   - an unknown key (and a key outside its pattern) is never answered; a target language other than en / ar is refused before the provider is called;
 *   - the fill functions never overwrite a field whose Hebrew changed meanwhile or that was typed meanwhile.
 * Fictitious data only (example.test).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fillEntity, fillMenu, fillTheme, themeTexts } from '../src/features/store/site-translate';
import { draftOf } from '../src/features/store/theme-fields';

let reply: unknown = {};
let calls: number = 0;

before(() => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
  (globalThis as any).__DP_TEST_AI_FETCH__ = async (_url: string, init: { body: string }) => {
    calls++;
    const body = JSON.parse(String(init.body));
    return new Response(JSON.stringify({
      id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null,
      content: [{ type: 'text', text: JSON.stringify(reply) }], usage: { input_tokens: 10, output_tokens: 10 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
});
after(() => { delete (globalThis as any).__DP_TEST_AI_FETCH__; });

const post = async (payload: unknown) => {
  const { POST } = await import('../src/app/api/ai/route');
  const res = await POST(new Request('http://localhost/api/ai', { method: 'POST', body: JSON.stringify({ task: 'storeTranslate', payload }) }));
  return { status: res.status, body: await res.json() as any };
};

test('the server refuses a translation that dropped or altered a URL, an email, a {token}, a ::: block, a ## heading or a [bracket]', async () => {
  const fields = {
    'page.body.0': 'לאתר: https://shop.example.test/a ועוד',
    'page.body.1': 'כתבו ל-hello@example.test בכל שאלה',
    'page.body.2': 'שלום {email} ו-{phone}',
    'page.body.3': ':::cards\nאחד | שניים\n:::\nסוף',
    'page.body.4': '## כותרת\nטקסט\n### משנה',
    'page.body.5': 'מחזירים תוך [14 יום — לעדכן].',
    'page.body.6': 'קראו [עוד](/pages/about) כאן',
    'page.body.7': 'טקסט רגיל בלי כלום',
  };
  reply = {
    'page.body.0': 'Visit: https://shop.example.test/b and more',          // URL altered
    'page.body.1': 'Write to us with any question',                         // email dropped
    'page.body.2': 'Hello {email} and {mobile}',                            // token altered
    'page.body.3': ':::cards\nOne\n:::\nEnd',                              // "a | b" lost
    'page.body.4': '## Title\nText\nSub-heading',                           // ### heading dropped
    'page.body.5': 'Returns within 14 days.',                               // [bracket] dropped
    'page.body.6': 'Read [more](/pages/other) here',                        // link target changed
    'page.body.7': 'Plain text with nothing',                               // fine
  };
  const r = await post({ lang: 'en', source: 'he', fields });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.translations, { 'page.body.7': 'Plain text with nothing' });
  assert.deepEqual(r.body.rejected, {
    'page.body.0': 'url', 'page.body.1': 'url', 'page.body.2': 'token', 'page.body.3': 'block', 'page.body.4': 'heading', 'page.body.5': 'placeholder', 'page.body.6': 'url',
  });
});

test('the server keeps a translation that kept all of them (reordered words are fine)', async () => {
  reply = {
    'page.body.0': 'See https://shop.example.test/a and hello@example.test — {email}\n## Title\n:::cards\nOne | Two\n:::\n[Returns in 14 days — to update] [more](/pages/about)',
  };
  const r = await post({ lang: 'ar', source: 'he', fields: { 'page.body.0': 'ראו https://shop.example.test/a ו-hello@example.test — {email}\n## כותרת\n:::cards\nאחד | שניים\n:::\n[החזרה תוך 14 יום — לעדכן] [עוד](/pages/about)' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rejected, {}, JSON.stringify(r.body.rejected));
  assert.equal(Object.keys(r.body.translations).length, 1);
});

test('unknown keys the model invents are dropped; keys outside the patterns are refused before the provider is called', async () => {
  calls = 0;
  reply = { 'item.name.0': 'Mug', 'item.secret.1': 'x', 'store.slug.2': 'x', 'sales.total.3': 'x' };
  const ok = await post({ lang: 'en', source: 'he', fields: { 'item.name.0': 'ספל' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body.translations), ['item.name.0'], 'only the asked key comes back');
  assert.equal(calls, 1);
  for (const key of ['item.secret.1', 'store.slug.2', 'sales.total.3', 'item.name', 'item.name.x', 'theme.t.99999.1', 'menu', '__proto__']) {
    const sent: number = calls;
    const r = await post({ lang: 'en', source: 'he', fields: { 'item.name.0': 'ספל', [key]: 'טקסט' } });
    assert.equal(r.status, 400, key);
    assert.equal(calls, sent, `${key}: nothing sent to the provider`);
  }
});

test('a target language other than en / ar is refused, and nothing is spent', async () => {
  calls = 0;
  for (const lang of ['he', 'fr', 'EN', 'en ', '', null, undefined, 7, ['en']]) {
    const r = await post({ lang, source: 'he', fields: { 'item.name.0': 'ספל' } });
    assert.equal(r.status, 400, String(lang));
    assert.equal(r.body.code, 'bad_request');
  }
  assert.equal(calls, 0);
});

test('mid-run: a Hebrew text changed after the plan is never filled — menu, design draft and an entity typed meanwhile', () => {
  // a menu link whose words changed, and one that was typed in the language meanwhile
  const links = [{ label: 'חנות חדשה' }, { label: 'צרו קשר', t: { en: 'Contact (typed)' } }, { label: 'אודות' }];
  const m = fillMenu(links, 'en', { 0: 'Shop', 1: 'Contact us', 2: 'About' }, { 0: 'חנות', 1: 'צרו קשר', 2: 'אודות' });
  assert.deepEqual(m.filled, ['2']);
  assert.deepEqual(m.links[0], { label: 'חנות חדשה' }, 'the changed link is untouched');
  assert.deepEqual(m.links[1].t, { en: 'Contact (typed)' }, 'the typed words are kept');
  assert.deepEqual(m.links[2].t, { en: 'About' });

  // an entity: a field typed meanwhile is kept, the rest filled; a page is never published without title and body
  const e = fillEntity('item', { en: { name: 'Typed' } }, 'en', { name: 'AI name', description: 'AI description' });
  assert.deepEqual(e.filled, ['description']);
  assert.equal(e.tr.en!.name, 'Typed');

  // the design: the section's Hebrew title changed after the plan → stale, not filled
  const d = draftOf('kit', { sections: [{ id: 'hero', type: 'hero', hidden: false, settings: { title: 'כותרת חדשה', subtitle: 'משנה' } }] });
  const texts = themeTexts(d, 'en');
  const title = texts.find((t) => t.path === JSON.stringify(['s', 'hero', 'title']))!;
  const sub = texts.find((t) => t.path === JSON.stringify(['s', 'hero', 'subtitle']))!;
  assert.ok(title && sub);
  const r = fillTheme(d, 'en', { [title.path]: 'Old title', [sub.path]: 'Subtitle' }, { [title.path]: 'כותרת ישנה', [sub.path]: sub.source });
  assert.deepEqual(r.stale, [title.path]);
  assert.deepEqual(r.filled, [sub.path]);
  const i18n = (r.draft as any).i18n?.en?.sections?.hero ?? {};
  assert.equal(i18n.title, undefined, 'the changed title got no English');
  assert.equal(i18n.subtitle, 'Subtitle');
});
