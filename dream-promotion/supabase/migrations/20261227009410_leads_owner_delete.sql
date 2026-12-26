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

-- ============================================================================================================================
-- Rollback (by hand, in the SQL Editor): remove the policy leads_owner_only_delete from public.leads, then the function
-- leads_owner_only(uuid). Nothing else to undo.
-- ============================================================================================================================
