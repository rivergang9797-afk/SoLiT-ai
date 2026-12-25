# Mac 강의 영상 자동 분석 프로그램

이 프로그램은 강산님 Mac에서 백그라운드로 실행됩니다. 전용 중계 Edge Function을 통해 분석 대기열을 확인하고, 전용 서비스 계정이 설정된 경우에만 승인된 Drive 파일을 직접 내려받습니다. 기본값은 Edge Function 중계입니다. 선택한 STT 공급자로 한국어 음성을 전사하고 ffmpeg로 판서 화면을 캡처한 뒤, 전사문과 캡처 화면을 Gemini에 보내 강의 프로필을 만들고 수학적으로 검토합니다. 결과 프로필 원문은 중계 함수가 Supabase 서버 전용 테이블에 저장합니다. 분석이 끝나면 Mac 임시 영상과 프레임은 자동 삭제됩니다.

Mac이 꺼져 있거나 잠들어 있으면 분석은 대기열에 남습니다. Mac이 켜져 프로그램이 실행되면 이어서 처리합니다. 웹사이트 탭은 열어둘 필요가 없습니다.

## 1. 데이터베이스 마이그레이션

Supabase Dashboard → SQL Editor에서 분석 대기열 마이그레이션을 적용합니다.

`supabase/migrations/20261130000400_lecture_auto_analysis.sql`

그다음 `supabase/migrations/20261130000500_secure_lecture_worker_claim.sql`을 실행합니다. 이미 00400을 적용했다면 00500만 실행하면 됩니다. 작업 배정 응답에는 Drive 파일 ID와 저장 경로가 포함되지 않습니다.

VESSL을 우선 처리하고 로컬을 대기 대안으로 쓰려면 `supabase/migrations/20261204000100_vessl_primary_local_fallback.sql`도 실행하고 아래 Edge Function 변경을 배포해야 합니다. VESSL 워커가 30초마다 생존 신호를 보내며, 신호가 2분 이상 끊겼을 때만 로컬 워커가 새 작업을 가져갑니다. VESSL이 작업 도중 종료되면 이미 잠긴 작업은 최대 10분의 작업 임대가 만료된 뒤 재시도됩니다.

이 파일은 새 업로드를 대기열에 넣고, 이미 업로드된 미분석 강의도 대기열에 추가합니다. 강의 프로필 원문은 로그인한 사용자에게 공개되지 않으며, `service_role`만 읽고 쓸 수 있습니다.

## 2. 중계 함수 배포 및 비밀값 설정

Supabase CLI로 중계 Edge Function을 배포합니다.

```bash
npx --yes supabase functions deploy lecture-analysis-worker --project-ref cugdugfisicesidexszp
```

VESSL 우선/로컬 대체 구성을 쓰는 경우에는 Edge Function을 이 변경 이후 다시 배포해야 합니다.

터미널에서 전용 토큰을 생성합니다. 이 값은 채팅이나 Git에 올리지 않습니다.

```bash
openssl rand -hex 32
```

생성한 값을 Supabase Dashboard → Project Settings → Edge Functions → Secrets에 `SOLIT_ANALYSIS_WORKER_TOKEN` 이름으로 등록합니다. 이 토큰은 아래 Mac `.env`에도 같은 값으로 넣습니다. 토큰을 외부에 공유하지 말고, 노출되면 새 값을 만들어 Supabase와 Mac 양쪽에서 교체합니다. Google OAuth 비밀값, Drive 암호화 키, Supabase `service_role` 키는 Edge Function 비밀값으로만 보관합니다.

