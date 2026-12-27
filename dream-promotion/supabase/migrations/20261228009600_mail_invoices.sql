-- ============================================================================================================================
-- Migration 20261228009600 — "חשבוניות מהמייל" (2.161.0): every business gets its own forwarding address
-- (<code>@<MAIL_INVOICES_DOMAIN>); the attachments of the mails forwarded to it (PDF and images only) are kept in an ARCHIVE
-- by month and category, read by AI (supplier, date, total, a suggested category) and corrected by a person.
-- ARCHIVE ONLY: nothing here creates an expense, a document, a payment or anything in the books; no money table is touched.
-- Prepared only: NOT applied to the live database. Tested on a local Postgres 16: tests/sql/mail-invoices.check.sql (rows of two
-- businesses in place before it, the file run twice).
--
-- What:
--   1. mail_invoice_inboxes — one ACTIVE address per business: code (10 lowercase letters / digits, random, unique), active,
--      created_by / created_at, replaced_at; the Gmail forwarding confirmation (gmail_confirm_code / _url / _at / _verified). A replaced
--      address stops receiving (lookup finds only an active one) and never comes back.
--   2. mail_invoice_messages — one row per received mail per business (provider_email_id unique per business: a retried
--      webhook is the same row): from_addr, subject (cut to 300), received_at, files_count, status processing (+
--      processing_until, the server's 90-second lease) / received / no_file / failed (+ reason), retry_attempts (the timer's), duplicate_file_ids (files of this mail already kept from an earlier mail — "כפילות"). inbox_id is a
--      plain uuid (no foreign key, as 9400): the addresses are not backed up, and a restore must not need them.
--   3. mail_invoice_files — one stored attachment (bucket mail-invoices, <business>/<yyyy-mm>/<uuid>.<ext>), sha256 unique per
--      business (the same file twice is kept once), month (from the document date once read, else the received month),
--      category (the fixed list below, or null), supplier, doc_date, total_agorot, currency (ILS), ai_status pending / done /
--      failed / skipped_quota, ai_at, the AI's lease (ai_lease_until, ai_attempts, ai_error), edited_by / edited_at and
--      edited_fields (what a person set — the AI never overwrites it), hidden ("לא חשבונית" — no delete in this phase).
--      Categories (id → label, the same list in TS — a test compares): business קניות לעסק, cleaning ניקיון, equipment ציוד,
--      renovation שיפוץ, private קניות פרטיות, other אחר — mail_invoice_categories().
--   4. RLS: the browser only READS, and only who sees the money — _business_gate, _finance_privacy, _cashier_none,
--      _calendar_only (calendar and agenda members: nothing — added here, not by running 6000 again), _whole_business (a member
--      limited to locations: nothing), _viewer_insert/_update/_delete, and a select policy (_business_read). The browser has no
--      write privilege at all. The addresses (mail_invoice_inboxes) — also only the owner (role owner, access full).
--   5. the bucket mail-invoices — private, 15 MB a file, PDF / JPEG / PNG / WEBP / HEIC, NO browser policy (the server opens a
--      file with a 60-second signed link).
--   6. the server's functions (security definer, search_path = public, service_role only; refused with 'not allowed', 42501):
--        mail_invoice_categories()                                         → text[]   the category ids
--        mail_invoice_role(user, business)                                 → text     'owner' | 'write' | 'read' | null
--        mail_invoice_inbox_open_as(user, business)                        → text     the active code (made if none)   owner
--        mail_invoice_inbox_replace_as(user, business)                     → text     a new code; the old one stops     owner
--        mail_invoice_inbox_as(user, business)                             → jsonb    the active address (or null)      owner
--        mail_invoice_inbox_lookup(code)                                   → table (inbox_id, business_id)  the webhook (no user)
--        mail_invoice_gmail_confirm_save(inbox, code, url, verified)       → boolean  the link only verified, on mail(-settings).google.com/mail/vf-…
--        mail_invoice_message_register(inbox, provider_email_id, from, subject, received_at) → jsonb   'processing' (a 90 s lease);
--                                                                                     idempotent (retake after the lease); the limits
--        mail_invoice_message_finish(message, status, reason, skipped)     → jsonb    received / no_file / failed (+ reason); skipped_files
--        mail_invoice_messages_claim(limit)                                → table    the timer's retry of passing failures (3 at most)
--        mail_invoice_file_by_sha(business, sha256)                        → uuid     a file already kept (before uploading)
--        mail_invoice_file_register(message, storage_path, filename, content_type, size, sha256, provider_attachment_id)
--                                                                          → jsonb    dedupe (sha256; the attachment's id); the limit
--        mail_invoice_files_claim(limit)                                   → table    pending files leased 10 minutes, round-robin by business
--        mail_invoice_file_release(file)                                   → boolean  a claimed file not started: lease and attempt given back
--        mail_invoice_file_ai_finish(file, status, supplier, doc_date, total_agorot, currency, category, error) → jsonb
--        mail_invoice_file_edit_as(user, business, file, patch jsonb)      → jsonb    a person's change              money writers
--        mail_invoice_file_reread_as(user, business, file)                 → jsonb    failed / skipped_quota → pending money writers
--        mail_invoice_summary_as(user, business)                           → table    month × category: files, ILS total, estimates;
--                                                                                     per month: hidden files, no-file and failed mails
--      Limits (in mail_invoice_message_register, Israel time): 300 mails a business a day and 3,000 files a business a month —
--      above them the mail is kept as status failed, reason 'limit' (no file is stored for it); more than 400 mails in one day:
--      not even the row (nothing is stored, the answer says so).
--   7. the backup: the mails and the files (mail_invoice_messages, mail_invoice_files) in the monthly encrypted "personal" run,
--      and the bucket's files in the encrypted file copy, as 9200's other private buckets. NOT the addresses
--      (mail_invoice_inboxes): the code and Gmail's confirmation link are routing secrets — 9200's rule, no token / code in a
--      backup; after a restore the owner opens a new address.
--
-- Replaces two functions of 20261224009200_security_phase4.sql (same signatures — compare md5(replace(prosrc, E'\r', '')) on the
-- live database first; the old md5 of each, from a local database with every migration before this one):
--   backup_tables_personal()   110d2c00f97364080cad00a8191e63c1   (+ mail_invoice_messages, mail_invoice_files; everything it had, in the same order)
--   backup_file_buckets()      06a108b83b04dc194c2b3a421134334f   (+ 'mail-invoices', at the end)
-- backup_tables() is NOT touched. Re-run order: running 9200 again after this one brings the two old versions back (the mail
-- invoices drop out of the backup — nothing else breaks) — then run this one again.
-- Running 6000 / 6400 again is harmless (the _calendar_only policies are already here).
--
-- Additions, idempotent: three new tables, their indexes, triggers, policies and functions, one bucket; no existing row changes
-- — but ONE schema change that is not an addition: 9200's check of backup_files.source_bucket (backup_files_source_bucket_check,
-- the five buckets) is replaced by backup_files_source_bucket_9600_check (the same five and mail-invoices) — added first, then
-- the old one is dropped (every row there passes the new one). So the file has the word "drop" (and "delete": the viewer's
-- delete policy, the rollback notes) — the SQL Editor, as one script, not the MCP.
-- Deploy order: either way — the app before it does not know these tables; the new app hides the screen until they are here.
-- Runs after 9200 (the backup of files) and 6400 (agenda members) — it stops at the top without them, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.backup_tables_personal()') is null or to_regprocedure('public.backup_file_buckets()') is null
     or to_regclass('public.backup_files') is null then
    raise exception 'migration 20261228009600 runs after 20261224009200 (the backup of files) — run it first; nothing was changed';
  end if;
  if to_regprocedure('public.calendar_member()') is null or to_regprocedure('public.my_access()') is null
     or to_regprocedure('public.can_write()') is null or to_regprocedure('public.finance_business_ids()') is null
     or to_regprocedure('public.my_locations()') is null or to_regprocedure('public.current_business_id()') is null
     or to_regprocedure('public.accessible_business_ids()') is null or to_regprocedure('public.business_is_active(uuid)') is null
     or to_regprocedure('public.il_today()') is null or to_regclass('public.finance_access_grants') is null then
    raise exception 'migration 20261228009600: the access functions (3000, 3100, 3200, 4600, 6000) are missing — nothing was changed';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.business_members'::regclass and contype = 'c'
                  and pg_get_constraintdef(oid) like '%agenda%') then
    raise exception 'migration 20261228009600 runs after 20261105006400 (agenda members) — run it first; nothing was changed';
  end if;
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise exception 'migration 20261228009600 needs Storage (storage.buckets) — nothing was changed';
  end if;
