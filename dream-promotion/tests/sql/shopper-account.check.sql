-- "החשבון שלי" (migration 20261221008600) on a real Postgres (tests/sql/run.sh). Fixtures only (fictional: example.test emails,
-- 050-00000NN phones). Three stores:
--   Acct86a (published)  buyer: paid, test_paid (a test), refunded, pending, failed orders; pending-only: one pending order
--   Acct86b (published)  the same buyer: one test_paid order          Acct86c (a draft)
-- 0. The file run twice over rows of both businesses — no row changes. 1. sf_account_code (bad input, store, no orders, rate).
-- 2. account_code_mail (once; a wrong code → null). 3. sf_account_verify (wrong, locked, expired, right). 4. sf_account_orders
-- (only the account orders of this store and email; another store's session; expired). 5. logout. 6. Who may call. 7. The
-- cleanup of supabase/cron-commerce.sql. Since 8700 the file runs 8600 twice and then 8700 (sf_account_code / sf_account_verify are
-- 8700's; all of the checks below hold for them unchanged). Everything is rolled back at the end. Every check raises "CHECK FAILED: …".
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.refused(stmt text, msg text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
end $$;
-- the storefront's hashes (storefront/src/lib/account.ts)
create or replace function pg_temp.ch(store text, email text, code text) returns text language sql as $$
  select encode(sha256(convert_to('acct-code:' || store || ':' || email || ':' || code, 'UTF8')), 'hex')
$$;
create or replace function pg_temp.sh(token text) returns text language sql as $$
  select encode(sha256(convert_to('acct-session:' || token, 'UTF8')), 'hex')
$$;
create or replace function pg_temp.numbers(j jsonb) returns text language sql as $$
  select coalesce(string_agg(e->>'number', ',' order by o), '') from jsonb_array_elements(coalesce(j->'orders', '[]'::jsonb)) with ordinality as x(e, o)
$$;

begin;
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000086b001', 'Acct86a', 'acct-86a'), ('00000000-0000-0000-0000-00000086b002', 'Acct86b', 'acct-86b'),
  ('00000000-0000-0000-0000-00000086b003', 'Acct86c', 'acct-86c');
insert into public.stores (id, business_id, name, phone, slug) values
  ('00000000-0000-0000-0000-000000865001', '00000000-0000-0000-0000-00000086b001', 'Acct86a', '03-0000086', 'acct-86a'),
  ('00000000-0000-0000-0000-000000865002', '00000000-0000-0000-0000-00000086b002', 'Acct86b', '03-0000087', 'acct-86b'),
  ('00000000-0000-0000-0000-000000865003', '00000000-0000-0000-0000-00000086b003', 'Acct86c', '03-0000088', 'acct-86c');
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now()
 where id in ('00000000-0000-0000-0000-000000865001', '00000000-0000-0000-0000-000000865002');
insert into public.orders (id, business_id, store_id, number, token_hash, subtotal, total, customer_name, customer_phone, customer_email, delivery_method,
                           terms_accepted_at, provider, expires_at, payment_status, is_test, fulfillment_status, created_at) values
  ('00000000-0000-0000-0000-000000869001', '00000000-0000-0000-0000-00000086b001', '00000000-0000-0000-0000-000000865001', 1, rpad('f86a', 64, '0'), 120.5, 120.5,
   'קונה בדויה', '0500000081', 'buyer@acct86.example.test', 'pickup', now(), 'mock', now(), 'paid', false, 'shipped', now() - interval '5 days'),
  ('00000000-0000-0000-0000-000000869002', '00000000-0000-0000-0000-00000086b001', '00000000-0000-0000-0000-000000865001', 2, rpad('f86b', 64, '0'), 30, 30,
   'קונה בדויה', '0500000081', ' Buyer@Acct86.Example.TEST ', 'pickup', now(), 'mock', now(), 'test_paid', true, 'unfulfilled', now() - interval '4 days'),
  ('00000000-0000-0000-0000-000000869003', '00000000-0000-0000-0000-00000086b001', '00000000-0000-0000-0000-000000865001', 3, rpad('f86c', 64, '0'), 40, 40,
   'קונה בדויה', '0500000081', 'buyer@acct86.example.test', 'pickup', now(), 'mock', now(), 'refunded', false, 'returned', now() - interval '3 days'),
  ('00000000-0000-0000-0000-000000869004', '00000000-0000-0000-0000-00000086b001', '00000000-0000-0000-0000-000000865001', 4, rpad('f86d', 64, '0'), 50, 50,
   'קונה בדויה', '0500000081', 'buyer@acct86.example.test', 'pickup', now(), 'mock', now(), 'pending', false, 'unfulfilled', now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000869005', '00000000-0000-0000-0000-00000086b001', '00000000-0000-0000-0000-000000865001', 5, rpad('f86e', 64, '0'), 60, 60,
   'קונה בדויה', '0500000081', 'buyer@acct86.example.test', 'pickup', now(), 'mock', now(), 'failed', false, 'unfulfilled', now() - interval '1 day'),
  ('00000000-0000-0000-0000-000000869006', '00000000-0000-0000-0000-00000086b001', '00000000-0000-0000-0000-000000865001', 6, rpad('f86f', 64, '0'), 70, 70,
   'קונה אחר', '0500000082', 'pending@acct86.example.test', 'pickup', now(), 'mock', now(), 'pending', false, 'unfulfilled', now() - interval '1 day'),
  ('00000000-0000-0000-0000-000000869011', '00000000-0000-0000-0000-00000086b002', '00000000-0000-0000-0000-000000865002', 1, rpad('f861', 64, '0'), 25, 25,
   'קונה בדויה', '0500000081', 'buyer@acct86.example.test', 'pickup', now(), 'mock', now(), 'test_paid', true, 'ready', now() - interval '6 days');
insert into public.order_lines (order_id, business_id, name, unit_price, qty, line_total, position) values
  ('00000000-0000-0000-0000-000000869001', '00000000-0000-0000-0000-00000086b001', 'חולצה', 40.5, 1, 40.5, 0),
  ('00000000-0000-0000-0000-000000869001', '00000000-0000-0000-0000-00000086b001', 'מכנסיים', 40, 2, 80, 1),
  ('00000000-0000-0000-0000-000000869002', '00000000-0000-0000-0000-00000086b001', 'כובע', 30, 1, 30, 0),
  ('00000000-0000-0000-0000-000000869011', '00000000-0000-0000-0000-00000086b002', 'צעיף', 25, 1, 25, 0);
set session_replication_role = origin;
-- a sign-in of B in place before the file runs again
insert into public.shopper_account_codes (store_id, email_norm, code_hash) values
  ('00000000-0000-0000-0000-000000865002', 'other@acct86.example.test', pg_temp.ch('00000000-0000-0000-0000-000000865002', 'other@acct86.example.test', '999999'));
insert into public.shopper_account_sessions (session_hash, store_id, email_norm) values
  (pg_temp.sh('fixture-session-b'), '00000000-0000-0000-0000-000000865002', 'other@acct86.example.test');

-- ---- 0. the file again, twice ---------------------------------------------------------------------------------------------------
create temp table rows86 as
  select (select md5(string_agg(to_jsonb(o)::text, '|' order by o.id)) from public.orders o where o.business_id::text like '00000000-0000-0000-0000-00000086b00%') a,
         (select md5(string_agg(to_jsonb(l)::text, '|' order by l.id)) from public.order_lines l where l.business_id::text like '00000000-0000-0000-0000-00000086b00%') b,
         (select md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) from public.stores s where s.business_id::text like '00000000-0000-0000-0000-00000086b00%') c,
         (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.shopper_account_codes x) d,
         (select md5(string_agg(to_jsonb(x)::text, '|' order by x.session_hash)) from public.shopper_account_sessions x) e;
create temp table src86 as
  select p.oid::regprocedure::text f, md5(replace(p.prosrc, E'\r', '')) m from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('sf_account_code', 'sf_account_verify', 'sf_account_orders', 'sf_account_logout', 'account_code_mail', 'shopper_account_email');
\i supabase/migrations/20261221008600_shopper_account.sql
\i supabase/migrations/20261221008600_shopper_account.sql
-- 8700 replaces two of the six (the daily limit): run after 8600, as on the live database — everything below runs on 8700's versions
\i supabase/migrations/20261221008700_shopper_account_daily_limit.sql
select pg_temp.check((select r.a = (select md5(string_agg(to_jsonb(o)::text, '|' order by o.id)) from public.orders o where o.business_id::text like '00000000-0000-0000-0000-00000086b00%')
                         and r.b = (select md5(string_agg(to_jsonb(l)::text, '|' order by l.id)) from public.order_lines l where l.business_id::text like '00000000-0000-0000-0000-00000086b00%')
                         and r.c = (select md5(string_agg(to_jsonb(s)::text, '|' order by s.id)) from public.stores s where s.business_id::text like '00000000-0000-0000-0000-00000086b00%')
                         and r.d = (select md5(string_agg(to_jsonb(x)::text, '|' order by x.id)) from public.shopper_account_codes x)
                         and r.e = (select md5(string_agg(to_jsonb(x)::text, '|' order by x.session_hash)) from public.shopper_account_sessions x)
                        from rows86 r), 'the file run twice changes no row (orders, lines, stores, codes, sessions)');
select pg_temp.check((select count(*) from src86) = 6 and not exists (
    select 1 from src86 s join pg_proc p on p.oid = s.f::regprocedure where s.m is distinct from md5(replace(p.prosrc, E'\r', ''))),
  'the same six functions after running the file twice');
select pg_temp.check((select count(*) from pg_proc where proname in ('sf_account_code', 'sf_account_verify', 'sf_account_orders', 'sf_account_logout', 'account_code_mail')) = 5,
                     'one function of each name');
select pg_temp.check((select bool_and(c.relrowsecurity) from pg_class c where c.oid in ('public.shopper_account_codes'::regclass, 'public.shopper_account_sessions'::regclass))
                 and not exists (select 1 from pg_policies where tablename in ('shopper_account_codes', 'shopper_account_sessions') and permissive = 'PERMISSIVE')
                 and (select count(*) from pg_policies where tablename in ('shopper_account_codes', 'shopper_account_sessions')
                         and policyname = tablename || '_calendar_only' and permissive = 'RESTRICTIVE') = 2,
                     'RLS on, no permissive policy (the restrictive _calendar_only only)');
select pg_temp.check(not exists (select 1 from unnest(array['anon', 'authenticated']) r, unnest(array['public.shopper_account_codes', 'public.shopper_account_sessions']) t,
                                                unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
                                  where has_table_privilege(r, t, p))
                 and has_table_privilege('service_role', 'public.shopper_account_codes', 'select,insert,update,delete'),
                     'anon / authenticated: nothing on the tables; service_role: the server');
select pg_temp.check(exists (select 1 from pg_indexes where indexname = 'orders_account_email_idx' and tablename = 'orders'), 'the orders'' email index');

-- ---- 1. sf_account_code ------------------------------------------------------------------------------------------------------
set local role service_role;
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-000000865001', 'not-an-email', pg_temp.ch('x', 'y', '1')) = '{"ok": false, "error": "bad_email"}',
                     'a bad email');
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', 'ABC') = '{"ok": false, "error": "bad_email"}',
                     'a hash that is not 64 hex');
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-000000865003', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865003', 'buyer@acct86.example.test', '123456')) = '{"ok": false, "error": "store"}', 'a draft store');
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-0000008650ff', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-0000008650ff', 'buyer@acct86.example.test', '123456')) = '{"ok": false, "error": "store"}', 'an unknown store');
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-000000865001', 'nobody@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'nobody@acct86.example.test', '123456')) = '{"ok": true, "request": null}',
                     'an email without orders: ok, no request');
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-000000865001', 'pending@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'pending@acct86.example.test', '123456')) = '{"ok": true, "request": null}',
                     'an email with an unpaid order only: no request');
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-000000865002', 'pending@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865002', 'pending@acct86.example.test', '123456')) = '{"ok": true, "request": null}',
                     'an email that bought at another store only: no request');
