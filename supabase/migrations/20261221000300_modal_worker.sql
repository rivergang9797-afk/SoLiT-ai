-- One scheduler identity, separate random lease owner per invocation.
alter table public.solit_analysis_worker_presence
  drop constraint if exists solit_analysis_worker_presence_worker_type_check,
  add constraint solit_analysis_worker_presence_worker_type_check
    check (worker_type in ('local','modal','vessl'));

create or replace function public.solit_modal_tick(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pending integer;
  busy integer;
  w public.solit_analysis_worker_presence%rowtype;
begin
  insert into public.solit_analysis_worker_presence (worker_id,worker_type,last_seen)
    values (p_id,'modal',now())
    on conflict (worker_id) do update set last_seen=now()
    where solit_analysis_worker_presence.worker_type='modal'
    returning * into w;
  if not found then raise exception 'Invalid scheduler ID'; end if;
  if exists (select 1 from public.solit_analysis_worker_presence
      where worker_type='vessl' and last_seen>now()-interval '2 minutes') then
    return jsonb_build_object('slots',0,'probes','[]'::jsonb);
  end if;
  select count(*) into busy from public.solit_lecture_analysis_jobs
    where status='processing' and locked_until>=now();
  select count(*) into pending from public.solit_lecture_analysis_jobs
    where attempts<3 and available_at<=now()
      and (status='queued' or (status='processing' and locked_until<now()));
  return jsonb_build_object('slots',greatest(0,least(2-busy,pending)),
    'probes',array_remove(array[
      case when coalesce((w.worker_stt->>'checked_at')::timestamptz,'-infinity') <= now()-interval '30 minutes' then 'worker_stt' end,
      case when coalesce((w.worker_gemini->>'checked_at')::timestamptz,'-infinity') <= now()-interval '30 minutes' then 'worker_gemini' end,
      case when coalesce((w.drive_roundtrip->>'checked_at')::timestamptz,'-infinity') <= now()-interval '60 minutes' then 'drive_roundtrip' end
    ],null));
end;
$$;
revoke all on function public.solit_modal_tick(uuid) from public,anon,authenticated;
grant execute on function public.solit_modal_tick(uuid) to service_role;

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
  if p_worker_type not in ('local', 'modal', 'vessl') then
    raise exception 'Invalid analysis worker type';
  end if;

  if p_worker_type <> 'vessl' and exists (
    select 1
    from public.solit_analysis_worker_presence p
    where (p.worker_type = 'vessl' or (p_worker_type = 'local' and p.worker_type = 'modal'))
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
