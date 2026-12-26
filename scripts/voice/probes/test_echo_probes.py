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


def test_cycle553_echo_probes_bool_int_overflow_and_sweep_guards():
    m = np.zeros(3200, dtype=np.float64)
    r = np.zeros(3200, dtype=np.float64)

    # 1. Bool and non-int rejections across all 4 gate probes
    dt_mod = _load("echo_doubletalk_reverb_probe")
    assert dt_mod._resolve_dump_path("   ") == dt_mod.DEFAULT_DUMP
    with pytest.raises(ValueError):
        dt_mod.gate_frames(m, r, True)
    with pytest.raises(ValueError):
        dt_mod.gate_frames(m, r, 0.7, L=1.5)
    with pytest.raises(ValueError):
        dt_mod.fe(m, frame_size=True)

    fdaf_mod = _load("echo_fdaf_gate_probe")
    with pytest.raises(ValueError):
        fdaf_mod.fdaf_gate(m, r, "0.6", tail_ms=200)
    with pytest.raises(ValueError):
        fdaf_mod.fdaf_gate(m, r, (True,), tail_ms=200)
    with pytest.raises(ValueError):
        fdaf_mod.fdaf_gate(m, r, (0.6,), tail_ms=True)
    with pytest.raises(ValueError):
        fdaf_mod.fdaf_gate(m, r, (0.6,), tail_ms=200, warm=False)

    lvl_mod = _load("echo_level_gate_probe")
    with pytest.raises(ValueError):
        lvl_mod.level_gate(m, r, K=True, tau_ms=200.0)
    with pytest.raises(ValueError):
        lvl_mod.level_gate(m, r, K=4.0, tau_ms=200.0, lag_fr=1.5)
    with pytest.raises(ValueError):
        lvl_mod.corr_gate(m, r, th=True)

    rev_mod = _load("echo_reverb_aware_gate_probe")
    with pytest.raises(ValueError):
        rev_mod._parse_train_s(True)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        rev_mod.wiener(m, r, end=-1, nfft=512, hop=256, taps=128)
    with pytest.raises(ValueError):
        rev_mod.wiener(m, r, end=len(m), nfft=512.5, hop=256, taps=128)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        rev_mod.gate(m, r, r, th=0.7, start=True)

    # 2. Overflow-safe correlation on large finite float64 signals (no NaN / overflow)
    huge_a = np.full(320, 1e200, dtype=np.float64)
    huge_b = np.full(320, 1e200, dtype=np.float64)
    for mod in (dt_mod, fdaf_mod, lvl_mod, rev_mod):
        c = mod._safe_corr(huge_a, huge_b)
        assert math.isfinite(c) and abs(c - 1.0) < 1e-9

    # 3. Direct-call validation & overflow-safe ERLE in dump sweep probes
    corr_mod = _load("echo_dump_corr_gate_sweep")
    assert corr_mod._resolve_dump_path("") == corr_mod.DEFAULT_DUMP
    silent = [(np.zeros(320), np.zeros(320)) for _ in range(5)]
    with pytest.raises(ValueError):
        corr_mod.run(True, silent, np.zeros(1600), np.zeros(1600))
    with pytest.raises(ValueError):
        corr_mod.run(0.7, silent, np.zeros(320), np.zeros(1600))  # mic too short
    with pytest.raises(ValueError):
        corr_mod.run(0.7, silent, np.full(1600, math.nan), np.zeros(1600))
    assert math.isfinite(corr_mod._safe_erle_db(huge_a, huge_a * 0.1))

    erle_mod = _load("echo_dump_erle_sweep")
    assert erle_mod._resolve_dump_path("  ") == erle_mod.DEFAULT_DUMP
    with pytest.raises(ValueError):
        erle_mod.run(object(), silent)  # missing callable .process
    class _PassThroughGuard:
        def process(self, m_in, r_in):
            return np.asarray(m_in, dtype=np.float64) * 0.5
    with pytest.raises(ValueError):
        erle_mod.run(_PassThroughGuard(), [(np.full(320, math.nan), np.zeros(320))])
    huge_frames = [(np.full(320, 1e200), np.full(320, 1e200)) for _ in range(5)]
    huge_out = erle_mod.run(_PassThroughGuard(), huge_frames)
    assert "nan" not in huge_out.lower() and "inf" not in huge_out.lower()


