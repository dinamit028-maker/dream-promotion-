-- ============================================================================================================================
-- Migration 20261227009410 — only the business's owner removes a client card (leads), in every business (the owner's decision,
-- 27.12.2026: "a client file is removed only by the owner"; the history stays with the staff unless she removes it from
-- everyone — staff_ledger_client_scrub_as of 20261227009400).
-- Prepared only: NOT applied to the live database (needs the owner's approval). The word "delete" is in it (the policy's
-- command) — run it in the SQL Editor, as ONE script; not through the MCP. Kept apart from 9400 so 9400 stays free of it.
-- Tested on a local Postgres 16: tests/sql/leads-owner-delete.check.sql (rows of two businesses, the file run twice).
--
-- What: a RESTRICTIVE policy leads_owner_only_delete on public.leads, for delete, to authenticated: the row's business is one
-- where the signed-in user is a member with role 'owner' and access 'full' (leads_owner_only(business_id), security definer —
-- it reads the caller's own membership only). It narrows what the existing policies allow (an editor, even with full access,
-- a cashier, a calendar / agenda member, a viewer — refused; the super admin's browser too, unless she is the owner). The
-- server (service_role) is not affected (it does not go through RLS). No row changes; no function replaced.
-- Also: client_delete_as(user, business, lead, scrub) → jsonb — the owner's removal of a client card by the server, in ONE
-- transaction: with p_scrub, 9400's staff_ledger_client_scrub_as first ("from everyone"), then the card. If the card cannot
-- be removed (a journal entry — RESTRICT; a treatment / photo / declaration / card / recurring plan — no action), nothing at
-- all changes, the scrub included, and it refuses: 22023 'client_has_journal' / 'client_has_records' (hint: the table).
-- The browser's removal meets the same foreign keys today (23503) — no change there.
-- Runs after 20261004003000 (business_members.access) — it stops at the top without it, changing nothing.
-- ============================================================================================================================
set local lock_timeout = '5s';

do $$ begin
  if to_regclass('public.leads') is null or to_regclass('public.business_members') is null
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.business_members') and attname = 'access' and attnum > 0)
     or not exists (select 1 from pg_attribute where attrelid = to_regclass('public.leads') and attname = 'business_id' and attnum > 0) then
    raise exception '9410: run migration 20261004003000 first; nothing changed';
  end if;
end $$;

create or replace function public.leads_owner_only(p_business uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and p_business is not null
     and exists (select 1 from public.business_members m
                  where m.business_id = p_business and m.user_id = auth.uid() and m.role = 'owner' and m.access = 'full');
$$;
revoke execute on function public.leads_owner_only(uuid) from public, anon;
grant execute on function public.leads_owner_only(uuid) to authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leads' and policyname = 'leads_owner_only_delete') then
    alter policy leads_owner_only_delete on public.leads using (public.leads_owner_only(business_id));
  else
    create policy leads_owner_only_delete on public.leads as restrictive for delete to authenticated
      using (public.leads_owner_only(business_id));
  end if;
end $$;

-- ---- the owner removes a client card, by the server, in one transaction -----------------------------------------------------
-- p_user: the signed-in owner (the route checked the session); service_role only. Returns {deleted: true, scrubbed: n}
-- (n: staff_ledger_client_scrub_as's rows; 0 without p_scrub). Refuses: 42501 'not allowed' (not owner + full of p_business);
-- 22023 'client_not_found' (no such card in p_business); 22023 'ledger_missing' (p_scrub without migration 9400);
-- 22023 'client_has_journal' / 'client_has_records' — then nothing changed.
create or replace function public.client_delete_as(p_user uuid, p_business uuid, p_lead uuid, p_scrub boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare n int := 0; v_table text; v_constraint text;
begin
  if p_user is null or p_business is null
     or not exists (select 1 from public.business_members m where m.business_id = p_business and m.user_id = p_user
                       and m.role = 'owner' and m.access = 'full') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  perform 1 from public.leads l where l.id = p_lead and l.business_id = p_business for update;
  if p_lead is null or not found then
    raise exception 'client_not_found' using errcode = '22023';
  end if;
  if coalesce(p_scrub, false) and to_regprocedure('public.staff_ledger_client_scrub_as(uuid,uuid,uuid)') is null then
    raise exception 'ledger_missing' using errcode = '22023', hint = 'run migration 20261227009400 first, or remove without the scrub';
  end if;
  begin
    if coalesce(p_scrub, false) then
      execute 'select public.staff_ledger_client_scrub_as($1, $2, $3)' into n using p_user, p_business, p_lead;
    end if;
    delete from public.leads l where l.id = p_lead and l.business_id = p_business;
  exception when foreign_key_violation then
    -- this block's changes (the scrub too) are undone here
    get stacked diagnostics v_table = table_name, v_constraint = constraint_name;
    if v_table = 'journal_entries' then
      raise exception 'client_has_journal' using errcode = '22023',
        hint = 'the client has journal entries — they keep the card; nothing was changed';
    end if;
    raise exception 'client_has_records' using errcode = '22023',
      hint = format('the client still has rows in %s (%s) — remove or move them first; nothing was changed', v_table, v_constraint);
  end;
  return jsonb_build_object('deleted', true, 'scrubbed', coalesce(n, 0));
end $$;
revoke execute on function public.client_delete_as(uuid, uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.client_delete_as(uuid, uuid, uuid, boolean) to service_role;

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor): remove the policy leads_owner_only_delete from public.leads, then the functions
-- leads_owner_only(uuid) and client_delete_as(uuid, uuid, uuid, boolean). Nothing else to undo.
-- ============================================================================================================================