분석 완료 이메일을 보내려면 Resend에서 API 키를 만들고 발신 도메인을 인증한 다음, 같은 Edge Function Secrets에 `RESEND_API_KEY`와 `ANALYSIS_EMAIL_FROM`을 추가합니다. `ANALYSIS_EMAIL_FROM`은 `SoLiT <알림을 보낼 주소>` 형식으로 설정하고, 주소의 도메인은 Resend에서 인증되어 있어야 합니다. `SOLIT_APP_URL`에는 강사 화면 주소를 지정할 수 있습니다. 미설정 시 기본 배포 주소의 강사 로그인 화면으로 연결합니다. 메일 전송 오류가 나도 분석 결과 저장은 완료 상태로 유지됩니다.

## 3. Mac 환경변수 준비

프로젝트 최상위의 `.env` 파일에 아래 항목을 추가합니다. Supabase 관리자 키와 운영자 Drive OAuth 비밀값은 Mac에 넣지 않습니다.

```dotenv
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SOLIT_ANALYSIS_WORKER_TOKEN=YOUR_RANDOM_WORKER_TOKEN
GEMINI_API_KEY=YOUR_GEMINI_API_KEY
POLL_SECONDS=30
WHISPER_MODEL=medium
BOARD_FRAME_INTERVAL_SECONDS=120
MAX_BOARD_FRAMES=60
```

영상은 최대 120분까지 분석합니다. 판서 프레임은 기본 2분 간격으로 추출하며, 120분 강의에서는 최대 60장입니다. 추출 프레임과 STT 전사에 영상 시각을 붙여 긴 강의의 설명 순서를 함께 분석합니다. 업로드에는 코드상 파일 크기 상한을 두지 않았으며, 실제 업로드는 운영자 Drive의 잔여 용량과 Google 제한을 따릅니다. 분석 중인 머신에는 영상 크기 외에 최소 2GB의 추가 임시 여유 공간이 필요합니다.

`.env`는 Git에 올라가지 않도록 설정되어 있습니다. 이 파일을 공유하거나 커밋하지 마세요.

## 4. 필요한 패키지 설치 및 실행

Mac에 `ffmpeg`와 `ffprobe`가 필요합니다. 설치되어 있지 않으면 Homebrew로 설치합니다.

```bash
brew install ffmpeg
```

가상환경을 활성화하고 Python 의존성을 설치합니다.

```bash
source .venv/bin/activate
pip install -r requirements.txt
```

먼저 터미널에서 직접 실행해 연결 상태를 확인합니다.

```bash
python -m src.lecture_worker.worker
```

대기 중에는 30초마다 Supabase를 확인합니다. 중단할 때는 터미널에서 `Control-C`를 누릅니다.

## 5. 로그인 때 자동 실행

직접 실행이 정상 작동한 뒤 자동 실행을 설치합니다.

```bash
bash scripts/install_local_analysis_agent.sh
```

이후 Mac에 로그인하면 프로그램이 백그라운드에서 자동 시작됩니다. 로그는 `~/Library/Logs/SoLiT/lecture-analysis.log`에 기록됩니다. 프로그램을 중지하려면 다음을 실행합니다.

```bash
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.solit.lecture-analysis.plist"
```

강의 영상 한 개를 내려받을 만큼 Mac 저장 공간이 있어야 합니다. 임시 파일은 사용자 계정만 접근할 수 있는 `~/Library/Caches/SoLiT/analysis-temp` 아래에 만들고, 분석 완료 또는 오류 시 삭제합니다. 강제 종료로 남은 `solit-lecture-*` 폴더는 프로그램을 다시 시작할 때 정리합니다. 프로그램은 중복 실행을 잠금으로 막습니다. 원본은 Drive에 남습니다. Gemini에 전달되는 입력은 영상 자체가 아니라 전사문과 추출한 판서 프레임입니다.

## VESSL Workspace에서 실행

Mac용 `worker.py`는 그대로 두고, VESSL 전용 설정은 `worker_vessl.py`와 `start_vessl_worker.sh`로 분리했습니다.

