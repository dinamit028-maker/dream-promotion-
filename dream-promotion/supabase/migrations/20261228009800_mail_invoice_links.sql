-- ============================================================================================================================
-- Migration 20261228009800 — "חשבוניות מהמייל": invoices that come as a LINK in the mail (a button "להורדת המסמך" — EZcount
-- and the like), the document's identity (supplier tax id, number, type, before VAT, VAT) and one invoice counted once.
-- tests/sql/mail-invoice-links.check.sql. Prepared only: NOT applied to the live database.
--
-- What:
--   1. NEW table mail_invoice_links — one link of a mail (the server finds it in the mail's body). The full url may carry a
--      token: the SERVER ONLY — RLS on, no permissive policy (restrictive ones as a second layer), nothing granted to anon / authenticated; never in any answer to the screen.
--      One row per mail and url (unique (message_id, url_sha256) — the sha-256 of the url, made here). The host is the url's
--      (checked here). status: pending → downloading (the timer's lease, 2 minutes, 3 attempts) → downloaded / duplicate /
--      expired / needs_review / blocked / failed. Its business is its mail's (a trigger). "Not ready yet" (next_try_at,
--      not_ready_count): given back without counting the attempt — 12 times, within the first 24 hours. As a second layer, the
--      restrictive policies of 9600's tables (_business_gate, _finance_privacy, _cashier_none, _calendar_only,
--      _whole_business, _viewer_*) — and still nothing granted, no permissive policy.
--      NEW functions (service role only):
--        mail_invoice_link_register(message, url, host, vendor, status default 'pending', reason default null)
--                                                                                          → jsonb  (the same url again: its row)
--        mail_invoice_links_claim(limit default 5)                                         → table  (with the url — the server)
--        mail_invoice_link_finish(link, status, reason default null, file default null, retry_at default null)
--                                                                                          → jsonb  (retry_at: "not ready yet" —
--                                                                    the attempt not counted; 12 times, within 24 hours)
--        mail_invoice_links_as(user, business, month default null)                         → table  (NO url — for the screen)
--        mail_invoice_link_retry_as(user, business, link)                                  → jsonb  (owner / write; no new row)
--   2. mail_invoice_files + source ('attachment' / 'eml' / 'link' / 'raw', default 'attachment' — every row there: attachment),
--      supplier_tax_id (9 digits), invoice_number (up to 40), doc_type, amount_before_vat_agorot, vat_agorot, duplicate_of (an
--      older file of the business with the same document), review_reason — all nullable (but source, with its default).
--      edited_fields may also name the five new values and duplicate_of: 9600's check of five names
--      (mail_invoice_files_edited_fields_check) replaced by mail_invoice_files_edited_fields_9800_check — added first, then the
--      old one dropped (every row passes).
--   3. mail_invoice_file_register — a new argument p_source (default 'attachment'): the 7-argument one (9700's) dropped, the
--      8-argument one made — no overload; a call with the old seven (by name or by position) still works.
--   4. mail_invoice_file_ai_finish — five new arguments at the end (defaults null; the old call still works): the 8-argument
--      one (9600's) dropped, the 13-argument one made. As before, never over a value a person set (edited_fields). New:
--        - the document's identity read: supplier_tax_id, invoice_number, doc_type, amount_before_vat_agorot, vat_agorot;
--        - a date before 2015 or more than a year ahead: not kept (as 9600), review_reason 'doc_date_out_of_range', the month
--          stays the received month; a later answer with a good date (or a person's date) clears it;
--        - one invoice counted once: another visible (not hidden) file of the business, not a duplicate itself, with the same
--          document — the same supplier_tax_id + doc_type + invoice_number (all three set, on both); or, when either has no
--          tax id, the same supplier (expense_norm_supplier, 4400) + invoice_number (expense_norm_number) + doc_date +
--          total_agorot (all set) — the newer of the two gets duplicate_of = the older. The file stays stored (and listed);
--          the summary leaves it out; the server leaves it out of the ZIP. A person decides otherwise with edit_as
--          (duplicate_of) — then it is never marked again. (The same bytes are already one file — sha256, 9600.) The
--          tax-id path also needs the same total or the same date (a chain's numbers repeat per branch / each year).
--      - the business's own document (a copy of an invoice the business issued, mailed by its invoicing software): the tax id
--        read = the business's own (register_settings.dealer_number / company_number — what its documents use) →
--        review_reason 'own_document': out of the sums and never a duplicate's original, until a person marks it reviewed.
--   5. mail_invoice_summary_as — dropped and made again (the return type): duplicates and own documents out of files / total /
--      estimates / pending; two more columns at the end — review_files (per month: visible files with a review_reason, by the file's
--      month, and links needs_review / expired / failed / blocked, by the mail's received month) and duplicate_files (per
--      month). The ten columns of 9700 keep their names and order.
--   6. mail_invoice_file_edit_as — REPLACED (the same signature): also supplier_tax_id, invoice_number, doc_type,
--      amount_before_vat_agorot, vat_agorot, duplicate_of (null, or another visible original of the business) and reviewed
--      (true — review_reason cleared); confirm also locks the five new values. Hiding an original: its oldest duplicate (a
--      visible one first) becomes the original and the others point to it (the invoice still counted once); showing a file
--      again: a duplicate of the visible original of its document, if there is one.
--
-- Replaces / drops these (compare md5(replace(prosrc, E'\r', '')) on the live database first — the old, from a local database
-- with 9600 and 9700):
--   mail_invoice_file_register(uuid, text, text, text, bigint, text, text)       364a6c97c6ef7dd43ae166e77c2c93ee  (9700; dropped)
--   mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text) b76f3dc5cf581688c11e379595fa2ada  (9600; dropped)
--   mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb)                            77c7ae72771353c1b43d5011fb5008ac  (9600)
--   mail_invoice_summary_as(uuid, uuid)                                           f3cf89276f7ccd058807e264b9f2cd55  (9700; dropped)
-- Re-run order: running 9600 or 9700 again after this one stops at mail_invoice_summary_as (the return type) — the SQL Editor
-- rolls the paste back. To run one of them again anyway: first drop mail_invoice_summary_as(uuid, uuid), then 9600 / 9700 —
-- they would make again the old register / ai_finish NEXT TO these (an overload): then drop those old signatures and run this
-- one again. Running 9600's edit_as alone again refuses the new keys — run this one again.
--
-- Additions, idempotent; no existing row changes (the new columns: null / 'attachment'). Not additions: one check constraint
-- replaced (a wider one) and three functions dropped and made again (summary, register, ai_finish) — the file has "drop" and
-- (in function bodies) "update": the SQL Editor, as one script, not the MCP. Deploy order: this migration first, then the app
-- (the old app calls register / ai_finish by name with the old arguments — still valid; it reads the summary by column name).
-- Runs after 9700 (and 4400's expense_norm_*) — it stops at the top without them, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.mail_invoice_files') is null or to_regclass('public.mail_invoice_messages') is null
     or to_regprocedure('public.mail_invoice_bulk_progress(uuid, uuid, int, int, int, int)') is null
     or to_regprocedure('public.mail_invoice_role(uuid, uuid)') is null or to_regprocedure('public.mail_invoice_lock(uuid)') is null
     or to_regprocedure('public.mail_invoice_clean(text, int)') is null
     or to_regprocedure('public.expense_norm_supplier(text)') is null or to_regprocedure('public.expense_norm_number(text)') is null
     or not exists (select 1 from pg_constraint where conrelid = to_regclass('public.mail_invoice_files') and conname = 'mail_invoice_files_category_9700_check') then
    raise exception 'migration 20261228009800 runs after 20261228009700 (mail invoices: utilities and the bulk cursor) — run it first; nothing was changed';
  end if;
end $$;

-- ============================================================================================================================
-- 1. mail_invoice_files — the document's identity, where it came from, one invoice once
-- ============================================================================================================================
alter table public.mail_invoice_files add column if not exists source text not null default 'attachment'
  check (source in ('attachment', 'eml', 'link', 'raw'));
alter table public.mail_invoice_files add column if not exists supplier_tax_id text check (supplier_tax_id is null or supplier_tax_id ~ '^[0-9]{9}$');
alter table public.mail_invoice_files add column if not exists invoice_number text
  check (invoice_number is null or length(invoice_number) between 1 and 40);
alter table public.mail_invoice_files add column if not exists doc_type text
  check (doc_type is null or doc_type in ('tax_invoice', 'tax_invoice_receipt', 'receipt', 'invoice', 'credit_note', 'proforma', 'other'));
alter table public.mail_invoice_files add column if not exists amount_before_vat_agorot bigint
  check (amount_before_vat_agorot is null or amount_before_vat_agorot between -10000000000 and 10000000000);
alter table public.mail_invoice_files add column if not exists vat_agorot bigint
  check (vat_agorot is null or vat_agorot between -10000000000 and 10000000000);
alter table public.mail_invoice_files add column if not exists duplicate_of uuid references public.mail_invoice_files (id)
  check (duplicate_of is null or duplicate_of <> id);
alter table public.mail_invoice_files add column if not exists review_reason text
  check (review_reason is null or review_reason ~ '^[a-z0-9_]{1,40}$');
create index if not exists mail_invoice_files_identity_idx on public.mail_invoice_files (business_id, invoice_number)
  where invoice_number is not null and duplicate_of is null;
create index if not exists mail_invoice_files_duplicate_idx on public.mail_invoice_files (duplicate_of) where duplicate_of is not null;

-- edited_fields: the five of 9600, the five new values and duplicate_of (a person's decision)
do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_files'::regclass and conname = 'mail_invoice_files_edited_fields_9800_check') then
    alter table public.mail_invoice_files add constraint mail_invoice_files_edited_fields_9800_check
      check (edited_fields <@ array['category', 'supplier', 'doc_date', 'total_agorot', 'currency', 'supplier_tax_id', 'invoice_number',
                                    'doc_type', 'amount_before_vat_agorot', 'vat_agorot', 'duplicate_of']::text[]);
  end if;
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.mail_invoice_files'::regclass and k.contype = 'c' and k.conname <> 'mail_invoice_files_edited_fields_9800_check'
              and pg_get_constraintdef(k.oid) like '%edited_fields <@%' and pg_get_constraintdef(k.oid) not like '%invoice_number%' loop
    execute format('alter table public.mail_invoice_files drop constraint %I', c.conname);
  end loop;
end $$;

-- ============================================================================================================================
-- 2. mail_invoice_links — the server only (the url may carry a token)
-- ============================================================================================================================
create table if not exists public.mail_invoice_links (
  id               uuid primary key default gen_random_uuid(),
  business_id      uuid not null,
  message_id       uuid not null references public.mail_invoice_messages (id),
  url              text not null check (length(url) between 12 and 2048 and url ~ '^https://'),
  url_sha256       text not null check (url_sha256 ~ '^[0-9a-f]{64}$'),
  host             text not null check (host ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' and length(host) <= 253),
  vendor           text not null default 'generic' check (vendor ~ '^[a-z0-9_]{1,30}$'),
  status           text not null default 'pending'
                   check (status in ('pending', 'downloading', 'downloaded', 'duplicate', 'expired', 'needs_review', 'blocked', 'failed')),
  reason           text check (reason is null or length(reason) <= 200),
  attempts         int not null default 0 check (attempts between 0 and 100),
  file_id          uuid references public.mail_invoice_files (id),
  processing_until timestamptz,
  next_try_at      timestamptz,
  not_ready_count  int not null default 0 check (not_ready_count between 0 and 100),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (message_id, url_sha256),
  check ((status = 'downloading') = (processing_until is not null)),
  check (status not in ('downloaded', 'duplicate') or file_id is not null)
);
alter table public.mail_invoice_links add column if not exists next_try_at timestamptz;
alter table public.mail_invoice_links add column if not exists not_ready_count int not null default 0
  check (not_ready_count between 0 and 100);
create index if not exists mail_invoice_links_business_idx on public.mail_invoice_links (business_id, created_at);
create index if not exists mail_invoice_links_todo_idx on public.mail_invoice_links (created_at) where status in ('pending', 'downloading');
comment on table public.mail_invoice_links is '9800: links to an invoice found in a forwarded mail — the server only (the url may carry a token).';

create or replace function public.mail_invoice_links_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.business_id is distinct from (select m.business_id from public.mail_invoice_messages m where m.id = new.message_id) then
      raise exception 'mail_link_business: a link is of its mail''s business' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.id, new.business_id, new.message_id, new.url, new.url_sha256, new.host, new.created_at) is distinct from
     (old.id, old.business_id, old.message_id, old.url, old.url_sha256, old.host, old.created_at) then
    raise exception 'mail_link_fixed: a link keeps its business, its mail and its url' using errcode = '42501';
  end if;
  if new.file_id is not null and new.file_id is distinct from old.file_id
     and not exists (select 1 from public.mail_invoice_files f where f.id = new.file_id and f.business_id = new.business_id) then
    raise exception 'mail_link_business: a link''s file is of its business' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.mail_invoice_links_guard() from public, anon, authenticated;
create or replace trigger mail_invoice_links_guard before insert or update on public.mail_invoice_links
  for each row execute function public.mail_invoice_links_guard();

alter table public.mail_invoice_links enable row level security;
revoke all on public.mail_invoice_links from public, anon, authenticated;
grant select, insert, update on public.mail_invoice_links to service_role;
-- a second layer (nothing is granted to the browser, and no permissive policy — so nothing is readable): the restrictive
-- policies of 9600's tables, so a grant made by mistake one day still shows no other business and no cashier anything
do $$
declare
  t constant text := 'mail_invoice_links';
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
-- 3. the links (the server — service role)
-- ============================================================================================================================
-- one link found in a mail. p_status: 'pending' (to download), or 'blocked' / 'needs_review' (the server did not trust it —
-- kept to be shown, never downloaded). p_host — the url's (checked). p_vendor — the server's adapter ('ezcount', 'generic' …).
-- p_reason — why (the server's words, up to 200 characters, cleaned; e.g. why it is needs_review), kept on the row.
-- {id, status, reason, vendor, host, attempts, created}: the same url of the same mail again — its row as it is (created false);
-- {id: null, status: 'limit'} — 50 links of the mail already, or the mail failed for 'limit'.
drop function if exists public.mail_invoice_link_register(uuid, text, text, text, text);
create or replace function public.mail_invoice_link_register(p_message uuid, p_url text, p_host text, p_vendor text,
  p_status text default 'pending', p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.mail_invoice_messages; l public.mail_invoice_links; u text := btrim(coalesce(p_url, ''));
  h text; v text := lower(btrim(coalesce(p_vendor, ''))); st text := coalesce(p_status, 'pending'); sha text;
  r text := nullif(public.mail_invoice_clean(p_reason, 200), '');
begin
  if st not in ('pending', 'blocked', 'needs_review') then
    raise exception 'mail_link: a new link is pending / blocked / needs_review' using errcode = '22023'; end if;
  if length(u) < 12 or length(u) > 2048 or u !~ '^https://' or u ~ '[[:space:][:cntrl:]]' then
    raise exception 'mail_link: the url is https, 12 to 2048 characters' using errcode = '22023'; end if;
  h := lower(substring(u from '^https://([^/:?#@]+)(?:[:/?#]|$)'));
  if h is null or u ~ '^https://[^/?#]*@' or h is distinct from lower(btrim(coalesce(p_host, ''))) then
    raise exception 'mail_link: the host is the url''s' using errcode = '22023'; end if;
  if h ~ '^[0-9.]+$' or h !~ '\.' then raise exception 'mail_link: a host by name (not an address)' using errcode = '22023'; end if;
  if v = '' then v := 'generic'; end if;
  if v !~ '^[a-z0-9_]{1,30}$' then raise exception 'mail_link: vendor is a short code' using errcode = '22023'; end if;
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  if not found then raise exception 'mail_message: no such mail' using errcode = 'P0002'; end if;
  sha := encode(sha256(convert_to(u, 'UTF8')), 'hex');
  perform public.mail_invoice_lock(m.business_id);
  select * into l from public.mail_invoice_links x where x.message_id = m.id and x.url_sha256 = sha;
  if found then
    return jsonb_build_object('id', l.id, 'status', l.status, 'reason', l.reason, 'vendor', l.vendor, 'host', l.host,
                              'attempts', l.attempts, 'created', false);
  end if;
  select * into m from public.mail_invoice_messages x where x.id = p_message;
  if (m.status = 'failed' and m.reason = 'limit') or (select count(*) from public.mail_invoice_links x where x.message_id = m.id) >= 50 then
    return jsonb_build_object('id', null, 'status', 'limit', 'created', false);
  end if;
  insert into public.mail_invoice_links (business_id, message_id, url, url_sha256, host, vendor, status, reason)
  values (m.business_id, m.id, u, sha, h, v, st, r)
  returning * into l;
  return jsonb_build_object('id', l.id, 'status', l.status, 'reason', l.reason, 'vendor', l.vendor, 'host', l.host,
                            'attempts', l.attempts, 'created', true);
end $$;

-- up to p_limit links to download, of active businesses, fair between businesses (round-robin), each leased 2 minutes
-- ('downloading'), attempts + 1; two timers never get the same link (skip locked). A link left 'downloading' after its lease
-- with 3 attempts spent: failed ('attempts'), never handed out again. A link given back "not ready yet" (next_try_at) — not
-- before that time.
create or replace function public.mail_invoice_links_claim(p_limit int default 5)
returns table (id uuid, business_id uuid, message_id uuid, url text, host text, vendor text, attempt int)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  if p_limit is null or p_limit < 1 or p_limit > 20 then raise exception 'mail_link: limit 1 to 20' using errcode = '22023'; end if;
  update public.mail_invoice_links l set status = 'failed', reason = 'attempts', processing_until = null
   where l.status = 'downloading' and l.processing_until <= now() and l.attempts >= 3;
  return query
  with ranked as (
    select l.id, row_number() over (partition by l.business_id order by l.created_at, l.id) as rn, l.created_at
      from public.mail_invoice_links l
     where l.attempts < 3 and public.business_is_active(l.business_id)
       and ((l.status = 'pending' and (l.next_try_at is null or l.next_try_at <= now()))
            or (l.status = 'downloading' and l.processing_until <= now()))),
  picked as (
    select l.id from public.mail_invoice_links l join ranked r on r.id = l.id
     order by r.rn, r.created_at, l.id
     limit p_limit
     for update of l skip locked)
  update public.mail_invoice_links l set status = 'downloading', reason = null, processing_until = now() + interval '2 minutes',
         attempts = l.attempts + 1, next_try_at = null
    from picked where l.id = picked.id and l.attempts < 3
     and ((l.status = 'pending' and (l.next_try_at is null or l.next_try_at <= now()))
          or (l.status = 'downloading' and l.processing_until <= now()))
  returning l.id, l.business_id, l.message_id, l.url, l.host, l.vendor, l.attempts;
end $$;

-- the end of a download. p_status: downloaded (p_file — the file kept, file_register with p_source 'link'), duplicate (p_file
-- — the business's file it already was), expired / needs_review / blocked / failed (+ p_reason, a short code), or pending
-- (a passing failure — given back for the timer, the attempt counted; the third counted one: failed / 'attempts').
-- pending + p_retry_at — "not ready yet" (EZcount's file may answer 404 for its first minutes): back to the queue at
-- p_retry_at (not before now, at most 6 hours ahead, never after the link's first 24 hours) and the attempt NOT counted —
-- at most 12 such returns per link and only within 24 hours of created_at; after that a pending is counted as any other
-- (still not before p_retry_at, at most 6 hours ahead). Only a link pending or downloading changes; any other — as it is
-- (changed false). → {id, status, reason, attempts, file_id, next_try_at, not_ready_count, not_ready, changed}
drop function if exists public.mail_invoice_link_finish(uuid, text, text, uuid);
create or replace function public.mail_invoice_link_finish(p_link uuid, p_status text, p_reason text default null,
  p_file uuid default null, p_retry_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.mail_invoice_links; r text := nullif(btrim(coalesce(p_reason, '')), ''); st text := p_status;
  nr boolean := false; att int; nt timestamptz;
begin
  if p_status is null or p_status not in ('pending', 'downloaded', 'duplicate', 'expired', 'needs_review', 'blocked', 'failed') then
    raise exception 'mail_link: status pending / downloaded / duplicate / expired / needs_review / blocked / failed' using errcode = '22023'; end if;
  if r is not null and r !~ '^[a-z0-9_]{1,40}$' then raise exception 'mail_link: a reason is a short code' using errcode = '22023'; end if;
  if p_status in ('downloaded', 'duplicate') and p_file is null then
    raise exception 'mail_link: downloaded / duplicate name the file' using errcode = '22023'; end if;
  if p_retry_at is not null and p_status <> 'pending' then
    raise exception 'mail_link: a retry time is for pending only' using errcode = '22023'; end if;
  select * into l from public.mail_invoice_links x where x.id = p_link for update;
  if not found then raise exception 'mail_link: no such link' using errcode = 'P0002'; end if;
  if p_file is not null and not exists (select 1 from public.mail_invoice_files f where f.id = p_file and f.business_id = l.business_id) then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if l.status not in ('pending', 'downloading') then
    return jsonb_build_object('id', l.id, 'status', l.status, 'reason', l.reason, 'attempts', l.attempts, 'file_id', l.file_id,
                              'next_try_at', l.next_try_at, 'not_ready_count', l.not_ready_count, 'not_ready', false, 'changed', false);
  end if;
  att := l.attempts;
  if st = 'pending' then
    if p_retry_at is not null then
      nr := l.not_ready_count < 12 and now() < l.created_at + interval '24 hours';
      nt := least(greatest(p_retry_at, now()), now() + interval '6 hours');
      if nr then
        nt := least(nt, l.created_at + interval '24 hours');
        if l.status = 'downloading' then att := greatest(l.attempts - 1, 0); end if;  -- the claim counted it: given back
      end if;
    end if;
    if not nr and att >= 3 then st := 'failed'; r := coalesce(r, 'attempts'); nt := null; end if;
  end if;
  update public.mail_invoice_links set status = st, reason = r, processing_until = null, attempts = att,
         not_ready_count = not_ready_count + case when nr then 1 else 0 end,
         next_try_at = case when st = 'pending' then nt end,
         file_id = case when st in ('downloaded', 'duplicate') then p_file else file_id end
   where id = l.id
  returning * into l;
  return jsonb_build_object('id', l.id, 'status', l.status, 'reason', l.reason, 'attempts', l.attempts, 'file_id', l.file_id,
                            'next_try_at', l.next_try_at, 'not_ready_count', l.not_ready_count, 'not_ready', nr, 'changed', true);
end $$;

-- ============================================================================================================================
-- 4. the links for the screen (through the server, as the signed-in person) — NEVER the url
-- ============================================================================================================================
-- any money reader of the business (mail_invoice_role). p_month 'YYYY-MM' — the links of the mails received that month (Israel);
-- null — the newest 500.
-- (+ next_try_at — a link "not ready yet": when it is tried again; the return type of the first 9800 draft without it — dropped)
do $$
begin
  if coalesce(pg_get_function_result(to_regprocedure('public.mail_invoice_links_as(uuid, uuid, text)')), '%') not like '%next_try_at%'
     and to_regprocedure('public.mail_invoice_links_as(uuid, uuid, text)') is not null then
    drop function public.mail_invoice_links_as(uuid, uuid, text);
  end if;
end $$;
create or replace function public.mail_invoice_links_as(p_user uuid, p_business uuid, p_month text default null)
returns table (id uuid, message_id uuid, host text, vendor text, status text, reason text, attempts int, file_id uuid,
               created_at timestamptz, next_try_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare a timestamptz; b timestamptz;
begin
  if public.mail_invoice_role(p_user, p_business) is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_month is not null then
    if p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'mail_link: month is YYYY-MM' using errcode = '22023'; end if;
    a := (p_month || '-01')::date::timestamp at time zone 'Asia/Jerusalem';
    b := ((p_month || '-01')::date + interval '1 month')::timestamp at time zone 'Asia/Jerusalem';
  end if;
  return query
  select l.id, l.message_id, l.host, l.vendor, l.status, l.reason, l.attempts, l.file_id, l.created_at, l.next_try_at
    from public.mail_invoice_links l join public.mail_invoice_messages m on m.id = l.message_id and m.business_id = l.business_id
   where l.business_id = p_business and (p_month is null or (m.received_at >= a and m.received_at < b))
   order by l.created_at desc, l.id
   limit 500;
end $$;

-- "ניסיון חוזר": a link failed / expired / needs_review back to pending, its attempts from 0 — the same row (never a new one).
-- Owner / write only. Any other status — as it is. → {id, status, reason, attempts, changed}
create or replace function public.mail_invoice_link_retry_as(p_user uuid, p_business uuid, p_link uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.mail_invoice_links; ch boolean := false;
begin
  if public.mail_invoice_role(p_user, p_business) is null or public.mail_invoice_role(p_user, p_business) = 'read' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  select * into l from public.mail_invoice_links x where x.id = p_link and x.business_id = p_business for update;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  if l.status in ('failed', 'expired', 'needs_review') then
    update public.mail_invoice_links set status = 'pending', reason = null, attempts = 0, processing_until = null,
           next_try_at = null, not_ready_count = 0
     where id = l.id returning * into l;
    ch := true;
  end if;
  return jsonb_build_object('id', l.id, 'status', l.status, 'reason', l.reason, 'attempts', l.attempts, 'changed', ch);
end $$;

-- ============================================================================================================================
-- 5. mail_invoice_file_register — + p_source (the 7-argument one of 9700 dropped: no overload). The same as 9700's otherwise.
-- ============================================================================================================================
-- one kept file of a mail. {id, status, created}:
--   'stored'    — kept (created true), or this mail's own file again (a retry — the same sha256, or the same
--                 p_provider_attachment_id of this mail — created false; also a link to the same bytes as its attachment);
--   'duplicate' — the business has it from another mail: this mail points to it (duplicate_file_ids), nothing new is kept;
--   'limit'     — 3,000 files this month: nothing kept, the mail is failed / 'limit';
--   'refused'   — the mail is failed for 'limit' already: nothing kept.
-- p_source — 'attachment' (default), 'eml' (inside a forwarded .eml), 'link' (downloaded from a link), 'raw' (the mail's body).
-- created true → the mail's retry_attempts back to 0 (9700). created false → the object just uploaded is NOT used: removed.
drop function if exists public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text);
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
-- 6. the AI's answer — + the document's identity; the date's range; one invoice counted once (the 8-argument one dropped)
-- ============================================================================================================================
-- the same document as file f, among the business's visible originals (not hidden, not a duplicate, not f, not a file a person
-- kept apart — 'duplicate_of' in its edited_fields): the oldest such file, or null.
create or replace function public.mail_invoice_same_document(f public.mail_invoice_files) returns uuid
language sql stable set search_path = public as $$
  select o.id from public.mail_invoice_files o
   where o.business_id = f.business_id and o.id <> f.id and not o.hidden and o.duplicate_of is null
     and not ('duplicate_of' = any (o.edited_fields)) and o.review_reason is distinct from 'own_document'
     and f.invoice_number is not null and o.invoice_number is not null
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
           and f.total_agorot is not null and o.total_agorot = f.total_agorot))
   order by o.created_at, o.id
   limit 1;
$$;

drop function if exists public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text);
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
  o uuid;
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
    end if;
  end if;
  return jsonb_build_object('id', f.id, 'changed', true, 'ai_status', 'done', 'duplicate_of', f.duplicate_of, 'review_reason', f.review_reason);
end $$;

-- ============================================================================================================================
-- 7. a person — 9600's edit_as and the new values (REPLACED, the same signature)
-- ============================================================================================================================
-- p_patch — only the keys sent change: category, supplier, doc_date, total_agorot, currency, hidden, confirm (as 9600 — confirm
-- now locks the ten values), and: supplier_tax_id (9 digits or null), invoice_number (text up to 40, or null), doc_type (one of
-- the seven or null), amount_before_vat_agorot / vat_agorot (whole agorot or null), duplicate_of (null — "not a duplicate";
-- or the id of a visible original of the business — "a duplicate of …"; either way never marked again by the AI), reviewed
-- (true — review_reason cleared; a doc_date set clears the date's review too). Each value set goes into edited_fields.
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
      e := e || 'duplicate_of'::text;
    when 'reviewed' then
      if v <> 'true'::jsonb then raise exception 'mail_edit: reviewed is true' using errcode = '22023'; end if;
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
-- 8. the summary — duplicates out; review_files and duplicate_files at the end (dropped and made again: the return type)
-- ============================================================================================================================
drop function if exists public.mail_invoice_summary_as(uuid, uuid);
create function public.mail_invoice_summary_as(p_user uuid, p_business uuid)
returns table (month text, category text, files int, total_agorot bigint, estimates int, foreign_files int, hidden_files int,
               no_file_messages int, failed_messages int, pending_files int, review_files int, duplicate_files int)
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
      from public.mail_invoice_files x where x.business_id = p_business and not x.hidden and x.duplicate_of is null
       and x.review_reason is distinct from 'own_document'
     group by x.month, x.category),
  h as (
    select x.month, count(*)::int as n from public.mail_invoice_files x where x.business_id = p_business and x.hidden group by x.month),
  dd as (
    select x.month, count(*)::int as n from public.mail_invoice_files x
     where x.business_id = p_business and not x.hidden and x.duplicate_of is not null group by x.month),
  g as (
    select to_char(m.received_at at time zone 'Asia/Jerusalem', 'YYYY-MM') as month,
           (count(*) filter (where m.status = 'no_file'))::int as no_file, (count(*) filter (where m.status = 'failed'))::int as failed
      from public.mail_invoice_messages m
     where m.business_id = p_business and m.status in ('no_file', 'failed') and m.reason is distinct from 'gmail'
     group by 1),
  rv as (
    select r.month, count(*)::int as n from (
      select x.month from public.mail_invoice_files x
       where x.business_id = p_business and not x.hidden and x.duplicate_of is null and x.review_reason is not null
      union all
      select to_char(m.received_at at time zone 'Asia/Jerusalem', 'YYYY-MM')
        from public.mail_invoice_links l join public.mail_invoice_messages m on m.id = l.message_id and m.business_id = l.business_id
       where l.business_id = p_business and l.status in ('needs_review', 'expired', 'failed', 'blocked')) r
     group by r.month),
  months as (select f.month from f union select h.month from h union select g.month from g union select rv.month from rv
             union select dd.month from dd)
  select mo.month, f.category, coalesce(f.files, 0), coalesce(f.total_agorot, 0)::bigint, coalesce(f.estimates, 0),
         coalesce(f.foreign_files, 0), coalesce(h.n, 0), coalesce(g.no_file, 0), coalesce(g.failed, 0), coalesce(f.pending_files, 0),
         coalesce(rv.n, 0), coalesce(dd.n, 0)
    from months mo
    left join f on f.month = mo.month
    left join h on h.month = mo.month
    left join g on g.month = mo.month
    left join rv on rv.month = mo.month
    left join dd on dd.month = mo.month
   order by 1 desc, 2 nulls last;
end $$;

-- ============================================================================================================================
-- 9. who may call what: the server only (service role); the helper — nobody directly
-- ============================================================================================================================
revoke execute on function public.mail_invoice_link_register(uuid, text, text, text, text, text), public.mail_invoice_links_claim(int),
  public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz), public.mail_invoice_links_as(uuid, uuid, text),
  public.mail_invoice_link_retry_as(uuid, uuid, uuid),
  public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text),
  public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint),
  public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb), public.mail_invoice_summary_as(uuid, uuid),
  public.mail_invoice_same_document(public.mail_invoice_files)
  from public, anon, authenticated;
grant execute on function public.mail_invoice_link_register(uuid, text, text, text, text, text), public.mail_invoice_links_claim(int),
  public.mail_invoice_link_finish(uuid, text, text, uuid, timestamptz), public.mail_invoice_links_as(uuid, uuid, text),
  public.mail_invoice_link_retry_as(uuid, uuid, uuid),
  public.mail_invoice_file_register(uuid, text, text, text, bigint, text, text, text),
  public.mail_invoice_file_ai_finish(uuid, text, text, date, bigint, text, text, text, text, text, text, bigint, bigint),
  public.mail_invoice_file_edit_as(uuid, uuid, uuid, jsonb), public.mail_invoice_summary_as(uuid, uuid)
  to service_role;
revoke execute on function public.mail_invoice_same_document(public.mail_invoice_files) from service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it) ------------------------------------------------------------------
--   1. The functions: remove mail_invoice_link_register, mail_invoice_links_claim, mail_invoice_link_finish, mail_invoice_links_as,
--      mail_invoice_link_retry_as, mail_invoice_same_document; remove the 8-argument mail_invoice_file_register, the
--      13-argument mail_invoice_file_ai_finish and this mail_invoice_summary_as; then run 9600's mail_invoice_file_ai_finish and
--      mail_invoice_file_edit_as and 9700's mail_invoice_file_register and mail_invoice_summary_as again (copy them, with their
--      grants).
--   2. The table mail_invoice_links (the server's only; the files it brought stay in mail_invoice_files) — remove it only when
--      no link is needed any more.
--   3. The new columns of mail_invoice_files may stay (nullable / default). To remove them: first clear duplicate_of, then
--      put back 9600's check of five names in edited_fields (only once no row names another) and remove
--      mail_invoice_files_edited_fields_9800_check.