end $$;

-- ============================================================================================================================
-- 1. the tables (written only by the server)
-- ============================================================================================================================
create or replace function public.mail_invoice_categories() returns text[]
language sql immutable set search_path = public as $$
  select array['business', 'cleaning', 'equipment', 'renovation', 'private', 'other']::text[];
$$;

create table if not exists public.mail_invoice_inboxes (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null,
  code               text not null unique check (code ~ '^[a-z0-9]{10}$'),
  active             boolean not null default true,
  created_by         uuid,
  created_at         timestamptz not null default now(),
  replaced_at        timestamptz,
  gmail_confirm_code text check (gmail_confirm_code is null or gmail_confirm_code ~ '^[0-9]{4,20}$'),
  gmail_confirm_url  text check (gmail_confirm_url is null or (length(gmail_confirm_url) <= 2000 and gmail_confirm_url like 'https://%')),
  gmail_confirm_at   timestamptz,
  gmail_confirm_verified boolean,   -- the server checked the confirmation mail (DKIM of Google) — only then a link is kept
  check (active = (replaced_at is null)),
  check (gmail_confirm_url is null or gmail_confirm_verified)
);
-- one active address per business
create unique index if not exists mail_invoice_inboxes_active_uq on public.mail_invoice_inboxes (business_id) where active;
create index if not exists mail_invoice_inboxes_business_idx on public.mail_invoice_inboxes (business_id, created_at desc);

create table if not exists public.mail_invoice_messages (
  id                 uuid primary key default gen_random_uuid(),
  business_id        uuid not null,
  inbox_id           uuid,          -- the address it came to: a plain uuid, no foreign key (as 9400) — the addresses are not
                                    -- in the backup, so a restore into an empty database must not need them; checked by
                                    -- mail_invoice_message_register (the address exists and is active)
  provider_email_id  text not null check (length(provider_email_id) between 1 and 200),
  from_addr          text not null default '' check (length(from_addr) <= 320),
  subject            text not null default '' check (length(subject) <= 300),
  received_at        timestamptz not null default now(),
  files_count        int not null default 0 check (files_count between 0 and 1000),
  status             text not null default 'processing' check (status in ('processing', 'received', 'no_file', 'failed')),
  reason             text check (reason is null or reason ~ '^[a-z0-9_]{1,40}$'),
  processing_until   timestamptz,   -- while 'processing': the server's lease (90 seconds); a retry after it takes the mail over
  retry_attempts     int not null default 0 check (retry_attempts between 0 and 100),   -- the timer's retries (messages_claim)
  skipped_files      int not null default 0 check (skipped_files between 0 and 1000),   -- attachments not kept (type / size / count)
  duplicate_file_ids uuid[] not null default '{}' check (cardinality(duplicate_file_ids) <= 100),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (business_id, provider_email_id),
  check (status <> 'failed' or reason is not null),
  check ((status = 'processing') = (processing_until is not null))
);
create index if not exists mail_invoice_messages_business_idx on public.mail_invoice_messages (business_id, received_at desc);
create index if not exists mail_invoice_messages_created_idx on public.mail_invoice_messages (business_id, created_at);
create index if not exists mail_invoice_messages_retry_idx on public.mail_invoice_messages (created_at) where status in ('failed', 'processing');

