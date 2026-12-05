-- The answer Edge Function uses the service role to validate account roles.
-- Give it only the profile read access it needs.
grant select on public.profiles to service_role;
