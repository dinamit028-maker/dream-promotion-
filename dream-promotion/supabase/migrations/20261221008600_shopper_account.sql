-- ============================================================================================================================
-- Migration 20261221008600 — "החשבון שלי" on a store's site: a shopper sees the orders of their email on this store, after a
-- 6-digit code sent to that email. No password, no profile.
-- Applied on the live database 21.12.2026, with the owner's approval (md5 of every function checked). Run in the SQL Editor as ONE script, lock_timeout 5s. The word "delete"
-- is in it (the foreign keys' "on delete" and the revokes), so the MCP stops on it. No `drop` / `delete` statement anywhere
-- (only in the rollback notes at the end). Old rows are removed only by supabase/cron-commerce.sql (dp-commerce-cleanup).
-- Runs after 20261006003500 (stores, orders, order_lines) and 20261105006400 (calendar_member()): it stops at the top without
-- them, changing nothing.
-- Additions only and idempotent: two new tables, one new index on orders, six new functions; no existing table, column,
-- function, policy or row is touched; no function replaced.
--
-- The hashes (made by the storefront, storefront/src/lib/account.ts — the code and the token never reach the database):
--   code_hash    = sha256 hex of 'acct-code:' || <store id, lower case> || ':' || <email_norm> || ':' || <6 digits>
--   session_hash = sha256 hex of 'acct-session:' || <token>
--   email_norm   = lower(btrim(email)) — the storefront sends its normEmail (already trimmed, lower case, no bidi marks).
--
-- Which orders are the shopper's ("account orders"): orders.store_id = the store, lower(btrim(orders.customer_email)) = email_norm,
-- and the order was paid once: payment_status in ('paid', 'test_paid', 'refunded', 'partially_refunded'). Not 'pending' (the
-- payment page is still open — a checkout nobody paid), 'failed' or 'expired' (never paid). A test order (is_test) counts; the
-- storefront marks it "בדיקה". A cancelled / closed order that was paid counts (it is a purchase, with its refund).
--
--   shopper_account_codes     one code sent: store, email_norm, code_hash, created_at, expires_at (+10 minutes), attempts,
--                             used_at, mailed_at. A new code makes the earlier open ones of (store, email) expire at once.
--   shopper_account_sessions  one signed-in browser: session_hash (pk), store, email_norm, created_at, expires_at (+30 days),
--                             revoked_at.
--   Both: RLS on, no permissive policy (only the restrictive _calendar_only of 6000); nothing for anon / authenticated;
--   service_role only (the storefront's and the dashboard's servers).
--   orders_account_email_idx  (store_id, lower(btrim(customer_email)), created_at desc) — the account's lookups.
--
--   sf_account_code(p_store, p_email, p_code_hash)          → {ok, request: uuid | null, error?: 'bad_email' | 'store' | 'rate'}
--       bad email / hash not 64 hex → bad_email; store missing or not published (as sf_store / sf_collections) → store;
--       no account orders → {ok: true, request: null} and nothing is written; else, under a lock per (store, email): at most 5
--       codes in 15 minutes (else rate), the open ones expire, a new row → {ok: true, request: <id>}.
--   sf_account_verify(p_store, p_email, p_code_hash, p_session_hash) → {ok} | {ok: false, error: 'wrong' | 'expired' | 'locked'
--       | 'store' | 'bad_email'}: the latest unused code of (store, email), locked; 5 attempts → locked; past its time → expired;
--       another hash → attempts + 1, wrong; no code → wrong. Right: used_at, and a new session (+30 days).
--   sf_account_orders(p_store, p_session_hash)              → {ok: false} for no / an expired / a revoked session, or a store
--       not published; else {ok: true, orders: [{id, number, created_at, status (fulfillment_status), total, currency,
--       is_test, items (the sum of order_lines.qty)}]} — the account orders, newest first, up to 50.
--   sf_account_logout(p_store, p_session_hash)              → {ok: true}; revoked_at = now() (once).
--   account_code_mail(p_request, p_code)                    → {store_id, email} once, or null: the database hashes p_code with
--       the row's own store and email and compares; only an open code (not expired, not used, not mailed) — then mailed_at.
--       So the dashboard's route can send nothing but this code, to this address, once.
--   plpgsql, security definer, search_path = public; execute for service_role only.
--
-- md5 of prosrc (new), select p.oid::regprocedure, md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.proname in
--   ('sf_account_code', 'sf_account_verify', 'sf_account_orders', 'sf_account_logout', 'account_code_mail', 'shopper_account_email');
--   shopper_account_email(text)                  b050205ad5427e61e34d6bb7aa4b7328
--   sf_account_code(uuid, text, text)            2866e617a3b5820c9e8e65c866b05b46
--   sf_account_verify(uuid, text, text, text)    513f4bebc31e49388ed42c8edae31982
--   sf_account_orders(uuid, text)                4b62052d7ea352384f6adc73c017b139
--   sf_account_logout(uuid, text)                a38d4f1821c4781742804e2037421d72
--   account_code_mail(uuid, text)                3bc841b2bdaeb25e378b30394c9f1824
-- Tested on a local Postgres 16: tests/sql/shopper-account.check.sql (rows of two stores in place, the file run twice — no row
-- changes). The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 3500 ------------------------------------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.stores') is null or to_regclass('public.orders') is null or to_regclass('public.order_lines') is null
     or to_regprocedure('public.calendar_member()') is null
     or (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'orders'
          and column_name in ('store_id', 'customer_email', 'payment_status', 'fulfillment_status', 'is_test', 'number', 'total', 'currency')) <> 8 then
    raise exception 'migration 20261221008600 runs after 20261006003500 (orders) and 20261105006400 — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. the tables -------------------------------------------------------------------------------------------------------------
create table if not exists public.shopper_account_codes (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references public.stores on delete cascade,
  email_norm  text not null check (length(email_norm) between 3 and 254),
  code_hash   text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default (now() + interval '10 minutes'),
  attempts    int not null default 0 check (attempts between 0 and 5),
  used_at     timestamptz,
  mailed_at   timestamptz
);
create index if not exists shopper_account_codes_lookup_idx on public.shopper_account_codes (store_id, email_norm, created_at desc);
create index if not exists shopper_account_codes_created_idx on public.shopper_account_codes (created_at);

create table if not exists public.shopper_account_sessions (
  session_hash text primary key check (session_hash ~ '^[0-9a-f]{64}$'),
  store_id     uuid not null references public.stores on delete cascade,
  email_norm   text not null check (length(email_norm) between 3 and 254),
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null default (now() + interval '30 days'),
  revoked_at   timestamptz
);
create index if not exists shopper_account_sessions_store_idx on public.shopper_account_sessions (store_id);
create index if not exists shopper_account_sessions_expires_idx on public.shopper_account_sessions (expires_at);

-- the account's orders by email (an expression index; the table is written as before)
create index if not exists orders_account_email_idx on public.orders (store_id, lower(btrim(customer_email)), created_at desc);

-- the server's only: RLS on, no permissive policy (only 6000's restrictive _calendar_only), nothing for the browser's roles
do $$
declare t text;
begin
  foreach t in array array['shopper_account_codes', 'shopper_account_sessions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
    -- 6000's rule on every table with RLS (a re-run of 6000 / 6400 would add it anyway): restrictive, so it opens nothing
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_calendar_only') then
      execute format('create policy %I on public.%I as restrictive for all to authenticated using (not (select public.calendar_member())) with check (not (select public.calendar_member()))',
        t || '_calendar_only', t);
    end if;
  end loop;
end $$;

-- ---- 2. the rules (helpers) ----------------------------------------------------------------------------------------------------
-- the email as one key (lower(btrim)), or null when it is not an address — the storefront's EMAIL_RE (account.ts)
create or replace function public.shopper_account_email(p text) returns text
language plpgsql immutable set search_path = public as $$
declare e text := lower(btrim(coalesce(p, '')));
begin
  if length(e) between 3 and 254 and e ~ '^[^[:space:]@<>"''\\]+@[^[:space:]@<>"''\\]+[.][^[:space:]@<>"''\\]{2,}$' then return e; end if;
  return null;
end $$;

-- ---- 3. the storefront's door (service_role only) -------------------------------------------------------------------------------
create or replace function public.sf_account_code(p_store uuid, p_email text, p_code_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.stores; e text := public.shopper_account_email(p_email); n int; rid uuid; t timestamptz := clock_timestamp();
begin
  if e is null or coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'error', 'bad_email'); end if;
  select * into s from public.stores where id = p_store;
  if s.id is null or s.status <> 'published' then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  -- no purchase of this email here: nothing written (the storefront answers "sent" either way)
  if not exists (select 1 from public.orders o
                  where o.store_id = s.id and lower(btrim(o.customer_email)) = e
                    and o.payment_status in ('paid', 'test_paid', 'refunded', 'partially_refunded')) then
    return jsonb_build_object('ok', true, 'request', null);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('acct-code:' || s.id::text || ':' || e, 0));
  select count(*) into n from public.shopper_account_codes c
   where c.store_id = s.id and c.email_norm = e and c.created_at > now() - interval '15 minutes';
  if n >= 5 then return jsonb_build_object('ok', false, 'error', 'rate'); end if;
  update public.shopper_account_codes c set expires_at = now()
   where c.store_id = s.id and c.email_norm = e and c.used_at is null and c.expires_at > now();
  -- the clock, not the transaction's start: two codes are never at the same moment, so "the latest" is always one
  insert into public.shopper_account_codes (store_id, email_norm, code_hash, created_at, expires_at)
  values (s.id, e, p_code_hash, t, t + interval '10 minutes') returning id into rid;
  return jsonb_build_object('ok', true, 'request', rid);
