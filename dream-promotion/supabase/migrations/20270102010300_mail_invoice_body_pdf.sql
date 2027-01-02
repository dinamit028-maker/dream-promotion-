-- ============================================================================================================================
-- Migration 20270102010300 — 2.169.0 "חשבוניות מהמייל": a receipt / invoice written in the mail's BODY (no file, no link) is
-- kept as a PDF the server makes from the body's text. tests/sql/mail-invoice-body-pdf.check.sql. Prepared only: NOT applied
-- to the live database.
--
-- What:
--   1. mail_invoice_files.source may also be 'body' (a PDF the server made from a mail's body text). 9800's column check
--      (mail_invoice_files_source_check: attachment / eml / link / raw) is replaced by mail_invoice_files_source_10300_check
--      (the same four + body) — added first, then the old one dropped (the way 9600 replaced backup_files_source_bucket):
--      every existing row passes both, no row changes.
--   2. mail_invoice_file_register — REPLACED (the same 8 arguments, 9900's otherwise, character for character): p_source may
--      also be 'body'. Its grants stay (create or replace).
--   3. NEW mail_invoice_message_body_again_as(user, business, message) → {id, status} — the OWNER only
--      (mail_invoice_role = 'owner', else 'not allowed' 42501): a mail of that business (else 'mail_message: no such mail'
--      P0002) that ended 'no_file' / 'body_invoice' (else 22023) goes back to the timer: status 'processing',
--      processing_until = now() (a lease already over), reason null, retry_attempts 0. mail_invoice_messages_claim (9600, not
--      changed) takes it on its next run as "a mail left processing after its lease" (retry_attempts < 3, the business
--      active), leases it 90 seconds and counts the try; the server handles it as the webhook does, then
--      mail_invoice_message_finish. Its files (none — a no_file mail has none), duplicate_file_ids, the bulk cursor
--      (bulk_done / bulk_files / bulk_duplicates), skipped_files, from / subject — untouched. A second call while it waits or
--      runs ('processing') — the row as it is, nothing changed. service_role only.
--
-- Replaces (compare md5(replace(prosrc, E'\r', '')) on the live database first — the old = 9900's, live since 28.12.2026):
--   mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)   d76ef40c58eb4742721e4fc4875911ff → 06a263dba9ade5cbd0fb6185d37688a1
-- New: mail_invoice_message_body_again_as(uuid, uuid, uuid) 0319075f0a95136d9131785b457915d9 (md5(prosrc), a local database).
-- Not changed (checked): mail_invoice_messages_claim(int), mail_invoice_message_finish(uuid, text, text, int).
-- Re-run order: running 9800 or 9900 again after this one brings back a register without 'body' — then run this one again.
--
-- Additions, idempotent; no existing row changes. Not an addition: one check constraint replaced by a wider one — the file has
-- "drop" (that constraint) and, in function bodies, "update": the SQL Editor, as one script, not the MCP. No "delete".
-- Deploy order: this migration first, then the app (the old app never sends 'body' nor calls the new function).
-- Runs after 9900 — it stops at the top without it, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.mail_invoice_files') is null or to_regclass('public.mail_invoice_deleted') is null
     or to_regprocedure('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') is null
     or to_regprocedure('public.mail_invoice_role(uuid, uuid)') is null
     or to_regprocedure('public.mail_invoice_lock(uuid)') is null
     or to_regprocedure('public.mail_invoice_messages_claim(int)') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'mail_invoice_files'
                     and column_name = 'source') then
    raise exception 'migration 20270102010300 runs after 20261228009900 (mail invoices: delete) — run it first; nothing was changed';
  end if;
end $$;

-- ============================================================================================================================
-- 1. mail_invoice_files.source — + 'body' (added first; then the old one goes — every row passes)
-- ============================================================================================================================
do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass and conname = 'mail_invoice_files_source_10300_check') then
    alter table public.mail_invoice_files add constraint mail_invoice_files_source_10300_check
      check (source in ('attachment', 'eml', 'link', 'raw', 'body'));
  end if;
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and k.conname <> 'mail_invoice_files_source_10300_check'
              and pg_get_constraintdef(k.oid) like '%(source = ANY%' and pg_get_constraintdef(k.oid) not like '%''body''%' loop
    execute format('alter table public.mail_invoice_files drop constraint %I', c.conname);
  end loop;
end $$;

