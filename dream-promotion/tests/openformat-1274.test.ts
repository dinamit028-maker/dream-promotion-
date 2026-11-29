/**
 * 2.124.1 — D110 1274 "מזהה סניף/ענף למסמך בסיס" X(7), positions 312–318 (horaot-131.pdf §4.4, p. 13; clarification 3, p. 21).
 * The Tax Authority's simulator (29.11.2026, input 291120261141, sample-books of 2.124.0) refused every D110 without it in a
 * business with 1034 = 1 ("שדה חובה, חייב להכיל ערך" — lines with no base document). From 2.124.1, with 1034 = 1: the base
 * document's branch, else the document's own (= 1270); with 1034 = 0: empty, exactly as before. Demo data only.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOpenFormat, type BranchInfo, type Doc } from '../src/features/documents/openformat';

const biz = { dealerNumber: '000000109', name: 'עסק דמו' };
const sw = { regNumber: '00000000', name: 'Dream Promotion', version: '2.124.1', vendorVat: '000000109', vendorName: 'Dream Promotion' };
const at = { from: '2026-11-01', to: '2026-11-30', startedAt: '2026-11-29T08:00:00Z', id: '123456789012345' };
const col = (s: string, a: number, z: number) => s.slice(a - 1, z);
const BR: BranchInfo = { perLocation: true, businessId: 'biz', codes: new Map([['biz', '01'], ['loc2', '02']]) };
const line = { name: 'טיפול', qty: 1, unitPriceExVat: 100, discountExVat: 0, totalExVat: 100, vatRate: 18, kind: 1 as const };
const mk = (docType: number, docNumber: number, locationId: string, more: Partial<Doc> = {}): Doc => ({
  docType, docNumber, linkNo: docNumber % 1000, issuedAt: '2026-11-10T08:00:00Z', docDate: '2026-11-10', customerName: 'לקוח דמו', issuedBy: '',
  beforeDiscount: 100, discount: 0, afterDiscount: 100, vatAmount: 18, total: 118, lines: [line], payments: [], locationId, ...more,
});
const docs = [
  mk(305, 2000001, 'loc2'),                                                     // no base, location 02
  mk(305, 1000001, 'biz'),                                                      // no base, the main location 01
  mk(330, 1000002, 'biz', { baseDocType: 305, baseDocNumber: 2000001 }),        // base of 02, issued at 01
];
const d110 = (f: { bkmv: string }) => f.bkmv.split('\r\n').filter((r) => r.startsWith('D110'));
const by = (f: { bkmv: string }, n: string) => d110(f).find((r) => col(r, 26, 45).trim() === n)!;

test('1034 = 1: 1274 on every D110 — the base\'s branch when there is a base, else the document\'s own (= 1270)', () => {
  const f = buildOpenFormat(biz, sw, docs, { ...at, branches: BR });
  assert.equal(col(f.ini, 420, 420), '1');
  assert.equal(col(by(f, '02000001'), 312, 318), '02     ', 'no base — its own branch');
  assert.equal(col(by(f, '01000001'), 312, 318), '01     ', 'no base — its own branch (the main location)');
  assert.equal(col(by(f, '01000002'), 312, 318), '02     ', 'a base of 02 — the base\'s, not its own 01');
  assert.equal(col(by(f, '01000002'), 290, 296), '01     ', '1270 stays its own');
  for (const r of d110(f)) { assert.equal(r.length, 339); assert.notEqual(col(r, 312, 318).trim(), ''); assert.match(col(r, 297, 304), /^\d{8}$/, '1272 the date'); }
  // a base whose branch is not known (the old series, not in the file, no lookup): the document's own — never empty
  const old = buildOpenFormat(biz, sw, [mk(330, 2000002, 'loc2', { baseDocType: 305, baseDocNumber: 5 })], { ...at, branches: BR });
  assert.equal(col(by(old, '02000002'), 312, 318), '02     ');
});

test('1034 = 0 (no branches, or not numbering per location): 1270 and 1274 empty, exactly as before', () => {
  for (const branches of [null, { ...BR, perLocation: false }]) {
    const f = buildOpenFormat(biz, sw, docs, { ...at, branches });
    assert.equal(col(f.ini, 420, 420), '0');
    for (const r of d110(f)) assert.equal(col(r, 290, 296) + col(r, 312, 318), ' '.repeat(14));
  }
});