VESSL에서는 프로젝트 폴더와 `.venv`를 `/root`에 둡니다. 영상과 판서 프레임은 `/tmp/solit-analysis-temp`에 생성하고 작업이 끝나면 삭제합니다. Whisper 모델은 `/tmp/solit-hf-test`에 캐시합니다. `/root` 캐시에 모델을 쓰는 과정에서 `No space left on device`가 발생해 임시 디스크를 사용합니다. 워크스페이스를 재시작하면 임시 캐시가 지워져 모델을 다시 다운로드합니다.

프로젝트 최상위(`/root/SoLiT-ai`)의 `.env`에 필요한 키와 설정을 저장합니다. `.env`는 Git에 올라가지 않습니다. 키를 채팅이나 코드에 붙여넣지 마세요.

```text
SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
SOLIT_ANALYSIS_WORKER_TOKEN=YOUR_RANDOM_WORKER_TOKEN
GEMINI_API_KEY=YOUR_GEMINI_API_KEY
WHISPER_MODEL=medium
WHISPER_DEVICE=cuda
WHISPER_COMPUTE_TYPE=float16
ANALYSIS_TMP_DIR=/tmp/solit-analysis-temp
WHISPER_CACHE_DIR=/tmp/solit-hf-test
```

GPU 설정은 선택한 이미지의 CUDA 라이브러리와 faster-whisper/CTranslate2가 호환될 때 사용합니다. GPU 초기화에 실패하면 `.env`에서 `WHISPER_DEVICE=cpu`, `WHISPER_COMPUTE_TYPE=int8`로 바꿉니다.

Workspace를 재시작한 뒤 Jupyter 터미널에서 아래 한 줄을 실행하면 됩니다. 시작 스크립트는 `ffmpeg/ffprobe`가 없으면 설치하고, `.venv`와 Python 의존성을 확인한 다음 분석 워커를 실행합니다. Whisper 모델 캐시와 Xet 비활성화 설정도 자동으로 적용합니다. 분석을 다시 시작할 때도 같은 명령을 사용합니다.

```bash
cd /root/SoLiT-ai && bash scripts/start_vessl_worker.sh
```

24시간 제한으로 분석 프로세스가 강제 종료되면 해당 강의는 처음부터 다시 분석될 수 있습니다. 서버 작업 잠금은 최대 10분 뒤 만료되며, 작업당 재시도 횟수는 3회입니다. 실패 상태가 된 작업은 원인을 수정한 뒤 대기열에 다시 넣어야 합니다.

### Groq 전사 테스트

기본값은 local입니다. .env에 GROQ_API_KEY를 설정한 뒤 아래 명령으로 한 파일의 음성만 Groq로 전송합니다.

```sh
.venv/bin/python -m src.common.stt "강의.mp4" --provider groq --timestamps --output data/groq-test.txt
```

기본 모델은 whisper-large-v3-turbo입니다. GROQ_STT_MODEL=whisper-large-v3로 변경할 수 있습니다.
CLI는 25분 단위 전사본을 출력 경로 옆 .parts 디렉터리에 보관합니다. 429 발생 시 한도 회복 후 동일 명령으로 재개합니다. 테스트 종료 후 필요 없는 전사본과 .parts를 삭제하세요.
워커 전체에 적용하려면 STT_PROVIDER=groq로 설정하고 재시작합니다. 워커는 작업 간 중간 결과를 저장하지 않으므로 긴 강의는 계정 한도를 확인한 뒤 적용하세요.

### Cloudflare Workers AI 전사 테스트

프로젝트 루트 .env에 CLOUDFLARE_ACCOUNT_ID와 CLOUDFLARE_API_TOKEN을 설정합니다.
https://developers.cloudflare.com/workers-ai/get-started/rest-api/

```sh
.venv/bin/python -m src.common.stt data/lecture_tutor/lectures/test_first600.flac --provider cloudflare --timestamps --output data/lecture_tutor/transcripts/first600-cloudflare.txt
```

