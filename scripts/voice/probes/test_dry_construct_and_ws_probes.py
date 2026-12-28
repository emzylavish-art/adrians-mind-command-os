"""Regression tests for scripts/voice/dry_construct_all.py and core pipecat_ws_* probes."""

from __future__ import annotations

import asyncio
import importlib.util
import math
import os
import sys
import types
from pathlib import Path

import numpy as np
import pytest

PROBES_DIR = Path(__file__).resolve().parent
ROOT = PROBES_DIR.parents[2]
if str(PROBES_DIR) not in sys.path:
    sys.path.insert(0, str(PROBES_DIR))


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


def test_cycle586_ws_probes_teardown_cancels_tasks_preserves_error_and_ignores_bad_json(tmp_path, monkeypatch):
    """Verify loopback, phone, and multiturn WS probes cancel bargein/sender/server tasks on failure,
    preserve the original exception instead of masking it during teardown, and survive malformed/non-dict JSON."""
    lb = _load_mod("test_ws_loopback_586", "scripts/voice/probes/pipecat_ws_loopback_probe.py")
    ph = _load_mod("test_ws_phone_586", "scripts/voice/probes/pipecat_ws_phone_probe.py")
    mt = _load_mod("test_ws_multiturn_586", "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py")

    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())

    class _FakeTransport:
        def __init__(self):
            self.cb = None

        def event_handler(self, name):
            def _dec(fn):
                if name == "on_websocket_ready":
                    self.cb = fn
                return fn
            return _dec

    class _FakeWorker:
        def __init__(self, fail_queue=False):
            self.fail_queue = fail_queue
            self.queued = []

        async def queue_frame(self, frame):
            self.queued.append(frame)
            if self.fail_queue:
                raise RuntimeError("teardown queue boom")

    class _FakeRunner:
        def __init__(self, transport, *, hang_forever=True):
            self._transport = transport
            self._hang_forever = hang_forever
            self.cancelled = False

        async def add_workers(self, _w):
            return None

        async def run(self):
            if self._transport.cb is not None:
                await self._transport.cb(self._transport)
            if self._hang_forever:
                try:
                    await asyncio.sleep(60.0)
                except asyncio.CancelledError:
                    self.cancelled = True
                    raise

    class _FakeWS:
        def __init__(self, frames, *, raise_after=None):
            self._frames = list(frames)
            self._raise_after = raise_after
            self.sent = []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def send(self, payload):
            self.sent.append(payload)

        async def recv(self):
            if self._frames:
                return self._frames.pop(0)
            if self._raise_after is not None:
                raise self._raise_after
            await asyncio.sleep(60.0)

    def _patch_mod(mod, ws_factory, *, fail_queue=False):
        tr = _FakeTransport()
        wk = _FakeWorker(fail_queue=fail_queue)
        rn = _FakeRunner(tr, hang_forever=True)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, None, wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_factory())
        return rn, wk

    # 1) Loopback: recv raises ValueError after audio triggers bargein_task; teardown queue_frame also fails.
    # Original ValueError must be preserved and server_task cancelled.
    rn_lb, _ = _patch_mod(
        lb,
        lambda: _FakeWS([b"\x00\x01" * 160], raise_after=ValueError("ws recv boom")),
        fail_queue=True,
    )
    with pytest.raises(ValueError, match="ws recv boom"):
        asyncio.run(lb.run_one_ws_trial(np.zeros(640, dtype=np.int16).tobytes(), bargein_after_ms=5000.0))
    assert rn_lb.cancelled is True

    # 2) Phone probe: malformed JSON & non-dict JSON ignored, then recv raises ValueError -> preserved & cleaned up.
    rn_ph, _ = _patch_mod(
        ph,
        lambda: _FakeWS(
            ["not-json", "[1, 2, 3]", b"\x00\x01" * 160],
            raise_after=ValueError("phone recv boom"),
        ),
        fail_queue=True,
    )
    with pytest.raises(ValueError, match="phone recv boom"):
        asyncio.run(ph.run_profile("t1", clip, 8000, 0.0, 0.0, 0.0, 5000.0))
    assert rn_ph.cancelled is True

    # 3) Multiturn probe: malformed/non-dict JSON + recv error -> original error preserved & server_task cancelled.
    rn_mt, _ = _patch_mod(
        mt,
        lambda: _FakeWS(
            ["{bad", '"just-a-string"', b"\x00\x01" * 160],
            raise_after=ValueError("multiturn recv boom"),
        ),
        fail_queue=True,
    )
    with pytest.raises(ValueError, match="multiturn recv boom"):
        asyncio.run(mt.run_multiturn_profile("m1", clip, clip, 8000, 0.0, 0.0, 0.0, 5000.0, 50.0))
    assert rn_mt.cancelled is True

    # 4) Loopback normal ConnectionClosed exits cleanly with bargein_id correlation in _fire_bargein.
    ws_ok = _FakeWS(
        [
            "not-json",
            "123",
            b"\x00\x01" * 160,
            '{"type": "interrupted", "id": "wrong-id"}',
            '{"type": "interrupted", "id": "bi-loopback"}',
        ],
        raise_after=lb.websockets.exceptions.ConnectionClosed(None, None),
    )
    rn_ok, _ = _patch_mod(lb, lambda: ws_ok, fail_queue=False)
    # Runner finishes when EndFrame is queued
    orig_add = rn_ok.add_workers
    end_ev = asyncio.Event()

    async def _queue_done(frame):
        end_ev.set()

    async def _run_wait():
        if rn_ok._transport.cb is not None:
            await rn_ok._transport.cb(rn_ok._transport)
        await end_ev.wait()

    rn_ok.run = _run_wait
    # Patch worker on this call to set end_ev
    tr2 = _FakeTransport()
    wk2 = _FakeWorker(fail_queue=False)
    wk2.queue_frame = _queue_done
    rn_ok._transport = tr2
    monkeypatch.setattr(lb, "build_ws_worker", lambda **_kw: (tr2, None, wk2))
    res = asyncio.run(lb.run_one_ws_trial(np.zeros(320, dtype=np.int16).tobytes(), bargein_after_ms=10.0))
    assert res["ok"] is True
    assert res["ws_json_types"] == ["interrupted", "interrupted"]


def test_cycle587_bargein_resumption_and_mode_switch_probes_teardown_and_json_guards(monkeypatch, tmp_path):
    """Verify hybrid_bargein, rapid_multi_bargein, pre_tts_resumption, bargein_to_resumption, and mode_switch
    cancel sibling tasks & server_task on error, preserve the original exception when teardown fails,
    cancel hybrid overlap_task on exit, and ignore malformed/non-dict JSON frames."""
    import asyncio
    import importlib
    import numpy as np

    hb = importlib.import_module("pipecat_ws_hybrid_bargein_probe")
    rm = importlib.import_module("pipecat_ws_rapid_multi_bargein_probe")
    pt = importlib.import_module("pipecat_ws_pre_tts_resumption_probe")
    b2r = importlib.import_module("pipecat_ws_bargein_to_resumption_probe")
    ms = importlib.import_module("pipecat_ws_mode_switch_probe")

    clip = tmp_path / "c.pcm"
    clip.write_bytes(np.zeros(24000 * 3, dtype=np.int16).tobytes())

    class _FakeTransport:
        def __init__(self):
            self.cb = None

        def event_handler(self, _name):
            def _dec(fn):
                self.cb = fn
                return fn
            return _dec

    class _FakeWorker:
        def __init__(self, fail_queue=False):
            self.fail_queue = fail_queue
            self.queued = []

        async def queue_frame(self, frame):
            self.queued.append(frame)
            if self.fail_queue:
                raise RuntimeError("teardown queue boom")

    class _FakeRunner:
        def __init__(self, transport):
            self._transport = transport
            self.cancelled = False

        async def add_workers(self, _w):
            return None

        async def run(self):
            if self._transport.cb is not None:
                await self._transport.cb(self._transport)
            try:
                await asyncio.sleep(60.0)
            except asyncio.CancelledError:
                self.cancelled = True
                raise

    class _FakeWS:
        def __init__(self, frames, *, raise_after=None):
            self._frames = list(frames)
            self._raise_after = raise_after
            self.sent = []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def send(self, payload):
            self.sent.append(payload)

        async def recv(self):
            if self._frames:
                return self._frames.pop(0)
            if self._raise_after is not None:
                raise self._raise_after
            await asyncio.sleep(60.0)

    def _patch(mod, ws_factory, *, fail_queue=True):
        tr = _FakeTransport()
        wk = _FakeWorker(fail_queue=fail_queue)
        rn = _FakeRunner(tr)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, None, wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_factory())
        return rn, wk

    # 1) Hybrid bargein: triggers overlap_task via acoustic interrupted, ignores bad/non-dict JSON,
    #    then raises ValueError -> overlap_task & server_task cancelled, ValueError preserved despite fail_queue.
    rn_hb, _ = _patch(
        hb,
        lambda: _FakeWS(
            [
                "{bad",
                "[1, 2]",
                '{"type": "stt.final", "text": "one"}',
                '{"type": "stt.final", "text": "two"}',
                '{"type": "interrupted", "source": "acoustic_bargein"}',
            ],
            raise_after=ValueError("hybrid recv boom"),
        ),
    )
    with pytest.raises(ValueError, match="hybrid recv boom"):
        asyncio.run(hb.run_hybrid_bargein_profile("h1", clip, clip, 8000, 0.0, 0.0, 0.0, overlap_delay_ms=5000.0))
    assert rn_hb.cancelled is True

    # 2) Rapid multi-bargein: bad/non-dict JSON ignored, ValueError preserved & server_task cancelled.
    rn_rm, _ = _patch(
        rm,
        lambda: _FakeWS(["not-json", "42", b"\x00\x01" * 160], raise_after=ValueError("rapid recv boom")),
    )
    with pytest.raises(ValueError, match="rapid recv boom"):
        asyncio.run(rm.run_rapid_multi_bargein_profile("r1", clip, clip, 8000, 0.0, 0.0, 0.0))
    assert rn_rm.cancelled is True

    # 3) Pre-TTS resumption: bad/non-dict JSON ignored, ValueError preserved & server_task cancelled.
    rn_pt, _ = _patch(
        pt,
        lambda: _FakeWS(["{oops", '"str"', b"\x00\x01" * 160], raise_after=ValueError("pre_tts recv boom")),
    )
    with pytest.raises(ValueError, match="pre_tts recv boom"):
        asyncio.run(pt.run_pre_tts_resumption_profile("p1", clip, clip, 8000, 0.0, 0.0, 0.0))
    assert rn_pt.cancelled is True

    # 4) Barge-in to resumption: bad/non-dict JSON ignored, ValueError preserved & server_task cancelled.
    rn_b2r, _ = _patch(
        b2r,
        lambda: _FakeWS(["bad", "null", b"\x00\x01" * 160], raise_after=ValueError("b2r recv boom")),
    )
    with pytest.raises(ValueError, match="b2r recv boom"):
        asyncio.run(b2r.run_bargein_to_resumption_profile("b1", clip, clip, 8000, 0.0, 0.0, 0.0))
    assert rn_b2r.cancelled is True

    # 5) Mode switch: bad/non-dict JSON ignored (previously unguarded json.loads), ValueError preserved & server_task cancelled.
    rn_ms, _ = _patch(
        ms,
        lambda: _FakeWS(["{not-json", "[1]", b"\x00\x01" * 160], raise_after=ValueError("mode_switch recv boom")),
    )
    with pytest.raises(ValueError, match="mode_switch recv boom"):
        asyncio.run(ms.run_mode_switch_profile("m1", clip, clip, 8000, 0.0, 0.0, 0.0))
    assert rn_ms.cancelled is True