def test_cycle567_echo_probes_overflow_memoryview_and_clock_clamp(monkeypatch):
    import numpy as _np

    for mod_name in (
        "echo_doubletalk_reverb_probe",
        "echo_fdaf_gate_probe",
        "echo_level_gate_probe",
        "echo_reverb_aware_gate_probe",
    ):
        mod = _load(mod_name)
        with pytest.raises(ValueError):
            mod.ir(1e308)

    corr_mod = _load("echo_dump_corr_gate_sweep")
    m = _np.zeros(320, dtype=_np.float64)
    r = _np.zeros(320, dtype=_np.float64)
    with pytest.raises(ValueError):
        corr_mod.run(0.7, [(m, r, 0.0, 0.0)], m, r, maxlag_ms=1e308)
    with pytest.raises(ValueError):
        corr_mod.run(0.7, [(m, r, 0.0, 0.0)], m, r, hist_ms=1e308)

    fdaf_mod = _load("echo_fdaf_gate_probe")
    with pytest.raises(ValueError):
        fdaf_mod.fdaf_gate(m, r, memoryview(b"abc"), tail_ms=200)

    rev_mod = _load("echo_reverb_aware_gate_probe")
    with pytest.raises(ValueError):
        rev_mod.run_probe(dump_path="/nonexistent", train_s=1e308, out_path=None)

    ticks = iter([100.0, 95.0, 90.0, 85.0, 80.0, 75.0])
    monkeypatch.setattr(corr_mod.time, "monotonic", lambda: next(ticks))
    monkeypatch.setattr(corr_mod, "_load_dump", lambda _p: ([(m, r, 0.0, 0.0)], m, r))
    monkeypatch.setattr(corr_mod, "run", lambda th, fr, mm, rr: "ok")
    out_lines = []
    monkeypatch.setattr("builtins.print", lambda *args, **kwargs: out_lines.append(" ".join(str(a) for a in args)))
    corr_mod.main()
    assert len(out_lines) == 3
    assert all("0.00 ms/frame" in line for line in out_lines)


def test_cycle591_echo_probes_corrupt_pickle_and_atomic_json_write(monkeypatch, tmp_path):
    bad_dump = tmp_path / "corrupt.pkl"
    bad_dump.write_bytes(b"\x80\x04\x95truncated_garbage")

    all_echo_mods = (
        "echo_doubletalk_reverb_probe",
        "echo_dump_corr_gate_sweep",
        "echo_dump_erle_sweep",
        "echo_fdaf_gate_probe",
        "echo_level_gate_probe",
        "echo_reverb_aware_gate_probe",
    )
    for name in all_echo_mods:
        mod = _load(name)
        with pytest.raises(ValueError, match="corrupt echo dump"):
            mod._load_dump(bad_dump)

    # JSON-writing echo probes must not truncate an existing file if serialization fails
    json_echo_mods = (
        "echo_doubletalk_reverb_probe",
        "echo_fdaf_gate_probe",
        "echo_level_gate_probe",
        "echo_reverb_aware_gate_probe",
    )
    valid_dump = tmp_path / "valid.pkl"
    rng = np.random.default_rng(0)
    frames = [
        (rng.normal(0.0, 100.0, 320), rng.normal(0.0, 100.0, 320), 0.0, 0.0)
        for _ in range(12)
    ]
    with valid_dump.open("wb") as fh:
        pickle.dump(frames, fh)
    for name in json_echo_mods:
        mod = _load(name)
        out_file = tmp_path / f"{name}.json"
        sentinel = '{"preserved": true}'
        out_file.write_text(sentinel, encoding="utf-8")

        def _boom(*args, **kwargs):
            raise ValueError("Out of range float values are not JSON compliant")

        monkeypatch.setattr(mod.json, "dumps", _boom)
        kwargs = {"dump_path": valid_dump, "out_path": out_file}
        if name == "echo_reverb_aware_gate_probe":
            kwargs["train_s"] = 0.05
        with pytest.raises(ValueError, match="not JSON compliant"):
            mod.run_probe(**kwargs)
        assert out_file.read_text(encoding="utf-8") == sentinel, f"{name} truncated {out_file}"
