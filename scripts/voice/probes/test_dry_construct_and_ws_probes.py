"""Regression tests for scripts/voice/dry_construct_all.py and core pipecat_ws_* probes."""

from __future__ import annotations

import asyncio
import importlib.util
import math
import os
import types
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


def test_dry_construct_all_rejects_empty_and_unknown_modes():
    dca = _load_mod("test_dca_modes", "scripts/voice/dry_construct_all.py")
    with pytest.raises(ValueError, match="non-empty"):
        dca.run([])
    with pytest.raises(ValueError, match="unknown mode"):
        dca.run(["does_not_exist"])
    with pytest.raises(ValueError, match="unknown mode"):
        dca.run([123])  # type: ignore[list-item]


def test_dry_construct_all_dedupes_and_checks_contract(monkeypatch):
    dca = _load_mod("test_dca_contract", "scripts/voice/dry_construct_all.py")

    def _fake_load(mode, _path):
        if mode == "pipecat":
            return types.SimpleNamespace(dry_construct=lambda: {"ok": "false", "mode": "pipecat"})
        if mode == "xai_realtime":
            return types.SimpleNamespace(dry_construct=lambda: {"ok": True, "mode": "wrong_mode"})
        if mode == "whisper_loop":
            return types.SimpleNamespace(dry_construct=lambda: "not-a-dict")
        if mode == "whisper_loop_fast":
            return types.SimpleNamespace(
                dry_construct=lambda: {
                    "ok": True,
                    "mode": "whisper_loop",
                    "processor_types": None,
                    "stt_settings": "bad",
                }
            )
        raise AssertionError(f"unexpected mode {mode}")

    monkeypatch.setattr(dca, "_load", _fake_load)
    out = dca.run(["pipecat", "pipecat", "xai_realtime", "whisper_loop", "whisper_loop_fast"])
    assert out["ok"] is False
    assert list(out["modes"].keys()) == ["pipecat", "xai_realtime", "whisper_loop", "whisper_loop_fast"]
    assert out["modes"]["pipecat"]["ok"] is False
    assert out["modes"]["xai_realtime"]["ok"] is False
    assert out["modes"]["xai_realtime"]["expected_mode"] == "xai_realtime"
    assert out["modes"]["whisper_loop"]["ok"] is False
    assert "expected dict" in out["modes"]["whisper_loop"]["error"]
    assert out["modes"]["whisper_loop_fast"]["ok"] is False


def test_dry_construct_all_restores_env_on_exception(monkeypatch):
    dca = _load_mod("test_dca_env", "scripts/voice/dry_construct_all.py")
    monkeypatch.delenv("VS_WHISPER_STT", raising=False)
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "custom")

    def _boom(_mode, _path):
        assert os.environ["VS_WHISPER_STT"] == "faster"
        assert os.environ["VS_WHISPER_LOOP_PROFILE"] == "fast"
        raise RuntimeError("boom")

    monkeypatch.setattr(dca, "_load", _boom)
    out = dca.run(["whisper_loop_fast"])
    assert out["ok"] is False
    assert "RuntimeError: boom" in out["modes"]["whisper_loop_fast"]["error"]
    assert isinstance(out["modes"]["whisper_loop_fast"]["ms"], float)
    assert "VS_WHISPER_STT" not in os.environ
    assert os.environ["VS_WHISPER_LOOP_PROFILE"] == "custom"


def test_dry_construct_all_missing_module_file():
    dca = _load_mod("test_dca_missing", "scripts/voice/dry_construct_all.py")
    with pytest.raises(FileNotFoundError):
        dca._load("pipecat", ROOT / "server" / "does_not_exist.py")


def test_loopback_probe_clip_and_param_validation(tmp_path):
    mod = _load_mod("test_ws_loopback", "scripts/voice/probes/pipecat_ws_loopback_probe.py")

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_16k(empty)

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\x01")
    out = mod._load_clip_16k(odd, max_secs=0.02)
    assert len(out) > 0 and len(out) % 2 == 0

    for bad in (0, -1.0, math.nan, math.inf, True):
        with pytest.raises(ValueError):
            mod._load_clip_16k(odd, max_secs=bad)

    with pytest.raises(ValueError, match="pcm16"):
        asyncio.run(mod.run_one_ws_trial(b"\x00"))
    with pytest.raises(ValueError, match="bargein_after_ms"):
        asyncio.run(mod.run_one_ws_trial(b"\x00\x00", bargein_after_ms=-1.0))
    with pytest.raises(ValueError, match="sim_one_way_ms"):
        asyncio.run(mod.run_one_ws_trial(b"\x00\x00", sim_one_way_ms=math.nan))


def test_phone_probe_clip_and_param_validation(tmp_path):
    mod = _load_mod("test_ws_phone", "scripts/voice/probes/pipecat_ws_phone_probe.py")

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_at_sr(empty, target_sr=8000)

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\xff")
    out = mod._load_clip_at_sr(odd, target_sr=8000, max_secs=0.02, pad_silence_s=0.01)
    assert len(out) > 0 and len(out) % 2 == 0

    with pytest.raises(ValueError, match="target_sr"):
        mod._load_clip_at_sr(odd, target_sr=True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="loss_pct"):
        asyncio.run(mod.run_profile("bad", odd, 8000, 10.0, 2.0, 101.0, 150.0))
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(mod.run_profile("bad", odd, 0, 10.0, 2.0, 0.0, 150.0))


