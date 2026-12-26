-- ============================================================================================================================
-- Migration 20261226009300 — punch cards ("כרטיסיות"): a series sold elsewhere, recorded in Dream, punched automatically when
-- an appointment of a covered service ends; and the clinic's tracking row of each treatment ("מעקב טיפולים – הסרת שיער").
-- Prepared only: NOT applied to the live database (needs the owner's approval). Tested on a local Postgres 16:
-- tests/sql/package-cards.check.sql (rows of two businesses in place before it, the file run twice).
--
-- The owner's decisions (26.12.2026, first user SaGabot): a series is paid elsewhere (often in advance); Dream only RECORDS it
-- as a card — no document, no money — and takes a punch off by itself when the appointment is over. Cancelled / no-show /
-- moved to later / another service: the punch goes back by itself. The card's people: the owner, the full members who write,
-- and the calendar members ('calendar', and 'agenda' only for a client of the calendar or one she opened herself).
--
-- What:
--   1. client_packages (4200) + kind text not null default 'sale' ('sale' | 'record'): a 'record' card never has a document
--      (refused when its "package:<id>" document is issued or linked), its price may be 0. Every existing package stays 'sale'.
--      + booking_service_ids uuid[] not null default '{}': the booking services (of the same business) whose appointments
--      punch the card — a 'record' card's only (a sale package has none: client_packages_services_record_check,
--      package_services_sale) — set at creation, changeable while the card is active (not a money term); frozen once cancelled.
--      Only the ids ADDED are checked against the business's services (one removed later may stay, or be taken off).
--      + services_added jsonb not null default '{}': when each service was put on the card ({"<service id>": "<time>"}) —
--      set by the trigger only: an id kept keeps its time, an id added gets now(), an id taken off goes. The punch takes an
--      appointment only when ITS service was on the card before the appointment ended (no punching backwards, and adding
--      a service never stops one already on the card).
--      + services_set_at timestamptz (null for packages of before): the last change of the services (for the screens / audit).
--      + client_treatment_id uuid (null): the client_treatments row the card's automatic sessions hang on (title = the card's
--      name, its treatment type). Set only by the automatic punch (dp.package_punch), on the first punch. Not a foreign key on
--      purpose: client_file_purge (4100) removes a client's treatments, and a key would stop it — a missing row is made again.
--      Trigger c_client_packages_cards (after 4200's b_client_packages_check) checks the three; the kind never changes.
--   2. client_sessions (4100) + appointment_id uuid (null): the appointment that punched it (only the automatic punch sets it;
--      never changed). + appointment_release text (null): why the system gave the punch back ('cancelled', 'no_show', 'moved',
--      'service', 'client') — set only by the give-back trigger, in the cancelling update. A session cancelled by hand has none,
--      and its appointment is never punched again (a person decided). Unique: one active session per appointment
--      (client_sessions_appointment_uq). Not a foreign key, for the same reason as above (and an appointment may be removed).
--      Trigger b_client_sessions_appointment guards the two columns.
--      client_package_uses (4200) + the same two columns (appointment_id set by the punch, appointment_release by the
--      give-back; trigger c_client_package_uses_appointment; unique: one active deduction per appointment). The deduction
--      outlives a purged client file (its session_id goes null), so "already punched" never forgets an appointment.
--   3. client_session_edits (new, server only: RLS on, no policy, no browser privilege): who changed a session's tracking
--      details and when, which fields, and the values before (prev_params / prev_notes — never to a browser). A purged client
--      file: client_session_edits_scrub() (service_role; the purge route right after the purge, and the punch once a day) empties
--      the values before of every edit whose session is gone — who / when / which fields stay. client_file_signature_paths(
--      user, business, lead) (owner, service_role): the tracking rows' signatures, for the purge route to remove the files.
--   4. package_cards_allowed_for(user, business, lead) — the rule of the cards (record, services, counts): a member of the
--      active business, not a viewer, with access 'full' or 'calendar', or 'agenda' for a client with an appointment in the
--      business or one she opened herself (6600's leads rule). Never a cashier, never another business, never a non-member.
--   5. functions (security definer, search_path = public). A price is kept only from a member with access 'full' (who sees the
--      money); anyone else's is stored as 0. The server's (service_role only, 9100's pattern — p_user from the
--      session, p_business from workBusiness; the member is the actor of the audit log):
--        client_package_record_as(user, business, id, lead, name, sessions, service_ids, valid_until, notes, price)  → uuid
--        client_package_set_services_as(user, business, package, service_ids)                                    → uuid[]
--        client_package_cards_as(user, business, lead)                         → the cards — never price, document or payments
--        client_package_sessions_as(user, business, package)                   → the card's sessions (the tracking table)
--        client_session_details_as(user, business, session, params, notes)     → jsonb (the saved params)
--      The two of the client file's health data (sessions, details) follow 9100: the client file's people only
--      (client_file_log_lead — the opening is logged first; client_file_writer_for), and only for the server.
--      The browser's (authenticated), for the three without health data: client_package_record(...),
--      client_package_set_services(package, service_ids), client_package_cards(lead) — the same with auth.uid() and the
--      business worked in now.
--      client_session_params_clean(params, business, lead) — the tracking row's whitelist: areas (text ≤ 200), fluence (number
--      0–1000, ≤ 2 decimals, J/cm²), energy (number 0–100000, ≤ 3 decimals, kJ), hz (number 0–100, ≤ 2 decimals), signature
--      (a path in client-files: <business>/<lead>/…, ≤ 300). Unknown key = refused; null / '' = not kept.
--   6. package_auto_punch() → int (service_role / the database owner only; pg_cron every 5 minutes —
--      supabase/cron-package-punch.sql, not here). Appointments booked / confirmed / done, with a client and a service, ended
--      10 minutes ago or more and less than 14 days ago, not punched (an active deduction or session of it, or one given back
--      by hand), and only when a card can punch it now (the same conditions in the selection of 500 as in the pick): the
--      client's oldest active recorded card of the business that covers the service, that service on it before the appointment
--      ended (services_added), not expired on the appointment's Israel date, with a treatment left → a
--      session (at = the appointment's start) and its deduction, in one go (4200's checks: client_package_uses_check). One run
--      at a time (an advisory lock); the appointment is locked (for share) so a cancel waits for the punch, and then gives it back.
--   7. z_appointment_package_giveback (AFTER UPDATE of status, start_at, service_id, lead_id on appointments; security definer,
--      whoever changes the appointment — the owner, a calendar member, the booking page): the appointment's active session is
--      cancelled — "התור בוטל" / "לא הגיע/ה" / "הלקוח/ה בתור שונה" / "השירות שונה" / "התור הוזז" (moved to after now) — and
--      4200's client_sessions_cancelled gives the punch back; a deduction whose session is gone (purged) is returned directly,
--      with the same reason. A moved appointment is punched again after it ends. A time corrected inside the past: no
--      give-back — the active session's time follows the appointment.
--      appointment_card_as(user, business, appointment) / appointment_card(appointment): the card that punched an appointment
--      (the appointment sheet) — no money, no health data; the cards' rule on the appointment's client.
--   8. client_package_status (4200's view): the same columns, and kind, booking_service_ids, client_treatment_id at the end
--      (the money screens leave 'record' out of the unpaid warnings by kind).
--
-- Replaces one function and one view of 20261010004200_client_packages.sql (compare md5 on the live database first):
--   client_packages_audit()   — the same, and 'kind' / 'services' in package.sold, and a package.services line
--   view client_package_status — 3 columns added at the end (create or replace view keeps every existing column as it is)
-- Running 4200 again after this one brings both old versions back (then run this one again).
-- Runs after 4100, 4200, 5700, 6600 and 9100 — it stops at the top, changing nothing, without them.
-- Additions only, idempotent: four nullable / defaulted columns on client_packages, two nullable on client_sessions and on
-- client_package_uses, one
-- table, indexes, triggers, functions. No row is changed (the new columns take their default). No statement removes a row or
-- an object; the rollback notes at the end are in words only (the Supabase MCP can apply the file).
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first --------------------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.client_packages') is null or to_regclass('public.client_package_uses') is null
     or to_regclass('public.client_sessions') is null or to_regclass('public.client_treatments') is null
     or to_regclass('public.appointments') is null or to_regclass('public.booking_services') is null
     or to_regprocedure('public.client_packages_audit()') is null or to_regprocedure('public.client_sessions_cancelled()') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.client_sessions') and attname = 'cancelled_at' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.appointments') and attname = 'staff_id' and attnum > 0)
     or to_regprocedure('public.calendar_lead(uuid)') is null or to_regprocedure('public.agenda_member()') is null
     or to_regprocedure('public.client_file_log_lead(uuid, uuid, uuid)') is null
     or to_regprocedure('public.client_file_writer_for(uuid, uuid, uuid)') is null then
    raise exception '9300: run migrations 20261009004100, 20261010004200, 20261018005700, 20261105006600 and 20261224009100 first; nothing changed';
  end if;
