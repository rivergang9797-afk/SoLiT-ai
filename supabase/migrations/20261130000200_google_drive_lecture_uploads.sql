-- Store lecture videos in the operator's private Google Drive.
-- The database remains authoritative for teacher and student access.
alter table public.lectures
  alter column storage_path drop not null,
  add column if not exists storage_provider text not null default 'supabase'
    check (storage_provider in ('supabase', 'google_drive')),
  add column if not exists drive_file_id text;

alter table public.solit_google_drive_connection
  add column if not exists root_folder_id text;
grant select, update on public.solit_google_drive_connection to service_role;
notify pgrst, 'reload schema';

create unique index if not exists lectures_drive_file_id_uidx
  on public.lectures (drive_file_id) where drive_file_id is not null;

alter table public.teacher_lecture_folders
  add column if not exists drive_folder_id text;

create table if not exists public.solit_drive_teacher_roots (
  teacher_id uuid primary key references public.profiles(id) on delete cascade,
  drive_folder_id text not null unique,
  created_at timestamptz not null default now()
);

create table if not exists public.solit_drive_upload_sessions (
  id uuid primary key default gen_random_uuid(),
  lecture_id uuid not null unique default gen_random_uuid(),
  teacher_id uuid not null references public.profiles(id) on delete cascade,
  folder_id uuid not null references public.teacher_lecture_folders(id) on delete cascade,
  drive_folder_id text not null,
  title text not null,
  original_filename text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  drive_file_id text unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours'),
  completed_at timestamptz
);

alter table public.solit_drive_teacher_roots enable row level security;
alter table public.solit_drive_upload_sessions enable row level security;
revoke all on public.solit_drive_teacher_roots from anon, authenticated;
revoke all on public.solit_drive_upload_sessions from anon, authenticated;
grant all on public.solit_drive_teacher_roots to service_role;
grant all on public.solit_drive_upload_sessions to service_role;
grant all on public.lectures to service_role;
grant all on public.teacher_lecture_folders to service_role;
grant all on public.solit_google_drive_connection to service_role;

-- Lecture rows are now created by the trusted upload function. Keep reads
-- available to each teacher and their enrolled students.
drop policy if exists "Teachers manage their own lectures" on public.lectures;
drop policy if exists "Teachers read their own lectures" on public.lectures;
create policy "Teachers read their own lectures"
  on public.lectures for select to authenticated
  using (teacher_id = (select auth.uid()) and exists (
    select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'teacher'
  ));
revoke insert, update, delete on public.lectures from authenticated;
grant select on public.lectures to authenticated;

notify pgrst, 'reload schema';

