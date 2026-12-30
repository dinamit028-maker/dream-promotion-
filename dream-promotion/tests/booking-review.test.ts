/** 2.166.0 — "⭐ בקשת ביקורת": the rules of review.ts, and the same link rule as the migration. Invented names and links. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_REVIEW_MESSAGE, REVIEW_LINK_TOKEN, REVIEW_SENT, reviewActivityBody, reviewButton, reviewMessageProblem, reviewSentAt, reviewText, reviewUrlProblem } from '../src/features/booking/review';

const URL = 'https://g.page/r/DemoReview123/review';

test('the link: empty is fine (no button); only one https address, no spaces, up to 500', () => {
  assert.equal(reviewUrlProblem(''), null);
  assert.equal(reviewUrlProblem(`  ${URL}  `), null);
  for (const bad of ['http://g.page/r/x', 'g.page/r/x', 'https://g.page/r/x y', 'javascript:alert(1)', 'https://', `https://x.example/${'a'.repeat(500)}`, 'https://a"b.example']) {
    assert.ok(reviewUrlProblem(bad), bad);
  }
});

test('the same link rule as the migration check', () => {
  const sql = readFileSync('supabase/migrations/20261230010100_booking_review_request.sql', 'utf8');
  assert.ok(sql.includes(String.raw`review_url ~ '^https://[^\s<>"]+$'`));
  assert.ok(sql.includes('length(review_url) <= 500 and length(review_message) <= 1000'));
  assert.equal(reviewMessageProblem('a'.repeat(1000)), null);
  assert.ok(reviewMessageProblem('a'.repeat(1001)));
});

test('the text: the link where {קישור} is (every place), else at the end; an empty text — the default', () => {
  assert.equal(reviewText(`היי ${REVIEW_LINK_TOKEN} תודה`, URL), `היי ${URL} תודה`);
  assert.equal(reviewText(`${REVIEW_LINK_TOKEN} ו-${REVIEW_LINK_TOKEN}`, URL), `${URL} ו-${URL}`);
  assert.equal(reviewText('תודה שהגעת', URL), `תודה שהגעת\n${URL}`);
  const d = reviewText('   ', URL);
  assert.ok(d.startsWith('אהובה, תודה שהגעת אליי') && d.includes(URL) && !d.includes(REVIEW_LINK_TOKEN));
  assert.ok(DEFAULT_REVIEW_MESSAGE.includes(REVIEW_LINK_TOKEN));
});

test('the button: only "הגיע/ה", a valid link, and a phone', () => {
  assert.equal(reviewButton({ status: 'done' }, URL, true), true);
  for (const s of ['booked', 'confirmed', 'no_show', 'cancelled']) assert.equal(reviewButton({ status: s }, URL, true), false, s);
  assert.equal(reviewButton({ status: 'done' }, '', true), false);
  assert.equal(reviewButton({ status: 'done' }, undefined, true), false);
  assert.equal(reviewButton({ status: 'done' }, 'http://x.example', true), false);
  assert.equal(reviewButton({ status: 'done' }, URL, false), false);
});

test('sent: the latest request of this client for THIS appointment (its service and start) — early, before it began, too; another appointment / client / activity — no', () => {
  const a = { leadId: 'L1', serviceName: 'טיפול פנים', start: '2026-12-30T12:00:00+00:00' };
  const mine = reviewActivityBody(a);
  assert.ok(mine.startsWith(`${REVIEW_SENT}: טיפול פנים · `));
  const other = reviewActivityBody({ ...a, start: '2027-01-15T12:00:00+00:00' });
  const acts = [
    { leadId: 'L1', body: mine, at: '2026-12-30T11:40:00.000Z' },            // the client came early: sent before the start
    { leadId: 'L1', body: mine, at: '2026-12-30T13:10:00.000Z' },
    { leadId: 'L1', body: other, at: '2027-01-15T13:00:00.000Z' },           // a later appointment of hers
    { leadId: 'L2', body: mine, at: '2026-12-30T14:00:00.000Z' },
    { leadId: 'L1', body: 'נשלחה תזכורת לתור', at: '2026-12-30T15:00:00.000Z' },
  ];
  assert.equal(reviewSentAt(acts, a), '2026-12-30T13:10:00.000Z');
  assert.equal(reviewSentAt(acts.slice(0, 1), a), '2026-12-30T11:40:00.000Z', 'came early — still sent');
  assert.equal(reviewSentAt(acts.slice(2), a), null, 'another appointment never counts');
  assert.equal(reviewSentAt(acts, { ...a, leadId: null }), null);
  assert.equal(reviewActivityBody({ serviceName: '', start: a.start }).startsWith(`${REVIEW_SENT}: טיפול · `), true);
});
