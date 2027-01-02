-- ============================================================================================================================
-- Migration 20270102010400 — "חשבוניות מהמייל": a category "פרסום" (Aviv, 2.1.2027). tests/sql/mail-invoice-advertising.check.sql.
-- Prepared only: NOT applied to the live database.
--
-- What:
--   a new category 'advertising' — "פרסום" (Meta / Facebook / Instagram ads, Google Ads, TikTok ads and the like). The order
--   (the same in TS, src/features/mail-invoices/mail-invoices.ts MAIL_CATEGORIES — a test compares):
--     business, cleaning, equipment, renovation, utilities, advertising, private, other
--   mail_invoice_categories() — REPLACED (the list; the same signature, create or replace — 9600's grants stay: the server
--   only). mail_invoice_files' check of the category — 9700's (mail_invoice_files_category_9700_check, seven ids) replaced by
--   mail_invoice_files_category_10400_check (eight) — added first, then the old one dropped (every row there passes: the
--   eight include the seven). mail_invoice_file_edit_as / _ai_finish (9900's, live) read the list from
--   mail_invoice_categories() — they take it with no change; no other function of the chain lists the ids (checked: grep of
--   the migrations). mail_invoice_summary_as groups by whatever category a file has — not changed. The finance expense
--   categories are NOT touched.
--
-- Replaces one function of 20261228009700_mail_invoices_utilities.sql (compare md5(replace(prosrc, E'\r', '')) on the live
-- database first; the old = 9700's, live since 27.12.2026):
--   mail_invoice_categories()   fafcc0198c6f70438e7aa8fea66f1bbd → 9d71991e38fe4c21bf4e36d8d6470f18
-- Re-run order: running 9700 again after this one brings back its seven-id list (its edits then refuse 'advertising'; its
-- constraint loop leaves 10400's check alone — it has 'utilities') — then run this one again.
-- Running 9800 again after this one stops at its top (its guard asks for 9700's check by name, which this one replaces) — nothing
-- changes; to run 9800 again anyway: run 9700 first (it adds its check back next to this one's — every row without 'advertising'
-- passes it), then 9800, 9900, 10300 and this one again.
--
-- Additions, idempotent; no existing row changes. Not an addition: the one check constraint replaced by a wider one — so the
-- file has the word "drop": the SQL Editor, as one script, not the MCP. No "delete", no "update".
-- Deploy order: this migration first, then the app (the old app never sends 'advertising').
-- Runs after 20270102010300 — it stops at the top without it, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.mail_invoice_files') is null
     or to_regprocedure('public.mail_invoice_categories()') is null
     or to_regprocedure('public.mail_invoice_message_body_again_as(uuid, uuid, uuid)') is null
     or not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass
                     and conname in ('mail_invoice_files_category_9700_check', 'mail_invoice_files_category_10400_check'))
     or not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass
                     and conname = 'mail_invoice_files_source_10300_check') then
    raise exception 'migration 20270102010400 runs after 20270102010300 (mail invoices: a receipt in the body) — run it first; nothing was changed';
  end if;
end $$;

-- ============================================================================================================================
-- 1. the category 'advertising' ("פרסום"), right after 'utilities'
-- ============================================================================================================================
create or replace function public.mail_invoice_categories() returns text[]
language sql immutable set search_path = public as $$
  select array['business', 'cleaning', 'equipment', 'renovation', 'utilities', 'advertising', 'private', 'other']::text[];
$$;

do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass and conname = 'mail_invoice_files_category_10400_check') then
    alter table public.mail_invoice_files add constraint mail_invoice_files_category_10400_check
      check (category is null or category in ('business', 'cleaning', 'equipment', 'renovation', 'utilities', 'advertising', 'private', 'other'));
  end if;
  -- 9700's check of the seven ids (and 9600's six, if still there): a category check without 'advertising'
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and k.conname <> 'mail_invoice_files_category_10400_check'
              and pg_get_constraintdef(k.oid) like '%renovation%' and pg_get_constraintdef(k.oid) not like '%advertising%' loop
    execute format('alter table public.mail_invoice_files drop constraint %I', c.conname);
  end loop;
end $$;

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor — only if no file has the category 'advertising'; check first:
--   select count(*) from public.mail_invoice_files where category = 'advertising';   -- must be 0):
--   run 20261228009700's section 1 again (its list of seven and its check of seven — the loop there leaves this check, as it
--   has 'utilities'), then:
--   alter table public.mail_invoice_files drop constraint if exists mail_invoice_files_category_10400_check;
-- ============================================================================================================================
