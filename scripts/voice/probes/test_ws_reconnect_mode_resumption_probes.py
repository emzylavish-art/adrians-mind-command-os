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
