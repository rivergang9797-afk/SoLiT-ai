# SoLiT 공용 Google Drive 저장소 설계

## 결정

운영자 Google 계정 하나의 My Drive를 영상 원본 저장소로 사용합니다. 강사 계정마다 Drive를 연결하지 않습니다. Google Drive는 파일을 보관하고, SoLiT의 Supabase 데이터베이스는 강의·강사·폴더·학생 권한과 파일 ID를 관리합니다.

강사와 학생은 Google Drive에 로그인하거나 파일 공유 링크를 받지 않습니다. 모든 접근 권한은 SoLiT 로그인과 데이터베이스의 강의 권한으로 판정합니다.

## 구성

| 영역 | 저장·관리 내용 |
|---|---|
| 운영자 Google Drive | 강의 영상 원본 |
| Supabase `lectures` | 강의 소유 강사, SoLiT 폴더, 제목, Drive 파일 ID, 크기, 처리 상태 |
| Supabase Storage/DB | 학생 질문 사진과 앱에 필요한 작은 결과물·메타데이터 |
| 강산님 Mac 분석 프로그램 | Drive 영상을 임시 다운로드해 로컬 STT·판서 추출을 하고, Gemini 분석 결과를 서버에 저장 |

Drive 안에는 앱 전용 루트 폴더를 만들고, 그 아래를 강사 UUID와 SoLiT 폴더·강의 UUID로 나눕니다. 실제 파일명은 원본명을 보존하되, 권한 판단에는 파일명이나 폴더 경로를 사용하지 않고 DB의 강의 ID와 Drive 파일 ID를 사용합니다.

## 영상 업로드 흐름

1. 강사가 SoLiT에 로그인해 강의 폴더와 영상을 선택합니다.
2. 백엔드가 강사 역할과 폴더 권한을 확인하고, 운영자 Google 토큰으로 Drive resumable upload 세션을 시작합니다.
3. 브라우저는 영상을 8MiB 청크로 Drive resumable session에 직접 전송합니다. 백엔드가 영상 전체를 메모리에 올렸다가 재전송하지 않습니다.
4. 업로드 완료 후 백엔드가 Drive 파일 ID, 크기, MIME, 소유 강사, SoLiT 폴더를 DB에 기록합니다. DB 트리거가 분석 대기열에 작업을 추가합니다.
5. 워커가 작업을 배정받습니다. 전용 서비스 계정을 설정하면 Edge Function이 작업 소유권과 파일 메타데이터를 확인해 임시 읽기 권한을 부여합니다. 워커가 직접 내려받은 뒤 권한 회수를 요청합니다. 미설정 또는 실패 시 Edge Function이 중계합니다. 운영자 Drive 토큰은 서버에만 유지합니다.
6. 검증된 프로필과 검토 기록은 Supabase `lecture_analysis_results`에 저장되고, 강의 상태는 `ready`로 바뀝니다. 실패 시 최대 3회 재시도합니다.

업로드 세션 주소는 업로드 권한을 가진 임시 비밀값으로 취급하고 DB의 서버 전용 테이블에 보관합니다. 브라우저에 장기 OAuth 토큰이나 refresh token은 보내지 않습니다. 같은 페이지에서 전송 응답이 끊기면 서버가 세션 상태를 확인해 이어서 보내거나 이미 완료된 파일을 등록합니다. 페이지를 닫은 뒤 이어 올리기, 세션 만료·재시작, Drive 고아 파일 정리는 아직 구현되지 않았습니다.

## 보안 및 운영 원칙

- OAuth 연결은 `DRIVE_OPERATOR_USER_ID`로 지정한 운영자 계정만 시작·해제할 수 있습니다.
- refresh token은 서버 전용 DB 테이블에 암호화해 저장합니다. 키와 Google Client Secret은 Supabase Edge Function 비밀값으로 관리합니다.
- 브라우저에는 강의의 Drive 파일 ID를 보여줄 수 있지만, Drive 공유 링크나 공개 권한은 만들지 않습니다.
- 학생 접근은 기존 SoLiT 권한 테이블을 기준으로 백엔드가 검사합니다. Drive 파일을 학생과 직접 공유하지 않습니다.
- 수동 삭제 시 업로드 세션과 Drive 메타데이터를 대조하고 원본을 영구 삭제합니다. 삭제를 확인하지 못하면 강의 기록을 유지합니다.
- 업로드 및 분석 작업은 파일 크기·상태·재시도 횟수를 기록해 중복 처리와 고아 파일을 점검할 수 있게 합니다.

