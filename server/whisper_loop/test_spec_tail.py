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
        assert stt.spec_reused == 1 and stt.spec_hits == 0  # reuse is not an end-of-speech hit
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


def test_stale_spec_gates_next_launch_until_done(monkeypatch):
    """Multi-pause: a stale spec still running blocks a second launch; it launches once free."""
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    import threading
    gate = threading.Event()

    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = lambda a: (gate.wait(5), "x")[1]
        _feed(stt, [True] * 10 + [False] * 7)   # spec 1 launched (blocked in its thread)
        _feed(stt, [True] * 3)                  # speech resumes: spec 1 stale
        assert stt.spec_misses == 1 and len(stt._stale) == 1
        _feed(stt, [False] * 8)                 # second pause reaches spec_ms
        assert stt._spec is None and stt.spec_skipped == 1
        _feed(stt, [False] * 2)
        assert stt.spec_skipped == 1            # counted once per pause
        gate.set()
        await asyncio.sleep(0.05)
        _feed(stt, [False] * 1)                 # stale done: launch now goes ahead
        assert stt._spec is not None and stt._stale == []
        await stt._spec[2]
    asyncio.run(run())


def test_unused_spec_retired_at_end_of_speech(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")

    def boom(a):
        raise RuntimeError("stale failure must not leak")

    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = boom
        _feed(stt, [True] * 10 + [False] * 7)
        job = stt._spec[2]
        stt._retire(job)
        try:
            await job
        except RuntimeError:
            pass
        assert job.done()
    asyncio.run(run())


def test_spec_promoted_to_prefix_commit_on_resume(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE", "1")
    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = lambda a: "x"
        _feed(stt, [True] * 10 + [False] * 7)
        start, end, job = stt._spec
        _feed(stt, [True] * 3)
        assert stt.spec_promoted == 1 and stt.spec_misses == 0 and stt.prefix_commits == 1
        assert stt._jobs[-1] is job and stt._commit == end and stt._stale == []
        await job
    asyncio.run(run())


def test_promote_off_by_default(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_SPEC_PROMOTE", raising=False)
    assert FasterWhisperSTT(prefix=True).spec_promote is False