select pg_temp.check((select count(*) from public.shopper_account_codes where email_norm in ('nobody@acct86.example.test', 'pending@acct86.example.test')) = 0,
                     'nothing written for them');
-- the buyer: five codes in 15 minutes, the sixth refused; each new one closes the open ones
create temp table req86 (n int, id uuid);
insert into req86 select n, (public.sf_account_code('00000000-0000-0000-0000-000000865001', case when n = 3 then '  BUYER@acct86.example.test ' else 'buyer@acct86.example.test' end,
                               pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', lpad(n::text, 6, '1')))->>'request')::uuid
  from generate_series(1, 5) n;
select pg_temp.check((select count(*) from req86 where id is not null) = 5, 'five codes (the email trimmed / lower-cased as the key)');
select pg_temp.check(public.sf_account_code('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '666666')) = '{"ok": false, "error": "rate"}', 'the sixth in 15 minutes: rate');
select pg_temp.check((select count(*) from public.shopper_account_codes where store_id = '00000000-0000-0000-0000-000000865001' and email_norm = 'buyer@acct86.example.test') = 5,
                     'five rows, not six');
select pg_temp.check((select count(*) from public.shopper_account_codes where store_id = '00000000-0000-0000-0000-000000865001' and email_norm = 'buyer@acct86.example.test'
                        and expires_at > now()) = 1
                 and (select expires_at > now() from public.shopper_account_codes where id = (select id from req86 where n = 5)),
                     'only the latest code is open');
select pg_temp.check((select expires_at = created_at + interval '10 minutes' and attempts = 0 and used_at is null and mailed_at is null
                        from public.shopper_account_codes where id = (select id from req86 where n = 5)), 'ten minutes, no attempt, not used, not mailed');

-- ---- 2. account_code_mail ------------------------------------------------------------------------------------------------------
select pg_temp.check(public.account_code_mail((select id from req86 where n = 5), '000000') is null, 'a wrong code: null');
select pg_temp.check(public.account_code_mail((select id from req86 where n = 5), 'abc') is null, 'not six digits: null');
select pg_temp.check(public.account_code_mail((select id from req86 where n = 4), '111114') is null, 'an earlier code (closed by the new one): null');
select pg_temp.check(public.account_code_mail((select id from req86 where n = 5), '111115')
                     = jsonb_build_object('store_id', '00000000-0000-0000-0000-000000865001', 'email', 'buyer@acct86.example.test'), 'the right code: the store and the email');
select pg_temp.check(public.account_code_mail((select id from req86 where n = 5), '111115') is null, 'once only');
select pg_temp.check((select mailed_at is not null from public.shopper_account_codes where id = (select id from req86 where n = 5)), 'mailed_at set');
select pg_temp.check(public.account_code_mail('00000000-0000-0000-0000-0000008600ff', '111115') is null, 'an unknown request: null');

-- ---- 3. sf_account_verify ------------------------------------------------------------------------------------------------------
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'nobody@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'nobody@acct86.example.test', '123456'), pg_temp.sh('t0')) = '{"ok": false, "error": "wrong"}',
                     'no code at all: wrong');
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865003', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865003', 'buyer@acct86.example.test', '111115'), pg_temp.sh('t0'))->>'ok' = 'false', 'a draft store: refused');
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865002', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '111115'), pg_temp.sh('t0')) = '{"ok": false, "error": "wrong"}',
                     'the code of store A at store B: wrong');
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '111115'), 'not-a-hash') = '{"ok": false, "error": "wrong"}',
                     'a session hash that is not 64 hex: wrong');
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '000000' || ''), pg_temp.sh('t1')) = '{"ok": false, "error": "wrong"}'
                 and public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '000001'), pg_temp.sh('t1')) = '{"ok": false, "error": "wrong"}'
                 and public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '000002'), pg_temp.sh('t1')) = '{"ok": false, "error": "wrong"}'
                 and public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '000003'), pg_temp.sh('t1')) = '{"ok": false, "error": "wrong"}'
                 and public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '000004'), pg_temp.sh('t1')) = '{"ok": false, "error": "wrong"}',
                     'five wrong codes: wrong each time');