def test_cycle588_acoustic_bargein_probes_teardown_and_json_guards(monkeypatch):
    """Verify the 5 acoustic barge-in pipecat_ws probes (6 runner functions) ignore malformed/non-dict JSON,
    propagate receiver errors instead of swallowing them, cancel recv_task & server_task on sender error,
    preserve original errors when queue_frame(EndFrame()) raises, and exit cleanly on ConnectionClosed."""
    import asyncio
    import importlib
    import numpy as np
    import websockets

    ac = importlib.import_module("pipecat_ws_acoustic_bargein_probe")
    rv = importlib.import_module("pipecat_ws_reverb_phone_acoustic_bargein_probe")
    fg = importlib.import_module("pipecat_ws_4g_louder_reverb_acoustic_bargein_probe")
    m3 = importlib.import_module("pipecat_ws_multiturn_3g_acoustic_bargein_probe")
    ha = importlib.import_module("pipecat_ws_handoff_ambient_acoustic_bargein_probe")

    clip = np.zeros(1600, dtype=np.float32)

    class _FakeTransport:
        def __init__(self):
            self.cb = None

        def event_handler(self, _name):
            def _dec(fn):
                self.cb = fn
                return fn
            return _dec

    class _FakeWorker:
        def __init__(self, fail_queue=True):
            self.fail_queue = fail_queue
            self.queued = []

        async def queue_frame(self, frame):
            self.queued.append(frame)
            if self.fail_queue:
                raise RuntimeError("teardown queue boom")

    class _FakeRunner:
        def __init__(self, transport):
            self._transport = transport
            self.cancelled = False

        async def add_workers(self, _w):
            return None

        async def run(self):
            if self._transport.cb is not None:
                await self._transport.cb(self._transport)
            try:
                await asyncio.sleep(60.0)
            except asyncio.CancelledError:
                self.cancelled = True
                raise

    class _FakePipeline:
        _processors = []
        processors = []

    class _FakeWS:
        def __init__(self, frames, *, raise_after=None, send_exc=None):
            self._frames = list(frames)
            self._raise_after = raise_after
            self._send_exc = send_exc
            self.sent = []
            self.recv_cancelled = False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def send(self, payload):
            self.sent.append(payload)
            if self._send_exc is not None:
                await asyncio.sleep(0)
                raise self._send_exc

        def __aiter__(self):
            return self

        async def __anext__(self):
            if self._frames:
                return self._frames.pop(0)
            if self._raise_after is not None:
                exc = self._raise_after
                self._raise_after = None
                raise exc
            try:
                await asyncio.sleep(60.0)
            except asyncio.CancelledError:
                self.recv_cancelled = True
                raise
            raise StopAsyncIteration

    def _patch(mod, ws_inst, *, fail_queue=True):
        tr = _FakeTransport()
        wk = _FakeWorker(fail_queue=fail_queue)
        rn = _FakeRunner(tr)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, _FakePipeline(), wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_inst)
        return rn, wk

    # 1) acoustic_bargein: bad/non-dict JSON ignored, receiver ValueError propagated & server_task cancelled
    ws1 = _FakeWS(["{bad", "[1, 2]", "42", b"\x00\x01" * 160], raise_after=ValueError("acoustic recv boom"))
    rn1, _ = _patch(ac, ws1)
    with pytest.raises(ValueError, match="acoustic recv boom"):
        asyncio.run(ac.run_case("a1", clip, clip))
    assert rn1.cancelled is True

    # 2) reverb_phone: sender error cancels recv_task & server_task, preserves sender ValueError despite fail_queue
    ws2 = _FakeWS(["not-json", '"str"'], send_exc=ValueError("reverb send boom"))
    rn2, _ = _patch(rv, ws2)
    with pytest.raises(ValueError, match="reverb send boom"):
        asyncio.run(rv.run_case("p1", "r1", 8000, clip, clip))
    assert ws2.recv_cancelled is True
    assert rn2.cancelled is True

    # 3) 4g_louder_reverb: bad/non-dict JSON ignored, receiver ValueError propagated & server_task cancelled
    ws3 = _FakeWS(["{oops", "null"], raise_after=ValueError("4g recv boom"))
    rn3, _ = _patch(fg, ws3)
    with pytest.raises(ValueError, match="4g recv boom"):
        asyncio.run(fg.run_case("p1", "f1", 8000, clip, clip))
    assert rn3.cancelled is True

    # 4a) multiturn_3g.run_multiturn_case: bad/non-dict JSON ignored, receiver ValueError propagated
    ws4a = _FakeWS(["{bad", "[3]"], raise_after=ValueError("mt recv boom"))
    rn4a, _ = _patch(m3, ws4a)
    with pytest.raises(ValueError, match="mt recv boom"):
        asyncio.run(m3.run_multiturn_case("p1", 8000, clip, clip, clip))
    assert rn4a.cancelled is True

    # 4b) multiturn_3g.run_3g_case: bad/non-dict JSON ignored, receiver ValueError propagated
    ws4b = _FakeWS(["{bad", "123"], raise_after=ValueError("3g recv boom"))
    rn4b, _ = _patch(m3, ws4b)
    with pytest.raises(ValueError, match="3g recv boom"):
        asyncio.run(m3.run_3g_case("p1", "c1", 8000, clip, clip))
    assert rn4b.cancelled is True

    # 5) handoff_ambient: ConnectionClosed on receiver exits cleanly without hanging, bad JSON ignored
    ws5 = _FakeWS(
        ["{bad", "[1]", "true"],
        raise_after=websockets.exceptions.ConnectionClosed(None, None),
    )
    rn5, _ = _patch(ha, ws5, fail_queue=True)
    res5 = asyncio.run(ha.run_multiturn_net_case("p1", 8000, clip, clip, clip))
    assert isinstance(res5, dict)
    assert rn5.cancelled is True


def test_cycle589_stress_wire_switch_reconnect_probes_teardown_and_json_guards(monkeypatch):
    """Cycle 589: stress, wire-switch, and reconnect probes guard JSON, cancel sibling tasks, and tear down cleanly."""
    import asyncio
    import numpy as np
    import websockets

    st_mod = _load_mod("c589_stress", "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py")
    mw_mod = _load_mod("c589_mw", "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py")
    hf_mod = _load_mod("c589_hf", "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py")
    rc_mod = _load_mod("c589_rc", "scripts/voice/probes/pipecat_ws_reconnect_probe.py")

    clip_f32 = np.zeros(320, dtype=np.float32)
    clip_pcm = b"\x00\x00" * 480

    class EchoCancelIn:
        frames = 0
        level_gated = 0
        level_unlocked_frames = 0
        suppressed = 0
        _aec_converged = False
        last_lag = None

        class _Guard:
            copies = 0

        guard = _Guard()

    class _FakeTransport:
        def __init__(self):
            self.cb = None

        def event_handler(self, name):
            def _dec(fn):
                if name == "on_websocket_ready":
                    self.cb = fn
                return fn
            return _dec

    class _FakeWorker:
        def __init__(self, fail_queue=True):
            self.fail_queue = fail_queue

        async def queue_frame(self, _frame):
            if self.fail_queue:
                raise RuntimeError("worker queue_frame failed")

    class _FakeRunner:
        def __init__(self, transport):
            self._transport = transport
            self.cancelled = False

        async def add_workers(self, _worker):
            return None

        async def cancel(self):
            raise RuntimeError("runner cancel failed")

        async def run(self):
            if self._transport.cb is not None:
                await self._transport.cb(self._transport)
            try:
                await asyncio.sleep(60.0)
            except asyncio.CancelledError:
                self.cancelled = True
                raise

    class _FakePipeline:
        def __init__(self):
            self._processors = [EchoCancelIn()]
            self.processors = self._processors

    class _FakeWS:
        def __init__(self, frames, *, raise_after=None, send_exc=None):
            self._frames = list(frames)
            self._raise_after = raise_after
            self._send_exc = send_exc
            self.sent = []
            self.recv_cancelled = False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def send(self, payload):
            self.sent.append(payload)
            if self._send_exc is not None:
                await asyncio.sleep(0)
                raise self._send_exc

        async def recv(self):
            return await self.__anext__()

        def __aiter__(self):
            return self

        async def __anext__(self):
            if self._frames:
                return self._frames.pop(0)
            if self._raise_after is not None:
                exc = self._raise_after
                self._raise_after = None
                raise exc
            try:
                await asyncio.sleep(60.0)
            except asyncio.CancelledError:
                self.recv_cancelled = True
                raise
            raise StopAsyncIteration

    def _patch(mod, ws_factory, *, fail_queue=True):
        tr = _FakeTransport()
        wk = _FakeWorker(fail_queue=fail_queue)
        rn = _FakeRunner(tr)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, _FakePipeline(), wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        if hasattr(mod, "_attach_erle_taps"):
            monkeypatch.setattr(mod, "_attach_erle_taps", lambda _p, _e: {"in_e": 0.0, "out_e": 0.0, "in_frames": 0})
        monkeypatch.setattr(mod.websockets, "connect", ws_factory)
        return rn, wk

    # 1) mid_utterance_stress: bad/non-dict JSON ignored, receiver ValueError propagated & server_task cancelled despite fail_queue
    ws1 = _FakeWS(["{bad", "[1, 2]", "42", b"\x00\x01" * 160], raise_after=ValueError("stress recv boom"))
    rn1, _ = _patch(st_mod, lambda *_a, **_kw: ws1, fail_queue=True)
    with pytest.raises(ValueError, match="stress recv boom"):
        asyncio.run(st_mod.run_stress_case("s1", 8000, [(0.1, 16000)], clip_f32, clip_f32))
    assert rn1.cancelled is True

    # 2) mid_utterance_wire_switch: sender error cancels recv_task & server_task, preserves sender ValueError
    ws2 = _FakeWS(["not-json", '"str"'], send_exc=ValueError("mw send boom"))
    rn2, _ = _patch(mw_mod, lambda *_a, **_kw: ws2, fail_queue=True)
    with pytest.raises(ValueError, match="mw send boom"):
        asyncio.run(mw_mod.run_mid_utterance_case("m1", 8000, 16000, clip_f32, clip_f32))
    assert ws2.recv_cancelled is True
    assert rn2.cancelled is True

    # 3) wire_switch_hands_free: ConnectionClosed on receiver exits cleanly without hanging, bad JSON ignored
    ws3 = _FakeWS(["{bad", "null", "true"], raise_after=websockets.exceptions.ConnectionClosed(None, None))
    rn3, _ = _patch(hf_mod, lambda *_a, **_kw: ws3, fail_queue=True)
    res3 = asyncio.run(hf_mod.run_case("h1", clip_f32, clip_f32, [8000]))
    assert isinstance(res3, dict)
    assert rn3.cancelled is True

    # 4a) reconnect (_c1_recv): bad/non-dict JSON ignored, receiver ValueError propagated (no longer swallowed) & server_task cancelled
    ws4a = _FakeWS(["{bad", "[1]"], raise_after=ValueError("rc c1 recv boom"))
    rn4a, _ = _patch(rc_mod, lambda *_a, **_kw: ws4a)
    with pytest.raises(ValueError, match="rc c1 recv boom"):
        asyncio.run(
            rc_mod._run_profile(
                name="rc1",
                disconnect_phase="mid_tts",
                clip1_24k=clip_pcm,
                clip2_24k=clip_pcm,
                wire_sr=8000,
                one_way_ms=0.0,
                jitter_ms=0.0,
                loss_pct=0.0,
                echo_db=-12.0,
                echo_delay_ms=40.0,
                rt60_ms=300.0,
                seed=1,
            )
        )
    assert rn4a.cancelled is True

    # 4b) reconnect (_c2_recv): bad/non-dict JSON ignored, ConnectionClosed exits cleanly, s2 & server_task cancelled
    ws4b_list = [
        _FakeWS(["{bad"], raise_after=websockets.exceptions.ConnectionClosed(None, None)),
        _FakeWS(["{oops", "[2]", "123"], raise_after=websockets.exceptions.ConnectionClosed(None, None)),
    ]
    rn4b, _ = _patch(rc_mod, lambda *_a, **_kw: ws4b_list.pop(0))
    res4b = asyncio.run(
        rc_mod._run_profile(
            name="rc2",
            disconnect_phase="mid_tts",
            clip1_24k=clip_pcm,
            clip2_24k=clip_pcm,
            wire_sr=8000,
            one_way_ms=0.0,
            jitter_ms=0.0,
            loss_pct=0.0,
            echo_db=-12.0,
            echo_delay_ms=40.0,
            rt60_ms=300.0,
            seed=2,
        )
    )
    assert isinstance(res4b, dict)
    assert rn4b.cancelled is True


