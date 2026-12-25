begin;
-- Opt in at upload only. No backfill of existing lectures.
alter table public.lectures
  add column original_state text not null default 'legacy'
    check (original_state in ('legacy','retained','pending','retry','unconfirmed','deleted')),
  add column original_deleted_at timestamptz,
  add column original_next_attempt timestamptz not null default '-infinity';
grant select(original_state,original_deleted_at) on public.lectures to authenticated;
create index lectures_original_due on public.lectures(original_next_attempt)
  where original_state in ('retained','pending','retry','unconfirmed') and status in ('ready','failed');

-- The committed analysis job is the durable queue. Lease a small batch, including
-- recovery after a worker disconnect between committing the profile and cleanup.
create function public.claim_original_cleanup(p_job_id uuid default null)
returns table(lecture_id uuid, teacher_id uuid, file_id text, bytes bigint, folder_id text)
language sql security invoker set search_path='' as $$
  with due as (
    select l.id, s.drive_folder_id
    from public.lectures l
    join public.solit_lecture_analysis_jobs j on j.lecture_id=l.id
    left join public.solit_drive_upload_sessions s on s.lecture_id=l.id and s.teacher_id=l.teacher_id
    where (p_job_id is null or j.id=p_job_id)
      and l.storage_provider='google_drive' and l.drive_file_id is not null
      and l.original_state in ('retained','pending','retry','unconfirmed')
      and l.original_next_attempt<=now()
      and ((l.status='ready' and j.status='completed' and exists (
        select 1 from public.lecture_analysis_results r where r.lecture_id=l.id
          and jsonb_typeof(r.profile)='object' and r.profile<>'{}'::jsonb))
        or (l.status='failed' and j.status='failed' and j.attempts>=3
            and j.updated_at<=now()-interval '24 hours'))
    order by l.original_next_attempt,j.updated_at
    limit 8 for update of l skip locked
  )
  update public.lectures l set original_state='pending',original_next_attempt=now()+interval '2 minutes'
  from due where l.id=due.id
  returning l.id,l.teacher_id,l.drive_file_id,l.size_bytes,due.drive_folder_id;
$$;
revoke all on function public.claim_original_cleanup(uuid) from public,anon,authenticated;
grant execute on function public.claim_original_cleanup(uuid) to service_role;
notify pgrst, 'reload schema';
commit;
