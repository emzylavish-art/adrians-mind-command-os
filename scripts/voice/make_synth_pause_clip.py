#!/usr/bin/env python3
"""Build fixtures/audio/synth_pause_clip_24k.pcm: SYNTHETIC speech (Piper en_US-lessac-low), two
phrases with a 600 ms silent gap, 300 ms lead and tail silence, PCM16 mono 24 kHz.
Run with server/pipecat/.venv/bin/python."""
import os
import sys

import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "server/whisper_loop"))
from piper_tts import load_voice  # noqa: E402

A, B = "What is the weather like in Lagos", "and should I bring an umbrella today?"


def speak(v, text):
    chunks = list(v.synthesize(text))
    rate = chunks[0].sample_rate
    x = np.frombuffer(b"".join(c.audio_int16_bytes for c in chunks), dtype=np.int16).astype(np.float32)
    n = int(len(x) * 24000 / rate)
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x)


v = load_voice()
sil = lambda ms: np.zeros(24 * ms)
y = np.concatenate([sil(300), speak(v, A), sil(600), speak(v, B), sil(300)])
out = os.path.join(ROOT, "fixtures", "audio", "synth_pause_clip_24k.pcm")
open(out, "wb").write(np.clip(y, -32768, 32767).astype(np.int16).tobytes())
print(out, round(len(y) / 24000, 2), "s")
