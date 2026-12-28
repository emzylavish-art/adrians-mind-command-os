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


def test_c923_spec_segment_lead_trimmed(monkeypatch):
    """Cycle 923: the spec segment gets the same lead-silence trim as the tail decode."""
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    monkeypatch.setenv("VS_WHISPER_TRIM_LEAD", "1")
    seen = []

    async def run():
        stt = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
        stt.__init__()
        assert stt.trim_lead_silence
        monkeypatch.setattr(stt, "_transcribe", lambda audio: seen.append(len(audio)) or "hi")
        stt._rate = 16000
        stt._buf.extend(_pcm(2000, 0))  # 2 s of lead silence before the VAD turn
        for chunk in (_pcm(400, 8000), _pcm(200, 0)):
            stt._buf.extend(chunk)
            stt._track_pause(chunk)
        assert stt._spec is not None
        await stt._spec[2]
    asyncio.run(run())
    # untrimmed would be 2.6 s at 16 kHz; trimmed keeps <= 0.5 s preroll + 0.6 s
    assert seen and seen[0] <= int(16000 * 1.15)


def test_c926_spec_only_promote_opt_in(monkeypatch):
    """Cycle 926: VS_WHISPER_SPEC_PROMOTE_SPECONLY=1 keeps a spec job as a prefix when speech resumes
    in spec-only mode; the turn then joins prefix + tail and no stale thread is left busy."""
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE", "1")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE_SPECONLY", "1")
    calls = []

    async def run():
        stt = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
        stt.__init__()
        assert stt.prefix is False and stt.spec_promote_speconly
        monkeypatch.setattr(stt, "_transcribe", lambda audio: calls.append(len(audio)) or f"p{len(calls)}")
        stt._rate = 16000
        for chunk in (_pcm(400, 8000), _pcm(200, 0)):
            stt._buf.extend(chunk)
            stt._track_pause(chunk)
        assert stt._spec is not None
        end = stt._spec[1]
        await stt._spec[2]
        stt._buf.extend(_pcm(40, 8000))
        stt._track_pause(_pcm(40, 8000))
        assert stt._spec is None and stt.spec_promoted == 1 and stt.spec_misses == 0
        assert stt._commit == end and len(stt._jobs) == 1 and stt._stale == []
        assert stt._voiced_ms == 40.0  # reset then counts only the resumed speech
    asyncio.run(run())


def test_c926_spec_only_default_still_misses(monkeypatch):
    """Without the new flag the c921 spec-only behaviour is unchanged (miss, not promoted)."""
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    monkeypatch.delenv("VS_WHISPER_SPEC_PROMOTE_SPECONLY", raising=False)
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE", "1")
    stt = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
    stt.__init__()
    assert stt.spec_promote_speconly is False and stt.spec_turn_stale_busy == 0


def test_c927_spec_tail_min_voiced(monkeypatch):
    """Cycle 927: an isolated 20 ms blip after the spec range no longer discards the spec when
    VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS=60; a 100 ms run still counts as speech. Default unchanged."""
    monkeypatch.setenv("VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS", "60")
    stt = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
    stt.__init__()
    stt._rate = 16000
    assert stt.spec_tail_min_voiced_ms == 60.0
    blip = _pcm(100, 0) + _pcm(20, 8000) + _pcm(100, 0)
    assert stt._has_speech(blip) is True                       # c921 rule: any window
    assert stt._has_speech(blip, stt.spec_tail_min_voiced_ms) is False
    assert stt._has_speech(_pcm(100, 0) + _pcm(100, 8000), 60.0) is True
    monkeypatch.delenv("VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS")
    stt2 = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
    stt2.__init__()
    assert stt2.spec_tail_min_voiced_ms == 0.0


def test_c928_spec_resume_min_ms(monkeypatch):
    """Cycle 928: VS_WHISPER_SPEC_RESUME_MIN_MS=60 keeps a pending spec through a 20 ms loud chunk
    in trailing silence; 60 ms of consecutive loud audio still retires it. Default unchanged."""
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    monkeypatch.delenv("VS_WHISPER_SPEC_PROMOTE_SPECONLY", raising=False)
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE", "1")
    monkeypatch.setenv("VS_WHISPER_SPEC_RESUME_MIN_MS", "60")

    async def run():
        stt = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
        stt.__init__()
        assert stt.spec_resume_min_ms == 60.0
        monkeypatch.setattr(stt, "_transcribe", lambda audio: "hello")
        stt._rate = 16000
        for chunk in (_pcm(400, 8000), _pcm(200, 0)):
            stt._buf.extend(chunk)
            stt._track_pause(chunk)
        job = stt._spec
        assert job is not None
        silent = stt._silent_ms
        for chunk in (_pcm(20, 8000), _pcm(20, 0), _pcm(20, 8000), _pcm(20, 0)):
            stt._buf.extend(chunk)
            stt._track_pause(chunk)
        assert stt._spec is job and stt.spec_misses == 0 and stt.spec_resume_held == 2
        assert stt._silent_ms == silent + 40.0  # isolated blips do not reset the silence count
        await stt._spec[2]
        for _ in range(3):
            stt._track_pause(_pcm(20, 8000))
        assert stt._spec is None and stt.spec_misses == 1 and stt.spec_resume_held == 4
    asyncio.run(run())
    monkeypatch.delenv("VS_WHISPER_SPEC_RESUME_MIN_MS")
    stt2 = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
    stt2.__init__()
    assert stt2.spec_resume_min_ms == 0.0


def test_c932_spec_pad_ms(monkeypatch):
    """Cycle 932: VS_WHISPER_SPEC_PAD_MS=200 appends 3200 zero samples to the spec segment; default 0 adds none."""
    monkeypatch.delenv("VS_WHISPER_PREFIX", raising=False)
    monkeypatch.setenv("VS_WHISPER_SPEC_MS", "120")
    monkeypatch.setenv("VS_WHISPER_SPEC_PROMOTE", "1")

    async def launch(pad):
        if pad is None:
            monkeypatch.delenv("VS_WHISPER_SPEC_PAD_MS", raising=False)
        else:
            monkeypatch.setenv("VS_WHISPER_SPEC_PAD_MS", pad)
        stt = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
        stt.__init__()
        seen = []
        monkeypatch.setattr(stt, "_transcribe", lambda audio: seen.append(audio) or "hello")
        stt._rate = 16000
        for chunk in (_pcm(400, 8000), _pcm(200, 0)):
            stt._buf.extend(chunk)
            stt._track_pause(chunk)
        assert stt._spec is not None
        await stt._spec[2]
        return stt, seen[0]

    stt0, a0 = asyncio.run(launch(None))
    assert stt0.spec_pad_ms == 0.0
    stt2, a2 = asyncio.run(launch("200"))
    assert stt2.spec_pad_ms == 200.0
    assert len(a2) == len(a0) + 3200 and not a2[len(a0):].any()
    assert np.array_equal(a2[:len(a0)], a0)
    for bad in ("abc", "-5", "5000"):
        monkeypatch.setenv("VS_WHISPER_SPEC_PAD_MS", bad)
        st = whisper_stt.FasterWhisperSTT.__new__(whisper_stt.FasterWhisperSTT)
        st.__init__()
        assert st.spec_pad_ms == 0.0