def test_cycle628_loopback_and_phone_probe_bargein_error_cadence_and_validation(tmp_path, monkeypatch):
    """Verify loopback & phone probes propagate unexpected _fire_bargein send errors (instead of swallowing
    them in finally), handle ConnectionClosed cleanly in _sender, keep 20 ms cadence under sim_one_way_ms,
    and reject invalid name/seed in run_profile."""
    lb = _load_mod("test_ws_loopback_628", "scripts/voice/probes/pipecat_ws_loopback_probe.py")
    ph = _load_mod("test_ws_phone_628", "scripts/voice/probes/pipecat_ws_phone_probe.py")

    clip = tmp_path / "clip.pcm"
    clip.write_bytes(np.zeros(4800, dtype=np.int16).tobytes())

    # 1) Phone probe validates name and seed
    for bad_name in ("", "   ", 123):
        with pytest.raises(ValueError, match="name"):
            asyncio.run(ph.run_profile(bad_name, clip, 8000, 0.0, 0.0, 0.0, None))  # type: ignore[arg-type]
    for bad_seed in (True, 1.5, "42"):
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(ph.run_profile("ok", clip, 8000, 0.0, 0.0, 0.0, None, seed=bad_seed))  # type: ignore[arg-type]

    class _FakeTransport:
        def __init__(self):
            self.cb = None

        def event_handler(self, name):
            def _dec(fn):
                if name == "on_websocket_ready":
                    self.cb = fn
                return fn
            return _dec

    class _FakeWorker:
        def __init__(self, end_ev):
            self._end_ev = end_ev

        async def queue_frame(self, _frame):
            self._end_ev.set()

    class _FakeRunner:
        def __init__(self, transport, end_ev):
            self._transport = transport
            self._end_ev = end_ev

        async def add_workers(self, _w):
            return None

        async def run(self):
            if self._transport.cb is not None:
                await self._transport.cb(self._transport)
            await self._end_ev.wait()

    class _FakeWS:
        def __init__(self, frames, *, bargein_send_exc=None, audio_send_exc=None, close_after_audio=False):
            self._frames = list(frames)
            self._bargein_send_exc = bargein_send_exc
            self._audio_send_exc = audio_send_exc
            self._close_after_audio = close_after_audio
            self.sent_times = []
            self.sent = []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def send(self, payload):
            self.sent.append(payload)
            self.sent_times.append(asyncio.get_running_loop().time())
            if isinstance(payload, str) and self._bargein_send_exc is not None:
                raise self._bargein_send_exc
            if isinstance(payload, (bytes, bytearray, memoryview)) and self._audio_send_exc is not None:
                raise self._audio_send_exc

        async def recv(self):
            if self._frames:
                return self._frames.pop(0)
            if self._close_after_audio:
                await asyncio.sleep(0.03)
                raise lb.websockets.exceptions.ConnectionClosed(None, None)
            await asyncio.sleep(60.0)

    def _patch(mod, ws_inst):
        end_ev = asyncio.Event()
        tr = _FakeTransport()
        wk = _FakeWorker(end_ev)
        rn = _FakeRunner(tr, end_ev)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, None, wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_inst)

    # 2) Loopback: unexpected error in _fire_bargein ws.send() must propagate, not be swallowed
    ws_lb_err = _FakeWS(
        [b"\x00\x01" * 160],
        bargein_send_exc=RuntimeError("bargein send boom"),
        close_after_audio=True,
    )
    _patch(lb, ws_lb_err)
    with pytest.raises(RuntimeError, match="bargein send boom"):
        asyncio.run(lb.run_one_ws_trial(np.zeros(640, dtype=np.int16).tobytes(), bargein_after_ms=0.0))

    # 3) Phone probe: unexpected error in _fire_bargein ws.send() must propagate, not be swallowed
    ws_ph_err = _FakeWS(
        [b"\x00\x01" * 160],
        bargein_send_exc=RuntimeError("phone bargein send boom"),
        close_after_audio=True,
    )
    _patch(ph, ws_ph_err)
    with pytest.raises(RuntimeError, match="phone bargein send boom"):
        asyncio.run(ph.run_profile("p1", clip, 8000, 0.0, 0.0, 0.0, 0.0))

    # 4) Loopback: ConnectionClosed in _sender exits cleanly instead of crashing the trial
    ws_lb_closed = _FakeWS(
        [b"\x00\x01" * 160],
        audio_send_exc=lb.websockets.exceptions.ConnectionClosed(None, None),
        close_after_audio=True,
    )
    _patch(lb, ws_lb_closed)
    res_closed = asyncio.run(lb.run_one_ws_trial(np.zeros(1280, dtype=np.int16).tobytes(), bargein_after_ms=None))
    assert res_closed["ok"] is True

    # 5) Loopback: sim_one_way_ms offsets start once instead of sleeping per 20 ms chunk
    ws_lb_cadence = _FakeWS([b"\x00\x01" * 160], close_after_audio=True)
    _patch(lb, ws_lb_cadence)
    asyncio.run(lb.run_one_ws_trial(np.zeros(1280, dtype=np.int16).tobytes(), bargein_after_ms=None, sim_one_way_ms=60.0))
    assert len(ws_lb_cadence.sent_times) == 4
    # 4 chunks at 20 ms cadence -> span between 1st and 4th chunk is ~60 ms, NOT 60 + 3*80 = 240 ms
    span_ms = (ws_lb_cadence.sent_times[-1] - ws_lb_cadence.sent_times[0]) * 1000.0
    assert span_ms < 140.0, f"sim_one_way_ms stretched chunk cadence: span_ms={span_ms:.1f}"


def test_cycle629_multiturn_hybrid_and_phone_main_hardening(tmp_path, monkeypatch):
    """Verify phone probe main() tail restoration, and multiturn + hybrid barge-in probes
    input validation, ConnectionClosed handling, timestamp rollback, and task error propagation."""
    import json

    ph_src = (ROOT / "scripts/voice/probes/pipecat_ws_phone_probe.py").read_text(encoding="utf-8")
    assert 'if __name__ == "__main__":' in ph_src
    assert r'out_path.write_text(rendered + "\n", encoding="utf-8")' in ph_src
    assert 'return 0 if all_ok else 1' in ph_src

    mt = _load_mod("test_ws_multiturn_629", "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py")
    hy = _load_mod("test_ws_hybrid_629", "scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py")

    clip = tmp_path / "clip.pcm"
    # 3.0 s of 24 kHz PCM16 so slice bounds [0.0, 2.15] and [0.32, 2.40] are non-empty
    clip.write_bytes(np.zeros(24000 * 3, dtype=np.int16).tobytes())

    # 1) Input validation: name & seed in multiturn, hybrid, and _StreamingEchoPath
    for bad_name in ("", "   ", 123):
        with pytest.raises(ValueError, match="name"):
            asyncio.run(mt.run_multiturn_profile(bad_name, clip, clip, 8000, 0.0, 0.0, 0.0))  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="name"):
            asyncio.run(hy.run_hybrid_bargein_profile(bad_name, clip, clip, 8000, 0.0, 0.0, 0.0))  # type: ignore[arg-type]
    for bad_seed in (True, 1.5, "42"):
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(mt.run_multiturn_profile("ok", clip, clip, 8000, 0.0, 0.0, 0.0, seed=bad_seed))  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="seed"):
            asyncio.run(hy.run_hybrid_bargein_profile("ok", clip, clip, 8000, 0.0, 0.0, 0.0, seed=bad_seed))  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="seed"):
            hy._StreamingEchoPath(8000, -12.0, 40.0, 300.0, seed=bad_seed)  # type: ignore[arg-type]

    class _FakeTransport:
        def __init__(self):
            self.cb = None

        def event_handler(self, name):
            def _dec(fn):
                if name == "on_websocket_ready":
                    self.cb = fn
                return fn
            return _dec

    class _FakeWorker:
        def __init__(self, end_ev):
            self._end_ev = end_ev

        async def queue_frame(self, _frame):
            self._end_ev.set()

    class _FakeRunner:
        def __init__(self, transport, end_ev):
            self._transport = transport
            self._end_ev = end_ev

        async def add_workers(self, _w):
            return None

        async def run(self):
            if self._transport.cb is not None:
                await self._transport.cb(self._transport)
            await self._end_ev.wait()

    class _FakeWS:
        def __init__(self, frames, *, bargein_send_exc=None, audio_send_exc=None, close_after=True):
            self._frames = list(frames)
            self._bargein_send_exc = bargein_send_exc
            self._audio_send_exc = audio_send_exc
            self._close_after = close_after
            self.sent = []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def send(self, payload):
            self.sent.append(payload)
            if isinstance(payload, str) and self._bargein_send_exc is not None:
                raise self._bargein_send_exc
            if isinstance(payload, (bytes, bytearray, memoryview)) and self._audio_send_exc is not None:
                raise self._audio_send_exc

        async def recv(self):
            if self._frames:
                return self._frames.pop(0)
            if self._close_after:
                await asyncio.sleep(0.03)
                raise mt.websockets.exceptions.ConnectionClosed(None, None)
            await asyncio.sleep(60.0)

    def _patch(mod, ws_inst):
        end_ev = asyncio.Event()
        tr = _FakeTransport()
        wk = _FakeWorker(end_ev)
        rn = _FakeRunner(tr, end_ev)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, None, wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_inst)

    # 2) Multiturn: ConnectionClosed during _stream_pcm exits cleanly without crashing or 10s hang
    ws_mt_closed = _FakeWS(
        [],
        audio_send_exc=mt.websockets.exceptions.ConnectionClosed(None, None),
        close_after=True,
    )
    _patch(mt, ws_mt_closed)
    res_mt_closed = asyncio.run(
        mt.run_multiturn_profile("mt-closed", clip, clip, 8000, 0.0, 0.0, 0.0, bargein_after_ms=0.0)
    )
    assert res_mt_closed["ok"] is False
    assert res_mt_closed["bargein"]["bargein_ack_ms"] is None

    # 3) Multiturn: unexpected error in _fire_bargein ws.send() propagates instead of being swallowed
    ws_mt_err = _FakeWS(
        [b"\x00\x01" * 160],
        bargein_send_exc=RuntimeError("multiturn bargein boom"),
        close_after=True,
    )
    _patch(mt, ws_mt_err)
    with pytest.raises(RuntimeError, match="multiturn bargein boom"):
        asyncio.run(
            mt.run_multiturn_profile("mt-err", clip, clip, 8000, 0.0, 0.0, 0.0, bargein_after_ms=0.0)
        )

    # 4) Hybrid: unexpected error in _send_overlap_once ws.send() propagates instead of being swallowed
    class _HybridOverlapErrWS(_FakeWS):
        async def send(self, payload):
            self.sent.append(payload)
            if isinstance(payload, str) and '"explicit-t2-overlap"' in payload:
                raise RuntimeError("hybrid overlap boom")

        async def recv(self):
            if self._frames:
                item = self._frames.pop(0)
                if isinstance(item, tuple):
                    await asyncio.sleep(item[0])
                    return item[1]
                return item
            await asyncio.sleep(0.05)
            raise hy.websockets.exceptions.ConnectionClosed(None, None)

    monkeypatch.setattr(hy, "_load_slice_at_sr", lambda *_a, **_kw: b"\x00\x01" * 160)
    monkeypatch.setattr(hy, "_silence", lambda *_a, **_kw: b"")
    ws_hy_err = _HybridOverlapErrWS(
        [
            json.dumps({"type": "stt.final", "text": "turn one"}),
            b"\x00\x01" * 160,
            (0.04, json.dumps({"type": "interrupted", "id": "explicit-t1"})),
            json.dumps({"type": "stt.final", "text": "turn two"}),
            b"\x00\x01" * 160,
            (0.06, json.dumps({"type": "interrupted", "source": "acoustic"})),
        ],
        close_after=True,
    )
    _patch(hy, ws_hy_err)
    with pytest.raises(RuntimeError, match="hybrid overlap boom"):
        asyncio.run(
            hy.run_hybrid_bargein_profile(
                "hy-err", clip, clip, 8000, 0.0, 0.0, 0.0, bargein_after_ms=0.0, overlap_delay_ms=0.0
            )
        )


def test_cycle644_ws_loopback_and_phone_probe_bargein_and_oneway_guards(monkeypatch, tmp_path):
    """Cycle 644: ignore pre-bargein interrupted frames, set bargein_sent_t before ws.send yield, and apply one_way_ms when chunk 0 drops."""
    import asyncio
    import json
    import time
    lp = _load_mod("pipecat_ws_loopback_probe_c644", "scripts/voice/probes/pipecat_ws_loopback_probe.py")
    ph = _load_mod("pipecat_ws_phone_probe_c644", "scripts/voice/probes/pipecat_ws_phone_probe.py")

    clip = tmp_path / "c644.pcm"
    clip.write_bytes(b"\x00\x01" * 2400)  # 100 ms at 24 kHz

    class _FakeTransport:
        def __init__(self):
            self.cb = None

        def event_handler(self, name):
            def _dec(fn):
                if name == "on_websocket_ready":
                    self.cb = fn
                return fn
            return _dec

    class _FakeWorker:
        def __init__(self, end_ev):
            self._end_ev = end_ev

        async def queue_frame(self, _frame):
            self._end_ev.set()

    class _FakeRunner:
        def __init__(self, transport, end_ev):
            self._transport = transport
            self._end_ev = end_ev

        async def add_workers(self, _worker):
            return None

        async def run(self):
            if self._transport.cb is not None:
                await self._transport.cb(self._transport)
            await self._end_ev.wait()

    class _FakeWS:
        def __init__(self, frames, *, delay_bargein_send=0.0):
            self._frames = list(frames)
            self._delay_bargein_send = delay_bargein_send
            self.sent_audio_times = []
            self.sent_bargein = False

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def send(self, payload):
            if isinstance(payload, str):
                self.sent_bargein = True
                if self._delay_bargein_send > 0:
                    await asyncio.sleep(self._delay_bargein_send)
            else:
                self.sent_audio_times.append(time.perf_counter())

        async def recv(self):
            if self._frames:
                item = self._frames.pop(0)
                if isinstance(item, tuple):
                    delay, val = item
                    await asyncio.sleep(delay)
                    return val
                return item
            await asyncio.sleep(0.05)
            raise lp.websockets.exceptions.ConnectionClosed(None, None)

    def _patch(mod, ws_inst):
        end_ev = asyncio.Event()
        tr = _FakeTransport()
        wk = _FakeWorker(end_ev)
        rn = _FakeRunner(tr, end_ev)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, None, wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_inst)

    # 1) Loopback probe: pre-bargein unsolicited interrupted is ignored; audio arriving during ws.send yield counts as after_bargein
    ws_lp = _FakeWS(
        [
            json.dumps({"type": "interrupted"}),  # unsolicited before bargein_sent_t -> must be ignored
            b"\x00\x01" * 160,                    # triggers _fire_bargein (bargein_after_ms=20)
            (0.03, b"\x00\x02" * 160),           # arrives while ws.send is yielding -> must count as after_bargein
            (0.03, json.dumps({"type": "interrupted", "id": "bi-loopback"})),
        ],
        delay_bargein_send=0.04,
    )
    _patch(lp, ws_lp)
    res_lp = asyncio.run(lp.run_one_ws_trial(b"\x00\x01" * 320, bargein_after_ms=20.0, sim_one_way_ms=0.0))
    assert res_lp["ok"] is True
    assert res_lp["audio_frames_before_bargein"] == 1
    assert res_lp["audio_frames_after_bargein"] == 1
    assert res_lp["bargein_ack_ms"] is not None and res_lp["bargein_ack_ms"] >= 20.0

    # 2) Phone probe: pre-bargein unsolicited interrupted is ignored, and one_way_ms still applies when chunk 0 is dropped
    class _DropFirstRng:
        def __init__(self, _seed):
            self._calls = 0

        def random(self):
            self._calls += 1
            return 0.0 if self._calls == 1 else 0.99  # drop chunk 0, keep all others

        def uniform(self, a, b):
            return 0.0

    monkeypatch.setattr(ph.random, "Random", _DropFirstRng)
    ws_ph = _FakeWS(
        [
            json.dumps({"type": "interrupted"}),  # unsolicited before bargein -> ignored
            b"\x00\x01" * 160,
            (0.04, json.dumps({"type": "interrupted", "id": "bi-ph-c644"})),
        ]
    )
    _patch(ph, ws_ph)
    t_start = time.perf_counter()
    res_ph = asyncio.run(
        ph.run_profile(
            "ph-c644",
            clip,
            wire_sr=8000,
            one_way_ms=35.0,
            jitter_ms=0.0,
            loss_pct=50.0,
            bargein_after_ms=10.0,
        )
    )
    assert ws_ph.sent_audio_times, "expected at least one non-dropped audio chunk"
    # Chunk 0 was dropped, so chunk 1 at t=20ms + one_way_ms=35ms >= 50ms from start
    assert (ws_ph.sent_audio_times[0] - t_start) * 1000.0 >= 45.0
    assert res_ph["bargein_ack_ms"] is not None and res_ph["bargein_ack_ms"] >= 35.0


