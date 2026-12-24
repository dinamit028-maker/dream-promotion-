/**
 * 2.156.0 — migration 20261224009100 takes hourly_rate, the two commissions and token (the clock link) out of the browser's
 * SELECT on employees: they come only from employees_pay() (the business worked in now; att_role() 'admin' or 'payroll',
 * the token to 'admin' only). Every screen reads employees with the columns below, and merges the pay in here.
 * Before 9100 (employees_pay() missing) — the same four columns read directly, as before.
 * Pure but for the client passed in (tests/employee-pay.test.ts).
 */
/** every column of employees the browser may read after 9100 (5800's columns — the attendance module) */
export const EMPLOYEE_COLUMNS = 'id, user_id, business_id, name, phone, active, created_at, employee_code, department_id, title, track_id, start_date, end_date, last_active_at, invited_at';
/** the columns of the old clock screen (before 5800 — no 5800 columns there) */
export const EMPLOYEE_BASE_COLUMNS = 'id, user_id, name, phone, active, created_at';

export interface EmployeePay {
  id: string; hourly_rate: number | null; commission_service_pct: number | null; commission_product_pct: number | null; token: string | null;
}
/** a function the database does not have yet (PostgREST: not in the schema cache; Postgres: undefined function) */
export const missingFunction = (e: { code?: string } | null | undefined) => Boolean(e && (e.code === 'PGRST202' || e.code === '42883'));

const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
export const toPay = (r: any): EmployeePay => ({
  id: String(r.id), hourly_rate: num(r.hourly_rate), commission_service_pct: num(r.commission_service_pct),
  commission_product_pct: num(r.commission_product_pct), token: r.token == null || r.token === '' ? null : String(r.token),
});

type Answer = { data: any; error: { code?: string; message?: string } | null };
interface Client { rpc(fn: string): PromiseLike<Answer>; from(t: string): { select(c: string): PromiseLike<Answer> } }

/**
 * The pay of the business's employees, by id. After 9100: employees_pay() — someone who may not see pay gets an empty map
 * (and an error of the function: empty too, never the direct read). Before 9100: the direct read of the old grants
 * (and, before migration 3000, without the commissions).
 */
export async function loadEmployeePay(sb: Client): Promise<Map<string, EmployeePay>> {
  const r = await sb.rpc('employees_pay');
  if (!r.error) return new Map(((r.data ?? []) as any[]).map((x) => [String(x.id), toPay(x)]));
  if (!missingFunction(r.error)) return new Map();
  let d = await sb.from('employees').select('id, hourly_rate, commission_service_pct, commission_product_pct, token');
  if (d.error) d = await sb.from('employees').select('id, hourly_rate, token');
  if (d.error) return new Map();
  return new Map(((d.data ?? []) as any[]).map((x) => [String(x.id), toPay(x)]));
}

/** rows of employees + their pay (what is not known stays empty: no rate, no commission, no link) */
export const withPay = <R extends { id: string }>(rows: R[], pay: Map<string, EmployeePay>) =>
  rows.map((r) => {
    const p = pay.get(String(r.id));
    return { ...r, hourly_rate: p?.hourly_rate ?? null, commission_service_pct: p?.commission_service_pct ?? 0,
      commission_product_pct: p?.commission_product_pct ?? 0, token: p?.token ?? '' };
  });

/** 2.156.0: nobody's pay came back (employees_pay() answers only the attendance admin and payroll) — the screens say
 *  "no permission" instead of showing 0% / ₪0 */
export const payHidden = (ids: string[], pay: Map<string, EmployeePay>) => ids.length > 0 && ids.every((id) => !pay.has(String(id)));
