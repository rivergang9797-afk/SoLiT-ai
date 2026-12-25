begin;
-- The answer function reads a student's own submission and verifies enrollment.
-- The invoker-rights answer_transition trigger also writes the result.
grant select (id,student_id,lecture_id,question_text,image_path,mime_type,status,answer_text),
      update (status,answer_text,answered_at) on public.student_questions to service_role;
grant select (teacher_id,student_id,folder_names) on public.teacher_students to service_role;

create or replace function public.solit_student_answer_access() returns boolean
language sql stable security invoker set search_path='' as $$
  select bool_and(has_column_privilege(current_user,'public.student_questions',col,'UPDATE'))
  from unnest(array['status','answer_text','answered_at']) as fields(col);
$$;
revoke all on function public.solit_student_answer_access() from public,anon,authenticated;
grant execute on function public.solit_student_answer_access() to service_role;
notify pgrst,'reload schema';
commit;
