-- 2.166.0 QA — "⭐ בקשת ביקורת" (migration 20261230010100) as the screen writes it: PostgREST upserts (insert ... on conflict
-- (business_id) do update) of saveReview / saveSettings, under RLS; and a calendar member. Made-up data; rolled back.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
begin;

create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
create or replace function pg_temp.refused_with(stmt text, expect text, msg text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'CHECK FAILED: % (it was allowed)', msg;
exception when others then
  if sqlerrm like 'CHECK FAILED%' then raise; end if;
  if position(expect in sqlerrm) = 0 then raise exception 'CHECK FAILED: % (refused, but with "%")', msg, sqlerrm; end if;
end $$;
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
create or replace function pg_temp.save_review(uid uuid, url text, txt text) returns void language sql as $$
  insert into public.booking_settings (user_id, review_url, review_message) values (uid, url, txt)
  on conflict (business_id) do update set user_id = excluded.user_id, review_url = excluded.review_url, review_message = excluded.review_message;
$$;
create or replace function pg_temp.save_page(uid uuid, t text) returns void language sql as $$
  insert into public.booking_settings (user_id, title) values (uid, t)
  on conflict (business_id) do update set user_id = excluded.user_id, title = excluded.title;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000001011a1', 'owner@review-qa.test'), ('00000000-0000-0000-0000-0000001011a2', 'editor@review-qa.test'),
  ('00000000-0000-0000-0000-0000001011a3', 'calendar@review-qa.test');
insert into public.businesses (id, name, slug) values ('00000000-0000-0000-0000-0000001011b1', 'Salon Q', 'salon-q-101');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-0000001011b1', '00000000-0000-0000-0000-0000001011a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-0000001011b1', '00000000-0000-0000-0000-0000001011a2', 'editor', 'full'),
  ('00000000-0000-0000-0000-0000001011b1', '00000000-0000-0000-0000-0000001011a3', 'editor', 'calendar');
update public.profiles set current_business_id = '00000000-0000-0000-0000-0000001011b1'
  where id in ('00000000-0000-0000-0000-0000001011a1', '00000000-0000-0000-0000-0000001011a2', '00000000-0000-0000-0000-0000001011a3');

-- no row yet: the owner's first save creates it
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000001011a1');
select pg_temp.save_review('00000000-0000-0000-0000-0000001011a1', 'https://g.page/r/DemoQa/review', 'x {קישור}');
select pg_temp.check((select count(*) = 1 and min(review_url) = 'https://g.page/r/DemoQa/review' from public.booking_settings), 'the owner creates the row');
-- the editor saves the booking page over it: allowed, the review stays
select pg_temp.as_user('00000000-0000-0000-0000-0000001011a2');
select pg_temp.save_page('00000000-0000-0000-0000-0000001011a2', 'Salon Q editor');
select pg_temp.check((select title = 'Salon Q editor' and review_url = 'https://g.page/r/DemoQa/review' from public.booking_settings), 'editor upsert of the page keeps the review');
select pg_temp.refused_with($$select pg_temp.save_review('00000000-0000-0000-0000-0000001011a2', 'https://g.page/r/Editor/review', '')$$, 'review_owner_only', 'editor upsert of the review');
-- the owner upserts over the row the editor saved last
select pg_temp.as_user('00000000-0000-0000-0000-0000001011a1');
select pg_temp.save_review('00000000-0000-0000-0000-0000001011a1', 'https://g.page/r/DemoQa2/review', 'y');
select pg_temp.check((select review_url = 'https://g.page/r/DemoQa2/review' and title = 'Salon Q editor' from public.booking_settings), 'owner upsert after an editor');
-- the calendar member reads the link (the button), writes nothing
select pg_temp.as_user('00000000-0000-0000-0000-0000001011a3');
select pg_temp.check((select review_url = 'https://g.page/r/DemoQa2/review' from public.booking_settings), 'a calendar member reads the link');
update public.booking_settings set review_url = '';
reset role;
select pg_temp.check((select review_url = 'https://g.page/r/DemoQa2/review' from public.booking_settings where business_id = '00000000-0000-0000-0000-0000001011b1'), 'a calendar member never changes it');

rollback;