def test_cycle633_echo_dump_erle_sweep_bool_and_generator_guards(tmp_path: Path):
    erle_mod = _load("echo_dump_erle_sweep")

    class _PassThroughGuard:
        def process(self, m_in, r_in):
            return np.asarray(m_in, dtype=np.float64) * 0.5

    # Reject str/bytes frames
    with pytest.raises(ValueError, match="frames"):
        erle_mod.run(_PassThroughGuard(), "not-frames")
    with pytest.raises(ValueError, match="frames"):
        erle_mod.run(_PassThroughGuard(), b"not-frames")

    # Reject bool arrays in run() and _load_dump()
    bool_frames = [(np.array([True, False] * 160), np.zeros(320))]
    with pytest.raises(ValueError, match="bool"):
        erle_mod.run(_PassThroughGuard(), bool_frames)

    bad_dump = tmp_path / "bool_dump.pkl"
    with bad_dump.open("wb") as fh:
        pickle.dump(bool_frames, fh)
    with pytest.raises(ValueError, match="bool"):
        erle_mod._load_dump(bad_dump)
def test_cycle634_echo_probes_bool_str_and_generator_guards(tmp_path: Path):
    bool_vec = np.array([True, False] * 160)
    zero_vec = np.zeros(320, dtype=np.float64)
    bool_dump = tmp_path / "bool_dump.pkl"
    with bool_dump.open("wb") as fh:
        pickle.dump([(bool_vec, zero_vec)], fh)

    all_five = (
        "echo_dump_corr_gate_sweep",
        "echo_doubletalk_reverb_probe",
        "echo_fdaf_gate_probe",
        "echo_level_gate_probe",
        "echo_reverb_aware_gate_probe",
    )
    for name in all_five:
        mod = _load(name)
        with pytest.raises(ValueError, match="bool"):
            mod._load_dump(bool_dump)

    # echo_dump_corr_gate_sweep.run: reject str/bytes frames, bool mic/ref/prev_r, accept generator frames
    corr_mod = _load("echo_dump_corr_gate_sweep")
    mic5 = np.full(320 * 5, 500.0, dtype=np.float64)
    ref5 = np.full(320 * 5, 2000.0, dtype=np.float64)
    with pytest.raises(ValueError, match="frames"):
        corr_mod.run(0.5, "not-frames", mic5, ref5)
    with pytest.raises(ValueError, match="frames"):
        corr_mod.run(0.5, b"not-frames", mic5, ref5)
    with pytest.raises(ValueError, match="bool"):
        corr_mod.run(0.5, [(zero_vec, zero_vec)], bool_vec, zero_vec)
    with pytest.raises(ValueError, match="bool"):
        corr_mod.run(0.5, [(zero_vec, bool_vec)] * 4, mic5[: 320 * 4], ref5[: 320 * 4])
    gen_frames = ((np.full(320, 500.0), np.full(320, 2000.0)) for _ in range(5))
    summary = corr_mod.run(0.5, gen_frames, mic5, ref5)
    assert "echo-only" in summary

    # fe() and gate/wiener helpers reject bool and str/bytes
    dt_mod = _load("echo_doubletalk_reverb_probe")
    with pytest.raises(ValueError, match="bool"):
        dt_mod.fe(bool_vec)
    with pytest.raises(ValueError, match="numeric"):
        dt_mod.fe("not-audio")
    with pytest.raises(ValueError, match="bool"):
        dt_mod.gate_frames(bool_vec, zero_vec, 0.5)

    fdaf_mod = _load("echo_fdaf_gate_probe")
    with pytest.raises(ValueError, match="bool"):
        fdaf_mod.fe(bool_vec)
    with pytest.raises(ValueError, match="bool"):
        fdaf_mod.fdaf_gate(bool_vec, zero_vec, (0.5,), 200)

    lvl_mod = _load("echo_level_gate_probe")
    with pytest.raises(ValueError, match="bool"):
        lvl_mod.fe(bool_vec)
    with pytest.raises(ValueError, match="bool"):
        lvl_mod.corr_gate(bool_vec, zero_vec)
    with pytest.raises(ValueError, match="bool"):
        lvl_mod.level_gate(bool_vec, zero_vec, 0.5, 50.0)

    rev_mod = _load("echo_reverb_aware_gate_probe")
    with pytest.raises(ValueError, match="bool"):
        rev_mod.fe(bool_vec)
    with pytest.raises(ValueError, match="bool"):
        rev_mod.wiener(bool_vec, zero_vec, 320, nfft=64, hop=32, taps=32)
    with pytest.raises(ValueError, match="bool"):
        rev_mod.gate(zero_vec, zero_vec, bool_vec, 0.5, 0)

