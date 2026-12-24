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