end $$;

create or replace function public.sf_account_verify(p_store uuid, p_email text, p_code_hash text, p_session_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.stores; e text := public.shopper_account_email(p_email); c public.shopper_account_codes;
begin
  if e is null then return jsonb_build_object('ok', false, 'error', 'bad_email'); end if;
  select * into s from public.stores where id = p_store;
  if s.id is null or s.status <> 'published' then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  if coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' or coalesce(p_session_hash, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'error', 'wrong');
  end if;
  select * into c from public.shopper_account_codes x
   where x.store_id = s.id and x.email_norm = e and x.used_at is null
   order by x.created_at desc, x.id desc limit 1 for update;
  if c.id is null then return jsonb_build_object('ok', false, 'error', 'wrong'); end if;
  if c.attempts >= 5 then return jsonb_build_object('ok', false, 'error', 'locked'); end if;
  if c.expires_at <= now() then return jsonb_build_object('ok', false, 'error', 'expired'); end if;
  if c.code_hash <> p_code_hash then
    update public.shopper_account_codes set attempts = attempts + 1 where id = c.id;
    return jsonb_build_object('ok', false, 'error', 'wrong');
  end if;
  update public.shopper_account_codes set used_at = now() where id = c.id;
  insert into public.shopper_account_sessions (session_hash, store_id, email_norm) values (p_session_hash, s.id, e)
  on conflict (session_hash) do nothing;
  if not found then return jsonb_build_object('ok', false, 'error', 'wrong'); end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.sf_account_orders(p_store uuid, p_session_hash text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare s public.stores; ss public.shopper_account_sessions;
begin
  select * into s from public.stores where id = p_store;
  if s.id is null or s.status <> 'published' then return jsonb_build_object('ok', false); end if;
  select * into ss from public.shopper_account_sessions x
   where x.session_hash = p_session_hash and x.store_id = s.id and x.revoked_at is null and x.expires_at > now();
  if ss.session_hash is null then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', o.id, 'number', o.number, 'created_at', o.created_at, 'status', o.fulfillment_status,
             'total', trim_scale(o.total), 'currency', o.currency, 'is_test', o.is_test,
             'items', coalesce((select sum(l.qty) from public.order_lines l where l.order_id = o.id), 0))
           order by o.created_at desc, o.id desc)
      from (select * from public.orders o
             where o.store_id = s.id and lower(btrim(o.customer_email)) = ss.email_norm
               and o.payment_status in ('paid', 'test_paid', 'refunded', 'partially_refunded')
             order by o.created_at desc, o.id desc limit 50) o), '[]'::jsonb));
