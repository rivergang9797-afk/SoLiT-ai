-- Latest sanitized health results, separate from customer data and analytics.
create table if not exists public.solit_system_health (
  component text primary key,
  status text not null check (status in ('operational','degraded','offline','unknown')),
  detail text not null default '',
  checked_at timestamptz not null default now()
);
alter table public.solit_system_health enable row level security;
revoke all on public.solit_system_health from public, anon, authenticated;
grant select on public.solit_system_health to authenticated;
grant all on public.solit_system_health to service_role;
drop policy if exists "Admins read system health" on public.solit_system_health;
create policy "Admins read system health" on public.solit_system_health
  for select to authenticated using (
    exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.is_admin)
  );
notify pgrst, 'reload schema';
