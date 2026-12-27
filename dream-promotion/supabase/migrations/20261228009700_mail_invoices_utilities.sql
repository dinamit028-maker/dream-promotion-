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
--   3. the bulk forward of old invoices (one mail of up to 200 .eml — up to 300 files):
--        - the same invoice once: nothing to add — 9600 already keeps one file per business and sha256 (unique (business_id,
--          sha256); mail_invoice_file_register answers 'duplicate' with the existing file and created false, also when that
--          file is hidden);
--        - more than 3 runs: mail_invoice_file_register — REPLACED (the same signature and grants): a new file kept (created
--          true) sets the mail's retry_attempts back to 0, so a run that makes progress is not counted; a mail that keeps
--          nothing new still stops after 3 (mail_invoice_messages_claim — 'attempts', not changed).
--        - the server's cursor of a bulk mail (for a re-forward of mostly old invoices — duplicates keep no new file):
--          mail_invoice_messages + bulk_done (how many .eml are finished, in the server's stable order), bulk_files (files
--          kept over all the runs), bulk_duplicates (already in the archive) — int, not null, default 0 (every existing row: 0);
--          NEW mail_invoice_bulk_progress(message, business, done, files_added, dups_added, skips_added) → jsonb (service role
--          only): moves the cursor forward only; when it moves — adds the counters (and the step's skipped to skipped_files) and sets retry_attempts back to 0; a call that
--          does not move it (a retry of the same step) changes nothing. mail_invoice_message_json — REPLACED: + the three
--          (what mail_invoice_message_register / _finish answer — where a retaken mail resumes; the month's list reads the
--          table's columns).
--
-- Replaces four functions of 20261228009600_mail_invoices.sql (compare md5(replace(prosrc, E'\r', '')) on the live database
-- first; the old md5, from a local database with every migration before this one):
--   mail_invoice_categories()            4f592cea38675c4a470c76275fcbdcd9
--   mail_invoice_summary_as(uuid, uuid)  4390d6fae7b64020ca9588d1e57dc168   (dropped and made again — the return type)
--   mail_invoice_file_register(uuid, text, text, text, bigint, text, text)  9a658b106d1ae703299dd6b1633f7861
--   mail_invoice_message_json(mail_invoice_messages, boolean)              1dbe20403d471981509b171d5a19ac9a
-- Re-run order: running 9600 again after this one stops at its mail_invoice_summary_as (the return type differs) — the
-- SQL Editor rolls the whole paste back, nothing changes; to run 9600 again anyway, first drop mail_invoice_summary_as(uuid,
-- uuid), then run 9600, then this one again. Running 9600's categories alone again would refuse 'utilities' in the edits, and its
-- mail_invoice_file_register alone would count the runs of a bulk forward again, and its
-- mail_invoice_message_json alone would leave the cursor out of the answers — run this one again.
--
-- Additions, idempotent; no existing row changes (the three new columns: default 0). Not additions: the one check constraint replaced (a wider one) and the one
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
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.mail_invoice_files') and attname = 'edited_fields' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.mail_invoice_messages') and attname = 'reason' and attnum > 0) then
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
-- 2b. a bulk forward (one mail of up to 200 .eml — up to 300 files) may need more than the timer's 3 runs: a new file kept
--     sets the mail's retry_attempts (the counter of mail_invoice_messages_claim) back to 0. The same as 9600's otherwise,
--     the same signature (create or replace — 9600's grants stay).
-- ============================================================================================================================
-- one uploaded attachment of a mail. {id, status, created}:
--   'stored'    — kept (created true), or this mail's own file again (a retry — the same sha256, or the same
--                 p_provider_attachment_id of this mail — created false);
--   'duplicate' — the business has it from another mail: this mail points to it (duplicate_file_ids), nothing new is kept;
--   'limit'     — 3,000 files this month: nothing kept, the mail is failed / 'limit';
--   'refused'   — the mail is failed for 'limit' already: nothing kept.
-- created true → the mail's retry_attempts back to 0 (from 9700).
-- created false → the object just uploaded to p_storage_path is NOT used: the server removes it.
create or replace function public.mail_invoice_file_register(p_message uuid, p_storage_path text, p_filename text, p_content_type text,
  p_size bigint, p_sha256 text, p_provider_attachment_id text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.mail_invoice_messages; f public.mail_invoice_files; sha text := lower(btrim(coalesce(p_sha256, '')));
  att text := nullif(btrim(coalesce(p_provider_attachment_id, '')), '');
  ct text := lower(btrim(coalesce(p_content_type, '')));
  month_start timestamptz := (date_trunc('month', public.il_today()))::timestamp at time zone 'Asia/Jerusalem';
begin
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  if not found then raise exception 'mail_message: no such mail' using errcode = 'P0002'; end if;
  if sha !~ '^[0-9a-f]{64}$' then raise exception 'mail_file: sha256 is 64 hex' using errcode = '22023'; end if;
  if ct not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic') then
    raise exception 'mail_file: only PDF / JPEG / PNG / WEBP / HEIC' using errcode = '22023'; end if;
  if p_size is null or p_size < 1 or p_size > 15728640 then raise exception 'mail_file: 1 byte to 15 MB' using errcode = '22023'; end if;
  if p_storage_path is null or p_storage_path !~ ('^' || m.business_id::text || '/[0-9]{4}-(0[1-9]|1[0-2])/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|jpeg|png|webp|heic)$') then
    raise exception 'mail_file: the path is <business>/<yyyy-mm>/<uuid>.<ext>' using errcode = '22023'; end if;
  if att is not null and length(att) > 200 then raise exception 'mail_file: the attachment id is 1 to 200 characters' using errcode = '22023'; end if;
  perform public.mail_invoice_lock(m.business_id);
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  if att is not null then
    select * into f from public.mail_invoice_files x where x.message_id = m.id and x.provider_attachment_id = att;
    if found then return jsonb_build_object('id', f.id, 'status', 'stored', 'created', false); end if;
  end if;
  select * into f from public.mail_invoice_files x where x.business_id = m.business_id and x.sha256 = sha;
  if found then
    if f.message_id = m.id then return jsonb_build_object('id', f.id, 'status', 'stored', 'created', false); end if;
    if not (f.id = any (m.duplicate_file_ids)) then
      update public.mail_invoice_messages set duplicate_file_ids = duplicate_file_ids || f.id where id = m.id and cardinality(duplicate_file_ids) < 100;
      perform public.mail_invoice_message_count(m.id);
    end if;
    return jsonb_build_object('id', f.id, 'status', 'duplicate', 'created', false);
  end if;
  if m.status = 'failed' and m.reason = 'limit' then return jsonb_build_object('id', null, 'status', 'refused', 'created', false); end if;
  if (select count(*) from public.mail_invoice_files x where x.business_id = m.business_id and x.created_at >= month_start) >= 3000 then
    update public.mail_invoice_messages set status = 'failed', reason = 'limit', processing_until = null where id = m.id;
    return jsonb_build_object('id', null, 'status', 'limit', 'created', false);
  end if;
  insert into public.mail_invoice_files (business_id, message_id, storage_path, filename, content_type, size, sha256, month,
                                         provider_attachment_id)
  values (m.business_id, m.id, p_storage_path, public.mail_invoice_clean(p_filename, 255), ct, p_size, sha,
          to_char(m.received_at at time zone 'Asia/Jerusalem', 'YYYY-MM'), att)
  returning * into f;
  -- 9700: a new file is progress — the timer's retries start again (a bulk forward of up to 300 files may need more than 3
  -- runs); a run that keeps nothing new does not touch them, so such a mail still stops after 3 (messages_claim: 'attempts')
  update public.mail_invoice_messages set retry_attempts = 0 where id = m.id and retry_attempts <> 0;
  perform public.mail_invoice_message_count(m.id);
  return jsonb_build_object('id', f.id, 'status', 'stored', 'created', true);