def test_cycle652_echo_probe_bounds_and_slice_guards(tmp_path: Path):
    """Cycle 652: rt60/tail_ms/window/nfft caps, H < B slice safety, non-iterable ths, and erle str/bool guards."""
    dt_mod = _load("echo_doubletalk_reverb_probe")
    corr_mod = _load("echo_dump_corr_gate_sweep")
    erle_mod = _load("echo_dump_erle_sweep")
    fdaf_mod = _load("echo_fdaf_gate_probe")
    lvl_mod = _load("echo_level_gate_probe")
    rev_mod = _load("echo_reverb_aware_gate_probe")

    # Huge finite rt60 must fail cleanly instead of attempting unbounded allocation
    for mod in (dt_mod, fdaf_mod, lvl_mod, rev_mod):
        with pytest.raises(ValueError, match="rt60"):
            mod.ir(1e6)

    # H < B with non-zero lag must not negative-slice into an empty array and crash matmul
    rng = np.random.default_rng(652)
    ref_sig = rng.normal(0.0, 2000.0, 320 * 12)
    mic_sig = 0.5 * ref_sig
    assert dt_mod.gate_frames(mic_sig, ref_sig, 0.5, L=3000, H=16).shape == (12,)
    assert lvl_mod.corr_gate(mic_sig, ref_sig, th=0.5, L=3000, H=16).shape == (12,)
    assert rev_mod.gate(mic_sig, ref_sig, ref_sig, 0.5, 0, L=3000, H=16).shape == (12,)

    # corr_gate_sweep caps maxlag_ms and hist_ms
    mic5 = np.full(320 * 5, 500.0, dtype=np.float64)
    ref5 = np.full(320 * 5, 2000.0, dtype=np.float64)
    frames5 = [(mic5[:320], ref5[:320])] * 5
    with pytest.raises(ValueError, match="maxlag_ms"):
        corr_mod.run(0.5, frames5, mic5, ref5, maxlag_ms=1e9)
    with pytest.raises(ValueError, match="hist_ms"):
        corr_mod.run(0.5, frames5, mic5, ref5, hist_ms=1e9)

    # erle_sweep rejects numeric strings and bool/str outputs from process()
    class _Passthrough:
        def process(self, m, r):
            return m

    class _BoolGuard:
        def process(self, m, r):
            return np.zeros(len(m), dtype=bool)

    class _StrGuard:
        def process(self, m, r):
            return "123"

    with pytest.raises(ValueError, match="str/bytes"):
        erle_mod.run(_Passthrough(), [("123", "456")])
    with pytest.raises(ValueError, match="bool"):
        erle_mod.run(_BoolGuard(), [(np.ones(320), np.ones(320))])
    with pytest.raises(ValueError, match="non-numeric"):
        erle_mod.run(_StrGuard(), [(np.ones(320), np.ones(320))])
    bad_dump = tmp_path / "str_dump.pkl"
    with bad_dump.open("wb") as fh:
        pickle.dump([("123", "456")], fh)
    with pytest.raises(ValueError, match="str/bytes"):
        erle_mod._load_dump(bad_dump)

    # fdaf_gate rejects non-iterable ths and huge finite tail_ms
    with pytest.raises(ValueError, match="ths"):
        fdaf_mod.fdaf_gate(mic5, ref5, 0.5, 200)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="tail_ms"):
        fdaf_mod.fdaf_gate(mic5, ref5, (0.5,), 1e9)

    # reverb_aware_gate_probe caps nfft and rejects non-numeric _parse_train_s input with ValueError
    with pytest.raises(ValueError, match="nfft"):
        rev_mod.wiener(mic5, ref5, 320, nfft=(1 << 20) + 1, hop=32, taps=32)
    with pytest.raises(ValueError, match="VS_PROBE_TRAIN_S"):
        rev_mod._parse_train_s([])  # type: ignore[arg-type]


