-- "החשבון שלי" — the daily limit per (store, email) (migration 20261221008700) on a real Postgres (tests/sql/run.sh). Fixtures only
-- (fictional: example.test emails, 050-00000NN / 03-00000NN phones). Two published stores of two businesses:
--   Acct87a  buyers: buyer, buyer3, buyer4 (paid orders)          Acct87b  buyer, buyer3 (paid orders)
-- 0. The file run twice over rows of both businesses (orders, codes, sessions) — no row changes; the two functions are this
--    file's (md5), service_role only. 1. sf_account_code: 10 codes in 24 hours, the 11th → 'rate' (nothing written); another email /
--    another store unaffected; past 24 hours — again. 2. sf_account_verify: 15 wrong codes over three codes → the 16th refused
--    ('locked') even with the right code, nothing written; 14 wrong → the right code still opens; another store unaffected;
--    past 24 hours — again. Everything is rolled back at the end. Every check raises "CHECK FAILED: …".
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
-- the storefront's hashes (storefront/src/lib/account.ts)
create or replace function pg_temp.ch(store text, email text, code text) returns text language sql as $$
  select encode(sha256(convert_to('acct-code:' || store || ':' || email || ':' || code, 'UTF8')), 'hex')
$$;
create or replace function pg_temp.sh(token text) returns text language sql as $$
  select encode(sha256(convert_to('acct-session:' || token, 'UTF8')), 'hex')
$$;
-- every code and session row, as one hash
create or replace function pg_temp.acct_rows() returns text language sql as $$
  select coalesce((select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.shopper_account_codes x), '-') || '/' ||
         coalesce((select md5(string_agg(to_jsonb(x)::text, '|' order by x.session_hash)) from public.shopper_account_sessions x), '-')
$$;
-- a code for (store, email) with the 6 digits d → the answer
create or replace function pg_temp.code(store text, email text, d text) returns jsonb language sql as $$
  select public.sf_account_code(store::uuid, email, pg_temp.ch(store, email, d))
$$;
create or replace function pg_temp.verify(store text, email text, d text, token text) returns jsonb language sql as $$
  select public.sf_account_verify(store::uuid, email, pg_temp.ch(store, email, d), pg_temp.sh(token))
$$;

begin;
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000087b001', 'Acct87a', 'acct-87a'), ('00000000-0000-0000-0000-00000087b002', 'Acct87b', 'acct-87b');
insert into public.stores (id, business_id, name, phone, slug) values
  ('00000000-0000-0000-0000-000000875001', '00000000-0000-0000-0000-00000087b001', 'Acct87a', '03-0000091', 'acct-87a'),
  ('00000000-0000-0000-0000-000000875002', '00000000-0000-0000-0000-00000087b002', 'Acct87b', '03-0000092', 'acct-87b');
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now()
 where id in ('00000000-0000-0000-0000-000000875001', '00000000-0000-0000-0000-000000875002');
insert into public.orders (id, business_id, store_id, number, token_hash, subtotal, total, customer_name, customer_phone, customer_email, delivery_method,
                           terms_accepted_at, provider, expires_at, payment_status, is_test, fulfillment_status, created_at)
  select ('00000000-0000-0000-0000-0000008790' || lpad(n::text, 2, '0'))::uuid, b, s, n, rpad('f87' || to_hex(n), 64, '0'), 10, 10,
         'קונה בדויה', '05000000' || lpad((90 + n)::text, 2, '0'), e, 'pickup', now(), 'mock', now(), 'paid', false, 'unfulfilled', now() - interval '3 days'
    from (values (1, '00000000-0000-0000-0000-00000087b001'::uuid, '00000000-0000-0000-0000-000000875001'::uuid, 'buyer@acct87.example.test'),
                 (2, '00000000-0000-0000-0000-00000087b001'::uuid, '00000000-0000-0000-0000-000000875001'::uuid, 'buyer3@acct87.example.test'),
                 (3, '00000000-0000-0000-0000-00000087b001'::uuid, '00000000-0000-0000-0000-000000875001'::uuid, 'buyer4@acct87.example.test'),
                 (4, '00000000-0000-0000-0000-00000087b002'::uuid, '00000000-0000-0000-0000-000000875002'::uuid, 'buyer@acct87.example.test'),
                 (5, '00000000-0000-0000-0000-00000087b002'::uuid, '00000000-0000-0000-0000-000000875002'::uuid, 'buyer3@acct87.example.test')) v(n, b, s, e);
set session_replication_role = origin;
-- sign-ins of both stores in place before the file runs again (one with attempts, one used, one session each)
insert into public.shopper_account_codes (store_id, email_norm, code_hash, created_at, expires_at, attempts, used_at) values
  ('00000000-0000-0000-0000-000000875001', 'old@acct87.example.test', pg_temp.ch('00000000-0000-0000-0000-000000875001', 'old@acct87.example.test', '101010'),
   now() - interval '2 hours', now() - interval '110 minutes', 3, null),
  ('00000000-0000-0000-0000-000000875002', 'old@acct87.example.test', pg_temp.ch('00000000-0000-0000-0000-000000875002', 'old@acct87.example.test', '202020'),
   now() - interval '1 hour', now() - interval '50 minutes', 0, now() - interval '55 minutes');