def test_acoustic_bargein_probe_clip_and_param_validation(tmp_path):
    mod = _load_mod("test_ws_acoustic", "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py")

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError, match="empty"):
        mod._load_clip_16k_f32(empty, max_secs=0.1)

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(np.zeros(480, dtype=np.int16).tobytes() + b"\x07")
    arr = mod._load_clip_16k_f32(odd, max_secs=0.02, pad_silence_s=0.01)
    assert arr.dtype == np.float32 and len(arr) > 0

    with pytest.raises(ValueError, match="clip1"):
        asyncio.run(mod.run_case("bad", np.array([math.nan], dtype=np.float32), None))
    with pytest.raises(ValueError, match="echo_delay_ms"):
        asyncio.run(mod.run_case("bad", np.zeros(160, dtype=np.float32), None, echo_delay_ms=-5.0))
    with pytest.raises(ValueError, match="echo_db"):
        asyncio.run(mod.run_case("bad", np.zeros(160, dtype=np.float32), None, echo_db=math.inf))


def test_dry_construct_all_non_json_result_fails_mode(monkeypatch):
    import json

    dca = _load_mod("test_dca_nonjson", "scripts/voice/dry_construct_all.py")
    results = {
        "pipecat": {"ok": True, "mode": "pipecat", "stt_settings": {"x": math.nan}},
        "whisper_loop": {"ok": True, "mode": "whisper_loop", "stt_settings": {"x": math.inf}},
        "xai_realtime": {"ok": True, "mode": "xai_realtime", "stt_settings": object()},
    }

    def _fake_load(mode, _path):
        return types.SimpleNamespace(dry_construct=lambda: dict(results[mode]))

    monkeypatch.setattr(dca, "_load", _fake_load)
    out = dca.run(["pipecat", "whisper_loop", "xai_realtime"])
    assert out["ok"] is False
    for m in results:
        assert out["modes"][m]["ok"] is False
        assert "not strict-JSON serializable" in out["modes"][m]["error"]
        assert isinstance(out["modes"][m]["ms"], float)
    json.dumps(out, allow_nan=False)

    monkeypatch.setattr(
        dca, "_load", lambda m, p: types.SimpleNamespace(dry_construct=lambda: {"ok": True, "mode": "pipecat"})
    )
    assert dca.run(["pipecat"])["ok"] is True


def test_cycle560_dry_construct_all_rejects_str_bytes_non_iterable_and_bad_path():
    dca = _load_mod("test_dca_cycle560", "scripts/voice/dry_construct_all.py")
    for bad in ("pipecat", b"pipecat", None, 123, True):
        with pytest.raises(ValueError, match="modes must be"):
            dca.run(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="Path or str"):
        dca._load("pipecat", 123)  # type: ignore[arg-type]


def test_cycle564_loopback_and_phone_probe_overflow_memoryview_and_clock_guards(tmp_path):
    lb = _load_mod("test_ws_loopback_564", "scripts/voice/probes/pipecat_ws_loopback_probe.py")
    ph = _load_mod("test_ws_phone_564", "scripts/voice/probes/pipecat_ws_phone_probe.py")

    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(480, dtype=np.int16).tobytes())

    # Huge ints and overflowing sample counts raise ValueError instead of OverflowError
    with pytest.raises(ValueError, match="finite"):
        lb._validate_finite("max_secs", 10**400)
    with pytest.raises(ValueError, match="overflows"):
        lb._load_clip_16k(clip, max_secs=1e308)

    with pytest.raises(ValueError, match="finite"):
        ph._validate_finite("one_way_ms", 10**400)
    with pytest.raises(ValueError, match="overflows"):
        ph._load_clip_at_sr(clip, 16000, max_secs=1e308)
    with pytest.raises(ValueError, match="overflows"):
        ph._load_clip_at_sr(clip, 16000, max_secs=0.01, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(ph.run_profile("bad", clip, 10, 0.0, 0.0, 0.0, None))
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(ph.run_profile("bad", clip, 10**400, 0.0, 0.0, 0.0, None))

    # Odd-length memoryview rejected cleanly in loopback
    with pytest.raises(ValueError, match="pcm16"):
        asyncio.run(lb.run_one_ws_trial(memoryview(b"abc")))  # type: ignore[arg-type]

    # Source guardrails for memoryview, is_file(), and clock-delta clamping
    lb_src = (ROOT / "scripts/voice/probes/pipecat_ws_loopback_probe.py").read_text(encoding="utf-8")
    ph_src = (ROOT / "scripts/voice/probes/pipecat_ws_phone_probe.py").read_text(encoding="utf-8")
    assert "(bytes, bytearray, memoryview)" in lb_src
    assert "(bytes, bytearray, memoryview)" in ph_src
    assert "clip.is_file()" in lb_src
    assert "clip.is_file()" in ph_src
    assert "max(0.0, (first_audio_t - t_stt_final[0]) * 1000.0)" in lb_src
    assert "max(0.0, (first_audio_t - stt_final_t) * 1000.0)" in ph_src