명시적으로 선택한 경우에만 음성을 Cloudflare로 전송합니다. 워커에서는 STT_PROVIDER=cloudflare로 선택합니다.
Cloudflare는 약 40분 단위로 전송합니다(인코딩 여유 1초 포함). 이는 자체 설정이며 공식 상한은 아닙니다.
응답 읽기 제한은 360초입니다. HTTP 408/413/504/524 또는 읽기·쓰기 시간 초과 시 실패한 구간만 최대 11분으로 나눕니다.
반복 실패 시 절반씩 줄이고 2분 이하에서는 중단합니다. 재요청은 사용량에 중복 반영될 수 있습니다.
인증·할당량 오류에는 재분할하지 않습니다. 작업 종료 후 재개 기능은 없습니다.

### DeepInfra 전사 테스트

.env에 DEEPINFRA_API_KEY를 설정합니다. 11분 단위 MP3로 분할해 전송합니다.

```sh
.venv/bin/python -m src.common.stt data/lecture_tutor/lectures/test_first600.flac --provider deepinfra --timestamps --output data/lecture_tutor/transcripts/first600-deepinfra.txt
```

### 워커 상태 점검

1. Supabase에 `20261221000100_worker_health.sql`을 적용하고 `lecture-analysis-worker`, `system-health`를 순서대로 배포합니다.
2. 로컬 및 VESSL 워커를 새 코드로 재시작하고 관리자 화면을 배포합니다. 각 환경에 STT_PROVIDER와 인증 정보를 따로 설정합니다.
3. GitHub Actions에서 SoLiT System Health를 수동 실행하거나 다음 예약 실행을 기다립니다.

대기열 조회 및 작업 임대 갱신 시 생존 신호를 보냅니다. POLL_SECONDS는 120초보다 짧게 유지합니다(기본 30초).
최근 2분 안에 신호가 있는 VESSL을 우선하며 없으면 로컬을 선택합니다. 개별 미접속은 참고용입니다.
선택된 워커는 시작 또는 전환 후 STT(2초 무음)와 Gemini를 30분마다, Drive를 60분마다 실제 호출합니다.
요청은 API 사용량에 포함될 수 있습니다. STT는 응답 형식을 확인하며 음성 인식 정확도는 평가하지 않습니다.
점검 결과가 없거나 STT·Gemini 45분, Drive 75분이 지나면 미확인으로 경고합니다.

### 선택 사항 · Drive 직접 다운로드

1. Drive API가 활성화된 Google Cloud 프로젝트에서 전용 서비스 계정을 만듭니다. 프로젝트 역할과 도메인 전체 위임은 부여하지 않습니다. 원본 폴더를 공유하지 않습니다.
2. 이 계정의 JSON 키를 저장소 밖에 보관하고 워커 사용자만 읽을 수 있도록 권한을 설정합니다. 예시는 macOS용입니다.
   ```sh
   chmod 600 "$HOME/.config/solit/drive-reader.json"
   npx --yes supabase secrets set SOLIT_DRIVE_READER_EMAIL="$(.venv/bin/python -c 'import json,sys; print(json.load(open(sys.argv[1]))["client_email"])' "$HOME/.config/solit/drive-reader.json")" --project-ref cugdugfisicesidexszp
   npx --yes supabase functions deploy lecture-analysis-worker --project-ref cugdugfisicesidexszp
   ```
3. 워커의 .env에 SOLIT_DRIVE_READER_KEY_FILE=/Users/mac/.config/solit/drive-reader.json 을 추가하고 재시작합니다. 다른 머신은 해당 머신의 절대 경로를 사용합니다.
4. 작은 테스트 영상을 분석합니다. 로그에서 Google Drive 직접 경로로 다운로드가 끝나는지, 파일 권한이 회수됐는지 확인합니다. 기존 Drive 헬스체크는 운영자 OAuth 연결을 점검하므로 직접 경로 성공을 보장하지 않습니다.

