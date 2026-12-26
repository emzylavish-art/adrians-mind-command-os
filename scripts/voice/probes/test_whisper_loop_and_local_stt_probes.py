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


def test_cycle550_parse_runs_bool_float_whitespace_and_default_guards():
    for name in (
        "local_whisper_stt_probe",
        "whisper_loop_local_v2v_probe",
        "whisper_loop_pipeline_stt_probe",
        "whisper_prefix_stt_probe",
        "whisper_window_stt_probe",
    ):
        mod = _load(name)
        assert mod._parse_runs(" 4 ") == 4
        assert mod._parse_runs(3) == 3
        for bad in (True, False, "", "   ", 2.5, "1.5"):
            with pytest.raises(ValueError):
                mod._parse_runs(bad)
        for bad_default in (True, False, 0, -1, "5"):
            with pytest.raises(ValueError):
                mod._parse_runs(None, default=bad_default)


def test_cycle550_stats_bool_and_iterable_guards_and_v2v_safe_round():
    for name in ("whisper_loop_local_v2v_probe", "whisper_prefix_stt_probe"):
        mod = _load(name)
        # Booleans must never be coerced into 0.0 / 1.0 latencies
        assert mod._stats([True, False, 0.0, 20.0, 10**400, "bad"]) == {"n": 2, "p50_ms": 20.0, "max_ms": 20.0}
        assert mod._stats([True, False]) == {"n": 0}
        for bad in (None, "123", b"123", bytearray(b"123")):
            with pytest.raises(ValueError):
                mod._stats(bad)

    v2v = _load("whisper_loop_local_v2v_probe")
    assert v2v._safe_round(0.0) == 0.0
    assert v2v._safe_round(12.34) == 12.3
    assert v2v._safe_round(math.nan) is None
    assert v2v._safe_round(math.inf) is None
    assert v2v._safe_round(-math.inf) is None
    assert v2v._safe_round(True) is True
    assert v2v._safe_round(None) is None

    v2v_src = (PROBES / "whisper_loop_local_v2v_probe.py").read_text(encoding="utf-8")
    # Zero latencies must not be dropped by truthy filtering, and PACED must be read inside main()
    assert 'if r.get("stt_ms") is not None' in v2v_src
    assert 'if r.get("tts_first_audio_ms") is not None' in v2v_src
    assert 'if r.get("llm_ttft_ms") is not None' in v2v_src
    assert 'if r.get("llm_first_clause_ms") is not None' in v2v_src
    assert "\nPACED = " not in v2v_src

    local_stt = _load("local_whisper_stt_probe")
    assert local_stt._parse_model(None) == "tiny.en"
    assert local_stt._parse_model("  base.en  ") == "base.en"
    for bad_model in ("", "   ", 123, True):
        with pytest.raises(ValueError):
            local_stt._parse_model(bad_model)


