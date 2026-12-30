-- 2.166.0 — "⭐ בקשת ביקורת" (migration 20261230010100) on a real Postgres (tests/sql/run.sh): the review link and text of the
-- booking settings — the owner (owner, full) only; an editor still saves the booking page; an https link only; idempotent.
-- Fixtures only, every value made up. The whole file is one transaction, rolled back at its end.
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

-- twice more: idempotent
\i supabase/migrations/20261230010100_booking_review_request.sql
\i supabase/migrations/20261230010100_booking_review_request.sql

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000001010a1', 'owner@review-101.test'), ('00000000-0000-0000-0000-0000001010a2', 'editor@review-101.test'),
  ('00000000-0000-0000-0000-0000001010a3', 'owner2@review-101.test');
insert into public.businesses (id, name, slug) values
  ('00000000-0000-0000-0000-0000001010b1', 'Salon R', 'salon-r-101'), ('00000000-0000-0000-0000-0000001010b2', 'Salon S', 'salon-s-101');
insert into public.business_members (business_id, user_id, role, access) values
  ('00000000-0000-0000-0000-0000001010b1', '00000000-0000-0000-0000-0000001010a1', 'owner', 'full'),
  ('00000000-0000-0000-0000-0000001010b1', '00000000-0000-0000-0000-0000001010a2', 'editor', 'full'),
  ('00000000-0000-0000-0000-0000001010b2', '00000000-0000-0000-0000-0000001010a3', 'owner', 'full');
update public.profiles set current_business_id = '00000000-0000-0000-0000-0000001010b1' where id in ('00000000-0000-0000-0000-0000001010a1', '00000000-0000-0000-0000-0000001010a2');
update public.profiles set current_business_id = '00000000-0000-0000-0000-0000001010b2' where id = '00000000-0000-0000-0000-0000001010a3';
insert into public.booking_settings (user_id, business_id, title) values
  ('00000000-0000-0000-0000-0000001010a1', '00000000-0000-0000-0000-0000001010b1', 'Salon R');

select pg_temp.check((select review_url = '' and review_message = '' from public.booking_settings where business_id = '00000000-0000-0000-0000-0000001010b1'),
  'a row from before — no link, no text (no button)');

-- the editor: the booking page as before; the review — refused
savepoint e;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000001010a2');
update public.booking_settings set title = 'Salon R — new';
select pg_temp.check((select title = 'Salon R — new' from public.booking_settings), 'an editor still saves the booking page');
select pg_temp.refused_with($$update public.booking_settings set review_url = 'https://g.page/r/Demo/review'$$, 'review_owner_only', 'an editor — not the link');
select pg_temp.refused_with($$update public.booking_settings set review_message = 'x'$$, 'review_owner_only', 'an editor — not the text');
reset role;
release savepoint e;

-- the owner: sets both; a link that is not https / too long — refused (the check)
savepoint o;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000001010a1');
update public.booking_settings set review_url = 'https://g.page/r/Demo/review', review_message = 'תודה {קישור}';
select pg_temp.check((select review_url = 'https://g.page/r/Demo/review' and review_message = 'תודה {קישור}' from public.booking_settings), 'the owner sets the link and the text');
select pg_temp.refused_with($$update public.booking_settings set review_url = 'http://g.page/r/Demo'$$, 'booking_settings_review_check', 'http — refused');
select pg_temp.refused_with($$update public.booking_settings set review_url = 'https://a b.example'$$, 'booking_settings_review_check', 'a space — refused');
select pg_temp.refused_with($$update public.booking_settings set review_message = repeat('a', 1001)$$, 'booking_settings_review_check', 'a text over 1000 — refused');
update public.booking_settings set review_url = '';
select pg_temp.check((select review_url = '' from public.booking_settings), 'the owner clears it (no button)');
reset role;
release savepoint o;

-- the editor after the owner set it: the booking page saves again (the review untouched)
savepoint e2;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000001010a2');
update public.booking_settings set title = 'Salon R', review_message = review_message;
select pg_temp.check((select title = 'Salon R' from public.booking_settings), 'an editor saves the page when the review is unchanged');
reset role;
release savepoint e2;

-- another business's owner: sees no row of R (0 changed), and may not insert one with a link for R
savepoint x;
set local role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000001010a3');
update public.booking_settings set review_url = 'https://g.page/r/Other/review' where business_id = '00000000-0000-0000-0000-0000001010b1';
reset role;
release savepoint x;
select pg_temp.check((select review_url = '' from public.booking_settings where business_id = '00000000-0000-0000-0000-0000001010b1'), 'another business — never R''s link');

-- the server / SQL Editor (no user): as is
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claim.role', '', true);
update public.booking_settings set review_url = 'https://g.page/r/Server/review' where business_id = '00000000-0000-0000-0000-0000001010b1';
select pg_temp.check((select review_url = 'https://g.page/r/Server/review' from public.booking_settings where business_id = '00000000-0000-0000-0000-0000001010b1'), 'no user — as is');
select pg_temp.check(not has_function_privilege('authenticated', 'public.booking_settings_review_owner()', 'execute'), 'the trigger function — not callable');

rollback;
