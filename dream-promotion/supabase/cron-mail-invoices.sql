-- "חשבוניות מהמייל" (2.161.0): every 2 minutes the dashboard's /api/cron/mail-invoices reads a few files of the mail that wait for
-- the AI (ai_status 'pending' — the expense scan's prompt, the business's AI quota).
-- Run in Supabase → SQL Editor, AFTER migration 20261228009600_mail_invoices.sql (before it the route answers "skipped"). Running it again replaces the job. Replace:
--   PASTE_DASHBOARD_URL_HERE          the dashboard's address, e.g. https://dream-promotion.vercel.app
--   PASTE_DASHBOARD_CRON_SECRET_HERE  the exact value of CRON_SECRET in the dashboard's Vercel project
-- The real values are pasted in the SQL Editor only — never committed.
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule(jobid) from cron.job where jobname = 'dp-mail-invoices';

select cron.schedule(
  'dp-mail-invoices',
  '*/2 * * * *',
  $$
  select net.http_post(
    url := 'PASTE_DASHBOARD_URL_HERE/api/cron/mail-invoices',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', 'PASTE_DASHBOARD_CRON_SECRET_HERE'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $$
);

-- Check (read only): select jobname, schedule, active from cron.job where jobname = 'dp-mail-invoices';
-- Stop it (by hand): select cron.unschedule(jobid) from cron.job where jobname = 'dp-mail-invoices';