select pg_temp.check((select attempts from public.shopper_account_codes where id = (select id from req86 where n = 5)) = 5, 'five attempts counted');
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '111115'), pg_temp.sh('t1')) = '{"ok": false, "error": "locked"}',
                     'then even the right code: locked');
select pg_temp.check((select count(*) from public.shopper_account_sessions where store_id = '00000000-0000-0000-0000-000000865001') = 0, 'no session yet');
reset role;
-- 15 minutes later (the fixtures' clock moved back): a new code
update public.shopper_account_codes set created_at = created_at - interval '1 hour', expires_at = least(expires_at, now()) - interval '1 hour'
 where store_id = '00000000-0000-0000-0000-000000865001';
set local role service_role;
insert into req86 select 6, (public.sf_account_code('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                               pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '222222'))->>'request')::uuid;
reset role;
update public.shopper_account_codes set expires_at = now() - interval '1 second' where id = (select id from req86 where n = 6);
set local role service_role;
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '222222'), pg_temp.sh('t2')) = '{"ok": false, "error": "expired"}',
                     'past its ten minutes: expired');
select pg_temp.check(public.account_code_mail((select id from req86 where n = 6), '222222') is null, 'an expired code is not mailed');
insert into req86 select 7, (public.sf_account_code('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                               pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '333333'))->>'request')::uuid;
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'Buyer@Acct86.example.test ',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '333333'), pg_temp.sh('token-a')) = '{"ok": true}',
                     'the right code: ok');
