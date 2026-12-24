"""Regression tests for hardened whisper-loop and local STT probes (cycle 539)."""

from __future__ import annotations

import asyncio
import importlib.util
import math
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
PROBES = ROOT / "scripts" / "voice" / "probes"


def _load(name: str):
    path = PROBES / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"_test_{name}", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_parse_runs_and_pcm16_loaders(tmp_path: Path):
    odd_clip = tmp_path / "odd.pcm"
    odd_clip.write_bytes(b"\x00\x01\x02\x03\xff")  # 5 bytes -> trimmed to 4
    empty_clip = tmp_path / "empty.pcm"
    empty_clip.write_bytes(b"\xff")  # 1 byte -> empty after trim

    for name in (
        "local_whisper_stt_probe",
        "whisper_loop_local_v2v_probe",
        "whisper_loop_pipeline_stt_probe",
        "whisper_prefix_stt_probe",
        "whisper_window_stt_probe",
    ):
        mod = _load(name)
        assert mod._parse_runs(None) == 5
        assert mod._parse_runs("3") == 3
        with pytest.raises(ValueError):
            mod._parse_runs("0")
        with pytest.raises(ValueError):
            mod._parse_runs("-2")
        with pytest.raises(ValueError):
            mod._parse_runs("abc")

        if hasattr(mod, "_load_pcm16"):
            raw = mod._load_pcm16(str(odd_clip))
            assert len(raw) == 4
            with pytest.raises(ValueError, match="empty"):
                mod._load_pcm16(str(empty_clip))
        else:
            audio = mod._load_pcm16_as_16k(str(odd_clip), src_sr=24000)
            assert audio.dtype == np.float32 and len(audio) >= 1
            with pytest.raises(ValueError, match="empty"):
                mod._load_pcm16_as_16k(str(empty_clip), src_sr=24000)
            with pytest.raises(ValueError, match="src_sr"):
                mod._load_pcm16_as_16k(str(odd_clip), src_sr=0)


def test_stats_filters_non_finite():
    for name in ("whisper_loop_local_v2v_probe", "whisper_prefix_stt_probe"):
        mod = _load(name)
        s = mod._stats([10.0, math.nan, math.inf, 30.0, None])
        assert s == {"n": 2, "p50_ms": 30.0, "max_ms": 30.0}
        assert mod._stats([math.nan, None]) == {"n": 0}


def test_spec_multipause_validation(tmp_path: Path):
    mod = _load("whisper_spec_multipause_probe")
    odd = tmp_path / "odd.pcm"
    odd.write_bytes(b"\x00\x01\x02\x03\x04")
    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")

    assert mod._validate_rate(16000) == 16000
    assert len(mod._load_pcm16(str(odd))) == 4
    with pytest.raises(ValueError, match="rate"):
        mod._validate_rate(0)
    with pytest.raises(ValueError, match="rate"):
        mod._validate_rate(True)
    with pytest.raises(FileNotFoundError):
        mod._load_pcm16(str(tmp_path / "missing.pcm"))
    with pytest.raises(ValueError, match="empty"):
        mod._load_pcm16(str(empty))
    with pytest.raises(ValueError, match="rate"):
        asyncio.run(mod.main(str(odd), 10))


def test_ws_hands_free_probe_validation_and_echo_path(tmp_path: Path):
    mod = _load("whisper_loop_ws_hands_free_probe")
    odd = tmp_path / "odd.pcm"
    # 0.2 s at 24 kHz = 4800 samples = 9600 bytes + 1 trailing odd byte
    odd.write_bytes(b"\x00\x01" * 4800 + b"\xff")

    sl = mod._load_slice_at_sr(odd, 16000, 0.0, 0.1)
    assert len(sl) > 0 and len(sl) % 2 == 0
    assert mod._silence(16000, 0.05) == bytes(1600)

    with pytest.raises(ValueError, match="target_sr"):
        mod._load_slice_at_sr(odd, 0, 0.0, 0.1)
    with pytest.raises(ValueError, match="end_secs"):
        mod._load_slice_at_sr(odd, 16000, 0.1, 0.1)
    with pytest.raises(ValueError, match="empty"):
        mod._load_slice_at_sr(odd, 16000, 1.0, 2.0)
    with pytest.raises(ValueError, match="secs"):
        mod._silence(16000, -0.1)

    with pytest.raises(ValueError, match="sr"):
        mod._StreamingEchoPath(0, -12.0, 40.0, 400.0)
    with pytest.raises(ValueError, match="echo_db"):
        mod._StreamingEchoPath(16000, math.nan, 40.0, 400.0)
    with pytest.raises(ValueError, match="delay_ms"):
        mod._StreamingEchoPath(16000, -12.0, -1.0, 400.0)

    ep = mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0)
    out = ep.process(np.zeros(0, dtype=np.float32))
    assert len(out) == 0 and out.dtype == np.float32
    with pytest.raises(ValueError, match="finite"):
        ep.process(np.array([math.nan], dtype=np.float32))

    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(mod.run_whisper_loop_hf_profile("p", odd, odd, 16000, 0.0, 0.0, 105.0))
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(mod.run_whisper_loop_hf_profile("p", odd, odd, -8000, 0.0, 0.0, 0.0))


def test_source_guards_in_whisper_probes():
    hf_src = (PROBES / "whisper_loop_ws_hands_free_probe.py").read_text(encoding="utf-8")
    assert "allow_nan=False" in hf_src
    assert "asyncio.gather(server_task, return_exceptions=True)" in hf_src
    assert "mkdir(parents=True, exist_ok=True)" in hf_src

    sp_src = (PROBES / "whisper_spec_multipause_probe.py").read_text(encoding="utf-8")
    assert "allow_nan=False" in sp_src
    assert "return_exceptions=True" in sp_src

    v2v_src = (PROBES / "whisper_loop_local_v2v_probe.py").read_text(encoding="utf-8")
    assert "finally:\n                feeder.close()" in v2v_src