-- ============================================================================================================================
-- 2. mail_invoice_file_register — p_source may be 'body' (REPLACED, the same 8 arguments; otherwise 9900's)
-- ============================================================================================================================
-- one kept file of a mail. {id, status, created}: as 9900. p_source — 'attachment' (default), 'eml' (inside a forwarded .eml),
-- 'link' (downloaded from a link), 'raw' (the mail's body), 'body' (10300: a PDF the server made from the body's text).
create or replace function public.mail_invoice_file_register(p_message uuid, p_storage_path text, p_filename text, p_content_type text,
  p_size bigint, p_sha256 text, p_provider_attachment_id text default null, p_source text default 'attachment') returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.mail_invoice_messages; f public.mail_invoice_files; sha text := lower(btrim(coalesce(p_sha256, '')));
  att text := nullif(btrim(coalesce(p_provider_attachment_id, '')), '');
  ct text := lower(btrim(coalesce(p_content_type, '')));
  src text := coalesce(p_source, 'attachment');
  month_start timestamptz := (date_trunc('month', public.il_today()))::timestamp at time zone 'Asia/Jerusalem';
begin
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  if not found then raise exception 'mail_message: no such mail' using errcode = 'P0002'; end if;
  if src not in ('attachment', 'eml', 'link', 'raw', 'body') then raise exception 'mail_file: source is attachment / eml / link / raw / body' using errcode = '22023'; end if;
  if sha !~ '^[0-9a-f]{64}$' then raise exception 'mail_file: sha256 is 64 hex' using errcode = '22023'; end if;
  if ct not in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic') then
    raise exception 'mail_file: only PDF / JPEG / PNG / WEBP / HEIC' using errcode = '22023'; end if;
  if p_size is null or p_size < 1 or p_size > 15728640 then raise exception 'mail_file: 1 byte to 15 MB' using errcode = '22023'; end if;
  if p_storage_path is null or p_storage_path !~ ('^' || m.business_id::text || '/[0-9]{4}-(0[1-9]|1[0-2])/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|jpeg|png|webp|heic)$') then
    raise exception 'mail_file: the path is <business>/<yyyy-mm>/<uuid>.<ext>' using errcode = '22023'; end if;
  if att is not null and length(att) > 200 then raise exception 'mail_file: the attachment id is 1 to 200 characters' using errcode = '22023'; end if;
  perform public.mail_invoice_lock(m.business_id);
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  -- 9900: a file the owner deleted (mail_invoice_file_delete_as) — never stored again: nothing kept, nothing counted
  if exists (select 1 from public.mail_invoice_deleted x where x.business_id = m.business_id and x.sha256 = sha) then
    return jsonb_build_object('id', null, 'status', 'deleted', 'created', false);
  end if;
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
                                         provider_attachment_id, source)
  values (m.business_id, m.id, p_storage_path, public.mail_invoice_clean(p_filename, 255), ct, p_size, sha,
          to_char(m.received_at at time zone 'Asia/Jerusalem', 'YYYY-MM'), att, src)
  returning * into f;
  update public.mail_invoice_messages set retry_attempts = 0 where id = m.id and retry_attempts <> 0;
  perform public.mail_invoice_message_count(m.id);
  return jsonb_build_object('id', f.id, 'status', 'stored', 'created', true);
end $$;

-- ============================================================================================================================
-- 3. "again, as a PDF of the body": a mail with an invoice in its words goes back to the timer — the owner only
-- ============================================================================================================================
-- → {id, status}. A mail 'no_file' / 'body_invoice' of p_business → 'processing' with its lease already over (processing_until
-- = now()), reason null, retry_attempts 0: mail_invoice_messages_claim takes it on its next run. Already 'processing' (waiting
-- for the timer, or being handled) — as it is. Anything else — 22023. Never its files, duplicates, cursor or counts.
create or replace function public.mail_invoice_message_body_again_as(p_user uuid, p_business uuid, p_message uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.mail_invoice_messages;
begin
  if public.mail_invoice_role(p_user, p_business) is distinct from 'owner' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if p_message is null then raise exception 'mail_message: no such mail' using errcode = 'P0002'; end if;
  perform public.mail_invoice_lock(p_business);
  select * into m from public.mail_invoice_messages x where x.id = p_message and x.business_id = p_business for update;
  if not found then raise exception 'mail_message: no such mail' using errcode = 'P0002'; end if;
  if m.status = 'processing' then
    return jsonb_build_object('id', m.id, 'status', m.status);
  end if;
  if m.status is distinct from 'no_file' or m.reason is distinct from 'body_invoice' then
    raise exception 'mail_body_again: only a mail with an invoice in its body (no file, body_invoice) is read again'
      using errcode = '22023';
  end if;
  update public.mail_invoice_messages set status = 'processing', reason = null, processing_until = now(), retry_attempts = 0
   where id = m.id and status = 'no_file' and reason = 'body_invoice'
  returning * into m;
  return jsonb_build_object('id', m.id, 'status', m.status);
end $$;

-- ---- 4. who may call what: the server only (service role; the register keeps 9900's grants) ----------------------------------
revoke execute on function public.mail_invoice_message_body_again_as(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.mail_invoice_message_body_again_as(uuid, uuid, uuid) to service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it; first move the app back, so nothing sends 'body') -------------
--   1. Remove the function mail_invoice_message_body_again_as(uuid, uuid, uuid). A mail it put back and the timer did not
--      finish yet stays 'processing' — the timer still takes it (as any mail left after its lease).
--   2. mail_invoice_file_register: run 20261228009900_mail_invoice_delete.sql's section 3 again (9900's version, no 'body').
--   3. The constraint: only when no row has source 'body' (select count(*) from mail_invoice_files where source = 'body' → 0;
--      files that are there must be kept — then leave it): add back
--      mail_invoice_files_source_check check (source in ('attachment', 'eml', 'link', 'raw')), then remove
--      mail_invoice_files_source_10300_check.
-- ============================================================================================================================
