"""Unit tests for remaining pipecat_ws barge-in & resumption probes (cycle 538)."""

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


def test_hybrid_bargein_probe_validation_and_echo_path(tmp_path: Path):
    mod = _load(
        "scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py",
        "probe_hybrid_bargein_test",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(2400, dtype=np.int16).tobytes() + b"\x00")
    sl = mod._load_slice_at_sr(odd, 16000, 0.0, 0.05)
    assert len(sl) > 0 and len(sl) % 2 == 0

    with pytest.raises(ValueError, match="target_sr"):
        mod._load_slice_at_sr(odd, 0, 0.0, 0.05)
    with pytest.raises(ValueError, match="end_secs"):
        mod._load_slice_at_sr(odd, 16000, 0.05, 0.05)
    with pytest.raises(ValueError, match="empty"):
        mod._load_slice_at_sr(odd, 16000, 5.0, 6.0)
    with pytest.raises(ValueError, match="secs"):
        mod._silence(16000, -0.1)

    ep = mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=193)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.nan], dtype=np.float32))
    with pytest.raises(ValueError, match="rt60_ms"):
        mod._StreamingEchoPath(16000, -12.0, 40.0, -5.0)

    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(mod.run_hybrid_bargein_profile("p", odd, odd, 16000, 20.0, 5.0, 101.0))
    with pytest.raises(ValueError, match="overlap_delay_ms"):
        asyncio.run(mod.run_hybrid_bargein_profile("p", odd, odd, 16000, 20.0, 5.0, 0.0, overlap_delay_ms=-1.0))


def test_multiturn_bargein_probe_validation(tmp_path: Path):
    mod = _load(
        "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py",
        "probe_multiturn_bargein_test",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\x00")
    pcm = mod._load_clip_at_sr(odd, 8000, max_secs=1.0, pad_silence_s=0.05)
    assert len(pcm) > 0 and len(pcm) % 2 == 0

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_at_sr(empty, 8000, max_secs=1.0)
    with pytest.raises(ValueError, match="max_secs"):
        mod._load_clip_at_sr(odd, 8000, max_secs=0.0)
    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(mod.run_multiturn_profile("p", odd, odd, 8000, 20.0, 5.0, -1.0))
    with pytest.raises(ValueError, match="turn2_delay_after_bargein_ms"):
        asyncio.run(mod.run_multiturn_profile("p", odd, odd, 8000, 20.0, 5.0, 0.0, turn2_delay_after_bargein_ms=-5.0))


def test_pre_tts_resumption_probe_validation_and_echo_path(tmp_path: Path):
    mod = _load(
        "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py",
        "probe_pre_tts_resumption_test",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(2400, dtype=np.int16).tobytes() + b"\x00")
    sl = mod._load_slice_at_sr(odd, 8000, 0.0, 0.05)
    assert len(sl) > 0 and len(sl) % 2 == 0

    with pytest.raises(ValueError, match="rt60_ms"):
        mod._build_reverb_rir(8000, -10.0)
    with pytest.raises(ValueError, match="sr"):
        mod._build_reverb_rir(True, 100.0)  # type: ignore[arg-type]

    ep = mod._StreamingEchoPath(8000, -12.0, 40.0, 400.0, seed=77)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.inf], dtype=np.float32))

    with pytest.raises(ValueError, match="pause_ms"):
        asyncio.run(mod.run_pre_tts_resumption_profile("p", odd, odd, 8000, 20.0, 5.0, 0.0, pause_ms=-1.0))
    with pytest.raises(ValueError, match="echo_db"):
        asyncio.run(mod.run_pre_tts_resumption_profile("p", odd, odd, 8000, 20.0, 5.0, 0.0, echo_db=math.nan))


def test_reverb_phone_and_multiturn_3g_probes_validation(tmp_path: Path):
    mod_rp = _load(
        "scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py",
        "probe_reverb_phone_test",
    )
    mod_3g = _load(
        "scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py",
        "probe_multiturn_3g_test",
    )

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\x00")
    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")

    for mod in (mod_rp, mod_3g):
        clip = mod._load_clip_f32(odd, 8000, max_secs=1.0, pad_silence_s=0.05)
        assert clip.dtype == np.float32 and len(clip) > 0
        with pytest.raises(ValueError, match="empty"):
            mod._load_clip_f32(empty, 8000, max_secs=1.0)
        with pytest.raises(ValueError, match="rt60_ms"):
            mod.build_reverb_rir(8000, -1.0)
        ep = mod.StreamingEchoPath(8000, -12.0, 40.0, 400.0, seed=77)
        out = ep.process(np.zeros(0, dtype=np.float32))
        assert len(out) == 0 and out.dtype == np.float32
        with pytest.raises(ValueError, match="finite"):
            ep.process(np.array([math.nan], dtype=np.float32))

    clip = mod_rp._load_clip_f32(odd, 8000, max_secs=1.0, pad_silence_s=0.05)
    with pytest.raises(ValueError, match="clip1"):
        asyncio.run(mod_rp.run_case("p", "n", 8000, np.zeros(0, dtype=np.float32), None))
    with pytest.raises(ValueError, match="bargein_after_ms"):
        asyncio.run(mod_rp.run_case("p", "n", 8000, clip, clip, bargein_after_ms=-1.0))

    with pytest.raises(ValueError, match="chunk_samples"):
        mod_3g._leading_silence_ms(clip, 8000, 0)
    with pytest.raises(ValueError, match="finite"):
        mod_3g._leading_silence_ms(np.array([math.inf], dtype=np.float32), 8000, 160)
    with pytest.raises(ValueError, match="clip3"):
        asyncio.run(mod_3g.run_multiturn_case("p", 8000, clip, clip, np.zeros(0, dtype=np.float32)))
    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(mod_3g.run_3g_case("p", "n", 8000, clip, None, loss_pct=120.0))


def test_teardown_and_json_nan_guards_in_remaining_probes():
    for rel in (
        "scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py",
        "scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "allow_nan=False" in src, f"missing allow_nan=False in {rel}"
        assert "mkdir(parents=True, exist_ok=True)" in src, f"missing mkdir in {rel}"
        assert "asyncio.gather(server_task, return_exceptions=True)" in src, f"missing server_task cleanup in {rel}"
