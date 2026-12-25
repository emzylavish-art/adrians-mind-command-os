"""Unit tests for pipecat_ws_reconnect_probe, pipecat_ws_mode_switch_probe,
and pipecat_ws_bargein_to_resumption_probe validation, echo-path edge cases, and teardown guards.
"""

from __future__ import annotations

import asyncio
import importlib.util
import math
import random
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


def test_reconnect_probe_validation_and_echo_path():
    mod = _load_mod("test_ws_reconnect", "scripts/voice/probes/pipecat_ws_reconnect_probe.py")

    with pytest.raises(ValueError, match="sr"):
        mod._StreamingEchoPath(0, -12.0, 40.0, 400.0, seed=1)
    with pytest.raises(ValueError, match="sr"):
        mod._StreamingEchoPath(True, -12.0, 40.0, 400.0, seed=1)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="echo_db"):
        mod._StreamingEchoPath(16000, math.nan, 40.0, 400.0, seed=1)
    with pytest.raises(ValueError, match="delay_ms"):
        mod._StreamingEchoPath(16000, -12.0, -1.0, 400.0, seed=1)
    with pytest.raises(ValueError, match="rt60_ms"):
        mod._StreamingEchoPath(16000, -12.0, 40.0, -5.0, seed=1)

    ep = mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=1)
    empty_out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(empty_out) == 0 and empty_out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([0.0, math.inf], dtype=np.float32))

    with pytest.raises(ValueError, match="loss_pct"):
        mod._PacedSender(None, 10.0, 2.0, 101.0, random.Random(1), lambda b: b)
    with pytest.raises(ValueError, match="one_way_ms"):
        mod._PacedSender(None, -1.0, 2.0, 0.0, random.Random(1), lambda b: b)

    valid_pcm = np.zeros(320, dtype=np.int16).tobytes()
    with pytest.raises(ValueError, match="disconnect_phase"):
        asyncio.run(
            mod._run_profile(
                name="bad",
                disconnect_phase="invalid",
                clip1_24k=valid_pcm,
                clip2_24k=valid_pcm,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
                seed=1,
            )
        )
    with pytest.raises(ValueError, match="clip1_24k"):
        asyncio.run(
            mod._run_profile(
                name="bad",
                disconnect_phase="mid_tts",
                clip1_24k=b"\x00",
                clip2_24k=valid_pcm,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
                seed=1,
            )
        )


def test_mode_switch_probe_helpers_echo_and_validation(tmp_path):
    mod = _load_mod("test_ws_mode_switch", "scripts/voice/probes/pipecat_ws_mode_switch_probe.py")

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(4800, dtype=np.int16).tobytes() + b"\x01")
    sliced = mod._load_slice_at_sr(odd, 16000, 0.0, 0.1)
    assert len(sliced) > 0 and len(sliced) % 2 == 0

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_slice_at_sr(empty, 16000, 0.0, 0.1)
    with pytest.raises(ValueError, match="end_secs"):
        mod._load_slice_at_sr(odd, 16000, 0.1, 0.1)
    with pytest.raises(ValueError, match="target_sr"):
        mod._load_slice_at_sr(odd, 0, 0.0, 0.1)
    with pytest.raises(ValueError, match="secs"):
        mod._silence(16000, -0.5)

    # Empty chunk must return empty array (previously triggered reversed valid convolution)
    ep = mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=195)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.nan], dtype=np.float32))

    with pytest.raises(ValueError, match="switch_trigger"):
        asyncio.run(
            mod.run_mode_switch_profile("bad", odd, odd, 16000, 0.0, 0.0, 0.0, switch_trigger="unknown")
        )
    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(
            mod.run_mode_switch_profile("bad", odd, odd, 16000, 0.0, 0.0, -1.0)
        )


def test_bargein_to_resumption_probe_helpers_echo_and_validation(tmp_path):
    mod = _load_mod(
        "test_ws_bargein_resumption",
        "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(4800, dtype=np.int16).tobytes() + b"\x05")
    sliced = mod._load_slice_at_sr(odd, 8000, 0.0, 0.1)
    assert len(sliced) > 0 and len(sliced) % 2 == 0

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_slice_at_sr(empty, 8000, 0.0, 0.1)
    with pytest.raises(ValueError, match="start_secs"):
        mod._load_slice_at_sr(odd, 8000, -0.1, 0.1)
    with pytest.raises(ValueError, match="rt60_ms"):
        mod._build_reverb_rir(16000, -10.0)
    with pytest.raises(ValueError, match="sr"):
        mod._build_reverb_rir(False, 100.0)  # type: ignore[arg-type]

    ep = mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=77)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.nan], dtype=np.float32))

    with pytest.raises(ValueError, match="pause_ms"):
        asyncio.run(
            mod.run_bargein_to_resumption_profile(
                "bad", odd, odd, 16000, 0.0, 0.0, 0.0, pause_ms=-5.0
            )
        )
    with pytest.raises(ValueError, match="bargein_after_ms"):
        asyncio.run(
            mod.run_bargein_to_resumption_profile(
                "bad", odd, odd, 16000, 0.0, 0.0, 0.0, bargein_after_ms=math.inf
            )
        )


