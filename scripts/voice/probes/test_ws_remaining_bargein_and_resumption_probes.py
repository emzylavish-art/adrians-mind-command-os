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


def test_cycle565_acoustic_bargein_and_pre_tts_resumption_guards(tmp_path):
    ab = _load(
        "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py",
        "probe_acoustic_bargein_565",
    )
    pt = _load(
        "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py",
        "probe_pre_tts_resumption_565",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())
    arr = np.ones(320, dtype=np.float32)

    with pytest.raises(ValueError, match="finite"):
        ab._validate_finite("echo_db", 10**400, allow_negative=True)
    with pytest.raises(ValueError, match="overflow"):
        ab._load_clip_16k_f32(clip, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        ab._load_clip_16k_f32(clip, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(ab.run_case("bad", arr, None, echo_db=10000.0))
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(ab.run_case("bad", arr, None, echo_delay_ms=1e308))

    with pytest.raises(ValueError, match="finite"):
        pt._validate_finite(10**400, "rt60_ms")
    with pytest.raises(ValueError, match="overflow"):
        pt._load_slice_at_sr(clip, 16000, 0.0, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        pt._silence(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        pt._build_reverb_rir(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        pt._StreamingEchoPath(16000, 10000.0, 40.0, 400.0, seed=1)
    with pytest.raises(ValueError, match="wire_sr"):
        asyncio.run(pt.run_pre_tts_resumption_profile("bad", clip, clip, 10, 0.0, 0.0, 0.0))

    ab_src = (ROOT / "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py").read_text(encoding="utf-8")
    pt_src = (ROOT / "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py").read_text(encoding="utf-8")
    assert "(bytes, bytearray, memoryview)" in ab_src
    assert "(bytes, bytearray, memoryview)" in pt_src
    assert "clip1_path.is_file()" in ab_src
    assert "clip1.is_file()" in pt_src
    assert "max(0.0, (acoustic_inter_t - t2_speech_start_t) * 1000.0)" in ab_src
    assert "max(0.0, (t2_first_audio_t - t2_stt_final_t) * 1000.0)" in pt_src


def test_cycle566_remaining_bargein_overflow_memoryview_and_clock_guards(tmp_path: Path):
    hy = _load("scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py", "probe_hybrid_566")
    m3 = _load(
        "scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py",
        "probe_multiturn_3g_566",
    )
    mb = _load("scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py", "probe_multiturn_bargein_566")
    rp = _load(
        "scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py",
        "probe_reverb_phone_566",
    )
    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())
    missing = tmp_path / "missing.pcm"
    arr = np.ones(320, dtype=np.float32)

    with pytest.raises(ValueError, match="finite"):
        hy._validate_finite(10**400, "rt60_ms")
    with pytest.raises(ValueError, match="overflow"):
        hy._load_slice_at_sr(clip, 16000, 0.0, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        hy._silence(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        hy._StreamingEchoPath(16000, 10000.0, 40.0, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        hy._StreamingEchoPath(16000, -12.0, 40.0, 1e308)
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(hy.run_hybrid_bargein_profile("bad", missing, missing, 10, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(hy.run_hybrid_bargein_profile("bad", missing, missing, 16000, 0.0, 0.0, 0.0, echo_db=10000.0))

    with pytest.raises(ValueError, match="finite"):
        m3._validate_finite(10**400, "echo_db")
    with pytest.raises(ValueError, match="overflow"):
        m3._load_clip_f32(clip, 16000, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        m3._load_clip_f32(clip, 8000, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        m3.build_reverb_rir(16000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        m3.StreamingEchoPath(8000, -12.0, 1e308, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(m3.run_multiturn_case("bad", 16000, arr, arr, arr, echo_db=10000.0))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(m3.run_multiturn_case("bad", 10, arr, arr, arr))
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(m3.run_3g_case("p", "bad", 8000, arr, None, rt60_ms=1e308))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(m3.run_3g_case("p", "bad", 10, arr, None))

    with pytest.raises(ValueError, match="finite"):
        mb._validate_finite(10**400, "one_way_ms")
    with pytest.raises(ValueError, match="overflow"):
        mb._load_clip_at_sr(clip, 16000, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        mb._load_clip_at_sr(clip, 16000, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(mb.run_multiturn_profile("bad", missing, missing, 10, 0.0, 0.0, 0.0))

    with pytest.raises(ValueError, match="finite"):
        rp._validate_finite(10**400, "echo_db")
    with pytest.raises(ValueError, match="overflow"):
        rp._load_clip_f32(clip, 8000, max_secs=1e308)
    with pytest.raises(ValueError, match="overflow"):
        rp._load_clip_f32(clip, 8000, max_secs=0.1, pad_silence_s=1e308)
    with pytest.raises(ValueError, match="overflow"):
        rp.build_reverb_rir(8000, 1e308)
    with pytest.raises(ValueError, match="overflow"):
        rp.StreamingEchoPath(8000, 10000.0, 40.0, 400.0)
    with pytest.raises(ValueError, match="overflow"):
        asyncio.run(rp.run_case("p", "bad", 8000, arr, None, echo_delay_ms=1e308))
    with pytest.raises(ValueError, match="chunk size"):
        asyncio.run(rp.run_case("p", "bad", 10, arr, None))

    hy_src = (ROOT / "scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py").read_text(encoding="utf-8")
    m3_src = (ROOT / "scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py").read_text(encoding="utf-8")
    mb_src = (ROOT / "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py").read_text(encoding="utf-8")
    rp_src = (ROOT / "scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py").read_text(encoding="utf-8")
    for src in (hy_src, m3_src, mb_src, rp_src):
        assert "(bytes, bytearray, memoryview)" in src
        assert 'cast("B")' in src
        assert "clip1.is_file()" in src or "clip1_path.is_file()" in src
        assert ".exists()" not in src
    for src in (hy_src, m3_src, rp_src):
        assert "raw_bytes[: len(raw_bytes) & ~1]" in src
    assert "np.frombuffer(raw," not in hy_src
    assert "np.frombuffer(msg," not in m3_src
    assert "np.frombuffer(msg," not in rp_src
    assert "max(0.0, (t1_first_audio_t - t1_stt_final_t) * 1000.0)" in hy_src
    assert "max(0.0, (overlap_ack_t - overlap_send_t) * 1000.0)" in hy_src
    assert "max(0.0, (bargein2_inter_t - t3_speech_start_t) * 1000.0)" in m3_src
    assert "max(0.0, (acoustic_inter_t - t2_speech_start_t) * 1000.0)" in m3_src
    assert "max(0.0, (t1_first_audio_t - t1_stt_t) * 1000.0)" in mb_src
    assert "max(0.0, (interrupted_recv_t - bargein_sent_t) * 1000.0)" in mb_src
    assert "max(0.0, (turn2_first_audio_t - turn2_stt_final_t) * 1000.0)" in rp_src
def test_cycle632_reverb_phone_and_multiturn_3g_seed_name_profile_and_recv_done_guards():
    m3 = _load("scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py", "pm3_c632")
    rp = _load("scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py", "prp_c632")
    arr = np.zeros(320, dtype=np.float32)

    for mod in (m3, rp):
        for bad_seed in (-1, True, False, 1.5, "77"):
            with pytest.raises(ValueError, match="seed"):
                mod.build_reverb_rir(16000, 200.0, seed=bad_seed)
            with pytest.raises(ValueError, match="seed"):
                mod.StreamingEchoPath(16000, -12.0, 40.0, 200.0, seed=bad_seed)

    for bad_seed in (-1, True, False, 1.5, "148"):
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(m3.run_3g_case("3g", "case", 8000, arr, None, seed=bad_seed))

    for bad_str in ("", "   ", None, 123):
        with pytest.raises(ValueError, match="profile"):
            asyncio.run(m3.run_multiturn_case(bad_str, 8000, arr, arr, arr))
        with pytest.raises(ValueError, match="profile"):
            asyncio.run(m3.run_3g_case(bad_str, "case", 8000, arr, None))
        with pytest.raises(ValueError, match="name"):
            asyncio.run(m3.run_3g_case("3g", bad_str, 8000, arr, None))
        with pytest.raises(ValueError, match="profile"):
            asyncio.run(rp.run_case(bad_str, "case", 8000, arr, None))
        with pytest.raises(ValueError, match="name"):
            asyncio.run(rp.run_case("phone", bad_str, 8000, arr, None))

    for rel in (
        "scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "recv_done = asyncio.Event()" in src
        assert "recv_done.set()" in src
        assert "asyncio.FIRST_COMPLETED" in src