## 구현 순서

1. 운영자 단일 계정 OAuth 연결과 서버 암호화 저장
2. `lectures`에 저장 공급자와 Drive 파일 ID 필드 추가, 강사별 Drive 폴더 생성
3. resumable upload 세션 시작·완료 API와 브라우저 청크 업로드 연결
4. 페이지를 닫은 뒤 이어 올리기, 중복·고아 파일 정리와 Drive 삭제 흐름
5. Supabase 분석 대기열과 Mac 분석 프로그램 연결
6. 대용량 파일, 네트워크 중단, 권한 없는 계정, 연결 만료, 중복 업로드를 실제 계정으로 검증

현재 코드에는 업로드, 분석 대기열, Mac 분석 프로그램이 있습니다. 운영 적용에는 SQL migration을 적용하고 Mac의 비밀 환경변수 및 로그인 자동 실행을 설정해야 합니다. Mac이 꺼져 있거나 잠자기 상태면 분석은 대기하고, 켜지면 이어서 처리합니다. 자동 이어올리기와 파일 정리는 아직 구현되지 않았습니다. OAuth 앱이 Testing 상태인 동안 발급되는 Drive refresh token은 7일 후 만료될 수 있으므로, 상시 운영 전에 OAuth 게시 상태도 정리해야 합니다.

## 운영상 한도

Google Drive API의 [`drive.file` 범위](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)는 SoLiT 앱이 만들거나 사용자가 앱과 공유한 파일에 한정됩니다. SoLiT가 새 파일을 생성하는 구조에는 적합하고, 개인 Drive 전체를 검색·수정할 필요도 없습니다.

Drive [resumable upload](https://developers.google.com/workspace/drive/api/guides/manage-uploads)는 네트워크가 끊겨도 이어 올릴 수 있어 대용량 영상에 적합합니다. 개인 계정 하나를 공용 저장소로 쓰면 저장 용량뿐 아니라 그 계정의 업로드 처리량과 API 제한도 공용 병목이 됩니다. Google은 [사용자별 24시간 업로드·복사 한도](https://support.google.com/a/users/answer/7338880)를 안내하므로, 실제 파일 처리량을 모니터링하고 초과 시 업로드를 지연시키는 처리가 필요합니다.

OAuth 앱이 Testing 상태면 기본적으로 발급된 refresh token이 7일 후 만료될 수 있습니다. 실제 운영 전에는 [앱 게시·검증 요구사항](https://developers.google.com/identity/protocols/oauth2)을 확인해야 합니다.

## 분석 결과 암호화 적용 순서

1. 무작위 32바이트 키를 64자리 hex로 생성하고 안전하게 백업한 뒤 Edge Secret SOLIT_ANALYSIS_KEY에 등록합니다. 분실하거나 덮어쓰면 원본 삭제 후 분석 결과를 복구할 수 없습니다.
2. original_cleanup 마이그레이션을 확인하고 answer-worker → answer-student-question → lecture-analysis-worker 순서로 배포합니다. 기존 큐는 처리 완료까지 평문일 수 있습니다. drive-upload, system-health와 웹 삭제 안내도 배포합니다.
3. Node 24 환경에 같은 SOLIT_ANALYSIS_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY를 안전하게 주입합니다. node scripts/encrypt_analysis.mjs 로 기존 암호문 복호화 및 대상 수를 확인합니다. 신규 테스트 강의가 같은 키로 복호화되는지 확인한 뒤 --apply 옵션으로 기존 행을 변환합니다. 이전 백업은 변환되지 않습니다.

AES-256-GCM으로 profile, validation_report 및 답변 대기열 parts를 각각 암호화합니다. 강의 또는 요청 ID와 필드명을 인증 데이터로 사용합니다. 답변 본문, 로컬 실험 파일, 모델에 전송되는 처리 중 데이터는 이 범위에 포함되지 않습니다.
