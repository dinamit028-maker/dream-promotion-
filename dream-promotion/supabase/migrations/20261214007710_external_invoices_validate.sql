-- ============================================================================================================================
-- Migration 20261214007710 — 2.128.0: validates the two CHECKs that 20261214007700 added NOT VALID
-- (orders_external_invoice_check, email_outbox_kind_check) — tests/sql/external-invoices.check.sql.
-- Prepared only: NOT applied to the live database. Run it in the SQL Editor as its OWN script, AFTER 7700 committed (never pasted
-- into the same run): VALIDATE CONSTRAINT scans the table under SHARE UPDATE EXCLUSIVE only — reads and writes of orders /
-- email_outbox go on meanwhile (in 7700's transaction the scan would have held its ACCESS EXCLUSIVE lock). Both checks are already
-- enforced for every new or changed row since 7700; this only marks the existing rows checked. Optional but recommended.
-- Idempotent: a validated check is skipped. Changes no row. It stops at the top, changing nothing, without 7700.
-- ============================================================================================================================
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_external_invoice_check' and conrelid = 'public.orders'::regclass)
     or not exists (select 1 from pg_constraint where conname = 'email_outbox_kind_check' and conrelid = 'public.email_outbox'::regclass
                     and pg_get_constraintdef(oid) like '%order_owner_copy%') then
    raise exception 'migration 20261214007710 runs after 20261214007700 — run it first; nothing was changed';
  end if;
end $$;

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'orders_external_invoice_check' and conrelid = 'public.orders'::regclass and not convalidated) then
    alter table public.orders validate constraint orders_external_invoice_check;
  end if;
  if exists (select 1 from pg_constraint where conname = 'email_outbox_kind_check' and conrelid = 'public.email_outbox'::regclass and not convalidated) then
    alter table public.email_outbox validate constraint email_outbox_kind_check;
  end if;
end $$;

-- ============================================================================================================================
-- Rollback: nothing to undo (a validated check is the same check). It is part of 7700's rollback.
-- ============================================================================================================================
