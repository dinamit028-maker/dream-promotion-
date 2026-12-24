-- ============================================================================================================================
-- Migration 20261224009200 — security, phase 4 (2.157.0): an encrypted backup of the files and of the personal / medical
-- tables, a second factor on the sensitive links, and a monthly cap on AI spending. tests/sql/security-phase4.check.sql.
--
-- The owner's decisions (24.12.2026):
--   * backup: encrypted, kept only in Supabase (the private bucket `backups`, no outside storage).
--     - The books (the 33 tables of 6900 — backup_tables(), unchanged): monthly (12 months) and yearly (7 years), as before.
--     - Medical / personal data (the client file, the calendar, leads, attendance and employees, form 101, debt reminders,
--       online orders — backup_tables_personal()): ONLY in a monthly "personal" run, kept 12 months, then gone for good. Never
--       in the yearly run. A personal run is always encrypted — the database refuses to keep one that is not.
--     - The files (client photos and signed declarations, form 101 files, sick notes, delivered documents, expense files): one
--       encrypted copy of each, kept while the file is there and 12 months after it is gone.
--   * the links /hc (a copy of a health declaration), /f (form 101) and /join (an invite): a second factor — the last 4 digits
--     of the phone the link was sent to. No phone on the card: the staff are asked "to which number was it sent?" before
--     sending, and the server records it (link_factor_set). No email factor. 5 wrong answers lock the link; /hc opens at most
--     10 times; a NEW form 101 link lives 7 days (it was 30).
--   * AI: $20 per business per month, $150 for the whole platform per month, an alert at 80%; the super admin may raise
--     (or lower) one business's cap. A call allowed holds its estimate for 10 minutes, so calls at once cannot pass the cap.
--
-- What:
--   1. backups
--      a. backup_tables() — NOT changed (6900's 33 tables: the books). backup_tables_personal() — new: the personal / medical
--         tables. Neither has a secret: no members / logins / invites, no payment or tax-authority keys, no social tokens.
--      b. backup_row(jsonb) — as before (share_token → share_token_sha256), and from 9200 token (employees — the clock link) →
--         token_sha256 and site_code (timeclock_settings — the clock's QR code) → site_code_sha256.
--      c. backup_runs: + kind 'personal' (monthly periods, one business, never all of them), + encrypted boolean, key_id text.
--         backup_run_start(kind, period, business) — also 'personal'. backup_run_finish — as before for monthly / yearly; a
--         personal run is refused (only backup_run_finish_sealed). backup_run_finish_sealed(run, sha256, bytes, counts, key_id).
--         Both finishes check the row counts' tables: a books run — only books tables; a personal run — only personal tables.
--         backup_export_after — also the personal tables. backup_may_expire — a personal run goes after its 12 months (no
--         yearly copy waited for). backup_due_personal(today) — the last month that is over, each business without one.
--         backup_runs_guard: encrypted / key_id never change after the run is ok; a personal run is ok only sealed.
--      d. backup_files (the server only) — one encrypted copy of one stored file, at backups/<business>/files/<bucket>/<id>.enc:
--         running → ok / failed; ok stays while the source is there; once the source is gone (purged by the customer's request,
--         replaced) it is kept 12 more months, then may expire. A copy "running" for more than 6 hours is stale: due again
--         (backup_files_due), failed by backup_file_start / backup_files_mark_gone, counted by backup_files_pending.
--         backup_file_buckets(), backup_files_due(business, limit), backup_file_start(business, bucket, name),
--         backup_file_finish(id, sha256, bytes, key_id, source_sha256), backup_file_fail(id, error),
--         backup_files_mark_gone(limit), backup_files_expirable(), backup_file_expire(id), backup_file_orphans(),
--         backup_files_pending(business).
--      e. storage_objects_keep() (6900's): the same, and a backup file also goes only to the path of a running file copy, and
--         is removed only when that copy expired / failed.
--      f. backup_restore_checks (the server only, append-only) — a restore drill: which run, when, by whom, ok or not, and
--         what was compared (counts and hashes — never content). backup_restore_check_add(...), backup_restore_status().
--   2. the links' second factor — on declaration_copy_links, form101_requests and member_invites:
--      + factor_kind ('phone4'), factor_hash (sha-256 hex of token_hash ':' kind ':' the last 4 digits — never the phone),
--        failed_attempts (default 0), locked_at, open_count (default 0; the copy links had it).
--      A new link gets its factor from the phone it is sent to (trigger b_link_factor_fill): /hc — the customer's phone
--      (leads.phone), /f — the employee's (employees.phone), /join — the invite's phone. None: no factor until the server sets
--      one (link_factor_set — the number the staff typed), and until then the link answers no_factor (it does not open).
--      A link made before this migration has no factor_hash: link_factor_check takes it from the same place at check time.
--      link_factor_check(kind, token_hash, answer) — one atomic step (the row locked): ok / wrong / locked / expired / used /
--      revoked / exhausted / no_factor / bad_answer / ask / not_found. link_factor_set(kind, token_hash, 'phone4', phone) —
--      only before the first answer and opening.
--      A NEW form 101 link lives at most 7 days (trigger b_form101_request_week); rows already there keep their date.
--   3. AI caps — the ledger's unit: US dollars, ai_generations (coalesce(actual_cost_usd, estimated_cost_usd), not
--      'cancelled') — the same sum as the super admin's costs screen.
--      ai_spend_settings (one row: platform 150, business default 20, alert 80%), ai_business_caps (one business's cap; null
--      = the default), ai_spend_alerts (an alert sent once per scope, month and level), ai_spend_holds (a call's estimate,
--      counted 10 minutes or until released).
--      ai_spend_check(business, estimate_usd) — the ledger read first, then one short lock: the holds, allowed or not, a hold
--      for an allowed call with an estimate (hold_id), the alerts due. ai_spend_release(hold). ai_spend_overview(month) —
--      every business's spend and cap at once, no lock. ai_spend_alert_claim(scope, business, month, level), ai_cap_set(business,
--      cap, by, note). + index ai_gen_business_created_idx on ai_generations (business_id, created_at).
--
-- Replaces seven functions of 20261126006900_cpa_rules_stage2.sql (same signatures — compare md5(replace(prosrc, E'\r', '')) on
-- the live database first; the old md5 of each, from a local database with every migration before this one):
--   backup_row(jsonb)                       8ce4ee1f4ba0db7d5d31b44a9d6cd880
--   backup_runs_guard()                     4aec1c9f1f97d4aaa5cb8035b449f78e
--   storage_objects_keep()                  9dc789be3eb721c66687480417aad41f
--   backup_run_start(text, text, uuid)      c033ac7f147ca99a43f4020a9f719289
--   backup_run_finish(uuid, text, bigint, jsonb)            36e67715a2153d2714736c8f89d98112
--   backup_export_after(uuid, text, jsonb, int)             a6ddd9e80c1df7bd9a61eac1ef293e0a
--   backup_may_expire(public.backup_runs)   eb130a80ccfb10291547e8e5aec07bd4
-- backup_tables() is NOT replaced (a0b8c4fe12c4b24d4a711b651077838f stays). Running 6900 again after this one brings the seven
-- old versions back (a personal run can then not start or finish, a file copy can no longer be uploaded) — then run this one again.
--
-- Additions, idempotent: new columns are nullable or have a default; no existing row is changed (the new columns get their
-- default); nothing is removed — but ONE schema change that is not an addition: 6900's two check constraints of backup_runs
-- that allow only kind monthly / yearly (backup_runs_kind_check and the unnamed one of kind + period) are replaced by one that
-- also allows 'personal' (backup_runs_kind_period_check — added first, then the two old ones are dropped; every row there passes
-- it). So the file has the word "drop" (and "delete": triggers "before update or delete", the Storage guard, "on delete
-- cascade / restrict") — the SQL Editor, not the MCP. Deploy order: either way — the old app ignores what is new; the new app
-- needs this migration for the factor, the caps, the personal backup and the files.
-- Runs after 6900 (backups), 8900 (copy links), 5900 (form 101), 6500 (invites) and 0500 (the AI ledger) — it stops at the
-- top without them, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. what must be there first -------------------------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.backup_runs') is null or to_regprocedure('public.backup_tables()') is null
     or to_regprocedure('public.backup_row(jsonb)') is null or to_regprocedure('public.storage_objects_keep()') is null
     or to_regprocedure('public.backup_run_start(text, text, uuid)') is null or to_regprocedure('public.backup_run_finish(uuid, text, bigint, jsonb)') is null
     or to_regprocedure('public.backup_export_after(uuid, text, jsonb, integer)') is null
     or to_regprocedure('public.backup_may_expire(public.backup_runs)') is null or to_regprocedure('public.backup_period_end(text, text)') is null
     or to_regprocedure('public.il_today()') is null or to_regprocedure('public.finance_append_only()') is null then
    raise exception 'migration 20261224009200 runs after 20261126006900 (backups) — run it first; nothing was changed';
  end if;
  if to_regclass('public.declaration_copy_links') is null then
    raise exception 'migration 20261224009200 runs after 20261222008900 (copy links) — run it first; nothing was changed';
  end if;
  if to_regclass('public.form101_requests') is null or to_regprocedure('public.form101_request_guard()') is null then
    raise exception 'migration 20261224009200 runs after 20261025005900 (form 101) — run it first; nothing was changed';
  end if;
  if to_regclass('public.member_invites') is null then
    raise exception 'migration 20261224009200 runs after 20261105006500 (invites) — run it first; nothing was changed';
  end if;
  if to_regclass('public.ai_generations') is null
     or not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'ai_generations' and column_name = 'business_id') then
    raise exception 'migration 20261224009200 runs after 20261001000500 (the AI ledger) and 20261004002000 (business_id) — run them first; nothing was changed';
  end if;
  if (select count(*) from information_schema.columns where table_schema = 'public' and column_name = 'phone'
       and table_name in ('leads', 'employees', 'member_invites')) <> 3 then
    raise exception 'migration 20261224009200: leads / employees / member_invites have no phone column — nothing was changed';
  end if;
  if to_regclass('storage.objects') is null or not exists (select 1 from storage.buckets where id = 'backups' and not public) then
    raise exception 'migration 20261224009200 needs the private bucket backups (20261126006900) — nothing was changed';
  end if;
end $$;

-- ============================================================================================================================
-- 1a. the personal / medical tables — only in the monthly "personal" run (12 months), never in the books' runs. backup_tables()
--     (the books, 6900's 33) is not touched. Never a secret: no business_members / member_invites / member_doc_codes (logins),
--     no payment_accounts / tax_authority_connections / social_accounts / meta_connections (keys and tokens).
-- ============================================================================================================================
create or replace function public.backup_tables_personal() returns text[]
language sql immutable set search_path = public as $$
  select array[
               -- the client file (medical)
               'leads', 'lead_activities', 'treatment_types', 'client_treatments', 'client_sessions', 'client_photos',
               'declaration_templates', 'declaration_requests', 'declarations', 'declaration_copy_links',
               'client_file_access', 'client_file_views',
               -- the calendar
               'booking_settings', 'booking_services', 'appointments', 'appointment_events',
               -- leads: staff, departments, routing, notifications, the site's requests and the social inbox
               'lead_staff', 'lead_departments', 'lead_department_rules', 'lead_routing', 'lead_notifications',
               'site_requests', 'social_messages',
               -- attendance and employees (the clock token and the QR code only as their sha-256 — backup_row)
               'departments', 'work_tracks', 'employees', 'employee_private', 'attendance_approvers', 'timeclock_settings',
               'time_entries', 'time_entry_events', 'time_requests', 'absences', 'attendance_months', 'attendance_month_events',
               -- form 101
               'form101_requests', 'form101_submissions',
               -- debt reminders and online orders (customers' names, phones, addresses)
               'debt_reminder_settings', 'debt_reminders', 'debt_reminder_stops', 'orders', 'order_lines']::text[];
$$;

-- 1b. a row as it goes into a backup: a link token or code only as its sha-256 — share_token (documents / quotes, as before),
--     and from 9200 token (employees — the clock's personal link) and site_code (timeclock_settings — the clock's QR code)
create or replace function public.backup_row(j jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select (j - array['share_token', 'token', 'site_code'])
    || case when j ? 'share_token' then jsonb_build_object('share_token_sha256', encode(sha256(convert_to(coalesce(j->>'share_token', ''), 'UTF8')), 'hex')) else '{}'::jsonb end
    || case when j ? 'token' then jsonb_build_object('token_sha256', encode(sha256(convert_to(coalesce(j->>'token', ''), 'UTF8')), 'hex')) else '{}'::jsonb end
    || case when j ? 'site_code' then jsonb_build_object('site_code_sha256', encode(sha256(convert_to(coalesce(j->>'site_code', ''), 'UTF8')), 'hex')) else '{}'::jsonb end;
$$;

-- ============================================================================================================================
-- 1c. the runs: the kind 'personal', and which key sealed a run (the key itself — only in Vercel, BACKUP_ENC_KEY)
-- ============================================================================================================================
alter table public.backup_runs add column if not exists encrypted boolean;    -- null: a plain .json.gz (6900's, or no key)
alter table public.backup_runs add column if not exists key_id text;          -- the key's id (never the key)
do $$
declare c record;
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.backup_runs'::regclass and conname = 'backup_runs_key_check') then
    alter table public.backup_runs add constraint backup_runs_key_check
      check ((key_id is null or key_id ~ '^[A-Za-z0-9._:-]{1,64}$') and (encrypted is not true or key_id is not null));
  end if;
  -- the kinds and their periods: monthly 'YYYY-MM', yearly 'YYYY', personal 'YYYY-MM' of one business (never every business)
  if not exists (select 1 from pg_constraint where conrelid = 'public.backup_runs'::regclass and conname = 'backup_runs_kind_period_check') then
    alter table public.backup_runs add constraint backup_runs_kind_period_check check (
      (kind = 'monthly' and period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
      or (kind = 'yearly' and period ~ '^[0-9]{4}$')
      or (kind = 'personal' and period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and business_id is not null));
  end if;
  -- 6900's two checks that allow monthly / yearly only (backup_runs_kind_check, and the unnamed one of kind and period):
  -- the one above holds all they held. The one schema change of this file that is not an addition (see the top).
  for c in select k.conname from pg_constraint k
            where k.conrelid = 'public.backup_runs'::regclass and k.contype = 'c' and k.conname <> 'backup_runs_kind_period_check'
              and pg_get_constraintdef(k.oid) like '%yearly%' and pg_get_constraintdef(k.oid) not like '%personal%' loop
    execute format('alter table public.backup_runs drop constraint %I', c.conname);
  end loop;
  -- a personal run is kept only encrypted: ok / expired only with encrypted and its key id
  if not exists (select 1 from pg_constraint where conrelid = 'public.backup_runs'::regclass and conname = 'backup_runs_personal_sealed_check') then
    alter table public.backup_runs add constraint backup_runs_personal_sealed_check
      check (kind <> 'personal' or status in ('running', 'failed') or (encrypted is true and key_id is not null));
  end if;
end $$;
comment on column public.backup_runs.encrypted is '9200: true — the file in backups is encrypted (key_id says by which key); null — a plain gzip (before 9200, or no key). A personal run is always true.';

-- a run only moves forward (6900's, the same): running → ok / failed; ok → expired (after its keep_until). From 9200 also
-- encrypted / key_id are fixed once the run is ok, and a personal run becomes ok only sealed.
create or replace function public.backup_runs_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then raise exception 'backup_runs is append-only' using errcode = '42501'; end if;
  if (new.id, new.kind, new.period, new.business_id, new.started_at, new.object_path)
     is distinct from (old.id, old.kind, old.period, old.business_id, old.started_at, old.object_path) then
    raise exception 'backup_runs: a run keeps what it is' using errcode = '42501';
  end if;
  if old.status = 'running' and new.status = 'ok' and new.kind = 'personal' and (new.encrypted is not true or new.key_id is null) then
    raise exception 'backup_personal_sealed: a personal backup is kept only encrypted' using errcode = '42501';
  end if;
  if old.status = 'running' and new.status in ('ok', 'failed') and new.expired_at is null then return new; end if;
  if old.status = 'ok' and new.status = 'expired'
     and (new.finished_at, new.sha256, new.bytes, new.row_counts, new.error, new.keep_until, new.encrypted, new.key_id)
         is not distinct from (old.finished_at, old.sha256, old.bytes, old.row_counts, old.error, old.keep_until, old.encrypted, old.key_id)
     and old.keep_until <= public.il_today() then
    return new;
  end if;
  raise exception 'backup_runs: % → % is not allowed', old.status, new.status using errcode = '42501';
end $$;
revoke execute on function public.backup_runs_guard() from public, anon, authenticated;

-- start a run (6900's, and the kind 'personal' — a month that is over, one business): {id, object_path, status, created}. The
-- same kind, period and scope again — the run there is (a stuck one, 6 hours old, failed first).
create or replace function public.backup_run_start(p_kind text, p_period text, p_business uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.backup_runs; new_id uuid := gen_random_uuid(); path text;
begin
  if coalesce(p_kind, '') not in ('monthly', 'yearly', 'personal')
     or (p_kind in ('monthly', 'personal') and coalesce(p_period, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$') or (p_kind = 'yearly' and coalesce(p_period, '') !~ '^[0-9]{4}$') then
    raise exception 'backup_period: monthly / personal YYYY-MM, yearly YYYY' using errcode = '22023'; end if;
  if p_kind = 'personal' and p_business is null then
    raise exception 'backup_business: a personal backup is of one business' using errcode = '22023'; end if;
  if public.backup_period_end(case when p_kind = 'personal' then 'monthly' else p_kind end, p_period) > public.il_today() then
    raise exception 'backup_period_open: % % is not over yet', p_kind, p_period using errcode = '22023'; end if;
  if p_business is not null and not exists (select 1 from public.businesses b where b.id = p_business) then
    raise exception 'backup_business: no such business' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended('backup:' || p_kind || ':' || p_period || ':' || coalesce(p_business::text, 'all'), 0));
  update public.backup_runs set status = 'failed', finished_at = now(), error = 'timeout: no answer within 6 hours'
   where kind = p_kind and period = p_period and business_id is not distinct from p_business and status = 'running' and started_at < now() - interval '6 hours';
  select * into r from public.backup_runs
   where kind = p_kind and period = p_period and business_id is not distinct from p_business and status in ('running', 'ok');
  if found then return jsonb_build_object('id', r.id, 'object_path', r.object_path, 'status', r.status, 'created', false); end if;
  path := coalesce(p_business::text, 'all') || '/' || p_kind || '/' || p_period || '/' || new_id::text || '.json.gz';
  insert into public.backup_runs (id, kind, period, business_id, object_path) values (new_id, p_kind, p_period, p_business, path);
  return jsonb_build_object('id', new_id, 'object_path', path, 'status', 'running', 'created', true);
end $$;

-- the tables a run's row counts may name: a books run (monthly / yearly) — the books only; a personal run — the personal only
create or replace function public.backup_counts_fit(p_kind text, p_counts jsonb) returns boolean
language sql immutable set search_path = public as $$
  select not exists (select 1 from jsonb_object_keys(p_counts) k
                      where not (k = any (case when p_kind = 'personal' then public.backup_tables_personal() else public.backup_tables() end)));
$$;

-- the file is in the bucket: the run is ok (6900's). From 9200: a personal run is refused here (only sealed —
-- backup_run_finish_sealed), and the row counts name only the tables of the run's kind.
create or replace function public.backup_run_finish(p_run uuid, p_sha256 text, p_bytes bigint, p_counts jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.backup_runs; keep date;
begin
  select * into r from public.backup_runs where id = p_run for update;
  if not found then raise exception 'backup_run_not_found' using errcode = 'P0002'; end if;
  if r.kind = 'personal' then
    raise exception 'backup_personal_sealed: a personal backup is finished only encrypted (backup_run_finish_sealed)' using errcode = '42501'; end if;
  if r.status <> 'running' then raise exception 'backup_run_not_running: %', r.status using errcode = '55000'; end if;
  if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' or coalesce(p_bytes, 0) <= 0 or p_counts is null or jsonb_typeof(p_counts) <> 'object' then
    raise exception 'backup_run_finish: sha256 (64 hex), the size and the row counts' using errcode = '22023'; end if;
  if not public.backup_counts_fit(r.kind, p_counts) then
    raise exception 'backup_scope: a % backup holds only its own tables', r.kind using errcode = '22023'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'backups' and o.name = r.object_path) then
    raise exception 'backup_file_missing: upload % first', r.object_path using errcode = 'P0002'; end if;
  keep := (greatest(public.backup_period_end(r.kind, r.period), public.il_today())
           + case r.kind when 'monthly' then interval '12 months' else interval '7 years' end)::date;
  update public.backup_runs set status = 'ok', finished_at = now(), sha256 = p_sha256, bytes = p_bytes, row_counts = p_counts, keep_until = keep
   where id = r.id;
  return jsonb_build_object('id', r.id, 'status', 'ok', 'keep_until', keep, 'object_path', r.object_path);
end $$;

-- backup_run_finish, for an encrypted file (any kind; the only one for a personal run): the same checks, and the key it was
-- sealed with. Kept: monthly and personal 12 months, yearly 7 years (from the later of the period's end and today).
create or replace function public.backup_run_finish_sealed(p_run uuid, p_sha256 text, p_bytes bigint, p_counts jsonb, p_key_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.backup_runs; keep date;
begin
  select * into r from public.backup_runs where id = p_run for update;
  if not found then raise exception 'backup_run_not_found' using errcode = 'P0002'; end if;
  if r.status <> 'running' then raise exception 'backup_run_not_running: %', r.status using errcode = '55000'; end if;
  if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' or coalesce(p_bytes, 0) <= 0 or p_counts is null or jsonb_typeof(p_counts) <> 'object' then
    raise exception 'backup_run_finish: sha256 (64 hex), the size and the row counts' using errcode = '22023'; end if;
  if coalesce(p_key_id, '') !~ '^[A-Za-z0-9._:-]{1,64}$' then
    raise exception 'backup_run_finish: the key id (1 to 64 of A-Z a-z 0-9 . _ : -)' using errcode = '22023'; end if;
  if not public.backup_counts_fit(r.kind, p_counts) then
    raise exception 'backup_scope: a % backup holds only its own tables', r.kind using errcode = '22023'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'backups' and o.name = r.object_path) then
    raise exception 'backup_file_missing: upload % first', r.object_path using errcode = 'P0002'; end if;
  keep := (greatest(public.backup_period_end(case when r.kind = 'personal' then 'monthly' else r.kind end, r.period), public.il_today())
           + case r.kind when 'yearly' then interval '7 years' else interval '12 months' end)::date;
  update public.backup_runs set status = 'ok', finished_at = now(), sha256 = p_sha256, bytes = p_bytes, row_counts = p_counts, keep_until = keep,
         encrypted = true, key_id = p_key_id
   where id = r.id;
  return jsonb_build_object('id', r.id, 'status', 'ok', 'keep_until', keep, 'object_path', r.object_path, 'encrypted', true, 'key_id', p_key_id);
end $$;

-- may this copy go? (6900's) ok, past its keep_until, and (monthly) a later yearly copy of the same scope is ok — never a gap.
-- From 9200: a personal copy goes after its 12 months, and nothing waits for it (personal data is never in a yearly copy).
create or replace function public.backup_may_expire(r public.backup_runs) returns boolean
language sql stable set search_path = public as $$
  select r.status = 'ok' and r.keep_until is not null and r.keep_until <= public.il_today()
     and (r.kind in ('yearly', 'personal') or exists (select 1 from public.backup_runs y
            where y.kind = 'yearly' and y.status = 'ok' and y.business_id is not distinct from r.business_id
              and y.period >= left(r.period, 4) and y.finished_at > r.finished_at));
$$;

-- the personal runs due: the last month that is over, for each business with no personal run of it ok / expired. The export
-- is of the tables as they are now (a snapshot, named by the month), so a missed month is not made up later — the next one
-- is — and a business made this month gets one too. [{kind: 'personal', period, business_id, running}]
create or replace function public.backup_due_personal(p_today date default null) returns jsonb
language sql stable security definer set search_path = public as $$
  with t as (select to_char(date_trunc('month', coalesce(p_today, public.il_today())) - interval '1 month', 'YYYY-MM') as period)
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'personal', 'period', t.period, 'business_id', b.id,
           'running', exists (select 1 from public.backup_runs r where r.kind = 'personal' and r.period = t.period and r.business_id = b.id and r.status = 'running'))
           order by b.created_at, b.id), '[]'::jsonb)
    from public.businesses b, t
   where not exists (select 1 from public.backup_runs r where r.kind = 'personal' and r.period = t.period and r.business_id = b.id
                       and r.status in ('ok', 'expired'));
$$;

-- one page of one table of one business (6900's, the same), and from 9200 also of a personal table — which run a table goes into
-- is the server's (a books run only the books, a personal run only the personal ones — the finishes check the row counts)
create or replace function public.backup_export_after(p_business uuid, p_table text, p_after jsonb default null, p_limit int default 5000) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare cols text[]; types text[]; ord text; cond text := 'true'; filt text; res jsonb; n int; total bigint; lastrow jsonb; last jsonb;
begin
  if p_table is null or not (p_table = any (public.backup_tables() || public.backup_tables_personal())) then raise exception 'backup_table: not a table of the backup' using errcode = '22023'; end if;
  if p_limit is null or p_limit < 1 or p_limit > 10000 then raise exception 'backup_page: limit 1 to 10000' using errcode = '22023'; end if;
  if p_after is not null and jsonb_typeof(p_after) <> 'object' then raise exception 'backup_page: p_after is the "last" of the page before' using errcode = '22023'; end if;
  if p_table <> 'tax_allocation_rules' and (p_business is null or not exists (select 1 from public.businesses b where b.id = p_business)) then
    raise exception 'backup_business: no such business' using errcode = 'P0002'; end if;
  if to_regclass('public.' || p_table) is null then
    return jsonb_build_object('table', p_table, 'count', 0, 'total', 0, 'more', false, 'last', null, 'missing', true, 'rows', '[]'::jsonb);
  end if;
  select array_agg(a.attname::text order by array_position(i.indkey::int2[], a.attnum)),
         array_agg(format_type(a.atttypid, a.atttypmod) order by array_position(i.indkey::int2[], a.attnum))
    into cols, types
    from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey::int2[])
   where i.indrelid = ('public.' || p_table)::regclass and i.indisprimary;
  if cols is null then raise exception 'backup_table: % has no primary key', p_table using errcode = '22023'; end if;
  select string_agg(format('x.%I', c), ', ') into ord from unnest(cols) c;
  if p_after is not null then
    if not (p_after ?& cols) then raise exception 'backup_page: p_after needs %', cols using errcode = '22023'; end if;
    select format('(%s) > (%s)', ord, string_agg(format('(%L::jsonb ->> %L)::%s', p_after::text, c, t), ', ')) into cond
      from unnest(cols, types) as u(c, t);
  end if;
  filt := case p_table when 'businesses' then 'x.id = $1' when 'tax_allocation_rules' then 'true' else 'x.business_id = $1' end;
  if p_after is null then
    execute format('select count(*) from public.%I x where %s', p_table, filt) into total using p_business;
  end if;
  execute format('select coalesce(jsonb_agg(public.backup_row(j) order by rn) filter (where rn <= $2), ''[]''::jsonb), count(*),
                         (array_agg(j order by rn) filter (where rn <= $2))[least(count(*), $2)]
                    from (select to_jsonb(x) as j, row_number() over (order by %s) as rn from public.%I x where %s and %s order by %s limit $2 + 1) y',
                 ord, p_table, filt, cond, ord) into res, n, lastrow using p_business, p_limit;
  if lastrow is not null then select jsonb_object_agg(c, lastrow -> c) into last from unnest(cols) c; end if;
  return jsonb_build_object('table', p_table, 'count', least(n, p_limit), 'total', total, 'more', n > p_limit, 'last', last, 'rows', res);
end $$;

-- ============================================================================================================================
-- 1d. the files: one encrypted copy of each stored file of a business, in backups/<business>/files/<bucket>/<id>.enc
-- ============================================================================================================================
-- the buckets whose files are backed up (all private; each path starts with the business id)
create or replace function public.backup_file_buckets() returns text[]
language sql immutable set search_path = public as $$
  select array['client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files']::text[];
$$;

create table if not exists public.backup_files (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references public.businesses on delete restrict,
  source_bucket  text not null check (source_bucket in ('client-files', 'form101-files', 'attendance-files', 'delivered-documents', 'finance-files')),
  source_name    text not null check (length(source_name) between 38 and 1024),   -- <business uuid>/…
  source_id      uuid not null,                                                   -- storage.objects.id when it was copied
  source_etag    text not null default '' check (length(source_etag) <= 200),     -- its eTag then ('' if none)
  status         text not null default 'running' check (status in ('running', 'ok', 'failed', 'expired')),
  started_at     timestamptz not null default now(),
  finished_at    timestamptz,
  object_path    text not null unique check (length(object_path) <= 200),         -- in the bucket backups
  key_id         text check (key_id is null or key_id ~ '^[A-Za-z0-9._:-]{1,64}$'),
  sha256         text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),         -- of the encrypted object
  source_sha256  text check (source_sha256 is null or source_sha256 ~ '^[0-9a-f]{64}$'),   -- of the file as it was
  bytes          bigint check (bytes is null or bytes > 0),
  error          text not null default '' check (length(error) <= 500),
  source_gone_at timestamptz,                                                     -- the source was no longer there (once)
  keep_until     date,                                                            -- set with source_gone_at: 12 months on
  expired_at     timestamptz,
  check (source_name like business_id::text || '/%'),
  check (status <> 'ok' or (finished_at is not null and key_id is not null and sha256 is not null and bytes is not null)),
  check (status <> 'failed' or finished_at is not null),
  check (status <> 'expired' or (expired_at is not null and source_gone_at is not null and keep_until is not null)),
  check ((source_gone_at is null) = (keep_until is null))
);
-- one live copy of one version of a file (a failed / expired one does not count — it is tried again)
create unique index if not exists backup_files_source_uq on public.backup_files (source_bucket, source_name, source_id, source_etag)
  where status in ('running', 'ok');
create index if not exists backup_files_business_idx on public.backup_files (business_id, status);
create index if not exists backup_files_status_idx on public.backup_files (status, keep_until);

-- a copy only moves forward: running → ok / failed; ok → ok only to note, once, that the source is gone; ok → expired only
-- 12 months after that. What it is a copy of, and where, never changes; nothing is removed.
create or replace function public.backup_files_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then raise exception 'backup_files is append-only' using errcode = '42501'; end if;
  if (new.id, new.business_id, new.source_bucket, new.source_name, new.source_id, new.source_etag, new.started_at, new.object_path)
     is distinct from (old.id, old.business_id, old.source_bucket, old.source_name, old.source_id, old.source_etag, old.started_at, old.object_path) then
    raise exception 'backup_files: a copy keeps what it is' using errcode = '42501';
  end if;
  if old.status = 'running' and new.status in ('ok', 'failed') and new.expired_at is null and new.source_gone_at is null then return new; end if;
  if old.status = 'ok' and new.status in ('ok', 'expired')
     and (new.finished_at, new.key_id, new.sha256, new.source_sha256, new.bytes, new.error)
         is not distinct from (old.finished_at, old.key_id, old.sha256, old.source_sha256, old.bytes, old.error) then
    if new.status = 'ok' and old.source_gone_at is null and new.source_gone_at is not null and new.expired_at is null then return new; end if;
    if new.status = 'expired' and (new.source_gone_at, new.keep_until) is not distinct from (old.source_gone_at, old.keep_until)
       and old.keep_until is not null and old.keep_until <= public.il_today() then return new; end if;
  end if;
  raise exception 'backup_files: % → % is not allowed', old.status, new.status using errcode = '42501';
end $$;
revoke execute on function public.backup_files_guard() from public, anon, authenticated;
create or replace trigger backup_files_guard before update or delete on public.backup_files for each row execute function public.backup_files_guard();
create or replace trigger backup_files_no_truncate before truncate on public.backup_files for each statement execute function public.finance_append_only();

-- the server's table: RLS on, no policy, no browser role at all
alter table public.backup_files enable row level security;
revoke all on public.backup_files from public, anon, authenticated;

-- the files of a business with no live copy of their current version: [{bucket, name, source_id, etag, bytes}] oldest first.
-- Only a file whose upload finished (Storage filled its metadata). A copy "running" for more than 6 hours is not live (it
-- stopped): its file is due again, and backup_file_start fails that copy and starts a new one.
create or replace function public.backup_files_due(p_business uuid, p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare res jsonb;
begin
  if p_business is null or not exists (select 1 from public.businesses b where b.id = p_business) then
    raise exception 'backup_business: no such business' using errcode = 'P0002'; end if;
  if p_limit is null or p_limit < 1 or p_limit > 5000 then raise exception 'backup_page: limit 1 to 5000' using errcode = '22023'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('bucket', x.bucket_id, 'name', x.name, 'source_id', x.id, 'etag', x.etag, 'bytes', x.size)
                            order by x.created_at, x.bucket_id, x.name), '[]'::jsonb)
    into res
    from (select o.bucket_id, o.name, o.id, coalesce(o.metadata->>'eTag', '') as etag, (o.metadata->>'size') as size, o.created_at
            from storage.objects o
           where o.bucket_id = any (public.backup_file_buckets())
             and o.name like p_business::text || '/%' and o.metadata is not null
             and not exists (select 1 from public.backup_files f
                              where f.source_bucket = o.bucket_id and f.source_name = o.name and f.source_id = o.id
                                and f.source_etag = coalesce(o.metadata->>'eTag', '')
                                and (f.status = 'ok' or (f.status = 'running' and f.started_at >= now() - interval '6 hours')))
           order by o.created_at, o.bucket_id, o.name
           limit p_limit) x;
  return res;
end $$;

-- start a copy of one file: {id, object_path, status, created}. The same version again — the copy there is (a stuck one,
-- 6 hours old, failed first).
create or replace function public.backup_file_start(p_business uuid, p_bucket text, p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare o record; f public.backup_files; new_id uuid := gen_random_uuid(); path text; tag text;
begin
  if p_business is null or not exists (select 1 from public.businesses b where b.id = p_business) then
    raise exception 'backup_business: no such business' using errcode = 'P0002'; end if;
  if p_bucket is null or not (p_bucket = any (public.backup_file_buckets())) then
    raise exception 'backup_file: not a bucket of the backup' using errcode = '22023'; end if;
  if p_name is null or p_name not like p_business::text || '/%' then
    raise exception 'backup_file: not a file of this business' using errcode = '22023'; end if;
  select x.id, coalesce(x.metadata->>'eTag', '') as etag into o from storage.objects x where x.bucket_id = p_bucket and x.name = p_name;
  if not found then raise exception 'backup_file_missing: no such file' using errcode = 'P0002'; end if;
  tag := o.etag;
  perform pg_advisory_xact_lock(hashtextextended('backup_file:' || p_bucket || ':' || p_name, 0));
  update public.backup_files set status = 'failed', finished_at = now(), error = 'timeout: no answer within 6 hours'
   where source_bucket = p_bucket and source_name = p_name and status = 'running' and started_at < now() - interval '6 hours';
  select * into f from public.backup_files
   where source_bucket = p_bucket and source_name = p_name and source_id = o.id and source_etag = tag and status in ('running', 'ok');
  if found then return jsonb_build_object('id', f.id, 'object_path', f.object_path, 'status', f.status, 'created', false); end if;
  path := p_business::text || '/files/' || p_bucket || '/' || new_id::text || '.enc';
  insert into public.backup_files (id, business_id, source_bucket, source_name, source_id, source_etag, object_path)
  values (new_id, p_business, p_bucket, p_name, o.id, tag, path);
  return jsonb_build_object('id', new_id, 'object_path', path, 'status', 'running', 'created', true);
end $$;

-- the encrypted copy is in the bucket: the copy is ok
create or replace function public.backup_file_finish(p_id uuid, p_sha256 text, p_bytes bigint, p_key_id text, p_source_sha256 text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.backup_files;
begin
  select * into f from public.backup_files where id = p_id for update;
  if not found then raise exception 'backup_file_not_found' using errcode = 'P0002'; end if;
  if f.status <> 'running' then raise exception 'backup_file_not_running: %', f.status using errcode = '55000'; end if;
  if coalesce(p_sha256, '') !~ '^[0-9a-f]{64}$' or coalesce(p_bytes, 0) <= 0 or coalesce(p_key_id, '') !~ '^[A-Za-z0-9._:-]{1,64}$'
     or (p_source_sha256 is not null and p_source_sha256 !~ '^[0-9a-f]{64}$') then
    raise exception 'backup_file_finish: sha256 (64 hex), the size, the key id (and the source''s sha256, 64 hex, if given)' using errcode = '22023'; end if;
  if not exists (select 1 from storage.objects o where o.bucket_id = 'backups' and o.name = f.object_path) then
    raise exception 'backup_file_missing: upload % first', f.object_path using errcode = 'P0002'; end if;
  update public.backup_files set status = 'ok', finished_at = now(), sha256 = p_sha256, bytes = p_bytes, key_id = p_key_id, source_sha256 = p_source_sha256
   where id = f.id;
  return jsonb_build_object('id', f.id, 'status', 'ok', 'object_path', f.object_path);
end $$;

create or replace function public.backup_file_fail(p_id uuid, p_error text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.backup_files;
begin
  select * into f from public.backup_files where id = p_id for update;
  if not found then raise exception 'backup_file_not_found' using errcode = 'P0002'; end if;
  if f.status <> 'running' then return jsonb_build_object('id', f.id, 'status', f.status, 'changed', false); end if;
  update public.backup_files set status = 'failed', finished_at = now(), error = left(coalesce(nullif(btrim(p_error), ''), 'failed'), 500) where id = f.id;
  return jsonb_build_object('id', f.id, 'status', 'failed', 'changed', true, 'object_path', f.object_path);
end $$;

-- ok copies whose source (that version) is no longer in Storage: noted once, kept 12 more months. Returns how many. First,
-- copies "running" for more than 6 hours are failed (their object, if any, is then an orphan — backup_file_orphans), so the
-- file is copied again and the failure is counted.
create or replace function public.backup_files_mark_gone(p_limit int default 1000) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_limit is null or p_limit < 1 or p_limit > 10000 then raise exception 'backup_page: limit 1 to 10000' using errcode = '22023'; end if;
  update public.backup_files set status = 'failed', finished_at = now(), error = 'timeout: no answer within 6 hours'
   where id in (select g.id from public.backup_files g where g.status = 'running' and g.started_at < now() - interval '6 hours'
                 order by g.started_at, g.id limit p_limit);
  update public.backup_files f set source_gone_at = now(), keep_until = (public.il_today() + interval '12 months')::date
   where f.id in (select g.id from public.backup_files g
                   where g.status = 'ok' and g.source_gone_at is null
                     and not exists (select 1 from storage.objects o where o.bucket_id = g.source_bucket and o.name = g.source_name
                                       and o.id = g.source_id and coalesce(o.metadata->>'eTag', '') = g.source_etag)
                   order by g.started_at, g.id limit p_limit);
  get diagnostics n = row_count;
  return n;
end $$;

-- the copies that may go now: [{id, business_id, object_path, keep_until}]
create or replace function public.backup_files_expirable() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'business_id', f.business_id, 'object_path', f.object_path, 'keep_until', f.keep_until)
                            order by f.keep_until, f.id), '[]'::jsonb)
    from public.backup_files f
   where f.status = 'ok' and f.keep_until is not null and f.keep_until <= public.il_today();
$$;

-- the one way a file copy goes: refuses one whose source is still there or that is younger than its 12 months. Then (only
-- then) the server removes the object from Storage.
create or replace function public.backup_file_expire(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.backup_files;
begin
  select * into f from public.backup_files where id = p_id for update;
  if not found then raise exception 'backup_file_not_found' using errcode = 'P0002'; end if;
  if f.status = 'expired' then return jsonb_build_object('id', f.id, 'object_path', f.object_path, 'changed', false); end if;
  if f.status <> 'ok' or f.keep_until is null or f.keep_until > public.il_today() then
    raise exception 'backup_retention: the copy is kept while its file is there, and 12 months after (until %)', coalesce(f.keep_until::text, '—')
      using errcode = '55000';
  end if;
  update public.backup_files set status = 'expired', expired_at = now() where id = f.id;
  return jsonb_build_object('id', f.id, 'object_path', f.object_path, 'changed', true);
end $$;

-- file copies that are over (expired / failed) whose object may still be in Storage — the cron removes it (again)
create or replace function public.backup_file_orphans() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'business_id', f.business_id, 'status', f.status, 'object_path', f.object_path)
                            order by f.started_at, f.id), '[]'::jsonb)
    from public.backup_files f
   where f.status in ('expired', 'failed')
     and exists (select 1 from storage.objects o where o.bucket_id = 'backups' and o.name = f.object_path);
$$;

-- what is not copied yet (the admin's card): {business_id (null — every business), pending (stored files with no live copy of
-- their current version — as backup_files_due, a stale copy counted too), stale (copies "running" for more than 6 hours),
-- running, failed_7d (copies that failed in the last 7 days), oldest_pending_at}
create or replace function public.backup_files_pending(p_business uuid default null) returns jsonb
language sql stable security definer set search_path = public as $$
  with o as (
    select x.created_at from storage.objects x
     where x.bucket_id = any (public.backup_file_buckets()) and x.metadata is not null
       and x.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
       and (p_business is null or x.name like p_business::text || '/%')
       and exists (select 1 from public.businesses b where b.id::text = left(x.name, 36))
       and not exists (select 1 from public.backup_files f
                        where f.source_bucket = x.bucket_id and f.source_name = x.name and f.source_id = x.id
                          and f.source_etag = coalesce(x.metadata->>'eTag', '')
                          and (f.status = 'ok' or (f.status = 'running' and f.started_at >= now() - interval '6 hours'))))
  select jsonb_build_object(
    'business_id', p_business,
    'pending', (select count(*) from o),
    'oldest_pending_at', (select min(o.created_at) from o),
    'stale', (select count(*) from public.backup_files f where f.status = 'running' and f.started_at < now() - interval '6 hours'
                and (p_business is null or f.business_id = p_business)),
    'running', (select count(*) from public.backup_files f where f.status = 'running' and f.started_at >= now() - interval '6 hours'
                and (p_business is null or f.business_id = p_business)),
    'failed_7d', (select count(*) from public.backup_files f where f.status = 'failed' and f.finished_at > now() - interval '7 days'
                and (p_business is null or f.business_id = p_business)));
$$;

-- ============================================================================================================================
-- 1e. Storage (6900's storage_objects_keep, the same): a backup object goes only to the path of a running run — or, from 9200,
--     of a running file copy — and is removed only after its run / copy expired or failed. Other buckets — untouched.
-- ============================================================================================================================
create or replace function public.storage_objects_keep() returns trigger
language plpgsql security definer set search_path = public as $$
declare same boolean;
begin
  if tg_op = 'INSERT' then
    if new.bucket_id = 'delivered-documents' and not exists (select 1 from public.document_deliveries v
         where new.name = v.business_id::text || '/' || v.document_id::text || '/' || v.id::text || '.pdf') then
      raise exception 'stored_file_path: a delivered document goes to <business>/<document>/<delivery>.pdf of a recorded delivery' using errcode = '42501';
    end if;
    if new.bucket_id = 'backups' and not exists (select 1 from public.backup_runs r where r.object_path = new.name and r.status = 'running')
       and not exists (select 1 from public.backup_files f where f.object_path = new.name and f.status = 'running') then
      raise exception 'stored_file_path: a backup goes to the path of a running backup run' using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.bucket_id not in ('delivered-documents', 'backups') and new.bucket_id not in ('delivered-documents', 'backups') then return new; end if;
    -- only Storage's own bookkeeping of a file just written (its metadata filled once, the access time)
    same := (to_jsonb(new) - 'metadata' - 'user_metadata' - 'updated_at' - 'last_accessed_at' - 'path_tokens')
          = (to_jsonb(old) - 'metadata' - 'user_metadata' - 'updated_at' - 'last_accessed_at' - 'path_tokens');
    if same and (old.metadata is null or new.metadata is not distinct from old.metadata) then return new; end if;
    raise exception 'stored_file_locked: a delivered document or a backup is never replaced' using errcode = '42501';
  end if;
  -- DELETE
  if old.bucket_id = 'delivered-documents' then
    raise exception 'stored_file_locked: a delivered document is kept as it was delivered' using errcode = '42501';
  end if;
  if old.bucket_id = 'backups' and not exists (select 1 from public.backup_runs r where r.object_path = old.name and r.status in ('expired', 'failed'))
     and not exists (select 1 from public.backup_files f where f.object_path = old.name and f.status in ('expired', 'failed')) then
    raise exception 'stored_file_locked: a backup is removed only after backup_expire' using errcode = '42501';
  end if;
  return old;
end $$;
revoke execute on function public.storage_objects_keep() from public, anon, authenticated, service_role;

-- ============================================================================================================================
-- 1f. restore drills (תקנה 18): what was restored, when, by whom, and whether it matched — append-only, the server only
-- ============================================================================================================================
create table if not exists public.backup_restore_checks (
  id          uuid primary key default gen_random_uuid(),
  run_id      uuid not null,                                             -- a backup_runs id (no FK: checked by backup_restore_check_add)
  business_id uuid references public.businesses on delete restrict,      -- the run's (null: a run of every business)
  checked_at  timestamptz not null default clock_timestamp(),
  checked_by  uuid,                                                      -- the super admin who approved / ran it (no FK: stays a record)
  ok          boolean not null,
  details     jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object' and pg_column_size(details) <= 20000),
  error       text not null default '' check (length(error) <= 500)
);
create index if not exists backup_restore_checks_at_idx on public.backup_restore_checks (checked_at desc);
create or replace trigger backup_restore_checks_append_only before update or delete on public.backup_restore_checks
  for each row execute function public.finance_append_only();
create or replace trigger backup_restore_checks_no_truncate before truncate on public.backup_restore_checks
  for each statement execute function public.finance_append_only();
alter table public.backup_restore_checks enable row level security;
revoke all on public.backup_restore_checks from public, anon, authenticated;

-- record a drill of an ok (or since expired) run: {id, checked_at}. details — counts and hashes only, never content.
create or replace function public.backup_restore_check_add(p_run uuid, p_ok boolean, p_details jsonb default '{}'::jsonb, p_by uuid default null,
  p_error text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare r public.backup_runs; new_id uuid; at timestamptz;
begin
  select * into r from public.backup_runs where id = p_run;
  if not found then raise exception 'backup_run_not_found' using errcode = 'P0002'; end if;
  if r.status not in ('ok', 'expired') then raise exception 'backup_run_not_ok: %', r.status using errcode = '55000'; end if;
  if p_ok is null then raise exception 'backup_restore_check: ok or not' using errcode = '22023'; end if;
  if p_details is not null and jsonb_typeof(p_details) <> 'object' then raise exception 'backup_restore_check: details is an object' using errcode = '22023'; end if;
  insert into public.backup_restore_checks (run_id, business_id, checked_by, ok, details, error)
  values (r.id, r.business_id, p_by, p_ok, coalesce(p_details, '{}'::jsonb), left(coalesce(p_error, ''), 500))
  returning id, checked_at into new_id, at;
  return jsonb_build_object('id', new_id, 'checked_at', at);
end $$;

-- the last drills: {last_at, last_ok, last_ok_at, last_ok_run, days_since_ok (null: never), checks_365d}
create or replace function public.backup_restore_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'last_at', (select max(c.checked_at) from public.backup_restore_checks c),
    'last_ok', (select c.ok from public.backup_restore_checks c order by c.checked_at desc, c.id limit 1),
    'last_ok_at', (select max(c.checked_at) from public.backup_restore_checks c where c.ok),
    'last_ok_run', (select c.run_id from public.backup_restore_checks c where c.ok order by c.checked_at desc, c.id limit 1),
    'days_since_ok', (select public.il_today() - (max(c.checked_at) at time zone 'Asia/Jerusalem')::date from public.backup_restore_checks c where c.ok),
    'checks_365d', (select count(*) from public.backup_restore_checks c where c.checked_at > now() - interval '365 days'));
$$;

-- ============================================================================================================================
-- 2. the links' second factor: /hc (declaration_copy_links), /f (form101_requests), /join (member_invites)
-- ============================================================================================================================
do $$
declare t text;
begin
  foreach t in array array['declaration_copy_links', 'form101_requests', 'member_invites'] loop
    execute format('alter table public.%I add column if not exists factor_kind text', t);
    execute format('alter table public.%I add column if not exists factor_hash text', t);
    execute format('alter table public.%I add column if not exists failed_attempts int not null default 0', t);
    execute format('alter table public.%I add column if not exists locked_at timestamptz', t);
    execute format('alter table public.%I add column if not exists open_count int not null default 0', t);
    if not exists (select 1 from pg_constraint where conrelid = ('public.' || t)::regclass and conname = t || '_factor_check') then
      execute format('alter table public.%I add constraint %I check ((factor_kind is null or factor_kind = ''phone4'')'
        || ' and (factor_hash is null or factor_hash ~ ''^[0-9a-f]{64}$'') and ((factor_kind is null) = (factor_hash is null))'
        || ' and failed_attempts between 0 and 5 and (locked_at is null or failed_attempts = 5))', t, t || '_factor_check');
    end if;
    -- the copy links have theirs (8900: declaration_copy_links_open_count_check)
    if not exists (select 1 from pg_constraint where conrelid = ('public.' || t)::regclass and conname = t || '_open_count_check') then
      execute format('alter table public.%I add constraint %I check (open_count >= 0)', t, t || '_open_count_check');
    end if;
  end loop;
end $$;
comment on column public.declaration_copy_links.factor_hash is
  '9200: sha-256 hex of token_hash || '':'' || factor_kind || '':'' || the last 4 digits of the phone the link was sent to — never the phone itself.';

-- the answer as it is compared: phone4 — the last 4 digits of whatever was typed (4 digits or the whole number). null: not an
-- answer (fewer than 4 digits), or a factor that is not phone4 (there is no other).
create or replace function public.link_factor_norm(p_factor text, p_value text) returns text
language sql immutable set search_path = public as $$
  select case p_factor
    when 'phone4' then (select case when length(d) >= 4 then right(d, 4) end from (select regexp_replace(coalesce(p_value, ''), '[^0-9]', '', 'g') as d) x)
  end;
$$;

create or replace function public.link_factor_hash(p_token_hash text, p_factor text, p_value text) returns text
language sql immutable set search_path = public as $$
  select case when public.link_factor_norm(p_factor, p_value) is not null and p_token_hash is not null
    then encode(sha256(convert_to(p_token_hash || ':' || p_factor || ':' || public.link_factor_norm(p_factor, p_value), 'UTF8')), 'hex') end;
$$;

-- where the factor of a link comes from (the phone it is sent to): (factor, value) — both null when there is none (then the
-- server sets it — link_factor_set — with the number the staff typed; there is no email factor)
create or replace function public.link_factor_source(p_kind text, p_business uuid, p_ref uuid, p_phone text default null,
  out factor text, out value text)
language plpgsql stable security definer set search_path = public as $$
declare ph text;
begin
  if p_kind = 'hc' then
    select l.phone into ph from public.leads l where l.id = p_ref and l.business_id = p_business;
  elsif p_kind = 'f101' then
    select e.phone into ph from public.employees e where e.id = p_ref and e.business_id = p_business;
  elsif p_kind = 'join' then
    ph := p_phone;
  end if;
  if public.link_factor_norm('phone4', ph) is not null then factor := 'phone4'; value := ph; return; end if;
  factor := null; value := null;
end $$;

-- a new link: its factor from the phone it is sent to (unless the server set one)
create or replace function public.link_factor_fill() returns trigger
language plpgsql security definer set search_path = public as $$
declare s record;
begin
  if new.factor_hash is not null then return new; end if;
  if tg_table_name = 'declaration_copy_links' then
    select * into s from public.link_factor_source('hc', new.business_id, new.lead_id);
  elsif tg_table_name = 'form101_requests' then
    select * into s from public.link_factor_source('f101', new.business_id, new.employee_id);
  else
    select * into s from public.link_factor_source('join', new.business_id, null, new.phone);
  end if;
  if s.factor is not null then
    new.factor_kind := s.factor;
    new.factor_hash := public.link_factor_hash(new.token_hash, s.factor, s.value);
  end if;
  return new;
end $$;
revoke execute on function public.link_factor_fill() from public, anon, authenticated, service_role;
create or replace trigger b_link_factor_fill before insert on public.declaration_copy_links for each row execute function public.link_factor_fill();
create or replace trigger b_link_factor_fill before insert on public.form101_requests for each row execute function public.link_factor_fill();
create or replace trigger b_link_factor_fill before insert on public.member_invites for each row execute function public.link_factor_fill();

-- a new form 101 link lives at most 7 days (the owner, 24.12.2026; it was 30 in the app) — the links already there keep theirs
create or replace function public.form101_request_week() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.expires_at > now() + interval '7 days' then new.expires_at := now() + interval '7 days'; end if;
  return new;
end $$;
revoke execute on function public.form101_request_week() from public, anon, authenticated, service_role;
create or replace trigger b_form101_request_week before insert on public.form101_requests for each row execute function public.form101_request_week();

-- the server sets the factor itself: a link to someone with no phone on the card (the staff typed the number it was sent to),
-- or one sent to another number. Right after the link is made, or any time before its first answer and opening.
-- p_factor 'phone4' only; p_value — the whole number (or at least its last 4 digits); only the hash is kept.
-- {ok: true, factor} or {ok: false, reason: 'bad_value' | 'not_found_or_used'}.
create or replace function public.link_factor_set(p_kind text, p_token_hash text, p_factor text, p_value text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare h text; n int;
begin
  if coalesce(p_kind, '') not in ('hc', 'f101', 'join') then raise exception 'link_factor: kind hc / f101 / join' using errcode = '22023'; end if;
  if coalesce(p_factor, '') <> 'phone4' then
    raise exception 'link_factor: factor phone4 (the phone the link was sent to)' using errcode = '22023'; end if;
  if coalesce(p_token_hash, '') !~ '^[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'reason', 'not_found_or_used'); end if;
  h := public.link_factor_hash(p_token_hash, p_factor, p_value);
  if h is null then return jsonb_build_object('ok', false, 'reason', 'bad_value'); end if;
  if p_kind = 'hc' then
    update public.declaration_copy_links set factor_kind = p_factor, factor_hash = h
     where token_hash = p_token_hash and failed_attempts = 0 and open_count = 0 and locked_at is null;
  elsif p_kind = 'f101' then
    update public.form101_requests set factor_kind = p_factor, factor_hash = h
     where token_hash = p_token_hash and failed_attempts = 0 and open_count = 0 and locked_at is null;
  else
    update public.member_invites set factor_kind = p_factor, factor_hash = h
     where token_hash = p_token_hash and failed_attempts = 0 and open_count = 0 and locked_at is null;
  end if;
  get diagnostics n = row_count;
  if n = 0 then return jsonb_build_object('ok', false, 'reason', 'not_found_or_used'); end if;
  return jsonb_build_object('ok', true, 'factor', p_factor);
end $$;

-- the check, in one step (the link's row locked): what the link is, and — with an answer — whether it is right.
--   p_answer null: nothing counted — {result: 'ask', factor, attempts_left} (or the link's state).
--   results: not_found · locked · used · revoked · expired · exhausted (/hc, 10 openings) · no_factor (no phone to ask about —
--   the link does not open until the server sets one) · bad_answer (fewer than 4 digits — not counted) · wrong (counted; the
--   5th locks — 'locked') · ok.
--   ok counts one opening (open_count; /hc — opened_at the first time; /f — sent → opened).
--   Always: {result, kind, factor, attempts_left, opens_left (/hc only, else null)}; ok also: id, business_id, open_count.
create or replace function public.link_factor_check(p_kind text, p_token_hash text, p_answer text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  max_tries constant int := 5; max_opens constant int := 10;
  r record; st text; fk text; fh text; s record; opens_left int; tries int; out jsonb;
begin
  if coalesce(p_kind, '') not in ('hc', 'f101', 'join') then raise exception 'link_factor: kind hc / f101 / join' using errcode = '22023'; end if;
  if coalesce(p_token_hash, '') !~ '^[0-9a-f]{64}$' then return jsonb_build_object('result', 'not_found', 'kind', p_kind); end if;
  if p_kind = 'hc' then
    select l.id, l.business_id, l.lead_id as ref, null::text as phone, l.token_hash, l.factor_kind, l.factor_hash,
           l.failed_attempts, l.locked_at, l.open_count,
           case when l.expires_at <= now() then 'expired' end as state
      into r from public.declaration_copy_links l where l.token_hash = p_token_hash for update;
  elsif p_kind = 'f101' then
    select q.id, q.business_id, q.employee_id as ref, null::text as phone, q.token_hash, q.factor_kind, q.factor_hash,
           q.failed_attempts, q.locked_at, q.open_count,
           case when q.status = 'submitted' then 'used' when q.status = 'cancelled' then 'revoked'
                when q.status = 'expired' or q.expires_at <= now() then 'expired' end as state
      into r from public.form101_requests q where q.token_hash = p_token_hash for update;
  else
    select i.id, i.business_id, null::uuid as ref, i.phone, i.token_hash, i.factor_kind, i.factor_hash,
           i.failed_attempts, i.locked_at, i.open_count,
           case when i.used_at is not null then 'used' when i.revoked_at is not null then 'revoked' when i.expires_at <= now() then 'expired' end as state
      into r from public.member_invites i where i.token_hash = p_token_hash for update;
  end if;
  if not found then return jsonb_build_object('result', 'not_found', 'kind', p_kind); end if;

  fk := r.factor_kind; fh := r.factor_hash;
  if fh is null then   -- a link made before 9200: the factor from where it was sent
    select * into s from public.link_factor_source(p_kind, r.business_id, r.ref, r.phone);
    if s.factor is not null then fk := s.factor; fh := public.link_factor_hash(r.token_hash, s.factor, s.value); end if;
  end if;
  tries := greatest(max_tries - r.failed_attempts, 0);
  opens_left := case when p_kind = 'hc' then greatest(max_opens - r.open_count, 0) end;
  out := jsonb_build_object('kind', p_kind, 'factor', fk, 'attempts_left', tries, 'opens_left', opens_left);

  if r.locked_at is not null then return out || jsonb_build_object('result', 'locked', 'attempts_left', 0); end if;
  if r.state is not null then return out || jsonb_build_object('result', r.state); end if;
  if p_kind = 'hc' and r.open_count >= max_opens then return out || jsonb_build_object('result', 'exhausted'); end if;
  if fh is null then return out || jsonb_build_object('result', 'no_factor'); end if;
  if p_answer is null then return out || jsonb_build_object('result', 'ask'); end if;
  if public.link_factor_norm(fk, p_answer) is null then return out || jsonb_build_object('result', 'bad_answer'); end if;

  if public.link_factor_hash(r.token_hash, fk, p_answer) is distinct from fh then
    tries := tries - 1;
    if p_kind = 'hc' then
      update public.declaration_copy_links set failed_attempts = failed_attempts + 1,
             locked_at = case when failed_attempts + 1 >= max_tries then now() end where id = r.id;
    elsif p_kind = 'f101' then
      update public.form101_requests set failed_attempts = failed_attempts + 1,
             locked_at = case when failed_attempts + 1 >= max_tries then now() end where id = r.id;
    else
      update public.member_invites set failed_attempts = failed_attempts + 1,
             locked_at = case when failed_attempts + 1 >= max_tries then now() end where id = r.id;
    end if;
    return out || jsonb_build_object('result', case when tries <= 0 then 'locked' else 'wrong' end, 'attempts_left', greatest(tries, 0));
  end if;

  if p_kind = 'hc' then
    update public.declaration_copy_links set open_count = open_count + 1, opened_at = coalesce(opened_at, now()) where id = r.id;
    opens_left := opens_left - 1;
  elsif p_kind = 'f101' then
    update public.form101_requests set open_count = open_count + 1, status = case when status = 'sent' then 'opened' else status end where id = r.id;
  else
    update public.member_invites set open_count = open_count + 1 where id = r.id;
  end if;
  return out || jsonb_build_object('result', 'ok', 'id', r.id, 'business_id', r.business_id, 'open_count', r.open_count + 1, 'opens_left', opens_left);
end $$;

-- ============================================================================================================================
-- 3. AI caps: $ per business per month (default 20, the super admin may change one business's), $ for the platform (150)
-- ============================================================================================================================
create table if not exists public.ai_spend_settings (
  id                       boolean primary key default true check (id),
  platform_monthly_cap_usd numeric(12, 2) not null default 150 check (platform_monthly_cap_usd > 0),
  business_monthly_cap_usd numeric(12, 2) not null default 20 check (business_monthly_cap_usd > 0),
  alert_pct                int not null default 80 check (alert_pct between 1 and 99),
  updated_at               timestamptz not null default now(),
  updated_by               uuid
);
insert into public.ai_spend_settings (id) values (true) on conflict (id) do nothing;
alter table public.ai_spend_settings enable row level security;
revoke all on public.ai_spend_settings from public, anon, authenticated;

create table if not exists public.ai_business_caps (
  business_id     uuid primary key references public.businesses on delete cascade,
  monthly_cap_usd numeric(12, 2) check (monthly_cap_usd is null or (monthly_cap_usd > 0 and monthly_cap_usd <= 100000)),   -- null: the default
  note            text not null default '' check (length(note) <= 300),
  set_by          uuid,
  set_at          timestamptz not null default now()
);
alter table public.ai_business_caps enable row level security;
revoke all on public.ai_business_caps from public, anon, authenticated;

create table if not exists public.ai_spend_alerts (
  id          uuid primary key default gen_random_uuid(),
  scope       text not null check (scope in ('business', 'platform')),
  business_id uuid references public.businesses on delete cascade,
  month       text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),   -- in Israel
  level       int not null check (level in (80, 100)),
  spent_usd   numeric(14, 6) not null default 0,
  cap_usd     numeric(12, 2) not null default 0,
  sent_at     timestamptz not null default now(),
  check ((scope = 'platform') = (business_id is null))
);
create unique index if not exists ai_spend_alerts_once_uq on public.ai_spend_alerts
  (scope, coalesce(business_id, '00000000-0000-0000-0000-000000000000'::uuid), month, level);
alter table public.ai_spend_alerts enable row level security;
revoke all on public.ai_spend_alerts from public, anon, authenticated;

create index if not exists ai_gen_business_created_idx on public.ai_generations (business_id, created_at);

-- this month's spend: dollars of the ledger (as the super admin's costs screen — actual, else estimated; not cancelled).
-- A business's spend leaves out the super admin's benchmark runs (meta.benchmark); the platform's counts everything.
create or replace function public.ai_spend_month(p_business uuid, p_at timestamptz default now()) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(coalesce(g.actual_cost_usd, g.estimated_cost_usd, 0)), 0)
    from public.ai_generations g
   where g.created_at >= (date_trunc('month', p_at at time zone 'Asia/Jerusalem') at time zone 'Asia/Jerusalem')
     and g.created_at <  ((date_trunc('month', p_at at time zone 'Asia/Jerusalem') + interval '1 month') at time zone 'Asia/Jerusalem')
     and g.status is distinct from 'cancelled'
     and (p_business is null or (g.business_id = p_business
          and coalesce(g.meta->'benchmark', 'false'::jsonb) in ('false'::jsonb, 'null'::jsonb, '0'::jsonb, '""'::jsonb)));
$$;

-- a call in flight: its estimate, counted by ai_spend_check for 10 minutes or until released (when its ledger row is there).
-- The server's table; a row is only ever released (released_at, once). Old rows may be cleared from the SQL Editor.
create table if not exists public.ai_spend_holds (
  id          uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses on delete cascade,     -- null: a call of no business (the platform only)
  usd         numeric(12, 6) not null check (usd > 0 and usd <= 100000),
  created_at  timestamptz not null default clock_timestamp(),
  released_at timestamptz,
  check (released_at is null or released_at >= created_at)
);
create index if not exists ai_spend_holds_created_idx on public.ai_spend_holds (created_at);
create index if not exists ai_spend_holds_business_idx on public.ai_spend_holds (business_id, created_at);
alter table public.ai_spend_holds enable row level security;
revoke all on public.ai_spend_holds from public, anon, authenticated;

-- may a new AI call run for this business now? The ledger is read first (it changes only when a call ends), then one short
-- lock for every check: the holds of the calls in flight, the decision, and — an allowed call with an estimate — its hold.
-- p_estimate_usd: what the call is expected to cost (0 — just "is there room", no hold). Allowed when spent + held < cap and
-- spent + held + estimate <= cap, for the business and for the platform. p_business null: the platform only.
-- A hold counts 10 minutes, or until released — and one released after the ledger was read still counts (its ledger row may
-- be after the read), so a call is never counted as nothing.
-- {allowed, reason (null | 'business_cap' | 'platform_cap'), month, alert_pct, hold_id (null: no hold),
--  business: {id, spent, held, cap, pct, custom} | null, platform: {spent, held, cap, pct}, alerts_due: [{scope, level, business_id}]}
-- spent / pct / the alerts — the ledger only (what was spent); held — the calls in flight.
create or replace function public.ai_spend_check(p_business uuid, p_estimate_usd numeric default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cfg public.ai_spend_settings; est numeric := round(greatest(coalesce(p_estimate_usd, 0), 0), 6);
  mon text := to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM');
  t0 timestamptz := clock_timestamp();
  b_spent numeric; b_cap numeric; b_custom boolean := false; b_held numeric := 0; p_spent numeric; p_cap numeric; p_held numeric;
  why text; due jsonb := '[]'::jsonb; biz jsonb; hold uuid;
begin
  select * into cfg from public.ai_spend_settings where id;
  p_cap := coalesce(cfg.platform_monthly_cap_usd, 150);
  -- the ledger, outside the lock
  p_spent := round(public.ai_spend_month(null), 6);
  if p_business is not null then
    select c.monthly_cap_usd into b_cap from public.ai_business_caps c where c.business_id = p_business;
    b_custom := b_cap is not null;
    b_cap := coalesce(b_cap, cfg.business_monthly_cap_usd, 20);
    b_spent := round(public.ai_spend_month(p_business), 6);
  end if;
  -- the lock: only the holds (a few rows of the last 10 minutes), the decision and the new hold
  perform pg_advisory_xact_lock(hashtextextended('ai_spend', 0));
  select coalesce(sum(h.usd), 0), coalesce(sum(h.usd) filter (where h.business_id = p_business), 0) into p_held, b_held
    from public.ai_spend_holds h
   where h.created_at > clock_timestamp() - interval '10 minutes' and (h.released_at is null or h.released_at > t0);
  if p_business is not null and not (b_spent + b_held < b_cap and b_spent + b_held + est <= b_cap) then why := 'business_cap'; end if;
  if why is null and not (p_spent + p_held < p_cap and p_spent + p_held + est <= p_cap) then why := 'platform_cap'; end if;
  if why is null and est > 0 then
    insert into public.ai_spend_holds (business_id, usd) values (p_business, est) returning id into hold;
  end if;
  -- the alerts (the ledger only)
  if p_business is not null then
    biz := jsonb_build_object('id', p_business, 'spent', b_spent, 'held', b_held, 'cap', b_cap, 'pct', round(100 * b_spent / b_cap, 1), 'custom', b_custom);
    if b_spent >= b_cap and not exists (select 1 from public.ai_spend_alerts a where a.scope = 'business' and a.business_id = p_business and a.month = mon and a.level = 100) then
      due := due || jsonb_build_array(jsonb_build_object('scope', 'business', 'level', 100, 'business_id', p_business));
    elsif b_spent >= b_cap * coalesce(cfg.alert_pct, 80) / 100.0
      and not exists (select 1 from public.ai_spend_alerts a where a.scope = 'business' and a.business_id = p_business and a.month = mon and a.level = 80) then
      due := due || jsonb_build_array(jsonb_build_object('scope', 'business', 'level', 80, 'business_id', p_business));
    end if;
  end if;
  if p_spent >= p_cap and not exists (select 1 from public.ai_spend_alerts a where a.scope = 'platform' and a.month = mon and a.level = 100) then
    due := due || jsonb_build_array(jsonb_build_object('scope', 'platform', 'level', 100, 'business_id', null));
  elsif p_spent >= p_cap * coalesce(cfg.alert_pct, 80) / 100.0
    and not exists (select 1 from public.ai_spend_alerts a where a.scope = 'platform' and a.month = mon and a.level = 80) then
    due := due || jsonb_build_array(jsonb_build_object('scope', 'platform', 'level', 80, 'business_id', null));
  end if;
  return jsonb_build_object('allowed', why is null, 'reason', why, 'month', mon, 'alert_pct', coalesce(cfg.alert_pct, 80), 'hold_id', hold,
    'business', biz, 'platform', jsonb_build_object('spent', p_spent, 'held', p_held, 'cap', p_cap, 'pct', round(100 * p_spent / p_cap, 1)),
    'alerts_due', due);
end $$;

-- a call is over (its ledger row is there, or it never ran): its hold no longer counts. {id, released (this call released it),
-- found}. Idempotent; an unknown or null id — {found: false}.
create or replace function public.ai_spend_release(p_hold uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if p_hold is null then return jsonb_build_object('id', null, 'released', false, 'found', false); end if;
  update public.ai_spend_holds set released_at = greatest(clock_timestamp(), created_at) where id = p_hold and released_at is null;
  get diagnostics n = row_count;
  return jsonb_build_object('id', p_hold, 'released', n > 0, 'found', n > 0 or exists (select 1 from public.ai_spend_holds h where h.id = p_hold));
end $$;

-- the super admin's screen: every business's spend and cap in one read, no lock. p_month 'YYYY-MM' in Israel (null — this
-- month; the holds only count in this month).
-- {month, alert_pct, default_cap, platform: {spent, held, cap, pct}, businesses: [{id, name, spent, held, cap, custom, pct}]}
-- (spent as ai_spend_month: actual else estimated, not cancelled; a business's leaves out the benchmark runs)
create or replace function public.ai_spend_overview(p_month text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  mon text := coalesce(p_month, to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM'));
  m0 timestamptz; m1 timestamptz; this_month boolean; cfg public.ai_spend_settings; res jsonb;
begin
  if mon !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then raise exception 'ai_spend_overview: month YYYY-MM' using errcode = '22023'; end if;
  m0 := (mon || '-01')::timestamp at time zone 'Asia/Jerusalem';
  m1 := ((mon || '-01')::timestamp + interval '1 month') at time zone 'Asia/Jerusalem';
  this_month := mon = to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM');
  select * into cfg from public.ai_spend_settings where id;
  with g as (
    select g.business_id, coalesce(g.actual_cost_usd, g.estimated_cost_usd, 0) as usd,
           coalesce(g.meta->'benchmark', 'false'::jsonb) in ('false'::jsonb, 'null'::jsonb, '0'::jsonb, '""'::jsonb) as counted
      from public.ai_generations g
     where g.created_at >= m0 and g.created_at < m1 and g.status is distinct from 'cancelled'),
  h as (
    select h.business_id, h.usd from public.ai_spend_holds h
     where this_month and h.released_at is null and h.created_at > clock_timestamp() - interval '10 minutes'),
  per as (
    select b.id, b.name, b.created_at, round(coalesce(gs.usd, 0), 6) as spent, round(coalesce(hs.usd, 0), 6) as held, c.monthly_cap_usd as custom_cap
      from public.businesses b
      left join (select g.business_id, sum(g.usd) as usd from g where g.counted group by g.business_id) gs on gs.business_id = b.id
      left join (select h.business_id, sum(h.usd) as usd from h group by h.business_id) hs on hs.business_id = b.id
      left join public.ai_business_caps c on c.business_id = b.id)
  select jsonb_build_object(
    'month', mon, 'alert_pct', coalesce(cfg.alert_pct, 80), 'default_cap', coalesce(cfg.business_monthly_cap_usd, 20),
    'platform', (select jsonb_build_object('spent', s.spent, 'held', s.held, 'cap', s.cap, 'pct', round(100 * s.spent / s.cap, 1))
                   from (select round(coalesce((select sum(g.usd) from g), 0), 6) as spent, round(coalesce((select sum(h.usd) from h), 0), 6) as held,
                                coalesce(cfg.platform_monthly_cap_usd, 150) as cap) s),
    'businesses', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'spent', p.spent, 'held', p.held,
                     'cap', coalesce(p.custom_cap, cfg.business_monthly_cap_usd, 20), 'custom', p.custom_cap is not null,
                     'pct', round(100 * p.spent / coalesce(p.custom_cap, cfg.business_monthly_cap_usd, 20), 1))
                     order by p.spent desc, p.created_at, p.id) from per p), '[]'::jsonb))
    into res;
  return res;
end $$;

-- an alert is sent once per scope, month and level: true — this call took it (send now); false — it was sent already
create or replace function public.ai_spend_alert_claim(p_scope text, p_business uuid, p_month text, p_level int) returns boolean
language plpgsql security definer set search_path = public as $$
declare got uuid; cap numeric; spent numeric; cfg public.ai_spend_settings;
begin
  if coalesce(p_scope, '') not in ('business', 'platform') or (p_scope = 'business') <> (p_business is not null)
     or coalesce(p_month, '') !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' or coalesce(p_level, 0) not in (80, 100) then
    raise exception 'ai_spend_alert: scope business (with its id) / platform, month YYYY-MM, level 80 / 100' using errcode = '22023'; end if;
  select * into cfg from public.ai_spend_settings where id;
  if p_scope = 'business' then
    select coalesce(c.monthly_cap_usd, cfg.business_monthly_cap_usd, 20) into cap from public.ai_business_caps c where c.business_id = p_business;
    cap := coalesce(cap, cfg.business_monthly_cap_usd, 20);
  else
    cap := coalesce(cfg.platform_monthly_cap_usd, 150);
  end if;
  spent := case when p_month = to_char(now() at time zone 'Asia/Jerusalem', 'YYYY-MM')
                then public.ai_spend_month(case when p_scope = 'business' then p_business end) else 0 end;
  insert into public.ai_spend_alerts (scope, business_id, month, level, spent_usd, cap_usd)
  values (p_scope, p_business, p_month, p_level, round(spent, 6), cap)
  on conflict do nothing
  returning id into got;
  return got is not null;
end $$;

-- the super admin sets one business's monthly cap (null — back to the default). The route checks the super admin; here — the
-- server only. {business_id, cap (the one in force), custom}
create or replace function public.ai_cap_set(p_business uuid, p_cap_usd numeric, p_by uuid default null, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare cfg public.ai_spend_settings;
begin
  if p_business is null or not exists (select 1 from public.businesses b where b.id = p_business) then
    raise exception 'ai_cap: no such business' using errcode = 'P0002'; end if;
  if p_cap_usd is not null and (p_cap_usd <= 0 or p_cap_usd > 100000) then
    raise exception 'ai_cap: more than 0 and up to 100000 dollars (or null — the default)' using errcode = '22023'; end if;
  insert into public.ai_business_caps (business_id, monthly_cap_usd, note, set_by, set_at)
  values (p_business, round(p_cap_usd, 2), left(coalesce(p_note, ''), 300), p_by, now())
  on conflict (business_id) do update set monthly_cap_usd = excluded.monthly_cap_usd, note = excluded.note, set_by = excluded.set_by, set_at = excluded.set_at;
  select * into cfg from public.ai_spend_settings where id;
  return jsonb_build_object('business_id', p_business, 'cap', coalesce(round(p_cap_usd, 2), cfg.business_monthly_cap_usd, 20), 'custom', p_cap_usd is not null);
end $$;

-- ============================================================================================================================
-- 4. who may call what: the server only (service role); the helpers — nobody directly. (The seven replaced functions of 6900
--    keep their grants: create or replace does not change them.)
-- ============================================================================================================================
revoke execute on function public.backup_tables_personal(), public.backup_counts_fit(text, jsonb), public.backup_due_personal(date),
  public.backup_run_finish_sealed(uuid, text, bigint, jsonb, text), public.backup_file_buckets(),
  public.backup_files_due(uuid, int), public.backup_file_start(uuid, text, text), public.backup_file_finish(uuid, text, bigint, text, text),
  public.backup_file_fail(uuid, text), public.backup_files_mark_gone(int), public.backup_files_expirable(), public.backup_file_expire(uuid),
  public.backup_file_orphans(), public.backup_files_pending(uuid), public.backup_restore_check_add(uuid, boolean, jsonb, uuid, text),
  public.backup_restore_status(),
  public.link_factor_norm(text, text), public.link_factor_hash(text, text, text), public.link_factor_source(text, uuid, uuid, text),
  public.link_factor_set(text, text, text, text), public.link_factor_check(text, text, text),
  public.ai_spend_month(uuid, timestamptz), public.ai_spend_check(uuid, numeric), public.ai_spend_release(uuid), public.ai_spend_overview(text),
  public.ai_spend_alert_claim(text, uuid, text, int), public.ai_cap_set(uuid, numeric, uuid, text)
  from public, anon, authenticated;
grant execute on function public.backup_tables_personal(), public.backup_due_personal(date),
  public.backup_run_finish_sealed(uuid, text, bigint, jsonb, text), public.backup_file_buckets(),
  public.backup_files_due(uuid, int), public.backup_file_start(uuid, text, text), public.backup_file_finish(uuid, text, bigint, text, text),
  public.backup_file_fail(uuid, text), public.backup_files_mark_gone(int), public.backup_files_expirable(), public.backup_file_expire(uuid),
  public.backup_file_orphans(), public.backup_files_pending(uuid), public.backup_restore_check_add(uuid, boolean, jsonb, uuid, text),
  public.backup_restore_status(),
  public.link_factor_set(text, text, text, text), public.link_factor_check(text, text, text),
  public.ai_spend_check(uuid, numeric), public.ai_spend_release(uuid), public.ai_spend_overview(text),
  public.ai_spend_alert_claim(text, uuid, text, int), public.ai_cap_set(uuid, numeric, uuid, text)
  to service_role;
revoke execute on function public.backup_counts_fit(text, jsonb), public.link_factor_norm(text, text), public.link_factor_hash(text, text, text),
  public.link_factor_source(text, uuid, uuid, text), public.ai_spend_month(uuid, timestamptz) from service_role;
-- the admin screens may read the caps and the alerts (the server only)
grant select on public.ai_spend_settings, public.ai_business_caps, public.ai_spend_alerts to service_role;

-- ---- rollback (by hand, in the SQL Editor — only to undo it) ------------------------------------------------------------------
--   1. First make sure no personal run is ok / running (backup_runs.kind = 'personal'): expire them (backup_expire, after their
--      keep_until) or leave them — step 2 does not touch rows.
--   2. Run 20261126006900's seven functions again (backup_row, backup_runs_guard, storage_objects_keep, backup_run_start,
--      backup_run_finish, backup_export_after, backup_may_expire — copy them from that file): the backup goes back to the books
--      only, a personal run can no longer start, and no file copy can be uploaded. The constraint backup_runs_kind_period_check
--      may stay (it holds what 6900's two held, and 'personal').
--   3. Remove the triggers b_link_factor_fill (declaration_copy_links, form101_requests, member_invites) and b_form101_request_week
--      (form101_requests), then the functions link_factor_*, form101_request_week, backup_tables_personal, backup_counts_fit,
--      backup_due_personal, backup_run_finish_sealed, backup_file*, backup_files_*, backup_restore_*, ai_spend_*, ai_cap_set —
--      with Postgres's statement for removing a function.
--   4. The new tables (backup_files, backup_restore_checks, ai_spend_settings, ai_business_caps, ai_spend_alerts, ai_spend_holds),
--      the index ai_gen_business_created_idx and the new columns (backup_runs.encrypted / key_id; factor_kind, factor_hash,
--      failed_attempts, locked_at, open_count on form101_requests and member_invites; the same but open_count on
--      declaration_copy_links) may stay — nothing old reads them. Removing them loses the record of the file copies (their
--      objects in backups stay) and of the drills.
