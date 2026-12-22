-- Private queue. Only the submitting user can read a projected result via RPC.
begin;
create table public.solit_answer_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles on delete cascade,
  lecture_id uuid not null references public.lectures on delete cascade,
  question_id uuid references public.student_questions on delete cascade,
  kind text not null check (kind in ('student','teacher_preview','student_step_help','teacher_step_help')),
  status text not null default 'queued' check(status in ('queued','running','answered','failed')),
  payload jsonb,
  preview_path text,
  answer text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  check ((kind in ('student','student_step_help')) = (question_id is not null)),
  check (preview_path is null or (question_id is null and starts_with(preview_path,owner_id::text||'/preview/'))),
  check ((status='answered') = (answer is not null))
);
alter table public.solit_answer_jobs enable row level security;
revoke all on public.solit_answer_jobs from public,anon,authenticated;
grant select,insert,update,delete on public.solit_answer_jobs to service_role;
create index answer_queue_age on public.solit_answer_jobs(status,created_at);
create unique index answer_one_active on public.solit_answer_jobs(question_id)
  where kind='student' and status in ('queued','running');

-- Keep admission, quota and the visible question state in one transaction.
create function public.solit_answer_transition() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.kind='teacher_preview' then
      perform public.claim_teacher_preview_question(new.owner_id,new.lecture_id);
    elsif new.kind='student' then
      update public.student_questions set status='processing'
        where id=new.question_id and student_id=new.owner_id and lecture_id=new.lecture_id
          and status in ('submitted','failed');
      if not found then raise exception 'question unavailable' using errcode='P0002'; end if;
    end if;
  elsif old.status is distinct from new.status then
    if old.status='queued' and new.status='running' then
      new.started_at:=now();
    elsif (old.status='running' and new.status in ('answered','failed'))
       or (old.status='queued' and new.status='failed') then
      new.finished_at:=now();
      new.payload:=null;
      if new.kind='student' then
        update public.student_questions set status=new.status, answer_text=new.answer,
          answered_at=case when new.status='answered' then now() end
          where id=new.question_id and student_id=new.owner_id and status='processing';
        if not found then raise exception 'question unavailable'; end if;
      end if;
    else
      raise exception 'invalid answer transition';
    end if;
  end if;
  return new;
end;
$$;
create trigger answer_transition before insert or update on public.solit_answer_jobs
  for each row execute function public.solit_answer_transition();

-- A lecture can be removed while a worker is still active.
create function public.solit_answer_cancel() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if old.kind='student' and old.status in ('queued','running') then
    update public.student_questions set status='failed'
      where id=old.question_id and student_id=old.owner_id and status='processing';
  end if;
  return old;
end;
$$;
create trigger answer_cancel after delete on public.solit_answer_jobs
  for each row execute function public.solit_answer_cancel();

create function public.solit_answer_result(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('status',status,'answer',answer)
  from public.solit_answer_jobs where id=p_id and owner_id=auth.uid();
$$;
revoke all on function public.solit_answer_result(uuid) from public,anon;
grant execute on function public.solit_answer_result(uuid) to authenticated;

-- The scheduled repair pass never restarts a running model call.
create function public.solit_answer_recovery() returns setof uuid
language plpgsql set search_path='' as $$
begin
  update public.solit_answer_jobs set status='failed'
    where (status='running' and started_at < now()-interval '11 minutes')
       or (status='queued' and created_at < now()-interval '10 minutes');
  delete from public.solit_answer_jobs where finished_at < now()-interval '1 day' and preview_path is null;
  return query select id from public.solit_answer_jobs
    where status='queued' and created_at < now()-interval '30 seconds'
    order by created_at limit 20;
end;
$$;
revoke all on function public.solit_answer_recovery() from public,anon,authenticated;
grant execute on function public.solit_answer_recovery() to service_role;
commit;
