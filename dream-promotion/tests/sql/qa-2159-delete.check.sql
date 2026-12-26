-- 2.159.0 QA — client_delete_as (migration 9410) against the real tables: the hint a punch card / a recurring plan leaves (the
-- route picks its message by it), a signature request keeps the card, and after the client file's purge the card goes. Every
-- value made up (e-mails at example.test, phones 050-00000NN). One transaction, rolled back at its end.
\set ON_ERROR_STOP 1
set client_min_messages = warning;
begin;
create or replace function pg_temp.check(ok boolean, msg text) returns void language plpgsql as $$
begin if ok is not true then raise exception 'CHECK FAILED: %', msg; end if; end $$;
-- the refusal's message and hint (null: it was allowed)
create or replace function pg_temp.hint_of(p_user uuid, p_business uuid, p_lead uuid) returns text language plpgsql as $$
declare h text;
begin
  perform public.client_delete_as(p_user, p_business, p_lead, true);
  return null;
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return sqlerrm || ' | ' || h;
end $$;

\set A   '00000000-0000-0000-0000-00002159b001'
\set OA  '00000000-0000-0000-0000-00002159a001'
\set K   '00000000-0000-0000-0000-00002159e001'
\set PK  '00000000-0000-0000-0000-00002159d001'
\set L1  '00000000-0000-0000-0000-00002159f001'
\set L2  '00000000-0000-0000-0000-00002159f002'
\set L3  '00000000-0000-0000-0000-00002159f003'
\set AP  '00000000-0000-0000-0000-00002159c001'

insert into auth.users (id, email) values (:'OA', 'oa@qa2159.example.test');
insert into public.businesses (id, name, slug) values (:'A', 'QA 2159', 'qa-2159-delete');
insert into public.business_members (business_id, user_id, role, access) values (:'A', :'OA', 'owner', 'full');
insert into public.lead_staff (id, business_id, name, practitioner) values (:'K', :'A', 'קרין בדיקה', true);
insert into public.leads (id, user_id, business_id, name, phone) values
  (:'L1', :'OA', :'A', 'נועה בדיקה', '0500000001'), (:'L2', :'OA', :'A', 'רוני בדיקה', '0500000002'),
  (:'L3', :'OA', :'A', 'מאיה בדיקה', '0500000003');
insert into public.appointments (id, user_id, business_id, lead_id, name, phone, start_at, end_at, status, staff_id) values
  (:'AP', :'OA', :'A', :'L1', 'נועה בדיקה', '0500000001', now() + interval '20 days', now() + interval '20 days 1 hour', 'booked', :'K');
-- fixtures only (the triggers bypassed): a cancelled punch card (cancelling does not remove the row) and a signature request
select set_config('session_replication_role', 'replica', true);
insert into public.client_packages (id, user_id, business_id, lead_id, name, sessions_total, price, kind, status, cancelled_at, cancel_reason)
  values (:'PK', :'OA', :'A', :'L1', 'כרטיסייה', 6, 0, 'record', 'cancelled', now(), 'בדיקה');
insert into public.declaration_requests (business_id, lead_id, template_ids, token_hash)
  values (:'A', :'L3', array[gen_random_uuid()], repeat('a', 64));
select set_config('session_replication_role', 'origin', true);

select pg_temp.check(pg_temp.hint_of(:'OA', :'A', :'L1') like 'client_has_records | %client_packages%',
  'a punch card (also a cancelled one) keeps the card, and the hint names client_packages: ' || coalesce(pg_temp.hint_of(:'OA', :'A', :'L1'), 'allowed'));
select pg_temp.check((select name = 'נועה בדיקה' and phone = '0500000001' and lead_id = :'L1' from public.appointments where id = :'AP'),
  'refused: the future appointment keeps the name and the phone');

select pg_temp.check(pg_temp.hint_of(:'OA', :'A', :'L3') like 'client_has_records | %declaration_requests%',
  'a signature request that was only sent keeps the card: ' || coalesce(pg_temp.hint_of(:'OA', :'A', :'L3'), 'allowed'));

-- the client file''s purge (by the server), then the card goes — the purge''s own log line does not hold it
select pg_temp.check(public.client_file_owner_for(:'OA', :'A'), 'the owner may purge');
select public.client_file_purge(:'OA', :'A', :'L2');
select pg_temp.check(public.client_delete_as(:'OA', :'A', :'L2', true) ->> 'deleted' = 'true', 'after a purge the card goes');

-- the lines-only scrub of the purge never touches an appointment or the card
select public.staff_ledger_client_scrub_lines_as(:'OA', :'A', :'L1');
select pg_temp.check((select name = 'נועה בדיקה' and phone = '0500000001' from public.appointments where id = :'AP')
                 and exists (select 1 from public.leads where id = :'L1'), 'the purge''s scrub: appointments and card as they were');
rollback;
