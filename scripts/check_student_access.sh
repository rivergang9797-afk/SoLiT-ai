#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
ref=cugdugfisicesidexszp
export SUPABASE_TELEMETRY_DISABLED=1
cli="$HOME/.npm/_npx/aa8e5c70f9d8d161/node_modules/.bin/supabase"
sb(){ if [[ -x "$cli" ]]; then "$cli" "$@"; else npx --yes supabase@3.8.0 "$@"; fi; }
check(){
  sb db query --remote="$ref" --read-only "
  select
    (select bool_and(has_column_privilege('service_role','public.student_questions',c,'SELECT'))
      from unnest(array['id','student_id','lecture_id','question_text','image_path','mime_type','status','answer_text']) t(c)) as question_read,
    (select bool_and(has_column_privilege('service_role','public.teacher_students',c,'SELECT'))
      from unnest(array['teacher_id','student_id','folder_names']) t(c)) as enrollment_read,
    (select bool_and(has_column_privilege('service_role','public.student_questions',c,'UPDATE'))
      from unnest(array['status','answer_text','answered_at']) t(c)) as answer_write,
    (select count(*) from public.student_questions where status='submitted' and created_at>now()-interval '24 hours') as submitted_24h"
}
case "${1:-}" in
  --check) check ;;
  --apply)
    check
    sb db query --remote="$ref" --file supabase/migrations/20261225000200_student_answer_access.sql --yes
    check
    ;;
  *) echo 'Use --check or --apply'; exit 2 ;;
esac
