from __future__ import annotations

import asyncio
import importlib.util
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


def test_standalone_probes_are_import_safe():
    for name in (
        "silero_vad_stop_probe",
        "vad_echo_guard_probe",
        "vad_false_start_probe",
        "llm_punctuation_probe",
        "make_gap_fixtures",
    ):
        mod = _load(name)
        assert mod is not None


def test_silero_vad_stop_probe_validation_and_silent_clip(tmp_path: Path):
    mod = _load("silero_vad_stop_probe")
    odd = tmp_path / "odd.pcm"
    odd.write_bytes(b"\x00\x01\x02")
    with pytest.raises(ValueError):
        mod._load_pcm24_to_16k(odd)

    empty = tmp_path / "empty.pcm"
    empty.write_bytes(b"")
    with pytest.raises(ValueError):
        mod._load_pcm24_to_16k(empty)

    with pytest.raises(ValueError):
        asyncio.run(mod.run(b"\x00\x01\x02", 0.2))
    with pytest.raises(ValueError):
        asyncio.run(mod.run(b"\x00" * 640, 0.0))
    with pytest.raises(ValueError):
        asyncio.run(mod.run_probe(odd, trail_ms=-1.0))

    # Silent clip should not crash on empty loud_indices
    silent = tmp_path / "silent.pcm"
    silent.write_bytes(b"\x00" * (480 * 2 * 10))
    res = asyncio.run(mod.run_probe(silent, trail_ms=100.0, stop_secs_list=(0.2,)))
    assert res["last_frame_over_400rms_ms"] is None
    assert res["by_stop_secs"]["0.2"]["turn_end_after_last_loud_ms"] is None


def test_vad_echo_guard_and_false_start_validation(tmp_path: Path):
    eg = _load("vad_echo_guard_probe")
    fs = _load("vad_false_start_probe")
    rng = np.random.default_rng(0)

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(b"\x00\x01\x02")
    with pytest.raises(ValueError):
        eg.load24(odd)
    with pytest.raises(ValueError):
        fs.load24(odd)

    with pytest.raises(ValueError):
        eg.pink(0, rng, 100.0)
    with pytest.raises(ValueError):
        eg.pink(320, rng, -5.0)
    with pytest.raises(ValueError):
        asyncio.run(eg.run_probe(mode="invalid_mode"))
    with pytest.raises(ValueError):
        asyncio.run(eg.onsets(np.array([0.0, np.nan, 1.0])))

    with pytest.raises(ValueError):
        fs.pink(0, rng)
    with pytest.raises(ValueError):
        fs.scale(np.array([1.0, np.inf]), 100.0)
    with pytest.raises(ValueError):
        fs.scale(np.array([1.0, 2.0]), -10.0)
    assert np.all(fs.scale(np.zeros(160), 300.0) == 0)
    with pytest.raises(ValueError):
        asyncio.run(fs.onsets(np.zeros(640, dtype=np.int16), 0.0))


def test_llm_punctuation_probe_extract_and_run_variants():
    mod = _load("llm_punctuation_probe")

    with pytest.raises(ValueError):
        mod.extract_reply("not-a-dict")
    with pytest.raises(ValueError):
        mod.extract_reply({"choices": []})
    with pytest.raises(ValueError):
        mod.extract_reply({"choices": [{"message": {"content": None}}]})
    assert mod.extract_reply({"choices": [{"message": {"content": "  Hi!  "}}]}) == "Hi!"

    class _FakeLLM:
        def __init__(self):
            self.resets = 0
            self.caches = []

        def reset(self):
            self.resets += 1

        def set_cache(self, val):
            self.caches.append(val)

        def create_chat_completion(self, messages, max_tokens, temperature):
            assert temperature == 0
            return {"choices": [{"message": {"content": f"reply:{messages[-1]['content']}"}}]}

    fake = _FakeLLM()
    res = mod.run_variants(fake, "Be concise.", ["hello", "hello!"], max_tokens=16)
    assert res == {"hello": "reply:hello", "hello!": "reply:hello!"}
    assert fake.resets == 2
    assert fake.caches == [None, None]

    with pytest.raises(ValueError):
        mod.run_variants(fake, "", ["hello"])
    with pytest.raises(ValueError):
        mod.run_variants(fake, "Be concise.", ["hello"], max_tokens=0)
    with pytest.raises(ValueError):
        mod.run_variants(fake, "Be concise.", ["   "])


