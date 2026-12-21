-- Survives worker crashes and lecture/job deletion. Only the broker may manage grants.
create table if not exists public.solit_drive_reader_grants (
  file_id text primary key,
  grant_id uuid not null unique default gen_random_uuid(),
  owner_key text not null,
  reader_email text not null,
  permission_id text,
  created_at timestamptz not null default now(),
  cleanup_at timestamptz not null default (now() + interval '9 minutes'),
  claimed_until timestamptz not null default '-infinity'
);
alter table public.solit_drive_reader_grants enable row level security;
revoke all on public.solit_drive_reader_grants from public, anon, authenticated;
grant select,insert,update,delete on public.solit_drive_reader_grants to service_role;
create index if not exists solit_drive_reader_due on public.solit_drive_reader_grants(cleanup_at);
notify pgrst, 'reload schema';
