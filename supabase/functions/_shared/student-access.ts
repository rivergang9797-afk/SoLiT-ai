export const questionFields = "id,student_id,lecture_id,question_text,image_path,mime_type,status,answer_text";
export const enrollmentFields = "teacher_id,student_id,folder_names";

// Use the same API and column permissions as the student route without returning student data.
export async function checkStudentAccess(service: any) {
  const [question, enrollment, transition] = await Promise.all([
    service.from("student_questions").select(questionFields).limit(0),
    service.from("teacher_students").select(enrollmentFields).limit(0),
    service.rpc("solit_student_answer_access"),
  ]);
  if (question.error) return "학생 질문 조회 실패";
  if (enrollment.error) return "수강 정보 조회 실패";
  if (transition.error || transition.data !== true) return "학생 답변 저장 권한 확인 실패";
  return null;
}