def test_make_gap_fixtures_validation_and_build(tmp_path: Path):
    mod = _load("make_gap_fixtures")

    short = tmp_path / "short.pcm"
    short.write_bytes(b"\x00" * 100)
    with pytest.raises(ValueError):
        mod.build_gap_fixtures(short, tmp_path / "out")

    odd = tmp_path / "odd.pcm"
    odd.write_bytes(b"\x00" * (mod.MIN_FRAMES * mod.FRAME_BYTES + 1))
    with pytest.raises(ValueError):
        mod.build_gap_fixtures(odd, tmp_path / "out")

    src = tmp_path / "valid.pcm"
    src.write_bytes(b"\x01\x00" * (mod.MIN_FRAMES * 480))
    with pytest.raises(ValueError):
        mod.build_gap_fixtures(src, tmp_path / "out", gaps_ms=(15,))

    out_dir = tmp_path / "gaps"
    written = mod.build_gap_fixtures(src, out_dir, gaps_ms=(120, 200))
    assert [p.name for p in written] == ["gap120.pcm", "gap200.pcm"]
    # A(20f) + gap + B(20f) + gap + A(20f) + gap + B(20f) = 80 frames + 3*gap frames
    assert written[0].stat().st_size == (80 + 3 * 6) * mod.FRAME_BYTES
    assert written[1].stat().st_size == (80 + 3 * 10) * mod.FRAME_BYTES


