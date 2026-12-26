#!/usr/bin/env bash
# Build the live-probe speech clip: raw PCM16 mono 24 kHz (main@a53ed1b REALTIME_SAMPLE_RATE).
# Default source: whisper.cpp samples/jfk.wav (JFK inaugural address, 1961, US public domain),
# trimmed to the first 4.5 s. Override: make_probe_clip.sh <input-audio> [seconds].
set -euo pipefail

if [[ "${1:-}" == "-h" || "${1:-}" == "--help" ]]; then
  echo "Usage: make_probe_clip.sh [input-audio] [seconds]"
  exit 0
fi

if (( $# > 2 )); then
  echo "make_probe_clip: too many arguments (expected at most 2: [input-audio] [seconds])" >&2
  exit 2
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
out="${PROBE_CLIP_OUT:-$here/fixtures/audio/probe_clip_24k.pcm}"
src="${1:-}"
secs="${2:-4.5}"

if [[ -z "$out" || -d "$out" || "$out" == */ ]]; then
  echo "make_probe_clip: invalid output path '${out}' (must be a non-empty file path)" >&2
  exit 2
fi

if [[ ! "$secs" =~ ^[0-9]{1,5}([.][0-9]{1,6})?$ ]] || ! awk -v s="$secs" 'BEGIN { exit !(s > 0 && s <= 3600) }'; then
  echo "make_probe_clip: invalid seconds '${secs}' (expected positive number <= 3600)" >&2
  exit 2
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "make_probe_clip: ffmpeg not found in PATH" >&2
  exit 1
fi

tmp_src=""
tmp_out=""
cleanup() {
  rm -f "${tmp_src:-}" "${tmp_out:-}"
}
trap cleanup EXIT

if [[ -z "$src" ]]; then
  if ! command -v curl >/dev/null 2>&1; then
    echo "make_probe_clip: curl not found in PATH" >&2
    exit 1
  fi
  tmp_src="$(mktemp --suffix=.wav)"
  curl -fsSL --max-time 30 -o "$tmp_src" https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/samples/jfk.wav
  src="$tmp_src"
else
  if [[ "$src" == -* ]]; then
    src="./$src"
  fi
  if [[ ! -f "$src" || ! -r "$src" ]]; then
    echo "make_probe_clip: input audio not found or unreadable: ${src}" >&2
    exit 1
  fi
fi

mkdir -p "$(dirname "$out")"
tmp_out="$(mktemp "$(dirname "$out")/.probe_clip_tmp.XXXXXX")"
ffmpeg -v error -y -i "$src" -t "$secs" -ac 1 -ar 24000 -f s16le -acodec pcm_s16le "$tmp_out"

if [[ ! -s "$tmp_out" ]]; then
  echo "make_probe_clip: ffmpeg produced empty output" >&2
  exit 1
fi

mv -f "$tmp_out" "$out"
tmp_out=""
bytes="$(wc -c < "$out" | tr -d '[:space:]')"
echo "$out $bytes bytes"
