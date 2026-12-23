-- Run after 20261222000100_answer_jobs.sql. The original immediate publication stays in place.
begin;
create table public.solit_reviews_data(
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.student_questions on delete cascade,
  step_index int not null check(step_index>=-1), -- -1 denotes the main answer
  body text not null,
  version integer not null default 0,
  modified boolean not null default false,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  active boolean not null default true
);
create unique index solit_current_review on public.solit_reviews_data(question_id,step_index) where active;
create table public.solit_reports(
  review_id uuid references public.solit_reviews_data on delete cascade,
  version integer not null,
  reason text not null check(length(reason) between 1 and 500),
  reported_answer text not null,
  reported_at timestamptz not null default now(),
  resolved_at timestamptz,
  primary key(review_id,version)
);
alter table public.solit_reviews_data enable row level security;
alter table public.solit_reports enable row level security;
revoke all on public.solit_reports,public.solit_reviews_data from public,anon,authenticated;

insert into public.solit_reviews_data(question_id,step_index,body,created_at)
 select id,-1,answer_text,coalesce(answered_at,now()) from public.student_questions
 where status='answered' and answer_text is not null and lecture_id is not null;

alter table public.solit_answer_jobs add column step_index integer;
create unique index solit_one_step_request on public.solit_answer_jobs(question_id,step_index)
 where kind='student_step_help' and status in ('queued','running');

create function public.solit_track_answer() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.kind='student_step_help' then
      new.step_index:=(new.payload->>'stepIndex')::int;
      if new.step_index is null or new.step_index<0 or not exists(
        select 1 from public.student_questions q where q.id=new.question_id
        and q.student_id=new.owner_id and q.answer_text=new.payload->>'baseAnswer' for update
      ) or exists(select 1 from public.solit_reviews_data where question_id=new.question_id
        and step_index=new.step_index and active) then
        raise exception 'reload answer' using errcode='P0002';
      end if;
      new.payload:=new.payload-'baseAnswer';
    end if;
  elsif new.status='answered' and old.status='running' and new.question_id is not null then
    if new.kind='student_step_help' and new.step_index is null then return new; end if;
    insert into public.solit_reviews_data(id,question_id,step_index,body)
      values(new.id,new.question_id,coalesce(new.step_index,-1),new.answer);
  end if;
  return new;
end;
$$;
create trigger track_answer before insert or update on public.solit_answer_jobs
  for each row execute function public.solit_track_answer();

create function public.solit_my_answers(p_question uuid)
returns table(review_id uuid,step_index int,explanation text,version int,modified boolean,reviewed_at timestamptz,reported boolean)
language sql stable security definer set search_path='' as $$
  select d.id,d.step_index,d.body,d.version,d.modified,d.reviewed_at,r.review_id is not null
  from public.solit_reviews_data d join public.student_questions q on q.id=d.question_id
  left join public.solit_reports r on r.review_id=d.id and r.version=d.version and r.resolved_at is null
  where q.id=p_question and q.student_id=auth.uid() and d.active;
$$;

create function public.solit_report(p_id uuid,p_version int,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
declare current_answer text;
begin
  select d.body into current_answer from public.solit_reviews_data d
    join public.student_questions q on q.id=d.question_id
    where d.id=p_id and d.active and q.student_id=auth.uid() and d.version=p_version
    for update of d;
  if not found or p_reason is null or p_reason !~ '[^[:space:]]' then raise exception 'report unavailable'; end if;
  insert into public.solit_reports(review_id,version,reason,reported_answer)
    values(p_id,p_version,trim(p_reason),current_answer) on conflict do nothing;
end;
$$;

create function public.solit_reviews() returns table(
  job_id uuid,title text,question text,attachment text,draft text,step_index integer,
  original text,submitted timestamptz,version int,modified boolean,reviewed_at timestamptz,reason text
) language sql stable security definer set search_path='' as $$
  select d.id,l.title,q.question_text,
    case when starts_with(q.image_path,q.student_id::text||'/'||q.id::text||'/')
      and q.image_path !~ '(%|[.][.]|\\)' then q.image_path end,
    d.body,d.step_index,case when d.step_index>=0 then q.answer_text end,
    d.created_at,d.version,d.modified,d.reviewed_at,r.reason
  from public.solit_reviews_data d join public.student_questions q on q.id=d.question_id
  join public.lectures l on l.id=q.lecture_id
  left join public.solit_reports r on r.review_id=d.id and r.resolved_at is null
  where d.active and l.teacher_id=auth.uid()
  order by r.reported_at desc nulls last, d.reviewed_at is null desc,d.created_at desc;
$$;
create policy "Review attached question" on storage.objects for select to authenticated
  using (bucket_id='question-images' and name in (select attachment from public.solit_reviews()));

create function public.solit_admin_reports() returns table(
  report_id uuid,title text,reason text,reported_answer text,reported_at timestamptz,resolved_at timestamptz
) language sql stable security definer set search_path='' as $$
  select r.review_id,l.title,r.reason,r.reported_answer,r.reported_at,r.resolved_at
  from public.solit_reports r join public.solit_reviews_data d on d.id=r.review_id
  join public.student_questions q on q.id=d.question_id join public.lectures l on l.id=q.lecture_id
  where exists(select 1 from public.profiles where id=auth.uid() and is_admin)
  order by r.resolved_at is null desc,r.reported_at desc;
$$;

create function public.solit_review_answer(p_id uuid,p_version int,p_answer text) returns void
language plpgsql security definer set search_path='' as $$
declare item public.solit_reviews_data;
begin
  if p_answer is null or p_answer !~ '[^[:space:]]' or length(p_answer)>200000 then
    raise exception 'invalid answer';
  end if;
  select d.* into item from public.solit_reviews_data d
    join public.student_questions q on q.id=d.question_id join public.lectures l on q.lecture_id=l.id
    where d.id=p_id and d.active and d.version=p_version and l.teacher_id=auth.uid()
    for update of q,d;
  if not found then raise exception 'review unavailable'; end if;
  if item.body<>p_answer and item.step_index=-1 then
    if exists(select 1 from public.solit_answer_jobs where question_id=item.question_id
      and kind='student_step_help' and status in ('queued','running')) then
      raise exception 'supplement running';
    end if;
    update public.student_questions set answer_text=p_answer where id=item.question_id;
    -- Step boundaries can move after an edit. Never attach obsolete hints to new steps.
    update public.solit_reports set resolved_at=now() where resolved_at is null and review_id in
      (select id from public.solit_reviews_data where question_id=item.question_id and step_index>=0 and active);
    update public.solit_reviews_data set active=false where question_id=item.question_id and step_index>=0 and active;
  end if;
  update public.solit_reviews_data set body=p_answer,version=version+1,reviewed_at=now(),
    modified=modified or body<>p_answer where id=p_id;
  update public.solit_reports set resolved_at=now() where review_id=p_id and resolved_at is null;
end;
$$;

create or replace function public.solit_answer_result(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object('status',j.status,'answer',case when d.active=false then null else coalesce(d.body,j.answer) end)
  from public.solit_answer_jobs j left join public.solit_reviews_data d on d.id=j.id
  where j.id=p_id and j.owner_id=auth.uid();
$$;
revoke all on function public.solit_reviews(),public.solit_my_answers(uuid),public.solit_report(uuid,int,text),
 public.solit_review_answer(uuid,int,text),public.solit_admin_reports() from public,anon;
grant execute on function public.solit_reviews(),public.solit_my_answers(uuid),public.solit_report(uuid,int,text),
 public.solit_review_answer(uuid,int,text),public.solit_admin_reports() to authenticated;
commit;
