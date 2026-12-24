from __future__ import annotations

import importlib.util
import json
import math
import pickle
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
PROBES = ROOT / "scripts" / "voice" / "probes"

ECHO_MODULES = (
    "echo_doubletalk_reverb_probe",
    "echo_dump_corr_gate_sweep",
    "echo_dump_erle_sweep",
    "echo_fdaf_gate_probe",
    "echo_level_gate_probe",
    "echo_reverb_aware_gate_probe",
)


def _load(name: str):
    path = PROBES / f"{name}.py"
    spec = importlib.util.spec_from_file_location(f"_test_{name}", path)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write_synthetic_dump(path: Path, n_frames: int = 80, frame_size: int = 320) -> Path:
    rng = np.random.default_rng(123)
    frames = []
    ref_hist = [np.zeros(frame_size, dtype=np.float64) for _ in range(3)]
    for i in range(n_frames):
        ref = rng.normal(0.0, 2000.0, frame_size) if i < n_frames - 10 else np.zeros(frame_size)
        delayed_ref = ref_hist.pop(0)
        ref_hist.append(ref)
        user = rng.normal(0.0, 3000.0, frame_size) if (35 <= i < 55) else np.zeros(frame_size)
        mic = user + 0.2512 * delayed_ref
        frames.append((mic.astype(np.float32), ref.astype(np.float32), float(i) * 0.02, float(i) * 0.02))
    with path.open("wb") as fh:
        pickle.dump(frames, fh)
    return path


def test_echo_probes_are_import_safe_and_validate_dumps(tmp_path: Path):
    missing = tmp_path / "does_not_exist.pkl"
    empty = tmp_path / "empty.pkl"
    with empty.open("wb") as fh:
        pickle.dump([], fh)
    bad_nan = tmp_path / "nan.pkl"
    with bad_nan.open("wb") as fh:
        pickle.dump([(np.full(320, np.nan), np.zeros(320))], fh)

    for name in ECHO_MODULES:
        mod = _load(name)
        with pytest.raises(FileNotFoundError):
            mod._load_dump(missing)
        with pytest.raises(ValueError):
            mod._load_dump(empty)
        with pytest.raises(ValueError):
            mod._load_dump(bad_nan)


def test_ir_and_frame_energy_edge_cases():
    for name in (
        "echo_doubletalk_reverb_probe",
        "echo_fdaf_gate_probe",
        "echo_level_gate_probe",
        "echo_reverb_aware_gate_probe",
    ):
        mod = _load(name)
        assert np.allclose(mod.ir(0.0), [1.0])
        assert np.allclose(mod.ir(-0.5), [1.0])
        tiny = mod.ir(1e-5)  # previously crashed with IndexError on n == 0
        assert tiny.size >= 2 and np.all(np.isfinite(tiny))
        with pytest.raises(ValueError):
            mod.ir(float("nan"))
        with pytest.raises(ValueError):
            mod.ir(float("inf"))
        assert mod.fe(np.zeros(100)).size == 0
        with pytest.raises(ValueError):
            mod.fe(np.zeros(320), frame_size=0)


def test_echo_gate_parameter_validation_and_finite_guards():
    m = np.zeros(3200, dtype=np.float64)
    r = np.zeros(3200, dtype=np.float64)
    bad = np.array([math.nan] + [0.0] * 3199, dtype=np.float64)

    dt_mod = _load("echo_doubletalk_reverb_probe")
    assert dt_mod.gate_frames(m, r, 0.7).shape == (10,)
    with pytest.raises(ValueError):
        dt_mod.gate_frames(bad, r, 0.7)
    with pytest.raises(ValueError):
        dt_mod.gate_frames(m, r, float("nan"))

    fdaf_mod = _load("echo_fdaf_gate_probe")
    res = fdaf_mod.fdaf_gate(m, r, (0.6, 0.8), tail_ms=200, warm=2)
    assert set(res.keys()) == {0.6, 0.8} and res[0.6].shape == (10,)
    with pytest.raises(ValueError):
        fdaf_mod.fdaf_gate(m, r, (0.6,), tail_ms=0)
    with pytest.raises(ValueError):
        fdaf_mod.fdaf_gate(m, r, (0.6,), tail_ms=200, mu=0.0)

    lvl_mod = _load("echo_level_gate_probe")
    assert lvl_mod.level_gate(m, r, K=4.0, tau_ms=200.0).shape == (10,)
    with pytest.raises(ValueError):
        lvl_mod.level_gate(m, r, K=0.0, tau_ms=200.0)
    with pytest.raises(ValueError):
        lvl_mod.level_gate(m, r, K=4.0, tau_ms=0.0)

    rev_mod = _load("echo_reverb_aware_gate_probe")
    assert rev_mod._parse_train_s(None) == 4.0
    assert rev_mod._parse_train_s("2.5") == 2.5
    with pytest.raises(ValueError):
        rev_mod._parse_train_s("0")
    with pytest.raises(ValueError):
        rev_mod._parse_train_s("nan")
    h = rev_mod.wiener(m, r, end=len(m), nfft=512, hop=256, taps=128)
    assert h.shape == (128,) and np.all(np.isfinite(h))
    with pytest.raises(ValueError):
        rev_mod.wiener(m, r, end=len(m), nfft=256, hop=128, taps=512)


def test_dump_sweeps_handle_empty_and_synthetic_frames(tmp_path: Path):
    dump_path = _write_synthetic_dump(tmp_path / "ecdbg.pkl", n_frames=40)

    corr_mod = _load("echo_dump_corr_gate_sweep")
    frames, mic, ref = corr_mod._load_dump(dump_path)
    out = corr_mod.run(0.7, frames, mic, ref)
    assert "echo-only n=" in out and "user-dom n=" in out
    # Silence-only frames -> zero echo-only frames, must report n/a instead of nan
    silent = [(np.zeros(320), np.zeros(320)) for _ in range(5)]
    silent_out = corr_mod.run(0.7, silent, np.zeros(1600), np.zeros(1600))
    assert "echo-only n=0 suppressed n/a" in silent_out

    erle_mod = _load("echo_dump_erle_sweep")

    class _PassThroughGuard:
        def process(self, m, r):
            return np.asarray(m, dtype=np.float64) * 0.5

    erle_frames = erle_mod._load_dump(dump_path)
    assert "echo median" in erle_mod.run(_PassThroughGuard(), erle_frames)
    assert "echo n=0 (n/a)" in erle_mod.run(_PassThroughGuard(), silent)


def test_echo_doubletalk_probe_writes_strict_json_without_nan(tmp_path: Path):
    dump_path = _write_synthetic_dump(tmp_path / "ecdbg.pkl", n_frames=60)
    out_file = tmp_path / "nested" / "out.json"
    mod = _load("echo_doubletalk_reverb_probe")
    result = mod.run_probe(dump_path=dump_path, out_path=out_file)
    assert out_file.is_file()
    loaded = json.loads(out_file.read_text(encoding="utf-8"))
    assert loaded["frames"] == 60
    assert len(loaded["rows"]) == len(result["rows"]) == 16
