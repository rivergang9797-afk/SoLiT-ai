-- Store generated lecture-grounded answers while keeping answer writes server-only.
alter table public.student_questions
  add column if not exists answer_text text,
  add column if not exists answered_at timestamptz;

-- Students may submit and read their own questions. The Edge Function, using
-- service_role after validating the caller and enrollment, owns status/answer writes.
drop policy if exists "Students manage their own questions" on public.student_questions;
drop policy if exists "Students read their own questions" on public.student_questions;
create policy "Students read their own questions"
  on public.student_questions for select to authenticated
  using (
    student_id = (select auth.uid())
    and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'student')
  );

drop policy if exists "Students submit their own enrolled questions" on public.student_questions;
create policy "Students submit their own enrolled questions"
  on public.student_questions for insert to authenticated
  with check (
    student_id = (select auth.uid())
    and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'student')
    and status = 'submitted'
    and answer_text is null
    and answered_at is null
    and lecture_id is not null
    and exists (
      select 1
      from public.lectures l
      join public.teacher_students ts on ts.teacher_id = l.teacher_id
      where l.id = lecture_id
        and ts.student_id = (select auth.uid())
        and l.folder_name = any(ts.folder_names)
    )
  );

revoke update, delete on public.student_questions from authenticated;
grant select, insert on public.student_questions to authenticated;

-- A teacher may temporarily upload a test problem under their own private path.
-- The answer function deletes this file after processing.
drop policy if exists "Teachers upload private preview questions" on storage.objects;
create policy "Teachers upload private preview questions"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'question-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (storage.foldername(name))[2] = 'preview'
    and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'teacher')
  );

drop policy if exists "Teachers delete private preview questions" on storage.objects;
create policy "Teachers delete private preview questions"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'question-images'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (storage.foldername(name))[2] = 'preview'
    and exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'teacher')
  );

notify pgrst, 'reload schema';