직접 경로는 강의와 강사 ID, 파일 크기를 확인한 뒤 전용 계정에 reader 권한을 부여하고 다운로드 직후 회수합니다. 같은 계정을 공유하는 워커는 권한이 열려 있는 동안 다른 작업 파일도 읽을 수 있으므로 신뢰하는 워커에만 설정합니다.
외부 공유를 지원하지 않는 계정에서는 기존 중계로 전환합니다. 재전송 시 중계 전송량이 발생합니다.
기능을 끄려면 워커의 SOLIT_DRIVE_READER_KEY_FILE 설정을 제거하고 재시작합니다.

### 직접 다운로드 권한 회수 운영

먼저 20261221000200_drive_reader_cleanup.sql을 적용하고 system-health를 배포합니다.
GitHub Actions의 SoLiT System Health를 실행해 drive_cleanup 정상 기록을 확인한 뒤 lecture-analysis-worker를 배포합니다.
python -m src.lecture_worker.download 명령은 임시 텍스트 파일에 권한을 부여하고 회수합니다.

Google 자체 만료는 사용하지 않습니다. DB 등록 후에만 권한을 만들며, 생성 후 9분이 지난 미회수 권한은 system-health 실행마다 최대 10건씩 정리합니다.
정리 실행이 지연되면 권한도 더 오래 남습니다. 점검 실패 또는 최근 30분 내 정상 기록이 없으면 신규 공유를 중단합니다.
전용 계정에 수동으로 권한을 부여하지 마세요. 기존 공유나 변경된 권한은 자동 삭제하지 않습니다.
정리 장애 시 solit_drive_reader_grants의 파일 및 계정을 확인하고 Google Drive에서 해당 직접 공유를 확인하세요.

### Modal CPU 워커

프로젝트 루트에서 .venv/bin/modal setup으로 사용할 계정을 연결하고 Supabase CLI에 로그인합니다.
bash scripts/deploy_modal.sh --check 로 로컬 검사 후 bash scripts/deploy_modal.sh 로 배포합니다.
배포 스크립트는 전용 Modal Secrets 두 개를 생성하고 프로젝트 cugdugfisicesidexszp에 SQL 한 파일과 Edge Function 두 개를 반영합니다. SQL은 db query로 직접 실행하므로 Supabase migration 이력에 자동 기록되지 않습니다.
이미 있는 같은 이름의 Secret은 유지합니다. 키 변경 시 Modal 대시보드에서 갱신한 뒤 재배포하세요.
관리자 화면의 Modal 표시를 적용하려면 website/app.html도 Netlify에 배포합니다.

- solit-dispatch에는 Supabase URL과 워커 토큰만, solit-lecture에는 추가로 Cloudflare와 Gemini 인증 정보, Drive 전용 계정 JSON을 저장합니다. 전용 서비스 계정은 다른 폴더에 공유하지 마세요.
- 공개 웹훅 없이 1분마다 dispatch가 대기열과 재시도 대상을 확인합니다. 대기 중에도 예약 함수와 정기 점검 호출 비용이 발생할 수 있습니다.
- VESSL → Modal → 로컬 순으로 새 작업을 배정합니다. Modal 분석은 최대 2개, 각각 1 CPU 코어, 메모리 4096 MiB, 최대 60분입니다. 임대는 실행 시작 시 확보해 매분 갱신합니다.
- 기존 로컬 워커는 예비용입니다. Modal 대기열 신호가 2분간 없으면 로컬에서 새 작업을 가져올 수 있습니다. 앱 중단은 Modal 대시보드에서 solit-lecture를 Stop 합니다.
- 관리자 화면의 Modal 생존 표시는 대기열 조회 기준입니다. 실제 강의 하나를 분석해 Drive 직접 다운로드, 프로필 생성, 검증, 완료까지 확인하세요. GitHub Actions 헬스체크를 계속 켜 두어야 Drive 권한 정리가 실행됩니다.
