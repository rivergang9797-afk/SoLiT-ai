begin;
-- Only the wrapper below may be called by students. The queue uses the row owner.
create or replace function public.solit_unlimited_lectures_for(p_student uuid)
returns setof uuid language sql stable security definer set search_path='' as $$
  select l.id from public.lectures l
  join public.profiles p on p.id=l.teacher_id and p.is_admin and p.role='teacher'
  join public.teacher_students ts on ts.teacher_id=l.teacher_id
    and ts.student_id=p_student and l.folder_name=any(ts.folder_names);
$$;
revoke all on function public.solit_unlimited_lectures_for(uuid) from public,anon,authenticated;

create or replace function public.solit_my_unlimited_lectures()
returns uuid[] language sql stable security definer set search_path='' as $$
  select array(select public.solit_unlimited_lectures_for(auth.uid()));
$$;
revoke all on function public.solit_my_unlimited_lectures() from public,anon;
grant execute on function public.solit_my_unlimited_lectures() to authenticated;

-- Count successful answers, reserving capacity only while a worker owns a job.
create or replace function public.enforce_free_student_question_limit()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then new.unreadable:=false; end if;
  if new.lecture_id is null then raise exception '질문할 강의를 확인해 주세요.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.student_id::text || ':' || new.lecture_id::text, 0));
  if exists(select 1 from public.profiles where id=new.student_id and is_admin) then return new; end if;
  if new.lecture_id in (select public.solit_unlimited_lectures_for(new.student_id)) then return new; end if;
  if (select count(*) from public.student_questions q
      where q.student_id=new.student_id and q.lecture_id=new.lecture_id
        and (q.status='processing' or (q.status='answered' and not q.unreadable))) >= 3 then
    raise exception '이 강의의 무료 질문 한도(3회)를 모두 사용했습니다.' using errcode='P0303';
  end if;
  return new;
end;
$$;
notify pgrst, 'reload schema';
commit;
