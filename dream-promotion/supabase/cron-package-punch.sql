-- 2.x: the automatic punch of the cards (migration 20261226009300, package_auto_punch()) — every 5 minutes.
-- An appointment of a covered service that ended 10 minutes ago or more (and less than 14 days ago) takes one treatment off
-- the client's card. Its 03:00 run (Israel time) also empties the previous values of tracking-row edits whose session a client-file purge
-- removed (client_session_edits_scrub). One run at a time (the function locks itself); a second run that finds nothing returns 0.
-- No secrets, no URL. Run in Supabase → SQL Editor, only AFTER migration 20261226009300. Running it again replaces the job.
-- Skipped (does nothing) before the migration.
create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'dp-package-punch';

select cron.schedule(
  'dp-package-punch',
  '*/5 * * * *',
  $$
  do $c$ begin
    if to_regprocedure('public.package_auto_punch()') is not null then
      perform public.package_auto_punch();
    end if;
  end $c$;
  $$
);

-- Check (read only): select jobname, schedule, active from cron.job where jobname = 'dp-package-punch';
-- The last runs:     select status, return_message, start_time from cron.job_run_details
--                     where jobid = (select jobid from cron.job where jobname = 'dp-package-punch') order by start_time desc limit 5;
-- Stop it:           select cron.unschedule('dp-package-punch');
