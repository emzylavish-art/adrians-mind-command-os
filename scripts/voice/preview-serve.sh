#!/usr/bin/env bash
# Build (unless --skip-build) then serve the voice-wiring tip via vite preview.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

PORT="${VOICE_PREVIEW_PORT:-8095}"
SKIP_BUILD=0
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --port=*) PORT="${arg#--port=}" ;;
    --skip-build) SKIP_BUILD=1 ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help)
      echo "Usage: preview-serve.sh [--port=PORT] [--skip-build] [--dry-run]"
      exit 0
      ;;
    *)
      echo "preview-serve: unknown arg: $arg" >&2
      exit 2
      ;;
  esac
done

if [[ ! "$PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  echo "preview-serve: invalid port '${PORT}' (expected 1..65535)" >&2
  exit 2
fi
PORT="$((10#$PORT))"

if [[ ! -x "$ROOT/scripts/voice/dev-preview.sh" ]]; then
  echo "preview-serve: missing or non-executable scripts/voice/dev-preview.sh" >&2
  exit 1
fi

export PATH="$ROOT/node_modules/.bin:$PATH"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  echo "preview-serve: building…"
  # Scope the larger build heap to npm run build only so dev-preview.sh keeps its 256 MB cap.
  NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--max-old-space-size=2048" npm run build
fi

echo "preview-serve: starting vite preview on :${PORT}"
args=(--preview "--port=${PORT}")
if [[ "$DRY_RUN" -eq 1 ]]; then
  args+=(--dry-run)
fi
exec "$ROOT/scripts/voice/dev-preview.sh" "${args[@]}"
