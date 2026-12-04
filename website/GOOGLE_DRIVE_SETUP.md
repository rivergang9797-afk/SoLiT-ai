# SoLiT 공용 Google Drive 연결 설정 (초기 알파)

SoLiT 운영자 계정 하나가 Google Drive를 연결하는 방식입니다. Refresh Token은 AES-256-GCM으로 암호화해 Supabase의 서버 전용 테이블에 저장하며, 브라우저에는 Google Client Secret이나 Refresh Token이 전달되지 않습니다. 강의 원본 영상은 운영자 Drive에 저장하고, Supabase는 강의 정보와 접근 권한을 관리합니다.

## 1. 데이터베이스 마이그레이션

강의 폴더 기능도 사용 중이므로 Supabase Dashboard → SQL Editor에서 다음 순서로 실행합니다.

1. `supabase/migrations/20261129000100_teacher_lecture_folders.sql`
2. `supabase/migrations/20261130000100_google_drive_oauth.sql`
3. `supabase/migrations/20261130000200_google_drive_lecture_uploads.sql`
4. `supabase/migrations/20261130000300_drive_upload_session_recovery.sql`
5. `supabase/migrations/20261130000400_lecture_auto_analysis.sql`
6. `supabase/migrations/20261130000500_secure_lecture_worker_claim.sql`

## 2. Google OAuth 클라이언트

Google Cloud Console에서 프로젝트를 선택하고 다음을 설정합니다.

1. Google Drive API를 사용 설정합니다.
2. OAuth 동의 화면을 구성하고 게시 상태를 `Testing`으로 둡니다.
3. 5TB 용량을 사용하는 운영자 Google 계정을 Test user에 추가합니다.
4. OAuth Client ID를 `Web application` 유형으로 만듭니다.
5. Authorized redirect URI에 다음 주소를 정확히 등록합니다.

   `https://cugdugfisicesidexszp.supabase.co/functions/v1/drive-oauth`

이 통합은 파일 단위로 제한되는 `drive.file` 권한을 요청합니다. 개발 중 Testing 상태에서는 Google 정책상 Refresh Token이 7일 뒤 만료될 수 있습니다.

## 3. Supabase Edge Function 비밀값

암호화 키를 한 번 생성하고 비밀 관리 도구에 저장합니다. 키를 잃어버리거나 바꾸면 기존 연결 토큰을 복호화할 수 없어 Drive를 다시 연결해야 합니다.

```bash
openssl rand -base64 32
```

Supabase Dashboard → Project Settings → Edge Functions → Secrets에서 다음 값을 설정합니다.

- `GOOGLE_CLIENT_ID`: Google OAuth Client ID
- `GOOGLE_CLIENT_SECRET`: Google OAuth Client Secret
- `GOOGLE_REDIRECT_URI`: 위의 Supabase 함수 주소
- `GOOGLE_DRIVE_APP_REDIRECT_URL`: `https://solve-like-my-teacher.netlify.app/app.html?drive=connected#page-teacher-dashboard`
- `DRIVE_TOKEN_ENCRYPTION_KEY`: 위에서 생성한 Base64 키
- `DRIVE_OPERATOR_USER_ID`: Supabase `auth.users`에서 확인한 SoLiT 운영자 계정 UUID

실제 값은 Git 저장소나 채팅에 올리지 않습니다.

## 4. 함수 배포

```bash
npx --yes supabase functions deploy drive-oauth --project-ref cugdugfisicesidexszp
npx --yes supabase functions deploy drive-upload --project-ref cugdugfisicesidexszp
npx --yes supabase functions deploy lecture-analysis-worker --project-ref cugdugfisicesidexszp
```

자동 분석 중계 함수에 `SOLIT_ANALYSIS_WORKER_TOKEN` 비밀값도 등록합니다. Mac의 분석 프로그램은 이 전용 토큰만 사용하며, `service_role` 키와 Google 비밀값은 서버 밖으로 전달하지 않습니다. 토큰 생성 및 Mac 설정은 `src/lecture_worker/README.md`의 2~3단계를 따릅니다.

`website/app.html` 최신 파일을 사용합니다. Live Server로 확인하는 경우 파일 저장 후 새로고침하면 됩니다. `DRIVE_OPERATOR_USER_ID`에 지정한 SoLiT 계정으로 강사 페이지에 로그인해 **공용 Drive 연결**을 누르고, 운영자 Google 계정으로 권한을 승인합니다. 다른 강사 계정에는 공용 Drive 관리 메뉴가 표시되지 않으며, 서버에서도 연결·해제 요청을 거부합니다.

강사는 계정 연결 없이 강사 페이지에서 영상을 올립니다. 업로드는 브라우저에서 Drive 재개형 세션으로 직접 전송하고, 브라우저가 마지막 응답을 받지 못하면 서버가 세션 상태를 확인해 등록을 마무리합니다. 페이지를 닫은 뒤 이어 올리기와 Drive 파일 삭제 기능은 아직 포함되지 않았습니다. 전체 설계는 `website/GOOGLE_DRIVE_ARCHITECTURE.md`를 참고하세요.

## 5. 영상 자동 분석 프로그램

분석 프로그램 설치 방법은 `src/lecture_worker/README.md`에 있습니다. 강의 업로드 후 Supabase 대기열에 등록된 작업을 강산님 Mac의 백그라운드 Python 프로그램이 가져와 분석합니다. Mac에서 STT와 판서 캡처를 수행하고, Gemini에 전사문과 캡처 화면을 전달해 프로필을 생성·검토합니다. Mac 임시 파일은 분석이 끝난 뒤 삭제됩니다.
