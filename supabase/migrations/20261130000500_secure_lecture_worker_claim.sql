-- Keep private Drive and Storage paths inside Edge Functions.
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

revoke all on function public.claim_lecture_analysis_job(uuid) from public, anon, authenticated;
grant execute on function public.claim_lecture_analysis_job(uuid) to service_role;
notify pgrst, 'reload schema';
