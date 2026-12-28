-- 2.165.0 — "חשבוניות מהמייל": the OWNER approves a link held for 'sender' (a vendor's confirmed host in a mail whose sender
-- the server could not tie to that vendor — e.g. a Gmail "Forward" by hand: the From is the business's own Gmail). The owner
-- looked at the original mail and says it is the vendor's; the link goes back to the queue with the vendor the SERVER chose
-- (only for a host on that vendor's confirmed list — checked by the server before this call) and is downloaded by the same
-- timer, through the same safe fetch, the same checks of the file, the same duplicate rules. Who and when — on the row.
-- Runs only after 9800 (and 9900). Additions only; idempotent.
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.mail_invoice_links') is null or to_regprocedure('public.mail_invoice_role(uuid, uuid)') is null then
    raise exception 'run 20261228009800_mail_invoice_links.sql first';
  end if;
end $$;

alter table public.mail_invoice_links add column if not exists approved_by uuid;
alter table public.mail_invoice_links add column if not exists approved_at timestamptz;
comment on column public.mail_invoice_links.approved_by is '10000: the owner who approved a link held for "sender" (mail_invoice_link_approve_as) — set once';

-- the approval is set once and never changed or cleared (only mail_invoice_link_approve_as sets it)
create or replace function public.mail_invoice_links_approved_once() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.approved_by is not null and (new.approved_by, new.approved_at) is distinct from (old.approved_by, old.approved_at) then
    raise exception 'mail_link_approved: an approval is kept as it is' using errcode = '42501';
  end if;
  if (new.approved_by is null) is distinct from (new.approved_at is null) then
    raise exception 'mail_link_approved: an approval has who and when, together' using errcode = '22023';
  end if;
  return new;
end $$;
revoke execute on function public.mail_invoice_links_approved_once() from public, anon, authenticated;
create or replace trigger mail_invoice_links_approved_once before update on public.mail_invoice_links
  for each row execute function public.mail_invoice_links_approved_once();

-- "הורדת החשבונית": the owner only (mail_invoice_role = 'owner'); a link 'needs_review' for 'sender' only, of the business.
-- p_vendor — the vendor whose CONFIRMED host the link is on (the server checked it: mail-links.ts adapterOfHost, verified).
-- → {id, status, reason, attempts, changed}; any other link — as it is (changed false).
create or replace function public.mail_invoice_link_approve_as(p_user uuid, p_business uuid, p_link uuid, p_vendor text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.mail_invoice_links; ch boolean := false; v text := lower(btrim(coalesce(p_vendor, '')));
begin
  if public.mail_invoice_role(p_user, p_business) is distinct from 'owner' then
    raise exception 'not allowed' using errcode = '42501'; end if;
  if v !~ '^[a-z0-9_]{1,30}$' or v = 'generic' then
    raise exception 'mail_link: vendor is a known vendor''s code' using errcode = '22023'; end if;
  select * into l from public.mail_invoice_links x where x.id = p_link and x.business_id = p_business for update;
  if not found then raise exception 'not allowed' using errcode = '42501'; end if;
  if l.status = 'needs_review' and l.reason = 'sender' and l.approved_by is null then
    update public.mail_invoice_links set status = 'pending', reason = null, vendor = v, attempts = 0, processing_until = null,
           next_try_at = null, not_ready_count = 0, approved_by = p_user, approved_at = now()
     where id = l.id returning * into l;
    ch := true;
  elsif l.status = 'needs_review' and l.reason = 'sender' then
    -- approved before and held again (the timer could not confirm it then): back to the queue, the first approval kept
    update public.mail_invoice_links set status = 'pending', reason = null, vendor = v, attempts = 0, processing_until = null,
           next_try_at = null, not_ready_count = 0
     where id = l.id returning * into l;
    ch := true;
  end if;
  return jsonb_build_object('id', l.id, 'status', l.status, 'reason', l.reason, 'attempts', l.attempts, 'changed', ch);
end $$;
revoke execute on function public.mail_invoice_link_approve_as(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.mail_invoice_link_approve_as(uuid, uuid, uuid, text) to service_role;
