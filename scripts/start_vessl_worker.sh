#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
cd "$ROOT_DIR"

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  if ! command -v apt-get >/dev/null 2>&1; then
    echo "ffmpeg/ffprobe가 없고 apt-get도 찾을 수 없습니다. VESSL 이미지에 ffmpeg를 포함해 주세요." >&2
    exit 1
  fi
  echo "ffmpeg/ffprobe 설치 중"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y ffmpeg
fi

if [[ ! -f "$ROOT_DIR/.env" ]]; then
  echo "환경설정 파일을 찾을 수 없습니다: $ROOT_DIR/.env" >&2
  echo "SUPABASE_URL, SOLIT_ANALYSIS_WORKER_TOKEN, GEMINI_API_KEY를 .env에 설정해 주세요." >&2
  exit 1
fi

if [[ ! -x "$PYTHON_BIN" ]]; then
  echo "Python 가상환경 생성 중"
  python3 -m venv "$ROOT_DIR/.venv"
fi

echo "Python 의존성 확인 및 설치 중"
"$PYTHON_BIN" -m pip install --disable-pip-version-check --no-cache-dir -r "$ROOT_DIR/requirements.txt"
chmod 600 "$ROOT_DIR/.env"

"$PYTHON_BIN" - <<'PY'
from dotenv import dotenv_values
from pathlib import Path

config = dotenv_values(Path.cwd() / ".env")
required = ("SUPABASE_URL", "SOLIT_ANALYSIS_WORKER_TOKEN", "GEMINI_API_KEY")
missing = [name for name in required if not (config.get(name) or "").strip()]
if missing:
    raise SystemExit("필수 환경변수가 비어 있습니다: " + ", ".join(missing))
if not config["SUPABASE_URL"].startswith("https://"):
    raise SystemExit("SUPABASE_URL은 https:// 주소여야 합니다.")
print("필수 환경변수 확인 완료")
PY

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "ffmpeg/ffprobe 설치를 확인할 수 없습니다." >&2
  exit 1
fi

echo "ffmpeg/ffprobe 확인 완료"

export ANALYSIS_TMP_DIR="${ANALYSIS_TMP_DIR:-/tmp/solit-analysis-temp}"
export WHISPER_CACHE_DIR="${WHISPER_CACHE_DIR:-/tmp/solit-hf-test}"
export HF_HOME="$WHISPER_CACHE_DIR"
export HF_HUB_CACHE="$HF_HOME/hub"
export HF_HUB_DISABLE_XET="${HF_HUB_DISABLE_XET:-1}"
export WORKER_STATE_DIR="${WORKER_STATE_DIR:-$ROOT_DIR/.worker-state}"

mkdir -p "$ANALYSIS_TMP_DIR" "$WHISPER_CACHE_DIR" "$WORKER_STATE_DIR"

echo "SoLiT VESSL 분석 워커 시작"
echo "영상·분석 임시파일: $ANALYSIS_TMP_DIR (Workspace 임시 디스크)"
echo "Whisper 모델 캐시: $WHISPER_CACHE_DIR (Workspace 임시 디스크 · 재시작 시 다시 다운로드)"
exec "$PYTHON_BIN" -m src.lecture_worker.worker_vessl