end $$;

-- ============================================================================================================================
-- 2c. the cursor of a bulk mail (a re-forward of old invoices — many of them already kept: 'duplicate' keeps no new file,
--     so register's reset alone never sees the progress). The server reports each step: the .eml finished so far (its
--     stable order), the files kept and the duplicates of the step. The cursor only moves forward; a step that moves it
--     is progress — retry_attempts back to 0; a step sent again (the same p_done, the answer lost) changes nothing, so the
--     counters never count a step twice. A mail that makes no progress still stops after 3 runs (messages_claim).
-- ============================================================================================================================
alter table public.mail_invoice_messages add column if not exists bulk_done int not null default 0 check (bulk_done between 0 and 1000);
alter table public.mail_invoice_messages add column if not exists bulk_files int not null default 0 check (bulk_files between 0 and 100000);
alter table public.mail_invoice_messages add column if not exists bulk_duplicates int not null default 0 check (bulk_duplicates between 0 and 100000);

create or replace function public.mail_invoice_message_json(m public.mail_invoice_messages, p_created boolean) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', m.id, 'business_id', m.business_id, 'status', m.status, 'reason', m.reason,
                            'files_count', m.files_count, 'skipped_files', m.skipped_files, 'processing_until', m.processing_until, 'created', p_created,
                            'retake', false, 'stored', m.id is not null,
                            'bulk_done', m.bulk_done, 'bulk_files', m.bulk_files, 'bulk_duplicates', m.bulk_duplicates);
