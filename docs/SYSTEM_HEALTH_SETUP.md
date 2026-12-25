# SoLiT Health Check 운영 설정

## 범위
- GitHub Actions: 5분 간격 실행 요청 (실제 실행은 지연될 수 있음), 수동 실행 지원.
- Supabase: 웹, DB, Auth 설정 API, 답변 함수 인증 진입, VESSL 생존 신호, 분석 대기열, Drive OAuth 갱신/폴더 권한을 점검.
- 해설용 GPT(openai)와 강의 분석용 Gemini(worker_gemini)를 별도로 점검합니다. GPT는 30분 간격으로 실제 Modal 해설 워커에서 같은 모델과 키로 고정 문구를 전송합니다. 최대 출력은 256토큰이며 외부 API 및 Modal 비용이 발생할 수 있습니다. 학생 자료, 질문 등록, DB 답변 저장은 점검하지 않습니다.
- 배포 순서는 modal_answer.py → Supabase system-health → 웹 및 외부 모니터입니다. 기존 MODAL_ANSWER_URL, MODAL_ANSWER_KEY, MODAL_ANSWER_SECRET을 사용합니다. 과거 gemini 상태 행은 무시합니다. original_cleanup은 원본 삭제 마이그레이션 적용이 필요합니다.
- VESSL: 기존 워커 생존 신호 재사용. 별도 스레드에서 1시간마다 Drive 임시 파일의 resumable upload, range download, 원문 비교, 삭제를 테스트하고 워커에서 응답을 검증.
- Google Sheets: 30분 간격으로 기존 로그 탭 존재 여부와 별도 system_health 탭의 고정 셀 쓰기/읽기 확인.
- 관리자 계정의 강사 페이지: 최신 결과 및 날짜; 누락 또는 오래된 결과는 미확인으로 표시.
- 장애/복구 알림: GitHub Actions의 성공/실패 기록 + 선택적 Telegram. 연속 실패 시 반복 전송하지 않음. 공개 저장소의 실행 로그에는 비밀값 또는 상세 에러를 출력하지 않음.

## 순서

1. Supabase SQL Editor에서 `supabase/migrations/20261217000100_system_health.sql` 실행.
2. 서로 다른 임의 비밀값 두 개를 생성 (예: `openssl rand -hex 32` 두 번).
   - `SOLIT_HEALTH_TOKEN`: Supabase Edge Function Secrets와 GitHub Actions repository secrets에 동일하게 설정.
   - `SOLIT_ANALYTICS_HEALTH_TOKEN`: Supabase Edge Function Secrets와 Apps Script의 프로젝트 설정 > 스크립트 속성에 동일하게 설정.
   - Supabase Secrets의 `SOLIT_ANALYTICS_HEALTH_URL`에는 현재 웹사이트에 연결된 Apps Script 웹앱의 /exec 주소를 설정. 웹사이트 JS 또는 Git에 비밀값을 넣지 않음.
   - 선택: GitHub Actions secrets에 `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` 설정. 봇에 먼저 메시지를 보내고, 개인 채팅 또는 승인된 관리 채널의 ID를 사용.
3. `website/analytics/Code.gs`의 새 doPost 함수만 현재 Google Apps Script에 추가. 이미 doPost가 있다면 기존 분기와 병합. 프로젝트 스크립트 속성을 설정한 뒤 기존 배포 관리에서 새 버전으로 변경하여 URL을 유지.
4. 레포 루트에서:
   ```sh
   npx --yes supabase functions deploy system-health --project-ref cugdugfisicesidexszp --no-verify-jwt
   npx --yes supabase functions deploy lecture-analysis-worker --project-ref cugdugfisicesidexszp --no-verify-jwt
   ```
5. 코드 커밋 및 main push (Netlify에 관리자 UI가 배포되며 GitHub Actions 기본 브랜치에 workflow가 등록됨).
6. VESSL에서 기존 Worker를 정상 종료한 뒤:
   ```sh
   cd /root/SoLiT-ai
   git pull --ff-only origin main
   bash scripts/start_vessl_worker.sh
   ```
   기존 .env와 GPU 환경을 사용. 별도 worker secret은 필요하지 않음. 분석 중이면 완료 후 재시작.
7. GitHub Actions > SoLiT System Health > Run workflow로 초기 확인. 관리자 계정으로 로그인하여 강사 페이지 하단의 시스템 상태 확인. VESSL 기동 후 첫 테스트 완료까지 시간이 걸릴 수 있음.

## 알림 및 운영 한계
- GitHub Actions 예약 실행은 정확한 타이머가 아니며, 공개 저장소 비활성화 기간 등 운영 조건에 따라 정지될 수 있음. 장기 운영에는 별도 외부 uptime 서비스 추가 권장.
- Telegram을 설정하지 않으면 별도 메시지 발송은 없음. GitHub 알림 환경 설정에 따라 workflow 실패 알림 가능.
- Supabase가 중단되면 관리자 DB 기록을 읽을 수 없지만 독립 GitHub Actions job은 장애를 판정할 수 있음.
- 정상 결과는 실제 고객 로그인, 대용량 브라우저 업로드, STT 추론, 전체 수학 해설 품질을 검증하는 것이 아님. 테스트 파일은 작업 큐를 거치지 않으며, VESSL은 실제 운영과 같은 서버 경유 Drive 다운로드의 작은 텍스트를 검증함.
- Drive 임시 파일은 미리 할당된 ID로 정리 시도. 네트워크/함수 강제 종료 시 파일이 남을 수 있으므로 관리자가 SoLiT-health-check- 접두사와 solitHealthProbe 앱 속성을 확인해 정리.
- 점검표가 미확인인 상태는 정상으로 취급하지 않음. 대기열에 15분 이상 기다린 실행 가능한 작업이 있거나 processing lease가 만료된 경우 주의 표시.
- 이 코드는 실제 운영 키·기존 외부 서비스와 연동 테스트가 필요함.
