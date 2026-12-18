-- Keep only the fields consumed by the installed web app and the existing
-- legacy storage RLS policy. The trusted service role retains full access.
revoke select on public.lectures from public, anon, authenticated;
grant select (id,teacher_id,title,storage_path,original_filename,mime_type,size_bytes,status,created_at,folder_name)
  on public.lectures to authenticated;
revoke select on public.teacher_lecture_folders from public, anon, authenticated;
grant select (id,teacher_id,folder_name,created_at)
  on public.teacher_lecture_folders to authenticated;
notify pgrst, 'reload schema';
