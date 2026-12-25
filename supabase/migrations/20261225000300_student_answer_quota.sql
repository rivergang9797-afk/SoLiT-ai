begin;
-- Count successful answers, reserving capacity only while a worker owns a job.
create or replace function public.enforce_free_student_question_limit()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='INSERT' then new.unreadable:=false; end if;
  if new.lecture_id is null then raise exception '질문할 강의를 확인해 주세요.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.student_id::text || ':' || new.lecture_id::text, 0));
  if exists(select 1 from public.profiles where id=new.student_id and is_admin) then return new; end if;
  if (select count(*) from public.student_questions q
      where q.student_id=new.student_id and q.lecture_id=new.lecture_id
        and (q.status='processing' or (q.status='answered' and not q.unreadable))) >= 3 then
    raise exception '이 강의의 무료 질문 한도(3회)를 모두 사용했습니다.' using errcode='P0303';
  end if;
  return new;
end;
$$;
-- The insert trigger already exists. Recheck when a saved question enters the queue,
-- including retries submitted before the limit was reached.
drop trigger if exists reserve_student_answer_slot on public.student_questions;
create trigger reserve_student_answer_slot before update of status on public.student_questions
 for each row when (new.status='processing' and old.status in ('submitted','failed'))
 execute function public.enforce_free_student_question_limit();
commit;
