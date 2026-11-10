"""Speculative tail STT bookkeeping (VS_WHISPER_SPEC_MS); _transcribe stubbed, no model call."""
import asyncio

import numpy as np
import pytest

pytest.importorskip("faster_whisper")
from whisper_stt import FasterWhisperSTT  # noqa: E402


def _frame(loud: bool, rate=16000):
    return (np.full(rate * 20 // 1000, 3000 if loud else 0, dtype=np.int16)).tobytes()


def _feed(stt, pattern):
    for loud in pattern:
        stt._buf.extend(_frame(loud))
        stt._track_pause(_frame(loud))


def test_spec_off_by_default(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_SPEC_MS", raising=False)
    assert FasterWhisperSTT(prefix=True).spec_ms is None


def test_spec_launch_then_reused_by_pause_commit(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = lambda a: f"seg{len(a)}"
        _feed(stt, [True] * 10 + [False] * 7)  # 140 ms silence: spec launched, no commit yet
        assert stt._spec is not None and stt.prefix_commits == 0
        spec_job = stt._spec[2]
        _feed(stt, [False] * 10)  # reach the 300 ms pause: commit reuses the spec job
        assert stt.prefix_commits == 1 and stt._spec is None and stt._jobs[-1] is spec_job
        await asyncio.gather(*stt._jobs)
    asyncio.run(run())


def test_spec_miss_when_speech_resumes(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = lambda a: "x"
        _feed(stt, [True] * 10 + [False] * 7)
        stale = stt._spec[2]
        _feed(stt, [True] * 3)
        assert stt._spec is None and stt.spec_misses == 1 and stt.prefix_commits == 0
        await stale
    asyncio.run(run())
