"""run_file drives the live pipeline end to end; with stubs (no env) it must finish cleanly."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import loop  # noqa: E402


def test_run_file_stub_finishes(monkeypatch, tmp_path):
    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM"):
        monkeypatch.delenv(k, raising=False)
    pcm = tmp_path / "silence.pcm"
    pcm.write_bytes(b"\x00\x00" * (24000 // 5))  # 0.2 s
    out = asyncio.run(asyncio.wait_for(loop.run_file(str(pcm), paced=False, tail_s=0.2), timeout=20))
    assert out["mode"] == "whisper_loop"
    assert out["no_disk_speak_step"] is True
    assert out["components"][1] == "StubWhisperSTT"
    assert "run_wall_ms" in out


def test_run_file_bargein_field_stub(monkeypatch, tmp_path):
    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM"):
        monkeypatch.delenv(k, raising=False)
    pcm = tmp_path / "silence.pcm"
    pcm.write_bytes(b"\x00\x00" * (24000 // 5))
    out = asyncio.run(asyncio.wait_for(
        loop.run_file(str(pcm), paced=False, tail_s=0.2, bargein_after_s=0.1), timeout=40))
    assert out["bargein"] is not None
    assert out["bargein"]["after_first_audio_s"] == 0.1


def test_convolve_valid_fft_matches_direct_800ms():
    import numpy as np

    rng = np.random.default_rng(7)
    ir = rng.normal(0, 1, 12800) * 10 ** (-3 * (np.arange(12800) / 16000.0) / 0.8)
    h = rng.normal(0, 1, 320 + len(ir) - 1)
    nfft = 1 << (len(h) + len(ir) - 2).bit_length()
    ir_fft = np.fft.rfft(ir, n=nfft)
    got = loop._convolve_valid_fft(h, ir, ir_fft, nfft)
    ref = np.convolve(h, ir, mode="valid")
    assert got.shape == ref.shape == (320,)
    assert np.allclose(got, ref, atol=1e-9, rtol=1e-9)
    zeros = loop._convolve_valid_fft(np.zeros_like(h), ir, ir_fft, nfft)
    assert zeros.shape == (320,) and not np.any(zeros)


def test_run_file_paced_capture_end_t_not_in_future(monkeypatch, tmp_path):
    """Paced mic frames must be delivered at/after capture_end_t, never 20 ms early,
    so EchoCancelIn does not read future zeros from PlaybackRef during paced TTS."""
    import time
    from pipecat.frames.frames import InputAudioRawFrame
    from pipecat.processors.frame_processor import FrameDirection, FrameProcessor

    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM", "VS_VAD", "VS_ECHO_GUARD"):
        monkeypatch.delenv(k, raising=False)

    lead_ms: list[float] = []
    orig_build = loop.build_processors

    class StampProbe(FrameProcessor):
        async def process_frame(self, frame, direction):
            await super().process_frame(frame, direction)
            if isinstance(frame, InputAudioRawFrame) and direction == FrameDirection.DOWNSTREAM:
                t_cap = (getattr(frame, "metadata", None) or {}).get("capture_end_t")
                if t_cap is not None:
                    lead_ms.append((t_cap - time.perf_counter()) * 1000.0)
            await self.push_frame(frame, direction)

    def wrapped_build(*args, **kwargs):
        procs = orig_build(*args, **kwargs)
        return [procs[0], StampProbe(), *procs[1:]]

    monkeypatch.setattr(loop, "build_processors", wrapped_build)
    pcm = tmp_path / "silence.pcm"
    pcm.write_bytes(b"\x00\x00" * (24000 // 5))  # 0.2 s = 10 frames
    asyncio.run(asyncio.wait_for(loop.run_file(str(pcm), paced=True, tail_s=0.1), timeout=20))
    assert len(lead_ms) >= 10
    assert max(lead_ms) <= 0.5, f"capture_end_t stamped in future: max lead={max(lead_ms):.2f} ms"


def test_burst_play_tracker_survives_pacing_jitter():
    """A small (>1 us) scheduling overrun inside a paced TTS reply must not reset heard_ms."""
    b = loop._BurstPlayTracker()
    b.start()
    # 8 x 20 ms chunks, with frame 7 arriving 5.35 ms after play_clock (reproduces cycle 134 trace)
    times = [0.000, 0.0169, 0.0376, 0.0580, 0.0791, 0.0978, 0.1253, 0.1375]
    for t in times:
        b.add(t, 0.020)
    heard, queued = b.interrupt(0.1507)
    assert heard is not None and queued is not None
    # Total emitted = 160 ms; play_clock = 0.1253 + 0.040 = 0.1653 -> queued = 14.6 ms, heard = 145.4 ms
    assert abs(queued * 1000.0 - 14.6) < 0.05
    assert abs(heard * 1000.0 - 145.4) < 0.05
    assert abs((heard + queued) * 1000.0 - 160.0) < 0.05


def test_burst_play_tracker_resets_between_replies():
    """TTSStartedFrame (or >100 ms idle gap without TTSStartedFrame) starts a fresh burst."""
    b = loop._BurstPlayTracker()
    b.start()
    for i in range(5):
        b.add(i * 0.020, 0.020)
    b.stop()
    # Reply 2 starts after 500 ms
    b.start()
    for i in range(4):
        b.add(0.600 + i * 0.018, 0.020)
    heard, queued = b.interrupt(0.650)
    assert heard is not None and queued is not None
    assert abs(heard * 1000.0 - 50.0) < 0.05
    assert abs(queued * 1000.0 - 30.0) < 0.05

    # Without TTSStartedFrame, an idle gap > idle_reset_s resets the burst too
    b2 = loop._BurstPlayTracker(idle_reset_s=0.1)
    b2.add(0.0, 0.040)
    b2.add(0.300, 0.060)
    heard2, queued2 = b2.interrupt(0.325)
    assert heard2 is not None and queued2 is not None
    assert abs(heard2 * 1000.0 - 25.0) < 0.05
    assert abs(queued2 * 1000.0 - 35.0) < 0.05


def test_loop_cli_dry_construct_and_main(capsys):
    """Regression test: loop.py CLI must handle --dry-construct and __main__ entrypoint."""
    import json
    import subprocess

    rc = loop.main(["--dry-construct"])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert payload["mode"] == "whisper_loop"

    rc_no_args = loop.main([])
    assert rc_no_args == 2
    assert "dry-construct" in capsys.readouterr().err

    proc = subprocess.run(
        [sys.executable, str(Path(__file__).resolve().parent / "loop.py"), "--dry-construct"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert proc.returncode == 0, proc.stderr
    sub_payload = json.loads(proc.stdout)
    assert sub_payload["ok"] is True
    assert sub_payload["mode"] == "whisper_loop"


def test_run_file_rejects_invalid_numeric_args():
    import asyncio
    import pytest

    with pytest.raises(ValueError, match="sample_rate"):
        asyncio.run(loop.run_file("/nonexistent.pcm", sample_rate=True))  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="sample_rate"):
        asyncio.run(loop.run_file("/nonexistent.pcm", sample_rate=0))
    with pytest.raises(ValueError, match="tail_s"):
        asyncio.run(loop.run_file("/nonexistent.pcm", tail_s=float("nan")))
    with pytest.raises(ValueError, match="vad_trail_s"):
        asyncio.run(loop.run_file("/nonexistent.pcm", vad_trail_s=-1.0))
    with pytest.raises(ValueError, match="bargein_after_s"):
        asyncio.run(loop.run_file("/nonexistent.pcm", bargein_after_s=float("inf")))


def test_cycle557_run_file_overflow_rate_bounds_and_odd_pcm(monkeypatch, tmp_path):
    import pytest

    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM", "VS_VAD", "VS_ECHO_GUARD"):
        monkeypatch.delenv(k, raising=False)

    # Empty/invalid pcm_path, out-of-range sample_rate (< 100 or > 1_000_000), and huge-int overflow
    with pytest.raises(ValueError, match="pcm_path"):
        asyncio.run(loop.run_file("   "))
    with pytest.raises(ValueError, match="sample_rate"):
        asyncio.run(loop.run_file("/nonexistent.pcm", sample_rate=25))
    with pytest.raises(ValueError, match="sample_rate"):
        asyncio.run(loop.run_file("/nonexistent.pcm", sample_rate=2_000_000))
    with pytest.raises(ValueError, match="tail_s"):
        asyncio.run(loop.run_file("/nonexistent.pcm", tail_s=10**400))  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="vad_trail_s"):
        asyncio.run(loop.run_file("/nonexistent.pcm", vad_trail_s=10**400))  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="bargein_after_s"):
        asyncio.run(loop.run_file("/nonexistent.pcm", bargein_after_s=10**400))  # type: ignore[arg-type]

    # Odd-byte PCM file + huge VS_SIM_ECHO_DB must not raise ValueError or OverflowError
    monkeypatch.setenv("VS_SIM_ECHO_DB", "99999")
    pcm = tmp_path / "odd_silence.pcm"
    pcm.write_bytes(b"\x00\x00" * (24000 // 10) + b"\x00")
    out = asyncio.run(asyncio.wait_for(loop.run_file(str(pcm), paced=False, tail_s=0.1), timeout=20))
    assert out["mode"] == "whisper_loop"


def test_cycle585_run_file_empty_pcm_with_vad_and_early_barge_exit(monkeypatch, tmp_path):
    import pytest

    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM", "VS_ECHO_GUARD"):
        monkeypatch.delenv(k, raising=False)

    # Empty 0-byte PCM with VS_VAD=silero at 24 kHz must not crash np.interp
    pytest.importorskip("pipecat.audio.vad.silero")
    monkeypatch.setenv("VS_VAD", "silero")
    empty_pcm = tmp_path / "empty.pcm"
    empty_pcm.write_bytes(b"")
    out = asyncio.run(asyncio.wait_for(
        loop.run_file(str(empty_pcm), sample_rate=24000, paced=False, tail_s=0.05, vad_trail_s=0.1, bargein_after_s=5.0),
        timeout=20,
    ))
    assert out["mode"] == "whisper_loop"
    assert out["run_wall_ms"] < 4000.0  # barge() exited early instead of sleeping 5.0s
