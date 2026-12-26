#!/usr/bin/env bash
# Voice Wiring server on :8095 — loads inference + voice secrets without printing them.
# Usage:
#   ./scripts/voice/dev-preview.sh              # vite dev (heavy)
#   ./scripts/voice/dev-preview.sh --preview    # vite preview after build (low RSS)
#   ./scripts/voice/dev-preview.sh --dry-run    # validate config & secret hygiene only
#   VOICE_PREVIEW_MODE=preview ./scripts/voice/dev-preview.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

INFERENCE_ENV="${XAI_INFERENCE_ENV_FILE:-/home/box/.secrets/xai_inference.env}"
VOICE_ENV="${XAI_VOICE_ENV_FILE:-/home/box/.secrets/xai_voice.env}"
PORT="${VOICE_PREVIEW_PORT:-8095}"
MODE="${VOICE_PREVIEW_MODE:-dev}"
DRY_RUN=0
MAX_KEY_CHARS=4096

for arg in "$@"; do
  case "$arg" in
    --preview|--serve) MODE=preview ;;
    --dev) MODE=dev ;;
    --port=*) PORT="${arg#--port=}" ;;
    --dry-run) DRY_RUN=1 ;;
    -h|--help)
      echo "Usage: dev-preview.sh [--dev|--preview|--serve] [--port=PORT] [--dry-run]"
      exit 0
      ;;
    *)
      echo "dev-preview: unknown arg: $arg" >&2
      exit 2
      ;;
  esac
done

if [[ "$MODE" != "dev" && "$MODE" != "preview" ]]; then
  echo "dev-preview: invalid mode '${MODE}' (expected dev or preview)" >&2
  exit 2
fi

if [[ ! "$PORT" =~ ^[0-9]{1,5}$ ]] || (( 10#$PORT < 1 || 10#$PORT > 65535 )); then
  echo "dev-preview: invalid port '${PORT}' (expected 1..65535)" >&2
  exit 2
fi
PORT="$((10#$PORT))"

if [[ ! -f "$INFERENCE_ENV" || ! -r "$INFERENCE_ENV" ]]; then
  echo "dev-preview: missing or unreadable inference secrets file (path redacted)" >&2
  exit 1
fi
if [[ ! -f "$VOICE_ENV" || ! -r "$VOICE_ENV" ]]; then
  echo "dev-preview: missing or unreadable voice secrets file (path redacted)" >&2
  exit 1
fi

# Drop any inherited keys so stale/management tokens cannot linger if an env file omits them.
unset XAI_API_KEY XAI_VOICE_API_KEY || true

# shellcheck disable=SC1090
set -a
source "$INFERENCE_ENV"
source "$VOICE_ENV"
set +a

validate_secret() {
  local var_name="$1"
  local val="${!var_name:-}"
  if [[ -z "$val" || -z "${val//[[:space:]]/}" ]]; then
    echo "dev-preview: ${var_name} not set or blank after sourcing env" >&2
    exit 1
  fi
  if (( ${#val} > MAX_KEY_CHARS )); then
    echo "dev-preview: ${var_name} exceeds max length (${MAX_KEY_CHARS})" >&2
    exit 1
  fi
  if [[ "$val" =~ [[:cntrl:][:space:]] ]]; then
    echo "dev-preview: ${var_name} contains whitespace or control characters" >&2
    exit 1
  fi
}

validate_secret XAI_API_KEY
validate_secret XAI_VOICE_API_KEY

for mgmt_var in XAI_MANAGEMENT_KEY XAI_MANAGEMENT_API_KEY; do
  mgmt_val="${!mgmt_var:-}"
  if [[ -n "$mgmt_val" && "$XAI_API_KEY" == "$mgmt_val" ]]; then
    echo "dev-preview: refusing to start — XAI_API_KEY matches ${mgmt_var}" >&2
    exit 1
  fi
  if [[ -n "$mgmt_val" && "$XAI_VOICE_API_KEY" == "$mgmt_val" ]]; then
    echo "dev-preview: refusing to start — XAI_VOICE_API_KEY matches ${mgmt_var}" >&2
    exit 1
  fi
done

echo "dev-preview: mode=${MODE} chat_key_len=${#XAI_API_KEY} voice_key_len=${#XAI_VOICE_API_KEY} port=${PORT} cwd=${ROOT}"

if [[ ! -f "$ROOT/scripts/with-app-env.mjs" ]]; then
  echo "dev-preview: missing scripts/with-app-env.mjs" >&2
  exit 1
fi

# Strip any prior --max-old-space-size flag (both =N and space-separated N forms) before applying our mode-specific V8 heap cap.
CLEAN_NODE_OPTS=""
SKIP_NEXT_OPT=0
for opt in ${NODE_OPTIONS:-}; do
  if [[ "$SKIP_NEXT_OPT" -eq 1 ]]; then
    SKIP_NEXT_OPT=0
    continue
  fi
  case "$opt" in
    --max-old-space-size=*) ;;
    --max-old-space-size) SKIP_NEXT_OPT=1 ;;
    *) CLEAN_NODE_OPTS="${CLEAN_NODE_OPTS:+${CLEAN_NODE_OPTS} }${opt}" ;;
  esac
done

export PATH="$ROOT/node_modules/.bin:$PATH"
if [[ "$MODE" == "preview" ]]; then
  export NODE_OPTIONS="${CLEAN_NODE_OPTS:+${CLEAN_NODE_OPTS} }--max-old-space-size=256"
  if [[ "$DRY_RUN" -eq 1 ]]; then
    echo "dev-preview: dry-run ok (NODE_OPTIONS=${NODE_OPTIONS})"
    exit 0
  fi
  exec node scripts/with-app-env.mjs vite preview --host 0.0.0.0 --port "$PORT" --strictPort
fi

export NODE_OPTIONS="${CLEAN_NODE_OPTS:+${CLEAN_NODE_OPTS} }--max-old-space-size=512"
if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "dev-preview: dry-run ok (NODE_OPTIONS=${NODE_OPTIONS})"
  exit 0
fi

exec node scripts/with-app-env.mjs vite dev --host 0.0.0.0 --port "$PORT" --strictPort