def test_cycle_645_multiturn_hybrid_rapid_mode_switch_probe_guards(monkeypatch, tmp_path):
    """Cycle 645: verify first_sent one_way_ms & pre-bargein/pre-inject interrupted guards across multi-turn/hybrid/rapid/mode-switch probes."""
    import asyncio
    import json
    import time

    mt = _load_mod("pipecat_ws_multiturn_bargein_probe_c645", "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py")
    hy = _load_mod("pipecat_ws_hybrid_bargein_probe_c645", "scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py")
    rp = _load_mod("pipecat_ws_rapid_multi_bargein_probe_c645", "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py")
    ms = _load_mod("pipecat_ws_mode_switch_probe_c645", "scripts/voice/probes/pipecat_ws_mode_switch_probe.py")

    clip1 = tmp_path / "clip1_24k.pcm"
    clip2 = tmp_path / "clip2_24k.pcm"
    # 120 ms of 24 kHz mono PCM16 (6 chunks of 20 ms)
    clip1.write_bytes(b"\x00\x01" * 12000)
    clip2.write_bytes(b"\x00\x02" * 12000)

    class _FakeTransport:
        def __init__(self):
            self._handlers = {}

        def event_handler(self, name):
            def _dec(fn):
                self._handlers[name] = fn
                return fn

            return _dec

    class _FakeWorker:
        def __init__(self, end_ev):
            self._end_ev = end_ev

        async def queue_frame(self, _frame):
            self._end_ev.set()

    class _FakeRunner:
        def __init__(self, transport, end_ev):
            self._transport = transport
            self._end_ev = end_ev

        async def add_workers(self, _worker):
            return None

        async def run(self):
            cb = self._transport._handlers.get("on_websocket_ready")
            if cb is not None:
                await cb(self._transport)
            await self._end_ev.wait()

    class _FakePipeline:
        _processors = []

    class _FakeWS:
        def __init__(self, frames, closed_exc):
            self._frames = list(frames)
            self._closed_exc = closed_exc
            self.sent_audio_times = []
            self.sent_json = []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return False

        async def send(self, data):
            if isinstance(data, str):
                self.sent_json.append(json.loads(data))
            else:
                self.sent_audio_times.append(time.perf_counter())

        async def recv(self):
            if self._frames:
                item = self._frames.pop(0)
                if isinstance(item, tuple):
                    delay, val = item
                    await asyncio.sleep(delay)
                    return val
                return item
            await asyncio.sleep(0.05)
            raise self._closed_exc(None, None)

    class _DropFirstRng:
        def __init__(self, _seed):
            self._calls = 0

        def random(self):
            self._calls += 1
            return 0.0 if self._calls == 1 else 0.99  # drop chunk 0, keep all others

        def uniform(self, a, b):
            return 0.0

    def _patch(mod, ws_list):
        end_ev = asyncio.Event()
        tr = _FakeTransport()
        wk = _FakeWorker(end_ev)
        rn = _FakeRunner(tr, end_ev)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, _FakePipeline(), wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        it = iter(ws_list)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: next(it))
        monkeypatch.setattr(mod.random, "Random", _DropFirstRng)

    # 1) Multiturn probe: drop chunk 0 -> one_way_ms still applies; pre-bargein unsolicited interrupted is ignored
    ws_mt = _FakeWS(
        [
            json.dumps({"type": "interrupted"}),  # pre-bargein unsolicited -> ignored
            b"\x00\x01" * 160,
            (0.04, json.dumps({"type": "interrupted", "id": "bi-mt-c645-t1"})),
        ],
        mt.websockets.exceptions.ConnectionClosed,
    )
    _patch(mt, [ws_mt])
    t0 = time.perf_counter()
    res_mt = asyncio.run(
        mt.run_multiturn_profile(
            "mt-c645",
            clip1,
            clip2,
            wire_sr=8000,
            one_way_ms=35.0,
            jitter_ms=0.0,
            loss_pct=50.0,
            bargein_after_ms=10.0,
            turn2_delay_after_bargein_ms=5.0,
        )
    )
    assert ws_mt.sent_audio_times, "multiturn: expected non-dropped audio chunk"
    assert (ws_mt.sent_audio_times[0] - t0) * 1000.0 >= 45.0
    assert res_mt["bargein"]["ack_id"] == "bi-mt-c645-t1"
    assert res_mt["bargein"]["bargein_ack_ms"] is not None and res_mt["bargein"]["bargein_ack_ms"] >= 35.0

    # 2) Hybrid probe: drop chunk 0 -> one_way_ms still applies; pre-inject acoustic interrupted does not latch or fire overlap
    ws_hy = _FakeWS(
        [
            json.dumps({"type": "stt.final", "text": "one"}),
            json.dumps({"type": "stt.final", "text": "two"}),
            json.dumps({"type": "interrupted", "source": "acoustic"}),  # arrives before acoustic2_inject_t
        ],
        hy.websockets.exceptions.ConnectionClosed,
    )
    _patch(hy, [ws_hy])
    t0 = time.perf_counter()
    res_hy = asyncio.run(
        hy.run_hybrid_bargein_profile(
            "hy-c645",
            clip1,
            clip2,
            wire_sr=8000,
            one_way_ms=35.0,
            jitter_ms=0.0,
            loss_pct=50.0,
            bargein_after_ms=100.0,
            overlap_delay_ms=10.0,
        )
    )
    assert ws_hy.sent_audio_times, "hybrid: expected non-dropped audio chunk"
    assert (ws_hy.sent_audio_times[0] - t0) * 1000.0 >= 45.0
    assert res_hy["turn2_acoustic_plus_overlap_explicit"]["acoustic_inject_to_interrupted_ms"] is None
    assert not any(m.get("id") == "explicit-t2-overlap" for m in ws_hy.sent_json)

    # 3) Rapid multi-bargein probe: drop chunk 0 -> one_way_ms still applies; pre-inject interrupted does not latch t1_interrupted_t
    ws_rp = _FakeWS(
        [
            json.dumps({"type": "stt.final", "text": "one"}),
            json.dumps({"type": "interrupted", "source": "acoustic"}),  # arrives before bargein1_inject_t
        ],
        rp.websockets.exceptions.ConnectionClosed,
    )
    _patch(rp, [ws_rp])
    t0 = time.perf_counter()
    res_rp = asyncio.run(
        rp.run_rapid_multi_bargein_profile(
            "rp-c645",
            clip1,
            clip2,
            wire_sr=8000,
            one_way_ms=35.0,
            jitter_ms=0.0,
            loss_pct=50.0,
            bargein_after_ms=100.0,
        )
    )
    assert ws_rp.sent_audio_times, "rapid: expected non-dropped audio chunk"
    assert (ws_rp.sent_audio_times[0] - t0) * 1000.0 >= 45.0
    assert res_rp["turn1"]["interrupted_ws_msgs"] == 0
    assert res_rp["turn1"]["bargein1_inject_to_interrupted_ms"] is None
    assert res_rp["turn3"]["post_bargein2_interrupted_ws_msgs"] == 1

    # 4) Mode-switch probe: drop chunk 0 -> one_way_ms still applies; pre-switch interrupted does not latch switch1
    ws_ms1 = _FakeWS(
        [
            json.dumps({"type": "pipeline.mode", "mode": "pipecat"}),
            json.dumps({"type": "interrupted"}),  # during turn1 before switch1
        ],
        ms.websockets.exceptions.ConnectionClosed,
    )
    ws_ms2 = _FakeWS(
        [json.dumps({"type": "pipeline.mode", "mode": "pipecat"})],
        ms.websockets.exceptions.ConnectionClosed,
    )
    _patch(ms, [ws_ms1, ws_ms2])
    t0 = time.perf_counter()
    res_ms = asyncio.run(
        ms.run_mode_switch_profile(
            "ms-c645",
            clip1,
            clip2,
            wire_sr=8000,
            one_way_ms=35.0,
            jitter_ms=0.0,
            loss_pct=50.0,
        )
    )
    assert ws_ms1.sent_audio_times, "mode_switch: expected non-dropped audio chunk"
    assert (ws_ms1.sent_audio_times[0] - t0) * 1000.0 >= 45.0
    assert res_ms["mode_switch_to_whisper_loop"]["send_to_interrupted_ms"] is None


def test_cycle_646_acoustic_bargein_probe_guards(monkeypatch):
    """Cycle 646: pre-inject acoustic interrupted and duplicate stt.final guards across acoustic barge-in probes."""
    import json
    import numpy as np

    ab = _load_mod("pipecat_ws_acoustic_bargein_probe_c646", "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py")
    rv = _load_mod(
        "pipecat_ws_reverb_phone_acoustic_bargein_probe_c646",
        "scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py",
    )
    fg = _load_mod(
        "pipecat_ws_4g_louder_reverb_acoustic_bargein_probe_c646",
        "scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py",
    )
    ha = _load_mod(
        "pipecat_ws_handoff_ambient_acoustic_bargein_probe_c646",
        "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py",
    )

    clip1 = np.zeros(320, dtype=np.float32)
    clip2 = np.full(320, 1000.0, dtype=np.float32)
    clip3 = np.full(320, 1000.0, dtype=np.float32)

    class _FakeTransport:
        def __init__(self):
            self._cb = None

        def event_handler(self, name):
            def _dec(fn):
                if name == "on_websocket_ready":
                    self._cb = fn
                return fn

            return _dec

    class _FakePipeline:
        _processors: list = []

    class _FakeWorker:
        def __init__(self, end_ev):
            self._end_ev = end_ev

        async def queue_frame(self, _frame):
            self._end_ev.set()

    class _FakeRunner:
        def __init__(self, tr, end_ev):
            self._tr = tr
            self._end_ev = end_ev

        async def add_workers(self, _w):
            pass

        async def run(self):
            if self._tr._cb:
                await self._tr._cb(self._tr)
            await self._end_ev.wait()

    class _FakeWS:
        def __init__(self, frames, closed_exc):
            self._frames = list(frames)
            self._closed_exc = closed_exc

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return False

        async def send(self, _data):
            pass

        def __aiter__(self):
            return self

        async def __anext__(self):
            if self._frames:
                item = self._frames.pop(0)
                if isinstance(item, tuple):
                    delay, val = item
                    await asyncio.sleep(delay)
                    return val
                return item
            await asyncio.sleep(0.05)
            raise StopAsyncIteration

    def _patch(mod, ws_obj):
        end_ev = asyncio.Event()
        tr = _FakeTransport()
        wk = _FakeWorker(end_ev)
        rn = _FakeRunner(tr, end_ev)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, _FakePipeline(), wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_obj)

    pre_inject_frames = [
        json.dumps({"type": "stt.final", "text": "turn one"}),
        json.dumps({"type": "stt.final", "text": "spurious split before t2"}),
        json.dumps({"type": "interrupted", "source": "acoustic"}),  # before t2_speech_start_t
        b"\x01\x00" * 160,  # Turn-1 audio (must NOT be counted as bleed or Turn-2 audio)
    ]

    # 1) pipecat_ws_acoustic_bargein_probe: pre-inject interrupted & split stt.final do not latch Turn 2
    _patch(ab, _FakeWS(pre_inject_frames, ab.websockets.exceptions.ConnectionClosed))
    res_ab = asyncio.run(ab.run_case("ab-c646", clip1, clip2, bargein_after_ms=500.0))
    assert res_ab["acoustic_interrupted_count"] == 1
    assert res_ab["acoustic_bargein_detect_ms"] is None
    assert res_ab["turn2_stt_text"] is None
    assert res_ab["turn1_audio_bytes"] == 320
    assert res_ab["turn1_bleed_after_ack_bytes"] == 0
    assert res_ab["turn2_audio_bytes"] == 0

    # echo_only mode still fails on unexpected second stt.final without flipping in_turn2_phase
    _patch(
        ab,
        _FakeWS(
            [
                json.dumps({"type": "stt.final", "text": "turn one"}),
                json.dumps({"type": "stt.final", "text": "leaked echo"}),
                b"\x01\x00" * 160,
            ],
            ab.websockets.exceptions.ConnectionClosed,
        ),
    )
    res_ab_eo = asyncio.run(ab.run_case("ab-eo-c646", clip1, None))
    assert res_ab_eo["turn2_stt_text"] == "leaked echo"
    assert res_ab_eo["turn1_audio_bytes"] == 320
    assert res_ab_eo["ok"] is False

    # 2) pipecat_ws_reverb_phone_acoustic_bargein_probe: same pre-inject guards
    _patch(rv, _FakeWS(pre_inject_frames, rv.websockets.exceptions.ConnectionClosed))
    res_rv = asyncio.run(
        rv.run_case("rv-prof", "rv-c646", 8000, clip1, clip2, bargein_after_ms=500.0, rt60_ms=0.0)
    )
    assert res_rv["acoustic_interrupted_count"] == 1
    assert res_rv["acoustic_bargein_detect_ms"] is None
    assert res_rv["turn2_stt_text"] is None
    assert res_rv["turn1_audio_bytes"] == 320
    assert res_rv["turn1_bleed_after_ack_bytes"] == 0

    # 3) pipecat_ws_4g_louder_reverb_acoustic_bargein_probe: same pre-inject guards
    _patch(fg, _FakeWS(pre_inject_frames, fg.websockets.exceptions.ConnectionClosed))
    res_fg = asyncio.run(
        fg.run_case("fg-prof", "fg-c646", 8000, clip1, clip2, bargein_after_ms=500.0, rt60_ms=0.0)
    )
    assert res_fg["acoustic_interrupted_count"] == 1
    assert res_fg["acoustic_bargein_detect_ms"] is None
    assert res_fg["turn2_stt_text"] is None
    assert res_fg["turn1_audio_bytes"] == 320
    assert res_fg["turn1_bleed_after_ack_bytes"] == 0

    # 4) pipecat_ws_handoff_ambient_acoustic_bargein_probe: pre-inject interrupted & split stt.final do not latch phase 2 or handoff
    _patch(ha, _FakeWS(pre_inject_frames, ha.websockets.exceptions.ConnectionClosed))
    res_ha = asyncio.run(
        ha.run_multiturn_net_case(
            profile="ha-c646",
            wire_sr=8000,
            rt60_ms=0.0,
            echo_db=-10.0,
            echo_delay_ms=20.0,
            start_net="wifi",
            handoff_net="3g",
            ambient=False,
            bargein=True,
            clip1=clip1,
            clip2=clip2,
            clip3=clip3,
            bargein_after_ms=500.0,
        )
    )
    assert res_ha["acoustic_interrupted_count"] == 1
    assert res_ha["bargein1_from_speech_onset_ms"] is None
    assert res_ha["turn2_stt_text"] is None
    assert res_ha["final_net"] == "wifi"
    assert res_ha["lag_tracks_handoff"] is False
    assert res_ha["lag_tracks_handoff_t3"] is False
    assert res_ha["lag_pass_criterion"] == "t3_reply"
    assert res_ha["ok"] is False
    assert res_ha["turn1_audio_bytes"] == 320
    assert res_ha["turn1_bleed_after_ack_bytes"] == 0