create table if not exists public.mail_invoice_files (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null,
  message_id     uuid not null references public.mail_invoice_messages (id),
  storage_path   text not null unique check (length(storage_path) between 40 and 200),
  filename       text not null default '' check (length(filename) <= 255),
  content_type   text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic')),
  size           bigint not null check (size between 1 and 15728640),
  sha256         text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  provider_attachment_id text check (provider_attachment_id is null or length(provider_attachment_id) between 1 and 200),   -- Resend's id
  month          text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  category       text check (category is null or category in ('business', 'cleaning', 'equipment', 'renovation', 'private', 'other')),
  supplier       text check (supplier is null or length(supplier) between 1 and 120),
  doc_date       date check (doc_date is null or doc_date between date '2000-01-01' and date '2100-12-31'),
  total_agorot   bigint check (total_agorot is null or total_agorot between -10000000000 and 10000000000),   -- < 0: a credit note
  currency       text not null default 'ILS' check (currency ~ '^[A-Z]{3}$'),
  ai_status      text not null default 'pending' check (ai_status in ('pending', 'done', 'failed', 'skipped_quota')),
  ai_at          timestamptz,
  ai_lease_until timestamptz,
  ai_attempts    int not null default 0 check (ai_attempts between 0 and 100),
  ai_error       text check (ai_error is null or length(ai_error) <= 200),
  edited_by      uuid,
  edited_at      timestamptz,
  edited_fields  text[] not null default '{}'
                 check (edited_fields <@ array['category', 'supplier', 'doc_date', 'total_agorot', 'currency']::text[]),
  hidden         boolean not null default false,
  created_at     timestamptz not null default now(),
  unique (business_id, sha256),
  check (storage_path like business_id::text || '/%')
);
create index if not exists mail_invoice_files_month_idx on public.mail_invoice_files (business_id, month, category);
create index if not exists mail_invoice_files_message_idx on public.mail_invoice_files (message_id);
-- one attachment of a mail is kept once (a retry of the same attachment — the same file)
create unique index if not exists mail_invoice_files_attachment_uq on public.mail_invoice_files (message_id, provider_attachment_id)
  where provider_attachment_id is not null;
create index if not exists mail_invoice_files_created_idx on public.mail_invoice_files (business_id, created_at);
create index if not exists mail_invoice_files_pending_idx on public.mail_invoice_files (created_at) where ai_status = 'pending';

comment on table public.mail_invoice_files is '9600: an ARCHIVE of forwarded invoices — never an expense, a document or a payment.';
comment on column public.mail_invoice_files.edited_fields is '9600: what a person set (mail_invoice_file_edit_as) — the AI never overwrites these.';

-- ---- what a row keeps (whoever writes — the server too) ---------------------------------------------------------------------
create or replace function public.mail_invoice_inboxes_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.id, new.business_id, new.code, new.created_by, new.created_at) is distinct from
     (old.id, old.business_id, old.code, old.created_by, old.created_at) then
    raise exception 'mail_inbox_fixed: an address keeps its business and its code' using errcode = '42501';
  end if;
  if not old.active and (new.active or new.replaced_at is distinct from old.replaced_at) then
    raise exception 'mail_inbox_replaced: a replaced address never receives again' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.mail_invoice_inboxes_guard() from public, anon, authenticated;
create or replace trigger mail_invoice_inboxes_guard before update on public.mail_invoice_inboxes
  for each row execute function public.mail_invoice_inboxes_guard();

create or replace function public.mail_invoice_messages_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.id, new.business_id, new.inbox_id, new.provider_email_id, new.created_at) is distinct from
     (old.id, old.business_id, old.inbox_id, old.provider_email_id, old.created_at) then
    raise exception 'mail_message_fixed: a mail keeps its business and its id' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.mail_invoice_messages_guard() from public, anon, authenticated;
create or replace trigger mail_invoice_messages_guard before update on public.mail_invoice_messages
  for each row execute function public.mail_invoice_messages_guard();

create or replace function public.mail_invoice_files_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.id, new.business_id, new.message_id, new.storage_path, new.content_type, new.size, new.sha256, new.created_at, new.provider_attachment_id)
     is distinct from
     (old.id, old.business_id, old.message_id, old.storage_path, old.content_type, old.size, old.sha256, old.created_at, old.provider_attachment_id) then
    raise exception 'mail_file_fixed: a file keeps its business, its mail, its path and its content' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.mail_invoice_files_guard() from public, anon, authenticated;
create or replace trigger mail_invoice_files_guard before update on public.mail_invoice_files
  for each row execute function public.mail_invoice_files_guard();

-- ============================================================================================================================
-- 2. RLS — the browser reads only, and only who sees the money; the addresses — only the owner
-- ============================================================================================================================
do $$
declare
  t text;
  gate        constant text := 'business_id = (select public.current_business_id()) and business_id in (select public.accessible_business_ids())';
  fin         constant text := 'business_id in (select public.finance_business_ids())';
  full_access constant text := '(select public.my_access()) <> ''register''';
  owner_only  constant text := 'exists (select 1 from public.business_members m where m.business_id = mail_invoice_inboxes.business_id '
                               'and m.user_id = (select auth.uid()) and m.role = ''owner'' and m.access = ''full'')';
begin
  foreach t in array array['mail_invoice_inboxes', 'mail_invoice_messages', 'mail_invoice_files'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from public, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update on public.%I to service_role', t);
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
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_read') then
      execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_business_read', t, gate);
    end if;
  end loop;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_invoice_inboxes' and policyname = 'mail_invoice_inboxes_owner_only') then
    execute format('create policy mail_invoice_inboxes_owner_only on public.mail_invoice_inboxes as restrictive for all to authenticated using (%s) with check (%s)', owner_only, owner_only);
  end if;
end $$;

-- ============================================================================================================================
-- 3. the bucket: private, no browser policy at all (the server hands out a 60-second signed link)
-- ============================================================================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mail-invoices', 'mail-invoices', false, 15728640, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

-- ============================================================================================================================
-- 4. who may do what: 'owner' (role owner, access full) — everything, and the address; 'write' (editor, access full; or the
--    super admin with an open finance access to the business) — edit; 'read' (viewer, access full) — read. A cashier, a
--    calendar / agenda member, a member limited to locations, an inactive business — null (nothing).
-- ============================================================================================================================
create or replace function public.mail_invoice_role(p_user uuid, p_business uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when p_user is null or p_business is null or not public.business_is_active(p_business) then null
    when exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user) then
      (select case when m.access <> 'full' or m.locations is not null then null
                   when m.role = 'owner' then 'owner' when m.role = 'editor' then 'write' when m.role = 'viewer' then 'read' end
         from public.business_members m where m.business_id = p_business and m.user_id = p_user)
    when exists (select 1 from public.profiles p where p.id = p_user and p.is_super_admin)
     and exists (select 1 from public.finance_access_grants g where g.business_id = p_business and g.user_id = p_user
                    and g.revoked_at is null and g.expires_at > now()) then 'write'
  end;
$$;

-- a new code: 10 of [a-z0-9] from gen_random_uuid()'s random bytes (no bias: bytes 252..255 are skipped)
create or replace function public.mail_invoice_new_code() returns text
language plpgsql volatile set search_path = public as $$
declare abc constant text := 'abcdefghijklmnopqrstuvwxyz0123456789'; b bytea; i int; v int; res text := '';
begin
  loop
    b := uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid());
    for i in 0 .. length(b) - 1 loop
      v := get_byte(b, i);
      -- the uuid's version / variant bytes are not random
      if i in (6, 8, 22, 24) or v >= 252 then continue; end if;
      res := res || substr(abc, v % 36 + 1, 1);
      if length(res) = 10 then
        if not exists (select 1 from public.mail_invoice_inboxes x where x.code = res) then return res; end if;
        res := '';
      end if;
    end loop;
  end loop;