def test_cycle554_standalone_probes_bool_overflow_iterable_and_cli_guards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    eg = _load("vad_echo_guard_probe")
    fs = _load("vad_false_start_probe")
    sv = _load("silero_vad_stop_probe")
    lp = _load("llm_punctuation_probe")
    mg = _load("make_gap_fixtures")
    rng = np.random.default_rng(0)

    # 1. vad_echo_guard_probe: bool audio, huge-int OverflowError, invalid rng, whitespace VS_GUARD
    with pytest.raises(ValueError):
        asyncio.run(eg.onsets(np.array([True, False, True])))
    with pytest.raises(ValueError):
        eg.pink(320, rng, 10**400)
    with pytest.raises(ValueError):
        eg.pink(320, None, 100.0)
    with pytest.raises(ValueError):
        asyncio.run(eg.run_probe(mode=123))
    monkeypatch.setenv("VS_GUARD", "   ")
    # Blank VS_GUARD falls back to "onetap" instead of raising unsupported mode "";
    # verify fallback reaches clip loading rather than rejecting mode "".
    with pytest.raises(FileNotFoundError):
        asyncio.run(eg.run_probe(mode=None, bot_clip=tmp_path / "missing.pcm"))

    # 2. vad_false_start_probe: bool audio, huge-int OverflowError, float64 overflow in scale(),
    #    and start_secs_list str/bytes/bool rejection
    with pytest.raises(ValueError):
        fs.scale(np.array([True, False]), 100.0)
    with pytest.raises(ValueError):
        fs.scale(np.array([1.0, -1.0]), 10**400)
    # Extreme finite float64 input must not overflow to inf/0 in scale()
    scaled_big = fs.scale(np.array([1e200, -1e200] * 80, dtype=np.float64), 1000.0)
    assert scaled_big.dtype == np.int16
    assert np.all(np.abs(scaled_big) == 1000)
    with pytest.raises(ValueError):
        fs.pink(320, object())
    with pytest.raises(ValueError):
        asyncio.run(fs.onsets(np.array([True, False] * 320), 0.1))
    with pytest.raises(ValueError):
        asyncio.run(fs.onsets(np.zeros(640, dtype=np.int16), 10**400))
    with pytest.raises(ValueError):
        asyncio.run(fs.run_probe(start_secs_list="0.2"))
    with pytest.raises(ValueError):
        asyncio.run(fs.run_probe(start_secs_list=(True,)))
    with pytest.raises(ValueError):
        asyncio.run(fs.run_probe(start_secs_list=(10**400,)))

    # 3. silero_vad_stop_probe: huge-int OverflowError, stop_secs_list str/bytes/bool/generator, CLI parser
    with pytest.raises(ValueError):
        asyncio.run(sv.run(b"\x00" * 640, 10**400))
    with pytest.raises(ValueError):
        asyncio.run(sv.run_probe(trail_ms=10**400))
    with pytest.raises(ValueError):
        asyncio.run(sv.run_probe(stop_secs_list="0.2"))
    with pytest.raises(ValueError):
        asyncio.run(sv.run_probe(stop_secs_list=(True,)))
    with pytest.raises(ValueError):
        sv._parse_trail_ms("nan")
    with pytest.raises(ValueError):
        sv._parse_trail_ms("-5")
    with pytest.raises(ValueError):
        sv._parse_trail_ms("   ")
    assert sv._parse_trail_ms("250.5") == 250.5
    silent = tmp_path / "silent.pcm"
    silent.write_bytes(b"\x00" * (480 * 2 * 10))
    res = asyncio.run(sv.run_probe(silent, trail_ms=100.0, stop_secs_list=(x for x in (0.2, 0.3))))
    assert set(res["by_stop_secs"].keys()) == {"0.2", "0.3"}

    # 4. llm_punctuation_probe: str/bytes variants, missing/non-callable llm hooks, generator variants
    class _MinimalLLM:
        reset = "not-callable"
        set_cache = 123

        def create_chat_completion(self, messages, max_tokens, temperature):
            return {"choices": [{"message": {"content": f"ok:{messages[-1]['content']}"}}]}

    with pytest.raises(ValueError):
        lp.run_variants(object(), "Be concise.", ["hello"])
    with pytest.raises(ValueError):
        lp.run_variants(_MinimalLLM(), "Be concise.", "hello")
    with pytest.raises(ValueError):
        lp.run_variants(_MinimalLLM(), "Be concise.", b"hello")
    gen_res = lp.run_variants(_MinimalLLM(), "Be concise.", (v for v in ("hi", "hi!")), max_tokens=8)
    assert gen_res == {"hi": "ok:hi", "hi!": "ok:hi!"}

    # 5. make_gap_fixtures: str/bytes gaps_ms (including b"\x14" == [20]), blank out_dir, generator gaps_ms
    src = tmp_path / "valid.pcm"
    src.write_bytes(b"\x01\x00" * (mg.MIN_FRAMES * 480))
    with pytest.raises(ValueError):
        mg.build_gap_fixtures(src, "   ", gaps_ms=(120,))
    with pytest.raises(ValueError):
        mg.build_gap_fixtures(src, tmp_path / "out", gaps_ms=b"\x14")
    with pytest.raises(ValueError):
        mg.build_gap_fixtures(src, tmp_path / "out", gaps_ms="120")
    gen_out = tmp_path / "gen_gaps"
    written = mg.build_gap_fixtures(src, gen_out, gaps_ms=(g for g in (120, 160)))
    assert [p.name for p in written] == ["gap120.pcm", "gap160.pcm"]


