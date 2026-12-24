-- 매일 새벽 3시(한국 시간) 자동 백업
create extension if not exists pg_cron;
select cron.schedule('daily-backup','0 18 * * *','select public.daily_backup()');
