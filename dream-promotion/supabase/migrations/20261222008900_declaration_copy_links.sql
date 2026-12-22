-- ============================================================================================================================
-- Migration 20261222008900 — a personal link to the copy of a signed health declaration (2.147.0).
-- Applied to the live database on 22.12.2026 (via the MCP, with the owner's approval; verified read-only). Run as ONE script, lock_timeout 5s. The word "delete" (which the MCP stops on)
-- is in it, unavoidably: the foreign keys' "on delete cascade" (below, and why) and the _viewer_delete policy's name and
-- command. No statement that removes a row or an object; the rollback notes at the end are in words only.
--
-- Why (the owner's decision, 22.12.2026): at the clinic the customer fills the health declaration on the clinic's tablet (the
-- same /h/<token> page). After the signature, from the customer's card, the staff taps "העתק בוואטסאפ": the server makes a
-- personal link to the signed PDF's copy, and the tablet's WhatsApp opens to the customer's number with the link. The link
-- lives 7 days and shows only that copy.
--
-- What:
--   1. public.declaration_copy_links — one row per link: the business, the customer, the signed declaration, the sha-256 (hex)
--      of the link's 32-byte token (never the token — like declaration_requests.token_hash), when it expires (after the row
--      is made, at most 8 days; the code puts 7), who of the staff made it, the first opening and how many openings.
--      The declaration must be of the same business and the same customer: a foreign key (declaration_id, business_id,
--      lead_id) → declarations (id, business_id, lead_id) — as declarations → declaration_requests. For it, a unique index
--      on declarations (id, business_id, lead_id) (id is already the primary key, so it is always unique; nothing changes in
--      the rows).
--   2. The server's only: RLS on, no permissive policy, nothing for anon / authenticated (like site_requests and 8600's
--      tables). The server (service role) filters by business_id itself (workBusiness + leadOpenTo, as every client-file
--      route). Still, the rules of every table of a business (CLAUDE.md), all RESTRICTIVE so they open nothing:
--      _business_gate (current_business_id() + accessible_business_ids()), _viewer_insert / _update / _delete (can_write())
--      and 6000's _calendar_only — defense in depth, should a privilege or a permissive policy ever be added by mistake.
--   3. Purge of a client file (client_file_purge, 20261009004100) removes the customer's declarations — and with them, through
--      the foreign key's "on delete cascade", their copy links. So the purge needs no change (no function replaced) and never
--      fails on this table. Same when the platform removes a business (businesses → declarations / links, cascade). The
--      links' table has no "no deleting one by one" trigger: it holds no content (a hash and dates), and the cascade must run.
--      The route src/app/api/client-file/purge/route.ts writes no table but lead_activities (and removes storage files) — no
--      clash.
-- Runs after 20261009004100 (declarations) and 20261028006000 (calendar_member()): it stops at the top without them, changing
-- nothing. Additions only and idempotent: one new table, one new index on declarations; no existing column, function, policy
-- or row is touched.
-- Tested on a local Postgres 16: tests/sql/declaration-copy-links.check.sql (rows of two clinics in place, the file run twice).
-- ============================================================================================================================
set local lock_timeout = '5s';

-- ---- 0. after 4100 and 6000 -----------------------------------------------------------------------------------------------------
do $$ begin
  if to_regclass('public.declarations') is null or to_regclass('public.businesses') is null
     or to_regprocedure('public.calendar_member()') is null
     or (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'declarations'
          and column_name in ('id', 'business_id', 'lead_id')) <> 3 then
    raise exception 'migration 20261222008900 runs after 20261009004100 (client file) and 20261028006000 — run them first; nothing was changed';
  end if;
end $$;

-- ---- 1. the key the links point at ------------------------------------------------------------------------------------------------
create unique index if not exists declarations_key_uq on public.declarations (id, business_id, lead_id);

-- ---- 2. the table ---------------------------------------------------------------------------------------------------------------
create table if not exists public.declaration_copy_links (
  id             uuid primary key default gen_random_uuid(),
  business_id    uuid not null references public.businesses on delete cascade,
  lead_id        uuid not null,
  declaration_id uuid not null,
  token_hash     text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),   -- sha-256 of the token; never the token
  expires_at     timestamptz not null,
  created_by     uuid,                                                          -- the staff member (no FK: a removed user stays a name in the log)
  created_at     timestamptz not null default now(),
  opened_at      timestamptz,                                                   -- the first opening
  open_count     int not null default 0 check (open_count >= 0),
  constraint declaration_copy_links_expiry_check check (expires_at > created_at and expires_at <= created_at + interval '8 days'),
  constraint declaration_copy_links_declaration_fk foreign key (declaration_id, business_id, lead_id)
    references public.declarations (id, business_id, lead_id) on delete cascade
);
create index if not exists declaration_copy_links_lead_idx on public.declaration_copy_links (business_id, lead_id, created_at desc);
create index if not exists declaration_copy_links_declaration_idx on public.declaration_copy_links (declaration_id);

-- ---- 3. the server's only ---------------------------------------------------------------------------------------------------------
alter table public.declaration_copy_links enable row level security;
revoke all on public.declaration_copy_links from public, anon, authenticated;
grant select, insert, update on public.declaration_copy_links to service_role;
-- the rules of every table of a business (CLAUDE.md), all RESTRICTIVE — defense in depth: they open nothing (no permissive
-- policy, no privilege), and if a privilege or a permissive policy were ever added by mistake, a browser would still see only
-- its current business, write only with can_write(), and a calendar member nothing.
do $$
declare
  t      constant text := 'declaration_copy_links';
  gate   constant text := 'business_id = (select public.current_business_id()) and business_id in (select public.accessible_business_ids())';
  writer constant text := '(select public.can_write())';
  cal    constant text := 'not (select public.calendar_member())';
  op text;
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_business_gate') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_business_gate', t, gate, gate);
  end if;
  foreach op in array array['insert', 'update', 'delete'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_viewer_' || op) then
      execute format('create policy %I on public.%I as restrictive for %s to authenticated %s', t || '_viewer_' || op, t, op,
        case op when 'insert' then format('with check (%s)', writer) when 'update' then format('using (%s) with check (%s)', writer, writer)
                else format('using (%s)', writer) end);
    end if;
  end loop;
  -- 6000's rule on every table with RLS (a re-run of 6000 / 6400 would add it anyway)
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_calendar_only') then
    execute format('create policy %I on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t || '_calendar_only', t, cal, cal);
  end if;
end $$;

-- ---- rollback (by hand, only to undo it — every copy link stops working) --------------------------------------------------------
--   Nothing else reads the table but the dashboard's copy-link routes. In the SQL Editor, with Postgres's statements for
--   removing a table and an index: remove the table public.declaration_copy_links (its indexes, policy and foreign keys go
--   with it), then the index public.declarations_key_uq. No other object or row was changed by this file.