end $$;

create or replace function public.sf_account_logout(p_store uuid, p_session_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  update public.shopper_account_sessions set revoked_at = now()
   where session_hash = p_session_hash and store_id = p_store and revoked_at is null;
  return jsonb_build_object('ok', true);
end $$;

-- the dashboard's server: the email and the store of one open code, once — only for the code whose hash was recorded
create or replace function public.account_code_mail(p_request uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.shopper_account_codes;
begin
  if coalesce(p_code, '') !~ '^[0-9]{6}$' then return null; end if;
  select * into c from public.shopper_account_codes where id = p_request for update;
  if c.id is null or c.used_at is not null or c.mailed_at is not null or c.expires_at <= now() then return null; end if;
  if encode(sha256(convert_to('acct-code:' || c.store_id::text || ':' || c.email_norm || ':' || p_code, 'UTF8')), 'hex') <> c.code_hash then
    return null;
  end if;
  update public.shopper_account_codes set mailed_at = now() where id = c.id;
  return jsonb_build_object('store_id', c.store_id, 'email', c.email_norm);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.shopper_account_email(text)', 'public.sf_account_code(uuid, text, text)',
                           'public.sf_account_verify(uuid, text, text, text)', 'public.sf_account_orders(uuid, text)',
                           'public.sf_account_logout(uuid, text)', 'public.account_code_mail(uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---- rollback (by hand, only to undo it — every sign-in is lost) ---------------------------------------------------------------
--   Nothing else reads them: the storefront's "החשבון שלי" and the dashboard's /api/store/account-code. In the SQL Editor:
--     drop function if exists public.account_code_mail(uuid, text);
--     drop function if exists public.sf_account_logout(uuid, text);
--     drop function if exists public.sf_account_orders(uuid, text);
--     drop function if exists public.sf_account_verify(uuid, text, text, text);
--     drop function if exists public.sf_account_code(uuid, text, text);
--     drop function if exists public.shopper_account_email(text);
--     drop index if exists public.orders_account_email_idx;
--     drop table if exists public.shopper_account_sessions;
--     drop table if exists public.shopper_account_codes;
