-- Admin media jobs (2.131.0): every minute the dashboard's /api/cron/media-jobs does the due admin media jobs
-- (an Instagram pull into the media library, a copy into the store pictures — admin_media_jobs_claim decides).
-- Run in Supabase → SQL Editor, AFTER migration 20261214007800_admin_media_jobs.sql (before it the route answers "skipped"). Running it again replaces the job. Replace:
--   PASTE_DASHBOARD_URL_HERE          the dashboard's address, e.g. https://dream-promotion.vercel.app
--   PASTE_DASHBOARD_CRON_SECRET_HERE  the exact value of CRON_SECRET in the dashboard's Vercel project
-- The real values are pasted in the SQL Editor only — never committed.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'dp-media-jobs';

select cron.schedule(
  'dp-media-jobs',
  '* * * * *',
  $$
  select net.http_post(
    url := 'PASTE_DASHBOARD_URL_HERE/api/cron/media-jobs',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', 'PASTE_DASHBOARD_CRON_SECRET_HERE'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- Check (read only): select jobname, schedule, active from cron.job where jobname = 'dp-media-jobs';
-- Stop it (by hand): select cron.unschedule(jobid) from cron.job where jobname = 'dp-media-jobs';