def test_cycle567_standalone_probes_memoryview_and_trail_overflow():
    import asyncio as _asyncio

    llm_mod = _load("llm_punctuation_probe")

    class _StubLLM:
        def create_chat_completion(self, **kwargs):
            return {"choices": [{"message": {"content": "ok"}}]}

    with pytest.raises(ValueError):
        llm_mod.run_variants(_StubLLM(), "sys", memoryview(b"abc"))

    gap_mod = _load("make_gap_fixtures")
    with pytest.raises(ValueError):
        gap_mod.build_gap_fixtures(gaps_ms=memoryview(b"\x14"))

    silero_mod = _load("silero_vad_stop_probe")
    with pytest.raises(ValueError):
        _asyncio.run(silero_mod.run_probe(trail_ms=1e308))
    with pytest.raises(ValueError):
        _asyncio.run(silero_mod.run_probe(stop_secs_list=memoryview(b"\x01")))

    fs_mod = _load("vad_false_start_probe")
    with pytest.raises(ValueError):
        _asyncio.run(fs_mod.run_probe(start_secs_list=memoryview(b"\x01")))
def test_cycle633_make_synth_pause_clip_import_safe_and_validated(tmp_path: Path):
    import types

    clip_script = ROOT / "scripts" / "voice" / "make_synth_pause_clip.py"
    spec = importlib.util.spec_from_file_location("_test_make_synth_pause_clip", clip_script)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)  # must be import-safe (no Piper load or file write)

    # silence validation
    assert len(mod.silence(0, 24000)) == 0
    assert len(mod.silence(250, 16000)) == 4000
    for bad_ms in (True, False, -1.0, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="ms"):
            mod.silence(bad_ms)
    for bad_sr in (True, False, 0, -24000, 24000.5):
        with pytest.raises(ValueError, match="target_sr"):
            mod.silence(100, bad_sr)

    class _FakeVoice:
        def __init__(self, chunks):
            self._chunks = chunks

        def synthesize(self, text: str):
            return list(self._chunks)

    # speak validation
    with pytest.raises(ValueError, match="synthesize"):
        mod.speak(object(), "hello")
    with pytest.raises(ValueError, match="text"):
        mod.speak(_FakeVoice([]), "   ")
    with pytest.raises(ValueError, match="no audio chunks"):
        mod.speak(_FakeVoice([]), "hello")
    with pytest.raises(ValueError, match="sample_rate"):
        mod.speak(_FakeVoice([types.SimpleNamespace(sample_rate=0, audio_int16_bytes=b"\x00\x01")]), "hello")
    with pytest.raises(ValueError, match="empty PCM"):
        mod.speak(_FakeVoice([types.SimpleNamespace(sample_rate=16000, audio_int16_bytes=b"\x01")]), "hello")

    # Happy path with resampling + single-sample edge case + build_synth_pause_clip
    pcm_chunk = np.array([1000, -1000, 500, -500], dtype=np.int16).tobytes()
    voice = _FakeVoice([types.SimpleNamespace(sample_rate=16000, audio_int16_bytes=pcm_chunk)])
    resampled = mod.speak(voice, "hello", target_sr=24000)
    assert resampled.dtype == np.float32 and len(resampled) == 6

    single = _FakeVoice([types.SimpleNamespace(sample_rate=16000, audio_int16_bytes=np.array([42], dtype=np.int16).tobytes())])
    one_out = mod.speak(single, "hi", target_sr=24000)
    assert one_out.dtype == np.float32 and len(one_out) == 2 and float(one_out[0]) == 42.0

    out_file = tmp_path / "nested" / "synth_pause.pcm"
    written_path, secs = mod.build_synth_pause_clip(
        out_file,
        voice=voice,
        target_sr=24000,
        lead_ms=10.0,
        gap_ms=20.0,
        tail_ms=10.0,
    )
    assert written_path == out_file
    assert out_file.is_file() and out_file.stat().st_size > 0
    assert secs >= 0.04

