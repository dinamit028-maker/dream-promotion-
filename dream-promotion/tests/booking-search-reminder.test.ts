import { test } from 'node:test';
import assert from 'node:assert/strict';
import { apptPhone, reminderFor, reminderText } from '../src/features/booking/slots';
import { apptMatches, apptOr, apptSearch, leadOr, likeRegex, nameWords, phoneCore, searchSince, searchWhen } from '../src/features/booking/appt-search';

// ---------- 2.125.0: the appointment reminder — the owner's wording, line for line ----------

// the owner's example, with the last line for both genders (the owner, 30.11.2026)
const OWNER_EXAMPLE = 'היי דנה ❤️\nתזכורת לתור שלך למיקרובליידינג ביום שני, 30.11, בשעה 15:00 ב־SAGABOT\nבכתובת אמיר גלבוע 18 תל אביב\nאשר/י בבקשה';

test('reminder: the owner\'s example, character for character (winter time, +02:00)', () => {
  const t = reminderText({ name: 'דנה כהן', service: 'מיקרובליידינג', start: '2026-11-30T13:00:00.000Z', business: 'SAGABOT', address: 'אמיר גלבוע 18 תל אביב' });
  assert.equal(t, OWNER_EXAMPLE);
  assert.equal(t.split('\n').length, 4);
  assert.ok(t.includes('❤️'), 'the red heart with its emoji selector');
  assert.ok(t.includes('ב־SAGABOT'), 'a maqaf (U+05BE) after ב, not a hyphen');
});

test('reminder from the screen: the booking page\'s address, else the business details\' city field, else no "בכתובת" line', () => {
  const a = { name: 'דנה כהן', serviceName: 'מיקרובליידינג', start: '2026-11-30T13:00:00.000Z' };
  const brand = { name: 'מותג', city: 'אמיר גלבוע 18 תל אביב' };   // the "עיר" field holds the full address (the owner's business)
  assert.equal(reminderFor(a, { title: 'SAGABOT', address: 'אמיר גלבוע 18 תל אביב' }, { name: 'מותג' }), OWNER_EXAMPLE, 'the booking page\'s address');
  assert.equal(reminderFor(a, { title: 'SAGABOT', address: '' }, brand), OWNER_EXAMPLE, 'none on the booking page — the city field');
  assert.equal(reminderFor(a, { title: 'SAGABOT' }, brand), OWNER_EXAMPLE);
  assert.ok(reminderFor(a, { title: 'SAGABOT', address: 'רחוב א 1' }, brand).includes('\nבכתובת רחוב א 1\n'), 'the booking page\'s first');
  for (const city of [undefined, '', '  ']) {
    const t = reminderFor(a, { title: 'SAGABOT', address: ' ' }, { name: 'מותג', city });
    assert.ok(!t.includes('בכתובת'), `both empty (${JSON.stringify(city)})`);
    assert.equal(t.split('\n').length, 3);
  }
  const none = reminderFor(a, null, { name: 'קליניקה לדוגמה' });   // nothing saved yet: the brand's name, no address
  assert.ok(none.includes('ב־קליניקה לדוגמה') && !none.includes('בכתובת'));
  assert.ok(reminderFor(a, { title: '  ', address: '' }, { name: 'קליניקה לדוגמה' }).includes('ב־קליניקה לדוגמה'), 'an empty title — the brand');
});

test('reminder: the last line is for both genders', () => {
  const t = reminderText({ name: 'דנה', service: 'x', start: '2026-11-30T13:00:00Z', business: 'b' });
  assert.equal(t.split('\n').at(-1), 'אשר/י בבקשה');
});

test('reminder: no address — no "בכתובת" line', () => {
  for (const address of [undefined, '', '   ']) {
    const t = reminderText({ name: 'דנה', service: 'מיקרובליידינג', start: '2026-11-30T13:00:00.000Z', business: 'SAGABOT', address });
    assert.equal(t, 'היי דנה ❤️\nתזכורת לתור שלך למיקרובליידינג ביום שני, 30.11, בשעה 15:00 ב־SAGABOT\nאשר/י בבקשה');
    assert.ok(!t.includes('בכתובת'));
  }
});

test('reminder: no name — "היי ❤️" with one space; only the first name of a full one', () => {
  for (const name of ['', '  ', '\n']) {
    const t = reminderText({ name, service: 'לייזר', start: '2026-11-30T13:00:00.000Z', business: 'קליניקה', address: '' });
    assert.ok(t.startsWith('היי ❤️\n'), JSON.stringify(t));
    assert.ok(!t.includes('  '), 'never a double space');
  }
  assert.ok(reminderText({ name: '  מאיה   בת-אל  לוי ', service: 'x', start: '2026-11-30T13:00:00Z', business: 'b' }).startsWith('היי מאיה ❤️\n'));
});

