# Student answer flow setup

The app records successful account sign-ups and email confirmations in the
existing `scroll_events` analytics sheet as `signup_submitted` and
`signup_confirmed`. Events include account role and confirmation status, not the
email address. The landing page's separate launch-notification form records
`lead_signup`; people who opt in to lecture analysis updates also generate
`lecture_analysis_interest`. Those events record the selected role and video
availability, without an email address.

## 답변 생성 및 배포

[질의응답 워커 운영 가이드](../supabase/functions/answer-worker/README.md)에 DB, Modal, Supabase 설정 및 배포 순서를 정리했습니다.

학생 질문, 강사 미리보기, 단계별 보충 설명은 같은 비동기 경로를 사용합니다.
웹은 접수 ID로 3초마다 결과를 확인합니다. 학생은 페이지를 닫아도 질문하기 화면의 최근 질문에서 답변을 다시 볼 수 있습니다.
강사 미리보기와 보충 설명은 현재 화면에만 표시됩니다. 학생 답변은 생성 완료 시 바로 공개되며 강사 승인 절차는 아직 없습니다.

기존 동기 응답도 표시할 수 있으므로 웹을 먼저 배포합니다. 구버전 브라우저에서는 새 응답을 처리하지 못하므로 새로고침이 필요합니다.
브라우저에는 Modal 인증 정보와 Gemini 키를 넣지 않습니다.

## Analytics

The analytics events appear in the existing `scroll_events` sheet. Check that
an account sign-up creates `signup_submitted`, then follow the confirmation
link and check for `signup_confirmed`. A successful launch-notification form
submission creates `lead_signup`; the optional analysis-interest checkbox also
creates `lecture_analysis_interest`. These analytics events do not include an
email address.
