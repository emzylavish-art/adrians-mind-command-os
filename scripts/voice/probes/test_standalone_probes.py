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