end $$;

create or replace function public.mail_invoice_lock(p_business uuid) returns void
language sql volatile set search_path = public as $$
  select pg_advisory_xact_lock(hashtextextended('mail_invoices:' || p_business::text, 0));
$$;

-- the active code of the business; made the first time (the owner only)
create or replace function public.mail_invoice_inbox_open_as(p_user uuid, p_business uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if public.mail_invoice_role(p_user, p_business) is distinct from 'owner' then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.mail_invoice_lock(p_business);
  select x.code into c from public.mail_invoice_inboxes x where x.business_id = p_business and x.active;
  if found then return c; end if;
  c := public.mail_invoice_new_code();
  insert into public.mail_invoice_inboxes (business_id, code, created_by) values (p_business, c, p_user);
  return c;
end $$;

-- a new address; the old one stops receiving at once (the owner only)
create or replace function public.mail_invoice_inbox_replace_as(p_user uuid, p_business uuid) returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if public.mail_invoice_role(p_user, p_business) is distinct from 'owner' then raise exception 'not allowed' using errcode = '42501'; end if;
  perform public.mail_invoice_lock(p_business);
  update public.mail_invoice_inboxes set active = false, replaced_at = now() where business_id = p_business and active;
  c := public.mail_invoice_new_code();
  insert into public.mail_invoice_inboxes (business_id, code, created_by) values (p_business, c, p_user);
  return c;
end $$;

-- the setup card: the active address and its Gmail confirmation, or null (the owner only; never makes one)
create or replace function public.mail_invoice_inbox_as(p_user uuid, p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r public.mail_invoice_inboxes;
begin
  if public.mail_invoice_role(p_user, p_business) is distinct from 'owner' then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into r from public.mail_invoice_inboxes x where x.business_id = p_business and x.active;
  if not found then return null; end if;
  return jsonb_build_object('id', r.id, 'code', r.code, 'created_at', r.created_at, 'gmail_confirm_code', r.gmail_confirm_code,
                            'gmail_confirm_verified', r.gmail_confirm_verified,
                            'gmail_confirm_url', r.gmail_confirm_url, 'gmail_confirm_at', r.gmail_confirm_at);
end $$;

-- the webhook (no user): the active address of this code (case-insensitive) of an active business — else no row
create or replace function public.mail_invoice_inbox_lookup(p_code text)
returns table (inbox_id uuid, business_id uuid)
language sql stable security definer set search_path = public as $$
  select x.id, x.business_id from public.mail_invoice_inboxes x
   where x.code = lower(btrim(coalesce(p_code, ''))) and x.active and public.business_is_active(x.business_id);
$$;

-- Gmail's forwarding confirmation, kept on the address. The code (digits) — kept also unverified (gmail_confirm_verified
-- false); the link — only when p_verified (the server checked the mail's DKIM: Google sent it), and only https on
-- mail.google.com or mail-settings.google.com with a path /mail/vf-…. A verified save replaces anything; an unverified one
-- replaces an unverified one; only a verified confirmation of the last 24 hours blocks the unverified ones. → true saved;
-- false — an address that is not active, nothing valid, or a verified confirmation of the last 24 hours kept.
create or replace function public.mail_invoice_gmail_confirm_save(p_inbox uuid, p_code text, p_url text, p_verified boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare c text := nullif(btrim(coalesce(p_code, '')), ''); u text := nullif(btrim(coalesce(p_url, '')), '');
  v constant boolean := coalesce(p_verified, false); ib public.mail_invoice_inboxes;
begin
  if c is not null and c !~ '^[0-9]{4,20}$' then c := null; end if;
  if u is not null and (not v or length(u) > 2000 or u !~ '^https://(mail|mail-settings)\.google\.com/mail/vf-[^[:space:]]*$') then u := null; end if;
  if c is null and u is null then return false; end if;
  select * into ib from public.mail_invoice_inboxes x where x.id = p_inbox and x.active for update;
  if not found then return false; end if;
  -- only a verified confirmation of the last 24 hours blocks, and only an unverified one: a verified save replaces anything,
  -- an unverified one replaces an unverified one (so a fake first mail never locks the real one out)
  if not v and coalesce(ib.gmail_confirm_verified, false) and ib.gmail_confirm_at > now() - interval '24 hours' then
    return false;
  end if;
  -- one confirmation mail = one pair (the code and the link of the same mail)
  update public.mail_invoice_inboxes set gmail_confirm_code = c, gmail_confirm_url = u, gmail_confirm_verified = v, gmail_confirm_at = now()
   where id = ib.id;
  return true;
end $$;

-- ============================================================================================================================
-- 5. a received mail and its files (the webhook — no user)
-- ============================================================================================================================
-- text from outside: no control characters, trimmed, cut
create or replace function public.mail_invoice_clean(p text, p_max int) returns text
language sql immutable set search_path = public as $$
  select left(btrim(regexp_replace(coalesce(p, ''), '[[:cntrl:]]+', ' ', 'g')), p_max);
$$;

create or replace function public.mail_invoice_message_json(m public.mail_invoice_messages, p_created boolean) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', m.id, 'business_id', m.business_id, 'status', m.status, 'reason', m.reason,
                            'files_count', m.files_count, 'skipped_files', m.skipped_files, 'processing_until', m.processing_until, 'created', p_created,
                            'retake', false, 'stored', m.id is not null);
$$;

-- one mail. New: status 'processing' with a 90-second lease (processing_until) — the server handles it, then
-- mail_invoice_message_finish; or failed / 'limit' past 300 mails today or 3,000 files this month (Israel time); past 400 mails
-- today — nothing stored ({stored: false}). The same provider_email_id again (created false):
--   'processing' with its lease running — {status: 'processing', retake: false} (another call handles it: the server answers
--   503, so Resend tries again later); its lease over — leased again, {status: 'processing', retake: true}: this call resumes
--   it (the files' dedupe by sha256 keeps it idempotent); any other status — the row as it is.
create or replace function public.mail_invoice_message_register(p_inbox uuid, p_provider_email_id text, p_from text, p_subject text,
  p_received_at timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare ib public.mail_invoice_inboxes; m public.mail_invoice_messages; pid text := btrim(coalesce(p_provider_email_id, ''));
  day_start timestamptz := (public.il_today())::timestamp at time zone 'Asia/Jerusalem';
  month_start timestamptz := (date_trunc('month', public.il_today()))::timestamp at time zone 'Asia/Jerusalem';
  mails int; files int; limited boolean;
begin
  if pid = '' or length(pid) > 200 then raise exception 'mail_message: the provider''s id is 1 to 200 characters' using errcode = '22023'; end if;
  select * into ib from public.mail_invoice_inboxes x where x.id = p_inbox;
  if not found then raise exception 'mail_inbox: no such address' using errcode = 'P0002'; end if;
  perform public.mail_invoice_lock(ib.business_id);
  select * into m from public.mail_invoice_messages x where x.business_id = ib.business_id and x.provider_email_id = pid;
  if found then
    if m.status = 'processing' and m.processing_until <= now() then
      -- conditional: the timer (mail_invoice_messages_claim) may have taken it a moment ago — then it is busy
      update public.mail_invoice_messages x set processing_until = now() + interval '90 seconds'
       where x.id = m.id and x.status = 'processing' and x.processing_until <= now()
      returning * into m;
      if found then return public.mail_invoice_message_json(m, false) || jsonb_build_object('retake', true); end if;
      select * into m from public.mail_invoice_messages x where x.business_id = ib.business_id and x.provider_email_id = pid;
    end if;
    return public.mail_invoice_message_json(m, false);
  end if;
  if not ib.active or not public.business_is_active(ib.business_id) then
    raise exception 'mail_inbox: the address does not receive' using errcode = 'P0002';
  end if;
  select count(*) into mails from public.mail_invoice_messages x where x.business_id = ib.business_id and x.created_at >= day_start;
  if mails >= 400 then
    return jsonb_build_object('id', null, 'business_id', ib.business_id, 'status', 'failed', 'reason', 'limit', 'files_count', 0,
                              'created', false, 'stored', false);
  end if;
  select count(*) into files from public.mail_invoice_files x where x.business_id = ib.business_id and x.created_at >= month_start;
  limited := mails >= 300 or files >= 3000;
  insert into public.mail_invoice_messages (business_id, inbox_id, provider_email_id, from_addr, subject, received_at, status, reason,
                                            processing_until)
  values (ib.business_id, ib.id, pid, public.mail_invoice_clean(p_from, 320), public.mail_invoice_clean(p_subject, 300),
          coalesce(p_received_at, now()), case when limited then 'failed' else 'processing' end, case when limited then 'limit' end,
          case when not limited then now() + interval '90 seconds' end)
  returning * into m;
  return public.mail_invoice_message_json(m, true);
end $$;

-- the files' count of a mail: its kept files and its duplicates
create or replace function public.mail_invoice_message_count(p_message uuid) returns void
language sql volatile set search_path = public as $$
  update public.mail_invoice_messages m
     set files_count = least(1000, (select count(*) from public.mail_invoice_files f where f.message_id = m.id) + cardinality(m.duplicate_file_ids))
   where m.id = p_message;
$$;

-- the end of a mail's handling: received (its files are in) / no_file (nothing usable — no file of it may be kept) / failed
-- + a reason (lowercase code; 'timeout' / 'download' / 'provider' / 'storage' — the timer tries again, mail_invoice_messages_claim).
-- p_skipped — the attachments the server did not keep (not a PDF / image, over 15 MB, past 20), 0..1000. The lease ends.
-- A mail failed for 'limit' stays so (returned as it is).
create or replace function public.mail_invoice_message_finish(p_message uuid, p_status text, p_reason text default null,
  p_skipped int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.mail_invoice_messages; r text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if p_status is null or p_status not in ('received', 'no_file', 'failed') then
    raise exception 'mail_message: status received / no_file / failed' using errcode = '22023'; end if;
  if r is not null and r !~ '^[a-z0-9_]{1,40}$' then raise exception 'mail_message: a reason is a short code' using errcode = '22023'; end if;
  if p_status = 'failed' and r is null then raise exception 'mail_message: a failure has a reason' using errcode = '22023'; end if;
  if p_skipped is not null and (p_skipped < 0 or p_skipped > 1000) then raise exception 'mail_message: skipped 0 to 1000' using errcode = '22023'; end if;
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  if not found then raise exception 'mail_message: no such mail' using errcode = 'P0002'; end if;
  perform public.mail_invoice_lock(m.business_id);
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  if m.status = 'failed' and m.reason = 'limit' then return public.mail_invoice_message_json(m, false); end if;
  if p_status = 'no_file' and (exists (select 1 from public.mail_invoice_files f where f.message_id = m.id) or cardinality(m.duplicate_file_ids) > 0) then
    raise exception 'mail_message: a mail with files is not no_file' using errcode = '22023'; end if;
  update public.mail_invoice_messages set status = p_status, reason = r, processing_until = null, skipped_files = coalesce(p_skipped, 0)
   where id = m.id;
  perform public.mail_invoice_message_count(m.id);
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  return public.mail_invoice_message_json(m, false);
end $$;

-- the timer's retry of a mail that failed for a passing reason ('timeout' / 'download' / 'provider' / 'storage'), or that stayed
-- 'processing' after its lease (the server stopped): up to p_limit (1..20), oldest first, of active businesses, fewer than 3
-- retries — each leased 90 seconds ('processing'), retry_attempts + 1; two timers at once never get the same mail (skip locked,
-- and the update is conditional — a webhook's retake of the same moment wins one of them). A mail left 'processing' after its
-- lease with 3 retries spent: failed, reason 'attempts' (first, every call).
-- The server handles it as the webhook does, then mail_invoice_message_finish.
create or replace function public.mail_invoice_messages_claim(p_limit int default 3)
returns table (id uuid, business_id uuid, inbox_id uuid, provider_email_id text, attempt int)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if p_limit is null or p_limit < 1 or p_limit > 20 then raise exception 'mail_claim: limit 1 to 20' using errcode = '22023'; end if;
  -- a mail left 'processing' after its lease with its 3 retries spent: failed for good ('attempts' — never retried)
  update public.mail_invoice_messages m set status = 'failed', reason = 'attempts', processing_until = null
   where m.status = 'processing' and m.processing_until <= now() and m.retry_attempts >= 3;
  return query
  with picked as (
    select m.id from public.mail_invoice_messages m
     where m.retry_attempts < 3 and public.business_is_active(m.business_id)
       and ((m.status = 'failed' and m.reason in ('timeout', 'download', 'provider', 'storage'))
            or (m.status = 'processing' and m.processing_until <= now()))
     order by m.created_at, m.id
     limit p_limit
     for update of m skip locked)
  update public.mail_invoice_messages m set status = 'processing', reason = null, processing_until = now() + interval '90 seconds',
         retry_attempts = m.retry_attempts + 1
    from picked where m.id = picked.id and m.retry_attempts < 3
     and ((m.status = 'failed' and m.reason in ('timeout', 'download', 'provider', 'storage'))
          or (m.status = 'processing' and m.processing_until <= now()))
  returning m.id, m.business_id, m.inbox_id, m.provider_email_id, m.retry_attempts;
end $$;

-- a file the business already has (its sha-256) — the server may skip the upload
create or replace function public.mail_invoice_file_by_sha(p_business uuid, p_sha256 text) returns uuid
language sql stable security definer set search_path = public as $$
  select f.id from public.mail_invoice_files f where f.business_id = p_business and f.sha256 = lower(btrim(coalesce(p_sha256, '')));
$$;

-- one uploaded attachment of a mail. {id, status, created}:
--   'stored'    — kept (created true), or this mail's own file again (a retry — the same sha256, or the same
--                 p_provider_attachment_id of this mail — created false);
--   'duplicate' — the business has it from another mail: this mail points to it (duplicate_file_ids), nothing new is kept;
--   'limit'     — 3,000 files this month: nothing kept, the mail is failed / 'limit';
--   'refused'   — the mail is failed for 'limit' already: nothing kept.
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
  perform public.mail_invoice_message_count(m.id);
  return jsonb_build_object('id', f.id, 'status', 'stored', 'created', true);
end $$;

-- ============================================================================================================================
-- 6. the AI (the timer — no user)
-- ============================================================================================================================
-- up to p_limit pending files, fair between businesses (round-robin: the oldest file of each business, then the second of
-- each…), of active businesses, not hidden, not leased now — each leased for 10 minutes; two timers at once never get the
-- same file (skip locked). The attempt is counted here; a file claimed but not started is given back with
-- mail_invoice_file_release (the attempt returned). A file tried 3 times already: failed ('attempts'), not handed out again.
create or replace function public.mail_invoice_files_claim(p_limit int default 5)
returns table (id uuid, business_id uuid, storage_path text, content_type text, size bigint, filename text, attempt int)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if p_limit is null or p_limit < 1 or p_limit > 50 then raise exception 'mail_claim: limit 1 to 50' using errcode = '22023'; end if;
  update public.mail_invoice_files f set ai_status = 'failed', ai_error = 'attempts', ai_at = now(), ai_lease_until = null
   where f.ai_status = 'pending' and f.ai_attempts >= 3 and (f.ai_lease_until is null or f.ai_lease_until < now());
  return query
  with ranked as (
    select r.id, r.rn, r.created_at from (
      select f.id, f.created_at, row_number() over (partition by f.business_id order by f.created_at, f.id) as rn
        from public.mail_invoice_files f
       where f.ai_status = 'pending' and not f.hidden and (f.ai_lease_until is null or f.ai_lease_until < now())
         and public.business_is_active(f.business_id)) r
     where r.rn <= p_limit),
  picked as (
    select f.id from public.mail_invoice_files f join ranked k on k.id = f.id
     where f.ai_status = 'pending' and not f.hidden and (f.ai_lease_until is null or f.ai_lease_until < now())
     order by k.rn, k.created_at, f.id
     limit p_limit
     for update of f skip locked)
  update public.mail_invoice_files f set ai_lease_until = now() + interval '10 minutes', ai_attempts = f.ai_attempts + 1
    from picked where f.id = picked.id
  returning f.id, f.business_id, f.storage_path, f.content_type, f.size, f.filename, f.ai_attempts;
end $$;

-- a claimed file the timer did not start (out of time, the business's AI cap checked first…): the lease ends and the attempt
-- it took is returned. → true given back; false — not pending and leased (nothing changed).
create or replace function public.mail_invoice_file_release(p_file uuid) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  update public.mail_invoice_files set ai_lease_until = null, ai_attempts = greatest(0, ai_attempts - 1)
   where id = p_file and ai_status = 'pending' and ai_lease_until is not null;
  return found;
end $$;

-- the AI's answer for a pending file: done (the values read), failed / skipped_quota (nothing read). A value a person set
-- (edited_fields) is never overwritten; a doc_date read (and not set by a person) moves the file to its month. A file that
-- is not pending any more — unchanged ({changed: false}).
create or replace function public.mail_invoice_file_ai_finish(p_file uuid, p_status text, p_supplier text default null,
  p_doc_date date default null, p_total_agorot bigint default null, p_currency text default null, p_category text default null,
  p_error text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.mail_invoice_files; e text[]; sup text := nullif(public.mail_invoice_clean(p_supplier, 120), '');
  cur text := upper(btrim(coalesce(p_currency, ''))); d date := p_doc_date;
begin
  if p_status is null or p_status not in ('done', 'failed', 'skipped_quota') then
    raise exception 'mail_ai: status done / failed / skipped_quota' using errcode = '22023'; end if;
  select * into f from public.mail_invoice_files x where x.id = p_file for update;
  if not found then raise exception 'mail_file: no such file' using errcode = 'P0002'; end if;
  if f.ai_status <> 'pending' then return jsonb_build_object('id', f.id, 'changed', false, 'ai_status', f.ai_status); end if;
  e := f.edited_fields;
  if p_status <> 'done' then
    update public.mail_invoice_files set ai_status = p_status, ai_at = now(), ai_lease_until = null,
           ai_error = nullif(public.mail_invoice_clean(p_error, 200), '')
     where id = f.id;
    return jsonb_build_object('id', f.id, 'changed', true, 'ai_status', p_status);
  end if;
  if d is not null and (d < date '2000-01-01' or d > public.il_today() + 366) then d := null; end if;
  if cur !~ '^[A-Z]{3}$' then cur := null; end if;
  update public.mail_invoice_files set
         supplier     = case when 'supplier' = any (e) then supplier else coalesce(sup, supplier) end,
         doc_date     = case when 'doc_date' = any (e) then doc_date else coalesce(d, doc_date) end,
         month        = case when 'doc_date' = any (e) or d is null then month else to_char(d, 'YYYY-MM') end,
         total_agorot = case when 'total_agorot' = any (e) or p_total_agorot is null or abs(p_total_agorot) > 10000000000
                             then total_agorot else p_total_agorot end,
         currency     = case when 'currency' = any (e) then currency else coalesce(cur, currency) end,
         category     = case when 'category' = any (e) or p_category is null or not (p_category = any (public.mail_invoice_categories()))
                             then category else p_category end,
         ai_status = 'done', ai_at = now(), ai_lease_until = null, ai_error = null
   where id = f.id;
  return jsonb_build_object('id', f.id, 'changed', true, 'ai_status', 'done');
end $$;

-- ============================================================================================================================
-- 7. a person (the money writers: owner / editor with access full, or the super admin with an open finance access)
-- ============================================================================================================================
-- p_patch — only the keys sent change: category (an id or null), supplier (text or null), doc_date ('YYYY-MM-DD' or null — the
-- file moves to that month; null — back to the received month), total_agorot (whole agorot, below 0 for a credit note, or
-- null), currency (3
-- letters), hidden (true / false — "לא חשבונית"), confirm (true — the AI's values are accepted as they are: no longer an
-- estimate). Each value set (or confirmed) goes into edited_fields — the AI never overwrites it. → the file's row.
create or replace function public.mail_invoice_file_edit_as(p_user uuid, p_business uuid, p_file uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.mail_invoice_files; k text; v jsonb; e text[]; d date; n numeric; s text; recv text;
begin
  if public.mail_invoice_role(p_user, p_business) is null or public.mail_invoice_role(p_user, p_business) = 'read' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if p_patch is null or jsonb_typeof(p_patch) <> 'object' or p_patch = '{}'::jsonb then
    raise exception 'mail_edit: nothing to change' using errcode = '22023'; end if;
  select * into f from public.mail_invoice_files x where x.id = p_file and x.business_id = p_business for update;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  e := f.edited_fields;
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
      e := e || 'doc_date'::text;
    when 'total_agorot' then
      if jsonb_typeof(v) = 'null' then f.total_agorot := null;
      elsif jsonb_typeof(v) = 'number' then
        n := (v #>> '{}')::numeric;
        if n <> trunc(n) or abs(n) > 10000000000 then raise exception 'mail_edit: total_agorot is whole agorot (below 0 — a credit note)' using errcode = '22023'; end if;
        f.total_agorot := n::bigint;
      else raise exception 'mail_edit: total_agorot is a number' using errcode = '22023'; end if;
      e := e || 'total_agorot'::text;
    when 'currency' then
      if jsonb_typeof(v) <> 'string' or upper(v #>> '{}') !~ '^[A-Z]{3}$' then raise exception 'mail_edit: currency is 3 letters' using errcode = '22023'; end if;
      f.currency := upper(v #>> '{}'); e := e || 'currency'::text;
    when 'hidden' then
      if jsonb_typeof(v) <> 'boolean' then raise exception 'mail_edit: hidden is true / false' using errcode = '22023'; end if;
      f.hidden := (v #>> '{}')::boolean;
    when 'confirm' then
      if v <> 'true'::jsonb then raise exception 'mail_edit: confirm is true' using errcode = '22023'; end if;
      e := e || array['category', 'supplier', 'doc_date', 'total_agorot', 'currency']::text[];
    else
      raise exception 'mail_edit: unknown field %', k using errcode = '22023';
    end case;
  end loop;
  select coalesce(array_agg(distinct x order by x), '{}') into e from unnest(e) x;
  update public.mail_invoice_files set category = f.category, supplier = f.supplier, doc_date = f.doc_date, month = f.month,
         total_agorot = f.total_agorot, currency = f.currency, hidden = f.hidden, edited_fields = e,
         edited_by = p_user, edited_at = now()
   where id = f.id
  returning * into f;
  return to_jsonb(f);
end $$;

-- "קריאה מחדש": a file the AI did not read (failed / skipped_quota) goes back to pending (its attempts from 0). → the row.
create or replace function public.mail_invoice_file_reread_as(p_user uuid, p_business uuid, p_file uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.mail_invoice_files;
begin
  if public.mail_invoice_role(p_user, p_business) is null or public.mail_invoice_role(p_user, p_business) = 'read' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  select * into f from public.mail_invoice_files x where x.id = p_file and x.business_id = p_business for update;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  if f.ai_status in ('failed', 'skipped_quota') then
    update public.mail_invoice_files set ai_status = 'pending', ai_attempts = 0, ai_lease_until = null, ai_error = null
     where id = f.id returning * into f;
  end if;
  return to_jsonb(f);
end $$;

-- the screen's summary (read: any money reader of the business). One row per month and category of the visible (not hidden)
-- files: files, total_agorot (ILS files only — never a sum of currencies; a credit note counts below 0), foreign_files (files
-- in another currency, not in the total), estimates (files no person set or confirmed anything of: edited_fields empty).
-- And per month — the same number on every row of the month: hidden_files ("לא חשבונית", by the file's month — they can be
-- restored), no_file_messages (mails with no usable file) and failed_messages (mails that failed, the limit too), both by the
-- received month (Israel). A month with no visible file but any of these: one row with category null and files 0.
-- Months newest first. Hidden files are never hidden by the database: the server reads them (service role) to list them.
create or replace function public.mail_invoice_summary_as(p_user uuid, p_business uuid)
returns table (month text, category text, files int, total_agorot bigint, estimates int, foreign_files int, hidden_files int,
               no_file_messages int, failed_messages int)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if public.mail_invoice_role(p_user, p_business) is null then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
  with f as (
    select x.month, x.category, count(*)::int as files,
           coalesce(sum(x.total_agorot) filter (where x.currency = 'ILS'), 0)::bigint as total_agorot,
           (count(*) filter (where x.edited_fields = '{}'))::int as estimates,
           (count(*) filter (where x.currency <> 'ILS'))::int as foreign_files
      from public.mail_invoice_files x where x.business_id = p_business and not x.hidden
     group by x.month, x.category),
  h as (
    select x.month, count(*)::int as n from public.mail_invoice_files x where x.business_id = p_business and x.hidden group by x.month),
  g as (
    select to_char(m.received_at at time zone 'Asia/Jerusalem', 'YYYY-MM') as month,
           (count(*) filter (where m.status = 'no_file'))::int as no_file, (count(*) filter (where m.status = 'failed'))::int as failed
      from public.mail_invoice_messages m where m.business_id = p_business and m.status in ('no_file', 'failed')
     group by 1),
  months as (select f.month from f union select h.month from h union select g.month from g)
  select mo.month, f.category, coalesce(f.files, 0), coalesce(f.total_agorot, 0)::bigint, coalesce(f.estimates, 0),
         coalesce(f.foreign_files, 0), coalesce(h.n, 0), coalesce(g.no_file, 0), coalesce(g.failed, 0)
    from months mo
    left join f on f.month = mo.month
    left join h on h.month = mo.month
    left join g on g.month = mo.month
   order by 1 desc, 2 nulls last;
end $$;

-- ============================================================================================================================
-- 8. the backup (REPLACES 9200's two lists — everything they had, in the same order, and the mail invoices at the end)
-- ============================================================================================================================
create or replace function public.backup_tables_personal() returns text[]
language sql immutable set search_path = public as $$
  select array[
               -- the client file (medical)
               'leads', 'lead_activities', 'treatment_types', 'client_treatments', 'client_sessions', 'client_photos',
               'declaration_templates', 'declaration_requests', 'declarations', 'declaration_copy_links',
               'client_file_access', 'client_file_views',
               -- the calendar
               'booking_settings', 'booking_services', 'appointments', 'appointment_events',
               -- leads: staff, departments, routing, notifications, the site's requests and the social inbox
               'lead_staff', 'lead_departments', 'lead_department_rules', 'lead_routing', 'lead_notifications',
               'site_requests', 'social_messages',
               -- attendance and employees (the clock token and the QR code only as their sha-256 — backup_row)
               'departments', 'work_tracks', 'employees', 'employee_private', 'attendance_approvers', 'timeclock_settings',
               'time_entries', 'time_entry_events', 'time_requests', 'absences', 'attendance_months', 'attendance_month_events',
               -- form 101
               'form101_requests', 'form101_submissions',
               -- debt reminders and online orders (customers' names, phones, addresses)
               'debt_reminder_settings', 'debt_reminders', 'debt_reminder_stops', 'orders', 'order_lines',
               -- 9600: the invoices forwarded by mail (the archive — senders, subjects, suppliers). Never mail_invoice_inboxes:
               -- its code and Gmail's confirmation link route mail to the business (a secret, as 9200's rule)
               'mail_invoice_messages', 'mail_invoice_files']::text[];
$$;

create or replace function public.backup_file_buckets() returns text[]
language sql immutable set search_path = public as $$
  select array['client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files', 'mail-invoices']::text[];
$$;

-- backup_files.source_bucket: 9200's check of the five buckets → the six (added first; then the old one goes — every row passes)
do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.backup_files'::regclass and conname = 'backup_files_source_bucket_9600_check') then
    alter table public.backup_files add constraint backup_files_source_bucket_9600_check
      check (source_bucket in ('client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files', 'mail-invoices'));
  end if;
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.backup_files'::regclass and k.contype = 'c' and k.conname <> 'backup_files_source_bucket_9600_check'
              and pg_get_constraintdef(k.oid) like '%source_bucket%' and pg_get_constraintdef(k.oid) not like '%mail-invoices%' loop
    execute format('alter table public.backup_files drop constraint %I', c.conname);
  end loop;
end $$;

-- ============================================================================================================================
-- 9. who may call what: the server only (service role); the helpers — nobody directly. (The two replaced backup functions
--    keep 9200's grants: create or replace does not change them.)
-- ============================================================================================================================
revoke execute on function public.mail_invoice_categories(), public.mail_invoice_role(uuid, uuid), public.mail_invoice_new_code(),
  public.mail_invoice_lock(uuid), public.mail_invoice_inbox_open_as(uuid, uuid), public.mail_invoice_inbox_replace_as(uuid, uuid),
  public.mail_invoice_inbox_as(uuid, uuid), public.mail_invoice_inbox_lookup(text), public.mail_invoice_gmail_confirm_save(uuid, text, text, boolean),
  public.mail_invoice_clean(text, int), public.mail_invoice_messages_claim(int), public.mail_invoice_file_release(uuid),
  public.mail_invoice_summary_as(uuid, uuid), public.mail_invoice_message_json(public.mail_invoice_messages, boolean),
  public.mail_invoice_message_register(uuid, text, text, text, timestamptz), public.mail_invoice_message_count(uuid),
  public.mail_invoice_message_finish(uuid, text, text, int), public.mail_invoice_file_by_sha(uuid, text),
  public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text), public.mail_invoice_files_claim(int),
  public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text),
  public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb), public.mail_invoice_file_reread_as(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.mail_invoice_categories(), public.mail_invoice_role(uuid, uuid),
  public.mail_invoice_inbox_open_as(uuid, uuid), public.mail_invoice_inbox_replace_as(uuid, uuid),
  public.mail_invoice_inbox_as(uuid, uuid), public.mail_invoice_inbox_lookup(text), public.mail_invoice_gmail_confirm_save(uuid, text, text, boolean),
  public.mail_invoice_message_register(uuid, text, text, text, timestamptz), public.mail_invoice_message_finish(uuid, text, text, int),
  public.mail_invoice_messages_claim(int), public.mail_invoice_file_release(uuid), public.mail_invoice_summary_as(uuid, uuid),
  public.mail_invoice_file_by_sha(uuid, text), public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text),
  public.mail_invoice_files_claim(int), public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text),
  public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb), public.mail_invoice_file_reread_as(uuid, uuid, uuid)
  to service_role;
revoke execute on function public.mail_invoice_new_code(), public.mail_invoice_lock(uuid), public.mail_invoice_clean(text, int),
  public.mail_invoice_message_json(public.mail_invoice_messages, boolean), public.mail_invoice_message_count(uuid) from service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it) ------------------------------------------------------------------
--   1. Run 20261224009200's backup_tables_personal() and backup_file_buckets() again (copy them from that file): the mail
--      invoices leave the backup. The constraint backup_files_source_bucket_9600_check may stay (it allows what 9200's did,
--      and mail-invoices); a file copy of the bucket already made stays a record.
--   2. The screen is hidden while the tables are missing — to switch the feature off it is enough to remove the webhook's
--      secret in Vercel. To remove it completely: the functions mail_invoice_* (Postgres's statement for removing a
--      function), the triggers mail_invoice_*_guard, then the tables mail_invoice_files, mail_invoice_messages,
--      mail_invoice_inboxes (in this order — the files point to the mails, the mails to the addresses) — losing the archive;
--      and the bucket mail-invoices with its objects (Storage → the bucket → empty, then remove).