def test_cycle_651_standalone_vad_and_v2v_probe_guards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
):
    import json

    sv = _load("silero_vad_stop_probe")
    eg = _load("vad_echo_guard_probe")
    fs = _load("vad_false_start_probe")
    lp = _load("llm_punctuation_probe")
    v2v = _load("v2v_budget_probe")

    # 1. silero_vad_stop_probe: huge finite trail_ms capped by MAX_TRAIL_MS & non-iterable stop_secs_list
    with pytest.raises(ValueError, match="out of range"):
        asyncio.run(sv.run_probe(trail_ms=1e12))
    with pytest.raises(ValueError, match="iterable"):
        asyncio.run(sv.run_probe(stop_secs_list=123))  # type: ignore[arg-type]

    # 2. vad_echo_guard_probe: explicit mode whitespace stripping + whitespace-only rejection
    with pytest.raises(ValueError, match="unsupported VS_GUARD mode"):
        asyncio.run(eg.run_probe(mode="   "))
    with pytest.raises(FileNotFoundError):
        asyncio.run(eg.run_probe(mode="  onetap  ", bot_clip=tmp_path / "missing.pcm"))

    # 3. vad_false_start_probe: non-iterable start_secs_list raises ValueError
    with pytest.raises(ValueError, match="iterable"):
        asyncio.run(fs.run_probe(start_secs_list=None))  # type: ignore[arg-type]

    # 4. llm_punctuation_probe: non-iterable variants raises ValueError
    class _StubLLM:
        def create_chat_completion(self, **kwargs):
            return {"choices": [{"message": {"content": "ok"}}]}

    with pytest.raises(ValueError, match="iterable"):
        lp.run_variants(_StubLLM(), "Be concise.", 123)  # type: ignore[arg-type]

    # 5. v2v_budget_probe: main() catches scripted_self_check() exceptions and emits structured FAIL JSON
    def _boom():
        raise RuntimeError("adapter exploded")

    monkeypatch.setattr(v2v, "scripted_self_check", _boom)
    monkeypatch.setattr(v2v, "last_network", lambda: None)
    rc = v2v.main()
    assert rc == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["probe"] == "v2v_budget"
    assert payload["status"] == "FAIL"
    assert "RuntimeError: adapter exploded" in payload["error"]


