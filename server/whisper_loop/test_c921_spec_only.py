"""Cycle 921: VS_WHISPER_SPEC_MS works without VS_WHISPER_PREFIX (spec-only mode, no pause commits)."""
import asyncio

import numpy as np

import whisper_stt


def _pcm(ms, amp, rate=16000):
    n = rate * ms // 1000
    return (np.sin(np.arange(n) / 8.0) * amp).astype(np.int16).tobytes() if amp else bytes(2 * n)


def test_spec_only_launches_without_prefix_commit(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE", "1")

    async def run():
        stt = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
        stt.__init__()
        assert stt.prefix is False and stt.spec_ms == 120.0
        monkeypatch.setattr(stt, "_transcribe", lambda audio: "hello")
        stt._rate = 16000
        for chunk in (_pcm(400, 8000), _pcm(400, 0)):
            stt._buf.extend(chunk)
            stt._track_pause(chunk)
        assert stt._spec is not None          # spec launched after 120 ms of silence
        assert stt.prefix_commits == 0 and stt._jobs == []  # no pause commit at 300 ms
        assert await stt._spec[2] == "hello"
        # speech resumes: without prefix the spec result is a miss, never promoted
        stt._track_pause(_pcm(40, 8000))
        assert stt._spec is None and stt.spec_misses == 1 and stt.spec_promoted == 0
    asyncio.run(run())