test('reminder: no treatment / no business name — the line still reads', () => {
  const t = reminderText({ name: 'דנה', service: '', start: '2026-11-30T13:00:00Z', business: '' });
  assert.equal(t.split('\n')[1], 'תזכורת לתור שלך ביום שני, 30.11, בשעה 15:00');
});

test('reminder: the day, the date and the hour are Israel\'s — across midnight, in summer and winter time', () => {
  const line = (start: string) => reminderText({ name: 'דנה', service: 'לייזר', start, business: 'ק' }).split('\n')[1];
  // winter (+02:00): 22:30Z on Monday 30.11 is 00:30 on Tuesday 1.12 in Israel
  assert.equal(line('2026-11-30T22:30:00Z'), 'תזכורת לתור שלך ללייזר ביום שלישי, 01.12, בשעה 00:30 ב־ק');
  // and 21:59Z is still Monday 23:59
  assert.equal(line('2026-11-30T21:59:00Z'), 'תזכורת לתור שלך ללייזר ביום שני, 30.11, בשעה 23:59 ב־ק');
  // summer (+03:00): 21:15Z on Saturday 24.10 is Sunday 25.10 00:15 (the clocks go back only at 02:00 that night)
  assert.equal(line('2026-10-24T21:15:00Z'), 'תזכורת לתור שלך ללייזר ביום ראשון, 25.10, בשעה 00:15 ב־ק');
  // the last day of the year → 01.01, a Friday
  assert.equal(line('2026-12-31T22:05:00Z'), 'תזכורת לתור שלך ללייזר ביום שישי, 01.01, בשעה 00:05 ב־ק');
  // single digits padded: DD.MM and HH:MM
  assert.equal(line('2027-03-05T07:05:00Z'), 'תזכורת לתור שלך ללייזר ביום שישי, 05.03, בשעה 09:05 ב־ק');
});

test('reminder: the same text whatever the device\'s time zone', () => {
  const before = process.env.TZ;
  try {
    const texts = ['UTC', 'America/New_York', 'Asia/Tokyo'].map((tz) => {
      process.env.TZ = tz;
      return reminderText({ name: 'דנה', service: 'לייזר', start: '2026-11-30T22:30:00Z', business: 'ק', address: 'רחוב 1' });
    });
    assert.equal(new Set(texts).size, 1);
  } finally { if (before === undefined) delete process.env.TZ; else process.env.TZ = before; }
});

// ---------- 2.125.0: searching the appointments by customer ----------

const S = (q: string) => apptSearch(q)!;
const hit = (q: string, row: { name?: string; phone?: string }) => apptMatches(S(q), row);

test('search: too little typed is not a search', () => {
  for (const q of ['', '  ', 'ד', '05', '+9', '״', '--', '050', '+972', '972 5', '00972-5', '12']) assert.equal(apptSearch(q), null, q);
  assert.ok(apptSearch('דנ'));
  assert.ok(apptSearch('0501'), '3 digits after the 0');
  assert.ok(apptSearch('+972 501'));
  assert.ok(apptSearch('123'), 'no prefix: 3 digits');
});

test('search by name: the first name, the full name, a piece of either, any order', () => {
  const row = { name: 'דנה כהן' };
  for (const q of ['דנה', 'דנ', 'כהן', 'נה כה', 'דנה כהן', 'כהן דנה', '  דנה   כהן ', 'דנה-כהן', 'דנה־כהן', 'דנה – כהן']) assert.ok(hit(q, row), q);
  for (const q of ['דנית', 'כהנא', 'דנה לוי', 'רונית']) assert.ok(!hit(q, row), q);
  assert.ok(hit('ליאת', { name: 'ליאת בן-דוד' }));
  assert.ok(hit('בן דוד', { name: 'ליאת בן-דוד' }), 'a dash in the name is a space in the search');
  assert.ok(hit('dana', { name: 'Dana Cohen' }), 'Latin — not case-sensitive');
});

test('search by name: geresh and gershayim, niqqud and direction marks', () => {
  assert.ok(hit("ג'ני", { name: 'ג׳ני לוי' }));
  assert.ok(hit('ג׳ני', { name: "ג'ני לוי" }));
  assert.ok(hit('שִׁירָה', { name: 'שירה מ.' }), 'niqqud dropped');
  assert.ok(hit('‏דנה‎', { name: 'דנה כהן' }), 'direction marks dropped');
  assert.ok(hit('דנה ל.', { name: 'דנה ל.' }), 'a dot typed is a separator, still found');
});

