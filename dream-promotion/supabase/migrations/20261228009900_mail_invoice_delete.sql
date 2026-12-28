-- ============================================================================================================================
-- Migration 20261228009900 — "חשבוניות מהמייל": the owner deletes a file (and the archive remembers it), a re-read of every
-- file, and two more rules so the same invoice is not counted twice (the bulk forward of 28.12.2026: December's duplicates).
-- tests/sql/mail-invoice-delete.check.sql. Prepared only: NOT applied to the live database.
--
-- What:
--   1. NEW table mail_invoice_deleted — the memory of a deleted file: one row per business and sha256 (+ what the file was:
--      its id — no foreign key, the file is gone —, name, supplier, number, date, total, who and when). The server only: RLS
--      on, nothing granted to anon / authenticated, no permissive policy (the 8 restrictive ones of mail_invoice_links as a
--      second layer); service_role — select / insert.
--   2. mail_invoice_links — a new status 'deleted' (the link's file was deleted by the owner; file_id null). The status
--      check (9800's, the column's own) is replaced by mail_invoice_links_status_9900_check — added first, then the old one
--      dropped (every row passes). Never claimed (mail_invoice_links_claim takes pending / downloading only), never retried
--      (mail_invoice_link_retry_as reopens failed / expired / needs_review only), not in the summary's review_files (rv:
--      needs_review / expired / failed / blocked) — none of the three changed.
--   3. NEW mail_invoice_file_delete_as(user, business, file) → {id, storage_path, deleted} — the OWNER only (mail_invoice_role
--      'owner'): the sha256 remembered (mail_invoice_deleted); its duplicates — the oldest of them (a visible one first) the
--      original, the others point to it (as edit_as on hide); its links → 'deleted' (file_id null); mails that point to it
--      (duplicate_file_ids) — removed from the list, and every touched mail's files_count counted again
--      (mail_invoice_message_count); the row deleted. The server then removes the object (storage_path). A file that is not
--      there (or of another business) — 'not allowed'.
--   4. mail_invoice_file_register — REPLACED (the same 8 arguments): a sha256 the owner deleted → {id: null, status:
--      'deleted', created: false} — nothing kept, nothing counted (the server removes the object it uploaded).
--   5. One invoice counted once — two more rules:
--        - mail_invoice_same_document — REPLACED (the same argument): also the SAME FILE MADE AGAIN (other bytes): the same
--          file name (trimmed, not empty, any case) and size, the same supplier (expense_norm_supplier), doc_date and
--          total_agorot → the newer is a duplicate (automatic, as 9800's rules; the same exclusions).
--        - mail_invoice_file_ai_finish — REPLACED (the same 13 arguments): when no duplicate was found — a POSSIBLE duplicate:
--          another visible original of the business (not an own document) with the same supplier, the same total (not 0) and
--          doc_date a day apart at most → the newer of the two gets review_reason 'possible_duplicate' (only when it has no
--          reason; never over doc_date_out_of_range / own_document). Never automatic — both stay counted. Not when a person
--          decided on either ('duplicate_of' in edited_fields). The answer's shape — as 9800.
--        - mail_invoice_file_edit_as — REPLACED (the same signature): duplicate_of set (null or a file) also clears
--          'possible_duplicate'; reviewed (true) on a 'possible_duplicate' also puts 'duplicate_of' in edited_fields (the person
--          decided it is not one — a re-read never flags it again).
--   6. NEW mail_invoice_files_reread_all_as(user, business) → int — owner / write: every visible file of the business the AI
--      can read (the server's aiCanRead) and that is not pending — back to pending (attempts 0). Values a person set stay
--      (ai_finish never overwrites edited_fields); duplicate_of / review_reason untouched (ai_finish only adds).
--      mail_invoice_file_reread_as (one file, 9600) — not changed.
--
-- Replaces (compare md5(replace(prosrc, E'\r', '')) on the live database first — the old = 9800's, live since 28.12.2026):
--   mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)                           844baa0b074c3959330b92acdae42098
--   mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)
--                                                                                                           580b568c7a62c58050c8a2185d043f07
--   mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)                                                      dfaa7d165d9fb282c9a28bd3fa8888d8
--   mail_invoice_same_document(mail_invoice_files)                                                          151fe9e0bf9d07c5c850b621d728dfeb
-- The new md5 (a local database, 9600 → 9900): register d76ef40c58eb4742721e4fc4875911ff, ai_finish e6b7eaf077613b025c2db7e6c9d53031,
-- edit_as e9e4a48cfb4dc144c6dc5357b3c6b779, same_document 94239c7b215b42de817a95145922f8a2; NEW delete_as
-- 2f84f681fd4bcbf1271839696f6632a7, reread_all_as f7969b21fc5d9e5c766a4976901b676a.
-- Not changed (checked): mail_invoice_summary_as 72017cfe…, mail_invoice_links_claim 59a5e730…, mail_invoice_link_retry_as
-- 37a37e52…, mail_invoice_links_guard 97bcc4f9… (a link's file_id may become null), mail_invoice_file_reread_as.
-- Re-run order: running 9800 again after this one brings back its register / ai_finish / edit_as / same_document (no delete
-- memory in the register, no new rules) — then run this one again.
--
-- Additions, idempotent; no existing row changes. Not additions: one check constraint replaced (a wider one) — the file has
-- "drop" (that constraint) and, in function bodies, "update" and "delete" (mail_invoice_file_delete_as): the SQL Editor, as
-- one script, not the MCP. Deploy order: this migration first, then the app (the old app never calls the new functions; the
-- register's new answer 'deleted' can only come after a delete, which only the new app does).
-- Runs after 9800 — it stops at the top without it, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.mail_invoice_links') is null or to_regclass('public.mail_invoice_files') is null
     or to_regprocedure('public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint)') is null
     or to_regprocedure('public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text)') is null
     or to_regprocedure('public.mail_invoice_same_document(public.mail_invoice_files)') is null
     or to_regprocedure('public.mail_invoice_message_count(uuid)') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'mail_invoice_files'
                     and column_name = 'duplicate_of') then
    raise exception 'migration 20261228009900 runs after 20261228009800 (mail invoices: links and the document''s identity) — run it first; nothing was changed';
  end if;
end $$;

-- ============================================================================================================================
-- 1. mail_invoice_deleted — the server only: a deleted file is never stored again
-- ============================================================================================================================
create table if not exists public.mail_invoice_deleted (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null,
  sha256         text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  file_id        uuid,             -- the file that was deleted: no foreign key (it is gone)
  filename       text check (filename is null or length(filename) <= 255),
  supplier       text check (supplier is null or length(supplier) <= 120),
  invoice_number text check (invoice_number is null or length(invoice_number) <= 40),
  doc_date       date,
  total_agorot   bigint,
  deleted_by     uuid,
  deleted_at     timestamptz not null default now(),
  unique (business_id, sha256)
);
comment on table public.mail_invoice_deleted is '9900: files the owner deleted from the mail archive — the server only; the same file (sha256) forwarded again is never stored again.';

alter table public.mail_invoice_deleted enable row level security;
revoke all on public.mail_invoice_deleted from public, anon, authenticated;
revoke update, delete, truncate, references, trigger on public.mail_invoice_deleted from service_role;   -- Supabase's default privileges
grant select, insert on public.mail_invoice_deleted to service_role;                                      -- the memory is only added to
-- a second layer (nothing is granted to the browser, and no permissive policy — so nothing is readable): 9800's restrictive
-- policies of mail_invoice_links
do $$
declare
  t constant text := 'mail_invoice_deleted';
  gate        constant text := 'business_id = (select public.current_business_id()) and business_id in (select public.accessible_business_ids())';
  fin         constant text := 'business_id in (select public.finance_business_ids())';
  full_access constant text := '(select public.my_access()) <> ''register''';
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_gate') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_business_gate', t, gate, gate);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_finance_privacy') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_finance_privacy', t, fin, fin);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_cashier_none') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_cashier_none', t, full_access, full_access);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_calendar_only') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (not (select public.calendar_member())) with check (not (select public.calendar_member()))', t || '_calendar_only', t);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_whole_business') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using ((select public.my_locations()) is null) with check ((select public.my_locations()) is null)', t || '_whole_business', t);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_viewer_insert') then
    execute format('create policy %I on public.%I as restrictive for insert to authenticated with check ((select public.can_write()))', t || '_viewer_insert', t);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_viewer_update') then
    execute format('create policy %I on public.%I as restrictive for update to authenticated using ((select public.can_write())) with check ((select public.can_write()))', t || '_viewer_update', t);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_viewer_delete') then
    execute format('create policy %I on public.%I as restrictive for delete to authenticated using ((select public.can_write()))', t || '_viewer_delete', t);
  end if;
