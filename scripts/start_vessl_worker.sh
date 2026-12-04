#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON_BIN="$ROOT_DIR/.venv/bin/python"

if [[ ! -x "$PYTHON_BIN" ]]; then
  echo "SoLiT Python 환경을 찾을 수 없습니다: $PYTHON_BIN" >&2
  echo "VESSL 영구 저장공간에 프로젝트와 .venv를 준비한 뒤 다시 시작해 주세요." >&2
  exit 1
fi

export ANALYSIS_TMP_DIR="${ANALYSIS_TMP_DIR:-/tmp/solit-analysis-temp}"
export WHISPER_CACHE_DIR="${WHISPER_CACHE_DIR:-$ROOT_DIR/.cache/huggingface}"
export HF_HOME="${HF_HOME:-$WHISPER_CACHE_DIR}"
export WORKER_STATE_DIR="${WORKER_STATE_DIR:-$ROOT_DIR/.worker-state}"

mkdir -p "$ANALYSIS_TMP_DIR" "$WHISPER_CACHE_DIR" "$WORKER_STATE_DIR"

echo "SoLiT VESSL 분석 워커 시작"
echo "영상·분석 임시파일: $ANALYSIS_TMP_DIR (Workspace 임시 디스크)"
echo "Whisper 모델 캐시: $WHISPER_CACHE_DIR (프로젝트 영구 저장공간)"
exec "$PYTHON_BIN" -m src.lecture_worker.worker_vessl
