-- Store one operator-owned Google Drive connection for SoLiT's shared storage.
-- Refresh tokens are encrypted by the Edge Function and are never exposed to clients.
create table if not exists public.solit_google_drive_connection (
  singleton boolean primary key default true check (singleton),
  google_email text not null,
  refresh_token_ciphertext text not null,
  refresh_token_iv text not null,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.google_drive_oauth_states (
  state_hash text primary key,
  operator_user_id uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists google_drive_oauth_states_expires_idx
  on public.google_drive_oauth_states (expires_at);

alter table public.solit_google_drive_connection enable row level security;
alter table public.google_drive_oauth_states enable row level security;
revoke all on public.solit_google_drive_connection from anon, authenticated;
revoke all on public.google_drive_oauth_states from anon, authenticated;
grant all on public.solit_google_drive_connection to service_role;
grant all on public.google_drive_oauth_states to service_role;

create or replace function public.consume_google_drive_oauth_state(p_state_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operator_user_id uuid;
begin
  delete from public.google_drive_oauth_states
  where state_hash = p_state_hash and expires_at > now()
  returning operator_user_id into v_operator_user_id;
  return v_operator_user_id;
end;
$$;
revoke all on function public.consume_google_drive_oauth_state(text) from public, anon, authenticated;
grant execute on function public.consume_google_drive_oauth_state(text) to service_role;
