#!/usr/bin/env bash
# Build the live-probe speech clip: raw PCM16 mono 24 kHz (main@a53ed1b REALTIME_SAMPLE_RATE).
# Default source: whisper.cpp samples/jfk.wav (JFK inaugural address, 1961, US public domain),
# trimmed to the first 4.5 s. Override: make_probe_clip.sh <input-audio> [seconds].
set -euo pipefail
here="$(cd "$(dirname "$0")/../.." && pwd)"
out="$here/fixtures/audio/probe_clip_24k.pcm"
src="${1:-}"
secs="${2:-4.5}"
if [ -z "$src" ]; then
  src="$(mktemp --suffix=.wav)"
  curl -fsSL -o "$src" https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/samples/jfk.wav
fi
mkdir -p "$(dirname "$out")"
ffmpeg -v error -y -i "$src" -t "$secs" -ac 1 -ar 24000 -f s16le -acodec pcm_s16le "$out"
echo "$out $(stat -c %s "$out") bytes"
