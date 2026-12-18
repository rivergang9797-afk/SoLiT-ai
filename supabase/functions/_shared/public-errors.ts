// Exact user-actionable error messages only. Provider/SQL/secret details are
// logged by the caller and never reflected to an untrusted client.
const authErrors = new Set(["로그인 세션이 필요합니다.","로그인 세션을 확인할 수 없습니다."]);
const permissionErrors = new Set(["강사 계정만 강의 자료를 관리할 수 있습니다.","이용 권한을 확인할 수 없습니다."]);
const uploadErrors = new Set([
  "강의 제목은 1~160자로 입력해 주세요.","강의 폴더와 자료 파일을 확인해 주세요.",
  "지원하지 않는 강의 자료 형식입니다.","자료 파일 크기를 확인할 수 없습니다.",
  "강의 자료는 파일당 10 MiB까지 업로드할 수 있습니다.","강의 자료는 파일당 100 MiB까지 업로드할 수 있습니다.",
  "선택한 폴더가 현재 강사 계정에 등록되어 있지 않습니다. 폴더를 다시 선택해 주세요.",
  "업로드 완료 정보를 확인할 수 없습니다.","업로드 세션이 만료됐거나 권한이 없습니다.",
  "업로드 세션이 만료됐습니다. 다시 업로드해 주세요.","강의 폴더가 삭제되어 업로드를 완료할 수 없습니다.",
  "무료 강의 등록 한도(3개)를 모두 사용했습니다.","강사 계정만 강의를 등록할 수 있습니다."
]);
const answerErrors = new Set([
  "질문 파일은 10MB 이하만 처리할 수 있습니다.","지원하지 않는 질문 파일 형식입니다.",
  "이 강의의 무료 테스트 질문 한도(3회)를 모두 사용했습니다.",
  "분석이 완료된 본인 강의만 테스트할 수 있습니다.",
  "답변이 완성되지 않아 저장하지 않았습니다. 잠시 후 다시 요청해 주세요."
]);
export function publicUploadError(error:unknown) {
  const message=error instanceof Error?error.message:"";
  if(authErrors.has(message))return {message:"로그인 세션을 확인할 수 없습니다. 다시 로그인해 주세요.",status:401};
  if(permissionErrors.has(message))return {message:"이용 권한을 확인할 수 없습니다.",status:403};
  if(message==="Google Drive 업로드 세션이 만료됐습니다. 다시 업로드해 주세요.")return {message:"업로드 세션이 만료됐습니다. 다시 업로드해 주세요.",status:400};
  if(uploadErrors.has(message))return {message,status:message.startsWith("무료")?409:400};
  return {message:"일시적인 서비스 오류로 자료를 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",status:503};
}
export function publicAnswerError(error:unknown) {
  const message=error instanceof Error?error.message:"";
  if(answerErrors.has(message))return {message,status:message.includes("한도")?409:message.includes("완성되지")?503:400};
  return {message:"답변을 만들지 못했습니다. 잠시 후 다시 요청해 주세요.",status:503};
}
export function publicOAuthError(error:unknown){
  const message=error instanceof Error?error.message:"";
  if(authErrors.has(message))return {message:"로그인 세션을 확인할 수 없습니다. 다시 로그인해 주세요.",status:401};
  if(message==="이용 권한을 확인할 수 없습니다.")return {message,status:403};
  return {message:"연결 요청을 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",status:503};
}
