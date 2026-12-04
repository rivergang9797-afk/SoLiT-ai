-- Prefer the VESSL worker while it is online; allow the local worker to
-- claim queued jobs only after VESSL presence has been stale for two minutes.

create table if not exists public.solit_analysis_worker_presence (
  worker_id uuid primary key,
  worker_type text not null check (worker_type = 'vessl'),
  last_seen timestamptz not null default now()
);

alter table public.solit_analysis_worker_presence enable row level security;
revoke all on public.solit_analysis_worker_presence from public, anon, authenticated;
grant all on public.solit_analysis_worker_presence to service_role;

drop function if exists public.claim_lecture_analysis_job(uuid);

create or replace function public.claim_lecture_analysis_job(
  p_worker_id uuid,
  p_worker_type text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.solit_lecture_analysis_jobs%rowtype;
  v_lecture public.lectures%rowtype;
begin
  if p_worker_type not in ('local', 'vessl') then
    raise exception 'Invalid analysis worker type';
  end if;

  if p_worker_type = 'local' and exists (
    select 1
    from public.solit_analysis_worker_presence p
    where p.worker_type = 'vessl'
      and p.last_seen > now() - interval '2 minutes'
  ) then
    return null;
  end if;

  select * into v_job
  from public.solit_lecture_analysis_jobs j
  where j.attempts < 3
    and j.available_at <= now()
    and (j.status = 'queued' or (j.status = 'processing' and j.locked_until < now()))
  order by j.created_at
  for update skip locked
  limit 1;
  if not found then return null; end if;

  update public.solit_lecture_analysis_jobs
  set status = 'processing', attempts = attempts + 1,
      locked_by = p_worker_id, locked_until = now() + interval '10 minutes',
      updated_at = now()
  where id = v_job.id
  returning * into v_job;

  update public.lectures
  set status = 'processing'
  where id = v_job.lecture_id
  returning * into v_lecture;

  return jsonb_build_object(
    'job_id', v_job.id,
    'lecture_id', v_lecture.id,
    'title', v_lecture.title,
    'mime_type', v_lecture.mime_type,
    'size_bytes', v_lecture.size_bytes,
    'attempt', v_job.attempts
  );
end;
$$;

revoke all on function public.claim_lecture_analysis_job(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_lecture_analysis_job(uuid, text) to service_role;
notify pgrst, 'reload schema';