insert into public.shopper_account_sessions (session_hash, store_id, email_norm) values
  (pg_temp.sh('fixture-87a'), '00000000-0000-0000-0000-000000875001', 'old@acct87.example.test'),
  (pg_temp.sh('fixture-87b'), '00000000-0000-0000-0000-000000875002', 'old@acct87.example.test');

-- ---- 0. the file again, twice ---------------------------------------------------------------------------------------------------
create temp table rows87 as
  select (select md5(string_agg(to_jsonb(o)::text, '|' order by o.id)) from public.orders o where o.business_id::text like '00000000-0000-0000-0000-00000087b00%') a,
         (select md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) from public.stores s where s.business_id::text like '00000000-0000-0000-0000-00000087b00%') b,
         pg_temp.acct_rows() c;
\i supabase/migrations/20261221008700_shopper_account_daily_limit.sql
\i supabase/migrations/20261221008700_shopper_account_daily_limit.sql
select pg_temp.check((select r.a = (select md5(string_agg(to_jsonb(o)::text, '|' order by o.id)) from public.orders o where o.business_id::text like '00000000-0000-0000-0000-00000087b00%')
                         and r.b = (select md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) from public.stores s where s.business_id::text like '00000000-0000-0000-0000-00000087b00%')
                         and r.c = pg_temp.acct_rows() from rows87 r), 'the file run twice changes no row (orders, stores, codes, sessions)');
select pg_temp.check((select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = 'public.sf_account_code(uuid, text, text)'::regprocedure) = 'f681e031c3f07c4e4a821bb12f587ede'
                 and (select md5(replace(prosrc, E'\r', '')) from pg_proc where oid = 'public.sf_account_verify(uuid, text, text, text)'::regprocedure) = 'a02234c5095417b6a14e1c55525959da',
                     'the two functions are this file''s (the md5 in its header)');
select pg_temp.check((select count(*) from pg_proc where proname in ('sf_account_code', 'sf_account_verify')) = 2, 'one function of each name (the same signatures)');
select pg_temp.check(not exists (select 1 from unnest(array['public.sf_account_code(uuid, text, text)', 'public.sf_account_verify(uuid, text, text, text)']) f,
                                                unnest(array['anon', 'authenticated']) r where has_function_privilege(r, f, 'execute'))
                 and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.proname in ('sf_account_code', 'sf_account_verify') and a.grantee = 0)
                 and has_function_privilege('service_role', 'public.sf_account_code(uuid, text, text)', 'execute')
                 and has_function_privilege('service_role', 'public.sf_account_verify(uuid, text, text, text)', 'execute')
                 and (select bool_and(p.prosecdef and p.proconfig = array['search_path=public']) from pg_proc p where p.proname in ('sf_account_code', 'sf_account_verify')),
                     'service_role only; security definer, search_path = public');

-- ---- 1. sf_account_code: 10 in 24 hours ----------------------------------------------------------------------------------------
set local role service_role;
select pg_temp.check((select count(*) from generate_series(1, 5) n
                       where pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer@acct87.example.test', lpad(n::text, 6, '1'))->>'request' is not null) = 5,
                     'five codes');
reset role;
update public.shopper_account_codes set created_at = created_at - interval '1 hour'
 where store_id = '00000000-0000-0000-0000-000000875001' and email_norm = 'buyer@acct87.example.test';
set local role service_role;
select pg_temp.check((select count(*) from generate_series(6, 10) n
                       where pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer@acct87.example.test', lpad(n::text, 6, '2'))->>'request' is not null) = 5,
                     'five more an hour later (8600''s 15 minutes allow them): ten');
reset role;
update public.shopper_account_codes set created_at = created_at - interval '1 hour'
 where store_id = '00000000-0000-0000-0000-000000875001' and email_norm = 'buyer@acct87.example.test';
create temp table before87 as select pg_temp.acct_rows() r;
grant select on before87 to service_role;
set local role service_role;
select pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer@acct87.example.test', '333333') = '{"ok": false, "error": "rate"}',
                     'the 11th in 24 hours (none in the last 15 minutes): rate');
select pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', ' BUYER@acct87.example.test ', '333334') = '{"ok": false, "error": "rate"}',
                     'the same email written otherwise: rate');
select pg_temp.check(pg_temp.acct_rows() = (select r from before87), 'refused: nothing written, the open code still open');
select pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '444444')->>'request' is not null,
                     'another email at the same store: unaffected');
select pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875002', 'buyer@acct87.example.test', '555555')->>'request' is not null,
                     'the same email at another store: unaffected');
