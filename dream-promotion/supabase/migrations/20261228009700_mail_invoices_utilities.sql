-- ============================================================================================================================
-- Migration 20261228009700 — "חשבוניות מהמייל", the pilot's requests (Aviv, 27.12.2026). tests/sql/mail-invoices-utilities.check.sql.
-- Prepared only: NOT applied to the live database.
--
-- What:
--   1. a new category 'utilities' — "חשבונות שוטפים" (electricity, water, gas, phone, internet, municipal tax). The order (the
--      same in TS, src/features/mail-invoices/mail-invoices.ts — a test compares):
--        business, cleaning, equipment, renovation, utilities, private, other
--      mail_invoice_categories() — REPLACED (the list); mail_invoice_files' check of the category — 9600's
--      (mail_invoice_files_category_check, six ids) replaced by mail_invoice_files_category_9700_check (seven) — added first,
--      then the old one dropped (every row there passes). mail_invoice_file_edit_as / _ai_finish read the list from
--      mail_invoice_categories(), so they take it with no change. The finance expense categories are NOT touched.
--   2. mail_invoice_summary_as(user, business) — REPLACED, one more column at the end (pending_files), so dropped and made again
--      (Postgres cannot change what a function returns in place; the same arguments, the same grants — no overload left):
--        - no_file_messages / failed_messages leave out Gmail's forwarding confirmations (reason 'gmail') — a month that has
--          only those does not appear;
--        - pending_files — visible files the AI has not read yet (ai_status 'pending');
--        - estimates — files read by the AI (ai_status 'done') whose five values a person did not all set or confirm
--          (not edited_fields @> category, supplier, doc_date, total_agorot, currency).
--   3. the bulk forward of old invoices (one mail of many .eml): nothing to add — 9600 already keeps one file per business and
--      sha256 (unique (business_id, sha256); mail_invoice_file_register answers 'duplicate' with the existing file and
--      created false, also when that file is hidden). mail_invoice_file_register is NOT changed.
--
-- Replaces two functions of 20261228009600_mail_invoices.sql (compare md5(replace(prosrc, E'\r', '')) on the live database
-- first; the old md5, from a local database with every migration before this one):
--   mail_invoice_categories()            4f592cea38675c4a470c76275fcbdcd9
--   mail_invoice_summary_as(uuid, uuid)  4390d6fae7b64020ca9588d1e57dc168   (dropped and made again — the return type)
-- Re-run order: running 9600 again after this one stops at its mail_invoice_summary_as (the return type differs) — the
-- SQL Editor rolls the whole paste back, nothing changes; to run 9600 again anyway, first drop mail_invoice_summary_as(uuid,
-- uuid), then run 9600, then this one again. Running 9600's categories alone again would refuse 'utilities' in the edits — run
-- this one again.
--
-- Additions, idempotent; no existing row changes. Not additions: the one check constraint replaced (a wider one) and the one
-- function dropped and made again (the same name and arguments) — so the file has the word "drop": the SQL Editor, as one
-- script, not the MCP. Deploy order: this migration first, then the app (the old app reads the summary's first nine columns by
-- name and ignores the tenth; it never sends 'utilities').
-- Runs after 9600 — it stops at the top without it, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.mail_invoice_files') is null or to_regclass('public.mail_invoice_messages') is null
     or to_regprocedure('public.mail_invoice_categories()') is null or to_regprocedure('public.mail_invoice_role(uuid, uuid)') is null
     or to_regprocedure('public.mail_invoice_summary_as(uuid, uuid)') is null
     or not exists (select 1 from pg_attribute where attrelid = 'public.mail_invoice_files'::regclass and attname = 'edited_fields' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = 'public.mail_invoice_messages'::regclass and attname = 'reason' and attnum > 0) then
    raise exception 'migration 20261228009700 runs after 20261228009600 (mail invoices) — run it first; nothing was changed';
  end if;
end $$;

-- ============================================================================================================================
-- 1. the category 'utilities' ("חשבונות שוטפים"), right after 'renovation'
-- ============================================================================================================================
create or replace function public.mail_invoice_categories() returns text[]
language sql immutable set search_path = public as $$
  select array['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other']::text[];
$$;

