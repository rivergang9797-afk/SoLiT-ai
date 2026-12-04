#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON_BIN="$ROOT_DIR/.venv/bin/python"
PLIST_DIR="$HOME/Library/LaunchAgents"
LOG_DIR="$HOME/Library/Logs/SoLiT"
PLIST_PATH="$PLIST_DIR/com.solit.lecture-analysis.plist"
LABEL="com.solit.lecture-analysis"

if [[ ! -x "$PYTHON_BIN" ]]; then
  echo "가상환경 Python을 찾을 수 없습니다: $PYTHON_BIN" >&2
  echo "먼저 README의 패키지 설치 단계를 진행해 주세요." >&2
  exit 1
fi
if [[ ! -f "$ROOT_DIR/.env" ]]; then
  echo "프로젝트 최상위 폴더에 .env 파일을 만들고 필수 비밀값을 설정해 주세요." >&2
  exit 1
fi

mkdir -p "$PLIST_DIR" "$LOG_DIR"
launchctl bootout "gui/$(id -u)" "$PLIST_PATH" >/dev/null 2>&1 || true

cat > "$PLIST_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$PYTHON_BIN</string>
    <string>-m</string>
    <string>src.lecture_worker.worker</string>
  </array>
  <key>WorkingDirectory</key><string>$ROOT_DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>EnvironmentVariables</key>
  <dict><key>PYTHONUNBUFFERED</key><string>1</string></dict>
  <key>StandardOutPath</key><string>$LOG_DIR/lecture-analysis.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/lecture-analysis-error.log</string>
</dict>
</plist>
PLIST

launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
launchctl enable "gui/$(id -u)/$LABEL"
echo "로그인 시 자동 실행을 설정했습니다. 로그: $LOG_DIR/lecture-analysis.log"