select pg_temp.check((select used_at is not null from public.shopper_account_codes where id = (select id from req86 where n = 7))
                 and (select store_id = '00000000-0000-0000-0000-000000865001' and email_norm = 'buyer@acct86.example.test' and revoked_at is null
                             and expires_at = created_at + interval '30 days' from public.shopper_account_sessions where session_hash = pg_temp.sh('token-a')),
                     'the code used; a session of 30 days for this store and email');
select pg_temp.check(public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', '333333'), pg_temp.sh('token-a2'))->>'ok' = 'false',
                     'a used code does not open a second session');
select pg_temp.check(public.account_code_mail((select id from req86 where n = 7), '333333') is null, 'a used code is not mailed');

-- ---- 4. sf_account_orders ------------------------------------------------------------------------------------------------------
create temp table ord86 as select public.sf_account_orders('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-a')) j;
select pg_temp.check((select j->>'ok' from ord86) = 'true' and pg_temp.numbers((select j from ord86)) = '3,2,1',
                     'the paid, test and refunded orders, newest first — not the pending or failed ones, not B''s: ' || pg_temp.numbers((select j from ord86)));
select pg_temp.check((select j->'orders'->2 from ord86) = jsonb_build_object('id', '00000000-0000-0000-0000-000000869001', 'number', 1,
                       'created_at', (select created_at from public.orders where id = '00000000-0000-0000-0000-000000869001'), 'status', 'shipped', 'total', 120.5,
                       'currency', 'ILS', 'is_test', false, 'items', 3),
                     'an order, exactly: ' || (select (j->'orders'->2)::text from ord86));