def test_cycle551_ws_hands_free_overflow_wire_sr_seed_echo_and_json_guards(tmp_path: Path):
    mod = _load("whisper_loop_ws_hands_free_probe")
    odd = tmp_path / "odd.pcm"
    odd.write_bytes(b"\x00\x01" * 4800)

    # _validate_finite must convert huge int OverflowError into ValueError
    with pytest.raises(ValueError, match="finite"):
        mod._validate_finite("x", 10**400)

    # _validate_seed rejects bool, negative, and non-int
    assert mod._validate_seed(0) == 0
    for bad_seed in (True, False, -1, 1.5, "194"):
        with pytest.raises(ValueError, match="seed"):
            mod._validate_seed(bad_seed)

    # _StreamingEchoPath rejects extreme echo_db overflow, bad seed, 2-D or bool chunks
    with pytest.raises(ValueError, match="echo_db"):
        mod._StreamingEchoPath(16000, 10000.0, 40.0, 400.0)
    with pytest.raises(ValueError, match="seed"):
        mod._StreamingEchoPath(16000, -12.0, 40.0, 400.0, seed=True)

    ep = mod._StreamingEchoPath(16000, -12.0, 0.0, 0.0)
    out = ep.process(np.array([1.0, -1.0], dtype=np.float32))
    assert out.dtype == np.float32 and out.shape == (2,)
    with pytest.raises(ValueError, match="1-D"):
        ep.process(np.zeros((2, 2), dtype=np.float32))
    with pytest.raises(ValueError, match="bool"):
        ep.process(np.array([True, False]))

    # run_whisper_loop_hf_profile rejects empty name, wire_sr < 50 (0-byte 20ms frame), bad seed
    with pytest.raises(ValueError, match="name"):
        asyncio.run(mod.run_whisper_loop_hf_profile("   ", odd, odd, 16000, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(mod.run_whisper_loop_hf_profile("p", odd, odd, 40, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="seed"):
        asyncio.run(mod.run_whisper_loop_hf_profile("p", odd, odd, 16000, 0.0, 0.0, 0.0, seed=True))

    # _receiver must ignore non-dict JSON frames instead of crashing on msg.get(...)
    hf_src = (PROBES / "whisper_loop_ws_hands_free_probe.py").read_text(encoding="utf-8")
    assert "if not isinstance(msg, Mapping):" in hf_src


def test_cycle551_spec_multipause_cli_rate_path_and_safe_round_guards():
    mod = _load("whisper_spec_multipause_probe")

    assert mod._parse_rate(None) == 24000
    assert mod._parse_rate(" 16000 ") == 16000
    assert mod._parse_rate(8000) == 8000
    for bad_rate in (True, False, "", "   ", 16000.5, "16000.5", "49", 0, -16000, "abc"):
        with pytest.raises(ValueError, match="rate"):
            mod._parse_rate(bad_rate)

    assert mod._parse_cli_args([]) == ("fixtures/audio/probe_clip_24k.pcm", 24000)
    assert mod._parse_cli_args(["  clip.pcm ", "16000"]) == ("clip.pcm", 16000)
    for bad_argv in ([""], ["   "], ["clip.pcm", "0"], ["a.pcm", "16000", "extra"]):
        with pytest.raises(ValueError):
            mod._parse_cli_args(bad_argv)

    for bad_path in ("", "   ", 123, None):
        with pytest.raises(ValueError, match="path"):
            mod._load_pcm16(bad_path)

    assert mod._safe_round(0.0) == 0.0
    assert mod._safe_round(12.34, 1) == 12.3
    for bad_num in (True, False, math.nan, math.inf, -math.inf, 10**400, "1.0", None):
        assert mod._safe_round(bad_num) is None

    sp_src = (PROBES / "whisper_spec_multipause_probe.py").read_text(encoding="utf-8")
    assert "_parse_cli_args(sys.argv[1:])" in sp_src
    assert "rem_start = (len(pcm) // f) * f" in sp_src


def test_cycle563_whisper_loop_and_local_stt_memoryview_overflow_and_clock_clamp_guards(tmp_path: Path):
    # _stats must reject memoryview alongside str/bytes/bytearray
    for name in ("whisper_loop_local_v2v_probe", "whisper_prefix_stt_probe"):
        mod = _load(name)
        with pytest.raises(ValueError, match="iterable"):
            mod._stats(memoryview(b"\x01\x02\x03\x04"))

    # local_whisper_stt_probe._load_pcm16_as_16k must handle huge src_sr without float OverflowError
    local_mod = _load("local_whisper_stt_probe")
    clip = tmp_path / "tiny.pcm"
    clip.write_bytes(b"\x00\x00\x10\x00\x20\x00\x30\x00")
    out_audio = local_mod._load_pcm16_as_16k(str(clip), src_sr=10**400)
    assert len(out_audio) == 1

    # whisper_loop_ws_hands_free_probe overflow guards in _load_slice_at_sr, _silence, _StreamingEchoPath
    hf_mod = _load("whisper_loop_ws_hands_free_probe")
    with pytest.raises(ValueError, match="overflow"):
        hf_mod._silence(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        hf_mod._load_slice_at_sr(clip, 16000, start_secs=1e305, end_secs=2e305)
    with pytest.raises(ValueError, match="overflow"):
        hf_mod._StreamingEchoPath(16000, echo_db=-12.0, delay_ms=1e308, rt60_ms=0.0)
    with pytest.raises(ValueError, match="overflow"):
        hf_mod._StreamingEchoPath(16000, echo_db=-12.0, delay_ms=0.0, rt60_ms=1e308)

    # Source-level verification of memoryview frame decode, is_file(), and clock-clamp guards
    hf_src = (PROBES / "whisper_loop_ws_hands_free_probe.py").read_text(encoding="utf-8")
    assert "isinstance(raw, (bytes, bytearray, memoryview))" in hf_src
    assert "clip1.is_file()" in hf_src and "clip2.is_file()" in hf_src
    assert "round(max(0.0, (t1_first_audio_t - t1_stt_final_t) * 1000.0), 2)" in hf_src
    assert "round(max(0.0, (acoustic_ack_t - acoustic_inject_t) * 1000.0), 2)" in hf_src
    assert "round(max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0), 2)" in hf_src

    v2v_src = (PROBES / "whisper_loop_local_v2v_probe.py").read_text(encoding="utf-8")
    assert 'mark["bargein_ms"] = max(0.0, (time.perf_counter() - t0) * 1000.0)' in v2v_src
    assert "if not v2v_stats[\"n\"]:" in v2v_src

    for fname, snippet in (
        ("local_whisper_stt_probe.py", "load_ms = max(0.0, (time.perf_counter() - t0) * 1000.0)"),
        ("whisper_loop_pipeline_stt_probe.py", "lat.append(max(0.0, fx))"),
        ("whisper_prefix_stt_probe.py", 'full_stats["n"] != len(full)'),
        ("whisper_window_stt_probe.py", "ms = max(0.0, (time.perf_counter() - t0) * 1000.0)"),
        ("whisper_spec_multipause_probe.py", "eos_ms = max(0.0, (time.perf_counter() - te) * 1000.0)"),
    ):
        src = (PROBES / fname).read_text(encoding="utf-8")
        assert snippet in src, f"missing expected guard in {fname}"

def test_cycle590_whisper_async_probes_teardown_and_json_guards(monkeypatch, tmp_path: Path):
    """Cycle 590: whisper_loop_ws_hands_free_probe, whisper_loop_local_v2v_probe, and
    whisper_spec_multipause_probe harden sibling-task teardown, error propagation & JSON guards."""
    hf_src = (PROBES / "whisper_loop_ws_hands_free_probe.py").read_text(encoding="utf-8")
    assert "except (json.JSONDecodeError, TypeError):" in hf_src
    assert "sender_task = asyncio.create_task(_sender())" in hf_src
    assert "recv_task = asyncio.create_task(_receiver())" in hf_src
    assert "return_when=asyncio.FIRST_EXCEPTION" in hf_src
    assert "if recv_done.is_set():" in hf_src
    assert "except BaseException:" in hf_src

    v2v_src = (PROBES / "whisper_loop_local_v2v_probe.py").read_text(encoding="utf-8")
    assert "pipeline_task = asyncio.create_task(" in v2v_src
    assert "feeder_task = asyncio.create_task(feeder.run())" in v2v_src
    assert "scenario_task = asyncio.create_task(scenario())" in v2v_src
    assert "return_when=asyncio.FIRST_EXCEPTION" in v2v_src
    assert "feeder.close()" in v2v_src

    # Behavioral check: whisper_spec_multipause_probe cancels pending _jobs/_spec/_stale on failure
    sp_mod = _load("whisper_spec_multipause_probe")
    clip = tmp_path / "tiny_16k.pcm"
    # 60ms of silence at 16kHz PCM16 (960 samples = 1920 bytes)
    clip.write_bytes(b"\x00\x00" * 960)
    cancelled: list[str] = []

    async def _never_finishes(label: str):
        try:
            await asyncio.sleep(30.0)
        except asyncio.CancelledError:
            cancelled.append(label)
            raise

    class FakeSTT:
        model_name = "tiny.en"
        spec_ms = 200
        pause_ms = 300
        spec_misses = 0
        spec_skipped = 0
        spec_promoted = 0
        prefix_commits = 0

        def __init__(self, prefix=True):
            self._rate = 16000
            self._buf = bytearray()
            self._commit = 0
            self._jobs = []
            self._stale = []
            self._spec = None
            self._calls = 0

        def _transcribe(self, _audio):
            return ""

        def _has_speech(self, _raw):
            return False

        def _track_pause(self, _chunk):
            self._calls += 1
            if self._calls == 1:
                self._jobs.append(asyncio.create_task(_never_finishes("job")))
                self._stale.append(asyncio.create_task(_never_finishes("stale")))
                self._spec = (0, 640, asyncio.create_task(_never_finishes("spec")))
            elif self._calls == 2:
                raise RuntimeError("track_pause boom")

    monkeypatch.setattr(sp_mod, "FasterWhisperSTT", FakeSTT)
    monkeypatch.setattr(sp_mod, "load_model", lambda _name: None)
    with pytest.raises(RuntimeError, match="track_pause boom"):
        asyncio.run(sp_mod.main(str(clip), 16000))
    assert sorted(cancelled) == ["job", "spec", "stale"]


def test_cycle591_whisper_prefix_and_pipeline_probes_teardown_pending_jobs(monkeypatch, tmp_path, capsys):
    import asyncio
    import json
    import sys
    import types

    clip = tmp_path / "clip.pcm"
    clip.write_bytes(b"\x00\x00" * 480)  # 20 ms at 24 kHz

    for mod_name, env_var in (
        ("whisper_prefix_stt_probe", "VS_PREFIX_RUNS"),
        ("whisper_loop_pipeline_stt_probe", "VS_WHISPER_RUNS"),
    ):
        mod = _load(mod_name)
        monkeypatch.setattr(mod, "CLIP", str(clip))
        monkeypatch.setenv(env_var, "1")

        cancelled: list[str] = []

        async def _never_finishes(label: str):
            try:
                await asyncio.sleep(60)
            except asyncio.CancelledError:
                cancelled.append(label)
                raise

        class FakeSTT:
            def __init__(self, *args, **kwargs):
                self._jobs = []
                self._stale = []
                self._spec = None
                self.last_latency_ms = None
                self.transcripts = []
                self.prefix_commits = 0

        async def _failing_run_test(pipeline, **kwargs):
            stt_inst = pipeline._processors[0]
            stt_inst._jobs.append(asyncio.create_task(_never_finishes("job")))
            stt_inst._stale.append(asyncio.create_task(_never_finishes("stale")))
            stt_inst._spec = (0, 960, asyncio.create_task(_never_finishes("spec")))
            await asyncio.sleep(0)
            raise RuntimeError(f"{mod_name} run_test boom")

        class FakePipeline:
            def __init__(self, processors):
                self._processors = processors

        fake_whisper_stt = types.SimpleNamespace(FasterWhisperSTT=FakeSTT, load_model=lambda: None)
        fake_loop = types.SimpleNamespace(StubLLM=lambda: object(), StubTTS=lambda: object())
        fake_frames = types.SimpleNamespace(
            InputAudioRawFrame=lambda **kw: kw,
            VADUserStoppedSpeakingFrame=lambda: "stop",
        )
        fake_pipeline = types.SimpleNamespace(Pipeline=FakePipeline)
        fake_utils = types.SimpleNamespace(SleepFrame=lambda **kw: kw, run_test=_failing_run_test)

        monkeypatch.setitem(sys.modules, "whisper_stt", fake_whisper_stt)
        monkeypatch.setitem(sys.modules, "loop", fake_loop)
        monkeypatch.setitem(sys.modules, "pipecat.frames.frames", fake_frames)
        monkeypatch.setitem(sys.modules, "pipecat.pipeline.pipeline", fake_pipeline)
        monkeypatch.setitem(sys.modules, "pipecat.tests.utils", fake_utils)

        rc = mod.main()
        assert rc == 1
        out = json.loads(capsys.readouterr().out)
        assert out["status"] == "FAIL"
        assert "run_test boom" in out["error"]
        assert sorted(cancelled) == ["job", "spec", "stale"], f"{mod_name} leaked tasks: {cancelled}"
def test_cycle633_ws_hands_free_probe_early_disconnect_guard():
    hf_src = (PROBES / "whisper_loop_ws_hands_free_probe.py").read_text(encoding="utf-8")
    idx_wait = hf_src.index("while not bargein_ready.is_set() and not recv_done.is_set()")
    idx_stamp = hf_src.index("acoustic_inject_t = time.perf_counter()")
    between = hf_src[idx_wait:idx_stamp]
    assert "if recv_done.is_set():" in between
def test_cycle_649_whisper_loop_ws_hands_free_and_v2v_guards():
    """Cycle 649: whisper_loop_ws_hands_free_probe gates Turn-2 stt.final, acoustic
    interrupted latching, tts.start phase accounting, and first_sent one_way_ms delay;
    whisper_loop_local_v2v_probe clamps chunks_after >= 0."""
    hf_src = (PROBES / "whisper_loop_ws_hands_free_probe.py").read_text(encoding="utf-8")
    assert "if one_way_ms > 0 and not first_sent:" in hf_src
    assert "if one_way_ms > 0 and idx == 1:" not in hf_src
    assert "if t1_stt_final_t is None and acoustic_inject_t is None:" in hf_src
    assert "elif acoustic_inject_t is not None and t2_stt_final_t is None:" in hf_src
    assert 'if acoustic_inject_t is not None and acoustic_ack_t is None and msg.get("source") == "acoustic":' in hf_src
    assert "t2_text = t2_stt_text" in hf_src

    v2v_src = (PROBES / "whisper_loop_local_v2v_probe.py").read_text(encoding="utf-8")
    assert 'mark["chunks_after"] = max(0, tts.chunks_pushed - before)' in v2v_src

def test_cycle_650_whisper_stt_probe_guards(tmp_path: Path, monkeypatch, capsys):
    """Cycle 650: whisper STT probes clamp negative latencies in _stats, require all
    measured runs to complete, strip empty segments when joining text, check model_load_ms
    finiteness, and time end-of-speech tail fallback in whisper_spec_multipause_probe."""
    # 1. whisper_prefix_stt_probe._stats clamps negative finite latencies to 0.0
    pre_mod = _load("whisper_prefix_stt_probe")
    assert pre_mod._stats([-5.0, 12.0]) == {"n": 2, "p50_ms": 12.0, "max_ms": 12.0}
    assert pre_mod._stats([-3.5]) == {"n": 1, "p50_ms": 0.0, "max_ms": 0.0}

    # 2. whisper_loop_pipeline_stt_probe fails if only partial measured runs produce transcripts
    pipe_src = (PROBES / "whisper_loop_pipeline_stt_probe.py").read_text(encoding="utf-8")
    assert "if len(lat) != runs:" in pipe_src

    # 3. whisper_window_stt_probe strips empty segments and requires len(ts) == runs
    win_src = (PROBES / "whisper_window_stt_probe.py").read_text(encoding="utf-8")
    assert 'text = " ".join(t for s in segs if (t := (getattr(s, "text", "") or "").strip()))' in win_src
    assert "if len(ts) != runs:" in win_src

    # 4. local_whisper_stt_probe strips empty segments, checks load_ms finiteness, requires len(lat) == runs
    loc_src = (PROBES / "local_whisper_stt_probe.py").read_text(encoding="utf-8")
    assert 'text = " ".join(t for s in segs if (t := (getattr(s, "text", "") or "").strip()))' in loc_src
    assert "if not math.isfinite(load_ms):" in loc_src
    assert "if len(lat) != runs:" in loc_src
    assert '"runs": len(lat)' in loc_src

    # 5. whisper_spec_multipause_probe times end-of-speech tail fallback via stt._transcribe
    sp_mod = _load("whisper_spec_multipause_probe")
    clip = tmp_path / "tail_16k.pcm"
    clip.write_bytes(b"\x00\x01" * 960)  # 60 ms at 16 kHz

    class FakeTailSTT:
        model_name = "tiny.en"
        spec_ms = 120
        pause_ms = 300
        spec_misses = 0
        spec_skipped = 0
        spec_promoted = 0
        prefix_commits = 0

        def __init__(self, prefix=True):
            self._rate = 16000
            self._buf = bytearray()
            self._commit = 0
            self._jobs = []
            self._stale = []
            self._spec = None

        def _track_pause(self, chunk):
            pass

        def _has_speech(self, data):
            return True

        def _transcribe(self, audio):
            return "hello tail"

    monkeypatch.setattr(sp_mod, "FasterWhisperSTT", FakeTailSTT)
    monkeypatch.setattr(sp_mod, "load_model", lambda name: None)
    result = asyncio.run(sp_mod.main(str(clip), 16000))
    assert result["text"] == "hello tail"
    assert len(result["stt_call_ms"]) == 1


def test_cycle730_ws_hands_free_mapping_bounds_and_control_char_guards(tmp_path: Path, monkeypatch, capsys):
    """Cycle 730: whisper_loop_ws_hands_free_probe rejects control chars in name, guards wire_sr/bargein overflow, accepts Mapping messages, and enforces strict bool passed in main()."""
    import asyncio
    import json
    import sys
    import types

    mod = _load("whisper_loop_ws_hands_free_probe")
    clip = tmp_path / "c.pcm"
    clip.write_bytes(b"\x00\x01" * 4800)

    # Control-char name rejected
    for bad_name in ("prof\x00", "prof\n", "prof\x7f"):
        with pytest.raises(ValueError):
            asyncio.run(mod.run_whisper_loop_hf_profile(bad_name, clip, clip, 16000, 0.0, 0.0, 0.0))

    # Overflowing wire_sr / bargein_after_ms raises clean ValueError (not OverflowError)
    with pytest.raises(ValueError):
        asyncio.run(mod.run_whisper_loop_hf_profile("ok_prof", clip, clip, sys.maxsize + 1, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError):
        asyncio.run(mod.run_whisper_loop_hf_profile("ok_prof", clip, clip, 16000, 0.0, 0.0, 0.0, bargein_after_ms=1e308))

    # Source checks: Mapping acceptance & strict bool passed in main()
    hf_src = (PROBES / "whisper_loop_ws_hands_free_probe.py").read_text(encoding="utf-8")
    assert "isinstance(msg, Mapping)" in hf_src
    assert "isinstance(ev, Mapping)" in hf_src

    # main() rejects truthy non-bool passed ("false", 1) and accepts MappingProxyType with passed=True
    (tmp_path / "fixtures" / "audio").mkdir(parents=True)
    (tmp_path / "fixtures" / "audio" / "probe_clip_24k.pcm").write_bytes(b"\x00\x01" * 2400)
    (tmp_path / "fixtures" / "audio" / "synth_pause_clip_24k.pcm").write_bytes(b"\x00\x01" * 2400)
    monkeypatch.setattr(mod, "ROOT", tmp_path)
    monkeypatch.setattr(mod.wl, "preload_models", lambda **kw: {"ok": True})

    async def _fake_truthy_nonbool(**kw):
        return {"passed": "false"}

    monkeypatch.setattr(mod, "run_whisper_loop_hf_profile", _fake_truthy_nonbool)
    assert mod.main() == 1
    out1 = json.loads(capsys.readouterr().out)
    assert out1["all_passed"] is False

    async def _fake_ro_pass(**kw):
        return types.MappingProxyType({"passed": True})

    monkeypatch.setattr(mod, "run_whisper_loop_hf_profile", _fake_ro_pass)
    assert mod.main() == 0
    out2 = json.loads(capsys.readouterr().out)
    assert out2["all_passed"] is True


def test_cycle738_whisper_loop_and_local_stt_probes_maxsize_path_and_control_char_guards(tmp_path: Path):
    """Cycle 738: whisper-loop & local STT probes bound int inputs to sys.maxsize and reject bad/control-char paths & env strings."""
    import sys

    clip = tmp_path / "ok.pcm"
    clip.write_bytes(b"\x00\x01" * 100)

    # 1. local_whisper_stt_probe
    m_local = _load("local_whisper_stt_probe")
    for bad in ("tiny.en\x00", "tiny.en\n", "tiny.en\x7f"):
        with pytest.raises(ValueError):
            m_local._parse_model(bad)
        with pytest.raises(ValueError):
            m_local._parse_model(None, default=bad)
    for bad_runs in ("5\n", "5\x00", sys.maxsize + 1, str(sys.maxsize + 1)):
        with pytest.raises(ValueError):
            m_local._parse_runs(bad_runs)
    with pytest.raises(ValueError):
        m_local._parse_runs(None, default=sys.maxsize + 1)
    for bad_path in (None, 123, b"clip.pcm", "", "   ", f"{clip}\x00", f"{clip}\n"):
        with pytest.raises(ValueError):
            m_local._load_pcm16_as_16k(bad_path)
    assert len(m_local._load_pcm16_as_16k(clip, src_sr=24000)) > 0

    # 2-5. whisper_loop_local_v2v, whisper_loop_pipeline_stt, whisper_prefix_stt, whisper_window_stt
    for mod_name in (
        "whisper_loop_local_v2v_probe",
        "whisper_loop_pipeline_stt_probe",
        "whisper_prefix_stt_probe",
        "whisper_window_stt_probe",
    ):
        mod = _load(mod_name)
        for bad_runs in ("3\n", "3\x00", "3\x7f", sys.maxsize + 1, str(sys.maxsize + 1)):
            with pytest.raises(ValueError):
                mod._parse_runs(bad_runs)
        with pytest.raises(ValueError):
            mod._parse_runs(None, default=sys.maxsize + 1)
        for bad_path in (None, 42, b"clip.pcm", "", "  ", f"{clip}\x00", f"{clip}\r", f"{clip}\x7f"):
            with pytest.raises(ValueError):
                mod._load_pcm16(bad_path)
        assert len(mod._load_pcm16(clip)) == 200

    # 6. whisper_spec_multipause_probe
    m_spec = _load("whisper_spec_multipause_probe")
    with pytest.raises(ValueError):
        m_spec._validate_rate(sys.maxsize + 1)
    for bad_rate in ("24000\n", "24000\x00", sys.maxsize + 1, str(sys.maxsize + 1)):
        with pytest.raises(ValueError):
            m_spec._parse_rate(bad_rate)
    for bad_cli in (["clip.pcm\x00"], ["clip.pcm\n"], ["clip.pcm", "24000\n"], ["clip.pcm", str(sys.maxsize + 1)]):
        with pytest.raises(ValueError):
            m_spec._parse_cli_args(bad_cli)
    for bad_path in (f"{clip}\x00", f"{clip}\n", f"{clip}\x7f"):
        with pytest.raises(ValueError):
            m_spec._load_pcm16(bad_path)
    assert len(m_spec._load_pcm16(clip)) == 200


def test_v2v_wer_scoring():
    mod = _load("whisper_loop_local_v2v_probe")
    ref = "And so my fellow Americans ask not"
    assert mod._wer(ref, "And so, my fellow Americans, ask not!") == 0.0
    # cycle 775 degraded transcript: 2 substitutions + 1 insertion over 7 words
    assert mod._wer(ref, "And so am I fellow America ask not!") == round(3 / 7, 4)
    assert mod._wer("", "anything") is None and mod._wer(None, "x") is None
    assert mod._wer(ref, None) == 1.0
    assert mod._wer(ref, "x" * 100000) == 1.0  # bounded input