def test_ws_probes_source_guardrails():
    for rel in (
        "scripts/voice/probes/pipecat_ws_reconnect_probe.py",
        "scripts/voice/probes/pipecat_ws_mode_switch_probe.py",
        "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "allow_nan=False" in src, f"missing allow_nan=False in {rel}"
        assert "out_path.parent.mkdir(parents=True, exist_ok=True)" in src, f"missing mkdir in {rel}"
        assert "await asyncio.gather(server_task, return_exceptions=True)" in src, (
            f"missing awaited server_task cancel in {rel}"
        )


def test_cycle564_reconnect_and_mode_switch_overflow_memoryview_and_clock_guards(tmp_path):
    rc = _load_mod("test_ws_reconnect_564", "scripts/voice/probes/pipecat_ws_reconnect_probe.py")
    ms = _load_mod("test_ws_mode_switch_564", "scripts/voice/probes/pipecat_ws_mode_switch_probe.py")

    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())

    # Huge ints and echo-path overflows raise ValueError instead of OverflowError
    with pytest.raises(ValueError, match="finite"):
        rc._validate_finite("delay_ms", 10**400)
    with pytest.raises(ValueError, match="overflow"):
        rc._StreamingEchoPath(16000, 10000.0, 40.0, 400.0, seed=1)
    with pytest.raises(ValueError, match="overflow"):
        rc._StreamingEchoPath(16000, -12.0, 1e308, 400.0, seed=1)
    with pytest.raises(ValueError, match="clip1_24k"):
        asyncio.run(
            rc._run_profile(
                name="bad",
                disconnect_phase="mid_tts",
                clip1_24k=memoryview(b"abc"),  # type: ignore[arg-type]
                clip2_24k=b"abcd",
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
                seed=1,
            )
        )

    with pytest.raises(ValueError, match="finite"):
        ms._validate_finite("rt60_ms", 10**400)
    with pytest.raises(ValueError, match="overflow"):
        ms._load_slice_at_sr(clip, 16000, 0.0, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        ms._silence(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        ms._StreamingEchoPath(16000, 10000.0, 40.0, 400.0, seed=1)
    with pytest.raises(ValueError, match="overflow"):
        ms._StreamingEchoPath(16000, -12.0, 1e308, 400.0, seed=1)
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(ms.run_mode_switch_profile("bad", clip, clip, 10, 0.0, 0.0, 0.0))

    # Source guardrails for memoryview, is_file(), and clock-delta clamping
    rc_src = (ROOT / "scripts/voice/probes/pipecat_ws_reconnect_probe.py").read_text(encoding="utf-8")
    ms_src = (ROOT / "scripts/voice/probes/pipecat_ws_mode_switch_probe.py").read_text(encoding="utf-8")
    assert "(bytes, bytearray, memoryview)" in rc_src
    assert "(bytes, bytearray, memoryview)" in ms_src
    assert "clip1.is_file()" in rc_src
    assert "clip1.is_file()" in ms_src
    assert "max(0.0, (c2_connected_t - c1_disconnect_t) * 1000.0)" in rc_src
    assert "max(0.0, (t1_first_audio_t - t1_stt_final_t) * 1000.0)" in ms_src


def test_cycle565_bargein_to_resumption_overflow_memoryview_and_clock_guards(tmp_path):
    br = _load_mod(
        "test_ws_bargein_to_resumption_565",
        "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())

    with pytest.raises(ValueError, match="finite"):
        br._validate_finite("rt60_ms", 10**400)
    with pytest.raises(ValueError, match="overflow"):
        br._load_slice_at_sr(clip, 16000, 0.0, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        br._silence(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        br._build_reverb_rir(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        br._StreamingEchoPath(16000, 10000.0, 40.0, 400.0, seed=1)
    with pytest.raises(ValueError, match="overflow"):
        br._StreamingEchoPath(16000, -12.0, 1e308, 400.0, seed=1)
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(br.run_bargein_to_resumption_profile("bad", clip, clip, 10, 0.0, 0.0, 0.0))

    src = (ROOT / "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py").read_text(encoding="utf-8")
    assert "(bytes, bytearray, memoryview)" in src
    assert "clip1.is_file()" in src
    assert "max(0.0, (t1_first_audio_t - t1_stt_final_t) * 1000.0)" in src
    assert "max(0.0, (t1_interrupted_t - bargein_inject_t) * 1000.0)" in src
    assert "max(0.0, (t3_first_audio_t - t3_stt_final_t) * 1000.0)" in src
def test_cycle630_reconnect_and_mode_switch_seed_name_and_disconnect_guards(tmp_path):
    rc = _load_mod(
        "test_ws_reconnect_630",
        "scripts/voice/probes/pipecat_ws_reconnect_probe.py",
    )
    ms = _load_mod(
        "test_ws_mode_switch_630",
        "scripts/voice/probes/pipecat_ws_mode_switch_probe.py",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())
    pcm = np.zeros(480, dtype=np.int16).tobytes()

    with pytest.raises(ValueError, match="seed"):
        rc._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=True)
    with pytest.raises(ValueError, match="seed"):
        rc._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=-1)
    with pytest.raises(ValueError, match="name"):
        asyncio.run(
            rc._run_profile(
                name="   ",
                disconnect_phase="mid_tts",
                clip1_24k=pcm,
                clip2_24k=pcm,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
                seed=1,
            )
        )
    with pytest.raises(ValueError, match="seed"):
        asyncio.run(
            rc._run_profile(
                name="bad_seed",
                disconnect_phase="mid_tts",
                clip1_24k=pcm,
                clip2_24k=pcm,
                wire_sr=16000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=400.0,
                seed=False,
            )
        )

    with pytest.raises(ValueError, match="seed"):
        ms._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=True)
    with pytest.raises(ValueError, match="seed"):
        ms._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=-5)
    with pytest.raises(ValueError, match="name"):
        asyncio.run(ms.run_mode_switch_profile("", clip, clip, 16000, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="seed"):
        asyncio.run(ms.run_mode_switch_profile("bad_seed", clip, clip, 16000, 0.0, 0.0, 0.0, seed=True))

    rc_src = (ROOT / "scripts/voice/probes/pipecat_ws_reconnect_probe.py").read_text(encoding="utf-8")
    ms_src = (ROOT / "scripts/voice/probes/pipecat_ws_mode_switch_probe.py").read_text(encoding="utf-8")
    assert "c2_recv_done.is_set()" in rc_src
    assert "c1_trigger_disconnect.set()" in rc_src
    assert "switch1_sent_t = None" in ms_src
    assert "switch2_sent_t = None" in ms_src
    assert "(websockets.exceptions.ConnectionClosed, asyncio.TimeoutError)" in ms_src

def test_cycle631_resumption_probes_seed_name_and_recv_done_guards(tmp_path):
    br = _load_mod(
        "test_ws_bargein_resumption_631",
        "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py",
    )
    pt = _load_mod(
        "test_ws_pre_tts_resumption_631",
        "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())

    for mod, fn_name in (
        (br, "run_bargein_to_resumption_profile"),
        (pt, "run_pre_tts_resumption_profile"),
    ):
        with pytest.raises(ValueError, match="seed"):
            mod._build_reverb_rir(16000, 400.0, seed=True)
        with pytest.raises(ValueError, match="seed"):
            mod._build_reverb_rir(16000, 400.0, seed=-1)
        with pytest.raises(ValueError, match="seed"):
            mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=False)
        with pytest.raises(ValueError, match="seed"):
            mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=-3)
        fn = getattr(mod, fn_name)
        with pytest.raises(ValueError, match="name"):
            asyncio.run(fn("   ", clip, clip, 16000, 0.0, 0.0, 0.0))
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(fn("bad_seed", clip, clip, 16000, 0.0, 0.0, 0.0, seed=True))
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(fn("bad_seed", clip, clip, 16000, 0.0, 0.0, 0.0, seed=-2))

    br_src = (ROOT / "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py").read_text(encoding="utf-8")
    pt_src = (ROOT / "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py").read_text(encoding="utf-8")
    assert br_src.count("if recv_done.is_set():") >= 3
    assert "if recv_done.is_set():" in pt_src
