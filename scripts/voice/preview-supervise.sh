#!/usr/bin/env bash
# Relaunch voice preview on PORT if it exits (OOM kill / crash). Does not touch other ports.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

PORT="${VOICE_PREVIEW_PORT:-8095}"
LOG="${VOICE_PREVIEW_LOG:-/tmp/voice-8095-preview.log}"
BACKOFF_START="${VOICE_PREVIEW_BACKOFF_START:-1}"
BACKOFF_MAX="${VOICE_PREVIEW_BACKOFF_MAX:-30}"
HEALTHY_RUN_SECS="${VOICE_PREVIEW_HEALTHY_SECS:-60}"
MAX_RESTARTS="${VOICE_PREVIEW_MAX_RESTARTS:-0}"
POLL_INTERVAL="${VOICE_PREVIEW_POLL_SECS:-5}"
PREVIEW_CMD="${VOICE_PREVIEW_CMD:-$ROOT/scripts/voice/dev-preview.sh}"

if [[ ! "$PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  echo "preview-supervise: invalid port '${PORT}' (expected 1..65535)" >&2
  exit 2
fi
PORT="$((10#$PORT))"

for num_var in BACKOFF_START BACKOFF_MAX HEALTHY_RUN_SECS MAX_RESTARTS POLL_INTERVAL; do
  val="${!num_var}"
  if [[ ! "$val" =~ ^[0-9]{1,9}$ ]]; then
    echo "preview-supervise: invalid ${num_var}='${val}' (expected 0..999999999)" >&2
    exit 2
  fi
  # Normalize leading zeros to base-10 so bash arithmetic never treats 08/09 as invalid octal.
  printf -v "$num_var" '%d' "$((10#$val))"
done

if [[ -z "$LOG" || -d "$LOG" || "$LOG" == */ ]]; then
  echo "preview-supervise: invalid LOG path '${LOG}' (must be a non-empty file path)" >&2
  exit 2
fi

if [[ -z "$PREVIEW_CMD" ]] || { [[ ! -x "$PREVIEW_CMD" ]] && ! command -v "$PREVIEW_CMD" >/dev/null 2>&1; }; then
  echo "preview-supervise: PREVIEW_CMD not found or not executable: ${PREVIEW_CMD}" >&2
  exit 2
fi

if (( BACKOFF_MAX < BACKOFF_START )); then
  BACKOFF_MAX="$BACKOFF_START"
fi

mkdir -p "$(dirname "$LOG")"

CHILD_PID=""
STOPPING=0
on_signal() {
  STOPPING=1
  if [[ -n "$CHILD_PID" ]] && kill -0 "$CHILD_PID" 2>/dev/null; then
    kill -TERM "$CHILD_PID" 2>/dev/null || true
  fi
  echo "preview-supervise: received stop signal at $(date -Iseconds)" | tee -a "$LOG"
  exit 0
}
trap on_signal INT TERM

port_listening() {
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | grep -Eq "[:.]${PORT}([[:space:]]|$)"
    return $?
  fi
  return 1
}

backoff="$BACKOFF_START"
restarts=0

echo "preview-supervise: starting (port=${PORT}) at $(date -Iseconds)" | tee -a "$LOG"

while [[ "$STOPPING" -eq 0 ]]; do
  # Only defer when PORT is already bound; never kill unrelated PIDs on other ports.
  if [[ "${VOICE_PREVIEW_SKIP_PORT_CHECK:-0}" != "1" ]] && port_listening; then
    echo "preview-supervise: port ${PORT} already listening — waiting" | tee -a "$LOG"
    sleep "$POLL_INTERVAL"
    continue
  fi

  start_ts="$(date +%s)"
  echo "preview-supervise: launch attempt $(date -Iseconds) backoff=${backoff}s" | tee -a "$LOG"
  set +e
  "$PREVIEW_CMD" --preview "--port=${PORT}" >>"$LOG" 2>&1 &
  CHILD_PID=$!
  wait "$CHILD_PID"
  code=$?
  CHILD_PID=""
  set -e
  elapsed=$(( $(date +%s) - start_ts ))

  echo "preview-supervise: child exited code=${code} elapsed=${elapsed}s at $(date -Iseconds)" | tee -a "$LOG"
  if [[ "$code" -eq 2 ]]; then
    echo "preview-supervise: child exited with config/usage error (code=2) — stopping supervisor" | tee -a "$LOG"
    exit 2
  fi
  if [[ "$code" -ge 128 ]]; then
    echo "preview-supervise: likely signal/OOM (exit ${code})" | tee -a "$LOG"
  fi

  restarts=$((restarts + 1))
  if (( MAX_RESTARTS > 0 && restarts >= MAX_RESTARTS )); then
    echo "preview-supervise: reached MAX_RESTARTS=${MAX_RESTARTS} — stopping" | tee -a "$LOG"
    exit "$code"
  fi

  if (( elapsed >= HEALTHY_RUN_SECS )); then
    backoff="$BACKOFF_START"
  fi

  sleep "$backoff"
  if (( backoff < BACKOFF_MAX )); then
    backoff=$((backoff == 0 ? 1 : backoff * 2))
    if (( backoff > BACKOFF_MAX )); then backoff=$BACKOFF_MAX; fi
  fi
done
