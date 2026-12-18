-- Meta Pixel per store (migration 20261218008100 — stores.meta_pixel_id + sf_store's 'meta_pixel_id') on a real Postgres
-- (tests/sql/run.sh). Fixtures only (fictional: 03-00000NN phones, example.test emails, made-up pixel ids):
--   "Shop81" owner A, viewer V — a store on the air, with a GA4 id     "Other81" owner B — a store not yet on the air
-- 0. With rows of both businesses in place, the database as it was before it (the column taken away, 7900's sf_store — checked
--    by md5) and after it (the file run twice): every store reads '' and gets byte-identical sf_store answers.
-- 1. The check. 2. Who writes it (RLS — the owner of the store only; not the viewer, not another business).
-- 3. What the site gets. 4. The text and the grants. Everything is rolled back at the end.
-- Every check raises "CHECK FAILED: …" when the database does not behave.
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
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
create or replace function pg_temp.md5of(f text) returns text language sql as $$
  select md5(replace(p.prosrc, E'\r', '')) from pg_proc p where p.oid = f::regprocedure
$$;

begin;
-- ---- the world --------------------------------------------------------------------------------------------------------------
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000810a1', 'owner-a@shop81.example.test'), ('00000000-0000-0000-0000-0000000810c1', 'viewer@shop81.example.test'),
  ('00000000-0000-0000-0000-0000000810b1', 'owner-b@other81.example.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-00000081b001', 'Shop81', 'shop-81'), ('00000000-0000-0000-0000-00000081b002', 'Other81', 'other-81');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-00000081b001', '00000000-0000-0000-0000-0000000810a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-00000081b001', '00000000-0000-0000-0000-0000000810c1', 'viewer', 'full'),
  ('00000000-0000-0000-0000-00000081b002', '00000000-0000-0000-0000-0000000810b1', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000081b001'
 where id in ('00000000-0000-0000-0000-0000000810a1', '00000000-0000-0000-0000-0000000810c1');
update public.profiles set current_business_id = '00000000-0000-0000-0000-00000081b002' where id = '00000000-0000-0000-0000-0000000810b1';

-- ---- 0. before (no column, 7900's sf_store) and after (8100 twice): the same rows, the same answers -------------------------
-- 7900's sf_store (the text the live database has before 8100; other checks may have put another one back) — then the column
-- taken away (this transaction only), as the live database is before it
\ir ../../supabase/migrations/20261216007900_store_languages.sql
select pg_temp.check(pg_temp.md5of('public.sf_store(uuid, boolean)') = '4ea67f603c2d52732639fe0d81fba80a', 'before: 7900''s sf_store');
alter table public.stores drop constraint if exists stores_meta_pixel_id_check;
alter table public.stores drop column if exists meta_pixel_id;

insert into public.stores (id, business_id, name, phone, email, slug, ga4_id) values
  ('00000000-0000-0000-0000-000000815001', '00000000-0000-0000-0000-00000081b001', 'Shop81', '03-0000081', 'shop@shop81.example.test', 'shop-81', 'G-TEST0081'),
  ('00000000-0000-0000-0000-000000815002', '00000000-0000-0000-0000-00000081b002', 'Other81', '03-0000082', '', 'other-81', '');
set session_replication_role = replica;
update public.stores set status = 'published', published_at = now() where id = '00000000-0000-0000-0000-000000815001';
set session_replication_role = origin;

create temp table before81 on commit drop as
  select s.id, p.preview, public.sf_store(s.id, p.preview)::text as v, (select to_jsonb(x) from public.stores x where x.id = s.id) as row
    from public.stores s cross join (values (false), (true)) p(preview)
   where s.business_id in ('00000000-0000-0000-0000-00000081b001', '00000000-0000-0000-0000-00000081b002');
select pg_temp.check((select count(*) from before81) = 4, 'two stores, two answers each');
select pg_temp.check((select v::jsonb->>'ga4_id' from before81 where id = '00000000-0000-0000-0000-000000815001' and not preview) = 'G-TEST0081', 'before: the GA4 id is there');

\ir ../../supabase/migrations/20261218008100_store_meta_pixel.sql
\ir ../../supabase/migrations/20261218008100_store_meta_pixel.sql

select pg_temp.check((select count(*) from pg_constraint where conname = 'stores_meta_pixel_id_check' and conrelid = 'public.stores'::regclass) = 1, 'one check, even after two runs');
select pg_temp.check(s.meta_pixel_id = '', 'an existing store reads '''' — ' || s.name)
  from public.stores s where s.business_id in ('00000000-0000-0000-0000-00000081b001', '00000000-0000-0000-0000-00000081b002');
select pg_temp.check(to_jsonb(s) - 'meta_pixel_id' = b.row, 'the row is otherwise unchanged — ' || s.name)
  from public.stores s join before81 b on b.id = s.id and not b.preview;
select pg_temp.check(public.sf_store(b.id, b.preview)::text = b.v, 'no pixel: the same JSON as 7900 — ' || b.id || ' preview ' || b.preview)
  from before81 b;

-- ---- 1. the check ------------------------------------------------------------------------------------------------------------
select pg_temp.refused(format($$update public.stores set meta_pixel_id = %L where id = '00000000-0000-0000-0000-000000815001'$$, v), 'refused: ' || coalesce(v, 'null'))
  from unnest(array['123456789', repeat('1', 21), '12345 67890', 'abc1234567890', '１２３４５６７８９０', ' 1234567890', null]) v;
update public.stores set meta_pixel_id = '0000000000' where id = '00000000-0000-0000-0000-000000815002';
update public.stores set meta_pixel_id = repeat('0', 20) where id = '00000000-0000-0000-0000-000000815002';
update public.stores set meta_pixel_id = '' where id = '00000000-0000-0000-0000-000000815002';

-- ---- 2. who writes it (as the dashboard does: authenticated, under RLS) --------------------------------------------------------
savepoint w;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000810a1');
update public.stores set meta_pixel_id = '0000000081001' where id = '00000000-0000-0000-0000-000000815001';
update public.stores set meta_pixel_id = '0000000081999' where id = '00000000-0000-0000-0000-000000815002';   -- another business: no row
select pg_temp.check((select meta_pixel_id from public.stores where id = '00000000-0000-0000-0000-000000815001') = '0000000081001', 'the owner reads back her pixel');
reset role;
select pg_temp.check((select meta_pixel_id from public.stores where id = '00000000-0000-0000-0000-000000815002') = '', 'another business''s store untouched');
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000810c1');
-- a viewer may not write it: refused, or no row (RLS) — either way nothing changes (checked below)
do $$ begin
  update public.stores set meta_pixel_id = '0000000081002' where id = '00000000-0000-0000-0000-000000815001';
exception when others then null;
end $$;
reset role;
select pg_temp.check((select meta_pixel_id from public.stores where id = '00000000-0000-0000-0000-000000815001') = '0000000081001', 'the viewer changed nothing');

-- ---- 3. what the site gets ---------------------------------------------------------------------------------------------------
select pg_temp.check(public.sf_store('00000000-0000-0000-0000-000000815001')->>'meta_pixel_id' = '0000000081001'
                     and public.sf_store('00000000-0000-0000-0000-000000815001', true)->>'meta_pixel_id' = '0000000081001'
                     and public.sf_store('00000000-0000-0000-0000-000000815001')->>'ga4_id' = 'G-TEST0081', 'on the air: the pixel beside the GA4 id');
select pg_temp.check((public.sf_store(b.id, b.preview) - 'meta_pixel_id')::text = b.v, 'nothing else changes — preview ' || b.preview)
  from before81 b where b.id = '00000000-0000-0000-0000-000000815001';
select pg_temp.check(public.sf_store(b.id, b.preview)::text = b.v, 'the other business unchanged — preview ' || b.preview)
  from before81 b where b.id = '00000000-0000-0000-0000-000000815002';
-- a store not on the air: the short answer never carries it (like ga4_id); the owner's preview does
update public.stores set meta_pixel_id = '0000000081003' where id = '00000000-0000-0000-0000-000000815002';
select pg_temp.check(not (public.sf_store('00000000-0000-0000-0000-000000815002') ? 'meta_pixel_id')
                     and not (public.sf_store('00000000-0000-0000-0000-000000815002') ? 'ga4_id')
                     and public.sf_store('00000000-0000-0000-0000-000000815002', true)->>'meta_pixel_id' = '0000000081003', 'not on the air: only in the preview');
rollback to savepoint w;

-- ---- 4. the text and the grants ----------------------------------------------------------------------------------------------
select pg_temp.check(pg_temp.md5of('public.sf_store(uuid, boolean)') = 'a21415f39fe06a4424c328003bbfc158', 'after: the md5 in the migration''s header');
select pg_temp.check(not has_function_privilege('anon', 'public.sf_store(uuid, boolean)', 'execute')
                     and not has_function_privilege('authenticated', 'public.sf_store(uuid, boolean)', 'execute')
                     and has_function_privilege('service_role', 'public.sf_store(uuid, boolean)', 'execute')
                     and (select prosecdef from pg_proc where oid = 'public.sf_store(uuid, boolean)'::regprocedure),
                     'sf_store: still the servers'' only, security definer');
rollback;
