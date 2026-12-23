-- Keep the original submission, but release its slot on a reading failure.
begin;
alter table public.student_questions add column unreadable boolean not null default false;
create or replace function public.enforce_free_student_question_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_admin boolean;
  v_used integer;
begin
  new.unreadable:=false;
  if new.lecture_id is null then raise exception '질문할 강의를 확인할 수 없습니다.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.student_id::text || ':' || new.lecture_id::text, 0));
  select p.is_admin into v_is_admin from public.profiles p where p.id = new.student_id;
  if coalesce(v_is_admin, false) then return new; end if;
  select count(*) into v_used from public.student_questions q
    where q.student_id = new.student_id and q.lecture_id = new.lecture_id and not q.unreadable;
  if v_used >= 3 then raise exception '이 강의의 무료 질문 한도(3회)를 모두 사용했습니다.'; end if;
  return new;
end;
$$;

create function public.solit_flag_unreadable() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.status='processing' and new.status='answered' then
    new.unreadable:=coalesce(starts_with(new.answer_text,'[문제 판독 불가]'),false);
  end if;
  return new;
end;
$$;
create trigger flag_unreadable before update of status on public.student_questions
 for each row execute function public.solit_flag_unreadable();
commit;
