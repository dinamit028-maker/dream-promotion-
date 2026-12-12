-- Site import ("ייבוא אתר", 2.127.0): every minute the dashboard's /api/cron/site-import moves on the imports that are due
-- (status scanning / importing, next_run_at reached, no runner holding the lease — site_import_claim decides).
-- Run in Supabase → SQL Editor, AFTER migration 20261213007500_site_import.sql. Running it again replaces the job. Replace:
--   PASTE_DASHBOARD_URL_HERE          the dashboard's address, e.g. https://dream-promotion.vercel.app
--   PASTE_DASHBOARD_CRON_SECRET_HERE  the exact value of CRON_SECRET in the dashboard's Vercel project
-- The real values are pasted in the SQL Editor only — never committed.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'dp-site-import';

select cron.schedule(
  'dp-site-import',
  '* * * * *',
  $$
  select net.http_post(
    url := 'PASTE_DASHBOARD_URL_HERE/api/cron/site-import',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', 'PASTE_DASHBOARD_CRON_SECRET_HERE'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- Check (read only): select jobname, schedule, active from cron.job where jobname = 'dp-site-import';
-- Stop it (by hand): select cron.unschedule(jobid) from cron.job where jobname = 'dp-site-import';
