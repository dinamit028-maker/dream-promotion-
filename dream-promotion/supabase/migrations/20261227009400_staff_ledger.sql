-- ============================================================================================================================
-- Migration 20261227009400 — "סגירת יום": the INTERNAL ledger of a practitioner who works as a quasi-independent inside a
-- clinic (first user SaGabot: the practitioner Karin, a 'calendar' member; the owner Sagit). docs/IDEAS_HE.md, section 1 —
-- the owner's decisions of 26.12.2026 (final).
-- Prepared only: NOT applied to the live database (needs the owner's approval). Tested on a local Postgres 16:
-- tests/sql/staff-ledger.check.sql (rows of two businesses in place before it, the file run twice).
--
-- What it is NOT: not a document, not a receipt, not a payment, not the business's money. Nothing here is read by
-- finance_summary, the reports, the books or the uniform file; no money table is touched.
--
-- What:
--   1. staff_ledger_settings (one row per business — OFF for a business without one). Created only by the super admin
--      (service_role / the SQL Editor). enabled, day_fee (numeric(10,2), 0–100000, default 350), staff_ids (the
--      practitioners of the business — active lead_staff with practitioner — that keep a ledger), updated_by / updated_at.
--   2. staff_ledger_days — a row = the practitioner worked that day; day_fee is a snapshot of the settings' fee when the day
--      was marked (the owner may correct it while the month is open). Un-marking = cancelled_at (+ by, + an optional reason);
--      marking again = un-cancel (a new snapshot of the fee). One row per (business, staff, day).
--   3. staff_ledger_lines — money the practitioner took: id fixed on the device (a retry returns the same row), the day, an
--      optional appointment (that staff's, of that business, on that Israel day), an optional client card, the client's
--      name (from the card / the appointment, else required), amount (> 0, ≤ 1,000,000, exactly to the agora), method
--      (cash / bit / paybox / credit / transfer), who received it (received_by: the practitioner 'staff' or the
--      owner 'owner' — owner_label in the settings names that side), a note. Never edited — only cancelled (once; reason optional).
--   4. staff_ledger_months — the owner's approval of a month (approved_at / by), reopened (reopened_at / by / reason).
--      Locked = approved and not reopened after that approval. A locked month refuses any insert / cancel / change of a
--      day or a line in it — in the database (trigger), whoever writes.
--   5. staff_ledger_events — the log, written only by triggers (who, when, what: day / line / month / settings, the row's id,
--      a reason). Never edited.
--   All five are the server's only: RLS on, no policy, no privilege to anon / authenticated; service_role reads (and may
--   create / change the settings row — the super admin's). No foreign keys on purpose: lead_id / appointment_id / staff_id
--   are plain uuids, so nothing here can stop a client-file purge, an appointment's removal or a business's.
--   6. staff_ledger_role(user, business, staff) → 'owner' | 'self' | null — null unless the settings exist and are enabled,
--      the business is active, the staff is in staff_ids and an active lead_staff of the business; 'owner' = a member with
--      role 'owner' and access 'full'; 'self' = a member (not role viewer) linked to that staff (lead_staff.member_user_id).
--   7. the server's functions (security definer, search_path = public, service_role only — 9100's `_as` pattern: p_user from
--      the session, p_business from workBusiness; refused with 'not allowed', 42501):
--        staff_ledger_me_as(user, business)                                            → jsonb
--        staff_ledger_day_as(user, business, staff, day)                               → jsonb
--        staff_ledger_day_set_as(user, business, staff, day, worked, reason, note)     → jsonb (the day)
--        staff_ledger_day_fee_as(user, business, staff, day, fee, reason)              → jsonb (the day)       owner only
--        staff_ledger_line_add_as(user, business, id, staff, day, appointment, lead, client_name, amount, method, note,
--                                 received_by default 'staff') → uuid
--        staff_ledger_line_cancel_as(user, business, id, reason)                       → void
--        staff_ledger_month_as(user, business, staff, month)                           → jsonb
--        staff_ledger_month_approve_as(user, business, staff, month)                   → jsonb (the approval)  owner only
--        staff_ledger_month_reopen_as(user, business, staff, month, reason)            → jsonb (the approval)  owner only
--        staff_ledger_settings_as(user, business, day_fee, staff_ids, owner_label)     → jsonb (the settings)  owner only
--        staff_ledger_client_scrub_lines_as(user, business, lead)                      → int (lines changed)   owner only
--          — the client-file purge (the card stays): the ledger's lines only, never an appointment
--        staff_ledger_client_scrub_as(user, business, lead)                            → int (rows changed)    owner only
--          — "remove the client from everyone", before the card is removed: its ledger lines (by the card and by its
--            appointments) and its appointments lose the name (also in an approved month); see section 11
--   8. replaces 5700's appointment_log() (the appointments' history trigger) — the same, but the client's removal writes no
--      history row (the old name never copied). Running 5700 again brings the old one back: then run this one again.
--      Dates by Israel time (il_today(), at time zone 'Asia/Jerusalem'); money numeric(10,2), exact.
--
-- Replaces one function: appointment_log() of 20261018005700 (section 10b). Runs after 20261226009300 (client_package_uses.appointment_id) — it stops at the top, changing
-- nothing, without it. Additions only, idempotent: five new tables, their indexes, triggers and functions; no existing table,
-- column, policy or row is touched (no existing row changes when it runs). The rollback notes at the end are in words only (the Supabase MCP can apply it).
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first --------------------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.client_package_uses') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.client_package_uses') and attname = 'appointment_id' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.appointments') and attname = 'staff_id' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.lead_staff') and attname = 'practitioner' and attnum > 0)
     or to_regclass('public.client_packages') is null
     or to_regprocedure('public.business_is_active(uuid)') is null or to_regprocedure('public.il_today()') is null
     or to_regprocedure('public.appointment_log()') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.appointments') and attname = 'location_id' and attnum > 0) then
    raise exception '9400: run migration 20261226009300 (package cards) first; nothing changed';
  end if;
end $$;

-- ---- 1. the tables (the server's only) ----------------------------------------------------------------------------------------
create table if not exists public.staff_ledger_settings (
  business_id uuid primary key,
  enabled     boolean not null default true,
  day_fee     numeric(10,2) not null default 350 check (day_fee between 0 and 100000),
  staff_ids   uuid[] not null default '{}' check (cardinality(staff_ids) <= 50 and array_position(staff_ids, null) is null),
  updated_by  uuid,
  updated_at  timestamptz not null default now()
);

create table if not exists public.staff_ledger_days (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null,
  staff_id      uuid not null,
  day           date not null,
  day_fee       numeric(10,2) not null check (day_fee between 0 and 100000),
  note          text not null default '' check (length(note) <= 500),
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_by    uuid,
  updated_at    timestamptz not null default now(),
  cancelled_at  timestamptz,
  cancelled_by  uuid,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 300),
  unique (business_id, staff_id, day)
);

create table if not exists public.staff_ledger_lines (
  id             uuid primary key,
  business_id    uuid not null,
  staff_id       uuid not null,
  day            date not null,
  appointment_id uuid,
  lead_id        uuid,
  client_name    text not null check (length(btrim(client_name)) between 1 and 120),
  amount         numeric(10,2) not null check (amount > 0 and amount <= 1000000),
  method         text not null check (method in ('cash', 'bit', 'paybox', 'credit', 'transfer')),
  note           text not null default '' check (length(note) <= 300),
  created_by     uuid,
  created_at     timestamptz not null default now(),
  cancelled_at   timestamptz,
  cancelled_by   uuid,
  cancel_reason  text check (cancel_reason is null or length(cancel_reason) <= 300)
);
create index if not exists staff_ledger_lines_day_idx on public.staff_ledger_lines (business_id, staff_id, day);
create index if not exists staff_ledger_lines_appointment_idx on public.staff_ledger_lines (appointment_id) where appointment_id is not null;