def test_cycle_647_resumption_reconnect_and_3g_probe_guards(monkeypatch, tmp_path):
    """Cycle 647: pre-inject interrupted/stt.final guards & first_sent one_way_ms under packet loss."""
    import asyncio
    import json
    import random
    import numpy as np
    import pipecat_ws_multiturn_3g_acoustic_bargein_probe as mt3g
    import pipecat_ws_bargein_to_resumption_probe as b2r
    import pipecat_ws_reconnect_probe as reconn

    clip1 = np.zeros(320, dtype=np.float32)
    clip2 = np.zeros(320, dtype=np.float32)
    clip3 = np.zeros(320, dtype=np.float32)

    class _FakeTransport:
        def __init__(self):
            self._handlers = {}

        def event_handler(self, name):
            def _dec(fn):
                self._handlers[name] = fn
                return fn
            return _dec

    class _FakePipeline:
        _processors = []

    class _FakeWorker:
        def __init__(self, end_ev):
            self._end_ev = end_ev

        async def queue_frame(self, _frame):
            self._end_ev.set()

    class _FakeRunner:
        def __init__(self, transport, end_ev):
            self._transport = transport
            self._end_ev = end_ev

        async def add_workers(self, *_workers):
            return None

        async def run(self, _worker=None):
            fn = self._transport._handlers.get("on_websocket_ready") or self._transport._handlers.get("on_ready")
            if fn is not None:
                await fn(self._transport)
            await self._end_ev.wait()

        async def cancel(self):
            self._end_ev.set()

    class _FakeWS:
        def __init__(self, frames, closed_exc_cls):
            self._frames = list(frames)
            self._closed_exc_cls = closed_exc_cls
            self.sent = []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return False

        async def send(self, data):
            self.sent.append(data)

        async def recv(self):
            if self._frames:
                return self._frames.pop(0)
            raise self._closed_exc_cls(None, None)

        def __aiter__(self):
            return self

        async def __anext__(self):
            if self._frames:
                return self._frames.pop(0)
            raise StopAsyncIteration

    def _patch(mod, ws_obj):
        end_ev = asyncio.Event()
        tr = _FakeTransport()
        wk = _FakeWorker(end_ev)
        rn = _FakeRunner(tr, end_ev)
        monkeypatch.setattr(mod, "build_ws_worker", lambda **_kw: (tr, _FakePipeline(), wk))
        monkeypatch.setattr(mod, "WorkerRunner", lambda **_kw: rn)
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_obj)

    pre_inject_frames = [
        json.dumps({"type": "stt.final", "text": "turn one"}),
        json.dumps({"type": "stt.final", "text": "spurious split before t2"}),
        json.dumps({"type": "interrupted", "source": "acoustic"}),
        b"\x01\x00" * 160,
    ]

    # 1) pipecat_ws_multiturn_3g_acoustic_bargein_probe.run_multiturn_case
    _patch(mt3g, _FakeWS(pre_inject_frames, mt3g.websockets.exceptions.ConnectionClosed))
    res_mt = asyncio.run(
        mt3g.run_multiturn_case(
            profile="mt-c647",
            wire_sr=8000,
            rt60_ms=0.0,
            echo_db=-10.0,
            echo_delay_ms=20.0,
            clip1=clip1,
            clip2=clip2,
            clip3=clip3,
            bargein_after_ms=500.0,
        )
    )
    assert res_mt["acoustic_interrupted_count"] == 1
    assert res_mt["bargein1_from_clip_start_ms"] is None
    assert res_mt["turn2_stt_text"] is None
    assert res_mt["turn1_audio_bytes"] == 320
    assert res_mt["turn1_bleed_after_ack_bytes"] == 0

    # 2) pipecat_ws_multiturn_3g_acoustic_bargein_probe.run_3g_case (barge-in & echo_only)
    _patch(mt3g, _FakeWS(pre_inject_frames, mt3g.websockets.exceptions.ConnectionClosed))
    res_3g = asyncio.run(
        mt3g.run_3g_case(
            profile="3g-c647",
            name="3g-bargein-c647",
            wire_sr=8000,
            rt60_ms=0.0,
            echo_db=-10.0,
            echo_delay_ms=20.0,
            one_way_ms=0.0,
            jitter_ms=0.0,
            loss_pct=0.0,
            clip1=clip1,
            clip2=clip2,
            bargein_after_ms=500.0,
        )
    )
    assert res_3g["acoustic_interrupted_count"] == 1
    assert res_3g["acoustic_bargein_from_clip_start_ms"] is None
    assert res_3g["turn2_stt_text"] is None
    assert res_3g["turn1_audio_bytes"] == 320
    assert res_3g["turn1_bleed_after_ack_bytes"] == 0

    _patch(
        mt3g,
        _FakeWS(
            [
                json.dumps({"type": "stt.final", "text": "turn one"}),
                json.dumps({"type": "stt.final", "text": "leaked echo"}),
                b"\x01\x00" * 160,
            ],
            mt3g.websockets.exceptions.ConnectionClosed,
        ),
    )
    res_3g_eo = asyncio.run(
        mt3g.run_3g_case(
            profile="3g-eo-c647",
            name="3g-eo-c647",
            wire_sr=8000,
            rt60_ms=0.0,
            echo_db=-10.0,
            echo_delay_ms=20.0,
            one_way_ms=0.0,
            jitter_ms=0.0,
            loss_pct=0.0,
            clip1=clip1,
            clip2=None,
        )
    )
    assert res_3g_eo["turn2_stt_text"] == "leaked echo"
    assert res_3g_eo["turn1_audio_bytes"] == 320
    assert res_3g_eo["ok"] is False

    # 3) pipecat_ws_bargein_to_resumption_probe: pre-inject interrupted/stt.final do not latch Turn 2
    _patch(b2r, _FakeWS(pre_inject_frames, b2r.websockets.exceptions.ConnectionClosed))
    monkeypatch.setattr(b2r, "_load_slice_at_sr", lambda *_a, **_kw: b"\x00\x00" * 160)
    res_b2r = asyncio.run(
        b2r.run_bargein_to_resumption_profile(
            name="b2r-c647",
            wire_sr=8000,
            one_way_ms=0.0,
            jitter_ms=0.0,
            loss_pct=0.0,
            echo_db=-10.0,
            echo_delay_ms=20.0,
            rt60_ms=0.0,
            bargein_after_ms=500.0,
            pause_ms=420.0,
            seed=1,
            clip1_path=tmp_path / "t1.wav",
            clip2_path=tmp_path / "t23.wav",
        )
    )
    assert res_b2r["turn1"]["interrupted_ws_msgs"] == 1
    assert res_b2r["turn1"]["bargein_inject_to_interrupted_ms"] is None
    assert res_b2r["turn1"]["audio_bytes_on_wire"] == 320
    assert res_b2r["turn2_pre_tts_cancelled"]["audio_bytes_on_wire"] == 0
    assert res_b2r["passed"] is False

    # 4) pipecat_ws_reconnect_probe._PacedSender applies one_way_ms even when chunk 1 is dropped
    sleeps: list[float] = []
    real_sleep = reconn.asyncio.sleep

    async def _fake_sleep(dt: float):
        sleeps.append(dt)

    monkeypatch.setattr(reconn.asyncio, "sleep", _fake_sleep)
    fake_ws = _FakeWS([], reconn.websockets.exceptions.ConnectionClosed)

    class _DropFirstRng(random.Random):
        def __init__(self):
            super().__init__(0)
            self._calls = 0

        def random(self):
            self._calls += 1
            return 0.0 if self._calls == 1 else 0.99

    pacer = reconn._PacedSender(fake_ws, one_way_ms=150.0, jitter_ms=0.0, loss_pct=50.0, rng=_DropFirstRng(), mix_fn=lambda b: b)
    asyncio.run(pacer.send(b"\x00\x00" * 160))
    asyncio.run(pacer.send(b"\x01\x00" * 160))
    assert pacer.dropped == 1
    assert len(fake_ws.sent) == 1
    assert any(abs(s - 0.15) < 1e-6 for s in sleeps)
    monkeypatch.setattr(reconn.asyncio, "sleep", real_sleep)


