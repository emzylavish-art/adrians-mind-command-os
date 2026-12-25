"""Unit tests for pipecat_ws_wire_switch_hands_free_probe,
pipecat_ws_mid_utterance_wire_switch_probe, and pipecat_ws_rapid_multi_bargein_probe
validation, echo-path edge cases, and teardown guardrails.
"""

from __future__ import annotations

import asyncio
import importlib.util
import math
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]


def _load_mod(name: str, rel_path: str):
    path = ROOT / rel_path
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_wire_switch_hands_free_probe_helpers_and_validation(tmp_path):
    mod = _load_mod(
        "test_ws_wire_switch_hands_free",
        "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(4800, dtype=np.int16).tobytes() + b"\x03")
    clip = mod._load_clip_16k_f32(odd, max_secs=0.1, pad_silence_s=0.0)
    assert len(clip) > 0 and clip.dtype == np.float32

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_16k_f32(empty, max_secs=0.1)
    with pytest.raises(ValueError, match="max_secs"):
        mod._load_clip_16k_f32(odd, max_secs=0.0)
    with pytest.raises(ValueError, match="pad_silence_s"):
        mod._load_clip_16k_f32(odd, max_secs=0.1, pad_silence_s=-0.1)

    with pytest.raises(ValueError, match="wire_sr"):
        mod._clip_for_wire_sr(clip, 0)
    with pytest.raises(ValueError, match="wire_sr"):
        mod._clip_for_wire_sr(clip, True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="finite"):
        mod._clip_for_wire_sr(np.array([0.0, math.nan], dtype=np.float32), 8000)

    assert mod._leading_silence_ms(np.zeros(160, dtype=np.float32), 16000, chunk_ms=20) == 0.0
    with pytest.raises(ValueError, match="sr"):
        mod._leading_silence_ms(clip, 0)
    with pytest.raises(ValueError, match="chunk_ms"):
        mod._leading_silence_ms(clip, 16000, chunk_ms=0)

    with pytest.raises(ValueError, match="phases"):
        asyncio.run(mod.run_case("bad", clip, None, []))
    with pytest.raises(ValueError, match="echo_delay_ms"):
        asyncio.run(mod.run_case("bad", clip, None, [16000], echo_delay_ms=-5))
    with pytest.raises(ValueError, match="bargein_after_tts_s"):
        asyncio.run(mod.run_case("bad", clip, None, [16000], bargein_after_tts_s=math.inf))


def test_mid_utterance_wire_switch_probe_helpers_and_validation(tmp_path):
    mod = _load_mod(
        "test_ws_mid_utterance_wire_switch",
        "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(4800, dtype=np.int16).tobytes() + b"\x07")
    clip = mod._load_clip_16k_f32(odd, max_secs=0.1, pad_silence_s=0.0)
    assert len(clip) > 0 and clip.dtype == np.float32

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_16k_f32(empty, max_secs=0.1)
    with pytest.raises(ValueError, match="max_secs"):
        mod._load_clip_16k_f32(odd, max_secs=-1.0)
    with pytest.raises(ValueError, match="wire_sr"):
        mod._clip_for_wire_sr(clip, False)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="finite"):
        mod._leading_silence_ms(np.array([math.inf], dtype=np.float32), 16000)

    with pytest.raises(ValueError, match="start_sr"):
        asyncio.run(mod.run_mid_utterance_case("bad", 0, 8000, clip, None))
    with pytest.raises(ValueError, match="target_sr"):
        asyncio.run(mod.run_mid_utterance_case("bad", 16000, -8000, clip, None))
    with pytest.raises(ValueError, match="switch_after_tts_s"):
        asyncio.run(mod.run_mid_utterance_case("bad", 16000, 8000, clip, None, switch_after_tts_s=-0.1))
    with pytest.raises(ValueError, match="echo_delay_ms"):
        asyncio.run(mod.run_mid_utterance_case("bad", 16000, 8000, clip, None, echo_delay_ms=True))  # type: ignore[arg-type]


def test_rapid_multi_bargein_probe_helpers_echo_and_validation(tmp_path):
    mod = _load_mod(
        "test_ws_rapid_multi_bargein",
        "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(4800, dtype=np.int16).tobytes() + b"\x09")
    sliced = mod._load_slice_at_sr(odd, 8000, 0.0, 0.1)
    assert len(sliced) > 0 and len(sliced) % 2 == 0

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_slice_at_sr(empty, 8000, 0.0, 0.1)
    with pytest.raises(ValueError, match="end_secs"):
        mod._load_slice_at_sr(odd, 8000, 0.1, 0.1)
    with pytest.raises(ValueError, match="secs"):
        mod._silence(8000, -0.5)
    with pytest.raises(ValueError, match="rt60_ms"):
        mod._build_reverb_rir(16000, -1.0)
    with pytest.raises(ValueError, match="sr"):
        mod._build_reverb_rir(True, 100.0)  # type: ignore[arg-type]

    ep = mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=77)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.nan], dtype=np.float32))

    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(
            mod.run_rapid_multi_bargein_profile("bad", odd, odd, 16000, 0.0, 0.0, 101.0)
        )
    with pytest.raises(ValueError, match="bargein_after_ms"):
        asyncio.run(
            mod.run_rapid_multi_bargein_profile("bad", odd, odd, 16000, 0.0, 0.0, 0.0, bargein_after_ms=-10.0)
        )