select pg_temp.check((select (j->'orders'->1->>'is_test')::boolean and j->'orders'->1->>'status' = 'unfulfilled' and (j->'orders'->1->>'items')::int = 1
                             and (j->'orders'->0->>'items')::int = 0 and j->'orders'->0->>'status' = 'returned' from ord86),
                     'a test order is marked; an order without lines has 0 items');
-- store B: the same session does not open it; its own code and session — only B's order
select pg_temp.check(public.sf_account_orders('00000000-0000-0000-0000-000000865002', pg_temp.sh('token-a')) = '{"ok": false}', 'A''s session at store B: refused');
insert into req86 select 8, (public.sf_account_code('00000000-0000-0000-0000-000000865002', 'buyer@acct86.example.test',
                               pg_temp.ch('00000000-0000-0000-0000-000000865002', 'buyer@acct86.example.test', '444444'))->>'request')::uuid;
select pg_temp.check((select id from req86 where n = 8) is not null
                 and public.sf_account_verify('00000000-0000-0000-0000-000000865002', 'buyer@acct86.example.test',
                       pg_temp.ch('00000000-0000-0000-0000-000000865002', 'buyer@acct86.example.test', '444444'), pg_temp.sh('token-b')) = '{"ok": true}',
                     'the same email at store B: its own code and session');
