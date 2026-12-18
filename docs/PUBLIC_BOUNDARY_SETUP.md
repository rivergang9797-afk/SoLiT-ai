# SoLiT 공개 화면·API 정보 노출 점검

## 적용 범위
- 로그인, 회원가입, 업로드, 폴더·수강생 관리, 질의응답의 오류 메시지는 고정된 사용자용 문구 또는 안전한 입력/한도 오류만 표시.
- Edge Functions는 제공자 원문 오류·환경변수명·SQL 오류를 일반 클라이언트에 반환하지 않음. 상세 오류는 서버 로그로 남김.
- 관리자 상태와 Drive 운영자 연결 기능은 기존 DB RLS 및 서버 운영자 체크 유지. 시연 버튼의 하드코딩 개인 이메일은 제거하고 is_admin 계정으로 제한 (모든 관리자에게 허용).
- 답변 모델에 전달하는 프로필에서 내부 근거(evidence), lecture_id, 스키마 밖의 메타데이터 제외. 강의 개념, 적용 조건, 풀이 전략, 예시 등은 유지. 해설 품질 재검증 필요.
- Google Apps Script 공개 GET: 기존 사이트가 쓰는 visitors / scroll_events / tab_final의 추가만 허용; 조회·갱신·삭제 및 임의 탭 접근 차단. 원본 데이터 반송 및 새 수식 삽입 방지. Health Check doPost 유지.
- 방문 기록 URL은 마케팅 파라미터와 승인된 페이지 해시만 유지. 외부 referrer는 origin만 수집.
- DB migration으로 lectures 및 teacher_lecture_folders의 Drive 파일/폴더 ID와 저장 공급자를 클라이언트 조회에서 제외. 기존 Storage RLS가 참조하는 storage_path는 호환성을 위해 유지.
- Netlify가 website/를 publish하는 경우 운영 문서와 analytics 소스 파일 접근을 404로 제한.

## 적용 방법
1. 직전 SoLiT-health-check.patch가 적용된 프로젝트에서 이 패치를 적용. 먼저 git apply --check로 충돌을 확인.
2. **최우선: Apps Script 편집기에서 website/analytics/Code.gs 내용으로 교체**. 기존 스크립트 속성은 그대로 유지하고 배포 관리에서 현재 사용 중인 모든 활성 웹앱 배포를 새 버전으로 변경하거나 쓰지 않는 배포를 보관 처리. 기존 URL 유지. 별도 클라이언트가 read/update/delete를 쓰는 경우 영향을 받으므로 사전 확인.
3. Supabase SQL Editor에서 supabase/migrations/20261217000200_hide_internal_drive_metadata.sql 실행. 직전 Health Check migration도 적용되어 있어야 관리자 상태 기능 작동.
4. Edge Functions 재배포:
   ```bash
   npx --yes supabase functions deploy drive-upload --project-ref cugdugfisicesidexszp
   npx --yes supabase functions deploy drive-oauth --project-ref cugdugfisicesidexszp
   npx --yes supabase functions deploy answer-student-question --project-ref cugdugfisicesidexszp
   npx --yes supabase functions deploy lecture-analysis-worker --project-ref cugdugfisicesidexszp
   ```
   직전 Health Check 패치 적용 전이었다면 system-health 함수 배포 및 기존 Health Check 설정 안내도 수행.
5. Git commit/push 후 Netlify 배포 확인. 강사/학생 로그인, 무료 한도 메시지, 업로드, 강의 목록, 질문 생성, 관리자 상태, 출시 알림 신청을 각각 테스트.
6. SQL Editor에서 anon/authenticated/서비스 역할 권한을 확인하고 일반 계정의 Drive ID 조회가 거부되는지 테스트. 운영 DB SQL 실행은 아직 수행하지 않았음.

## 남은 리스크 / 확인 범위
- 실제 배포된 Apps Script 버전 또는 실사용 계정 접근권한은 확인하지 않았음. 과거 조회·삭제가 실제로 가능했는지나 누군가 데이터를 조회했다는 증거는 없음.
- 기존 공개 GitHub 저장소의 내용·커밋 이력 자체와 브라우저 개발자 도구의 네트워크 요청은 문구 변경으로 숨길 수 없음. 공개 저장소를 비공개로 전환하거나 민감한 운영 내용을 별도 private repo로 분리하는 것은 사용자 결정 사항.
- Supabase publishable key와 프로젝트 URL은 공개용. 서비스 역할 키, Gemini 키, Google OAuth 비밀값은 공개 코드에 넣지 않음.
- Drive 브라우저 직업로드는 실제 업로드 URI가 브라우저에 필요하며 권한이 제한된 임시 세션으로 취급. 기존 흐름을 그대로 유지.
- 공개 통계 추가 API의 허위 이벤트/스팸 가능성과 출시 알림 입력이 JSONP GET 요청에 포함되는 구조는 남음. 향후 서버 경유 POST, 입력 제한 강화 및 요청 제한 필요. 기존 통계와 개인정보 보존·삭제 정책은 별도 검토 권장.
- LLM 프롬프트 지시는 완전한 유출 방지책이 아니며 모델 출력의 수학 정확성 및 내부 데이터 노출에 대한 실제 테스트 필요.
- 테스트: Node 단위 테스트 5개, 기존 모니터링 Python 테스트 4개, 브라우저 JS/Apps Script/TS 구문 확인. 실제 로그인/Google Drive/API/DB integration은 미검증.
