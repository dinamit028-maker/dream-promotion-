-- 2.157.1: the nightly cleanup of the AI caps' holds (ai_spend_holds, migration 20261224009200).
-- A hold counts only 10 minutes (ai_spend_check) — the spend itself is in the ledger (ai_generations), which is never touched
-- here. Holds older than 7 days are removed every night at 03:23 (Israel ~05:23). No secrets, no URL.
-- Run in Supabase → SQL Editor (by hand: it removes old rows, and the MCP stops at a delete). Running it again replaces the job.
-- Skipped (does nothing) before migration 9200.
create extension if not exists pg_cron;

select cron.unschedule(jobid) from cron.job where jobname = 'dp-ai-holds-cleanup';

select cron.schedule(
  'dp-ai-holds-cleanup',
  '23 3 * * *',
  $$
  do $c$ begin
    if to_regclass('public.ai_spend_holds') is not null then
      delete from public.ai_spend_holds where created_at < now() - interval '7 days';
    end if;
  end $c$;
  $$
);

-- Check (read only): select jobname, schedule, active from cron.job where jobname = 'dp-ai-holds-cleanup';