select pg_temp.check(pg_temp.numbers(public.sf_account_orders('00000000-0000-0000-0000-000000865002', pg_temp.sh('token-b'))) = '1'
                 and public.sf_account_orders('00000000-0000-0000-0000-000000865002', pg_temp.sh('token-b'))->'orders'->0->>'id' = '00000000-0000-0000-0000-000000869011',
                     'B''s session: B''s order only');
select pg_temp.check(public.sf_account_orders('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-b')) = '{"ok": false}', 'B''s session at store A: refused');
select pg_temp.check(public.sf_account_orders('00000000-0000-0000-0000-000000865001', pg_temp.sh('no-such-token')) = '{"ok": false}'
                 and public.sf_account_orders('00000000-0000-0000-0000-000000865001', null) = '{"ok": false}', 'an unknown session: refused');
reset role;
update public.shopper_account_sessions set expires_at = now() - interval '1 second' where session_hash = pg_temp.sh('token-b');
set local role service_role;
select pg_temp.check(public.sf_account_orders('00000000-0000-0000-0000-000000865002', pg_temp.sh('token-b')) = '{"ok": false}', 'an expired session: refused');
-- at most 50
reset role;
set session_replication_role = replica;
insert into public.orders (business_id, store_id, number, token_hash, subtotal, total, customer_name, customer_phone, customer_email, delivery_method,
                           terms_accepted_at, provider, expires_at, payment_status, created_at)
  select '00000000-0000-0000-0000-00000086b001', '00000000-0000-0000-0000-000000865001', 100 + n, rpad('f86' || to_hex(1000 + n), 64, '0'), 10, 10,
         'קונה בדויה', '0500000081', 'buyer@acct86.example.test', 'pickup', now(), 'mock', now(), 'paid', now() - interval '30 days' - n * interval '1 minute'
    from generate_series(1, 60) n;
set session_replication_role = origin;
set local role service_role;
select pg_temp.check(jsonb_array_length(public.sf_account_orders('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-a'))->'orders') = 50
                 and public.sf_account_orders('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-a'))->'orders'->0->>'number' = '3', 'at most 50, newest first');

-- ---- 5. logout -----------------------------------------------------------------------------------------------------------------
select pg_temp.check(public.sf_account_logout('00000000-0000-0000-0000-000000865002', pg_temp.sh('token-a')) = '{"ok": true}', 'a logout at another store: ok');
select pg_temp.check((select revoked_at is null from public.shopper_account_sessions where session_hash = pg_temp.sh('token-a'))
                 and public.sf_account_orders('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-a'))->>'ok' = 'true',
                     'a logout at another store does not end A''s session');
