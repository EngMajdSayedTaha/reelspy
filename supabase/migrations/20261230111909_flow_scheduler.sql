-- Wakes flows up after a "wait" step. Runs inside the database every minute and
-- only calls the app when a run is actually due, so an idle minute costs nothing.
--
-- The token is generated here and never leaves the database except in the call
-- itself; the app checks it back through verify_flow_worker_token().

create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'flow_worker_token') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'flow_worker_token',
      'Authenticates pg_cron calls to /api/cron/run-flows'
    );
  end if;
end $$;

create or replace function public.verify_flow_worker_token(p_token text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets
    where name = 'flow_worker_token' and decrypted_secret = p_token
  );
$$;
revoke execute on function public.verify_flow_worker_token(text) from public, anon, authenticated;
grant execute on function public.verify_flow_worker_token(text) to service_role;

select cron.schedule('run-flows', '* * * * *', $job$
  select net.http_post(
    url := 'https://app.reelspy.dev/api/cron/run-flows',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret from vault.decrypted_secrets where name = 'flow_worker_token'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 5000
  )
  where exists (
    select 1 from public.flow_runs
    where (status = 'waiting_delay' and resume_at <= now())
       or (status = 'running' and updated_at < now() - interval '10 minutes')
  );
$job$);

-- pg_cron logs every run and never cleans up after itself.
select cron.schedule('prune-cron-log', '30 3 * * *', $job$
  delete from cron.job_run_details where end_time < now() - interval '7 days';
$job$);