do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass and conname = 'mail_invoice_files_category_9700_check') then
    alter table public.mail_invoice_files add constraint mail_invoice_files_category_9700_check
      check (category is null or category in ('business', 'cleaning', 'equipment', 'renovation', 'utilities', 'private', 'other'));
  end if;
  -- 9600's check of the six ids (the column's own, mail_invoice_files_category_check)
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and k.conname <> 'mail_invoice_files_category_9700_check'
              and pg_get_constraintdef(k.oid) like '%renovation%' and pg_get_constraintdef(k.oid) not like '%utilities%' loop
    execute format('alter table public.mail_invoice_files drop constraint %I', c.conname);
  end loop;
end $$;

-- ============================================================================================================================
-- 2. the screen's summary (read: any money reader of the business — mail_invoice_role). One row per month and category of the
--    visible (not hidden) files: files, total_agorot (ILS files only — never a sum of currencies; a credit note counts below
--    0), estimates (read by the AI, and not all five values set or confirmed by a person), foreign_files (another currency —
--    not in the total), and pending_files (not read yet). Per month — the same number on every row of the month:
--    hidden_files (by the file's month), no_file_messages / failed_messages (by the received month, Israel; never Gmail's
--    confirmations — reason 'gmail'). A month with no visible file but any of these: one row with category null and files 0.
--    Months newest first. The columns of 9600 keep their names and order; pending_files is the tenth.
-- ============================================================================================================================
drop function if exists public.mail_invoice_summary_as(uuid, uuid);
create function public.mail_invoice_summary_as(p_user uuid, p_business uuid)
returns table (month text, category text, files int, total_agorot bigint, estimates int, foreign_files int, hidden_files int,
               no_file_messages int, failed_messages int, pending_files int)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if public.mail_invoice_role(p_user, p_business) is null then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
  with f as (
    select x.month, x.category, count(*)::int as files,
           coalesce(sum(x.total_agorot) filter (where x.currency = 'ILS'), 0)::bigint as total_agorot,
           (count(*) filter (where x.ai_status = 'done'
              and not (x.edited_fields @> array['category', 'supplier', 'doc_date', 'total_agorot', 'currency']::text[])))::int as estimates,
           (count(*) filter (where x.currency <> 'ILS'))::int as foreign_files,
           (count(*) filter (where x.ai_status = 'pending'))::int as pending_files
      from public.mail_invoice_files x where x.business_id = p_business and not x.hidden
     group by x.month, x.category),
  h as (
    select x.month, count(*)::int as n from public.mail_invoice_files x where x.business_id = p_business and x.hidden group by x.month),
  g as (
    select to_char(m.received_at at time zone 'Asia/Jerusalem', 'YYYY-MM') as month,
           (count(*) filter (where m.status = 'no_file'))::int as no_file, (count(*) filter (where m.status = 'failed'))::int as failed
      from public.mail_invoice_messages m
     where m.business_id = p_business and m.status in ('no_file', 'failed') and m.reason is distinct from 'gmail'
     group by 1),
  months as (select f.month from f union select h.month from h union select g.month from g)
  select mo.month, f.category, coalesce(f.files, 0), coalesce(f.total_agorot, 0)::bigint, coalesce(f.estimates, 0),
         coalesce(f.foreign_files, 0), coalesce(h.n, 0), coalesce(g.no_file, 0), coalesce(g.failed, 0), coalesce(f.pending_files, 0)
    from months mo
    left join f on f.month = mo.month
    left join h on h.month = mo.month
    left join g on g.month = mo.month
   order by 1 desc, 2 nulls last;
end $$;

-- ============================================================================================================================
-- 3. who may call what — as 9600: the server only (service role). (mail_invoice_categories keeps 9600's grants.)
-- ============================================================================================================================
revoke execute on function public.mail_invoice_summary_as(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mail_invoice_summary_as(uuid, uuid) to service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it) ------------------------------------------------------------------
--   1. First: no file may keep the new category — move them (for example to 'other') with mail_invoice_file_edit_as, or leave
--      them and skip step 3.
--   2. Remove this mail_invoice_summary_as (Postgres's statement for removing a function, with (uuid, uuid)), then run 9600's
--      mail_invoice_summary_as and mail_invoice_categories again (copy them from that file) with their grants.
--   3. Only once no row has 'utilities': add back the six-id check and remove mail_invoice_files_category_9700_check — or let
--      the wider check stay (it allows all that 9600's did).