select pg_temp.check(public.sf_account_logout('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-a')) = '{"ok": true}', 'logout: ok');
select pg_temp.check((select revoked_at is not null from public.shopper_account_sessions where session_hash = pg_temp.sh('token-a')), 'logout: revoked_at');
select pg_temp.check(public.sf_account_orders('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-a')) = '{"ok": false}', 'logout: the session ends');
select pg_temp.check(public.sf_account_logout('00000000-0000-0000-0000-000000865001', pg_temp.sh('token-a')) = '{"ok": true}', 'logout again: ok');
reset role;

-- ---- 6. who may call ------------------------------------------------------------------------------------------------------------
select pg_temp.check(not exists (
    select 1 from unnest(array['public.sf_account_code(uuid, text, text)', 'public.sf_account_verify(uuid, text, text, text)', 'public.sf_account_orders(uuid, text)',
                               'public.sf_account_logout(uuid, text)', 'public.account_code_mail(uuid, text)', 'public.shopper_account_email(text)']) f,
                  unnest(array['anon', 'authenticated']) r
     where has_function_privilege(r, f, 'execute'))
  and not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.proname in ('sf_account_code', 'sf_account_verify', 'sf_account_orders', 'sf_account_logout', 'account_code_mail') and a.grantee = 0)
  and has_function_privilege('service_role', 'public.account_code_mail(uuid, text)', 'execute'),
  'service_role only (not PUBLIC, anon, authenticated)');
select pg_temp.check((select bool_and(p.prosecdef and p.proconfig = array['search_path=public']) from pg_proc p
                       where p.proname in ('sf_account_code', 'sf_account_verify', 'sf_account_orders', 'sf_account_logout', 'account_code_mail')),
                     'security definer, search_path = public');
set local role anon;
select pg_temp.refused($q$select public.sf_account_code('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', repeat('a', 64))$q$, 'anon: sf_account_code');
select pg_temp.refused($q$select public.account_code_mail('00000000-0000-0000-0000-0000008600ff', '111111')$q$, 'anon: account_code_mail');
select pg_temp.refused($q$select count(*) from public.shopper_account_codes$q$, 'anon reads no code');
reset role;
set local role authenticated;
select pg_temp.refused($q$select public.sf_account_orders('00000000-0000-0000-0000-000000865001', repeat('a', 64))$q$, 'authenticated: sf_account_orders');
select pg_temp.refused($q$select public.sf_account_verify('00000000-0000-0000-0000-000000865001', 'buyer@acct86.example.test', repeat('a', 64), repeat('b', 64))$q$, 'authenticated: sf_account_verify');
select pg_temp.refused($q$select public.sf_account_logout('00000000-0000-0000-0000-000000865001', repeat('a', 64))$q$, 'authenticated: sf_account_logout');
select pg_temp.refused($q$select count(*) from public.shopper_account_sessions$q$, 'authenticated reads no session');
reset role;

-- ---- 7. the nightly cleanup (supabase/cron-commerce.sql, dp-commerce-cleanup) ----------------------------------------------------
update public.shopper_account_codes set created_at = now() - interval '2 days' where id = (select id from req86 where n = 1);
update public.shopper_account_sessions set expires_at = now() - interval '8 days' where session_hash = pg_temp.sh('token-b');
create temp table left86 as select (select count(*) from public.shopper_account_codes) c, (select count(*) from public.shopper_account_sessions) s;
do $c$ begin
  if to_regclass('public.shopper_account_codes') is not null then
    delete from public.shopper_account_codes where created_at < now() - interval '1 day';
    delete from public.shopper_account_sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days';
  end if;
end $c$;
select pg_temp.check((select count(*) from public.shopper_account_codes) = (select c - 1 from left86)
                 and (select count(*) from public.shopper_account_sessions) = (select s - 1 from left86)
                 and not exists (select 1 from public.shopper_account_codes where id = (select id from req86 where n = 1)),
                     'the cleanup removes the code of 2 days ago and the session expired 8 days ago only');
rollback;