create table if not exists public.staff_ledger_months (
  business_id   uuid not null,
  staff_id      uuid not null,
  month         date not null check (extract(day from month) = 1),
  approved_at   timestamptz,
  approved_by   uuid,
  reopened_at   timestamptz,
  reopened_by   uuid,
  reopen_reason text check (reopen_reason is null or length(reopen_reason) <= 300),
  primary key (business_id, staff_id, month)
);

create table if not exists public.staff_ledger_events (
  id          bigint generated always as identity primary key,
  business_id uuid not null,
  staff_id    uuid,
  entity      text not null check (entity in ('day', 'line', 'month', 'settings')),
  row_id      uuid,
  day         date,
  action      text not null,
  reason      text,
  actor       uuid,
  at          timestamptz not null default clock_timestamp()
);
-- who received the money of a line: the practitioner ('staff') or the business's owner ('owner') — the owner's decision of
-- 27.12.2026 (a client may pay part to each). The owner's side is shown by the settings' owner_label; the staff's by her name.
alter table public.staff_ledger_lines add column if not exists received_by text not null default 'staff';
alter table public.staff_ledger_settings add column if not exists owner_label text not null default 'בעלת העסק';
alter table public.staff_ledger_events add column if not exists details jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'staff_ledger_lines_received_by_check' and conrelid = 'public.staff_ledger_lines'::regclass) then
    alter table public.staff_ledger_lines add constraint staff_ledger_lines_received_by_check check (received_by in ('staff', 'owner'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'staff_ledger_settings_owner_label_check' and conrelid = 'public.staff_ledger_settings'::regclass) then
    alter table public.staff_ledger_settings add constraint staff_ledger_settings_owner_label_check
      check (owner_label = btrim(owner_label) and length(owner_label) between 1 and 40);
  end if;
end $$;
create index if not exists staff_ledger_events_business_idx on public.staff_ledger_events (business_id, staff_id, at desc);

-- the appointments of a practitioner on a day (the day screen)
create index if not exists appointments_staff_start_idx on public.appointments (business_id, staff_id, start_at) where staff_id is not null;

alter table public.staff_ledger_settings enable row level security;
alter table public.staff_ledger_days     enable row level security;
alter table public.staff_ledger_lines    enable row level security;
alter table public.staff_ledger_months   enable row level security;
alter table public.staff_ledger_events   enable row level security;
revoke all on public.staff_ledger_settings, public.staff_ledger_days, public.staff_ledger_lines, public.staff_ledger_months,
              public.staff_ledger_events from public, anon, authenticated, service_role;
grant select on public.staff_ledger_days, public.staff_ledger_lines, public.staff_ledger_months, public.staff_ledger_events to service_role;
-- the settings row: created / switched by the super admin (the server's role or the SQL Editor)
grant select, insert, update on public.staff_ledger_settings to service_role;
revoke all on sequence public.staff_ledger_events_id_seq from public, anon, authenticated;

-- ---- 2. who did it (for the log): the server's functions name the member; else the signed-in user; else nobody (SQL Editor)
create or replace function public.staff_ledger_actor() returns uuid
language sql stable set search_path = public as $$
  select coalesce(nullif(current_setting('dp.ledger_actor', true), '')::uuid, auth.uid());
$$;
revoke execute on function public.staff_ledger_actor() from public, anon, authenticated;

-- a month is locked: approved, and not reopened after that approval
create or replace function public.staff_ledger_locked(p_business uuid, p_staff uuid, p_day date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_ledger_months m
                  where m.business_id = p_business and m.staff_id = p_staff and m.month = date_trunc('month', p_day)::date
                    and m.approved_at is not null and (m.reopened_at is null or m.reopened_at < m.approved_at));
$$;
revoke execute on function public.staff_ledger_locked(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.staff_ledger_locked(uuid, uuid, date) to service_role;

-- the month's gate: every write of a day or a line takes it shared (until its commit), an approval takes it exclusive — so a
-- line written while the owner approves is either in before the approval, or refused after it (never in a locked month)
create or replace function public.staff_ledger_month_gate(p_business uuid, p_staff uuid, p_day date, p_exclusive boolean) returns void
language plpgsql set search_path = public as $$
declare k bigint := hashtextextended('staff_ledger:' || p_business::text || ':' || p_staff::text || ':' || date_trunc('month', p_day)::date::text, 0);
begin
  if p_exclusive then perform pg_advisory_xact_lock(k); else perform pg_advisory_xact_lock_shared(k); end if;
end $$;
revoke execute on function public.staff_ledger_month_gate(uuid, uuid, date, boolean) from public, anon, authenticated;

-- ---- 3. guards: what never changes, and the lock -------------------------------------------------------------------------------
create or replace function public.staff_ledger_settings_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare added uuid[];
begin
  if tg_op = 'UPDATE' then
    if new.business_id is distinct from old.business_id then
      raise exception 'ledger_settings: the business never changes' using errcode = '22023';
    end if;
    added := array(select x from unnest(new.staff_ids) x where not (x = any (old.staff_ids)));
  else
    added := new.staff_ids;
  end if;
  -- only the ids ADDED are checked (a practitioner closed later may stay on the list, or be taken off)
  if exists (select 1 from unnest(added) x
              where not exists (select 1 from public.lead_staff s where s.id = x and s.business_id = new.business_id
                                   and s.active and s.practitioner)) then
    raise exception 'ledger_staff: only an active practitioner of the business' using errcode = '22023';
  end if;
  new.staff_ids := array(select distinct x from unnest(new.staff_ids) x order by x);
  new.updated_by := public.staff_ledger_actor();
  new.updated_at := now();
  return new;
end $$;
revoke execute on function public.staff_ledger_settings_guard() from public, anon, authenticated;
create or replace trigger b_staff_ledger_settings_guard before insert or update on public.staff_ledger_settings
  for each row execute function public.staff_ledger_settings_guard();

create or replace function public.staff_ledger_days_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if (new.id, new.business_id, new.staff_id, new.day, new.created_by, new.created_at)
       is distinct from (old.id, old.business_id, old.staff_id, old.day, old.created_by, old.created_at) then
      raise exception 'ledger_day: the day, its staff and business never change' using errcode = '22023';
    end if;
    perform public.staff_ledger_month_gate(old.business_id, old.staff_id, old.day, false);
    if public.staff_ledger_locked(old.business_id, old.staff_id, old.day) then
      raise exception 'ledger_month_locked: the month was approved' using errcode = '55000';
    end if;
    new.updated_at := now();
  else
    perform public.staff_ledger_month_gate(new.business_id, new.staff_id, new.day, false);
    if public.staff_ledger_locked(new.business_id, new.staff_id, new.day) then
      raise exception 'ledger_month_locked: the month was approved' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.staff_ledger_days_guard() from public, anon, authenticated;
create or replace trigger b_staff_ledger_days_guard before insert or update on public.staff_ledger_days
  for each row execute function public.staff_ledger_days_guard();

-- a line is never edited: the one change is its cancellation, once. The one exception: the owner's "remove the client from
-- everyone" (staff_ledger_client_scrub_as sets dp.ledger_scrub for its own update) — the name becomes 'לקוח/ה שנמחק/ה' and the
-- client card's id goes, nothing else; it is allowed in an approved month too.
create or replace function public.staff_ledger_lines_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('dp.ledger_scrub', true), '') = 'on' then
    if new.client_name <> 'לקוח/ה שנמחק/ה' or new.lead_id is not null
       or (to_jsonb(new) - 'client_name' - 'lead_id') is distinct from (to_jsonb(old) - 'client_name' - 'lead_id') then
      raise exception 'ledger_line: a client''s removal changes only the name and the client card' using errcode = '22023';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.cancelled_at is not null or new.cancelled_at is null
       or (to_jsonb(new) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason')
          is distinct from (to_jsonb(old) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason') then
      raise exception 'ledger_line: a line is never edited — only cancelled, once' using errcode = '22023';
    end if;
    perform public.staff_ledger_month_gate(old.business_id, old.staff_id, old.day, false);
    if public.staff_ledger_locked(old.business_id, old.staff_id, old.day) then
      raise exception 'ledger_month_locked: the month was approved' using errcode = '55000';
    end if;
  else
    perform public.staff_ledger_month_gate(new.business_id, new.staff_id, new.day, false);
    if public.staff_ledger_locked(new.business_id, new.staff_id, new.day) then
      raise exception 'ledger_month_locked: the month was approved' using errcode = '55000';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.staff_ledger_lines_guard() from public, anon, authenticated;
create or replace trigger b_staff_ledger_lines_guard before insert or update on public.staff_ledger_lines
  for each row execute function public.staff_ledger_lines_guard();

create or replace function public.staff_ledger_months_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (new.business_id, new.staff_id, new.month) is distinct from (old.business_id, old.staff_id, old.month) then
    raise exception 'ledger_month: the month never changes' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.staff_ledger_months_guard() from public, anon, authenticated;
create or replace trigger b_staff_ledger_months_guard before insert or update on public.staff_ledger_months
  for each row execute function public.staff_ledger_months_guard();

create or replace function public.staff_ledger_events_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'ledger_events: the log is never edited' using errcode = '22023';
end $$;
revoke execute on function public.staff_ledger_events_guard() from public, anon, authenticated;
create or replace trigger b_staff_ledger_events_guard before update on public.staff_ledger_events
  for each row execute function public.staff_ledger_events_guard();

-- ---- 4. the log (triggers only) ------------------------------------------------------------------------------------------------
create or replace function public.staff_ledger_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare who uuid := public.staff_ledger_actor(); why text := nullif(current_setting('dp.ledger_reason', true), '');
begin
  if tg_table_name = 'staff_ledger_settings' then
    insert into public.staff_ledger_events (business_id, entity, action, actor)
    values (new.business_id, 'settings',
            case when tg_op = 'INSERT' then 'created'
                 when new.enabled is distinct from old.enabled then case when new.enabled then 'enabled' else 'disabled' end
                 else 'updated' end, who);
  elsif tg_table_name = 'staff_ledger_days' then
    if tg_op = 'INSERT' then
      insert into public.staff_ledger_events (business_id, staff_id, entity, row_id, day, action, actor)
      values (new.business_id, new.staff_id, 'day', new.id, new.day, 'worked', who);
    else
      if old.cancelled_at is null and new.cancelled_at is not null then
        insert into public.staff_ledger_events (business_id, staff_id, entity, row_id, day, action, reason, actor)
        values (new.business_id, new.staff_id, 'day', new.id, new.day, 'unmarked', new.cancel_reason, who);
      elsif old.cancelled_at is not null and new.cancelled_at is null then
        insert into public.staff_ledger_events (business_id, staff_id, entity, row_id, day, action, actor)
        values (new.business_id, new.staff_id, 'day', new.id, new.day, 'remarked', who);
      elsif new.day_fee is distinct from old.day_fee then
        insert into public.staff_ledger_events (business_id, staff_id, entity, row_id, day, action, reason, actor)
        values (new.business_id, new.staff_id, 'day', new.id, new.day, 'fee', why, who);
      end if;
      if new.note is distinct from old.note then
        insert into public.staff_ledger_events (business_id, staff_id, entity, row_id, day, action, actor)
        values (new.business_id, new.staff_id, 'day', new.id, new.day, 'note', who);
      end if;
    end if;
  elsif tg_table_name = 'staff_ledger_lines' then
    -- a client's removal is logged once by its function (the line ids, never the name)
    if tg_op = 'UPDATE' and coalesce(current_setting('dp.ledger_scrub', true), '') = 'on' then return null; end if;
    insert into public.staff_ledger_events (business_id, staff_id, entity, row_id, day, action, reason, actor, details)
    values (new.business_id, new.staff_id, 'line', new.id, new.day,
            case when tg_op = 'INSERT' then 'added' else 'cancelled' end,
            case when tg_op = 'INSERT' then null else new.cancel_reason end, who,
            jsonb_build_object('received_by', new.received_by));
  elsif tg_table_name = 'staff_ledger_months' then
    if new.approved_at is distinct from (case when tg_op = 'INSERT' then null else old.approved_at end) then
      insert into public.staff_ledger_events (business_id, staff_id, entity, day, action, actor)
      values (new.business_id, new.staff_id, 'month', new.month, 'approved', who);
    end if;
    if new.reopened_at is distinct from (case when tg_op = 'INSERT' then null else old.reopened_at end) then
      insert into public.staff_ledger_events (business_id, staff_id, entity, day, action, reason, actor)
      values (new.business_id, new.staff_id, 'month', new.month, 'reopened', new.reopen_reason, who);
    end if;
  end if;
  return null;
end $$;
revoke execute on function public.staff_ledger_log() from public, anon, authenticated;
create or replace trigger z_staff_ledger_settings_log after insert or update on public.staff_ledger_settings
  for each row execute function public.staff_ledger_log();
create or replace trigger z_staff_ledger_days_log after insert or update on public.staff_ledger_days
  for each row execute function public.staff_ledger_log();
create or replace trigger z_staff_ledger_lines_log after insert or update on public.staff_ledger_lines
  for each row execute function public.staff_ledger_log();
create or replace trigger z_staff_ledger_months_log after insert or update on public.staff_ledger_months
  for each row execute function public.staff_ledger_log();

-- ---- 5. who may open a practitioner's ledger -----------------------------------------------------------------------------------
-- the business's owner (role owner, access full) of an enabled ledger, whatever the staff
create or replace function public.staff_ledger_owner(p_user uuid, p_business uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and p_business is not null and public.business_is_active(p_business)
     and exists (select 1 from public.staff_ledger_settings g where g.business_id = p_business and g.enabled)
     and exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user
                    and m.role = 'owner' and m.access = 'full');
$$;
revoke execute on function public.staff_ledger_owner(uuid, uuid) from public, anon, authenticated;
grant execute on function public.staff_ledger_owner(uuid, uuid) to service_role;

create or replace function public.staff_ledger_role(p_user uuid, p_business uuid, p_staff uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when p_user is null or p_business is null or p_staff is null then null
    when not public.business_is_active(p_business) then null
    when not exists (select 1 from public.staff_ledger_settings g where g.business_id = p_business and g.enabled and p_staff = any (g.staff_ids)) then null
    when not exists (select 1 from public.lead_staff s where s.id = p_staff and s.business_id = p_business and s.active) then null
    when exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user
                    and m.role = 'owner' and m.access = 'full') then 'owner'
    when exists (select 1 from public.business_members m join public.lead_staff s on s.business_id = m.business_id
                  where m.business_id = p_business and m.user_id = p_user and m.role <> 'viewer' and m.access <> 'register'
                    and s.id = p_staff and s.member_user_id = p_user) then 'self'
  end;
$$;
revoke execute on function public.staff_ledger_role(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.staff_ledger_role(uuid, uuid, uuid) to service_role;

create or replace function public.staff_ledger_me_as(p_user uuid, p_business uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare g public.staff_ledger_settings; v_owner boolean; staff jsonb;
begin
  select * into g from public.staff_ledger_settings where business_id = p_business;
  if not found or not g.enabled or p_user is null or not public.business_is_active(p_business) then
    return jsonb_build_object('enabled', false, 'is_owner', false, 'day_fee', null, 'owner_label', null, 'staff', '[]'::jsonb);
  end if;
  v_owner := public.staff_ledger_owner(p_user, p_business);
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name, s.id), '[]'::jsonb) into staff
    from public.lead_staff s
   where s.business_id = p_business and s.active and s.id = any (g.staff_ids)
     and public.staff_ledger_role(p_user, p_business, s.id) is not null;
  if not v_owner and staff = '[]'::jsonb then
    return jsonb_build_object('enabled', false, 'is_owner', false, 'day_fee', null, 'owner_label', null, 'staff', '[]'::jsonb);
  end if;
  return jsonb_build_object('enabled', true, 'is_owner', v_owner, 'day_fee', g.day_fee, 'owner_label', g.owner_label, 'staff', staff);
end $$;
revoke execute on function public.staff_ledger_me_as(uuid, uuid) from public, anon, authenticated;
grant execute on function public.staff_ledger_me_as(uuid, uuid) to service_role;

-- ---- 6. reading: a line, a day's row, the totals, the approval ----------------------------------------------------------------
create or replace function public.staff_ledger_line_json(l public.staff_ledger_lines) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', l.id, 'day', l.day, 'appointment_id', l.appointment_id, 'lead_id', l.lead_id,
           'client_name', l.client_name, 'amount', l.amount, 'method', l.method, 'received_by', l.received_by, 'note', l.note,
           'created_by', l.created_by, 'created_at', l.created_at, 'cancelled', l.cancelled_at is not null,
           'cancelled_at', l.cancelled_at, 'cancelled_by', l.cancelled_by, 'cancel_reason', l.cancel_reason);
$$;
revoke execute on function public.staff_ledger_line_json(public.staff_ledger_lines) from public, anon, authenticated;

create or replace function public.staff_ledger_day_json(p_business uuid, p_staff uuid, p_day date) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select jsonb_build_object('id', d.id, 'date', d.day, 'worked', d.cancelled_at is null, 'day_fee', d.day_fee, 'note', d.note,
              'created_at', d.created_at, 'updated_at', d.updated_at, 'cancelled_at', d.cancelled_at, 'cancel_reason', d.cancel_reason)
       from public.staff_ledger_days d where d.business_id = p_business and d.staff_id = p_staff and d.day = p_day),
    jsonb_build_object('id', null, 'date', p_day, 'worked', false, 'day_fee', null, 'note', '', 'created_at', null,
                       'updated_at', null, 'cancelled_at', null, 'cancel_reason', null));
$$;
revoke execute on function public.staff_ledger_day_json(uuid, uuid, date) from public, anon, authenticated;

-- the active lines' totals by method, from p_from to p_to (inclusive): every method's key, 0 when none — in all, and by who
-- received the money (by_receiver.staff / by_receiver.owner, the same keys)
create or replace function public.staff_ledger_totals(p_business uuid, p_staff uuid, p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = public as $$
  with l as (
    select x.amount, x.method, x.received_by from public.staff_ledger_lines x
     where x.business_id = p_business and x.staff_id = p_staff and x.day between p_from and p_to and x.cancelled_at is null),
  t as (
    select r.who,
           jsonb_build_object(
             'cash',     coalesce(sum(l.amount) filter (where l.method = 'cash'), 0)::numeric(12,2),
             'bit',      coalesce(sum(l.amount) filter (where l.method = 'bit'), 0)::numeric(12,2),
             'paybox',   coalesce(sum(l.amount) filter (where l.method = 'paybox'), 0)::numeric(12,2),
             'credit',   coalesce(sum(l.amount) filter (where l.method = 'credit'), 0)::numeric(12,2),
             'transfer', coalesce(sum(l.amount) filter (where l.method = 'transfer'), 0)::numeric(12,2),
             'total',    coalesce(sum(l.amount), 0)::numeric(12,2),
             'count',    count(l.amount)::int) as v
      from (values ('all'), ('staff'), ('owner')) r(who)
      left join l on r.who = 'all' or l.received_by = r.who
     group by r.who)
  select (select v from t where who = 'all')
         || jsonb_build_object('by_receiver', jsonb_build_object('staff', (select v from t where who = 'staff'),
                                                                 'owner', (select v from t where who = 'owner')));
$$;
revoke execute on function public.staff_ledger_totals(uuid, uuid, date, date) from public, anon, authenticated;

create or replace function public.staff_ledger_approval_json(p_business uuid, p_staff uuid, p_month date) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('month', date_trunc('month', p_month)::date,
           'locked', public.staff_ledger_locked(p_business, p_staff, p_month),
           'approved_at', m.approved_at, 'approved_by', m.approved_by,
           'reopened_at', m.reopened_at, 'reopened_by', m.reopened_by, 'reopen_reason', m.reopen_reason)
    from (select 1) one
    left join public.staff_ledger_months m
      on m.business_id = p_business and m.staff_id = p_staff and m.month = date_trunc('month', p_month)::date;
$$;
revoke execute on function public.staff_ledger_approval_json(uuid, uuid, date) from public, anon, authenticated;

-- ---- 7. the day ---------------------------------------------------------------------------------------------------------------
create or replace function public.staff_ledger_day_as(p_user uuid, p_business uuid, p_staff uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare who text := public.staff_ledger_role(p_user, p_business, p_staff); appts jsonb; lines jsonb; sname text;
begin
  if who is null or p_day is null then raise exception 'not allowed' using errcode = '42501'; end if;
  select s.name into sname from public.lead_staff s where s.id = p_staff;
  -- the staff's appointments that Israel day, every status (the screen greys the cancelled / no-show ones); a card punched by
  -- the appointment (an active deduction) is the "סדרה" mark
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'start_at', a.start_at, 'end_at', a.end_at, 'status', a.status, 'lead_id', a.lead_id,
           'client_name', coalesce(nullif(btrim(l.name), ''), a.name),
           'service_name', coalesce(nullif(btrim(a.service_name), ''), bs.name, ''),
           'card', (select jsonb_build_object('package_id', p.id, 'name', p.name)
                      from public.client_package_uses u join public.client_packages p on p.id = u.package_id
                     where u.appointment_id = a.id and u.business_id = p_business and u.returned_at is null
                     order by u.used_at desc limit 1))
           order by a.start_at, a.id), '[]'::jsonb) into appts
    from public.appointments a
    left join public.leads l on l.id = a.lead_id and l.business_id = a.business_id
    left join public.booking_services bs on bs.id = a.service_id
   where a.business_id = p_business and a.staff_id = p_staff
     and a.start_at >= (p_day::timestamp at time zone 'Asia/Jerusalem')
     and a.start_at <  ((p_day + 1)::timestamp at time zone 'Asia/Jerusalem');
  -- moved: the line's appointment is no longer this practitioner's on this day (moved / given to another / gone) — the screen
  -- shows such lines apart ("תורים שהוזזו")
  select coalesce(jsonb_agg(public.staff_ledger_line_json(x) || jsonb_build_object('moved',
           x.appointment_id is not null and not exists (
             select 1 from public.appointments a where a.id = x.appointment_id and a.business_id = p_business and a.staff_id = p_staff
                and a.start_at >= (p_day::timestamp at time zone 'Asia/Jerusalem')
                and a.start_at <  ((p_day + 1)::timestamp at time zone 'Asia/Jerusalem')))
           order by x.created_at, x.id), '[]'::jsonb) into lines
    from public.staff_ledger_lines x where x.business_id = p_business and x.staff_id = p_staff and x.day = p_day;
  return jsonb_build_object('staff_id', p_staff, 'staff_name', sname, 'date', p_day, 'role', who,
           'owner_label', (select g.owner_label from public.staff_ledger_settings g where g.business_id = p_business),
           'locked', public.staff_ledger_locked(p_business, p_staff, p_day),
           'day', public.staff_ledger_day_json(p_business, p_staff, p_day),
           'appointments', appts, 'lines', lines,
           'totals', public.staff_ledger_totals(p_business, p_staff, p_day, p_day));
