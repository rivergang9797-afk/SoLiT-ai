-- Let teachers rename only their own lecture titles without granting direct
-- UPDATE access to the lectures table.
create or replace function public.rename_teacher_lecture(
  p_lecture_id uuid,
  p_title text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id uuid := auth.uid();
  v_title text := trim(coalesce(p_title, ''));
begin
  if v_teacher_id is null or not exists (
    select 1 from public.profiles p
    where p.id = v_teacher_id and p.role = 'teacher'
  ) then
    raise exception '강사 계정만 강의 제목을 수정할 수 있습니다.';
  end if;

  if char_length(v_title) not between 1 and 160 then
    raise exception '강의 제목은 1~160자로 입력해 주세요.';
  end if;

  update public.lectures
  set title = v_title
  where id = p_lecture_id and teacher_id = v_teacher_id;

  if not found then
    raise exception '수정할 강의를 찾을 수 없습니다.';
  end if;
end;
$$;

revoke all on function public.rename_teacher_lecture(uuid, text) from public, anon;
grant execute on function public.rename_teacher_lecture(uuid, text) to authenticated;

notify pgrst, 'reload schema';
