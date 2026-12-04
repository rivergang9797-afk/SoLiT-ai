# Mac 강의 영상 자동 분석 프로그램

이 프로그램은 강산님 Mac에서 백그라운드로 실행됩니다. 전용 중계 Edge Function을 통해 분석 대기열을 확인하고, 새 영상이 있으면 Drive 파일 ID나 Google 인증 정보를 받지 않은 채 영상 데이터만 Mac 임시 폴더로 내려받습니다. faster-whisper로 한국어 음성을 전사하고 ffmpeg로 판서 화면을 캡처한 뒤, 전사문과 캡처 화면을 Gemini에 보내 강의 프로필을 만들고 수학적으로 검토합니다. 결과 프로필 원문은 중계 함수가 Supabase 서버 전용 테이블에 저장합니다. 분석이 끝나면 Mac 임시 영상과 프레임은 자동 삭제됩니다.

Mac이 꺼져 있거나 잠들어 있으면 분석은 대기열에 남습니다. Mac이 켜져 프로그램이 실행되면 이어서 처리합니다. 웹사이트 탭은 열어둘 필요가 없습니다.

## 1. 데이터베이스 마이그레이션

Supabase Dashboard → SQL Editor에서 분석 대기열 마이그레이션을 적용합니다.

`supabase/migrations/20261130000400_lecture_auto_analysis.sql`

그다음 `supabase/migrations/20261130000500_secure_lecture_worker_claim.sql`을 실행합니다. 이미 00400을 적용했다면 00500만 실행하면 됩니다. 이 변경으로 로컬 프로그램에는 Drive 파일 ID나 저장 경로가 전달되지 않습니다.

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

프로젝트 최상위의 `.env` 파일에 아래 항목을 추가합니다. 분석 프로그램은 제한된 중계 함수만 호출합니다. Supabase 관리자 키와 Google/Drive 비밀값은 Mac에 넣지 않습니다.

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