end $$;
revoke execute on function public.staff_ledger_day_as(uuid, uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.staff_ledger_day_as(uuid, uuid, uuid, date) to service_role;

-- mark a day worked (the fee of the settings now) / un-mark it (a reason, optional) / mark it again; p_note — the day's note
-- (null = unchanged). The owner and the practitioner herself. Not a day after today (Israel).
create or replace function public.staff_ledger_day_set_as(p_user uuid, p_business uuid, p_staff uuid, p_day date, p_worked boolean,
  p_reason text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare who text := public.staff_ledger_role(p_user, p_business, p_staff); d public.staff_ledger_days; fee numeric(10,2);
  v_why text := nullif(btrim(coalesce(p_reason, '')), ''); v_note text := btrim(p_note);
begin
  if who is null or p_day is null or p_worked is null then raise exception 'not allowed' using errcode = '42501'; end if;
  if length(v_why) > 300 then raise exception 'ledger_reason: up to 300 characters' using errcode = '22023'; end if;
  if length(v_note) > 500 then raise exception 'ledger_note: up to 500 characters' using errcode = '22023'; end if;
  perform set_config('dp.ledger_actor', p_user::text, true), set_config('dp.ledger_reason', '', true);
  select g.day_fee into fee from public.staff_ledger_settings g where g.business_id = p_business;
  select * into d from public.staff_ledger_days x where x.business_id = p_business and x.staff_id = p_staff and x.day = p_day for update;
  if p_worked then
    if not found then
      if p_day > public.il_today() then raise exception 'ledger_day_future: not a day after today' using errcode = '22023'; end if;
      insert into public.staff_ledger_days (business_id, staff_id, day, day_fee, note, created_by, updated_by)
      values (p_business, p_staff, p_day, fee, coalesce(v_note, ''), p_user, p_user)
      on conflict (business_id, staff_id, day) do nothing;
    elsif d.cancelled_at is not null then
      if p_day > public.il_today() then raise exception 'ledger_day_future: not a day after today' using errcode = '22023'; end if;
      update public.staff_ledger_days set cancelled_at = null, cancelled_by = null, cancel_reason = null, day_fee = fee,
             note = coalesce(v_note, d.note), updated_by = p_user
       where id = d.id;
    elsif v_note is not null and v_note is distinct from d.note then
      update public.staff_ledger_days set note = v_note, updated_by = p_user where id = d.id;
    end if;
  elsif found and d.cancelled_at is null then
    update public.staff_ledger_days set cancelled_at = now(), cancelled_by = p_user, cancel_reason = v_why, updated_by = p_user
     where id = d.id;
  end if;
  return public.staff_ledger_day_json(p_business, p_staff, p_day);
end $$;
revoke execute on function public.staff_ledger_day_set_as(uuid, uuid, uuid, date, boolean, text, text) from public, anon, authenticated;
grant execute on function public.staff_ledger_day_set_as(uuid, uuid, uuid, date, boolean, text, text) to service_role;

-- the owner corrects a worked day's fee (the month open); the reason (optional) goes to the log
create or replace function public.staff_ledger_day_fee_as(p_user uuid, p_business uuid, p_staff uuid, p_day date, p_fee numeric,
  p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare d public.staff_ledger_days; why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if public.staff_ledger_role(p_user, p_business, p_staff) is distinct from 'owner' or p_day is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_fee is null or p_fee < 0 or p_fee > 100000 or p_fee <> round(p_fee, 2) then
    raise exception 'ledger_fee: 0 to 100000, to the agora' using errcode = '22023';
  end if;
  if length(why) > 300 then raise exception 'ledger_reason: up to 300 characters' using errcode = '22023'; end if;
  select * into d from public.staff_ledger_days x where x.business_id = p_business and x.staff_id = p_staff and x.day = p_day for update;
  if not found or d.cancelled_at is not null then
    raise exception 'ledger_day_not_worked: the day is not marked worked' using errcode = '22023';
  end if;
  if d.day_fee is distinct from p_fee then
    perform set_config('dp.ledger_actor', p_user::text, true), set_config('dp.ledger_reason', coalesce(why, ''), true);
    update public.staff_ledger_days set day_fee = p_fee, updated_by = p_user where id = d.id;
    perform set_config('dp.ledger_reason', '', true);
  end if;
  return public.staff_ledger_day_json(p_business, p_staff, p_day);
end $$;
revoke execute on function public.staff_ledger_day_fee_as(uuid, uuid, uuid, date, numeric, text) from public, anon, authenticated;
grant execute on function public.staff_ledger_day_fee_as(uuid, uuid, uuid, date, numeric, text) to service_role;

-- ---- 8. the lines -------------------------------------------------------------------------------------------------------------
-- p_id is fixed on the device: the same id again returns it (whatever else was sent), if it is this business's and staff's.
create or replace function public.staff_ledger_line_add_as(p_user uuid, p_business uuid, p_id uuid, p_staff uuid, p_day date,
  p_appointment uuid, p_lead uuid, p_client_name text, p_amount numeric, p_method text, p_note text,
  p_received_by text default 'staff') returns uuid
language plpgsql security definer set search_path = public as $$
declare got record; v_lead uuid := p_lead; v_alead uuid; v_aname text; cname text; lname text; v_note text := btrim(coalesce(p_note, ''));
begin
  if public.staff_ledger_role(p_user, p_business, p_staff) is null or p_day is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_id is null then raise exception 'ledger_id: the line''s id is fixed on the device' using errcode = '22023'; end if;
  select x.business_id, x.staff_id into got from public.staff_ledger_lines x where x.id = p_id;
  if found then
    if got.business_id = p_business and got.staff_id = p_staff then return p_id; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_day > public.il_today() then raise exception 'ledger_day_future: not a day after today' using errcode = '22023'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 1000000 or p_amount <> round(p_amount, 2) then
    raise exception 'ledger_amount: more than 0, up to 1,000,000, to the agora' using errcode = '22023';
  end if;
  if p_method is null or p_method not in ('cash', 'bit', 'paybox', 'credit', 'transfer') then
    raise exception 'ledger_method: cash, bit, paybox, credit or transfer' using errcode = '22023';
  end if;
  if length(v_note) > 300 then raise exception 'ledger_note: up to 300 characters' using errcode = '22023'; end if;
  -- who received it: the practitioner or the owner (either side, from either of them); null = the practitioner
  if coalesce(p_received_by, 'staff') not in ('staff', 'owner') then
    raise exception 'ledger_received_by: staff or owner' using errcode = '22023';
  end if;
  if p_appointment is not null then
    select x.lead_id, x.name into v_alead, v_aname from public.appointments x
     where x.id = p_appointment and x.business_id = p_business and x.staff_id = p_staff
       and (x.start_at at time zone 'Asia/Jerusalem')::date = p_day;
    if not found then
      raise exception 'ledger_appointment: an appointment of this practitioner on this day' using errcode = '22023';
    end if;
    if v_lead is null then v_lead := v_alead;
    elsif v_alead is not null and v_alead <> v_lead then
      raise exception 'ledger_lead: not the appointment''s client' using errcode = '22023';
    end if;
  end if;
  if v_lead is not null then
    select l.name into lname from public.leads l where l.id = v_lead and l.business_id = p_business;
    if not found then raise exception 'ledger_lead: a client of the business' using errcode = '22023'; end if;
  end if;
  cname := left(coalesce(nullif(btrim(lname), ''), nullif(btrim(coalesce(p_client_name, '')), ''), nullif(btrim(v_aname), '')), 120);
  if cname is null then raise exception 'ledger_client_name: the client''s name (up to 120 characters)' using errcode = '22023'; end if;
  if v_lead is null and p_appointment is null and length(btrim(p_client_name)) > 120 then
    raise exception 'ledger_client_name: the client''s name (up to 120 characters)' using errcode = '22023';
  end if;
  perform set_config('dp.ledger_actor', p_user::text, true);
  insert into public.staff_ledger_lines (id, business_id, staff_id, day, appointment_id, lead_id, client_name, amount, method, note,
                                         received_by, created_by)
  values (p_id, p_business, p_staff, p_day, p_appointment, v_lead, btrim(cname), p_amount, p_method, v_note,
          coalesce(p_received_by, 'staff'), p_user)
  on conflict (id) do nothing;
  -- a retry that raced this one: the line must be this business's and staff's
  if not exists (select 1 from public.staff_ledger_lines x where x.id = p_id and x.business_id = p_business and x.staff_id = p_staff) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return p_id;
end $$;
revoke execute on function public.staff_ledger_line_add_as(uuid, uuid, uuid, uuid, date, uuid, uuid, text, numeric, text, text, text) from public, anon, authenticated;
grant execute on function public.staff_ledger_line_add_as(uuid, uuid, uuid, uuid, date, uuid, uuid, text, numeric, text, text, text) to service_role;

-- cancel a line (once; again = nothing). The reason is optional. A locked month refuses it (the trigger).
create or replace function public.staff_ledger_line_cancel_as(p_user uuid, p_business uuid, p_id uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare x public.staff_ledger_lines; why text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  select * into x from public.staff_ledger_lines l where l.id = p_id and l.business_id = p_business for update;
  if not found or public.staff_ledger_role(p_user, p_business, x.staff_id) is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if length(why) > 300 then raise exception 'ledger_reason: up to 300 characters' using errcode = '22023'; end if;
  if x.cancelled_at is not null then return; end if;
  perform set_config('dp.ledger_actor', p_user::text, true);
  update public.staff_ledger_lines set cancelled_at = now(), cancelled_by = p_user, cancel_reason = why where id = p_id;
end $$;
revoke execute on function public.staff_ledger_line_cancel_as(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.staff_ledger_line_cancel_as(uuid, uuid, uuid, text) to service_role;

-- ---- 9. the month -------------------------------------------------------------------------------------------------------------
-- p_month: any day of the month
create or replace function public.staff_ledger_month_as(p_user uuid, p_business uuid, p_staff uuid, p_month date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare who text := public.staff_ledger_role(p_user, p_business, p_staff); m0 date; m1 date; days jsonb; dcount int; dsum numeric(12,2);
  lines jsonb; punches jsonb; sname text;
begin
  if who is null or p_month is null then raise exception 'not allowed' using errcode = '42501'; end if;
  m0 := date_trunc('month', p_month)::date;
  m1 := (m0 + interval '1 month')::date - 1;
  select s.name into sname from public.lead_staff s where s.id = p_staff;
  select coalesce(jsonb_agg(jsonb_build_object('date', d.day, 'day_fee', d.day_fee, 'note', d.note) order by d.day), '[]'::jsonb),
         count(*)::int, coalesce(sum(d.day_fee), 0)::numeric(12,2)
    into days, dcount, dsum
    from public.staff_ledger_days d
   where d.business_id = p_business and d.staff_id = p_staff and d.day between m0 and m1 and d.cancelled_at is null;
  select coalesce(jsonb_agg(public.staff_ledger_line_json(x) order by x.day, x.created_at, x.id), '[]'::jsonb) into lines
    from public.staff_ledger_lines x where x.business_id = p_business and x.staff_id = p_staff and x.day between m0 and m1;
  -- the month's punches of this practitioner's appointments (active deductions only) — the base of the manual reckoning
  select coalesce(jsonb_agg(jsonb_build_object(
           'date', (a.start_at at time zone 'Asia/Jerusalem')::date, 'appointment_id', a.id, 'start_at', a.start_at,
           'lead_id', a.lead_id, 'client_name', coalesce(nullif(btrim(l.name), ''), a.name),
           'service_name', coalesce(nullif(btrim(a.service_name), ''), bs.name, ''),
           'package_id', p.id, 'card_name', p.name)
           order by a.start_at, a.id), '[]'::jsonb) into punches
    from public.client_package_uses u
    join public.appointments a on a.id = u.appointment_id and a.business_id = p_business and a.staff_id = p_staff
    join public.client_packages p on p.id = u.package_id
    left join public.leads l on l.id = a.lead_id and l.business_id = a.business_id
    left join public.booking_services bs on bs.id = a.service_id
   where u.business_id = p_business and u.returned_at is null and u.appointment_id is not null
     and a.start_at >= (m0::timestamp at time zone 'Asia/Jerusalem')
     and a.start_at <  ((m1 + 1)::timestamp at time zone 'Asia/Jerusalem');
  return jsonb_build_object('staff_id', p_staff, 'staff_name', sname, 'month', m0, 'role', who,
           'owner_label', (select g.owner_label from public.staff_ledger_settings g where g.business_id = p_business),
           'days', days, 'days_count', dcount, 'day_fees_total', dsum,
           'totals', public.staff_ledger_totals(p_business, p_staff, m0, m1),
           'lines', lines, 'punches', punches,
           'approval', public.staff_ledger_approval_json(p_business, p_staff, m0));
end $$;
revoke execute on function public.staff_ledger_month_as(uuid, uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.staff_ledger_month_as(uuid, uuid, uuid, date) to service_role;

-- the owner approves a month (not a month after this one): it is locked. Approving a locked month again changes nothing.
create or replace function public.staff_ledger_month_approve_as(p_user uuid, p_business uuid, p_staff uuid, p_month date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m0 date;
begin
  if public.staff_ledger_role(p_user, p_business, p_staff) is distinct from 'owner' or p_month is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  m0 := date_trunc('month', p_month)::date;
  if m0 > date_trunc('month', public.il_today())::date then
    raise exception 'ledger_month_future: not a month after this one' using errcode = '22023';
  end if;
  perform set_config('dp.ledger_actor', p_user::text, true);
  -- wait for the writes of the month in flight; new ones wait for this approval
  perform public.staff_ledger_month_gate(p_business, p_staff, m0, true);
  if not public.staff_ledger_locked(p_business, p_staff, m0) then
    insert into public.staff_ledger_months as m (business_id, staff_id, month, approved_at, approved_by)
    values (p_business, p_staff, m0, clock_timestamp(), p_user)
    on conflict (business_id, staff_id, month) do update set approved_at = clock_timestamp(), approved_by = excluded.approved_by
      where m.approved_at is null or (m.reopened_at is not null and m.reopened_at >= m.approved_at);
  end if;
  return public.staff_ledger_approval_json(p_business, p_staff, m0);
end $$;
revoke execute on function public.staff_ledger_month_approve_as(uuid, uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.staff_ledger_month_approve_as(uuid, uuid, uuid, date) to service_role;

-- the owner reopens an approved month, with a reason (required)
create or replace function public.staff_ledger_month_reopen_as(p_user uuid, p_business uuid, p_staff uuid, p_month date, p_reason text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare m0 date; why text := btrim(coalesce(p_reason, ''));
begin
  if public.staff_ledger_role(p_user, p_business, p_staff) is distinct from 'owner' or p_month is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if length(why) < 2 or length(why) > 300 then
    raise exception 'ledger_reason: a reason is required (2–300 characters)' using errcode = '22023';
  end if;
  m0 := date_trunc('month', p_month)::date;
  if not public.staff_ledger_locked(p_business, p_staff, m0) then
    raise exception 'ledger_not_approved: the month is not approved' using errcode = '22023';
  end if;
  perform set_config('dp.ledger_actor', p_user::text, true);
  update public.staff_ledger_months set reopened_at = clock_timestamp(), reopened_by = p_user, reopen_reason = why
   where business_id = p_business and staff_id = p_staff and month = m0;
  return public.staff_ledger_approval_json(p_business, p_staff, m0);
end $$;
revoke execute on function public.staff_ledger_month_reopen_as(uuid, uuid, uuid, date, text) from public, anon, authenticated;
grant execute on function public.staff_ledger_month_reopen_as(uuid, uuid, uuid, date, text) to service_role;

-- ---- 10. the settings: the owner sets the fee and the practitioners (never enabled — the super admin's) ------------------------
-- null = unchanged. staff_ids: the whole list (only active practitioners of the business may be added).
create or replace function public.staff_ledger_settings_as(p_user uuid, p_business uuid, p_day_fee numeric default null,
  p_staff_ids uuid[] default null, p_owner_label text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare g public.staff_ledger_settings; v_label text := btrim(p_owner_label);
begin
  if not public.staff_ledger_owner(p_user, p_business) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_day_fee is not null and (p_day_fee < 0 or p_day_fee > 100000 or p_day_fee <> round(p_day_fee, 2)) then
    raise exception 'ledger_fee: 0 to 100000, to the agora' using errcode = '22023';
  end if;
  if p_staff_ids is not null and (cardinality(p_staff_ids) > 50 or array_position(p_staff_ids, null) is not null) then
    raise exception 'ledger_staff: up to 50 practitioners' using errcode = '22023';
  end if;
  if p_owner_label is not null and (length(v_label) < 1 or length(v_label) > 40) then
    raise exception 'ledger_owner_label: 1 to 40 characters' using errcode = '22023';
  end if;
  perform set_config('dp.ledger_actor', p_user::text, true);
  select * into g from public.staff_ledger_settings where business_id = p_business for update;
  if (p_day_fee is not null and p_day_fee is distinct from g.day_fee)
     or (p_staff_ids is not null and array(select distinct x from unnest(p_staff_ids) x order by x) is distinct from g.staff_ids)
     or (v_label is not null and v_label is distinct from g.owner_label) then
    update public.staff_ledger_settings set day_fee = coalesce(p_day_fee, day_fee), staff_ids = coalesce(p_staff_ids, staff_ids),
           owner_label = coalesce(v_label, owner_label)
     where business_id = p_business returning * into g;
  end if;
  return jsonb_build_object('enabled', g.enabled, 'day_fee', g.day_fee, 'owner_label', g.owner_label, 'updated_by', g.updated_by, 'updated_at', g.updated_at,
           'staff_ids', to_jsonb(g.staff_ids),
           'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'active', s.active,
                                                                  'practitioner', s.practitioner, 'in_ledger', s.id = any (g.staff_ids))
                                               order by s.name, s.id), '[]'::jsonb)
                       from public.lead_staff s
                      where s.business_id = p_business and ((s.active and s.practitioner) or s.id = any (g.staff_ids))));
end $$;
revoke execute on function public.staff_ledger_settings_as(uuid, uuid, numeric, uuid[], text) from public, anon, authenticated;
grant execute on function public.staff_ledger_settings_as(uuid, uuid, numeric, uuid[], text) to service_role;

-- ---- 10b. the appointments' history: nothing for a client's removal ---------------------------------------------------------
-- Replaces 5700's appointment_log() (20261018005700_appointment_staff.sql — the same body, one check added at the top): the
-- update staff_ledger_client_scrub_as makes (dp.client_scrub on; the name becomes 'לקוח/ה שנמחק/ה'; times, practitioner,
-- status, service, client card, location and note unchanged) writes no history row — otherwise 'edited' would copy the old name
-- and phone into appointment_events. Every other insert / update logs exactly as before. Running 5700 again brings the old one
-- back — then run this one again.
create or replace function public.appointment_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  who constant uuid := auth.uid();
  who_name text := '';
  fields constant text[] := array['name', 'phone', 'email', 'note', 'service_id', 'service_name', 'lead_id', 'location_id'];
  o jsonb; n jsonb; b jsonb := '{}'::jsonb; a jsonb := '{}'::jsonb; f text;
begin
  if tg_op = 'UPDATE' and coalesce(current_setting('dp.client_scrub', true), '') = 'on' and new.name = 'לקוח/ה שנמחק/ה'
     and (new.start_at, new.end_at, new.staff_id, new.status, new.service_id, new.service_name, new.lead_id, new.location_id, new.note)
         is not distinct from (old.start_at, old.end_at, old.staff_id, old.status, old.service_id, old.service_name, old.lead_id, old.location_id, old.note) then
    return null;
  end if;
  if who is not null then
    who_name := coalesce(
      (select s.name from public.lead_staff s where s.business_id = new.business_id and s.member_user_id = who and s.active
        order by s.created_at limit 1),
      (select nullif(btrim(p.full_name), '') from public.profiles p where p.id = who),
      (select nullif(btrim(p.email), '') from public.profiles p where p.id = who),
      '');
  end if;
  if tg_op = 'INSERT' then
    insert into public.appointment_events (business_id, appointment_id, actor, actor_name, kind, after)
    values (new.business_id, new.id, who, who_name, 'created', jsonb_build_object(
      'start', new.start_at, 'end', new.end_at, 'status', new.status, 'source', new.source,
      'staff_id', new.staff_id, 'staff', (select s.name from public.lead_staff s where s.id = new.staff_id)));
    return null;
  end if;
  if new.start_at is distinct from old.start_at or new.end_at is distinct from old.end_at then
    insert into public.appointment_events (business_id, appointment_id, actor, actor_name, kind, before, after)
    values (new.business_id, new.id, who, who_name, 'moved',
      jsonb_build_object('start', old.start_at, 'end', old.end_at), jsonb_build_object('start', new.start_at, 'end', new.end_at));
  end if;
  if new.staff_id is distinct from old.staff_id then
    insert into public.appointment_events (business_id, appointment_id, actor, actor_name, kind, before, after)
    values (new.business_id, new.id, who, who_name, 'staff',
      jsonb_build_object('staff_id', old.staff_id, 'staff', (select s.name from public.lead_staff s where s.id = old.staff_id)),
      jsonb_build_object('staff_id', new.staff_id, 'staff', (select s.name from public.lead_staff s where s.id = new.staff_id)));
  end if;
  if new.status is distinct from old.status then
    insert into public.appointment_events (business_id, appointment_id, actor, actor_name, kind, before, after)
    values (new.business_id, new.id, who, who_name, 'status', jsonb_build_object('status', old.status), jsonb_build_object('status', new.status));
  end if;
  o := to_jsonb(old); n := to_jsonb(new);
  foreach f in array fields loop
    if (o -> f) is distinct from (n -> f) then
      b := b || jsonb_build_object(f, o -> f);
      a := a || jsonb_build_object(f, n -> f);
    end if;
  end loop;
  if a <> '{}'::jsonb then
    insert into public.appointment_events (business_id, appointment_id, actor, actor_name, kind, before, after)
    values (new.business_id, new.id, who, who_name, 'edited', b, a);
  end if;
  return null;
end $$;
revoke execute on function public.appointment_log() from public, anon, authenticated;

-- ---- 11. the owner removes a client "from everyone" ------------------------------------------------------------------------
-- Run BEFORE the client card is removed (appointments.lead_id goes null with it, and its appointments could not be found).
-- Only the business's owner (role owner, access full) — whether or not the ledger is on. In that business:
--   * the ledger's lines of the client card, and the lines on its appointments: name 'לקוח/ה שנמחק/ה', no client card — the
--     amounts, methods, receivers, days, appointments and cancellations stay; approved months too (the one change a lock
--     allows, dp.ledger_scrub);
--   * the client card's appointments: name 'לקוח/ה שנמחק/ה', phone '' and email '' — the times, practitioner, status, service,
--     location and everything else stay; their history (appointment_events) gets no new row (dp.client_scrub — the old name
--     is never copied into it), and its earlier rows lose the client's details: the keys name / phone / email inside
--     before / after become 'לקוח/ה שנמחק/ה' / '' (nothing else in them changes; appointment_events has no trigger).
-- Logged once in staff_ledger_events: entity 'line', action 'client_scrub', {line_ids, appointment_ids, lines, appointments,
-- events} — ids and counts only, never a name. Returns the number of lines + appointments changed (the history rows are
-- counted in the log only). Again → 0.
-- The client-file purge (the card stays) uses staff_ledger_client_scrub_lines_as below — the ledger's lines only.
-- Without it, a removed client's lines keep the name (the history stays with the staff).
-- a history row's before / after without the client: name → 'לקוח/ה שנמחק/ה', phone / email → '' (only keys already there)
create or replace function public.staff_ledger_scrub_json(j jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select case when j is null or jsonb_typeof(j) <> 'object' then j
              else j || case when j ? 'name' then jsonb_build_object('name', 'לקוח/ה שנמחק/ה') else '{}'::jsonb end
                     || case when j ? 'phone' then jsonb_build_object('phone', '') else '{}'::jsonb end
                     || case when j ? 'email' then jsonb_build_object('email', '') else '{}'::jsonb end end;
$$;
revoke execute on function public.staff_ledger_scrub_json(jsonb) from public, anon, authenticated;

create or replace function public.staff_ledger_client_scrub_as(p_user uuid, p_business uuid, p_lead uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare appts uuid[]; ids uuid[]; changed uuid[]; n_events int;
begin
  if p_user is null or p_business is null or p_lead is null
     or not exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user
                       and m.role = 'owner' and m.access = 'full') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select coalesce(array_agg(a.id order by a.id), '{}') into appts
    from public.appointments a where a.business_id = p_business and a.lead_id = p_lead;
  perform set_config('dp.ledger_actor', p_user::text, true), set_config('dp.ledger_scrub', 'on', true),
          set_config('dp.client_scrub', 'on', true);
  with x as (
    update public.staff_ledger_lines l set client_name = 'לקוח/ה שנמחק/ה', lead_id = null
     where l.business_id = p_business and (l.lead_id = p_lead or l.appointment_id = any (appts))
       and (l.client_name <> 'לקוח/ה שנמחק/ה' or l.lead_id is not null)
    returning l.id)
  select coalesce(array_agg(id order by id), '{}') into ids from x;
  with y as (
    update public.appointments a set name = 'לקוח/ה שנמחק/ה', phone = '', email = ''
     where a.id = any (appts) and a.business_id = p_business
       and (a.name <> 'לקוח/ה שנמחק/ה' or a.phone <> '' or a.email <> '')
    returning a.id)
  select coalesce(array_agg(id order by id), '{}') into changed from y;
  -- the history's earlier rows: only the client's keys, only where they still hold something else
  with z as (
    update public.appointment_events e
       set before = public.staff_ledger_scrub_json(e.before), after = public.staff_ledger_scrub_json(e.after)
     where e.appointment_id = any (appts) and e.business_id = p_business
       and (public.staff_ledger_scrub_json(e.before) is distinct from e.before
            or public.staff_ledger_scrub_json(e.after) is distinct from e.after)
    returning e.id)
  select count(*) into n_events from z;
  perform set_config('dp.ledger_scrub', '', true), set_config('dp.client_scrub', '', true);
  if cardinality(ids) + cardinality(changed) + n_events > 0 then
    insert into public.staff_ledger_events (business_id, entity, action, actor, details)
    values (p_business, 'line', 'client_scrub', p_user,
            jsonb_build_object('line_ids', to_jsonb(ids), 'appointment_ids', to_jsonb(changed),
                               'lines', cardinality(ids), 'appointments', cardinality(changed), 'events', n_events));
  end if;
  return cardinality(ids) + cardinality(changed);
end $$;
revoke execute on function public.staff_ledger_client_scrub_as(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.staff_ledger_client_scrub_as(uuid, uuid, uuid) to service_role;

-- The client-file purge (the card and its appointments stay): only the ledger's lines lose the client — those of the card and
-- those on its appointments, as above; never an appointment or its history. Owner only. Logged once, ids only:
-- entity 'line', action 'client_scrub', {line_ids, lines, scope: 'lines'}. Returns the lines changed. Again → 0.
create or replace function public.staff_ledger_client_scrub_lines_as(p_user uuid, p_business uuid, p_lead uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare appts uuid[]; ids uuid[];
begin
  if p_user is null or p_business is null or p_lead is null
     or not exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user
                       and m.role = 'owner' and m.access = 'full') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select coalesce(array_agg(a.id order by a.id), '{}') into appts
    from public.appointments a where a.business_id = p_business and a.lead_id = p_lead;
  perform set_config('dp.ledger_actor', p_user::text, true), set_config('dp.ledger_scrub', 'on', true);
  with x as (
    update public.staff_ledger_lines l set client_name = 'לקוח/ה שנמחק/ה', lead_id = null
     where l.business_id = p_business and (l.lead_id = p_lead or l.appointment_id = any (appts))
       and (l.client_name <> 'לקוח/ה שנמחק/ה' or l.lead_id is not null)
    returning l.id)
  select coalesce(array_agg(id order by id), '{}') into ids from x;
  perform set_config('dp.ledger_scrub', '', true);
  if cardinality(ids) > 0 then
    insert into public.staff_ledger_events (business_id, entity, action, actor, details)
    values (p_business, 'line', 'client_scrub', p_user,
            jsonb_build_object('line_ids', to_jsonb(ids), 'lines', cardinality(ids), 'scope', 'lines'));
  end if;
  return cardinality(ids);
end $$;
revoke execute on function public.staff_ledger_client_scrub_lines_as(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.staff_ledger_client_scrub_lines_as(uuid, uuid, uuid) to service_role;

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor, only to undo it — in words; use Postgres's statements for removing objects):
--   1. remove the eight triggers (b_staff_ledger_*_guard on the five tables, z_staff_ledger_*_log on four), then the functions
--      staff_ledger_client_scrub_lines_as, staff_ledger_client_scrub_as, staff_ledger_scrub_json, staff_ledger_settings_as, _month_reopen_as, _month_approve_as, _month_as, _line_cancel_as, _line_add_as, _day_fee_as,
--      _day_set_as, _day_as, _approval_json, _totals, _day_json, _line_json, _me_as, _role, _owner, _log, _events_guard,
--      _months_guard, _lines_guard, _days_guard, _settings_guard, _month_gate, _locked, _actor.
--   1b. appointment_log(): run 5700's create or replace function public.appointment_log() again (the history as before).
--   2. the five tables staff_ledger_events, _months, _lines, _days, _settings — export them first: they are the only copy of
--      the practitioners' records. The index appointments_staff_start_idx may stay (it harms nothing).
-- ============================================================================================================================
