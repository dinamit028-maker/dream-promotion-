/**
 * 2.156.0 — employees' pay and clock link only through employees_pay() (migration 20261224009100), and before the
 * migration the old direct read. The screens never read those four columns from the table again.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EMPLOYEE_BASE_COLUMNS, EMPLOYEE_COLUMNS, loadEmployeePay, missingFunction, withPay } from '../src/features/attendance/employee-pay';
import { toEmployee } from '../src/features/attendance/people';

const PAY_COLS = ['hourly_rate', 'commission_service_pct', 'commission_product_pct', 'token'];
const client = (o: { rpc?: { data: any; error: any }; table?: (cols: string) => { data: any; error: any } }) => {
  const asked: string[] = [];
  return {
    asked,
    rpc: async (fn: string) => { asked.push(`rpc:${fn}`); return o.rpc ?? { data: [], error: null }; },
    from: (t: string) => ({ select: async (c: string) => { asked.push(`${t}:${c}`); return o.table ? o.table(c) : { data: [], error: null }; } }),
  };
};

test('the columns the screens read: none of the four the migration hides, all the rest of 5800', () => {
  for (const cols of [EMPLOYEE_COLUMNS, EMPLOYEE_BASE_COLUMNS]) for (const c of PAY_COLS) assert.ok(!cols.split(/,\s*/).includes(c), `${c} is not read from the table`);
  for (const c of ['id', 'name', 'phone', 'active', 'employee_code', 'department_id', 'track_id', 'invited_at']) assert.ok(EMPLOYEE_COLUMNS.includes(c));
  // no screen asks the table for everything again
  for (const f of ['src/features/attendance/api.ts', 'src/features/timeclock/AttendanceScreen.tsx', 'src/features/register/CommissionsTab.tsx']) {
    const src = readFileSync(f, 'utf8');
    assert.ok(!/from\('employees'\)\.select\('\*'\)/.test(src), `${f}: employees select('*')`);
    assert.ok(!/from\('employees'\)\.select\('[^']*(hourly_rate|commission_|token)/.test(src.replace(/loadEmployeePay[\s\S]*?\)/g, '')), `${f}: a pay column read directly`);
  }
});

test('after 9100: employees_pay() only — never the direct read, even when it refuses', async () => {
  const ok = client({ rpc: { data: [{ id: 'e1', hourly_rate: '45.50', commission_service_pct: 10, commission_product_pct: '5', token: 'tok-e1-xxxxxxxxxxxxxxxx' }, { id: 'e2', hourly_rate: null, commission_service_pct: 0, commission_product_pct: 0, token: null }], error: null } });
  const pay = await loadEmployeePay(ok);
  assert.deepEqual(pay.get('e1'), { id: 'e1', hourly_rate: 45.5, commission_service_pct: 10, commission_product_pct: 5, token: 'tok-e1-xxxxxxxxxxxxxxxx' });
  assert.equal(pay.get('e2')!.token, null, 'payroll: no token');
  assert.deepEqual(ok.asked, ['rpc:employees_pay']);
  const refused = client({ rpc: { data: null, error: { code: '42501', message: 'permission denied' } } });
  assert.equal((await loadEmployeePay(refused)).size, 0);
  assert.deepEqual(refused.asked, ['rpc:employees_pay'], 'an error of the function is not a reason to read the table');
});

test('before 9100: the direct read of the old grants (and before 3000, without the commissions)', async () => {
  assert.ok(missingFunction({ code: 'PGRST202' }) && missingFunction({ code: '42883' }) && !missingFunction({ code: '42501' }) && !missingFunction(null));
  const old = client({ rpc: { data: null, error: { code: 'PGRST202' } }, table: () => ({ data: [{ id: 'e1', hourly_rate: 40, commission_service_pct: 3, commission_product_pct: 2, token: 'tok' }], error: null }) });
  assert.equal((await loadEmployeePay(old)).get('e1')!.hourly_rate, 40);
  const older = client({ rpc: { data: null, error: { code: '42883' } }, table: (c) => (c.includes('commission') ? { data: null, error: { code: '42703' } } : { data: [{ id: 'e1', hourly_rate: 40, token: 'tok' }], error: null }) });
  const p = await loadEmployeePay(older);
  assert.equal(p.get('e1')!.token, 'tok'); assert.equal(p.get('e1')!.commission_service_pct, null);
  assert.deepEqual(older.asked, ['rpc:employees_pay', 'employees:id, hourly_rate, commission_service_pct, commission_product_pct, token', 'employees:id, hourly_rate, token']);
});

test('merge: what is not known stays empty — no rate, no commission, no clock link', () => {
  const pay = new Map([['e1', { id: 'e1', hourly_rate: 45, commission_service_pct: 10, commission_product_pct: 5, token: 'tok-e1' }]]);
  const rows = withPay([{ id: 'e1', name: 'דנה' }, { id: 'e2', name: 'רון' }], pay);
  assert.deepEqual(rows[0], { id: 'e1', name: 'דנה', hourly_rate: 45, commission_service_pct: 10, commission_product_pct: 5, token: 'tok-e1' });
  assert.deepEqual(rows[1], { id: 'e2', name: 'רון', hourly_rate: null, commission_service_pct: 0, commission_product_pct: 0, token: '' });
  assert.equal(toEmployee({ id: 'e3', name: 'x' }).token, '', 'an employee without a token shown: empty, never "undefined"');
});

test('commissions: nobody\'s pay came back — "no permission", never 0% / ₪0; one known — shown', async () => {
  const { payHidden } = await import('../src/features/attendance/employee-pay');
  const one = new Map([['e1', { id: 'e1', hourly_rate: null, commission_service_pct: 0, commission_product_pct: 0, token: null }]]);
  assert.equal(payHidden(['e1', 'e2'], new Map()), true);
  assert.equal(payHidden(['e1', 'e2'], one), false);
  assert.equal(payHidden([], new Map()), false, 'no employees — the "no employees yet" text, as before');
  const src = readFileSync('src/features/register/CommissionsTab.tsx', 'utf8');
  assert.match(src, /אין הרשאה לראות עמלות/);
  assert.ok(src.indexOf('if (denied)') < src.indexOf('exportCsv}'), 'the notice returns before the editing and the export');
});