def test_cycle736_echo_probes_maxsize_path_and_control_char_guards(tmp_path: Path):
    import sys

    dt_mod = _load("echo_doubletalk_reverb_probe")
    fdaf_mod = _load("echo_fdaf_gate_probe")
    lvl_mod = _load("echo_level_gate_probe")
    rev_mod = _load("echo_reverb_aware_gate_probe")
    corr_mod = _load("echo_dump_corr_gate_sweep")
    erle_mod = _load("echo_dump_erle_sweep")

    huge = sys.maxsize + 1
    for mod in (dt_mod, fdaf_mod, lvl_mod, rev_mod):
        with pytest.raises(ValueError, match="sys.maxsize|" + str(sys.maxsize)):
            mod._validate_int(huge, "frame_size", min_value=1)

    for mod in (dt_mod, fdaf_mod, lvl_mod, rev_mod, corr_mod, erle_mod):
        with pytest.raises(ValueError, match="string"):
            mod._resolve_dump_path(123)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="control"):
            mod._resolve_dump_path("/tmp/bad\x00.pkl")
        with pytest.raises(ValueError, match="control"):
            mod._resolve_dump_path("/tmp/bad\n.pkl")
        with pytest.raises(ValueError, match="control|non-empty"):
            mod._load_dump("/tmp/bad\x00.pkl")
        with pytest.raises(ValueError, match="control|non-empty"):
            mod._load_dump("   ")
        with pytest.raises(ValueError, match="path"):
            mod._load_dump(b"/tmp/bytes.pkl")  # type: ignore[arg-type]

    # out_path validation in run_probe
    valid_dump = tmp_path / "valid_dump.pkl"
    rng = np.random.default_rng(7)
    frames = [
        (rng.normal(0, 500, size=320).astype(np.float64), rng.normal(0, 500, size=320).astype(np.float64))
        for _ in range(10)
    ]
    with valid_dump.open("wb") as fh:
        pickle.dump(frames, fh)

    for mod in (dt_mod, fdaf_mod, lvl_mod, rev_mod):
        kwargs: dict[str, object] = {"dump_path": valid_dump, "out_path": "bad\x00.json"}
        if mod is rev_mod:
            kwargs["train_s"] = 0.05
        with pytest.raises(ValueError, match="control"):
            mod.run_probe(**kwargs)  # type: ignore[arg-type]
        kwargs["out_path"] = "   "
        with pytest.raises(ValueError, match="non-empty"):
            mod.run_probe(**kwargs)  # type: ignore[arg-type]

    # _parse_train_s rejects control characters and bytes
    with pytest.raises(ValueError, match="control"):
        rev_mod._parse_train_s("4\n")
    with pytest.raises(ValueError, match="VS_PROBE_TRAIN_S"):
        rev_mod._parse_train_s(b"4")  # type: ignore[arg-type]

    # echo_dump_erle_sweep wraps astype OverflowError/TypeError into ValueError
    huge_dump = tmp_path / "huge_int_dump.pkl"
    with huge_dump.open("wb") as fh:
        pickle.dump([([10**400] * 320, [1.0] * 320)], fh)
    with pytest.raises(ValueError, match="numeric"):
        erle_mod._load_dump(huge_dump)

    class _HugeOutGuard:
        def process(self, m, r):
            return np.array([10**400] * len(m), dtype=object)

    with pytest.raises(ValueError, match="non-numeric"):
        erle_mod.run(_HugeOutGuard(), [(np.ones(320), np.ones(320))])
