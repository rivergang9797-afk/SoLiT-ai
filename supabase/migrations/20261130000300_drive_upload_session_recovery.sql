-- Keep Drive's resumable upload URL server-side so the backend can check
-- whether the final chunk arrived when the browser cannot read Google's reply.
alter table public.solit_drive_upload_sessions
  add column if not exists upload_session_uri text;

grant all on public.solit_drive_upload_sessions to service_role;
notify pgrst, 'reload schema';