test('search: nothing typed can reach PostgREST\'s or() or the like pattern', () => {
  assert.deepEqual(nameWords('a,b(c)d%e*f\\g:h.i'), ['a', 'bcdefg', 'h', 'i']);
  for (const q of ['a,b', 'x(y)', 'דנה.כהן', 'דנה:כהן', '%_*\\']) assert.ok(!/[(),\\*]/.test((apptSearch(q)?.names ?? []).join('').replace(/%/g, '')), q);
  const s = S('דנה,כהן)');
  assert.ok(!apptOr(s).includes(')') && apptOr(s).split(',').every((p) => p.startsWith('name.ilike.%')));
  assert.deepEqual(S('דנה כהן').names.sort(), ['%דנה%כהן%', '%כהן%דנה%']);
  assert.equal(S('א ב ג').names.length, 6, '3 words — every order');
  assert.equal(S('א ב ג ד').names.length, 1, '4 words and more — as typed');
});

test('search by phone: spaces, dashes and the 0 / 972 / +972 / 00972 prefix ignored', () => {
  assert.equal(phoneCore('050-123-4567'), '501234567');
  assert.equal(phoneCore('+972 50 123 4567'), '501234567');
  assert.equal(phoneCore('00972501234567'), '501234567');
  assert.equal(phoneCore('972501234567'), '501234567');
  const stored = ['0501234567', '050-1234567', '050 123 4567', '+972-50-123-4567', '972501234567', '(050) 123-4567'];
  for (const q of ['0501234567', '050-1234567', '+972501234567', '972 50 1234567', '00972-50-1234567', '1234567', '4567', '050-12', '+972 50-1']) {
    for (const phone of stored) assert.ok(hit(q, { phone }), `${q} ~ ${phone}`);
  }
  for (const q of ['0521234567', '9999', '0501234568']) assert.ok(!hit(q, { phone: '050-1234567' }), q);
  assert.equal(S('050-1234567').names.length, 0, 'digits only — a phone, not a name');
});

test('search by phone: the database\'s regex says what apptMatches says', () => {
  const stored = ['0501234567', '050-1234567', '+972 50 123 4567', '052-7654321', '', '03-5551234'];
  for (const q of ['050-1234567', '+972 50 123', '4567', '052765', '03 555']) {
    const s = S(q), res = s.phones.map((r) => new RegExp(r, 'i'));
    for (const phone of stored) assert.equal(res.some((re) => re.test(phone)), apptMatches(s, { phone }), `${q} ~ "${phone}"`);
  }
  assert.ok(apptOr(S('050-1234567'), ['a', 'b']).endsWith(',lead_id.in.(a,b)'));
  assert.equal(leadOr(S('050-1234567')), S('050-1234567').phones.map((r) => `phone.imatch.${r}`).join(','));
  for (const r of S('+972 50 123').phones) assert.ok(!/[(),|]/.test(r), `no character PostgREST's or() reads: ${r}`);
});

test('search: the like pattern is what Postgres\'s ilike does (% any, _ one character)', () => {
  assert.ok(likeRegex('%ג_ני%').test('ג׳ני'));
  assert.ok(likeRegex('%ג_ני%').test("ג'ני"));
  assert.ok(!likeRegex('%ג_ני%').test('גני'));
  assert.ok(likeRegex('%a.b%').test('xa.by') && !likeRegex('%a.b%').test('axb'));
});

test('search by phone: a prefix typed (0 / 972 / +972 / 00972) — the number starts with it; without — anywhere', () => {
  const stored = ['050-1234567', '+972 50 123 4567', '00972 50 1234567', '(050) 123-4567', '052-0501111', '+1 0501 222', '03-5501234'];
  const found = (q: string) => stored.filter((phone) => hit(q, { phone }));
  const all4 = ['050-1234567', '+972 50 123 4567', '00972 50 1234567', '(050) 123-4567'];
  assert.deepEqual(found('0501'), all4, '"0501" — numbers starting 050-1, not 052-0501111 / 03-5501234');
  assert.deepEqual(found('+972 501'), all4);
  assert.deepEqual(found('972501'), all4);
  assert.deepEqual(found('501'), [...all4, '052-0501111', '+1 0501 222', '03-5501234'], 'no prefix — anywhere');
  for (const q of ['0501', '+972 501', '501']) {
    const s = S(q), res = s.phones.map((r) => new RegExp(r, 'i'));
    for (const phone of stored) assert.equal(res.some((re) => re.test(phone)), apptMatches(s, { phone }), `regex = TS: ${q} ~ "${phone}"`);
  }
});

