-- Allow student access to any teacher-owned folder, even before a lecture is uploaded.
create or replace function public.register_student_by_email(p_student_email text, p_folder_names text[])
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id uuid := auth.uid();
  v_email text := lower(trim(coalesce(p_student_email, '')));
  v_folders text[];
  v_student_id uuid;
  v_existing_role text;
  v_confirmed_at timestamptz;
begin
  if v_teacher_id is null or not exists (
    select 1 from public.profiles p where p.id = v_teacher_id and p.role = 'teacher'
  ) then
    raise exception '강사 계정만 수강생을 등록할 수 있습니다.';
  end if;
  if v_email = '' or position('@' in v_email) < 2 then
    raise exception '학생 이메일을 확인해 주세요.';
  end if;

  select array_agg(distinct trim(folder_name)) into v_folders
  from unnest(coalesce(p_folder_names, array[]::text[])) as folders(folder_name)
  where trim(folder_name) <> '';
  if coalesce(cardinality(v_folders), 0) = 0 then
    raise exception '이용 권한을 줄 폴더를 하나 이상 선택해 주세요.';
  end if;
  if exists (
    select 1 from unnest(v_folders) as selected(folder_name)
    where not exists (
      select 1 from public.teacher_lecture_folders f
      where f.teacher_id = v_teacher_id and f.folder_name = selected.folder_name
    )
  ) then
    raise exception '선택한 폴더 중 내 폴더가 아닌 항목이 있습니다.';
  end if;

  select u.id, p.role, u.email_confirmed_at into v_student_id, v_existing_role, v_confirmed_at
  from auth.users u
  join public.profiles p on p.id = u.id
  where lower(u.email) = v_email
  limit 1;
  if v_student_id is not null and v_existing_role <> 'student' then
    raise exception '해당 이메일은 학생 계정으로 등록할 수 없습니다.';
  end if;
  if v_confirmed_at is null then v_student_id := null; end if;

  insert into public.teacher_students (teacher_id, student_email, student_id, folder_names, updated_at)
  values (v_teacher_id, v_email, v_student_id, v_folders, now())
  on conflict (teacher_id, student_email) do update
    set student_id = excluded.student_id,
        folder_names = excluded.folder_names,
        updated_at = now();

  return 'registered';
end;
$$;

revoke all on function public.register_student_by_email(text, text[]) from public, anon;
grant execute on function public.register_student_by_email(text, text[]) to authenticated;

notify pgrst, 'reload schema';
