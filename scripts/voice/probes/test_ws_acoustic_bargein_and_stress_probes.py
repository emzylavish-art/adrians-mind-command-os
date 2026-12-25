"""Unit tests for acoustic-barge-in & mid-utterance stress WebSocket probes (cycle 537)."""

from __future__ import annotations

import asyncio
import importlib.util
import math
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]


def _load(rel_path: str, mod_name: str):
    spec = importlib.util.spec_from_file_location(mod_name, ROOT / rel_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_4g_louder_reverb_probe_validation_and_echo_path(tmp_path: Path):
    mod = _load(
        "scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py",
        "probe_4g_louder_reverb_test",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\x00")
    clip = mod._load_clip_f32(odd, 16000, max_secs=1.0, pad_silence_s=0.05)
    assert clip.dtype == np.float32 and len(clip) > 0

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_f32(empty, 16000, max_secs=1.0)
    with pytest.raises(ValueError, match="wire_sr"):
        mod._load_clip_f32(odd, 0, max_secs=1.0)
    with pytest.raises(ValueError, match="max_secs"):
        mod._load_clip_f32(odd, 16000, max_secs=0.0)
    with pytest.raises(ValueError, match="rt60_ms"):
        mod.build_reverb_rir(16000, -1.0)
    with pytest.raises(ValueError, match="sr"):
        mod.build_reverb_rir(True, 100.0)  # type: ignore[arg-type]

    ep = mod.StreamingEchoPath(16000, -6.0, 40.0, 400.0, seed=77)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.nan], dtype=np.float32))

    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(mod.run_case("p", "n", 16000, clip, None, loss_pct=105.0))
    with pytest.raises(ValueError, match="clip1"):
        asyncio.run(mod.run_case("p", "n", 16000, np.zeros(0, dtype=np.float32), None))


def test_handoff_ambient_probe_validation_and_ambient_noise(tmp_path: Path):
    mod = _load(
        "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py",
        "probe_handoff_ambient_test",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\x00")
    clip = mod._load_clip_f32(odd, 8000, max_secs=1.0, pad_silence_s=0.05)
    assert clip.dtype == np.float32 and len(clip) > 0

    with pytest.raises(ValueError, match="chunk_samples"):
        mod._leading_silence_ms(clip, 8000, 0)
    with pytest.raises(ValueError, match="finite"):
        mod._leading_silence_ms(np.array([math.inf], dtype=np.float32), 8000, 160)

    ep = mod.StreamingEchoPath(8000, -12.0, 40.0, 400.0, seed=77)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32

    amb = mod.AmbientNoise(8000, seed=156)
    empty_chunk = amb.chunk(0)
    assert len(empty_chunk) == 0
    with pytest.raises(ValueError, match="n must be"):
        amb.chunk(-1)
    with pytest.raises(ValueError, match="burst_rms_hi"):
        mod.AmbientNoise(8000, burst_rms_lo=500.0, burst_rms_hi=200.0)

    with pytest.raises(ValueError, match="start_net"):
        asyncio.run(mod.run_multiturn_net_case("p", 8000, clip, clip, clip, start_net="5g"))
    with pytest.raises(ValueError, match="handoff_net"):
        asyncio.run(mod.run_multiturn_net_case("p", 8000, clip, clip, clip, handoff_net="lte"))


def test_mid_utterance_stress_probe_validation_and_echo_path(tmp_path: Path):
    mod = _load(
        "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py",
        "probe_mid_utterance_stress_test",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\x00")
    clip = mod._load_clip_16k_f32(odd, max_secs=1.0, pad_silence_s=0.05)
    assert clip.dtype == np.float32 and len(clip) > 0

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_16k_f32(empty)
    with pytest.raises(ValueError, match="wire_sr"):
        mod._clip_for_wire_sr(clip, 0)
    assert len(mod._clip_for_wire_sr(np.zeros(0, dtype=np.float32), 8000)) == 0
    with pytest.raises(ValueError, match="chunk_ms"):
        mod._leading_silence_ms(clip, 16000, chunk_ms=0)

    ep = mod.StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=77)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.nan], dtype=np.float32))

    with pytest.raises(ValueError, match=r"switch_schedule\[0\]\.target_sr"):
        asyncio.run(mod.run_stress_case("bad", 16000, [(0.1, 0)], clip, clip))
    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(mod.run_stress_case("bad", 16000, [(0.1, 8000)], clip, clip, loss_pct=-1.0))