reset role;
-- the oldest five are now more than 24 hours old: five are left in the window
update public.shopper_account_codes set created_at = created_at - interval '23 hours'
 where store_id = '00000000-0000-0000-0000-000000875001' and email_norm = 'buyer@acct87.example.test'
   and code_hash in (select pg_temp.ch('00000000-0000-0000-0000-000000875001', 'buyer@acct87.example.test', lpad(n::text, 6, '1')) from generate_series(1, 5) n);
set local role service_role;
select pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer@acct87.example.test', '666666')->>'request' is not null,
                     'codes older than 24 hours do not count: a new one');
reset role;
-- clean slate for part 2 (the transaction is rolled back at the end)
update public.shopper_account_codes set created_at = created_at - interval '2 days', expires_at = least(expires_at, now()) - interval '2 days'
 where email_norm in ('buyer3@acct87.example.test');

-- ---- 2. sf_account_verify: 15 wrong in 24 hours, over all the codes ------------------------------------------------------------
set local role service_role;
-- buyer3 at A: three codes, five wrong on each → 15
do $t$
declare k int; i int;
begin
  for k in 1..3 loop
    perform pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '70000' || k)->>'request' is not null, 'buyer3: code ' || k);
    for i in 1..5 loop
      perform pg_temp.check(pg_temp.verify('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '00000' || i, 'b3') = '{"ok": false, "error": "wrong"}',
                            'buyer3: wrong ' || ((k - 1) * 5 + i));
    end loop;
  end loop;
  perform pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '700004')->>'request' is not null, 'buyer3: a fourth code');
end $t$;
reset role;
select pg_temp.check((select sum(attempts) from public.shopper_account_codes where store_id = '00000000-0000-0000-0000-000000875001'
                        and email_norm = 'buyer3@acct87.example.test' and created_at > now() - interval '24 hours') = 15, 'fifteen wrong counted');
create temp table before87b as select pg_temp.acct_rows() r;
grant select on before87b to service_role;
set local role service_role;
select pg_temp.check(pg_temp.verify('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '700004', 'b3-right') = '{"ok": false, "error": "locked"}',
                     'the 16th, with the right code of a fresh code: locked');
select pg_temp.check(pg_temp.verify('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '000009', 'b3-wrong') = '{"ok": false, "error": "locked"}',
                     'and a wrong one: locked');
select pg_temp.check(pg_temp.acct_rows() = (select r from before87b)
                 and not exists (select 1 from public.shopper_account_sessions where session_hash in (pg_temp.sh('b3-right'), pg_temp.sh('b3-wrong'))),
                     'refused: no attempt added, the code not used, no session');
select pg_temp.check(public.account_code_mail((select id from public.shopper_account_codes where store_id = '00000000-0000-0000-0000-000000875001'
                       and email_norm = 'buyer3@acct87.example.test' and used_at is null order by created_at desc limit 1), '700004') is not null,
                     'the open code is still mailed (sf_account_code limits the mails)');
-- buyer4 at A: 14 wrong, then the right code opens
do $t$
declare k int; i int;
begin
  for k in 1..3 loop
    perform pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer4@acct87.example.test', '80000' || k)->>'request' is not null, 'buyer4: code ' || k);
    for i in 1..(case when k = 3 then 4 else 5 end) loop
      perform pg_temp.check(pg_temp.verify('00000000-0000-0000-0000-000000875001', 'buyer4@acct87.example.test', '00000' || i, 'b4') = '{"ok": false, "error": "wrong"}',
                            'buyer4: wrong ' || ((k - 1) * 5 + i));
    end loop;
  end loop;
end $t$;
select pg_temp.check(pg_temp.verify('00000000-0000-0000-0000-000000875001', 'buyer4@acct87.example.test', '800003', 'b4-right') = '{"ok": true}',
                     'another email at the same store, 14 wrong: the right code opens');
-- buyer3 at store B: unaffected
select pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875002', 'buyer3@acct87.example.test', '900001')->>'request' is not null
                 and pg_temp.verify('00000000-0000-0000-0000-000000875002', 'buyer3@acct87.example.test', '900001', 'b3-at-b') = '{"ok": true}',
                     'the same email at another store: unaffected');
reset role;
-- a day later: buyer3 at A again
update public.shopper_account_codes set created_at = created_at - interval '25 hours', expires_at = least(expires_at, now()) - interval '25 hours'
 where store_id = '00000000-0000-0000-0000-000000875001' and email_norm = 'buyer3@acct87.example.test';
set local role service_role;
select pg_temp.check(pg_temp.code('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '700005')->>'request' is not null
                 and pg_temp.verify('00000000-0000-0000-0000-000000875001', 'buyer3@acct87.example.test', '700005', 'b3-later') = '{"ok": true}',
                     'past 24 hours the wrong codes do not count: the right code opens');
reset role;
rollback;
