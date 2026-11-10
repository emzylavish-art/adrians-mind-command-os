"""Prefix-commit bookkeeping in FasterWhisperSTT (no model call: _transcribe stubbed)."""
import asyncio

import numpy as np
import pytest

pytest.importorskip("faster_whisper")
from whisper_stt import FasterWhisperSTT  # noqa: E402


def _frame(loud: bool, rate=16000):
    n = rate * 20 // 1000
    return (np.full(n, 3000 if loud else 0, dtype=np.int16)).tobytes()


def test_pause_commits_prefix_once():
    async def run():
        stt = FasterWhisperSTT(prefix=True)
        stt._transcribe = lambda a: f"seg{len(a)}"
        for loud in [True] * 10 + [False] * 20 + [True] * 5:
            stt._buf.extend(_frame(loud))
            stt._track_pause(_frame(loud))
        assert stt.prefix_commits == 1
        assert 0 < stt._commit < len(stt._buf)
        await asyncio.gather(*stt._jobs)
    asyncio.run(run())


def test_off_by_default_never_commits(monkeypatch):
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    stt = FasterWhisperSTT()
    assert stt.prefix is False


def test_auto_window_fits_audio(monkeypatch):
    monkeypatch.setenv("VS_WHISPER_CHUNK", "auto")
    stt = FasterWhisperSTT()
    assert stt.window_for(np.zeros(16000 * 2)) == 5
    assert stt.window_for(np.zeros(int(16000 * 8.2))) == 10
    assert stt.window_for(np.zeros(16000 * 40)) == 30
    monkeypatch.setenv("VS_WHISPER_CHUNK", "")
    assert FasterWhisperSTT().window_for(np.zeros(16000)) is None


def test_join_parts_drops_pause_sentence_break():
    from whisper_stt import join_parts
    assert join_parts(["And so my fellow Americans.", "Ask not!"]) == "And so my fellow Americans ask not!"
    assert join_parts(["Well.", "I think so."]) == "Well I think so."
    assert join_parts(["Call", "NASA now."]) == "Call NASA now."
    assert join_parts(["only one"]) == "only one"