test('search by name: comma, period and colon split words (QA)', () => {
  assert.deepEqual(nameWords('דנה,לוי'), ['דנה', 'לוי']);
  assert.deepEqual(nameWords('דנה.כהן'), ['דנה', 'כהן']);
  assert.deepEqual(nameWords('דנה: כהן'), ['דנה', 'כהן']);
  assert.ok(hit('דנה,כהן', { name: 'דנה כהן' }) && hit('כהן.דנה', { name: 'דנה כהן' }));
  assert.ok(!hit('דנה,לוי', { name: 'דנה כהן' }));
});

test('search: "upcoming" from an hour ago — one that is on now stays there', () => {
  const now = Date.parse('2026-11-30T10:40:00Z');
  const since = searchSince(now);
  assert.equal(since, '2026-11-30T09:40:00.000Z');
  assert.equal(searchWhen('2026-11-30T10:00:00.000Z', since), 'upcoming', 'started 40 minutes ago');
  assert.equal(searchWhen('2026-11-30T09:40:00Z', since), 'upcoming', 'exactly an hour ago');
  assert.equal(searchWhen('2026-11-30T09:39:00.000Z', since), 'past');
  assert.equal(searchWhen('2026-11-30T11:40:00+02:00', since), 'upcoming', 'any ISO form');
});

test('search by name: a word typed half-way finds the final letter too ("כהנ" → כהן), a whole word stays exact', () => {
  assert.ok(hit('כהנ', { name: 'דנה כהן' }));
  assert.ok(hit('כהנ', { name: 'רונית כהנא' }));
  assert.ok(!hit('כהן', { name: 'רונית כהנא' }), 'כהן is not כהנא');
  assert.ok(hit('אברהמ', { name: 'שרה אברהם' }));
  assert.ok(hit('מרימ', { name: 'מרים לוי' }));
  assert.ok(!hit('דנ', { name: 'דב לוי' }), 'a 2-letter word is not widened');
  assert.ok(!hit('כהנ', { name: 'רות כהה' }), 'only נ or ן — not any letter');
  assert.deepEqual(S('כהנ').names.sort(), ['%כהן%', '%כהנ%']);
  assert.equal(S('אברהמ כהנ').names.length, 4, 'only the last word gets the 2 forms: 2 forms × 2 orders');
  assert.ok(!S('אברהמ כהנ').names.some((p) => p.includes('אברהם')), 'not the first word');
  assert.equal(S('א ב כהנ').names.length, 12, '3 words: 6 orders × 2 forms of the last');
});

// ---------- 2.144.5: a phone added to the client card after the booking still gives the reminder ----------
test('apptPhone: the appointment\'s own phone first, else its client\'s, else empty', () => {
  const leads = [{ id: 'l1', phone: ' 050-1234567 ' }, { id: 'l2', phone: '' }, { id: 'l3', phone: null }];
  assert.equal(apptPhone({ phone: '052-0000000', leadId: 'l1' }, leads), '052-0000000', 'as booked');
  assert.equal(apptPhone({ phone: '', leadId: 'l1' }, leads), '050-1234567', 'added to the card later');
  assert.equal(apptPhone({ phone: '   ', leadId: 'l1' }, leads), '050-1234567', 'blank counts as none');
  assert.equal(apptPhone({ phone: null, leadId: 'l1' }, leads), '050-1234567');
  assert.equal(apptPhone({ phone: '', leadId: 'l2' }, leads), '');
  assert.equal(apptPhone({ phone: '', leadId: 'l3' }, leads), '');
  assert.equal(apptPhone({ phone: '', leadId: 'missing' }, leads), '');
  assert.equal(apptPhone({ phone: '', leadId: null }, leads), '', 'no client');
  assert.equal(apptPhone({ phone: '050-12', leadId: 'l1' }, leads), '050-1234567', 'a short number on the appointment gives way to the card');
  assert.equal(apptPhone({ phone: '050-12', leadId: 'l2' }, leads), '050-12', 'nothing better: kept as typed (call still shows it)');
  assert.equal(apptPhone({ phone: '', leadId: 'l1' }, new Map([['l1', '050-7654321']])), '050-7654321', 'a Map of the cards too');
});