def test_cycle_648_mid_utterance_and_wire_switch_probe_guards(monkeypatch):
    """Cycle 648: mid-utterance stress/wire-switch and hands-free wire-switch probes reject
    bool/non-positive wire.config sample rates, guard Turn-2 stt.final behind t2_speech_start_t,
    and count Turn-1 bleed audio between acoustic interrupted and Turn-2 stt.final instead of
    prematurely flipping in_turn2_phase on interrupted."""
    import json
    import numpy as np

    st_mod = _load_mod("c648_stress", "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py")
    mw_mod = _load_mod("c648_mw", "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py")
    hf_mod = _load_mod("c648_hf", "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py")

    class _FakeTransport:
        def event_handler(self, _name):
            def _dec(fn):
                self._ready = fn
                return fn
            return _dec

    class _FakeGuard:
        copies = 0

    class EchoCancelIn:
        def __init__(self):
            self.frames = 0
            self.level_gated = 0
            self.level_unlocked_frames = 0
            self.suppressed = 0
            self.guard = _FakeGuard()
            self._aec_converged = False
            self.last_lag = None

    class _FakePipeline:
        def __init__(self):
            self._processors = [EchoCancelIn()]

    class _FakeWorker:
        def __init__(self, transport):
            self._transport = transport
            self._end = asyncio.Event()

        async def queue_frame(self, _frame):
            self._end.set()

    class _FakeRunner:
        def __init__(self, **_kw):
            self._worker = None

        async def add_workers(self, w):
            self._worker = w

        async def run(self):
            await self._worker._transport._ready(self._worker._transport)
            await self._worker._end.wait()

    class _FakeWS:
        def __init__(self, frames, cc_cls):
            self._frames = list(frames)
            self._cc = cc_cls
            self.sent = []

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_a):
            return False

        async def send(self, data):
            self.sent.append(data)

        def __aiter__(self):
            return self

        async def __anext__(self):
            if not self._frames:
                raise self._cc(None, None)
            item = self._frames.pop(0)
            if isinstance(item, float):
                await asyncio.sleep(item)
                return await self.__anext__()
            return item

    def _patch(mod, ws_obj):
        def _fake_build(**_kw):
            tr = _FakeTransport()
            return tr, _FakePipeline(), _FakeWorker(tr)

        monkeypatch.setattr(mod, "build_ws_worker", _fake_build)
        monkeypatch.setattr(mod, "WorkerRunner", _FakeRunner)
        monkeypatch.setattr(mod, "_attach_erle_taps", lambda *_a, **_kw: {"pre": 0.0, "post": 0.0})
        monkeypatch.setattr(mod.websockets, "connect", lambda *_a, **_kw: ws_obj)

    clip1 = np.zeros(160, dtype=np.float32)  # 10 ms -> finishes in 1 tick
    clip2 = np.ones(160, dtype=np.float32) * 500.0

    # 1) pipecat_ws_mid_utterance_stress_probe:
    #    - bool/non-positive wire.config ignored
    #    - pre-inject stt.final ignored
    #    - bleed after acoustic interrupted (before Turn-2 stt.final) counted in turn1_bleed_after_ack_bytes
    stress_frames = [
        json.dumps({"type": "wire.config", "sample_rate": True}),
        json.dumps({"type": "wire.config", "sample_rate": 0}),
        json.dumps({"type": "stt.final", "text": "pre-inject"}),
        b"\x01\x00" * 640,
        b"\x01\x00" * 640,
        b"\x01\x00" * 640,
        b"\x01\x00" * 640,
        b"\x01\x00" * 640,
        0.04,  # let switch fire and wait for real wire.config ack
        json.dumps({"type": "wire.config", "sample_rate": 8000}),
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        0.06,  # let t2_speech_start_t latch (bargein_after_last_switch_s=0.0)
        json.dumps({"type": "interrupted", "source": "acoustic"}),
        b"\x03\x00" * 320,  # 640 B of Turn-1 bleed AFTER interrupted and BEFORE Turn-2 stt.final
        json.dumps({"type": "stt.final", "text": "turn two"}),
        b"\x04\x00" * 320,  # real Turn-2 audio
    ]
    _patch(st_mod, _FakeWS(stress_frames, st_mod.websockets.ConnectionClosed))
    res_st = asyncio.run(
        st_mod.run_stress_case(
            name="stress-c648",
            start_sr=16000,
            switch_schedule=[(0.0, 8000)],
            clip1_16k=clip1,
            clip2_16k=clip2,
            bargein_after_last_switch_s=0.0,
            rt60_ms=0.0,
        )
    )
    assert len(res_st["switches"]) == 1
    assert res_st["switches"][0]["to_sr"] == 8000
    assert res_st["false_bargeins"] == 0
    assert res_st["turn1_bleed_after_ack_bytes"] == 640
    assert res_st["turn2_stt"] == "turn two"
    assert res_st["turn2_audio_frames"] == 1
    assert res_st["ok"] is False  # failed because turn1_bleed_after_ack_bytes > 0

    # 2) pipecat_ws_mid_utterance_wire_switch_probe:
    #    - bool/0 wire.config ignored
    #    - pre-inject second stt.final does not flip in_turn2_phase or latch turn2_stt_text
    #    - Turn-1 bleed after interrupted (before Turn-2 stt.final) counted in turn1_bleed_after_ack_bytes
    mw_frames = [
        json.dumps({"type": "wire.config", "sample_rate": True}),
        json.dumps({"type": "wire.config", "sample_rate": 0}),
        json.dumps({"type": "stt.final", "text": "turn one"}),
        json.dumps({"type": "stt.final", "text": "pre-inject spurious"}),
        b"\x01\x00" * 640,
        0.04,  # let switch fire
        json.dumps({"type": "wire.config", "sample_rate": 8000}),
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        b"\x02\x00" * 320,
        0.06,  # let t2_speech_start_t latch
        json.dumps({"type": "interrupted", "source": "acoustic"}),
        b"\x03\x00" * 320,  # 640 B Turn-1 bleed
        json.dumps({"type": "stt.final", "text": "real turn two"}),
        b"\x04\x00" * 320,  # 640 B Turn-2 audio
    ]
    _patch(mw_mod, _FakeWS(mw_frames, mw_mod.websockets.ConnectionClosed))
    res_mw = asyncio.run(
        mw_mod.run_mid_utterance_case(
            name="mw-c648",
            start_sr=16000,
            target_sr=8000,
            clip1_16k=clip1,
            clip2_16k=clip2,
            switch_after_tts_s=0.0,
            bargein_after_switch_s=0.0,
        )
    )
    assert res_mw["switch_ack_sr"] == 8000
    assert res_mw["turn1_stt_text"] == "turn one"
    assert res_mw["turn2_stt_text"] == "real turn two"
    assert res_mw["turn1_bleed_after_ack_bytes"] == 640
    assert res_mw["turn2_audio_bytes"] == 640
    assert res_mw["ok"] is False

    # 3) pipecat_ws_wire_switch_hands_free_probe:
    #    - bool/0 wire.config ignored
    #    - pre-inject second stt.final does not flip in_turn2_phase
    #    - Turn-1 bleed after interrupted (before Turn-2 stt.final) counted in turn1_bleed_after_ack_bytes
    hf_frames = [
        json.dumps({"type": "wire.config", "sample_rate": True}),
        json.dumps({"type": "wire.config", "sample_rate": 0}),
        json.dumps({"type": "stt.final", "text": "turn one"}),
        json.dumps({"type": "stt.final", "text": "pre-inject spurious"}),
        b"\x01\x00" * 640,
        0.06,  # let t2_speech_start_t latch (bargein_after_tts_s=0.0)
        json.dumps({"type": "interrupted", "source": "acoustic"}),
        b"\x03\x00" * 320,  # 640 B Turn-1 bleed
        json.dumps({"type": "stt.final", "text": "real turn two"}),
        b"\x04\x00" * 320,  # 640 B Turn-2 audio
    ]
    _patch(hf_mod, _FakeWS(hf_frames, hf_mod.websockets.ConnectionClosed))
    res_hf = asyncio.run(
        hf_mod.run_case(
            name="hf-c648",
            clip1_16k=clip1,
            clip2_16k=clip2,
            phases=[16000],
            bargein_after_tts_s=0.0,
        )
    )
    ph = res_hf["phases"][0]
    assert ph["turn1_stt_text"] == "turn one"
    assert ph["turn2_stt_text"] == "real turn two"
    assert ph["turn1_bleed_after_ack_bytes"] == 640
    assert ph["turn2_audio_bytes"] == 640
    assert ph["ok"] is False


def test_cycle654_dry_construct_all_load_and_main_guards(monkeypatch, capsys):
    """Cycle 654: dry_construct_all._load rejects blank mode/path and main() returns clean JSON + exit code."""
    import json

    dca = _load_mod("test_dca_cycle654", "scripts/voice/dry_construct_all.py")
    with pytest.raises(ValueError, match="mode"):
        dca._load("   ", dca.MODES["xai_realtime"])
    with pytest.raises(ValueError, match="empty"):
        dca._load("xai_realtime", "   ")

    monkeypatch.setattr(dca, "run", lambda modes: {"ok": True, "modes": {m: {"ok": True, "mode": m, "ms": 1.0} for m in modes}})
    rc = dca.main(["--mode", "xai_realtime"])
    assert rc == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["ok"] is True
    assert list(payload["modes"].keys()) == ["xai_realtime"]

    monkeypatch.setattr(dca, "run", lambda modes: {"ok": False, "modes": {"xai_realtime": {"ok": False, "error": "boom", "ms": 1.0}}})
    rc_fail = dca.main(["--mode", "xai_realtime"])
    assert rc_fail == 1
    payload_fail = json.loads(capsys.readouterr().out)
    assert payload_fail["ok"] is False


def test_cycle681_dry_construct_all_isolates_whisper_loop_env(monkeypatch):
    """Cycle 681: dry_construct_all isolates ambient VS_WHISPER_* / VS_LLM_STRIP_END env vars and restores them."""
    dca = _load_mod("test_dca_cycle681", "scripts/voice/dry_construct_all.py")
    monkeypatch.setenv("VS_WHISPER_PREFIX", "0")
    monkeypatch.setenv("VS_WHISPER_CHUNK", "fixed")
    monkeypatch.setenv("VS_LLM_STRIP_END", "0")
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "invalid_ambient")
    monkeypatch.setenv("VS_WHISPER_STT", "ambient_override")

    seen: dict[str, dict[str, str | None]] = {}

    def _fake_load(mode, _path):
        seen[mode] = {k: os.environ.get(k) for k in dca.ISOLATED_ENV_KEYS}
        if mode == "whisper_loop_fast":
            return types.SimpleNamespace(
                dry_construct=lambda: {
                    "ok": True,
                    "mode": "whisper_loop",
                    "processor_types": ["FasterWhisperSTT"],
                    "stt_settings": {"prefix": True, "chunk_auto": True},
                }
            )
        return types.SimpleNamespace(dry_construct=lambda: {"ok": True, "mode": "whisper_loop"})

    monkeypatch.setattr(dca, "_load", _fake_load)
    res = dca.run(["whisper_loop", "whisper_loop_fast"])
    assert res["ok"] is True
    # Default whisper_loop sees all isolated keys cleared
    assert seen["whisper_loop"] == {k: None for k in dca.ISOLATED_ENV_KEYS}
    # whisper_loop_fast sees only its explicit profile/STT overrides, not ambient prefix=0/chunk=fixed
    assert seen["whisper_loop_fast"] == {
        "VS_WHISPER_STT": "faster",
        "VS_WHISPER_LOOP_PROFILE": "fast",
        "VS_WHISPER_PREFIX": None,
        "VS_WHISPER_CHUNK": None,
        "VS_LLM_STRIP_END": None,
    }
    # Original ambient environment restored verbatim after run()
    assert os.environ["VS_WHISPER_PREFIX"] == "0"
    assert os.environ["VS_WHISPER_CHUNK"] == "fixed"
    assert os.environ["VS_LLM_STRIP_END"] == "0"
    assert os.environ["VS_WHISPER_LOOP_PROFILE"] == "invalid_ambient"
    assert os.environ["VS_WHISPER_STT"] == "ambient_override"


def test_dry_construct_all_cycle718_immutability_bounds_and_env_restore(monkeypatch):
    dca = _load_mod("test_dca_cycle718", "scripts/voice/dry_construct_all.py")

    # 1. Config maps are immutable MappingProxyType
    with pytest.raises(TypeError):
        dca.MODES["injected"] = ROOT / "server" / "fake.py"  # type: ignore[index]
    with pytest.raises(TypeError):
        dca.ENV["injected"] = {}  # type: ignore[index]
    with pytest.raises(TypeError):
        dca.ENV["whisper_loop_fast"]["VS_WHISPER_STT"] = "stub"  # type: ignore[index]
    with pytest.raises(TypeError):
        dca.EXPECT_MODE["injected"] = "pipecat"  # type: ignore[index]

    # 2. _load rejects control chars, oversized mode names, and NUL paths
    with pytest.raises(ValueError, match="mode"):
        dca._load("bad\x00mode", ROOT / "server" / "pipecat" / "pipeline.py")
    with pytest.raises(ValueError, match="mode"):
        dca._load("a" * (dca.MAX_MODE_CHARS + 1), ROOT / "server" / "pipecat" / "pipeline.py")
    with pytest.raises(ValueError, match="path"):
        dca._load("pipecat", "/tmp/bad\x00path.py")

    # 3. Huge exception message is cleanly bounded to MAX_ERROR_CHARS
    huge = "X" * (dca.MAX_ERROR_CHARS + 500)
    monkeypatch.setattr(dca, "_load", lambda _m, _p: (_ for _ in ()).throw(RuntimeError(huge)))
    res = dca.run(["pipecat"])
    assert res["ok"] is False
    err = res["modes"]["pipecat"]["error"]
    assert len(err) == dca.MAX_ERROR_CHARS
    assert err.endswith("...")

    # 4. os.environ is restored even if env setup fails before _load runs
    monkeypatch.setenv("VS_WHISPER_STT", "orig_stt")
    monkeypatch.setenv("VS_WHISPER_LOOP_PROFILE", "orig_profile")
    monkeypatch.setattr(dca, "ENV", types.MappingProxyType({"whisper_loop_fast": {"VS_WHISPER_STT": "bad\x00val"}}))
    res_env = dca.run(["whisper_loop_fast"])
    assert res_env["ok"] is False
    assert os.environ["VS_WHISPER_STT"] == "orig_stt"
    assert os.environ["VS_WHISPER_LOOP_PROFILE"] == "orig_profile"


