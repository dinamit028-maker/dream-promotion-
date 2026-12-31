-- ============================================================================================================================
-- Migration 20261231010200 — "חשבוניות בקישור": the sender and subject of the mail a link came from.
-- A forward-as-attachment (.eml) has only the OUTER mail's from_addr / subject on mail_invoice_messages (9600) — the screen
-- showed "(בלי נושא)". The server now keeps, on each link, the From / Subject of the mail the link was found in (the inner
-- .eml's, or the outer mail's). tests/sql/mail-invoice-link-origin.check.sql. Prepared only: NOT applied to the live database.
--
-- What:
--   1. mail_invoice_links + origin_from (text, not null, default '', up to 320) and origin_subject (text, not null, default '',
--      up to 300) — every existing row: '' (the screen falls back to the mail's own from / subject).
--   2. NEW mail_invoice_link_origin(p_link uuid, p_from text, p_subject text) → jsonb {id, origin_from, origin_subject, changed}
--      (service role only): sets each of the two ONLY while it is still '' — never over a value already kept; cleaned and cut
--      with mail_invoice_clean (9600). No such link — P0002. Never the url. A trigger keeps a kept value as it is.
--   3. NEW mail_invoice_links_with_origin_as(p_user uuid, p_business uuid, p_month text default null) → table: exactly
--      mail_invoice_links_as (9800 — its latest definition; 9900 / 10000 did not touch it) — the same role check, the same month
--      filter, the same order and limit, never the url — and two more columns at the end: origin_from, origin_subject.
--      A NEW NAME because a function returning a table cannot get more columns by "create or replace" (the return type); the
--      old mail_invoice_links_as stays exactly as it is (the app moves to the new name after this runs).
--
-- Replaces no function (both functions are new). Additions only, idempotent; no existing row changes (the two columns: '').
-- Runs after 20261228009800 (and 9900 / 10000) — it stops at the top without it, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.mail_invoice_links') is null or to_regclass('public.mail_invoice_messages') is null
     or to_regprocedure('public.mail_invoice_clean(text, int)') is null
     or to_regprocedure('public.mail_invoice_role(uuid, uuid)') is null
     or to_regprocedure('public.mail_invoice_links_as(uuid, uuid, text)') is null then
    raise exception 'migration 20261231010200 runs after 20261228009800_mail_invoice_links.sql (mail invoice links) — run it first; nothing was changed';
  end if;
end $$;

-- ---- 1. the two columns ------------------------------------------------------------------------------------------------------
alter table public.mail_invoice_links add column if not exists origin_from text not null default '';
alter table public.mail_invoice_links add column if not exists origin_subject text not null default '';
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.mail_invoice_links'::regclass
                  and conname = 'mail_invoice_links_origin_10200_check') then
    alter table public.mail_invoice_links add constraint mail_invoice_links_origin_10200_check
      check (char_length(origin_from) <= 320 and char_length(origin_subject) <= 300);
  end if;
end $$;
comment on column public.mail_invoice_links.origin_from is '10200: From of the mail the link was found in (the inner .eml''s or the outer mail''s) — set once (mail_invoice_link_origin)';
comment on column public.mail_invoice_links.origin_subject is '10200: Subject of the mail the link was found in — set once (mail_invoice_link_origin)';

-- a kept value is kept: once set (not ''), never changed or cleared
create or replace function public.mail_invoice_links_origin_once() returns trigger
language plpgsql set search_path = public as $$
begin
  if (old.origin_from <> '' and new.origin_from is distinct from old.origin_from)
     or (old.origin_subject <> '' and new.origin_subject is distinct from old.origin_subject) then
    raise exception 'mail_link_origin: the mail''s sender and subject are kept as they are' using errcode = '42501';
  end if;
  return new;
end $$;
revoke execute on function public.mail_invoice_links_origin_once() from public, anon, authenticated;
create or replace trigger mail_invoice_links_origin_once before update on public.mail_invoice_links
  for each row execute function public.mail_invoice_links_origin_once();

-- ---- 2. the server keeps them (service role) ----------------------------------------------------------------------------------
create or replace function public.mail_invoice_link_origin(p_link uuid, p_from text, p_subject text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.mail_invoice_links; f text := public.mail_invoice_clean(p_from, 320); s text := public.mail_invoice_clean(p_subject, 300);
  ch boolean := false;
begin
  select * into l from public.mail_invoice_links x where x.id = p_link for update;
  if not found then raise exception 'mail_link: no such link' using errcode = 'P0002'; end if;
  if (l.origin_from = '' and f <> '') or (l.origin_subject = '' and s <> '') then
    update public.mail_invoice_links x
       set origin_from    = case when x.origin_from = '' then f else x.origin_from end,
           origin_subject = case when x.origin_subject = '' then s else x.origin_subject end
     where x.id = l.id
    returning * into l;
    ch := true;
  end if;
  return jsonb_build_object('id', l.id, 'origin_from', l.origin_from, 'origin_subject', l.origin_subject, 'changed', ch);
end $$;

-- ---- 3. the screen's list, with the two (any reader of the business; NO url) -------------------------------------------------
create or replace function public.mail_invoice_links_with_origin_as(p_user uuid, p_business uuid, p_month text default null)
returns table (id uuid, message_id uuid, host text, vendor text, status text, reason text, attempts int, file_id uuid,
               created_at timestamptz, next_try_at timestamptz, origin_from text, origin_subject text)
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
  select l.id, l.message_id, l.host, l.vendor, l.status, l.reason, l.attempts, l.file_id, l.created_at, l.next_try_at,
         l.origin_from, l.origin_subject
    from public.mail_invoice_links l join public.mail_invoice_messages m on m.id = l.message_id and m.business_id = l.business_id
   where l.business_id = p_business and (p_month is null or (m.received_at >= a and m.received_at < b))
   order by l.created_at desc, l.id
   limit 500;
end $$;

-- ---- 4. who may call what: the server only (service role) ---------------------------------------------------------------------
revoke execute on function public.mail_invoice_link_origin(uuid, text, text), public.mail_invoice_links_with_origin_as(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.mail_invoice_link_origin(uuid, text, text), public.mail_invoice_links_with_origin_as(uuid, uuid, text)
  to service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it; first move the app back to mail_invoice_links_as) ---------------
--   1. Remove the functions mail_invoice_links_with_origin_as(uuid, uuid, text) and mail_invoice_link_origin(uuid, text, text).
--   2. Remove the trigger mail_invoice_links_origin_once on mail_invoice_links, then its function mail_invoice_links_origin_once().
--   3. The two columns may stay (default ''). To remove them: first the constraint mail_invoice_links_origin_10200_check, then
--      the columns origin_from and origin_subject (the kept senders / subjects are lost).
-- ============================================================================================================================
