-- 2.166.0 — "⭐ בקשת ביקורת": after an appointment is marked "הגיע/ה", a button opens WhatsApp to the client with the business's
-- text and its Google review link — sent from the WhatsApp of the person who presses it (never Dream's number). The link and the
-- text are the business's, in its booking settings; only the OWNER (role owner, access full) sets them — the table's rules let
-- editors save the booking page, so a trigger guards these two columns. A row saved by the server / SQL Editor (no user) — as is.
-- Additions only; idempotent.
set local lock_timeout = '5s';

alter table public.booking_settings add column if not exists review_url text not null default '';
alter table public.booking_settings add column if not exists review_message text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'booking_settings_review_check') then
    alter table public.booking_settings add constraint booking_settings_review_check check (
      length(review_url) <= 500 and length(review_message) <= 1000
      and (review_url = '' or review_url ~ '^https://[^\s<>"]+$'));
  end if;
end $$;

comment on column public.booking_settings.review_url is '2.166.0: the Google review link ("⭐ בקשת ביקורת") — owner only; empty = no button';
comment on column public.booking_settings.review_message is '2.166.0: the WhatsApp text of the review request ({קישור} = where the link goes) — owner only';

create or replace function public.booking_settings_review_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;
  if (tg_op = 'INSERT' and (new.review_url <> '' or new.review_message <> ''))
     or (tg_op = 'UPDATE' and (new.review_url, new.review_message) is distinct from (old.review_url, old.review_message)) then
    if not exists (select 1 from public.business_members m where m.user_id = auth.uid() and m.business_id = new.business_id
                    and m.role = 'owner' and m.access = 'full') then
      raise exception 'review_owner_only: only the owner sets the review request' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.booking_settings_review_owner() from public, anon, authenticated;
create or replace trigger booking_settings_review_owner before insert or update on public.booking_settings
  for each row execute function public.booking_settings_review_owner();
