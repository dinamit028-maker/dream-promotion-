/** QA of 2.160.0: the similar-name hint on the ways Hebrew names are really typed (niqqud, hyphens, geresh). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normName, similarService } from '../src/features/booking/service-names';

const list = [{ id: '1', name: 'לייזר פנים', active: true }, { id: '2', name: 'מיקרו־בליידינג', active: true }, { id: '3', name: "ג'ל לציפורניים", active: true }, { id: '4', name: 'גב', active: false }];
const hit = (n: string, except?: string) => similarService(n, list, except)?.id ?? null;

test('niqqud, maqaf, hyphens, dashes and double spaces are the same name', () => {
  for (const n of ['לַיְיזֶר פָּנִים', 'לייזר־פנים', 'לייזר-פנים', 'לייזר — פנים', 'לייזר – פנים', '  לייזר   פנים ', 'לייזרפנים']) assert.equal(hit(n), '1', n);
  for (const n of ['מיקרובליידינג', 'מיקרו בליידינג', 'מיקרו-בליידינג']) assert.equal(hit(n), '2', n);
});
test('geresh typed as apostrophe or ׳', () => {
  assert.equal(hit('ג׳ל לציפורניים'), '3');
  assert.equal(normName('ג׳ל'), normName("ג'ל"));
});
test('a short name is not "contained", an exact one is (hidden too); the renamed service is not its own duplicate; nothing for punctuation only', () => {
  assert.equal(hit('גב'), '4');
  assert.equal(hit('גבות'), null);
  assert.equal(hit('לייזר פנים', '1'), null);
  assert.equal(hit(' - '), null);
});
