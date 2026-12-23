import { NextResponse } from 'next/server';

/** 2.154.0: what the browser is told when the database (or another service) failed — never its own error text */
export const GENERIC_FAIL = 'הפעולה נכשלה. נסו שוב.';

/**
 * The details go to the server log only: where, the error's code and its message (a database message names a table or
 * a constraint, not the values of a row — the row's details, which can hold a phone or an email, are never logged).
 */
export function logFail(where: string, e: unknown) {
  const err = (e ?? {}) as { code?: unknown; status?: unknown; message?: unknown };
  console.error(`[${where}]`, String(err.code ?? err.status ?? ''), String(err.message ?? e ?? '').slice(0, 200));
}

/** log the failure, answer { code, message: GENERIC_FAIL } */
export function failed(where: string, e: unknown, code = 'error', status = 500, extra: Record<string, unknown> = {}) {
  logFail(where, e);
  return NextResponse.json({ code, message: GENERIC_FAIL, ...extra }, { status });
}
