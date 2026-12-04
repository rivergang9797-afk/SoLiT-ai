-- Persistent teacher-owned lecture folders. Existing lecture folders are imported.
create table if not exists public.teacher_lecture_folders (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.profiles(id) on delete cascade,
  folder_name text not null check (char_length(trim(folder_name)) between 1 and 100),
  created_at timestamptz not null default now(),
  unique (teacher_id, folder_name)
);

insert into public.teacher_lecture_folders (teacher_id, folder_name)
select distinct source.teacher_id, source.folder_name
from (
  select teacher_id, trim(folder_name) as folder_name
  from public.lectures
  where trim(folder_name) <> ''
  union
  select ts.teacher_id, trim(folder_name) as folder_name
  from public.teacher_students ts
  cross join lateral unnest(ts.folder_names) as folders(folder_name)
  where trim(folder_name) <> ''
) source
on conflict (teacher_id, folder_name) do nothing;

create index if not exists teacher_lecture_folders_teacher_created_idx
  on public.teacher_lecture_folders (teacher_id, created_at);

alter table public.teacher_lecture_folders enable row level security;
revoke all on public.teacher_lecture_folders from anon, authenticated;
grant select on public.teacher_lecture_folders to authenticated;

drop policy if exists "Teachers read their own lecture folders" on public.teacher_lecture_folders;
create policy "Teachers read their own lecture folders"
  on public.teacher_lecture_folders for select to authenticated
  using (teacher_id = (select auth.uid()) and exists (
    select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'teacher'
  ));

create or replace function public.create_teacher_lecture_folder(p_folder_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id uuid := auth.uid();
  v_name text := trim(coalesce(p_folder_name, ''));
  v_id uuid;
begin
  if v_teacher_id is null or not exists (
    select 1 from public.profiles p where p.id = v_teacher_id and p.role = 'teacher'
  ) then raise exception '강사 계정만 폴더를 만들 수 있습니다.'; end if;
  if char_length(v_name) not between 1 and 100 then raise exception '폴더 이름은 1~100자로 입력해 주세요.'; end if;
  if exists (select 1 from public.teacher_lecture_folders f where f.teacher_id = v_teacher_id and lower(trim(f.folder_name)) = lower(v_name)) then
    raise exception '같은 이름의 폴더가 이미 있습니다.';
  end if;
  insert into public.teacher_lecture_folders (teacher_id, folder_name) values (v_teacher_id, v_name) returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.rename_teacher_lecture_folder(p_old_name text, p_new_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id uuid := auth.uid();
  v_old text := trim(coalesce(p_old_name, ''));
  v_new text := trim(coalesce(p_new_name, ''));
begin
  if v_teacher_id is null or not exists (
    select 1 from public.profiles p where p.id = v_teacher_id and p.role = 'teacher'
  ) then raise exception '강사 계정만 폴더를 수정할 수 있습니다.'; end if;
  if char_length(v_new) not between 1 and 100 then raise exception '폴더 이름은 1~100자로 입력해 주세요.'; end if;
  if not exists (select 1 from public.teacher_lecture_folders f where f.teacher_id = v_teacher_id and f.folder_name = v_old) then
    raise exception '폴더를 찾을 수 없습니다.';
  end if;
  if exists (select 1 from public.teacher_lecture_folders f where f.teacher_id = v_teacher_id and lower(trim(f.folder_name)) = lower(v_new) and f.folder_name <> v_old) then
    raise exception '같은 이름의 폴더가 이미 있습니다.';
  end if;

  update public.teacher_lecture_folders set folder_name = v_new where teacher_id = v_teacher_id and folder_name = v_old;
  update public.lectures set folder_name = v_new where teacher_id = v_teacher_id and folder_name = v_old;
  update public.teacher_students ts
  set folder_names = (
    select array_agg(distinct case when f = v_old then v_new else f end)
    from unnest(ts.folder_names) as names(f)
  ), updated_at = now()
  where ts.teacher_id = v_teacher_id and v_old = any(ts.folder_names);
end;
$$;

create or replace function public.delete_teacher_lecture_folder(p_folder_name text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_teacher_id uuid := auth.uid();
  v_name text := trim(coalesce(p_folder_name, ''));
begin
  if v_teacher_id is null or not exists (
    select 1 from public.profiles p where p.id = v_teacher_id and p.role = 'teacher'
  ) then raise exception '강사 계정만 폴더를 삭제할 수 있습니다.'; end if;
  if exists (select 1 from public.lectures l where l.teacher_id = v_teacher_id and l.folder_name = v_name) then
    raise exception '강의가 들어 있는 폴더입니다. 강의를 먼저 옮기거나 삭제해 주세요.';
  end if;
  if exists (
    select 1 from public.teacher_students ts
    where ts.teacher_id = v_teacher_id and v_name = any(ts.folder_names) and cardinality(ts.folder_names) = 1
  ) then raise exception '이 폴더만 이용하도록 등록된 수강생이 있습니다. 수강생 권한을 먼저 변경해 주세요.'; end if;

  update public.teacher_students ts
  set folder_names = array_remove(ts.folder_names, v_name), updated_at = now()
  where ts.teacher_id = v_teacher_id and v_name = any(ts.folder_names);
  delete from public.teacher_lecture_folders where teacher_id = v_teacher_id and folder_name = v_name;
  if not found then raise exception '폴더를 찾을 수 없습니다.'; end if;
end;
$$;

revoke all on function public.create_teacher_lecture_folder(text) from public, anon;
revoke all on function public.rename_teacher_lecture_folder(text, text) from public, anon;
revoke all on function public.delete_teacher_lecture_folder(text) from public, anon;
grant execute on function public.create_teacher_lecture_folder(text) to authenticated;
grant execute on function public.rename_teacher_lecture_folder(text, text) to authenticated;
grant execute on function public.delete_teacher_lecture_folder(text) to authenticated;
