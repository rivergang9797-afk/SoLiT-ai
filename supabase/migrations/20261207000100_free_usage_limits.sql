-- Free plan limits. Admin profiles are exempt from all usage caps.
alter table public.profiles
  add column if not exists is_admin boolean not null default false;

create table if not exists public.teacher_preview_questions (
  id uuid primary key default gen_random_uuid(),
  teacher_id uuid not null references public.profiles(id) on delete cascade,
  lecture_id uuid not null references public.lectures(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.teacher_preview_questions enable row level security;
drop policy if exists "Teachers read their own preview usage" on public.teacher_preview_questions;
create policy "Teachers read their own preview usage"
  on public.teacher_preview_questions for select to authenticated
  using (teacher_id = (select auth.uid()));
revoke all on public.teacher_preview_questions from anon, authenticated;
grant select on public.teacher_preview_questions to authenticated;
grant all on public.teacher_preview_questions to service_role;

-- Reserve a lecture slot atomically before the browser starts uploading to Drive.
create or replace function public.reserve_lecture_upload(
  p_session_id uuid,
  p_lecture_id uuid,
  p_teacher_id uuid,
  p_folder_id uuid,
  p_drive_folder_id text,
  p_title text,
  p_original_filename text,
  p_mime_type text,
  p_size_bytes bigint,
  p_upload_session_uri text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_admin boolean;
  v_count integer;
begin
  select p.is_admin into v_is_admin
  from public.profiles p
  where p.id = p_teacher_id and p.role = 'teacher'
  for update;
  if not found then raise exception '강사 계정만 강의를 등록할 수 있습니다.'; end if;

  if not coalesce(v_is_admin, false) then
    select count(*) into v_count from public.lectures l where l.teacher_id = p_teacher_id;
    select v_count + count(*) into v_count
      from public.solit_drive_upload_sessions s
      where s.teacher_id = p_teacher_id and s.completed_at is null and s.expires_at > now()
        and not exists (select 1 from public.lectures l where l.id = s.lecture_id);
    if v_count >= 3 then raise exception '무료 강의 등록 한도(3개)를 모두 사용했습니다.'; end if;
  end if;

  insert into public.solit_drive_upload_sessions (
    id, lecture_id, teacher_id, folder_id, drive_folder_id, title,
    original_filename, mime_type, size_bytes, upload_session_uri
  ) values (
    p_session_id, p_lecture_id, p_teacher_id, p_folder_id, p_drive_folder_id, p_title,
    p_original_filename, p_mime_type, p_size_bytes, p_upload_session_uri
  );
end;
$$;
revoke all on function public.reserve_lecture_upload(uuid, uuid, uuid, uuid, text, text, text, text, bigint, text) from public, anon, authenticated;
grant execute on function public.reserve_lecture_upload(uuid, uuid, uuid, uuid, text, text, text, text, bigint, text) to service_role;

-- Defense in depth if a lecture row is inserted outside the upload reservation flow.
create or replace function public.enforce_free_lecture_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_admin boolean;
  v_count integer;
begin
  select p.is_admin into v_is_admin from public.profiles p
  where p.id = new.teacher_id and p.role = 'teacher' for update;
  if not found then raise exception '강사 계정을 확인할 수 없습니다.'; end if;
  if coalesce(v_is_admin, false) then return new; end if;
  select count(*) into v_count from public.lectures l where l.teacher_id = new.teacher_id and l.id <> new.id;
  if v_count >= 3 then raise exception '무료 강의 등록 한도(3개)를 모두 사용했습니다.'; end if;
  return new;
end;
$$;
drop trigger if exists enforce_free_lecture_limit on public.lectures;
create trigger enforce_free_lecture_limit
  before insert on public.lectures
  for each row execute function public.enforce_free_lecture_limit();

create or replace function public.claim_teacher_preview_question(p_teacher_id uuid, p_lecture_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_is_admin boolean;
  v_used integer;
begin
  select p.is_admin into v_is_admin from public.profiles p
  where p.id = p_teacher_id and p.role = 'teacher' for update;
  if not found then raise exception '강사 계정을 확인할 수 없습니다.'; end if;
  if not exists (
    select 1 from public.lectures l
    where l.id = p_lecture_id and l.teacher_id = p_teacher_id and l.status = 'ready'
  ) then raise exception '분석이 완료된 본인 강의만 테스트할 수 있습니다.'; end if;

  if coalesce(v_is_admin, false) then return 0; end if;
  select count(*) into v_used from public.teacher_preview_questions q
    where q.teacher_id = p_teacher_id and q.lecture_id = p_lecture_id;
  if v_used >= 3 then raise exception '이 강의의 무료 테스트 질문 한도(3회)를 모두 사용했습니다.'; end if;
  insert into public.teacher_preview_questions (teacher_id, lecture_id) values (p_teacher_id, p_lecture_id);
  return v_used + 1;
end;
$$;
revoke all on function public.claim_teacher_preview_question(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_teacher_preview_question(uuid, uuid) to service_role;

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
  if new.lecture_id is null then raise exception '질문할 강의를 확인할 수 없습니다.'; end if;
  perform pg_advisory_xact_lock(hashtextextended(new.student_id::text || ':' || new.lecture_id::text, 0));
  select p.is_admin into v_is_admin from public.profiles p where p.id = new.student_id;
  if coalesce(v_is_admin, false) then return new; end if;
  select count(*) into v_used from public.student_questions q
    where q.student_id = new.student_id and q.lecture_id = new.lecture_id;
  if v_used >= 3 then raise exception '이 강의의 무료 질문 한도(3회)를 모두 사용했습니다.'; end if;
  return new;
end;
$$;
drop trigger if exists enforce_free_student_question_limit on public.student_questions;
create trigger enforce_free_student_question_limit
  before insert on public.student_questions
  for each row execute function public.enforce_free_student_question_limit();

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
  v_is_admin boolean;
  v_roster_count integer;
begin
  select p.is_admin into v_is_admin from public.profiles p
    where p.id = v_teacher_id and p.role = 'teacher' for update;
  if not found then raise exception '강사 계정만 수강생을 등록할 수 있습니다.'; end if;
  if v_email = '' or position('@' in v_email) < 2 then raise exception '학생 이메일을 확인해 주세요.'; end if;

  select array_agg(distinct trim(folder_name)) into v_folders
  from unnest(coalesce(p_folder_names, array[]::text[])) as folders(folder_name)
  where trim(folder_name) <> '';
  if coalesce(cardinality(v_folders), 0) = 0 then raise exception '이용 권한을 줄 폴더를 하나 이상 선택해 주세요.'; end if;
  if exists (
    select 1 from unnest(v_folders) as selected(folder_name)
    where not exists (select 1 from public.teacher_lecture_folders f where f.teacher_id = v_teacher_id and f.folder_name = selected.folder_name)
  ) then raise exception '선택한 폴더 중 내 폴더가 아닌 항목이 있습니다.'; end if;

  if not coalesce(v_is_admin, false) and not exists (
    select 1 from public.teacher_students ts where ts.teacher_id = v_teacher_id and ts.student_email = v_email
  ) then
    select count(*) into v_roster_count from public.teacher_students ts where ts.teacher_id = v_teacher_id;
    if v_roster_count >= 1 then raise exception '무료 수강생 등록 한도(1명)를 모두 사용했습니다.'; end if;
  end if;

  select u.id, p.role, u.email_confirmed_at into v_student_id, v_existing_role, v_confirmed_at
  from auth.users u join public.profiles p on p.id = u.id where lower(u.email) = v_email limit 1;
  if v_student_id is not null and v_existing_role <> 'student' then raise exception '해당 이메일은 학생 계정으로 등록할 수 없습니다.'; end if;
  if v_confirmed_at is null then v_student_id := null; end if;

  insert into public.teacher_students (teacher_id, student_email, student_id, folder_names, updated_at)
  values (v_teacher_id, v_email, v_student_id, v_folders, now())
  on conflict (teacher_id, student_email) do update
    set student_id = excluded.student_id, folder_names = excluded.folder_names, updated_at = now();
  return 'registered';
end;
$$;
revoke all on function public.register_student_by_email(text, text[]) from public, anon;
grant execute on function public.register_student_by_email(text, text[]) to authenticated;

notify pgrst, 'reload schema';