end $$;

-- ============================================================================================================================
-- 2. mail_invoice_links — + status 'deleted' (its file was deleted by the owner; file_id null)
-- ============================================================================================================================
do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_links'::regclass and conname = 'mail_invoice_links_status_9900_check') then
    alter table public.mail_invoice_links add constraint mail_invoice_links_status_9900_check
      check (status in ('pending', 'downloading', 'downloaded', 'duplicate', 'expired', 'needs_review', 'blocked', 'failed', 'deleted'));
  end if;
  -- 9800's list (the column's own check): the one that names the statuses and not 'deleted'
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.mail_invoice_links'::regclass and k.contype = 'c' and k.conname <> 'mail_invoice_links_status_9900_check'
              and pg_get_constraintdef(k.oid) like '%needs_review%' and pg_get_constraintdef(k.oid) like '%blocked%'
              and pg_get_constraintdef(k.oid) not like '%deleted%' loop
    execute format('alter table public.mail_invoice_links drop constraint %I', c.conname);
  end loop;
end $$;

-- ============================================================================================================================
-- 3. mail_invoice_file_register — + the delete memory (REPLACED, the same 8 arguments; otherwise 9800's)
-- ============================================================================================================================
-- one kept file of a mail. {id, status, created}: as 9800, and
--   'deleted'   — the owner deleted this file (the same sha256) before: nothing kept, nothing counted (id null).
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
  if src not in ('attachment', 'eml', 'link', 'raw') then raise exception 'mail_file: source is attachment / eml / link / raw' using errcode = '22023'; end if;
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
-- 4. one invoice counted once — + the same file made again (REPLACED, the same argument; otherwise 9800's)
-- ============================================================================================================================
-- the same document as file f, among the business's visible originals (not hidden, not a duplicate, not f, not a file a person
-- kept apart — 'duplicate_of' in its edited_fields): the oldest such file, or null.
create or replace function public.mail_invoice_same_document(f public.mail_invoice_files) returns uuid
language sql stable set search_path = public as $$
  select o.id from public.mail_invoice_files o
   where o.business_id = f.business_id and o.id <> f.id and not o.hidden and o.duplicate_of is null
     and not ('duplicate_of' = any (o.edited_fields)) and o.review_reason is distinct from 'own_document'
     and ((f.invoice_number is not null and o.invoice_number is not null
     and public.expense_norm_number(o.invoice_number) = public.expense_norm_number(f.invoice_number)
     and public.expense_norm_number(f.invoice_number) <> ''
     and ((f.supplier_tax_id is not null and o.supplier_tax_id is not null and o.supplier_tax_id = f.supplier_tax_id
           and f.doc_type is not null and o.doc_type = f.doc_type
           -- and the same total or the same date: a chain numbers per branch / from 1 each year — the number alone may repeat
           and ((f.total_agorot is not null and o.total_agorot = f.total_agorot) or (f.doc_date is not null and o.doc_date = f.doc_date)))
       or ((f.supplier_tax_id is null or o.supplier_tax_id is null)
           and f.supplier is not null and o.supplier is not null and public.expense_norm_supplier(f.supplier) <> ''
           and public.expense_norm_supplier(o.supplier) = public.expense_norm_supplier(f.supplier)
           and f.doc_date is not null and o.doc_date = f.doc_date
           and f.total_agorot is not null and o.total_agorot = f.total_agorot)))
       -- 9900: the same file made again (the supplier's system regenerated the PDF — other bytes, another sha256): the same
       -- file name (trimmed, not empty, any case) and size, the same supplier, date and total
       or (btrim(f.filename) <> '' and lower(btrim(o.filename)) = lower(btrim(f.filename)) and o.size = f.size
           and f.supplier is not null and o.supplier is not null and public.expense_norm_supplier(f.supplier) <> ''
           and public.expense_norm_supplier(o.supplier) = public.expense_norm_supplier(f.supplier)
           and f.doc_date is not null and o.doc_date = f.doc_date
           and f.total_agorot is not null and o.total_agorot = f.total_agorot))
   order by o.created_at, o.id
   limit 1;
$$;

-- the AI's answer (REPLACED, the same 13 arguments; otherwise 9800's) — + a possible duplicate, to review (never automatic)
create or replace function public.mail_invoice_file_ai_finish(p_file uuid, p_status text, p_supplier text default null,
  p_doc_date date default null, p_total_agorot bigint default null, p_currency text default null, p_category text default null,
  p_error text default null, p_supplier_tax_id text default null, p_invoice_number text default null, p_doc_type text default null,
  p_before_vat_agorot bigint default null, p_vat_agorot bigint default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.mail_invoice_files; e text[]; sup text := nullif(public.mail_invoice_clean(p_supplier, 120), '');
  cur text := upper(btrim(coalesce(p_currency, ''))); d date := p_doc_date; rr text;
  tax text := regexp_replace(coalesce(p_supplier_tax_id, ''), '[^0-9]', '', 'g');
  num text := nullif(public.mail_invoice_clean(p_invoice_number, 40), '');
  dt text := lower(btrim(coalesce(p_doc_type, '')));
  o uuid; pd public.mail_invoice_files;
begin
  if p_status is null or p_status not in ('done', 'failed', 'skipped_quota') then
    raise exception 'mail_ai: status done / failed / skipped_quota' using errcode = '22023'; end if;
  select * into f from public.mail_invoice_files x where x.id = p_file;
  if not found then raise exception 'mail_file: no such file' using errcode = 'P0002'; end if;
  perform public.mail_invoice_lock(f.business_id);   -- two answers at once never mark each other duplicates
  select * into f from public.mail_invoice_files x where x.id = p_file for update;
  if f.ai_status <> 'pending' then
    return jsonb_build_object('id', f.id, 'changed', false, 'ai_status', f.ai_status, 'duplicate_of', f.duplicate_of, 'review_reason', f.review_reason);
  end if;
  e := f.edited_fields;
  if p_status <> 'done' then
    update public.mail_invoice_files set ai_status = p_status, ai_at = now(), ai_lease_until = null,
           ai_error = nullif(public.mail_invoice_clean(p_error, 200), '')
     where id = f.id;
    return jsonb_build_object('id', f.id, 'changed', true, 'ai_status', p_status, 'duplicate_of', f.duplicate_of, 'review_reason', f.review_reason);
  end if;
  rr := f.review_reason;
  if d is not null and (d < date '2015-01-01' or d > public.il_today() + 365) then
    rr := 'doc_date_out_of_range';
    d := null;   -- as 9600: an implausible date is not kept (the person sets it — the review says why)
  elsif d is not null and rr = 'doc_date_out_of_range' then
    rr := null;
  end if;
  if cur !~ '^[A-Z]{3}$' then cur := null; end if;
  if tax !~ '^[0-9]{9}$' then tax := null; end if;
  if dt not in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'invoice', 'credit_note', 'proforma', 'other') then dt := null; end if;
  update public.mail_invoice_files set
         supplier     = case when 'supplier' = any (e) then supplier else coalesce(sup, supplier) end,
         doc_date     = case when 'doc_date' = any (e) then doc_date else coalesce(d, doc_date) end,
         month        = case when 'doc_date' = any (e) or d is null or rr = 'doc_date_out_of_range' then month else to_char(d, 'YYYY-MM') end,
         total_agorot = case when 'total_agorot' = any (e) or p_total_agorot is null or abs(p_total_agorot) > 10000000000
                             then total_agorot else p_total_agorot end,
         currency     = case when 'currency' = any (e) then currency else coalesce(cur, currency) end,
         category     = case when 'category' = any (e) or p_category is null or not (p_category = any (public.mail_invoice_categories()))
                             then category else p_category end,
         supplier_tax_id = case when 'supplier_tax_id' = any (e) then supplier_tax_id else coalesce(tax, supplier_tax_id) end,
         invoice_number  = case when 'invoice_number' = any (e) then invoice_number else coalesce(num, invoice_number) end,
         doc_type        = case when 'doc_type' = any (e) then doc_type else coalesce(dt, doc_type) end,
         amount_before_vat_agorot = case when 'amount_before_vat_agorot' = any (e) or p_before_vat_agorot is null
                                          or abs(p_before_vat_agorot) > 10000000000 then amount_before_vat_agorot else p_before_vat_agorot end,
         vat_agorot   = case when 'vat_agorot' = any (e) or p_vat_agorot is null or abs(p_vat_agorot) > 10000000000
                             then vat_agorot else p_vat_agorot end,
         review_reason = case when 'doc_date' = any (e) then review_reason else rr end,
         ai_status = 'done', ai_at = now(), ai_lease_until = null, ai_error = null
   where id = f.id
  returning * into f;
  -- the business's own document (the invoicing software mails it a copy of an invoice IT issued): the supplier's tax id read is
  -- the business's own — register_settings' dealer_number / company_number (what its documents carry). To review, out of
  -- the sums; a person's "נבדק" (reviewed) counts it again. Not when a person set the tax id.
  if f.supplier_tax_id is not null and not ('supplier_tax_id' = any (f.edited_fields))
     and exists (select 1 from public.register_settings rs where rs.business_id = f.business_id
                  and f.supplier_tax_id in (nullif(rs.dealer_number, ''), nullif(rs.company_number, ''))) then
    update public.mail_invoice_files set review_reason = 'own_document' where id = f.id returning * into f;
  end if;
  -- one invoice counted once (not when a person decided — duplicate_of in edited_fields; not a hidden file; not an own document)
  if not f.hidden and f.duplicate_of is null and not ('duplicate_of' = any (f.edited_fields)) and f.review_reason is distinct from 'own_document' then
    o := public.mail_invoice_same_document(f);
    if o is not null then
      if (select (x.created_at, x.id) < (f.created_at, f.id) from public.mail_invoice_files x where x.id = o) then
        update public.mail_invoice_files set duplicate_of = o where id = f.id returning * into f;
      else
        update public.mail_invoice_files set duplicate_of = f.id where id = o;
        update public.mail_invoice_files set duplicate_of = f.id where duplicate_of = o and business_id = f.business_id;   -- never a chain
      end if;
    else
      -- 9900: a POSSIBLE duplicate (an invoice and a receipt of the same purchase — two documents, one expense): another visible
      -- original of the business, not an own document, with the same supplier, the same total (not 0) and a date a day apart
      -- at most → the newer of the two to review ('possible_duplicate' — only when it has no other reason). Never automatic:
      -- both stay counted. Not when a person decided on either ('duplicate_of' in its edited_fields).
      select p.* into pd from public.mail_invoice_files p
       where p.business_id = f.business_id and p.id <> f.id and not p.hidden and p.duplicate_of is null
         and not ('duplicate_of' = any (p.edited_fields)) and p.review_reason is distinct from 'own_document'
         and f.supplier is not null and p.supplier is not null and public.expense_norm_supplier(f.supplier) <> ''
         and public.expense_norm_supplier(p.supplier) = public.expense_norm_supplier(f.supplier)
         and f.total_agorot is not null and f.total_agorot <> 0 and p.total_agorot = f.total_agorot
         and f.doc_date is not null and p.doc_date is not null and abs(p.doc_date - f.doc_date) <= 1
       order by p.created_at, p.id
       limit 1;
      if pd.id is not null then
        if (pd.created_at, pd.id) < (f.created_at, f.id) then
          if f.review_reason is null then
            update public.mail_invoice_files set review_reason = 'possible_duplicate' where id = f.id returning * into f;
          end if;
        elsif pd.review_reason is null then
          update public.mail_invoice_files set review_reason = 'possible_duplicate' where id = pd.id;
        end if;
      end if;
    end if;
  end if;
  return jsonb_build_object('id', f.id, 'changed', true, 'ai_status', 'done', 'duplicate_of', f.duplicate_of, 'review_reason', f.review_reason);
end $$;

-- ============================================================================================================================
-- 5. a person — edit_as (REPLACED, the same signature; otherwise 9800's): deciding on a possible duplicate
-- ============================================================================================================================
-- as 9800, and: duplicate_of set (null or a file) — 'possible_duplicate' cleared; reviewed (true) on a 'possible_duplicate' —
-- also 'duplicate_of' in edited_fields (not a duplicate — never flagged again).
create or replace function public.mail_invoice_file_edit_as(p_user uuid, p_business uuid, p_file uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.mail_invoice_files; k text; v jsonb; e text[]; d date; n numeric; s text; recv text; dup uuid; was_hidden boolean;
begin
  if public.mail_invoice_role(p_user, p_business) is null or public.mail_invoice_role(p_user, p_business) = 'read' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'mail_edit: nothing to change' using errcode = '22023'; end if;
  perform public.mail_invoice_lock(p_business);
  select * into f from public.mail_invoice_files x where x.id = p_file and x.business_id = p_business for update;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  e := f.edited_fields; was_hidden := f.hidden;
  for k, v in select * from jsonb_each(p_patch) loop
    case k
    when 'category' then
      if jsonb_typeof(v) = 'null' then f.category := null;
      elsif jsonb_typeof(v) = 'string' and (v #>> '{}') = any (public.mail_invoice_categories()) then f.category := v #>> '{}';
      else raise exception 'mail_edit: category is one of %', public.mail_invoice_categories() using errcode = '22023'; end if;
      e := e || 'category'::text;
    when 'supplier' then
      if jsonb_typeof(v) not in ('null', 'string') then raise exception 'mail_edit: supplier is text' using errcode = '22023'; end if;
      s := nullif(public.mail_invoice_clean(v #>> '{}', 120), '');
      f.supplier := s; e := e || 'supplier'::text;
    when 'doc_date' then
      if jsonb_typeof(v) = 'null' then d := null;
      elsif jsonb_typeof(v) = 'string' and (v #>> '{}') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        begin d := (v #>> '{}')::date; exception when others then raise exception 'mail_edit: doc_date is a date' using errcode = '22023'; end;
        if d < date '2000-01-01' or d > public.il_today() + 366 then raise exception 'mail_edit: doc_date out of range' using errcode = '22023'; end if;
      else raise exception 'mail_edit: doc_date is YYYY-MM-DD' using errcode = '22023'; end if;
      f.doc_date := d;
      if d is not null then f.month := to_char(d, 'YYYY-MM');
      else
        select to_char(m.received_at at time zone 'Asia/Jerusalem', 'YYYY-MM') into recv from public.mail_invoice_messages m where m.id = f.message_id;
        f.month := recv;
      end if;
      if f.review_reason = 'doc_date_out_of_range' then f.review_reason := null; end if;
      e := e || 'doc_date'::text;
    when 'total_agorot', 'amount_before_vat_agorot', 'vat_agorot' then
      if jsonb_typeof(v) = 'null' then n := null;
      elsif jsonb_typeof(v) = 'number' then
        n := (v #>> '{}')::numeric;
        if n <> trunc(n) or abs(n) > 10000000000 then raise exception 'mail_edit: % is whole agorot (below 0 — a credit note)', k using errcode = '22023'; end if;
      else raise exception 'mail_edit: % is a number', k using errcode = '22023'; end if;
      if k = 'total_agorot' then f.total_agorot := n::bigint;
      elsif k = 'amount_before_vat_agorot' then f.amount_before_vat_agorot := n::bigint;
      else f.vat_agorot := n::bigint; end if;
      e := e || k;
    when 'currency' then
      if jsonb_typeof(v) <> 'string' or upper(v #>> '{}') !~ '^[A-Z]{3}$' then raise exception 'mail_edit: currency is 3 letters' using errcode = '22023'; end if;
      f.currency := upper(v #>> '{}'); e := e || 'currency'::text;
    when 'supplier_tax_id' then
      if jsonb_typeof(v) = 'null' then f.supplier_tax_id := null;
      elsif jsonb_typeof(v) = 'string' and regexp_replace(v #>> '{}', '[^0-9]', '', 'g') ~ '^[0-9]{9}$'
            and (v #>> '{}') ~ '^[0-9 -]+$' then f.supplier_tax_id := regexp_replace(v #>> '{}', '[^0-9]', '', 'g');
      else raise exception 'mail_edit: supplier_tax_id is 9 digits' using errcode = '22023'; end if;
      e := e || 'supplier_tax_id'::text;
    when 'invoice_number' then
      if jsonb_typeof(v) not in ('null', 'string') then raise exception 'mail_edit: invoice_number is text' using errcode = '22023'; end if;
      f.invoice_number := nullif(public.mail_invoice_clean(v #>> '{}', 40), ''); e := e || 'invoice_number'::text;
    when 'doc_type' then
      if jsonb_typeof(v) = 'null' then f.doc_type := null;
      elsif jsonb_typeof(v) = 'string' and (v #>> '{}') in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'invoice', 'credit_note', 'proforma', 'other') then
        f.doc_type := v #>> '{}';
      else raise exception 'mail_edit: doc_type is tax_invoice / tax_invoice_receipt / receipt / invoice / credit_note / proforma / other' using errcode = '22023'; end if;
      e := e || 'doc_type'::text;
    when 'duplicate_of' then
      if jsonb_typeof(v) = 'null' then f.duplicate_of := null;
      elsif jsonb_typeof(v) = 'string' and (v #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        dup := (v #>> '{}')::uuid;
        if dup = f.id or not exists (select 1 from public.mail_invoice_files o where o.id = dup and o.business_id = p_business
                                        and o.duplicate_of is null and not o.hidden) then
          raise exception 'mail_edit: duplicate_of is a visible original of this business' using errcode = '22023'; end if;
        if exists (select 1 from public.mail_invoice_files o where o.duplicate_of = f.id) then
          raise exception 'mail_edit: other files are duplicates of this one' using errcode = '22023'; end if;
        f.duplicate_of := dup;
      else raise exception 'mail_edit: duplicate_of is a file id or null' using errcode = '22023'; end if;
      if f.review_reason = 'possible_duplicate' then f.review_reason := null; end if;   -- 9900: the person decided
      e := e || 'duplicate_of'::text;
    when 'reviewed' then
      if v <> 'true'::jsonb then raise exception 'mail_edit: reviewed is true' using errcode = '22023'; end if;
      -- 9900: "נבדק" on a possible duplicate — the person decided it is not one: never flagged again by a re-read
      if f.review_reason = 'possible_duplicate' then e := e || 'duplicate_of'::text; end if;
      f.review_reason := null;
    when 'hidden' then
      if jsonb_typeof(v) <> 'boolean' then raise exception 'mail_edit: hidden is true / false' using errcode = '22023'; end if;
      f.hidden := (v #>> '{}')::boolean;
    when 'confirm' then
      if v <> 'true'::jsonb then raise exception 'mail_edit: confirm is true' using errcode = '22023'; end if;
      e := e || array['category', 'supplier', 'doc_date', 'total_agorot', 'currency', 'supplier_tax_id', 'invoice_number', 'doc_type',
                      'amount_before_vat_agorot', 'vat_agorot']::text[];
    else
      raise exception 'mail_edit: unknown field %', k using errcode = '22023';
    end case;
  end loop;
  select coalesce(array_agg(distinct x order by x), '{}') into e from unnest(e) x;
  update public.mail_invoice_files set category = f.category, supplier = f.supplier, doc_date = f.doc_date, month = f.month,
         total_agorot = f.total_agorot, currency = f.currency, hidden = f.hidden, supplier_tax_id = f.supplier_tax_id,
         invoice_number = f.invoice_number, doc_type = f.doc_type, amount_before_vat_agorot = f.amount_before_vat_agorot,
         vat_agorot = f.vat_agorot, duplicate_of = f.duplicate_of, review_reason = f.review_reason, edited_fields = e,
         edited_by = p_user, edited_at = now()
   where id = f.id
  returning * into f;
  -- hidden: its duplicates count again — the oldest of them (a visible one first) the original, the others its duplicates
  if f.hidden and not was_hidden then
    select o.id into dup from public.mail_invoice_files o where o.duplicate_of = f.id order by o.hidden, o.created_at, o.id limit 1;
    if dup is not null then
      update public.mail_invoice_files set duplicate_of = null where id = dup;
      update public.mail_invoice_files set duplicate_of = dup where duplicate_of = f.id;
    end if;
  -- shown again: a duplicate of the visible original of its document (if any) — never counted twice
  elsif was_hidden and not f.hidden and f.duplicate_of is null and not ('duplicate_of' = any (f.edited_fields))
        and f.review_reason is distinct from 'own_document' then
    dup := public.mail_invoice_same_document(f);
    if dup is not null then
      update public.mail_invoice_files set duplicate_of = dup where id = f.id returning * into f;
    end if;
  end if;
  return to_jsonb(f);
end $$;

-- ============================================================================================================================
-- 6. "מחיקה" — the owner deletes a file (NEW)
-- ============================================================================================================================
-- The owner only (mail_invoice_role 'owner'; the UI asks first). The file of p_business, locked. Its sha256 remembered
-- (mail_invoice_deleted — the same file is never stored again); its duplicates — the oldest of them (a visible one first) the
-- original, the others point to it (still counted once); its links → 'deleted' (file_id null); the mails that point to it
-- (duplicate_file_ids) — removed; the row deleted; every touched mail's files_count again (mail_invoice_message_count — the
-- files of the mail + its duplicate_file_ids, counted after the row is gone). The references to mail_invoice_files: the self
-- reference duplicate_of and mail_invoice_links.file_id (9800) — both cleared first; mail_invoice_messages.duplicate_file_ids
-- (an array, no key). → {id, storage_path, deleted: true}: the server removes the object. Not there — 'not allowed'.
create or replace function public.mail_invoice_file_delete_as(p_user uuid, p_business uuid, p_file uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.mail_invoice_files; dup uuid; mid uuid;
begin
  if public.mail_invoice_role(p_user, p_business) is distinct from 'owner' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.mail_invoice_lock(p_business);
  select * into f from public.mail_invoice_files x where x.id = p_file and x.business_id = p_business for update;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  insert into public.mail_invoice_deleted (business_id, sha256, file_id, filename, supplier, invoice_number, doc_date, total_agorot, deleted_by)
  values (f.business_id, f.sha256, f.id, f.filename, f.supplier, f.invoice_number, f.doc_date, f.total_agorot, p_user)
  on conflict (business_id, sha256) do nothing;
  -- its duplicates count again: the oldest of them (a visible one first) the original, the others its duplicates (as edit_as)
  select o.id into dup from public.mail_invoice_files o where o.duplicate_of = f.id order by o.hidden, o.created_at, o.id limit 1;
  if dup is not null then
    update public.mail_invoice_files set duplicate_of = null where id = dup;
    update public.mail_invoice_files set duplicate_of = dup where duplicate_of = f.id;
  end if;
  update public.mail_invoice_links set status = 'deleted', file_id = null, processing_until = null
   where file_id = f.id and business_id = f.business_id;
  for mid in select m.id from public.mail_invoice_messages m
              where m.business_id = f.business_id and f.id = any (m.duplicate_file_ids) and m.id <> f.message_id loop
    update public.mail_invoice_messages set duplicate_file_ids = array_remove(duplicate_file_ids, f.id) where id = mid;
    perform public.mail_invoice_message_count(mid);
  end loop;
  update public.mail_invoice_messages set duplicate_file_ids = array_remove(duplicate_file_ids, f.id)
   where id = f.message_id and f.id = any (duplicate_file_ids);
  delete from public.mail_invoice_files where id = f.id;
  perform public.mail_invoice_message_count(f.message_id);
  return jsonb_build_object('id', f.id, 'storage_path', f.storage_path, 'deleted', true);
end $$;

-- ============================================================================================================================
-- 7. "קריאה מחדש של הכול" — every file the AI can read, again (NEW)
-- ============================================================================================================================
-- Owner / write. Every visible (not hidden) file of the business that is not pending (done / failed / skipped_quota) and that
-- the AI can read → pending, attempts 0 (the timer reads it: mail_invoice_files_claim, then ai_finish — which never overwrites
-- a value a person set, and only adds a duplicate / a review). duplicate_of and review_reason untouched. → how many.
-- "The AI can read" = the server's aiCanRead (src/lib/server/mail-invoices.ts: SCAN_TYPES and SCAN_MAX_BYTES of
-- supplier-doc-reader.ts — PDF / JPEG / PNG / WEBP / GIF, up to 8 MB; GIF never stored here). Change both together.
create or replace function public.mail_invoice_files_reread_all_as(p_user uuid, p_business uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if public.mail_invoice_role(p_user, p_business) is null or public.mail_invoice_role(p_user, p_business) = 'read' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.mail_invoice_lock(p_business);
  update public.mail_invoice_files set ai_status = 'pending', ai_attempts = 0, ai_lease_until = null, ai_error = null
   where business_id = p_business and not hidden and ai_status in ('done', 'failed', 'skipped_quota')
     and content_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif') and size <= 8 * 1024 * 1024;
  get diagnostics n = row_count;
  return n;
end $$;

-- ============================================================================================================================
-- 8. who may call what: the server only (service role); the helper — nobody directly (9800's grants kept)
-- ============================================================================================================================
revoke execute on function public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text),
  public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint),
  public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb), public.mail_invoice_same_document(public.mail_invoice_files),
  public.mail_invoice_file_delete_as(uuid, uuid, uuid), public.mail_invoice_files_reread_all_as(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text),
  public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint),
  public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb),
  public.mail_invoice_file_delete_as(uuid, uuid, uuid), public.mail_invoice_files_reread_all_as(uuid, uuid)
  to service_role;
revoke execute on function public.mail_invoice_same_document(public.mail_invoice_files) from service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it) ------------------------------------------------------------------
--   1. The functions: remove mail_invoice_file_delete_as(uuid, uuid, uuid) and mail_invoice_files_reread_all_as(uuid, uuid);
--      then run 9800's mail_invoice_file_register, mail_invoice_same_document, mail_invoice_file_ai_finish and
--      mail_invoice_file_edit_as again (copy them, with 9800's grants) — the md5 above.
--   2. A deleted file is gone (its row and, after the server, its object): a rollback does not bring it back. Its memory
--      (mail_invoice_deleted) may stay; remove the table only when the same file forwarded again should be stored again.
--   3. The status 'deleted': only once no link has it (set those to 'failed' by hand first — they have no file), add back
--      9800's list without 'deleted' and remove mail_invoice_links_status_9900_check — or let it stay (wider).
--   4. review_reason 'possible_duplicate' on files: a plain value (9800's check allows any short code) — the old functions
--      leave it; "נבדק" clears it.