$$;

-- {id, bulk_done, bulk_files, bulk_duplicates, skipped_files, retry_attempts, advanced}. p_business — the mail's business (the
-- server's, from the inbox): another business's mail is refused ('not allowed'). p_done 0..1000; p_files_added / p_dups_added /
-- p_skips_added 0..1000 — the step's, added only when the cursor moves (skipped_files: up to 1,000, its check).
-- (An earlier draft of 9700 had five arguments, never on the live database — removed, so only this one is left.)
drop function if exists public.mail_invoice_bulk_progress(uuid, uuid, int, int, int);
create or replace function public.mail_invoice_bulk_progress(p_message uuid, p_business uuid, p_done int, p_files_added int,
  p_dups_added int, p_skips_added int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.mail_invoice_messages; moved boolean;
begin
  if p_done is null or p_done < 0 or p_done > 1000 then raise exception 'mail_bulk: done is 0 to 1000' using errcode = '22023'; end if;
  if coalesce(p_files_added, -1) < 0 or p_files_added > 1000 or coalesce(p_dups_added, -1) < 0 or p_dups_added > 1000
     or coalesce(p_skips_added, -1) < 0 or p_skips_added > 1000 then
    raise exception 'mail_bulk: files, duplicates and skipped added are 0 to 1000' using errcode = '22023'; end if;
  select * into m from public.mail_invoice_messages x where x.id = p_message for update;
  if not found or p_business is null or m.business_id is distinct from p_business then
    raise exception 'not allowed' using errcode = '42501'; end if;
  moved := p_done > m.bulk_done;
  if moved then
    update public.mail_invoice_messages
       set bulk_done = p_done, bulk_files = least(100000, bulk_files + p_files_added),
           bulk_duplicates = least(100000, bulk_duplicates + p_dups_added), skipped_files = least(1000, skipped_files + p_skips_added),
           retry_attempts = 0
     where id = m.id
     returning * into m;
  end if;
  return jsonb_build_object('id', m.id, 'bulk_done', m.bulk_done, 'bulk_files', m.bulk_files, 'bulk_duplicates', m.bulk_duplicates,
                            'skipped_files', m.skipped_files, 'retry_attempts', m.retry_attempts, 'advanced', moved);
end $$;

-- ============================================================================================================================
-- 3. who may call what — as 9600: the server only (service role). (mail_invoice_categories keeps 9600's grants.)
-- ============================================================================================================================
revoke execute on function public.mail_invoice_summary_as(uuid, uuid) from public, anon, authenticated;
grant execute on function public.mail_invoice_summary_as(uuid, uuid) to service_role;
revoke execute on function public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int) from public, anon, authenticated;
grant execute on function public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int) to service_role;
-- mail_invoice_message_json — a helper, as in 9600: nobody calls it directly (create or replace keeps 9600's revokes)
revoke execute on function public.mail_invoice_message_json(public.mail_invoice_messages, boolean) from public, anon, authenticated, service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it) ------------------------------------------------------------------
--   1. First: no file may keep the new category — move them (for example to 'other') with mail_invoice_file_edit_as, or leave
--      them and skip step 3.
--   2. Remove this mail_invoice_summary_as (Postgres's statement for removing a function, with (uuid, uuid)), then run 9600's
--      mail_invoice_summary_as and mail_invoice_categories again (copy them from that file) with their grants.
--   3. Only once no row has 'utilities': add back the six-id check and remove mail_invoice_files_category_9700_check — or let
--      the wider check stay (it allows all that 9600's did).
--   4. mail_invoice_file_register: run 9600's again (copy it from that file — create or replace, the grants stay).
--   5. the cursor: remove mail_invoice_bulk_progress(uuid, uuid, int, int, int, int), run 9600's mail_invoice_message_json again,
--      and only then (the old app does not read them) remove the columns bulk_done, bulk_files and bulk_duplicates of
--      mail_invoice_messages — or let them stay (default 0, nobody else writes them).