end $$;

-- ---- 1. client_packages: the kind, the services, the card's treatment -------------------------------------------------------
alter table public.client_packages add column if not exists kind                text   not null default 'sale';
alter table public.client_packages add column if not exists booking_service_ids uuid[] not null default '{}';
alter table public.client_packages add column if not exists client_treatment_id uuid;
alter table public.client_packages add column if not exists services_set_at     timestamptz;
alter table public.client_packages add column if not exists services_added      jsonb not null default '{}';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'client_packages_services_added_check' and conrelid = 'public.client_packages'::regclass) then
    alter table public.client_packages add constraint client_packages_services_added_check check (jsonb_typeof(services_added) = 'object');
  end if;
end $$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'client_packages_kind_check' and conrelid = 'public.client_packages'::regclass) then
    alter table public.client_packages add constraint client_packages_kind_check check (kind in ('sale', 'record'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_packages_services_check' and conrelid = 'public.client_packages'::regclass) then
    alter table public.client_packages add constraint client_packages_services_check
      check (cardinality(booking_service_ids) <= 50 and array_position(booking_service_ids, null) is null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_packages_record_check' and conrelid = 'public.client_packages'::regclass) then
    alter table public.client_packages add constraint client_packages_record_check check (kind <> 'record' or document_id is null);
  end if;
  -- services only on a recorded card: a sale package stays exactly as before
  if not exists (select 1 from pg_constraint where conname = 'client_packages_services_record_check' and conrelid = 'public.client_packages'::regclass) then
    alter table public.client_packages add constraint client_packages_services_record_check
      check (kind = 'record' or booking_service_ids = '{}');
  end if;
end $$;
create index if not exists client_packages_cards_idx on public.client_packages (business_id, lead_id, sold_on)
  where status = 'active' and booking_service_ids <> '{}';

-- ---- 2. client_sessions: the appointment that punched it ----------------------------------------------------------------------
alter table public.client_sessions add column if not exists appointment_id      uuid;
alter table public.client_sessions add column if not exists appointment_release text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'client_sessions_appointment_check' and conrelid = 'public.client_sessions'::regclass) then
    alter table public.client_sessions add constraint client_sessions_appointment_check
      check (appointment_release is null
             or (appointment_release in ('cancelled', 'no_show', 'moved', 'service', 'client')
                 and appointment_id is not null and cancelled_at is not null));
  end if;
end $$;
create unique index if not exists client_sessions_appointment_uq on public.client_sessions (appointment_id)
  where cancelled_at is null and appointment_id is not null;
create index if not exists client_sessions_appointment_idx on public.client_sessions (appointment_id) where appointment_id is not null;
-- the deduction too knows its appointment: it outlives a purged client file (its session_id goes null, 4200), so "already
-- punched" never forgets. Set only by the automatic punch; appointment_release — only by the give-back (as on the session).
alter table public.client_package_uses add column if not exists appointment_id      uuid;
alter table public.client_package_uses add column if not exists appointment_release text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'client_package_uses_appointment_check' and conrelid = 'public.client_package_uses'::regclass) then
    alter table public.client_package_uses add constraint client_package_uses_appointment_check
      check (appointment_release is null
             or (appointment_release in ('cancelled', 'no_show', 'moved', 'service', 'client')
                 and appointment_id is not null and returned_at is not null));
  end if;
end $$;
create unique index if not exists client_package_uses_appointment_uq on public.client_package_uses (appointment_id)
  where returned_at is null and appointment_id is not null;
create index if not exists client_package_uses_appointment_idx on public.client_package_uses (appointment_id) where appointment_id is not null;
-- the punch looks for ended appointments with a client and a service
create index if not exists appointments_punch_idx on public.appointments (end_at)
  where lead_id is not null and service_id is not null and status in ('booked', 'confirmed', 'done');

-- ---- 3. who changed a session's tracking details, and the values before (server only) ---------------------------------------
-- prev_params / prev_notes: the row as it was before the change (medical: never to a browser). A purged client file takes the
-- session away; client_session_edits_scrub() then empties prev_* of its edits (no foreign key on purpose — a key would stop the
-- purge, and its removing action cannot be written here). who / when / which fields stay, as client_file_views.
create table if not exists public.client_session_edits (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid not null,
  lead_id     uuid not null,
  session_id  uuid not null,
  user_id     uuid,
  at          timestamptz not null default clock_timestamp(),
  fields      text[] not null default '{}',
  prev_params jsonb,
  prev_notes  text,
  scrubbed_at timestamptz
);
alter table public.client_session_edits add column if not exists prev_params jsonb;
alter table public.client_session_edits add column if not exists prev_notes  text;
alter table public.client_session_edits add column if not exists scrubbed_at timestamptz;
create index if not exists client_session_edits_session_idx on public.client_session_edits (session_id, at desc);
create index if not exists client_session_edits_open_idx on public.client_session_edits (session_id) where scrubbed_at is null;
create index if not exists client_session_edits_business_idx on public.client_session_edits (business_id, lead_id, at desc);
alter table public.client_session_edits enable row level security;
revoke all on public.client_session_edits from public, anon, authenticated, service_role;
grant select on public.client_session_edits to service_role;

-- ---- 1 (cont.). a card: its kind, services and treatment ------------------------------------------------------------------------
-- "c_": after 4200's b_client_packages_check (the document is known); a_gate_caller has already kept a browser in its own
-- business. Security definer: it reads the business's services and client treatments (no browser privilege on the latter).
create or replace function public.client_packages_cards_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int; punch constant boolean := coalesce(current_setting('dp.package_punch', true), '') = 'on';
begin
  if tg_op = 'UPDATE' and new.kind is distinct from old.kind then
    raise exception 'a package keeps its kind' using errcode = '23514';
  end if;
  if new.kind = 'record' and new.document_id is not null then
    raise exception 'package_record_document: a recorded card has no document' using errcode = '23514';
  end if;
  -- the card's treatment: only the automatic punch sets it — once, or again when the one before is gone (a purged client file)
  if new.client_treatment_id is distinct from (case when tg_op = 'UPDATE' then old.client_treatment_id end) then
    if not punch or new.client_treatment_id is null
       or (tg_op = 'UPDATE' and old.client_treatment_id is not null
           and exists (select 1 from public.client_treatments t where t.id = old.client_treatment_id))
       or not exists (select 1 from public.client_treatments t
                       where t.id = new.client_treatment_id and t.business_id = new.business_id and t.lead_id = new.lead_id) then
      raise exception 'a card''s treatment is set by the automatic punch only' using errcode = '23514';
    end if;
  end if;
  -- the services: of this business, each once; only on a recorded card; changed only while the card is active. Only the ids
  -- ADDED must exist (one already on the card whose service was removed later is tolerated, and may be taken off).
  -- services_set_at: when the services were set — the punch never takes an appointment that ended before it
  if tg_op = 'INSERT' or new.booking_service_ids is distinct from old.booking_service_ids then
    if tg_op = 'UPDATE' and old.status <> 'active' then
      raise exception 'a cancelled package does not change' using errcode = '23514';
    end if;
    new.booking_service_ids := coalesce(array(select distinct x from unnest(new.booking_service_ids) x where x is not null order by x), '{}');
    if new.kind <> 'record' and cardinality(new.booking_service_ids) > 0 then
      raise exception 'package_services_sale: services punch a recorded card only' using errcode = '23514';
    end if;
    if cardinality(new.booking_service_ids) > 50 then
      raise exception 'package_services: up to 50 services' using errcode = '23514';
    end if;
    select count(*) into n
      from (select x from unnest(new.booking_service_ids) x
            except select y from unnest(case when tg_op = 'UPDATE' then old.booking_service_ids else '{}'::uuid[] end) y) added
     where not exists (select 1 from public.booking_services s where s.business_id = new.business_id and s.id = added.x);
    if n > 0 then
      raise exception 'package_services: a service of this business only' using errcode = '23503';
    end if;
  end if;
  if tg_op = 'INSERT' or new.booking_service_ids is distinct from old.booking_service_ids then
    new.services_set_at := now();
    new.services_added := coalesce((select jsonb_object_agg(x::text,
                                      coalesce(case when tg_op = 'UPDATE' then old.services_added -> (x::text) end, to_jsonb(now())))
                                      from unnest(new.booking_service_ids) x), '{}'::jsonb);
  else
    new.services_set_at := old.services_set_at;
    new.services_added := old.services_added;
  end if;
  return new;
end $$;
revoke execute on function public.client_packages_cards_check() from public, anon, authenticated;
create or replace trigger c_client_packages_cards before insert or update on public.client_packages
  for each row execute function public.client_packages_cards_check();

-- 4200's, and the kind and services in package.sold, and a line when the services change
create or replace function public.client_packages_audit() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.finance_log(new.business_id, 'package.sold', 'client_packages', new.id::text,
      jsonb_build_object('name', new.name, 'sessions', new.sessions_total, 'price', new.price, 'lead', new.lead_id,
                         'validUntil', new.valid_until, 'kind', new.kind, 'services', to_jsonb(new.booking_service_ids)));
    return null;
  end if;
  if new.status <> old.status then
    perform public.finance_log(new.business_id, 'package.cancelled', 'client_packages', new.id::text,
      jsonb_build_object('name', new.name, 'reason', new.cancel_reason));
  elsif (new.valid_until, new.notes) is distinct from (old.valid_until, old.notes) then
    perform public.finance_log(new.business_id, 'package.changed', 'client_packages', new.id::text,
      jsonb_build_object('validUntil', new.valid_until, 'was', old.valid_until, 'notes', new.notes is distinct from old.notes));
  end if;   -- the document's link: its own line is document.issued
  if new.booking_service_ids is distinct from old.booking_service_ids then
    perform public.finance_log(new.business_id, 'package.services', 'client_packages', new.id::text,
      jsonb_build_object('services', to_jsonb(new.booking_service_ids), 'was', to_jsonb(old.booking_service_ids)));
  end if;
  return null;
end $$;
revoke execute on function public.client_packages_audit() from public, anon, authenticated;

-- ---- 2 (cont.). a session's appointment: set by the punch only, never changed; released by the give-back only ----------------
-- Reads no row (nothing to tell about another business): not security definer.
create or replace function public.client_sessions_appointment_check() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.appointment_release is not null then
      raise exception 'appointment_link: a new session is not released' using errcode = '23514';
    end if;
    if new.appointment_id is not null and coalesce(current_setting('dp.package_punch', true), '') <> 'on' then
      raise exception 'appointment_link: only the automatic punch links a session to an appointment' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.appointment_id is distinct from old.appointment_id then
    raise exception 'appointment_link: a session keeps its appointment' using errcode = '23514';
  end if;
  if new.appointment_release is distinct from old.appointment_release
     and (old.appointment_release is not null or old.cancelled_at is not null or new.cancelled_at is null
          or coalesce(current_setting('dp.package_giveback', true), '') <> 'on') then
    raise exception 'appointment_link: released only when its appointment changes' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.client_sessions_appointment_check() from public, anon, authenticated;
-- "b_": after a_client_files_gate
create or replace trigger b_client_sessions_appointment before insert or update on public.client_sessions
  for each row execute function public.client_sessions_appointment_check();

-- the same two columns on a deduction (4200's client_package_uses_check does not know them). Reads no row: not security definer.
create or replace function public.client_package_uses_appointment_check() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.appointment_release is not null then
      raise exception 'appointment_link: a new deduction is not released' using errcode = '23514';
    end if;
    if new.appointment_id is not null and coalesce(current_setting('dp.package_punch', true), '') <> 'on' then
      raise exception 'appointment_link: only the automatic punch links a deduction to an appointment' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.appointment_id is distinct from old.appointment_id then
    raise exception 'appointment_link: a deduction keeps its appointment' using errcode = '23514';
  end if;
  if new.appointment_release is distinct from old.appointment_release
     and (old.appointment_release is not null or new.returned_at is null
          or coalesce(current_setting('dp.package_giveback', true), '') <> 'on') then
    raise exception 'appointment_link: released only when its appointment changes' using errcode = '23514';
  end if;
  return new;
end $$;
revoke execute on function public.client_package_uses_appointment_check() from public, anon, authenticated;
-- "c_": after 4200's b_client_package_uses_check
create or replace trigger c_client_package_uses_appointment before insert or update on public.client_package_uses
  for each row execute function public.client_package_uses_appointment_check();

-- ---- 4. who works with the cards ------------------------------------------------------------------------------------------------
create or replace function public.package_cards_allowed_for(p_user uuid, p_business uuid, p_lead uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user is not null and p_business is not null and p_lead is not null and public.business_is_active(p_business)
     and exists (select 1 from public.leads l where l.id = p_lead and l.business_id = p_business)
     and exists (select 1 from public.business_members m
                  where m.business_id = p_business and m.user_id = p_user and m.role <> 'viewer'
                    and (m.access in ('full', 'calendar')
                         or (m.access = 'agenda'
                             and (exists (select 1 from public.appointments a where a.lead_id = p_lead and a.business_id = p_business)
                                  or exists (select 1 from public.leads l where l.id = p_lead and l.business_id = p_business
                                                and l.user_id = p_user)))));
$$;
revoke execute on function public.package_cards_allowed_for(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.package_cards_allowed_for(uuid, uuid, uuid) to service_role;

-- ---- 5. recording a card, its services --------------------------------------------------------------------------------------------
-- A card is recorded (no document, no money): p_id is fixed on the device — a retry of the same call returns the same card.
create or replace function public.client_package_record_as(p_user uuid, p_business uuid, p_id uuid, p_lead uuid, p_name text,
  p_sessions int, p_service_ids uuid[], p_valid_until date, p_notes text, p_price numeric default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare got record; acting constant boolean := auth.uid() is distinct from p_user; price numeric := 0;
  old_sub text := current_setting('request.jwt.claim.sub', true); old_claims text := current_setting('request.jwt.claims', true);
begin
  if not public.package_cards_allowed_for(p_user, p_business, p_lead) then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_id is null then raise exception 'package_id: the card''s id is fixed on the device' using errcode = '22023'; end if;
  -- a price only from a member who sees the money (access 'full' — as the money tables: finance_business_ids() and
  -- my_access() <> 'register'); a calendar member's price is not kept (0), whatever was sent
  if exists (select 1 from public.business_members m
              where m.business_id = p_business and m.user_id = p_user and m.access = 'full' and m.role <> 'viewer') then
    if p_price is not null and (p_price < 0 or p_price > 999999999999.99) then
      raise exception 'package_price: a price from 0' using errcode = '22023';
    end if;
    price := round(coalesce(p_price, 0), 2);
  end if;
  select c.business_id, c.lead_id, c.kind into got from public.client_packages c where c.id = p_id;
  if found then
    if got.business_id = p_business and got.lead_id = p_lead and got.kind = 'record' then return p_id; end if;
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- the member as the actor of the triggers (finance_log's package.sold, the seller) — as 9100's client_session_add_as
  if acting then
    perform set_config('request.jwt.claim.sub', p_user::text, true),
            set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'service_role')::text, true);
  end if;
  insert into public.client_packages (id, business_id, user_id, lead_id, item_id, name, treatment_type_id, sessions_total, price,
                                      valid_until, notes, kind, booking_service_ids)
  values (p_id, p_business, p_user, p_lead, null, btrim(coalesce(p_name, '')), null, p_sessions, price,
          p_valid_until, btrim(coalesce(p_notes, '')), 'record', coalesce(p_service_ids, '{}'))
  on conflict (id) do nothing;
  if acting then
    perform set_config('request.jwt.claim.sub', coalesce(old_sub, ''), true), set_config('request.jwt.claims', coalesce(old_claims, ''), true);
  end if;
  -- a retry that raced this one: the card must be this business's and client's
  if not exists (select 1 from public.client_packages c where c.id = p_id and c.business_id = p_business and c.lead_id = p_lead and c.kind = 'record') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return p_id;
end $$;
revoke execute on function public.client_package_record_as(uuid, uuid, uuid, uuid, text, int, uuid[], date, text, numeric) from public, anon, authenticated;
grant execute on function public.client_package_record_as(uuid, uuid, uuid, uuid, text, int, uuid[], date, text, numeric) to service_role;

create or replace function public.client_package_record(p_id uuid, p_lead uuid, p_name text, p_sessions int, p_service_ids uuid[],
  p_valid_until date, p_notes text, p_price numeric default null) returns uuid
language sql security definer set search_path = public as $$
  select public.client_package_record_as(auth.uid(), public.current_business_id(), p_id, p_lead, p_name, p_sessions, p_service_ids,
                                         p_valid_until, p_notes, p_price);
$$;
revoke execute on function public.client_package_record(uuid, uuid, text, int, uuid[], date, text, numeric) from public, anon;
grant execute on function public.client_package_record(uuid, uuid, text, int, uuid[], date, text, numeric) to authenticated;

-- the services of an active card (any kind: they are not a money term)
create or replace function public.client_package_set_services_as(p_user uuid, p_business uuid, p_package uuid, p_service_ids uuid[])
returns uuid[]
language plpgsql security definer set search_path = public as $$
declare c record; out_ids uuid[]; acting constant boolean := auth.uid() is distinct from p_user;
  old_sub text := current_setting('request.jwt.claim.sub', true); old_claims text := current_setting('request.jwt.claims', true);
begin
  select x.id, x.lead_id, x.status, x.kind into c from public.client_packages x where x.id = p_package and x.business_id = p_business for update;
  if not found or not public.package_cards_allowed_for(p_user, p_business, c.lead_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if c.kind <> 'record' then raise exception 'package_services_sale: services punch a recorded card only' using errcode = '23514'; end if;
  if c.status <> 'active' then raise exception 'package_cancelled: a cancelled package does not change' using errcode = '23514'; end if;
  if acting then
    perform set_config('request.jwt.claim.sub', p_user::text, true),
            set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'service_role')::text, true);
  end if;
  update public.client_packages set booking_service_ids = coalesce(p_service_ids, '{}')
   where id = p_package and business_id = p_business
  returning booking_service_ids into out_ids;
  if acting then
    perform set_config('request.jwt.claim.sub', coalesce(old_sub, ''), true), set_config('request.jwt.claims', coalesce(old_claims, ''), true);
  end if;
  return out_ids;
end $$;
revoke execute on function public.client_package_set_services_as(uuid, uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.client_package_set_services_as(uuid, uuid, uuid, uuid[]) to service_role;

create or replace function public.client_package_set_services(p_package uuid, p_service_ids uuid[]) returns uuid[]
language sql security definer set search_path = public as $$
  select public.client_package_set_services_as(auth.uid(), public.current_business_id(), p_package, p_service_ids);
$$;
revoke execute on function public.client_package_set_services(uuid, uuid[]) from public, anon;
grant execute on function public.client_package_set_services(uuid, uuid[]) to authenticated;

-- ---- 5 (cont.). the counts of a client's cards — never price, document or payments ----------------------------------------------
--   state: 'cancelled' | 'expired' (valid_until before today in Israel) | 'used_up' | 'active'
create or replace function public.client_package_cards_as(p_user uuid, p_business uuid, p_lead uuid)
returns table (id uuid, name text, kind text, sessions_total int, used int, remaining int, valid_until date, status text,
               state text, booking_service_ids uuid[], treatment_type_id uuid, sold_on date, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.package_cards_allowed_for(p_user, p_business, p_lead) then raise exception 'not allowed' using errcode = '42501'; end if;
  return query
  select p.id, p.name, p.kind, p.sessions_total, coalesce(u.n, 0)::int, (p.sessions_total - coalesce(u.n, 0))::int,
         p.valid_until, p.status,
         case when p.status <> 'active' then 'cancelled'
              when p.valid_until is not null and p.valid_until < public.il_today() then 'expired'
              when p.sessions_total - coalesce(u.n, 0) <= 0 then 'used_up'
              else 'active' end,
         p.booking_service_ids, p.treatment_type_id, p.sold_on, p.created_at
    from public.client_packages p
    left join lateral (select count(*) as n from public.client_package_uses c
                        where c.package_id = p.id and c.returned_at is null) u on true
   where p.business_id = p_business and p.lead_id = p_lead
   order by p.created_at desc, p.id;
end $$;
revoke execute on function public.client_package_cards_as(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.client_package_cards_as(uuid, uuid, uuid) to service_role;

create or replace function public.client_package_cards(p_lead uuid)
returns table (id uuid, name text, kind text, sessions_total int, used int, remaining int, valid_until date, status text,
               state text, booking_service_ids uuid[], treatment_type_id uuid, sold_on date, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select * from public.client_package_cards_as(auth.uid(), public.current_business_id(), p_lead);
$$;
revoke execute on function public.client_package_cards(uuid) from public, anon;
grant execute on function public.client_package_cards(uuid) to authenticated;

-- ---- 5 (cont.). the card's sessions — the tracking table (health data: the client file's people, the server only) ---------------
--   one row per deduction of the card, active or given back; number = 1..n among the active ones, by the session's time
create or replace function public.client_package_sessions_as(p_user uuid, p_business uuid, p_package uuid)
returns table (use_id uuid, session_id uuid, appointment_id uuid, at timestamptz, number int, staff_id uuid, staff_name text,
               params jsonb, notes text, used_at timestamptz, returned_at timestamptz, return_reason text, auto boolean,
               edited_at timestamptz, edited_by uuid)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare lead uuid;
begin
  select p.lead_id into lead from public.client_packages p where p.id = p_package and p.business_id = p_business;
  if lead is null then raise exception 'not allowed' using errcode = '42501'; end if;
  -- the client file's rule, and the opening is logged before anything is read (9100) — it refuses with 'not allowed'
  perform public.client_file_log_lead(p_user, p_business, lead);
  return query
  select u.id, u.session_id, coalesce(u.appointment_id, s.appointment_id), coalesce(s.at, u.used_at),
         case when u.returned_at is null
              then (row_number() over (partition by (u.returned_at is null) order by coalesce(s.at, u.used_at), u.used_at, u.id))::int end,
         a.staff_id, st.name, coalesce(s.params, '{}'::jsonb), coalesce(s.notes, ''), u.used_at, u.returned_at, u.return_reason,
         (coalesce(u.appointment_id, s.appointment_id) is not null), e.at, e.user_id
    from public.client_package_uses u
    left join public.client_sessions s on s.id = u.session_id and s.business_id = p_business
    left join public.appointments a on a.id = coalesce(u.appointment_id, s.appointment_id) and a.business_id = p_business
    left join public.lead_staff st on st.id = a.staff_id and st.business_id = p_business
    left join lateral (select x.at, x.user_id from public.client_session_edits x
                        where x.session_id = u.session_id and x.business_id = p_business
                        order by x.at desc, x.id desc limit 1) e on true
   where u.package_id = p_package and u.business_id = p_business
   order by coalesce(s.at, u.used_at), u.used_at, u.id;
end $$;
revoke execute on function public.client_package_sessions_as(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.client_package_sessions_as(uuid, uuid, uuid) to service_role;

-- ---- 7 (the tracking row). the whitelist of a session's params ----------------------------------------------------------------------
create or replace function public.client_session_params_clean(p jsonb, p_business uuid, p_lead uuid) returns jsonb
language plpgsql immutable set search_path = public as $$
declare k text; v jsonb; x numeric; s text; out_p jsonb := '{}'::jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'session_params: an object of fields' using errcode = '22023'; end if;
  for k, v in select e.key, e.value from jsonb_each(p) e loop
    if k not in ('areas', 'fluence', 'energy', 'hz', 'signature') then
      raise exception 'session_params_key: unknown field %', left(k, 40) using errcode = '22023';
    end if;
    continue when jsonb_typeof(v) = 'null';
    if k in ('areas', 'signature') then
      if jsonb_typeof(v) <> 'string' then raise exception 'session_params_value: % is text', k using errcode = '22023'; end if;
      s := btrim(v #>> '{}');
      continue when s = '';
      if k = 'areas' and length(s) > 200 then raise exception 'session_params_value: areas up to 200 characters' using errcode = '22023'; end if;
      if k = 'signature' and (length(s) > 300 or s not like p_business::text || '/' || p_lead::text || '/%' or s ~ '\.\.') then
        raise exception 'session_params_value: signature is a file of this client' using errcode = '22023';
      end if;
      out_p := out_p || jsonb_build_object(k, s);
    else
      if jsonb_typeof(v) <> 'number' then raise exception 'session_params_value: % is a number', k using errcode = '22023'; end if;
      x := (v #>> '{}')::numeric;
      if (k = 'fluence' and (x < 0 or x > 1000 or x <> round(x, 2)))
         or (k = 'energy' and (x < 0 or x > 100000 or x <> round(x, 3)))
         or (k = 'hz' and (x < 0 or x > 100 or x <> round(x, 2))) then
        raise exception 'session_params_value: % out of range', k using errcode = '22023';
      end if;
      out_p := out_p || jsonb_build_object(k, x);
    end if;
  end loop;
  return out_p;
end $$;
revoke execute on function public.client_session_params_clean(jsonb, uuid, uuid) from public, anon;
grant execute on function public.client_session_params_clean(jsonb, uuid, uuid) to authenticated, service_role;

-- a session's tracking details: params (null = unchanged; else the whole object, through the whitelist) and notes (null =
-- unchanged). A session that is not cancelled, of a client the member may change (9100's client_file_writer_for). Who,
-- when and which fields — client_session_edits. Returns the saved params.
create or replace function public.client_session_details_as(p_user uuid, p_business uuid, p_session uuid, p_params jsonb, p_notes text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare s record; np jsonb; nn text; changed text[] := '{}'; k text;
begin
  select x.id, x.lead_id, x.params, x.notes, x.cancelled_at into s from public.client_sessions x
   where x.id = p_session and x.business_id = p_business for update;
  if not found or not public.client_file_writer_for(p_user, p_business, s.lead_id) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if s.cancelled_at is not null then raise exception 'session_cancelled: a cancelled session does not change' using errcode = '23514'; end if;
  np := case when p_params is null then s.params else public.client_session_params_clean(p_params, p_business, s.lead_id) end;
  nn := case when p_notes is null then s.notes else left(btrim(p_notes), 5000) end;
  for k in select distinct key from (select jsonb_object_keys(np) as key union select jsonb_object_keys(s.params)) z order by 1 loop
    if (np -> k) is distinct from (s.params -> k) then changed := changed || k; end if;
  end loop;
  if nn is distinct from s.notes then changed := changed || 'notes'::text; end if;
  if cardinality(changed) = 0 then return np; end if;
  update public.client_sessions set params = np, notes = nn where id = p_session and business_id = p_business;
  insert into public.client_session_edits (business_id, lead_id, session_id, user_id, fields, prev_params, prev_notes)
  values (p_business, s.lead_id, p_session, p_user, changed, s.params, s.notes);
  return np;
end $$;
revoke execute on function public.client_session_details_as(uuid, uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.client_session_details_as(uuid, uuid, uuid, jsonb, text) to service_role;

-- ---- 3 (cont.). a purged client file: the previous values of its sessions' edits are emptied --------------------------------
-- client_file_purge (4100 / supabase/client-file-purge.sql) removes the sessions; this empties prev_params / prev_notes of every
-- edit whose session is gone (who / when / which fields stay). The purge route calls it right after the purge; the automatic
-- punch calls it once a day (its 03:00 run, Israel time) as the safety net. Returns how many edits were emptied.
create or replace function public.client_session_edits_scrub() returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update public.client_session_edits e set prev_params = null, prev_notes = null, scrubbed_at = now()
   where e.scrubbed_at is null and not exists (select 1 from public.client_sessions s where s.id = e.session_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.client_session_edits_scrub() from public, anon, authenticated;
grant execute on function public.client_session_edits_scrub() to service_role;

-- the tracking rows' signatures of one client (the current ones and the previous ones kept in the edits), for the purge route
-- to remove from "client-files" — called BEFORE client_file_purge (which does not return them). The owner only, as the purge.
create or replace function public.client_file_signature_paths(p_user uuid, p_business uuid, p_lead uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
declare out_p text[];
begin
  if not public.client_file_owner_for(p_user, p_business)
     or not exists (select 1 from public.leads l where l.id = p_lead and l.business_id = p_business) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct x.p order by x.p), '{}') into out_p from (
    select s.params ->> 'signature' as p from public.client_sessions s where s.business_id = p_business and s.lead_id = p_lead
    union all
    select e.prev_params ->> 'signature' from public.client_session_edits e where e.business_id = p_business and e.lead_id = p_lead) x
   where x.p is not null and x.p like p_business::text || '/' || p_lead::text || '/%' and x.p !~ '\.\.';
  return out_p;
end $$;
revoke execute on function public.client_file_signature_paths(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.client_file_signature_paths(uuid, uuid, uuid) to service_role;

-- ---- 6. the automatic punch ----------------------------------------------------------------------------------------------------------
-- An appointment is taken only when a card can punch it NOW (the same conditions in the selection as in the pick), so the
-- 500 of a run are never filled with appointments nothing will punch.
--   already punched = an active deduction or an active session of the appointment, or one given back by hand (a person
--   decided; only the system's give-back — appointment_release — opens it again). The deduction remembers it after a purge.
--   a card: recorded, active, of the business and the client, covering the service, its services set BEFORE the appointment
--   ended (services_added of its service — no punch backwards), not expired on the appointment's Israel date, a treatment left; oldest first.
create or replace function public.package_auto_punch() returns int
language plpgsql security definer set search_path = public as $$
declare a record; c record; tid uuid; sid uuid; d date; n int := 0;
begin
  -- one run at a time (pg_cron every 5 minutes; a run that is still working makes the next one wait for the one after)
  if not pg_try_advisory_xact_lock(hashtextextended('dp:package_auto_punch', 0)) then return 0; end if;
  -- the safety net of the purge route's own call: once a day (the run of 03:00–03:04, Israel time)
  if extract(hour from now() at time zone 'Asia/Jerusalem') = 3 and extract(minute from now() at time zone 'Asia/Jerusalem') < 5 then
    perform public.client_session_edits_scrub();
  end if;
  for a in
    select x.id, x.business_id, x.lead_id, x.service_id, x.start_at, x.end_at
      from public.appointments x
     where x.status in ('booked', 'confirmed', 'done') and x.lead_id is not null and x.service_id is not null
       and x.end_at <= now() - interval '10 minutes' and x.end_at > now() - interval '14 days'
       and not exists (select 1 from public.client_package_uses u
                        where u.appointment_id = x.id and (u.returned_at is null or u.appointment_release is null))
       and not exists (select 1 from public.client_sessions s
                        where s.appointment_id = x.id and (s.cancelled_at is null or s.appointment_release is null))
       and exists (select 1 from public.client_packages p
                    where p.business_id = x.business_id and p.lead_id = x.lead_id and p.status = 'active' and p.kind = 'record'
                      and x.service_id = any (p.booking_service_ids) and (p.services_added ->> x.service_id::text)::timestamptz < x.end_at
                      and (p.valid_until is null or p.valid_until >= (x.start_at at time zone 'Asia/Jerusalem')::date)
                      and p.sessions_total > (select count(*) from public.client_package_uses u where u.package_id = p.id and u.returned_at is null))
     order by x.end_at, x.id
     limit 500
     -- a change of the appointment (cancel, move) waits for this punch, and then gives it back; one being changed now is
     -- left for the next run
     for share of x skip locked
  loop
    d := (a.start_at at time zone 'Asia/Jerusalem')::date;
    begin
      select p.id, p.name, p.treatment_type_id, p.client_treatment_id, p.sold_on into c
        from public.client_packages p
       where p.business_id = a.business_id and p.lead_id = a.lead_id and p.status = 'active' and p.kind = 'record'
         and a.service_id = any (p.booking_service_ids) and (p.services_added ->> a.service_id::text)::timestamptz < a.end_at
         and (p.valid_until is null or p.valid_until >= d)
         and p.sessions_total > (select count(*) from public.client_package_uses u where u.package_id = p.id and u.returned_at is null)
       order by p.sold_on, p.created_at, p.id
       limit 1
       for update of p;
      if found then
        perform set_config('dp.package_punch', 'on', true);
        tid := c.client_treatment_id;
        if tid is null or not exists (select 1 from public.client_treatments t
                                       where t.id = tid and t.business_id = a.business_id and t.lead_id = a.lead_id) then
          tid := gen_random_uuid();
          insert into public.client_treatments (id, business_id, lead_id, treatment_type_id, title, started_at, created_by)
          values (tid, a.business_id, a.lead_id, c.treatment_type_id, left(c.name, 200), least(c.sold_on, public.il_today()), null);
          update public.client_packages set client_treatment_id = tid where id = c.id;
        end if;
        sid := gen_random_uuid();
        insert into public.client_sessions (id, business_id, treatment_id, lead_id, at, by_user, notes, appointment_id)
        values (sid, a.business_id, tid, a.lead_id, a.start_at, null, '', a.id);
        insert into public.client_package_uses (business_id, package_id, lead_id, session_id, user_id, appointment_id)
        values (a.business_id, c.id, a.lead_id, sid, null, a.id);
        perform set_config('dp.package_punch', '', true);
        n := n + 1;
      end if;
    exception when others then
      -- this appointment only (its part is rolled back); the next run tries again. No data in the message.
      raise warning 'package_auto_punch: appointment % skipped (%)', a.id, sqlstate;
    end;
  end loop;
  return n;
end $$;
revoke execute on function public.package_auto_punch() from public, anon, authenticated;
grant execute on function public.package_auto_punch() to service_role;

-- ---- 7. the give-back: the appointment changed -------------------------------------------------------------------------------------
--   cancelled / no-show / another client / another service / moved to after now → the active session is cancelled (4200's
--   client_sessions_cancelled returns its deduction), and a deduction whose session is gone (a purged client file) is returned
--   directly, with the same reason. Both carry appointment_release: the punch may come again when the appointment qualifies.
--   A time corrected inside the past: no give-back — the active session's time follows the appointment.
create or replace function public.appointment_package_giveback() returns trigger
language plpgsql security definer set search_path = public as $$
declare why text; rel text; ids uuid[];
begin
  if new.status is distinct from old.status and new.status = 'cancelled' then why := 'התור בוטל'; rel := 'cancelled';
  elsif new.status is distinct from old.status and new.status = 'no_show' then why := 'לא הגיע/ה'; rel := 'no_show';
  elsif new.lead_id is distinct from old.lead_id then why := 'הלקוח/ה בתור שונה'; rel := 'client';
  elsif new.service_id is distinct from old.service_id then why := 'השירות שונה'; rel := 'service';
  elsif new.start_at is distinct from old.start_at and new.start_at > now() then why := 'התור הוזז'; rel := 'moved';
  else
    if new.start_at is distinct from old.start_at then
      update public.client_sessions set at = new.start_at
       where appointment_id = new.id and cancelled_at is null and at is distinct from new.start_at;
    end if;
    return null;
  end if;
  if not exists (select 1 from public.client_sessions s where s.appointment_id = new.id and s.cancelled_at is null)
     and not exists (select 1 from public.client_package_uses u where u.appointment_id = new.id and u.returned_at is null) then
    return null;
  end if;
  perform set_config('dp.package_giveback', 'on', true);
  with s as (
    update public.client_sessions set cancelled_at = now(), cancel_reason = why, appointment_release = rel
     where appointment_id = new.id and cancelled_at is null
    returning id)
  select coalesce(array_agg(id), '{}') into ids from s;
  -- (4200's trigger has returned their deductions by now — at the end of the statement above)
  update public.client_package_uses set appointment_release = rel
   where appointment_id = new.id and session_id = any (ids) and returned_at is not null and appointment_release is null;
  -- a deduction still active: its session is gone (a purged client file) — returned here
  update public.client_package_uses
     set returned_at = now(), return_reason = left('הטיפול בוטל: ' || why, 300), appointment_release = rel
   where appointment_id = new.id and returned_at is null;
  perform set_config('dp.package_giveback', '', true);
  return null;
end $$;
revoke execute on function public.appointment_package_giveback() from public, anon, authenticated;
create or replace trigger z_appointment_package_giveback after update of status, start_at, service_id, lead_id on public.appointments
  for each row
  when (old.status is distinct from new.status or old.start_at is distinct from new.start_at
        or old.service_id is distinct from new.service_id or old.lead_id is distinct from new.lead_id)
  execute function public.appointment_package_giveback();

-- ---- 7 (cont.). the card that punched an appointment — for the appointment's sheet (no health data, no money) ------------------
--   one row per deduction of the appointment (the active one first): the card, its kind, the punch's number on the card (1..n
--   among its active deductions, by time; null when given back), the card's total and what is left, when, and why given back
create or replace function public.appointment_card_as(p_user uuid, p_business uuid, p_appointment uuid)
returns table (package_id uuid, name text, kind text, number int, sessions_total int, remaining int, used_at timestamptz,
               returned_at timestamptz, return_reason text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare lead uuid;
begin
  select a.lead_id into lead from public.appointments a where a.id = p_appointment and a.business_id = p_business;
  if not found or (lead is not null and not public.package_cards_allowed_for(p_user, p_business, lead))
     or (lead is null and not exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user
                                       and m.role <> 'viewer' and m.access in ('full', 'calendar', 'agenda'))) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return query
  select p.id, p.name, p.kind,
         case when u.returned_at is null then
           (select count(*)::int from public.client_package_uses v left join public.client_sessions vs on vs.id = v.session_id
             where v.package_id = p.id and v.returned_at is null
               and (coalesce(vs.at, v.used_at), v.used_at, v.id) <= (coalesce(us.at, u.used_at), u.used_at, u.id)) end,
         p.sessions_total,
         (p.sessions_total - (select count(*) from public.client_package_uses v where v.package_id = p.id and v.returned_at is null))::int,
         u.used_at, u.returned_at, u.return_reason
    from public.client_package_uses u
    join public.client_packages p on p.id = u.package_id and p.business_id = p_business
    left join public.client_sessions us on us.id = u.session_id
   where u.appointment_id = p_appointment and u.business_id = p_business
   order by (u.returned_at is null) desc, u.used_at desc, u.id;
end $$;
revoke execute on function public.appointment_card_as(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.appointment_card_as(uuid, uuid, uuid) to service_role;

create or replace function public.appointment_card(p_appointment uuid)
returns table (package_id uuid, name text, kind text, number int, sessions_total int, remaining int, used_at timestamptz,
               returned_at timestamptz, return_reason text)
language sql stable security definer set search_path = public as $$
  select * from public.appointment_card_as(auth.uid(), public.current_business_id(), p_appointment);
$$;
revoke execute on function public.appointment_card(uuid) from public, anon;
grant execute on function public.appointment_card(uuid) to authenticated;

-- ---- 8. 4200's view, with the kind, the services and the card's treatment at the end ------------------------------------------------
create or replace view public.client_package_status with (security_invoker = true) as
select p.id, p.business_id, p.lead_id, l.name as customer_name, p.item_id, p.name, p.treatment_type_id, p.sessions_total, p.price,
       p.sold_on, p.valid_until, p.notes, p.status, p.document_id, p.cancelled_at, p.cancel_reason, p.user_id, p.created_at,
       coalesce(u.used, 0)::int as used, coalesce(u.returned, 0)::int as returned,
       (p.sessions_total - coalesce(u.used, 0))::int as remaining, u.last_used_at,
       d.doc_type, d.doc_number, d.doc_date, d.total as doc_total, (x.document_id is not null) as doc_cancelled,
       coalesce(m.paid, 0)::numeric(14,2) as paid, coalesce(cr.credited, 0)::numeric(14,2) as credited,
       p.kind, p.booking_service_ids, p.client_treatment_id
  from public.client_packages p
  left join public.leads l on l.id = p.lead_id
  left join lateral (select count(*) filter (where c.returned_at is null) as used, count(*) filter (where c.returned_at is not null) as returned,
                            max(c.used_at) filter (where c.returned_at is null) as last_used_at
                       from public.client_package_uses c where c.package_id = p.id) u on true
  left join public.documents d on d.id = p.document_id
  left join public.document_cancellations x on x.document_id = p.document_id
  left join lateral (select sum(case y.direction when 'in' then y.amount else -y.amount end) as paid from public.payments y
                      where p.document_id is not null and (y.document_id = p.document_id or y.applies_to = p.document_id)) m on true
  left join lateral (select sum(c.total) as credited from public.documents c
                      where d.id is not null and c.business_id = d.business_id and c.doc_type = 330
                        and c.base_doc_type = d.doc_type and c.base_doc_number = d.doc_number) cr on true
 where (select public.my_access()) <> 'register';
revoke all on public.client_package_status from anon;
grant select on public.client_package_status to authenticated;

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor, only to undo it — in words; use Postgres's statements for removing objects):
--   1. first the pg_cron job: select cron.unschedule('dp-package-punch');
--   2. remove the triggers z_appointment_package_giveback (appointments), b_client_sessions_appointment (client_sessions),
--      c_client_packages_cards (client_packages); then the functions package_auto_punch(), appointment_package_giveback(),
--      client_sessions_appointment_check(), client_packages_cards_check(), package_cards_allowed_for(uuid, uuid, uuid),
--      client_package_record_as(...), client_package_record(...), client_package_set_services_as(...),
--      client_package_set_services(uuid, uuid[]), client_package_cards_as(...), client_package_cards(uuid),
--      client_package_sessions_as(...), client_session_details_as(...), client_session_params_clean(jsonb, uuid, uuid).
--   3. run 4200's client_packages_audit() again. The view: run 4200's definition only after removing the view (create or
--      replace cannot take columns away) — or leave it: the three extra columns harm nothing.
--   4. the table client_session_edits, the indexes client_packages_cards_idx, client_sessions_appointment_uq,
--      client_sessions_appointment_idx, appointments_punch_idx, the constraints client_packages_kind_check /
--      _services_check / _record_check and client_sessions_appointment_check, and the columns client_packages.kind /
--      booking_service_ids / client_treatment_id, client_sessions.appointment_id / appointment_release — may stay (nothing
--      before 9300 reads them). Removing kind loses which packages were only recorded: export them first.
--   The sessions and deductions the punch made stay: they are ordinary sessions and deductions (cancel one by hand if wrong).
-- ============================================================================================================================