def test_ws_wire_switch_and_rapid_bargein_source_guardrails():
    for rel in (
        "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py",
        "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py",
        "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "allow_nan=False" in src, f"missing allow_nan=False in {rel}"
        assert "out_path.parent.mkdir(parents=True, exist_ok=True)" in src, f"missing mkdir in {rel}"
        assert "await asyncio.gather(server_task, return_exceptions=True)" in src, (
            f"missing awaited server_task cancel in {rel}"
        )


def test_cycle565_wire_switch_probes_overflow_memoryview_and_clock_guards(tmp_path):
    ws_hf = _load_mod(
        "probe_wire_switch_hf_565",
        "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py",
    )
    ws_mu = _load_mod(
        "probe_wire_switch_mu_565",
        "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())
    arr = np.ones(320, dtype=np.float32)

    with pytest.raises(ValueError, match="finite"):
        ws_hf._validate_finite(10**400, "echo_db")
    with pytest.raises(ValueError, match="overflow"):
        ws_hf._load_clip_16k_f32(clip, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        ws_hf._load_clip_16k_f32(clip, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(ws_hf.run_case("bad", arr, None, [16000], echo_db=10000.0))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(ws_hf.run_case("bad", arr, None, [10]))

    with pytest.raises(ValueError, match="finite"):
        ws_mu._validate_finite(10**400, "echo_db")
    with pytest.raises(ValueError, match="overflow"):
        ws_mu._load_clip_16k_f32(clip, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        ws_mu._load_clip_16k_f32(clip, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(ws_mu.run_mid_utterance_case("bad", 16000, 8000, arr, None, echo_db=10000.0))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(ws_mu.run_mid_utterance_case("bad", 10, 8000, arr, None))

    hf_src = (ROOT / "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py").read_text(encoding="utf-8")
    mu_src = (ROOT / "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py").read_text(encoding="utf-8")
    assert "(bytes, bytearray, memoryview)" in hf_src
    assert "(bytes, bytearray, memoryview)" in mu_src
    assert "clip1_path.is_file()" in hf_src
    assert "clip1_path.is_file()" in mu_src
    assert "max(0.0, (time.perf_counter() - t0) * 1000.0)" in hf_src
    assert 'max(0.0, (st["switch_ack_t"] - st["switch_sent_t"]) * 1000.0)' in mu_src


def test_cycle566_rapid_multi_bargein_overflow_memoryview_and_clock_guards(tmp_path):
    rm = _load_mod(
        "probe_rapid_multi_bargein_566",
        "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())
    missing = tmp_path / "missing.pcm"

    with pytest.raises(ValueError, match="finite"):
        rm._validate_finite(10**400, "rt60_ms")
    with pytest.raises(ValueError, match="overflow"):
        rm._load_slice_at_sr(clip, 16000, 0.0, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        rm._silence(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        rm._build_reverb_rir(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        rm._StreamingEchoPath(16000, 10000.0, 40.0, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        rm._StreamingEchoPath(16000, -12.0, 1e308, 400.0)
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(rm.run_rapid_multi_bargein_profile("bad", missing, missing, 10, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(
            rm.run_rapid_multi_bargein_profile("bad", missing, missing, 16000, 0.0, 0.0, 0.0, echo_db=10000.0)
        )

    src = (ROOT / "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py").read_text(encoding="utf-8")
    assert "elif isinstance(raw, (bytes, bytearray, memoryview)):" in src
    assert 'memoryview(raw).cast("B").tobytes()' in src
    assert "raw_bytes[: len(raw_bytes) & ~1]" in src
    assert "np.frombuffer(raw," not in src
    assert "clip1.is_file()" in src and "clip2.is_file()" in src
    assert ".exists()" not in src
    assert "max(0.0, (t1_interrupted_t - bargein1_inject_t) * 1000.0)" in src
    assert "max(0.0, (t3_first_audio_t - t3_stt_final_t) * 1000.0)" in src
def test_cycle630_wire_switch_name_rollback_and_recv_done_guards():
    hf = _load_mod(
        "probe_wire_switch_hf_630",
        "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py",
    )
    mu = _load_mod(
        "probe_mid_utterance_ws_630",
        "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py",
    )
    clip = np.zeros(1600, dtype=np.float32)

    with pytest.raises(ValueError, match="name"):
        asyncio.run(hf.run_case("   ", clip, None, [16000]))
    with pytest.raises(ValueError, match="name"):
        asyncio.run(mu.run_mid_utterance_case("", 16000, 8000, clip, None))

    class _FakeWs:
        def __init__(self):
            self.sent = []

        async def send(self, payload):
            self.sent.append(payload)

    async def _check_early_recv_done():
        ws = _FakeWs()
        q: asyncio.Queue[int] = asyncio.Queue()
        rd = asyncio.Event()
        rd.set()
        with pytest.raises(asyncio.TimeoutError, match="receiver exited"):
            await hf._switch_wire_sr(ws, 8000, q, None, recv_done=rd)
        assert len(ws.sent) == 1

    asyncio.run(_check_early_recv_done())

    hf_src = (ROOT / "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py").read_text(encoding="utf-8")
    mu_src = (ROOT / "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py").read_text(encoding="utf-8")
    assert "recv_done.set()" in hf_src
    assert "(websockets.ConnectionClosed, asyncio.TimeoutError)" in hf_src
    assert "recv_done.set()" in mu_src
    assert 'st["switch_sent_t"] = None' in mu_src
    assert 'st["wire_config_pending"] = False' in mu_src

def test_cycle631_rapid_and_acoustic_bargein_seed_name_and_recv_done_guards(tmp_path):
    rm = _load_mod(
        "probe_rapid_multi_bargein_631",
        "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py",
    )
    ab = _load_mod(
        "probe_acoustic_bargein_631",
        "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py",
    )
    clip_path = tmp_path / "clip.pcm"
    clip_path.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())
    clip_arr = np.zeros(1600, dtype=np.float32)

    with pytest.raises(ValueError, match="seed"):
        rm._build_reverb_rir(16000, 400.0, seed=True)
    with pytest.raises(ValueError, match="seed"):
        rm._build_reverb_rir(16000, 400.0, seed=-1)
    with pytest.raises(ValueError, match="seed"):
        rm._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=False)
    with pytest.raises(ValueError, match="seed"):
        rm._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=-4)
    with pytest.raises(ValueError, match="name"):
        asyncio.run(rm.run_rapid_multi_bargein_profile("", clip_path, clip_path, 16000, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="seed"):
        asyncio.run(rm.run_rapid_multi_bargein_profile("bad_seed", clip_path, clip_path, 16000, 0.0, 0.0, 0.0, seed=True))
    with pytest.raises(ValueError, match="seed"):
        asyncio.run(rm.run_rapid_multi_bargein_profile("bad_seed", clip_path, clip_path, 16000, 0.0, 0.0, 0.0, seed=-7))

    with pytest.raises(ValueError, match="name"):
        asyncio.run(ab.run_case("   ", clip_arr, None))

    rm_src = (ROOT / "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py").read_text(encoding="utf-8")
    ab_src = (ROOT / "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py").read_text(encoding="utf-8")
    assert rm_src.count("if recv_done.is_set():") >= 3
    assert "recv_done = asyncio.Event()" in ab_src
    assert "recv_done.set()" in ab_src
    assert "asyncio.FIRST_COMPLETED" in ab_src