def test_cycle730_ws_loopback_mapping_and_main_exit_guards(monkeypatch, tmp_path, capsys):
    """Cycle 730: pipecat_ws_loopback_probe accepts Mapping events/messages, guards memoryview cast, and enforces strict bool ok in main()."""
    import json
    import types

    lp = _load_mod("pipecat_ws_loopback_probe_c730", "scripts/voice/probes/pipecat_ws_loopback_probe.py")
    lb_src = (ROOT / "scripts/voice/probes/pipecat_ws_loopback_probe.py").read_text(encoding="utf-8")
    assert "isinstance(ev, Mapping)" in lb_src
    assert "isinstance(parsed, Mapping)" in lb_src
    assert "except (BufferError, TypeError, ValueError):" in lb_src

    (tmp_path / "fixtures" / "audio").mkdir(parents=True)
    (tmp_path / "fixtures" / "audio" / "probe_clip_24k.pcm").write_bytes(b"\x00\x01" * 2400)
    monkeypatch.setattr(lp, "ROOT", tmp_path)
    monkeypatch.setattr(lp.wl, "preload_models", lambda **kw: {"ok": True})

    async def _fake_truthy_nonbool(pcm16, bargein_after_ms=None, sim_one_way_ms=0.0):
        return {"ok": "false"}

    monkeypatch.setattr(lp, "run_one_ws_trial", _fake_truthy_nonbool)
    assert lp.main() == 1
    capsys.readouterr()

    async def _fake_ro_ok(pcm16, bargein_after_ms=None, sim_one_way_ms=0.0):
        return types.MappingProxyType({"ok": True})

    monkeypatch.setattr(lp, "run_one_ws_trial", _fake_ro_ok)
    assert lp.main() == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["trials"]["full_reply"]["ok"] is True


