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
