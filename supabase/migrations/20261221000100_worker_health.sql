-- Each process owns its probes. A restart must not inherit an older process's results.
alter table public.solit_analysis_worker_presence
  drop constraint if exists solit_analysis_worker_presence_worker_type_check,
  add constraint solit_analysis_worker_presence_worker_type_check
    check (worker_type in ('local','vessl')),
  add column if not exists drive_roundtrip jsonb,
  add column if not exists worker_gemini jsonb,
  add column if not exists worker_stt jsonb;
notify pgrst, 'reload schema';