def test_ws_acoustic_bargein_and_stress_source_guardrails():
    for rel in (
        "scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "allow_nan=False" in src, f"missing allow_nan=False in {rel}"
        assert "out_path.parent.mkdir(parents=True, exist_ok=True)" in src, f"missing mkdir in {rel}"
        assert "await asyncio.gather(server_task, return_exceptions=True)" in src, (
            f"missing awaited server_task cancel in {rel}"
        )


def _decode_pcm16_like_receiver(msg):
    """Mirror of the hardened receiver decode: memoryview-safe, odd trailing byte trimmed."""
    raw_bytes = memoryview(msg).cast("B").tobytes()
    even_bytes = raw_bytes[: len(raw_bytes) & ~1]
    return np.frombuffer(even_bytes, dtype=np.int16) if even_bytes else np.zeros(0, dtype=np.int16)


def test_cycle566_memoryview_odd_byte_pcm16_decode():
    pcm = np.array([100, -200, 300], dtype=np.int16).tobytes()
    for frame in (pcm, bytearray(pcm), memoryview(pcm), memoryview(pcm + b"\x7f"), pcm + b"\x7f", b"\x01"):
        out = _decode_pcm16_like_receiver(frame)
        assert out.dtype == np.int16
        assert len(out) == (3 if len(frame) >= 6 else 0)
    # int16-typed memoryview must decode to bytes, not element count
    mv16 = np.array([1, 2], dtype=np.int16).view()
    assert len(_decode_pcm16_like_receiver(memoryview(mv16))) == 2


def test_cycle566_acoustic_and_stress_overflow_memoryview_and_clock_guards(tmp_path: Path):
    g4 = _load(
        "scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py",
        "probe_4g_louder_reverb_566",
    )
    ha = _load(
        "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py",
        "probe_handoff_ambient_566",
    )
    ms = _load(
        "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py",
        "probe_mid_utterance_stress_566",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())
    arr = np.ones(320, dtype=np.float32)

    with pytest.raises(ValueError, match="finite"):
        g4._validate_finite("echo_db", 10**400)
    with pytest.raises(ValueError, match="overflow"):
        g4._load_clip_f32(clip, 16000, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        g4._load_clip_f32(clip, 16000, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        g4.build_reverb_rir(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        g4.StreamingEchoPath(16000, 10000.0, 40.0, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        g4.StreamingEchoPath(16000, -12.0, 1e308, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(g4.run_case("p", "bad", 16000, arr, None, echo_db=10000.0))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(g4.run_case("p", "bad", 10, arr, None))

    with pytest.raises(ValueError, match="finite"):
        ha._validate_finite("rt60_ms", 10**400)
    with pytest.raises(ValueError, match="overflow"):
        ha._load_clip_f32(clip, 8000, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        ha._load_clip_f32(clip, 8000, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        ha.build_reverb_rir(8000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        ha.StreamingEchoPath(8000, 10000.0, 40.0, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        ha.AmbientNoise(8000, burst_period_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(ha.run_multiturn_net_case("bad", 8000, arr, arr, arr, echo_delay_ms=1e308))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(ha.run_multiturn_net_case("bad", 10, arr, arr, arr))

    with pytest.raises(ValueError, match="finite"):
        ms._validate_finite("echo_db", 10**400)
    with pytest.raises(ValueError, match="overflow"):
        ms._load_clip_16k_f32(clip, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        ms._load_clip_16k_f32(clip, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        ms.build_reverb_rir(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        ms.StreamingEchoPath(16000, -12.0, 1e308, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(ms.run_stress_case("bad", 16000, [(0.25, 8000)], arr, arr, echo_db=10000.0))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(ms.run_stress_case("bad", 10, [(0.25, 8000)], arr, arr))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(ms.run_stress_case("bad", 16000, [(0.25, 10)], arr, arr))

    srcs = {
        rel: (ROOT / rel).read_text(encoding="utf-8")
        for rel in (
            "scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py",
            "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py",
            "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py",
        )
    }
    for rel, src in srcs.items():
        assert "isinstance(msg, (bytes, bytearray, memoryview))" in src, rel
        assert 'memoryview(msg).cast("B").tobytes()' in src, rel
        assert "raw_bytes[: len(raw_bytes) & ~1]" in src, rel
        assert "np.frombuffer(msg," not in src, rel
        assert "clip1_path.is_file()" in src and "clip2_path.is_file()" in src, rel
    g4_src, ha_src, ms_src = srcs.values()
    assert "max(0.0, (acoustic_inter_t - t2_speech_start_t) * 1000.0)" in g4_src
    assert "max(0.0, (turn2_first_audio_t - turn2_stt_final_t) * 1000.0)" in g4_src
    assert "max(0.0, (bargein1_inter_t - t2_speech_start_t) * 1000.0)" in ha_src
    assert "max(0.0, (t3_first_audio_t - t3_stt_final_t) * 1000.0)" in ha_src
    assert 'max(0.0, (now - st["pending_switch_sent_t"]) * 1000.0)' in ms_src
    assert 'max(0.0, (st["turn2_first_audio_t"] - st["t2_stt_final_t"]) * 1000.0)' in ms_src
def test_cycle632_acoustic_and_stress_seed_name_profile_and_recv_done_guards():
    g4 = _load("scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py", "p4g_c632")
    ha = _load("scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py", "pha_c632")
    ms = _load("scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py", "pms_c632")
    arr = np.zeros(320, dtype=np.float32)

    for mod in (g4, ha, ms):
        for bad_seed in (-1, True, False, 1.5, "77"):
            with pytest.raises(ValueError, match="seed"):
                mod.build_reverb_rir(16000, 200.0, seed=bad_seed)
            with pytest.raises(ValueError, match="seed"):
                mod.StreamingEchoPath(16000, -12.0, 40.0, 200.0, seed=bad_seed)

    for bad_seed in (-1, True, False, 1.5, "156"):
        with pytest.raises(ValueError, match="seed"):
            ha.AmbientNoise(16000, seed=bad_seed)
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(g4.run_case("4g", "case", 8000, arr, None, seed=bad_seed))
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(ha.run_multiturn_net_case("wifi", 8000, arr, arr, arr, seed=bad_seed))
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(ms.run_stress_case("stress", 16000, [(0.25, 8000)], arr, arr, seed=bad_seed))

    for bad_str in ("", "   ", None, 123):
        with pytest.raises(ValueError, match="profile"):
            asyncio.run(g4.run_case(bad_str, "case", 8000, arr, None))
        with pytest.raises(ValueError, match="name"):
            asyncio.run(g4.run_case("4g", bad_str, 8000, arr, None))
        with pytest.raises(ValueError, match="profile"):
            asyncio.run(ha.run_multiturn_net_case(bad_str, 8000, arr, arr, arr))
        with pytest.raises(ValueError, match="name"):
            asyncio.run(ms.run_stress_case(bad_str, 16000, [(0.25, 8000)], arr, arr))

    g4_src = (ROOT / "scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py").read_text(encoding="utf-8")
    ms_src = (ROOT / "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py").read_text(encoding="utf-8")
    for src in (g4_src, ms_src):
        assert "recv_done = asyncio.Event()" in src
        assert "recv_done.set()" in src
        assert "asyncio.FIRST_COMPLETED" in src