def test_cycle731_ws_phone_reconnect_and_mode_switch_guards(monkeypatch, tmp_path, capsys):
    """Cycle 731: pipecat_ws_phone_probe, pipecat_ws_reconnect_probe, and pipecat_ws_mode_switch_probe reject control-char names and wire_sr > sys.maxsize, guard memoryview casts, accept Mapping events/messages, and enforce strict boolean exit checks in main()."""
    import asyncio
    import json
    import sys
    import types

    ph = _load_mod("pipecat_ws_phone_probe_c731", "scripts/voice/probes/pipecat_ws_phone_probe.py")
    rc = _load_mod("pipecat_ws_reconnect_probe_c731", "scripts/voice/probes/pipecat_ws_reconnect_probe.py")
    ms = _load_mod("pipecat_ws_mode_switch_probe_c731", "scripts/voice/probes/pipecat_ws_mode_switch_probe.py")

    (tmp_path / "fixtures" / "audio").mkdir(parents=True)
    clip1 = tmp_path / "fixtures" / "audio" / "probe_clip_24k.pcm"
    clip2 = tmp_path / "fixtures" / "audio" / "synth_pause_clip_24k.pcm"
    pcm = b"\x00\x01" * (24000 * 3)
    clip1.write_bytes(pcm)
    clip2.write_bytes(pcm)

    # 1. Control-char name & wire_sr > sys.maxsize rejections
    with pytest.raises(ValueError, match="control chars"):
        asyncio.run(ph.run_profile("bad\x00name", clip1, 8000, 0.0, 0.0, 0.0, None))
    with pytest.raises(ValueError, match="sys.maxsize"):
        asyncio.run(ph.run_profile("ok_name", clip1, sys.maxsize + 1, 0.0, 0.0, 0.0, None))

    with pytest.raises(ValueError, match="control chars"):
        asyncio.run(rc._run_profile(name="bad\nname", disconnect_phase="mid_tts", clip1_24k=b"\x00\x01" * 100, clip2_24k=b"\x00\x01" * 100, wire_sr=8000, one_way_ms=0.0, jitter_ms=0.0, loss_pct=0.0, echo_db=-12.0, echo_delay_ms=40.0, rt60_ms=400.0, seed=1))
    with pytest.raises(ValueError, match="sys.maxsize"):
        asyncio.run(rc._run_profile(name="ok_name", disconnect_phase="mid_tts", clip1_24k=b"\x00\x01" * 100, clip2_24k=b"\x00\x01" * 100, wire_sr=sys.maxsize + 1, one_way_ms=0.0, jitter_ms=0.0, loss_pct=0.0, echo_db=-12.0, echo_delay_ms=40.0, rt60_ms=400.0, seed=1))

    with pytest.raises(ValueError, match="control chars"):
        asyncio.run(ms.run_mode_switch_profile("bad\x7fname", clip1, clip2, 8000, 0.0, 0.0, 0.0))
    with pytest.raises(ValueError, match="sys.maxsize"):
        asyncio.run(ms.run_mode_switch_profile("ok_name", clip1, clip2, sys.maxsize + 1, 0.0, 0.0, 0.0))

    # 2. Source-level Mapping & memoryview guard checks across all 3 probes
    for rel in (
        "scripts/voice/probes/pipecat_ws_phone_probe.py",
        "scripts/voice/probes/pipecat_ws_reconnect_probe.py",
        "scripts/voice/probes/pipecat_ws_mode_switch_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "isinstance(ev, Mapping)" in src
        assert "except (BufferError, TypeError, ValueError):" in src

    # 3. main() strict boolean exit checks & MappingProxyType normalization
    monkeypatch.setattr(ph, "ROOT", tmp_path)
    monkeypatch.setattr(ph.wl, "preload_models", lambda **kw: {"ok": True})
    async def _ph_truthy(**kw):
        return {"ok": "false"}
    monkeypatch.setattr(ph, "run_profile", _ph_truthy)
    assert ph.main() == 1
    capsys.readouterr()

    async def _ph_ok(**kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(ph, "run_profile", _ph_ok)
    assert ph.main() == 0
    ph_out = json.loads(capsys.readouterr().out)
    assert ph_out["profiles"]["wideband_16k_clean"]["ok"] is True

    monkeypatch.setattr(rc, "ROOT", tmp_path)
    monkeypatch.setattr(rc.wl, "preload_models", lambda **kw: {"ok": True})
    async def _rc_truthy(**kw):
        return {"passed": 1}
    monkeypatch.setattr(rc, "_run_profile", _rc_truthy)
    assert rc.main() == 1
    capsys.readouterr()

    async def _rc_ok(**kw):
        return types.MappingProxyType({"passed": True})
    monkeypatch.setattr(rc, "_run_profile", _rc_ok)
    assert rc.main() == 0
    rc_out = json.loads(capsys.readouterr().out)
    assert rc_out["all_passed"] is True

    monkeypatch.setattr(ms, "ROOT", tmp_path)
    monkeypatch.setattr(ms.wl, "preload_models", lambda **kw: {"ok": True})
    async def _ms_truthy(**kw):
        return {"pass": "true"}
    monkeypatch.setattr(ms, "run_mode_switch_profile", _ms_truthy)
    assert ms.main() == 1
    capsys.readouterr()

    async def _ms_ok(**kw):
        return types.MappingProxyType({"pass": True})
    monkeypatch.setattr(ms, "run_mode_switch_profile", _ms_ok)
    assert ms.main() == 0
    ms_out = json.loads(capsys.readouterr().out)
    assert ms_out["all_pass"] is True


def test_cycle732_ws_multiturn_hybrid_and_acoustic_guards(tmp_path, monkeypatch, capsys):
    """Cycle 732: ws_multiturn, ws_hybrid & ws_acoustic control-char, maxsize, Mapping, memoryview & strict exit guards."""
    import json
    import types
    import numpy as np

    mt = _load_mod("pipecat_ws_multiturn_c732", "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py")
    hy = _load_mod("pipecat_ws_hybrid_c732", "scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py")
    ac = _load_mod("pipecat_ws_acoustic_c732", "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py")

    fix_dir = tmp_path / "fixtures" / "audio"
    fix_dir.mkdir(parents=True)
    clip1 = fix_dir / "probe_clip_24k.pcm"
    clip2 = fix_dir / "synth_pause_clip_24k.pcm"
    pcm = np.zeros(24000 * 3, dtype=np.int16).tobytes()
    clip1.write_bytes(pcm)
    clip2.write_bytes(pcm)
    f32 = np.zeros(1600, dtype=np.float32)

    # 1. Control-char name rejection & sys.maxsize upper bound
    for bad in ("bad\x00name", "bad\nname", "bad\x7fname"):
        with pytest.raises(ValueError, match="control"):
            asyncio.run(mt.run_multiturn_profile(bad, clip1, clip2, 8000, 0.0, 0.0, 0.0))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(hy.run_hybrid_bargein_profile(bad, clip1, clip2, 8000, 0.0, 0.0, 0.0))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(ac.run_case(bad, f32, None))

    with pytest.raises(ValueError, match="positive int"):
        mt._validate_pos_int(sys.maxsize + 1, "wire_sr")
    with pytest.raises(ValueError, match="positive int"):
        hy._validate_pos_int(sys.maxsize + 1, "wire_sr")

    # 2. Source-level Mapping + memoryview cast guards
    for rel in (
        "scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py",
        "scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "isinstance(ev, Mapping)" in src
        assert "except (BufferError, TypeError, ValueError):" in src

    # 3. main() strict boolean exit checks & MappingProxyType normalization
    monkeypatch.setattr(mt, "ROOT", tmp_path)
    monkeypatch.setattr(mt.wl, "preload_models", lambda **kw: {"ok": True})
    async def _mt_truthy(**kw):
        return {"ok": "false"}
    monkeypatch.setattr(mt, "run_multiturn_profile", _mt_truthy)
    assert mt.main() == 1
    capsys.readouterr()

    async def _mt_ok(**kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(mt, "run_multiturn_profile", _mt_ok)
    assert mt.main() == 0
    mt_out = json.loads(capsys.readouterr().out)
    assert mt_out["profiles"]["wideband_16k_multiturn"]["ok"] is True

    monkeypatch.setattr(hy, "ROOT", tmp_path)
    monkeypatch.setattr(hy.wl, "preload_models", lambda **kw: {"ok": True})
    async def _hy_truthy(**kw):
        return {"passed": 1}
    monkeypatch.setattr(hy, "run_hybrid_bargein_profile", _hy_truthy)
    assert hy.main() == 1
    capsys.readouterr()

    async def _hy_ok(**kw):
        return types.MappingProxyType({"passed": True})
    monkeypatch.setattr(hy, "run_hybrid_bargein_profile", _hy_ok)
    assert hy.main() == 0
    hy_out = json.loads(capsys.readouterr().out)
    assert hy_out["all_passed"] is True

    monkeypatch.setattr(ac, "ROOT", tmp_path)
    monkeypatch.setattr(ac.wl, "preload_models", lambda **kw: {"ok": True})
    async def _ac_truthy(*args, **kw):
        return {"ok": "true"}
    monkeypatch.setattr(ac, "run_case", _ac_truthy)
    with pytest.raises(SystemExit) as exc_info:
        asyncio.run(ac.main())
    assert exc_info.value.code == 1
    capsys.readouterr()

    async def _ac_ok(*args, **kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(ac, "run_case", _ac_ok)
    asyncio.run(ac.main())
    ac_out = json.loads(capsys.readouterr().out)
    assert ac_out["ok"] is True
    assert len(ac_out["cases"]) == 2


def test_cycle733_ws_resumption_and_rapid_multi_bargein_guards(tmp_path, monkeypatch, capsys):
    """Cycle 733: ws_bargein_to_resumption, ws_pre_tts_resumption & ws_rapid_multi_bargein guards."""
    import json
    import types
    import numpy as np

    br = _load_mod("pipecat_ws_bargein_resump_c733", "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py")
    pt = _load_mod("pipecat_ws_pre_tts_resump_c733", "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py")
    rm = _load_mod("pipecat_ws_rapid_multi_c733", "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py")

    fix_dir = tmp_path / "fixtures" / "audio"
    fix_dir.mkdir(parents=True)
    clip1 = fix_dir / "probe_clip_24k.pcm"
    clip2 = fix_dir / "synth_pause_clip_24k.pcm"
    pcm = np.zeros(24000 * 3, dtype=np.int16).tobytes()
    clip1.write_bytes(pcm)
    clip2.write_bytes(pcm)

    # 1. Control-char name rejection & sys.maxsize upper bound
    for bad in ("bad\x00name", "bad\nname", "bad\x7fname"):
        with pytest.raises(ValueError, match="control"):
            asyncio.run(br.run_bargein_to_resumption_profile(bad, clip1, clip2, 8000, 0.0, 0.0, 0.0))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(pt.run_pre_tts_resumption_profile(bad, clip1, clip2, 8000, 0.0, 0.0, 0.0))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(rm.run_rapid_multi_bargein_profile(bad, clip1, clip2, 8000, 0.0, 0.0, 0.0))

    with pytest.raises(ValueError, match="positive int"):
        br._validate_pos_int("wire_sr", sys.maxsize + 1)
    with pytest.raises(ValueError, match="positive int"):
        pt._validate_pos_int(sys.maxsize + 1, "wire_sr")
    with pytest.raises(ValueError, match="positive int"):
        rm._validate_pos_int(sys.maxsize + 1, "wire_sr")

    # 2. Source-level Mapping + memoryview cast guards
    for rel in (
        "scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py",
        "scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py",
        "scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py",
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert "isinstance(ev, Mapping)" in src
        assert "if not isinstance(msg, Mapping):" in src
        assert "except (BufferError, TypeError, ValueError):" in src
        assert 'encoding="utf-8"' in src

    # 3. main() strict boolean exit checks & MappingProxyType normalization
    monkeypatch.setattr(br, "ROOT", tmp_path)
    monkeypatch.setattr(br.wl, "preload_models", lambda **kw: {"ok": True})
    async def _br_truthy(**kw):
        return {"passed": "true"}
    monkeypatch.setattr(br, "run_bargein_to_resumption_profile", _br_truthy)
    assert br.main() == 1
    capsys.readouterr()

    async def _br_ok(**kw):
        return types.MappingProxyType({"passed": True})
    monkeypatch.setattr(br, "run_bargein_to_resumption_profile", _br_ok)
    assert br.main() == 0
    br_out = json.loads(capsys.readouterr().out)
    assert br_out["all_passed"] is True

    monkeypatch.setattr(pt, "ROOT", tmp_path)
    monkeypatch.setattr(pt.wl, "preload_models", lambda **kw: {"warmup_ms": {"stt": 1.0}})
    async def _pt_truthy(**kw):
        return {"passed": 1}
    monkeypatch.setattr(pt, "run_pre_tts_resumption_profile", _pt_truthy)
    assert pt.main() == 1
    capsys.readouterr()

    async def _pt_ok(**kw):
        return types.MappingProxyType({"passed": True})
    monkeypatch.setattr(pt, "run_pre_tts_resumption_profile", _pt_ok)
    assert pt.main() == 0
    pt_out = json.loads(capsys.readouterr().out)
    assert pt_out["all_passed"] is True

    monkeypatch.setattr(rm, "ROOT", tmp_path)
    monkeypatch.setattr(rm.wl, "preload_models", lambda **kw: {"ok": True})
    async def _rm_truthy(**kw):
        return {"passed": "yes"}
    monkeypatch.setattr(rm, "run_rapid_multi_bargein_profile", _rm_truthy)
    assert rm.main() == 1
    capsys.readouterr()

    async def _rm_ok(**kw):
        return types.MappingProxyType({"passed": True})
    monkeypatch.setattr(rm, "run_rapid_multi_bargein_profile", _rm_ok)
    assert rm.main() == 0
    rm_out = json.loads(capsys.readouterr().out)
    assert rm_out["all_passed"] is True


def test_cycle734_ws_4g_handoff_and_mid_utterance_stress_guards(tmp_path, monkeypatch, capsys):
    """Cycle 734: ws_4g_louder_reverb, ws_handoff_ambient & ws_mid_utterance_stress guards."""
    import json
    import types
    import numpy as np

    fg = _load_mod("pipecat_ws_4g_louder_c734", "scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py")
    ha = _load_mod("pipecat_ws_handoff_ambient_c734", "scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py")
    ms = _load_mod("pipecat_ws_mid_utterance_stress_c734", "scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py")

    clip = np.zeros(1600, dtype=np.int16)

    # 1. Control-char name/profile rejection & sys.maxsize upper bounds
    for bad in ("bad\x00name", "bad\nname", "bad\x7fname"):
        with pytest.raises(ValueError, match="control"):
            asyncio.run(fg.run_case(bad, "ok", 8000, clip, None))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(fg.run_case("ok", bad, 8000, clip, None))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(ha.run_multiturn_net_case(bad, 8000, clip, clip, clip))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(ms.run_stress_case(bad, 16000, [(0.2, 8000)], clip, clip))

    for mod in (fg, ha, ms):
        with pytest.raises(ValueError, match="positive int"):
            mod._validate_pos_int("wire_sr", sys.maxsize + 1)
        with pytest.raises(ValueError, match="non-negative int"):
            mod._validate_nonneg_int("seed", sys.maxsize + 1)

    with pytest.raises(ValueError, match="non-negative int"):
        asyncio.run(fg.run_case("p", "n", 8000, clip, None, seed=sys.maxsize + 1))
    with pytest.raises(ValueError, match="non-negative int"):
        asyncio.run(ha.run_multiturn_net_case("p", 8000, clip, clip, clip, seed=sys.maxsize + 1))
    with pytest.raises(ValueError, match="non-negative int"):
        asyncio.run(ms.run_stress_case("n", 16000, [(0.2, 8000)], clip, clip, seed=sys.maxsize + 1))

    # 2. Source-level Mapping + memoryview cast + UTF-8 write guards
    for rel, mapping_expr in (
        ("scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py", "if not isinstance(data, Mapping):"),
        ("scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py", "if not isinstance(data, Mapping):"),
        ("scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py", "if not isinstance(ev, Mapping):"),
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert mapping_expr in src
        assert "except (BufferError, TypeError, ValueError):" in src
        assert 'encoding="utf-8"' in src

    # 3. main() strict boolean exit checks & MappingProxyType normalization
    fix_dir = tmp_path / "fixtures" / "audio"
    fix_dir.mkdir(parents=True)
    pcm = np.zeros(24000, dtype=np.int16).tobytes()
    (fix_dir / "probe_clip_24k.pcm").write_bytes(pcm)
    (fix_dir / "synth_pause_clip_24k.pcm").write_bytes(pcm)

    monkeypatch.setattr(fg, "ROOT", tmp_path)
    monkeypatch.setattr(fg.wl, "preload_models", lambda **kw: {"ok": True})
    async def _fg_truthy(*a, **kw):
        return {"ok": "true"}
    monkeypatch.setattr(fg, "run_case", _fg_truthy)
    with pytest.raises(SystemExit) as exc_fg:
        asyncio.run(fg.main())
    assert exc_fg.value.code == 1
    capsys.readouterr()

    async def _fg_ok(*a, **kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(fg, "run_case", _fg_ok)
    asyncio.run(fg.main())
    fg_lines = capsys.readouterr().out.strip().splitlines()
    assert "ALL_OK=True" in fg_lines[-1]

    monkeypatch.setattr(ha, "ROOT", tmp_path)
    monkeypatch.setenv("VS_PROBE_OUT", str(tmp_path / "probe-results" / "ha.json"))
    monkeypatch.setattr(ha.wl, "preload_models", lambda **kw: {"ok": True})
    async def _ha_truthy(*a, **kw):
        return {"name": "x", "ok": 1}
    monkeypatch.setattr(ha, "run_multiturn_net_case", _ha_truthy)
    assert asyncio.run(ha.main()) == 1
    capsys.readouterr()

    async def _ha_ok(*a, **kw):
        return types.MappingProxyType({"name": "x", "ok": True})
    monkeypatch.setattr(ha, "run_multiturn_net_case", _ha_ok)
    assert asyncio.run(ha.main()) == 0
    capsys.readouterr()

    monkeypatch.setattr(ms, "_ROOT", tmp_path)
    monkeypatch.setattr(ms, "preload_ws_local_models", lambda **kw: {"ok": True})
    async def _ms_truthy(*a, **kw):
        return {"ok": "yes"}
    monkeypatch.setattr(ms, "run_stress_case", _ms_truthy)
    with pytest.raises(SystemExit) as exc_ms:
        asyncio.run(ms.main())
    assert exc_ms.value.code == 1
    capsys.readouterr()

    async def _ms_ok(*a, **kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(ms, "run_stress_case", _ms_ok)
    asyncio.run(ms.main())
    ms_out = json.loads(capsys.readouterr().out)
    assert ms_out["all_ok"] is True


def test_cycle735_ws_wire_switch_and_reverb_3g_guards(tmp_path, monkeypatch, capsys):
    """Cycle 735: ws_mid_utterance_wire_switch, ws_multiturn_3g, ws_reverb_phone & ws_wire_switch_hands_free guards."""
    import json
    import types
    import numpy as np

    mu = _load_mod("pipecat_ws_mid_utt_ws_c735", "scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py")
    m3 = _load_mod("pipecat_ws_multiturn_3g_c735", "scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py")
    rp = _load_mod("pipecat_ws_reverb_phone_c735", "scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py")
    hf = _load_mod("pipecat_ws_wire_switch_hf_c735", "scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py")

    clip = np.zeros(1600, dtype=np.float32)

    # 1. Control-char name/profile rejection & sys.maxsize upper bounds
    for bad in ("bad\x00name", "bad\nname", "bad\x7fname"):
        with pytest.raises(ValueError, match="control"):
            asyncio.run(mu.run_mid_utterance_case(bad, 16000, 8000, clip, None))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(m3.run_multiturn_case(bad, 8000, clip, clip, clip))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(m3.run_3g_case(bad, "ok", 8000, clip, None))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(m3.run_3g_case("ok", bad, 8000, clip, None))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(rp.run_case(bad, "ok", 8000, clip, None))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(rp.run_case("ok", bad, 8000, clip, None))
        with pytest.raises(ValueError, match="control"):
            asyncio.run(hf.run_case(bad, clip, None, [16000, 8000]))

    for mod in (mu, m3, rp, hf):
        with pytest.raises(ValueError, match="positive int"):
            mod._validate_pos_int(sys.maxsize + 1, "wire_sr")
        with pytest.raises(ValueError, match="non-negative int"):
            mod._validate_nonneg_int(sys.maxsize + 1, "seed")

    with pytest.raises(ValueError, match="non-negative int"):
        m3.build_reverb_rir(8000, 400.0, seed=sys.maxsize + 1)
    with pytest.raises(ValueError, match="non-negative int"):
        asyncio.run(m3.run_3g_case("p", "n", 8000, clip, None, seed=sys.maxsize + 1))
    with pytest.raises(ValueError, match="non-negative int"):
        rp.build_reverb_rir(8000, 400.0, seed=sys.maxsize + 1)

    # 2. Source-level Mapping + memoryview cast + UTF-8 write guards
    for rel, mapping_expr in (
        ("scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py", "if not isinstance(ev, Mapping):"),
        ("scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py", "if not isinstance(data, Mapping):"),
        ("scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py", "if not isinstance(data, Mapping):"),
        ("scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py", "if not isinstance(ev, Mapping):"),
    ):
        src = (ROOT / rel).read_text(encoding="utf-8")
        assert mapping_expr in src
        assert "except (BufferError, TypeError, ValueError):" in src
        assert 'encoding="utf-8"' in src

    # 3. main() strict boolean exit checks & MappingProxyType normalization
    fix_dir = tmp_path / "fixtures" / "audio"
    fix_dir.mkdir(parents=True)
    pcm = np.zeros(24000, dtype=np.int16).tobytes()
    (fix_dir / "probe_clip_24k.pcm").write_bytes(pcm)
    (fix_dir / "synth_pause_clip_24k.pcm").write_bytes(pcm)

    # pipecat_ws_mid_utterance_wire_switch_probe.main()
    monkeypatch.setattr(mu, "_ROOT", tmp_path)
    monkeypatch.setattr(mu, "preload_ws_local_models", lambda **kw: {"ok": True})
    async def _mu_truthy(*a, **kw):
        return {"ok": "yes"}
    monkeypatch.setattr(mu, "run_mid_utterance_case", _mu_truthy)
    with pytest.raises(SystemExit) as exc_mu:
        asyncio.run(mu.main())
    assert exc_mu.value.code == 1
    capsys.readouterr()

    async def _mu_ok(*a, **kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(mu, "run_mid_utterance_case", _mu_ok)
    asyncio.run(mu.main())
    mu_out = json.loads(capsys.readouterr().out)
    assert mu_out["all_ok"] is True

    # pipecat_ws_multiturn_3g_acoustic_bargein_probe.main()
    monkeypatch.setattr(m3, "ROOT", tmp_path)
    monkeypatch.setenv("VS_PROBE_OUT", str(tmp_path / "probe-results" / "m3.json"))
    monkeypatch.setattr(m3.wl, "preload_models", lambda **kw: {"ok": True})
    async def _m3_truthy(*a, **kw):
        return {"name": "x", "ok": 1}
    monkeypatch.setattr(m3, "run_multiturn_case", _m3_truthy)
    monkeypatch.setattr(m3, "run_3g_case", _m3_truthy)
    assert asyncio.run(m3.main()) == 1
    capsys.readouterr()

    async def _m3_ok(*a, **kw):
        return types.MappingProxyType({"name": "x", "ok": True})
    monkeypatch.setattr(m3, "run_multiturn_case", _m3_ok)
    monkeypatch.setattr(m3, "run_3g_case", _m3_ok)
    assert asyncio.run(m3.main()) == 0
    capsys.readouterr()

    # pipecat_ws_reverb_phone_acoustic_bargein_probe.main()
    monkeypatch.setattr(rp, "ROOT", tmp_path)
    monkeypatch.setattr(rp.wl, "preload_models", lambda **kw: {"ok": True})
    async def _rp_truthy(*a, **kw):
        return {"ok": "true"}
    monkeypatch.setattr(rp, "run_case", _rp_truthy)
    with pytest.raises(SystemExit) as exc_rp:
        asyncio.run(rp.main())
    assert exc_rp.value.code == 1
    capsys.readouterr()

    async def _rp_ok(*a, **kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(rp, "run_case", _rp_ok)
    asyncio.run(rp.main())
    rp_lines = capsys.readouterr().out.strip().splitlines()
    assert "ALL_OK=True" in rp_lines[-1]

    # pipecat_ws_wire_switch_hands_free_probe.main()
    monkeypatch.setattr(hf, "ROOT", tmp_path)
    monkeypatch.setattr(hf.wl, "preload_models", lambda **kw: {"ok": True})
    async def _hf_truthy(*a, **kw):
        return {"ok": 1}
    monkeypatch.setattr(hf, "run_case", _hf_truthy)
    with pytest.raises(SystemExit) as exc_hf:
        asyncio.run(hf.main())
    assert exc_hf.value.code == 1
    capsys.readouterr()

    async def _hf_ok(*a, **kw):
        return types.MappingProxyType({"ok": True})
    monkeypatch.setattr(hf, "run_case", _hf_ok)
    asyncio.run(hf.main())
    hf_out = json.loads(capsys.readouterr().out)
    assert hf_out["ok"] is True
