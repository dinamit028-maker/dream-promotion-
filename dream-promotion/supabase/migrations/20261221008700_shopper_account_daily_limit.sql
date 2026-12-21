-- ============================================================================================================================
-- Migration 20261221008700 — "החשבון שלי" (2.145): a daily limit per (store, email), over the limits of 8600.
-- Applied on the live database 21.12.2026 through the MCP, with the owner's approval (md5 of both functions checked). ONE script, lock_timeout 5s. Neither of the two words the MCP
-- stops on appears anywhere in the file, not even in the rollback notes (the rollback is "run 8600's two functions again").
--
-- Why (code review): sf_account_code allowed 5 codes per 15 minutes per (store, email), and sf_account_verify 5 attempts per
-- code; the storefront's own limit is per IP only. Rotating IPs, an attacker got ~25 guesses per 15 minutes per email
-- (~2,400 a day → ~7% a month to open someone's account, whose order pages show an address and a phone), and could mail the
-- victim ~480 codes a day. Now, per (store, email), in any 24 hours: at most 10 codes, and at most 15 wrong codes (summed over
-- all its codes) — about 1 in 66,000 a day to guess, 10 mails a day.
--
-- What changes (only these; every other line of the two bodies is 8600's, byte for byte):
--   sf_account_code   after 8600's "5 in 15 minutes": at most 10 codes of (store, email) created in the last 24 hours, else the
--                     same {ok: false, error: 'rate'} (the storefront answers it "sent", as before). Nothing written then.
--   sf_account_verify after "no code → wrong": the same lock per (store, email) as sf_account_code takes (so two attempts at once
--                     never both pass the count, and a new code cannot slip between), then the sum of `attempts` of the
--                     (store, email)'s codes created in the last 24 hours; at 15 or more → {ok: false, error: 'locked'} (8600's
--                     shape), with nothing written — no attempt added, the code not used, no session — even for the right code.
--                     A failure is counted by its code's created_at (a code takes attempts only in its 10 minutes); the nightly
--                     cleanup (cron-commerce.sql) keeps a day of codes, so the window is all there.
-- No new table or column (the existing `attempts` and `created_at`, and 8600's index (store_id, email_norm, created_at desc)).
-- Same signatures, return types, security definer, search_path = public; execute for service_role only (said again below).
--
-- It replaces two functions of 20261221008600 (same signature) — md5 of prosrc, old (compare with the live database BEFORE
-- running) → new (AFTER):
--   select p.oid::regprocedure, md5(replace(p.prosrc, E'\r', '')) from pg_proc p
--    where p.proname in ('sf_account_code', 'sf_account_verify') and p.pronamespace = 'public'::regnamespace;
--   sf_account_code(uuid, text, text)          2866e617a3b5820c9e8e65c866b05b46 → f681e031c3f07c4e4a821bb12f587ede
--   sf_account_verify(uuid, text, text, text)  513f4bebc31e49388ed42c8edae31982 → a02234c5095417b6a14e1c55525959da
-- It stops at the top, changing nothing, when 8600 is missing, or when either function's text is neither 8600's nor this
-- file's (someone changed it since — look first). Running 8600 again after it brings back the old limits (8600's own top check
-- does not look at the text — run this file again after it).
-- Tested on a local Postgres 16: tests/sql/shopper-account-daily-limit.check.sql (rows of two stores in place, the file run
-- twice — no row changes). The rollback is at the end.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 8600, with its two functions as 8600 left them (or as this file leaves them) -------------------------------------
do $$
declare f record; cur text;
begin
  if to_regclass('public.shopper_account_codes') is null or to_regclass('public.shopper_account_sessions') is null
     or to_regprocedure('public.shopper_account_email(text)') is null
     or (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'shopper_account_codes'
          and column_name in ('store_id', 'email_norm', 'code_hash', 'created_at', 'expires_at', 'attempts', 'used_at')) <> 7 then
    raise exception 'migration 20261221008700 runs after 20261221008600 (shopper_account) — run it first; nothing was changed';
  end if;
  for f in select * from (values
      ('public.sf_account_code(uuid, text, text)', '2866e617a3b5820c9e8e65c866b05b46', 'f681e031c3f07c4e4a821bb12f587ede'),
      ('public.sf_account_verify(uuid, text, text, text)', '513f4bebc31e49388ed42c8edae31982', 'a02234c5095417b6a14e1c55525959da')) x(sig, old_md5, new_md5) loop
    if to_regprocedure(f.sig) is null then
      raise exception 'migration 20261221008700 runs after 20261221008600 — % is missing; nothing was changed', f.sig;
    end if;
    select md5(replace(p.prosrc, E'\r', '')) into cur from pg_proc p where p.oid = to_regprocedure(f.sig);
    if cur not in (f.old_md5, f.new_md5) then
      raise exception '% was changed after 20261221008600 (md5 %) — this file would overwrite it; check it first. Nothing was changed', f.sig, cur;
    end if;
  end loop;
end $$;

-- ---- 1. the storefront's door (service_role only) -------------------------------------------------------------------------------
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
  -- 8700: at most 10 codes of (store, email) in 24 hours, whatever the IP
  select count(*) into n from public.shopper_account_codes c
   where c.store_id = s.id and c.email_norm = e and c.created_at > now() - interval '24 hours';
  if n >= 10 then return jsonb_build_object('ok', false, 'error', 'rate'); end if;
  update public.shopper_account_codes c set expires_at = now()
   where c.store_id = s.id and c.email_norm = e and c.used_at is null and c.expires_at > now();
  -- the clock, not the transaction's start: two codes are never at the same moment, so "the latest" is always one
  insert into public.shopper_account_codes (store_id, email_norm, code_hash, created_at, expires_at)
  values (s.id, e, p_code_hash, t, t + interval '10 minutes') returning id into rid;
  return jsonb_build_object('ok', true, 'request', rid);
end $$;

create or replace function public.sf_account_verify(p_store uuid, p_email text, p_code_hash text, p_session_hash text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare s public.stores; e text := public.shopper_account_email(p_email); c public.shopper_account_codes; n int;
begin
  if e is null then return jsonb_build_object('ok', false, 'error', 'bad_email'); end if;
  select * into s from public.stores where id = p_store;
  if s.id is null or s.status <> 'published' then return jsonb_build_object('ok', false, 'error', 'store'); end if;
  if coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' or coalesce(p_session_hash, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'error', 'wrong');
  end if;
  -- 8700: one attempt at a time per (store, email) — sf_account_code's lock, taken before the code's row (the same order)
  perform pg_advisory_xact_lock(hashtextextended('acct-code:' || s.id::text || ':' || e, 0));
  select * into c from public.shopper_account_codes x
   where x.store_id = s.id and x.email_norm = e and x.used_at is null
   order by x.created_at desc, x.id desc limit 1 for update;
  if c.id is null then return jsonb_build_object('ok', false, 'error', 'wrong'); end if;
  -- 8700: 15 wrong codes of (store, email) in 24 hours, over all its codes → locked, nothing written (not even the right code)
  select coalesce(sum(x.attempts), 0) into n from public.shopper_account_codes x
   where x.store_id = s.id and x.email_norm = e and x.created_at > now() - interval '24 hours';
  if n >= 15 then return jsonb_build_object('ok', false, 'error', 'locked'); end if;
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

-- ---- 2. who may call (as 8600: service_role only) -------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['public.sf_account_code(uuid, text, text)', 'public.sf_account_verify(uuid, text, text, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---- rollback (by hand, only to undo it — the daily limits are gone) -----------------------------------------------------------
--   Run the two functions of 20261221008600 again: copy from it "create or replace function public.sf_account_code" and
--   "create or replace function public.sf_account_verify" (to the end of each "end $$;") and its last do-block (the grants), and
--   run them in the SQL Editor. No table, column or row was added by this file, so there is nothing else to remove.
