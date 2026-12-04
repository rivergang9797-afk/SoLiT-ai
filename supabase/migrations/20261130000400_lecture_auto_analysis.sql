-- Queue uploaded lectures for asynchronous STT + board-frame analysis.
create table if not exists public.solit_lecture_analysis_jobs (
  id uuid primary key default gen_random_uuid(),
  lecture_id uuid not null unique references public.lectures(id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'processing', 'completed', 'failed')),
  attempts integer not null default 0,
  available_at timestamptz not null default now(),
  locked_until timestamptz,
  locked_by uuid,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists solit_lecture_analysis_jobs_queue_idx
  on public.solit_lecture_analysis_jobs (available_at, created_at)
  where status in ('queued', 'processing');

create table if not exists public.lecture_analysis_results (
  lecture_id uuid primary key references public.lectures(id) on delete cascade,
  profile jsonb not null,
  validation_report jsonb not null default '{}'::jsonb,
  analyzed_at timestamptz not null default now()
);

alter table public.solit_lecture_analysis_jobs enable row level security;
alter table public.lecture_analysis_results enable row level security;
revoke all on public.solit_lecture_analysis_jobs from anon, authenticated;
grant all on public.solit_lecture_analysis_jobs to service_role;
revoke all on public.lecture_analysis_results from anon, authenticated;
grant all on public.lecture_analysis_results to service_role;
-- Raw profile JSON stays server-only; app users never query this table directly.

create or replace function public.enqueue_lecture_analysis_job()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.solit_lecture_analysis_jobs (lecture_id)
  values (new.id)
  on conflict (lecture_id) do nothing;
  return new;
end;
$$;

drop trigger if exists lecture_analysis_enqueue_after_upload on public.lectures;
create trigger lecture_analysis_enqueue_after_upload
  after insert on public.lectures
  for each row execute procedure public.enqueue_lecture_analysis_job();

-- Also queue videos uploaded before this migration was applied.
insert into public.solit_lecture_analysis_jobs (lecture_id)
select id from public.lectures where status in ('uploaded', 'failed')
on conflict (lecture_id) do nothing;

create or replace function public.claim_lecture_analysis_job(p_worker_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.solit_lecture_analysis_jobs%rowtype;
  v_lecture public.lectures%rowtype;
begin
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

  update public.lectures set status = 'processing' where id = v_job.lecture_id returning * into v_lecture;
  return jsonb_build_object(
    'job_id', v_job.id, 'lecture_id', v_lecture.id, 'teacher_id', v_lecture.teacher_id,
    'title', v_lecture.title, 'drive_file_id', v_lecture.drive_file_id,
    'storage_provider', v_lecture.storage_provider, 'storage_path', v_lecture.storage_path,
    'attempt', v_job.attempts
  );
end;
$$;

create or replace function public.heartbeat_lecture_analysis_job(p_job_id uuid, p_worker_id uuid)
returns boolean
language sql
security definer
set search_path = ''
as $$
  update public.solit_lecture_analysis_jobs
  set locked_until = now() + interval '10 minutes', updated_at = now()
  where id = p_job_id and locked_by = p_worker_id and status = 'processing'
  returning true;
$$;

create or replace function public.complete_lecture_analysis_job(
  p_job_id uuid, p_worker_id uuid, p_profile jsonb, p_validation_report jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_lecture_id uuid;
begin
  update public.solit_lecture_analysis_jobs
  set status = 'completed', locked_until = null, locked_by = null,
      last_error = null, updated_at = now()
  where id = p_job_id and locked_by = p_worker_id and status = 'processing'
  returning lecture_id into v_lecture_id;
  if v_lecture_id is null then raise exception '분석 작업 소유권이 만료됐습니다.'; end if;
  insert into public.lecture_analysis_results (lecture_id, profile, validation_report, analyzed_at)
  values (v_lecture_id, p_profile, coalesce(p_validation_report, '{}'::jsonb), now())
  on conflict (lecture_id) do update
    set profile = excluded.profile, validation_report = excluded.validation_report,
        analyzed_at = excluded.analyzed_at;
  update public.lectures set status = 'ready' where id = v_lecture_id;
end;
$$;

create or replace function public.fail_lecture_analysis_job(p_job_id uuid, p_worker_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare v_lecture_id uuid; v_attempts integer;
begin
  update public.solit_lecture_analysis_jobs
  set status = case when attempts >= 3 then 'failed' else 'queued' end,
      available_at = case when attempts >= 3 then available_at else now() + interval '5 minutes' end,
      locked_until = null, locked_by = null,
      last_error = left(coalesce(p_error, '알 수 없는 분석 오류'), 2000), updated_at = now()
  where id = p_job_id and locked_by = p_worker_id and status = 'processing'
  returning lecture_id, attempts into v_lecture_id, v_attempts;
  if v_lecture_id is not null and v_attempts >= 3 then
    update public.lectures set status = 'failed' where id = v_lecture_id;
  elsif v_lecture_id is not null then
    update public.lectures set status = 'uploaded' where id = v_lecture_id;
  end if;
end;
$$;

revoke all on function public.claim_lecture_analysis_job(uuid) from public, anon, authenticated;
revoke all on function public.heartbeat_lecture_analysis_job(uuid, uuid) from public, anon, authenticated;
revoke all on function public.complete_lecture_analysis_job(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.fail_lecture_analysis_job(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.claim_lecture_analysis_job(uuid) to service_role;
grant execute on function public.heartbeat_lecture_analysis_job(uuid, uuid) to service_role;
grant execute on function public.complete_lecture_analysis_job(uuid, uuid, jsonb, jsonb) to service_role;
grant execute on function public.fail_lecture_analysis_job(uuid, uuid, text) to service_role;

notify pgrst, 'reload schema';