def test_cycle654_fixture_builders_bounds_and_path_guards(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
    """Cycle 654: make_gap_fixtures and make_synth_pause_clip enforce bounds, path types, and CLI errors."""
    import importlib.util
    import types
    import numpy as np

    # 1. make_gap_fixtures guards
    mg = _load("make_gap_fixtures")
    src = tmp_path / "clip.pcm"
    src.write_bytes(b"\x00\x01" * (mg.MIN_FRAMES * (mg.FRAME_BYTES // 2)))

    with pytest.raises(ValueError, match="src_path"):
        mg.build_gap_fixtures(None, tmp_path / "out")  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="src_path"):
        mg.build_gap_fixtures("   ", tmp_path / "out")
    with pytest.raises(ValueError, match="out_dir"):
        mg.build_gap_fixtures(src, 123)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="iterable"):
        mg.build_gap_fixtures(src, tmp_path / "out", gaps_ms=120)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="exceeds maximum"):
        mg.build_gap_fixtures(src, tmp_path / "out", gaps_ms=(mg.MAX_GAP_MS + 20,))
    with pytest.raises(ValueError, match="exceeds maximum"):
        mg.build_gap_fixtures(src, tmp_path / "out", gaps_ms=tuple(20 * (i + 1) for i in range(mg.MAX_GAPS + 1)))
    with pytest.raises(ValueError, match="duplicate gap_ms"):
        mg.build_gap_fixtures(src, tmp_path / "out", gaps_ms=(120, 120))
    # CLI extra args returns exit code 2
    assert mg.main(["dir1", "dir2"]) == 2
    assert "usage:" in capsys.readouterr().err

    # 2. make_synth_pause_clip guards
    clip_script = ROOT / "scripts" / "voice" / "make_synth_pause_clip.py"
    spec = importlib.util.spec_from_file_location("_test_make_synth_pause_clip_c654", clip_script)
    assert spec is not None and spec.loader is not None
    mc = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mc)

    with pytest.raises(ValueError, match="out of range"):
        mc.silence(mc.MAX_SILENCE_MS + 1.0)
    with pytest.raises(ValueError, match="out of range"):
        mc.silence(10.0, target_sr=mc.MAX_SAMPLE_RATE + 1)

    class _Voice:
        def __init__(self, chunks):
            self._chunks = chunks

        def synthesize(self, text):
            return self._chunks

    with pytest.raises(ValueError, match="out of range"):
        mc.speak(_Voice([types.SimpleNamespace(sample_rate=mc.MAX_SAMPLE_RATE + 1, audio_int16_bytes=b"\x01\x00")]), "hi")
    with pytest.raises(ValueError, match="exceeds maximum"):
        big = b"\x01\x00" * ((mc.MAX_PCM_BYTES // 2) + 1)
        mc.speak(_Voice([types.SimpleNamespace(sample_rate=16000, audio_int16_bytes=big)]), "hi")
    with pytest.raises(ValueError, match="out_path"):
        mc.build_synth_pause_clip(None, voice=_Voice([types.SimpleNamespace(sample_rate=16000, audio_int16_bytes=np.array([1, 2], dtype=np.int16).tobytes())]))  # type: ignore[arg-type]


def test_cycle722_fixture_builders_control_char_streaming_and_output_guards(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
):
    """Cycle 722: make_synth_pause_clip & make_gap_fixtures enforce control-char/path/target, streaming, and output-size bounds."""
    import importlib.util
    import itertools
    import types
    import numpy as np

    # 1. make_gap_fixtures hardening
    mg = _load("make_gap_fixtures")
    src = tmp_path / "clip.pcm"
    src.write_bytes(b"\x00\x01" * (mg.MIN_FRAMES * (mg.FRAME_BYTES // 2)))

    with pytest.raises(ValueError, match="control characters"):
        mg.build_gap_fixtures(str(src) + "\x00", tmp_path / "out")
    with pytest.raises(ValueError, match="control characters"):
        mg.build_gap_fixtures(src, str(tmp_path / "out") + "\n")
    with pytest.raises(ValueError, match="maximum length"):
        mg.build_gap_fixtures(src, "a" * (mg.MAX_PATH_CHARS + 1))

    # Infinite generator fails lazily at MAX_GAPS without hanging/OOM
    with pytest.raises(ValueError, match="exceeds maximum"):
        mg.build_gap_fixtures(src, tmp_path / "out", gaps_ms=itertools.count(20, 20))

    # out_dir pointing to an existing regular file is rejected cleanly
    file_as_dir = tmp_path / "not_a_dir"
    file_as_dir.write_bytes(b"x")
    with pytest.raises(ValueError, match="not a directory"):
        mg.build_gap_fixtures(src, file_as_dir, gaps_ms=(120,))

    # Existing directory at target fixture filename is rejected cleanly
    out_dir = tmp_path / "gaps_out"
    (out_dir / "gap120.pcm").mkdir(parents=True)
    with pytest.raises(ValueError, match="not a regular file"):
        mg.build_gap_fixtures(src, out_dir, gaps_ms=(120,))

    # Aggregate output size cap rejects oversized batch before reading/writing
    oversized_gaps = tuple(mg.MAX_GAP_MS - 20 * i for i in range(20))
    with pytest.raises(ValueError, match="total fixture output"):
        mg.build_gap_fixtures(src, tmp_path / "big_out", gaps_ms=oversized_gaps)

    # 2. make_synth_pause_clip hardening
    clip_script = ROOT / "scripts" / "voice" / "make_synth_pause_clip.py"
    spec = importlib.util.spec_from_file_location("_test_make_synth_pause_clip_c722", clip_script)
    assert spec is not None and spec.loader is not None
    mc = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mc)

    class _Voice:
        def __init__(self, fn):
            self._fn = fn

        def synthesize(self, text):
            return self._fn(text)

    ok_chunk = types.SimpleNamespace(sample_rate=16000, audio_int16_bytes=np.array([1, 2, 3, 4], dtype=np.int16).tobytes())

    # Path control-char, length, and directory-target guards
    with pytest.raises(ValueError, match="control characters"):
        mc.build_synth_pause_clip(str(tmp_path / "bad\x00.pcm"), voice=_Voice(lambda _t: [ok_chunk]))
    with pytest.raises(ValueError, match="maximum length"):
        mc.build_synth_pause_clip("a" * (mc.MAX_PATH_CHARS + 1), voice=_Voice(lambda _t: [ok_chunk]))
    existing_dir = tmp_path / "dir_target"
    existing_dir.mkdir()
    with pytest.raises(ValueError, match="not a regular file"):
        mc.build_synth_pause_clip(existing_dir, voice=_Voice(lambda _t: [ok_chunk]))
    file_parent = tmp_path / "file_parent"
    file_parent.write_bytes(b"x")
    with pytest.raises(ValueError, match="parent exists and is not a directory"):
        mc.build_synth_pause_clip(file_parent / "clip.pcm", voice=_Voice(lambda _t: [ok_chunk]))

    # Text length and control-char guards
    with pytest.raises(ValueError, match="exceeds maximum"):
        mc.speak(_Voice(lambda _t: [ok_chunk]), "x" * (mc.MAX_TEXT_CHARS + 1))
    with pytest.raises(ValueError, match="control characters"):
        mc.speak(_Voice(lambda _t: [ok_chunk]), "hello\x00world")

    # Streaming chunk-count guard stops infinite generator without OOM
    def _infinite_chunks(_text):
        while True:
            yield ok_chunk

    with pytest.raises(ValueError, match="maximum chunk count"):
        mc.speak(_Voice(_infinite_chunks), "hi")

    # Combined PCM output size cap
    half_plus = b"\x01\x00" * ((mc.MAX_PCM_BYTES // 4) + 100)
    big_chunk = types.SimpleNamespace(sample_rate=24000, audio_int16_bytes=half_plus)
    with pytest.raises(ValueError, match="combined PCM"):
        mc.build_synth_pause_clip(tmp_path / "too_big.pcm", voice=_Voice(lambda _t: [big_chunk]), target_sr=24000)

    # Atomic happy path + CLI extra args exit code 2
    out_ok = tmp_path / "atomic_ok.pcm"
    written, secs = mc.build_synth_pause_clip(out_ok, voice=_Voice(lambda _t: [ok_chunk]), target_sr=16000)
    assert written == out_ok and out_ok.is_file() and secs > 0
    assert mc.main(["a.pcm", "b.pcm"]) == 2
    assert "usage:" in capsys.readouterr().err


def test_cycle730_llm_punctuation_mapping_bounds_and_control_char_guards(monkeypatch, capsys):
    """Cycle 730: llm_punctuation_probe accepts Mapping/Sequence responses, rejects control chars and oversized max_tokens, and redacts secrets in errors."""
    import sys
    import types

    mod = _load("llm_punctuation_probe")

    # MappingProxyType + tuple choices accepted by extract_reply
    ro_resp = types.MappingProxyType({
        "choices": (types.MappingProxyType({"message": types.MappingProxyType({"content": "  Yes.  "})}),)
    })
    assert mod.extract_reply(ro_resp) == "Yes."
    # str/bytes choices rejected even though they are Sequence
    with pytest.raises(ValueError):
        mod.extract_reply({"choices": "abc"})
    with pytest.raises(ValueError):
        mod.extract_reply({"choices": b"abc"})

    class _FakeLLM:
        def create_chat_completion(self, messages, max_tokens, temperature):
            return ro_resp

    fake = _FakeLLM()
    # Multiline system_prompt allowed (\n, \t), NUL/control chars rejected
    assert mod.run_variants(fake, "Line 1\n\tLine 2", ["Hello?"]) == {"Hello?": "Yes."}
    for bad_prompt in ("bad\x00prompt", "bad\x1bprompt", "bad\x7fprompt"):
        with pytest.raises(ValueError):
            mod.run_variants(fake, bad_prompt, ["Hello?"])
    for bad_var in ("hi\x00there", "hi\x07bell", "hi\x7fdel"):
        with pytest.raises(ValueError):
            mod.run_variants(fake, "Be concise.", [bad_var])
    with pytest.raises(ValueError):
        mod.run_variants(fake, "Be concise.", ["Hello?"], max_tokens=sys.maxsize + 1)

    # main() redacts secrets from exception strings
    secret = "xai-cycle730-secret-token-99999"
    monkeypatch.setenv("XAI_VOICE_API_KEY", secret)
    fake_local_llm = types.ModuleType("local_llm")
    fake_local_llm.SYSTEM = "Be concise."
    fake_local_llm.model_available = lambda: True
    fake_local_llm.load_llm = lambda: (_ for _ in ()).throw(RuntimeError(f"boom {secret}"))
    monkeypatch.setitem(sys.modules, "local_llm", fake_local_llm)
    assert mod.main() == 1
    out = capsys.readouterr().out
    assert secret not in out
    assert "[REDACTED]" in out


def test_cycle737_standalone_vad_probes_maxsize_path_and_control_char_guards(
    monkeypatch: pytest.MonkeyPatch,
):
    """Cycle 737: vad_echo_guard, vad_false_start & silero_vad_stop enforce sys.maxsize, path/control-char, and float64 overflow guards."""
    import sys

    eg = _load("vad_echo_guard_probe")
    fs = _load("vad_false_start_probe")
    sv = _load("silero_vad_stop_probe")
    rng = np.random.default_rng(0)

    class _BytesPathLike:
        def __fspath__(self):
            return b"/tmp/clip.pcm"

    huge_obj = np.array([10**400], dtype=object)

    # 1. vad_echo_guard_probe: _validate_1d_audio overflow, load24 path guards, pink maxsize, mode/env control chars
    with pytest.raises(ValueError, match="numeric 1D array"):
        eg._validate_1d_audio(huge_obj)
    for bad_path in (None, 123, b"/tmp/a.pcm", _BytesPathLike(), "", "   ", "/tmp/bad\x00.pcm", "/tmp/bad\n.pcm"):
        with pytest.raises(ValueError, match="path"):
            eg.load24(bad_path)
    with pytest.raises(ValueError, match="positive int"):
        eg.pink(sys.maxsize + 1, rng, 100.0)
    with pytest.raises(ValueError, match="unsupported VS_GUARD mode"):
        asyncio.run(eg.run_probe(mode="onetap\n"))
    monkeypatch.setenv("VS_GUARD", "nlms\n")
    with pytest.raises(ValueError, match="unsupported VS_GUARD mode"):
        asyncio.run(eg.run_probe(mode=None))
    monkeypatch.delenv("VS_GUARD", raising=False)

    # 2. vad_false_start_probe: _validate_1d_audio overflow, load24 path guards, pink maxsize
    with pytest.raises(ValueError, match="numeric 1D array"):
        fs._validate_1d_audio(huge_obj)
    for bad_path in (None, 123, b"/tmp/a.pcm", _BytesPathLike(), "", "   ", "/tmp/bad\x00.pcm", "/tmp/bad\r.pcm"):
        with pytest.raises(ValueError, match="path"):
            fs.load24(bad_path)
    with pytest.raises(ValueError, match="positive int"):
        fs.pink(sys.maxsize + 1, rng)

    # 3. silero_vad_stop_probe: _parse_trail_ms control chars, _load_pcm24_to_16k path guards
    for bad_trail in ("250\n", "250\x00", "\t100", b"250"):
        with pytest.raises(ValueError, match="trail_ms"):
            sv._parse_trail_ms(bad_trail)
    for bad_path in (None, 123, b"/tmp/a.pcm", _BytesPathLike(), "", "   ", "/tmp/bad\x00.pcm", "/tmp/bad\n.pcm"):
        with pytest.raises(ValueError, match="path"):
            sv._load_pcm24_to_16k(bad_path)
