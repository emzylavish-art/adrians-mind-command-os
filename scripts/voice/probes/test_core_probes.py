"""Regression tests for core Voice Stream probe scripts."""

from __future__ import annotations

import json
import math
import os
import sys

import pytest

PROBES_DIR = os.path.dirname(os.path.abspath(__file__))
if PROBES_DIR not in sys.path:
    sys.path.insert(0, PROBES_DIR)

import _common
import barge_in_probe
import network_latency_probe
import stt_probe
import tts_probe
import v2v_budget_probe


def test_common_voice_base_and_auth_headers(monkeypatch):
    monkeypatch.delenv("XAI_VOICE_BASE", raising=False)
    assert _common.voice_base() == "https://api.x.ai"

    monkeypatch.setenv("XAI_VOICE_BASE", "  https://voice.example.test/  ")
    assert _common.voice_base() == "https://voice.example.test"

    monkeypatch.setenv("XAI_VOICE_BASE", "   ")
    assert _common.voice_base() == "https://api.x.ai"

    for bad in ("ftp://example.com", "not-a-url", "file:///etc/passwd", "https://"):
        with pytest.raises(ValueError):
            _common.voice_base(bad)

    monkeypatch.delenv(_common.KEY_ENV, raising=False)
    with pytest.raises(ValueError):
        _common.auth_headers()
    monkeypatch.setenv(_common.KEY_ENV, "   ")
    with pytest.raises(ValueError):
        _common.auth_headers()


def test_common_timings_summarize_and_redaction(monkeypatch, capsys):
    monkeypatch.setenv(_common.KEY_ENV, "test-secret-token-xyz")
    assert _common.redact_secret("failed with test-secret-token-xyz here") == "failed with [REDACTED] here"

    assert _common.summarize_ms([]) == {"n": 0}
    s = _common.summarize_ms([10, 20, 30, 40, 50])
    assert s["n"] == 5 and s["p50_ms"] == 30.0 and s["max_ms"] == 50.0

    for bad in ([float("nan")], [float("inf")], [-1.0], [True]):
        with pytest.raises(ValueError):
            _common.summarize_ms(bad)

    for bad_timing in ({"a": float("nan")}, {"a": -0.5}, {"a": True}):
        with pytest.raises(ValueError):
            _common.ok("p", bad_timing)

    rc = _common.fail("p", "leaked test-secret-token-xyz", {"t": 1.5}, {"extra": True})
    assert rc == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"
    assert "test-secret-token-xyz" not in out["error"]
    assert "[REDACTED]" in out["error"]
    assert out["extra"] is True


def test_common_timed_http_validation():
    for bad_timeout in (0, -1, float("nan"), float("inf"), True):
        with pytest.raises(ValueError):
            _common.timed_http("GET", "https://api.x.ai/v1/models", timeout=bad_timeout)
    for bad_url in ("file:///etc/passwd", "ftp://api.x.ai", "no-scheme"):
        with pytest.raises(ValueError):
            _common.timed_http("GET", bad_url)


@pytest.mark.parametrize("mod", [stt_probe, tts_probe])
def test_stt_and_tts_probe_exit_codes(mod, monkeypatch, capsys):
    monkeypatch.delenv(_common.KEY_ENV, raising=False)
    monkeypatch.delenv("XAI_VOICE_BASE", raising=False)
    assert mod.main() == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "SKIPPED"

    monkeypatch.setenv("XAI_VOICE_BASE", "ftp://bad.host")
    assert mod.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"

    monkeypatch.setenv("XAI_VOICE_BASE", "https://api.x.ai")
    monkeypatch.setenv(_common.KEY_ENV, "dummy-key")
    monkeypatch.setattr(mod, "timed_http", lambda *a, **k: (401, 12.3, "unauthorized"))
    assert mod.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"

    monkeypatch.setattr(mod, "timed_http", lambda *a, **k: (200, 15.0, "{}"))
    assert mod.main() == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "OK"


def test_network_latency_probe_hardening(monkeypatch, capsys):
    for bad_url in ("", "http://api.x.ai", "not-a-url", "https://"):
        with pytest.raises(ValueError):
            network_latency_probe.tls_rtt_ms(bad_url)
    for bad_timeout in (0, -2, float("nan"), True):
        with pytest.raises(ValueError):
            network_latency_probe.tls_rtt_ms("https://api.x.ai", timeout=bad_timeout)

    monkeypatch.delenv(_common.KEY_ENV, raising=False)
    monkeypatch.delenv("XAI_VOICE_BASE", raising=False)

    # TLS failure must FAIL (exit 1), not SKIP (exit 0)
    monkeypatch.setattr(network_latency_probe, "tls_rtt_ms", lambda *a, **k: (_ for _ in ()).throw(OSError("unreachable")))
    assert network_latency_probe.main() == 1
    assert json.loads(capsys.readouterr().out)["status"] == "FAIL"

    # TLS ok without key -> PARTIAL (exit 0)
    monkeypatch.setattr(network_latency_probe, "tls_rtt_ms", lambda *a, **k: 25.5)
    assert network_latency_probe.main() == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "PARTIAL"
    assert payload["timings_ms"]["tls_handshake_ms"] == 25.5

    # TLS ok with key + HTTP 500 -> FAIL (exit 1), not OK
    monkeypatch.setenv(_common.KEY_ENV, "dummy-key")
    monkeypatch.setattr(network_latency_probe, "timed_http", lambda *a, **k: (500, 40.0, "err"))
    assert network_latency_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"
    assert payload["http_status"] == 500

    # TLS ok with key + HTTP 200 -> OK (exit 0)
    monkeypatch.setattr(network_latency_probe, "timed_http", lambda *a, **k: (200, 30.0, "{}"))
    assert network_latency_probe.main() == 0
    assert json.loads(capsys.readouterr().out)["status"] == "OK"


def test_v2v_budget_verdict_and_last_network(monkeypatch, tmp_path):
    assert v2v_budget_probe.verdict([]) == {"n": 0, "pass": None}
    assert v2v_budget_probe.verdict([400, 600, 900])["pass"] is True
    assert v2v_budget_probe.verdict([400, 600, 1000])["pass"] is False

    for bad_samples in ([float("nan"), 500], [float("inf")], [-5], [True]):
        with pytest.raises(ValueError):
            v2v_budget_probe.verdict(bad_samples)
    for bad_target in (0, -100, float("nan"), True):
        with pytest.raises(ValueError):
            v2v_budget_probe.verdict([500], target=bad_target)

    # Non-dict JSON in network_latency.json returns None instead of AttributeError
    fake_probes = tmp_path / "scripts" / "voice" / "probes"
    fake_results = tmp_path / "probe-results"
    fake_probes.mkdir(parents=True)
    fake_results.mkdir(parents=True)
    (fake_results / "network_latency.json").write_text("[1, 2, 3]")
    monkeypatch.setattr(v2v_budget_probe, "HERE", str(fake_probes))
    assert v2v_budget_probe.last_network() is None


def test_barge_in_probe_bounds():
    for bad in (0, -1, True):
        with pytest.raises(ValueError):
            barge_in_probe.local_cancel_loop_ms(bad)
        with pytest.raises(ValueError):
            barge_in_probe.scripted_adapter_timeline(bad)
        with pytest.raises(ValueError):
            barge_in_probe.bus_xai_realtime_timing(bad)
        with pytest.raises(ValueError):
            barge_in_probe.bus_feeder_pipeline_timing(runs=bad)
        with pytest.raises(ValueError):
            barge_in_probe.mode_switch_router_timing(runs=bad)

    with pytest.raises(ValueError):
        barge_in_probe.bus_feeder_pipeline_timing(runs=1, mode="invalid_mode")

    assert math.isfinite(barge_in_probe.local_cancel_loop_ms(1))
    s = barge_in_probe.scripted_adapter_timeline(1)
    assert s["guard_correct"] is True
    b = barge_in_probe.bus_xai_realtime_timing(1)
    assert b["cancel_returned"] == 1


def test_cycle548_port_and_huge_int_guards(monkeypatch):
    # Invalid / zero ports in XAI_VOICE_BASE must be rejected, valid ones kept.
    for bad in ("https://api.x.ai:0", "https://api.x.ai:bad", "https://api.x.ai:99999", "http://api.x.ai:-1"):
        with pytest.raises(ValueError, match="port"):
            _common.voice_base(bad)
    assert _common.voice_base("https://api.x.ai:8443/") == "https://api.x.ai:8443"
    assert _common.voice_base("https://api.x.ai:") == "https://api.x.ai:"

    # tls_rtt_ms must not silently probe 443 for an explicit ":0" and must reject bad ports with ValueError.
    for bad in ("https://api.x.ai:0", "https://api.x.ai:bad", "https://api.x.ai:99999"):
        with pytest.raises(ValueError, match="port"):
            network_latency_probe.tls_rtt_ms(bad)

    # Huge ints overflow float()/math.isfinite(); they must raise ValueError, not OverflowError.
    big = 10**400
    with pytest.raises(ValueError):
        _common.summarize_ms([big])
    with pytest.raises(ValueError):
        _common.ok("p", {"a": big})
    with pytest.raises(ValueError):
        _common.timed_http("GET", "https://api.x.ai", timeout=big)
    with pytest.raises(ValueError):
        network_latency_probe.tls_rtt_ms("https://api.x.ai", timeout=big)
    with pytest.raises(ValueError):
        v2v_budget_probe.verdict([big])
    with pytest.raises(ValueError):
        v2v_budget_probe.verdict([1], target=big)


def test_cycle548_last_network_non_finite_does_not_crash_main(monkeypatch, tmp_path, capsys):
    fake_probes = tmp_path / "scripts" / "voice" / "probes"
    fake_results = tmp_path / "probe-results"
    fake_probes.mkdir(parents=True)
    fake_results.mkdir(parents=True)
    monkeypatch.setattr(v2v_budget_probe, "HERE", str(fake_probes))
    monkeypatch.delenv(_common.KEY_ENV, raising=False)
    for content in (
        '{"status": "OK", "timings_ms": {"tls_handshake_ms": NaN}}',
        '{"status": "OK", "timings_ms": {"tls_handshake_ms": Infinity}}',
        '{"status": NaN}',
    ):
        (fake_results / "network_latency.json").write_text(content)
        assert v2v_budget_probe.last_network() is None
        assert v2v_budget_probe.main() == 0
        payload = json.loads(capsys.readouterr().out)
        assert payload["status"] == "SKIPPED"
        assert payload["last_network_probe"] is None

    (fake_results / "network_latency.json").write_text(
        '{"status": "PARTIAL", "timings_ms": {"tls_handshake_ms": 28.39}, "ts_unix_ms": 5}'
    )
    assert v2v_budget_probe.last_network() == {
        "status": "PARTIAL",
        "timings_ms": {"tls_handshake_ms": 28.39},
        "ts_unix_ms": 5,
    }
def test_cycle549_reserved_extra_keys_and_url_method_guards(capsys):
    for bad_key in ("probe", "status", "reason", "ts_unix_ms"):
        with pytest.raises(ValueError, match="reserved"):
            _common.skip("p", "r", {bad_key: "override"})
    for bad_key in ("probe", "status", "timings_ms", "ts_unix_ms"):
        with pytest.raises(ValueError, match="reserved"):
            _common.ok("p", {"a": 1.0}, {bad_key: "override"})
    for bad_key in ("probe", "status", "error", "timings_ms", "ts_unix_ms"):
        with pytest.raises(ValueError, match="reserved"):
            _common.fail("p", "e", {"a": 1.0}, {bad_key: "override"})

    with pytest.raises(ValueError, match="dict"):
        _common.skip("p", "r", ["not", "a", "dict"])  # type: ignore[arg-type]

    # voice_base rejects query strings and fragments that would mangle /v1/models
    for bad_base in ("https://api.x.ai?foo=bar", "https://api.x.ai#frag", "https://api.x.ai/v1?x=1"):
        with pytest.raises(ValueError, match="query or fragment"):
            _common.voice_base(bad_base)

    # timed_http rejects empty/non-string method and invalid/zero ports
    for bad_method in ("", "   ", 123):
        with pytest.raises(ValueError, match="method"):
            _common.timed_http(bad_method, "https://api.x.ai/v1/models")  # type: ignore[arg-type]
    for bad_url in ("https://api.x.ai:0/v1/models", "https://api.x.ai:bad/v1/models", "https://api.x.ai:99999/v1/models"):
        with pytest.raises(ValueError, match="port"):
            _common.timed_http("GET", bad_url)
    assert capsys.readouterr().out == ""


def test_cycle549_verdict_iterables_and_stt_tts_value_error_handling(monkeypatch, capsys):
    # Empty generator must return n=0 instead of IndexError; non-empty generator must work.
    assert v2v_budget_probe.verdict(x for x in []) == {"n": 0, "pass": None}
    res = v2v_budget_probe.verdict(x for x in [300, 600, 900])
    assert res == {"n": 3, "p50_ms": 600, "p95_ms": 900, "pass": True}

    # None, strings, bytes, and non-iterables must raise ValueError instead of returning n=0 or TypeError.
    for bad in (None, "123", b"123", 42):
        with pytest.raises(ValueError, match="samples iterable"):
            v2v_budget_probe.verdict(bad)  # type: ignore[arg-type]

    # stt_probe and tts_probe turn ValueError from timed_http/auth_headers into clean FAIL JSON.
    for mod in (stt_probe, tts_probe):
        monkeypatch.setenv("XAI_VOICE_BASE", "https://api.x.ai")
        monkeypatch.setenv(_common.KEY_ENV, "dummy-key")
        monkeypatch.setattr(mod, "timed_http", lambda *a, **k: (_ for _ in ()).throw(ValueError("bad port")))
        assert mod.main() == 1
        payload = json.loads(capsys.readouterr().out)
        assert payload["status"] == "FAIL"
        assert "bad port" in payload["error"]


def test_cycle552_barge_in_unhashable_mode_and_safe_round_guards():
    for bad_mode in (["pipecat"], {"mode": "pipecat"}, None, 123, True):
        with pytest.raises(ValueError):
            barge_in_probe.bus_feeder_pipeline_timing(runs=1, mode=bad_mode)

    for bad_metric in (True, False, float("nan"), float("inf"), float("-inf"), 10**400, "1.0"):
        with pytest.raises(ValueError):
            barge_in_probe._safe_round(bad_metric)
    assert barge_in_probe._safe_round(1.23456, 3) == 1.235


def test_cycle560_common_input_and_buffer_guards(monkeypatch, capsys):
    for bad_raw in (123, True, ["https://api.x.ai"]):
        with pytest.raises(ValueError, match="XAI_VOICE_BASE"):
            _common.voice_base(bad_raw)  # type: ignore[arg-type]

    monkeypatch.setenv(_common.KEY_ENV, "secret-token-xyz")
    assert _common.redact_secret(RuntimeError("leaked secret-token-xyz")) == "leaked [REDACTED]"

    for bad_timings in ("bad", None, [1.0], {"": 1.0}, {123: 1.0}):
        with pytest.raises(ValueError):
            _common._validate_timings(bad_timings)  # type: ignore[arg-type]

    for bad_samples in ("123", b"123", None, 42):
        with pytest.raises(ValueError, match="samples"):
            _common.summarize_ms(bad_samples)  # type: ignore[arg-type]

    for bad_probe in ("", "   ", None, 123):
        with pytest.raises(ValueError, match="probe"):
            _common.skip(bad_probe, "reason")  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="probe"):
            _common.ok(bad_probe, {})  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="probe"):
            _common.fail(bad_probe, "err")  # type: ignore[arg-type]

    for bad_url in (None, 123, "https://api.x.ai\r\nX-Inject: 1"):
        with pytest.raises(ValueError, match="HTTP URL"):
            _common.timed_http("GET", bad_url)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="headers"):
        _common.timed_http("GET", "https://api.x.ai/v1/models", headers="bad")  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="header names"):
        _common.timed_http("GET", "https://api.x.ai/v1/models", headers={"X-Num": 1})  # type: ignore[dict-item]
    with pytest.raises(ValueError, match="body"):
        _common.timed_http("POST", "https://api.x.ai/v1/models", body="not-bytes")  # type: ignore[arg-type]
    mv = memoryview(bytearray(b"abc"))
    mv.release()
    with pytest.raises(ValueError, match="body buffer"):
        _common.timed_http("POST", "https://api.x.ai/v1/models", body=mv)  # type: ignore[arg-type]
    assert capsys.readouterr().out == ""

def test_cycle561_core_probe_crlf_buffer_and_error_guards(monkeypatch, capsys):
    # _common.voice_base rejects CR/LF injection
    with pytest.raises(ValueError, match="XAI_VOICE_BASE"):
        _common.voice_base("https://api.x.ai\r\nX-Inject: 1")

    # _common.summarize_ms rejects bytearray and memoryview (instead of iterating byte ints)
    for bad_buf in (bytearray(b"abc"), memoryview(b"abc")):
        with pytest.raises(ValueError, match="samples"):
            _common.summarize_ms(bad_buf)  # type: ignore[arg-type]

    # _common.timed_http rejects CR/LF/whitespace in method and empty/CRLF headers
    for bad_method in ("GET\r\nX-Inject: 1", "GET POST"):
        with pytest.raises(ValueError, match="method"):
            _common.timed_http(bad_method, "https://api.x.ai/v1/models")
    for bad_hdrs in (
        {"": "val"},
        {"   ": "val"},
        {"X-Bad\r\n": "val"},
        {"X-Test": "ok\r\nX-Inject: 1"},
    ):
        with pytest.raises(ValueError, match="header"):
            _common.timed_http("GET", "https://api.x.ai/v1/models", headers=bad_hdrs)

    # network_latency_probe.tls_rtt_ms rejects non-str and CR/LF URLs
    for bad_url in (None, 123, b"https://api.x.ai", "", "https://api.x.ai\r\n"):
        with pytest.raises(ValueError, match="https URL"):
            network_latency_probe.tls_rtt_ms(bad_url)  # type: ignore[arg-type]

    # network_latency_probe.main turns ValueError from timed_http into clean FAIL JSON
    monkeypatch.setenv("XAI_VOICE_BASE", "https://api.x.ai")
    monkeypatch.setenv(_common.KEY_ENV, "dummy-secret-key")
    monkeypatch.setattr(network_latency_probe, "tls_rtt_ms", lambda *a, **k: 12.5)
    monkeypatch.setattr(
        network_latency_probe,
        "timed_http",
        lambda *a, **k: (_ for _ in ()).throw(ValueError("bad header")),
    )
    assert network_latency_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"
    assert "bad header" in payload["error"]
    assert payload["timings_ms"]["tls_handshake_ms"] == 12.5

    # v2v_budget_probe.verdict rejects memoryview instead of iterating byte values
    with pytest.raises(ValueError, match="samples iterable"):
        v2v_budget_probe.verdict(memoryview(b"abc"))  # type: ignore[arg-type]

    # barge_in_probe.local_cancel_loop_ms clamps negative clock deltas to 0.0
    ticks = iter([10.0, 9.0])
    monkeypatch.setattr(barge_in_probe.time, "perf_counter", lambda: next(ticks))
    assert barge_in_probe.local_cancel_loop_ms(iterations=1) == 0.0


def test_cycle591_timed_http_closes_http_error_response(monkeypatch):
    import io
    import urllib.error

    closed: list[str] = []

    class TrackingHTTPError(urllib.error.HTTPError):
        def __init__(self, label: str, *, read_raises: bool = False, close_raises: bool = False):
            super().__init__(
                url="https://api.x.ai/v1/models",
                code=429,
                msg="Too Many Requests",
                hdrs=None,
                fp=io.BytesIO(b"rate limited"),
            )
            self._label = label
            self._read_raises = read_raises
            self._close_raises = close_raises

        def read(self, amt=None):
            if self._read_raises:
                raise OSError("broken pipe")
            return self.fp.read(amt)

        def close(self):
            closed.append(self._label)
            super().close()
            if self._close_raises:
                raise OSError("close failed")

    # Normal HTTPError: body read + response closed
    monkeypatch.setattr(
        _common.urllib.request,
        "urlopen",
        lambda req, timeout=None: (_ for _ in ()).throw(TrackingHTTPError("ok_read")),
    )
    code, elapsed, snippet = _common.timed_http("GET", "https://api.x.ai/v1/models")
    assert code == 429
    assert elapsed >= 0.0
    assert "rate limited" in snippet
    assert closed == ["ok_read"]

    # HTTPError where read() raises and close() raises: still returns (429, ...) and attempted close
    monkeypatch.setattr(
        _common.urllib.request,
        "urlopen",
        lambda req, timeout=None: (_ for _ in ()).throw(
            TrackingHTTPError("bad_read_and_close", read_raises=True, close_raises=True)
        ),
    )
    code2, elapsed2, snippet2 = _common.timed_http("GET", "https://api.x.ai/v1/models")
    assert code2 == 429
    assert elapsed2 >= 0.0
    assert "429" in snippet2
    assert closed == ["ok_read", "bad_read_and_close"]
def test_cycle592_barge_in_probe_closes_feeder_and_cancels_tasks_on_failure(monkeypatch):
    import pipecat.tests.utils as pc_utils
    from bus_feeder import SpeakStateBusFeeder

    # Happy path still measures bus->TTS stop and mode-switch router cleanly
    res_pc = barge_in_probe.bus_feeder_pipeline_timing(runs=1, mode="pipecat")
    assert res_pc["runs"] == 1
    assert res_pc["stopped"] == 1
    res_rt = barge_in_probe.mode_switch_router_timing(runs=1)
    assert res_rt["runs"] == 1
    assert res_rt["switch_to_outgoing_tts_stop"]["stopped"] == 1
    assert res_rt["bargein_to_incoming_tts_stop"]["stopped"] == 1

    # Failure in run_test must close feeder and cancel sibling tasks without hanging
    closed_count = 0
    orig_close = SpeakStateBusFeeder.close

    def tracked_close(self):
        nonlocal closed_count
        closed_count += 1
        return orig_close(self)

    async def boom(*args, **kwargs):
        raise RuntimeError("injected pipeline crash")

    monkeypatch.setattr(SpeakStateBusFeeder, "close", tracked_close)
    monkeypatch.setattr(pc_utils, "run_test", boom)

    with pytest.raises(RuntimeError, match="injected pipeline crash"):
        barge_in_probe.bus_feeder_pipeline_timing(runs=1, mode="pipecat")
    assert closed_count >= 1

    before = closed_count
    with pytest.raises(RuntimeError, match="injected pipeline crash"):
        barge_in_probe.mode_switch_router_timing(runs=1)
    assert closed_count > before


def test_cycle627_core_probes_honesty_validation_and_redaction(monkeypatch, capsys):
    # 1. _common recursively redacts secrets inside extra dicts/lists and covers OPENAI_API_KEY too
    monkeypatch.setenv(_common.KEY_ENV, "xai-secret-value-627")
    monkeypatch.setenv("OPENAI_API_KEY", "openai-secret-value-627")
    assert _common.ok(
        "p",
        {"t": 1.0},
        {"nested": {"msg": "saw xai-secret-value-627", "items": ["ok", "openai-secret-value-627"]}},
    ) == 0
    payload = json.loads(capsys.readouterr().out)
    assert "xai-secret-value-627" not in json.dumps(payload)
    assert "openai-secret-value-627" not in json.dumps(payload)
    assert payload["nested"]["msg"] == "saw [REDACTED]"
    assert payload["nested"]["items"][1] == "[REDACTED]"

    # _common.partial validates timings and rejects reserved extra keys
    with pytest.raises(ValueError):
        _common.partial("p", "r", {"t": float("nan")})
    with pytest.raises(ValueError, match="reserved"):
        _common.partial("p", "r", {"t": 1.0}, {"status": "OK"})
    assert _common.partial("p", "leaked xai-secret-value-627", {"t": 2.5}, {"note": "xai-secret-value-627"}) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "PARTIAL"
    assert "[REDACTED]" in payload["reason"]
    assert payload["note"] == "[REDACTED]"

    # 2. network_latency_probe fails cleanly on non-finite / negative t_tls or t_auth instead of crashing
    monkeypatch.setenv("XAI_VOICE_BASE", "https://api.x.ai")
    monkeypatch.delenv(_common.KEY_ENV, raising=False)
    for bad_tls in (float("nan"), float("inf"), -3.0, True):
        monkeypatch.setattr(network_latency_probe, "tls_rtt_ms", lambda *a, _v=bad_tls, **k: _v)
        assert network_latency_probe.main() == 1
        payload = json.loads(capsys.readouterr().out)
        assert payload["status"] == "FAIL"
        assert "TLS RTT failed" in payload["error"]

    monkeypatch.setenv(_common.KEY_ENV, "dummy-key")
    monkeypatch.setattr(network_latency_probe, "tls_rtt_ms", lambda *a, **k: 12.0)
    for bad_auth in (float("nan"), -1.0, True):
        monkeypatch.setattr(network_latency_probe, "timed_http", lambda *a, _v=bad_auth, **k: (200, _v, "{}"))
        assert network_latency_probe.main() == 1
        payload = json.loads(capsys.readouterr().out)
        assert payload["status"] == "FAIL"
        assert payload["timings_ms"]["tls_handshake_ms"] == 12.0

    # 3. stt_probe and tts_probe handle non-finite t_models, unexpected exceptions, None snippet, and emit http_status on fail
    for mod in (stt_probe, tts_probe):
        monkeypatch.setattr(mod, "timed_http", lambda *a, **k: (200, float("nan"), "{}"))
        assert mod.main() == 1
        assert json.loads(capsys.readouterr().out)["status"] == "FAIL"

        monkeypatch.setattr(mod, "timed_http", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom")))
        assert mod.main() == 1
        payload = json.loads(capsys.readouterr().out)
        assert payload["status"] == "FAIL" and "boom" in payload["error"]

        monkeypatch.setattr(mod, "timed_http", lambda *a, **k: (503, 9.5, None))
        assert mod.main() == 1
        payload = json.loads(capsys.readouterr().out)
        assert payload["status"] == "FAIL"
        assert payload["http_status"] == 503

    # 4. barge_in_probe fails honestly if scripted self-checks fail
    monkeypatch.setattr(barge_in_probe, "local_cancel_loop_ms", lambda: 0.01)
    monkeypatch.setattr(barge_in_probe, "bus_feeder_pipeline_timing", lambda mode="pipecat": {"kind": "STUB", "mode": mode})
    monkeypatch.setattr(barge_in_probe, "mode_switch_router_timing", lambda: {"kind": "STUB"})
    monkeypatch.setattr(barge_in_probe, "scripted_adapter_timeline", lambda: {"guard_correct": True})
    monkeypatch.setattr(barge_in_probe, "bus_xai_realtime_timing", lambda: {"runs": 5, "cancel_returned": 5})
    assert barge_in_probe.main() == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "SKIPPED"
    assert payload["bus_xai_realtime"] == {"runs": 5, "cancel_returned": 5}

    monkeypatch.setattr(barge_in_probe, "scripted_adapter_timeline", lambda: {"guard_correct": False})
    assert barge_in_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"
    assert "echo-guard" in payload["error"]

    monkeypatch.setattr(barge_in_probe, "scripted_adapter_timeline", lambda: {"guard_correct": True})
    monkeypatch.setattr(barge_in_probe, "bus_xai_realtime_timing", lambda: {"runs": 5, "cancel_returned": 4})
    assert barge_in_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"
    assert "cancel_returned" in payload["error"]

    # 5. v2v_budget_probe fails honestly if scripted_self_check fails
    monkeypatch.setattr(
        v2v_budget_probe,
        "scripted_self_check",
        lambda: {"adapter_measured_equals_fixture": False, "verdict_logic_expected_fail": True},
    )
    assert v2v_budget_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL"
    assert "self-check failed" in payload["error"]


def test_cycle644_common_redacts_dict_keys_and_preslice_body(monkeypatch, capsys):
    """Cycle 644: _redact_value redacts string dict keys; timed_http redacts before slicing [:200]."""
    secret = "xai-cycle644-secret-token-9876543210"
    monkeypatch.setenv(_common.KEY_ENV, secret)

    # 1. Dict keys containing secrets are redacted in ok()/extra output
    assert _common.ok("p_redact", {"a": 1.0}, extra={f"key-{secret}": f"val-{secret}"}) == 0
    out = capsys.readouterr().out
    assert secret not in out
    payload = json.loads(out)
    assert "key-[REDACTED]" in payload
    assert payload["key-[REDACTED]"] == "val-[REDACTED]"

    # 2. Secret straddling byte 200 in timed_http success body is redacted before [:200] slice
    body_bytes = ("A" * 190 + secret + "Z" * 50).encode("utf-8")

    class _FakeResp:
        status = 200

        def read(self, n=-1):
            return body_bytes[:n] if n >= 0 else body_bytes

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    monkeypatch.setattr(_common.urllib.request, "urlopen", lambda req, timeout=15.0: _FakeResp())
    status, elapsed, snippet = _common.timed_http("GET", "https://api.x.ai/v1/models")
    assert status == 200
    assert elapsed >= 0.0
    assert secret not in snippet
    assert "xai-cycle644" not in snippet
    assert snippet.endswith("[REDACTED]")


def test_cycle653_core_probe_url_timeout_and_bargein_bounds(monkeypatch, capsys):
    """Cycle 653: control/whitespace URL guards, MAX_TIMEOUT_S cap, and barge-in iteration/run/main guards."""
    # 1. _common.voice_base & timed_http reject control chars, embedded whitespace, and huge timeouts
    for bad_url in (
        "https://api.x.ai/v1\tmodels",
        "https://api.x.ai/v1 models",
        "https://api.x.ai/v1\x00models",
    ):
        with pytest.raises(ValueError):
            _common.voice_base(bad_url)
        with pytest.raises(ValueError):
            _common.timed_http("GET", bad_url)
        with pytest.raises(ValueError):
            network_latency_probe.tls_rtt_ms(bad_url)

    with pytest.raises(ValueError):
        _common.timed_http("GET", "https://api.x.ai/v1/models", timeout=_common.MAX_TIMEOUT_S + 1.0)
    with pytest.raises(ValueError):
        network_latency_probe.tls_rtt_ms("https://api.x.ai", timeout=_common.MAX_TIMEOUT_S + 1.0)

    # 2. barge_in_probe caps iterations and runs to prevent unbounded loops
    with pytest.raises(ValueError):
        barge_in_probe.local_cancel_loop_ms(iterations=barge_in_probe.MAX_ITERATIONS + 1)
    with pytest.raises(ValueError):
        barge_in_probe.scripted_adapter_timeline(iterations=barge_in_probe.MAX_ITERATIONS + 1)
    with pytest.raises(ValueError):
        barge_in_probe.bus_xai_realtime_timing(iterations=barge_in_probe.MAX_ITERATIONS + 1)
    with pytest.raises(ValueError):
        barge_in_probe.bus_feeder_pipeline_timing(runs=barge_in_probe.MAX_RUNS + 1)
    with pytest.raises(ValueError):
        barge_in_probe.mode_switch_router_timing(runs=barge_in_probe.MAX_RUNS + 1)

    # 3. barge_in_probe.main catches unexpected benchmark errors and emits structured FAIL JSON
    monkeypatch.setattr(barge_in_probe, "local_cancel_loop_ms", lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("boom")))
    assert barge_in_probe.main() == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"
    assert "RuntimeError: boom" in out["error"]


def test_cycle654_stt_and_tts_probe_reject_invalid_http_status(monkeypatch, capsys):
    """Cycle 654: stt_probe and tts_probe reject bool, non-int, and out-of-range HTTP status codes cleanly."""
    monkeypatch.setenv(_common.KEY_ENV, "xai-cycle654-test-key")
    for mod in (stt_probe, tts_probe):
        for bad_status in (True, "200", None, 99, 600, object()):
            monkeypatch.setattr(mod, "timed_http", lambda *a, _s=bad_status, **kw: (_s, 12.5, "ok"))
            assert mod.main() == 1
            out = json.loads(capsys.readouterr().out)
            assert out["status"] == "FAIL"
            assert "invalid HTTP status" in out["error"]


def test_cycle681_common_redacts_xai_api_key_caps_errors_and_guards_headers(monkeypatch):
    """Cycle 681: _common redacts XAI_API_KEY, redacts secrets across HTTPError 200-byte boundary, and rejects bad headers."""
    import io
    import urllib.error

    secret = "xai-cycle681-secret-token-987654321"
    monkeypatch.setenv("XAI_API_KEY", secret)
    assert "[REDACTED]" in _common.redact_secret(f"leak={secret}")
    assert secret not in _common.redact_secret(f"leak={secret}")

    # Invalid header names (colon, whitespace, NUL/control) and header values (NUL/control) rejected
    for bad_headers in (
        {"Bad:Name": "v"},
        {"Bad Name": "v"},
        {"Bad\x00Name": "v"},
        {"X-Test": "val\x00ue"},
        {"X-Test": "val\x7fue"},
    ):
        with pytest.raises(ValueError, match="invalid header"):
            _common.timed_http("GET", "https://api.x.ai/v1/models", headers=bad_headers)

    # HTTPError with secret straddling byte 200 must redact cleanly and cap snippet at 200 chars
    body_bytes = (b"A" * 190) + secret.encode("utf-8") + (b"B" * 100)

    def _raise_http_err(*_a, **_kw):
        raise urllib.error.HTTPError(
            "https://api.x.ai/v1/models",
            500,
            "Server Error",
            hdrs=None,
            fp=io.BytesIO(body_bytes),
        )

    monkeypatch.setattr(_common.urllib.request, "urlopen", _raise_http_err)
    code, elapsed, snippet = _common.timed_http("GET", "https://api.x.ai/v1/models")
    assert code == 500
    assert elapsed >= 0.0
    assert len(snippet) <= 200
    assert secret[:12] not in snippet
    assert "[REDACTED]" in snippet

    # Generic Exception snippet is also redacted and capped at 200 chars
    def _raise_generic(*_a, **_kw):
        raise RuntimeError(("X" * 250) + secret)

    monkeypatch.setattr(_common.urllib.request, "urlopen", _raise_generic)
    code2, _, snippet2 = _common.timed_http("GET", "https://api.x.ai/v1/models")
    assert code2 == -1
    assert len(snippet2) == 200
    assert secret not in snippet2
def test_cycle683_network_probe_status_and_preslice_redaction_in_core_probes(monkeypatch, capsys):
    """Cycle 683: network_latency_probe validates HTTP status; core probes redact secrets before slicing snippets."""
    secret = "xai-cycle683-secret-token-abcdef123456"
    monkeypatch.setenv(_common.KEY_ENV, secret)

    # network_latency_probe rejects bool, non-int, and out-of-range HTTP status codes cleanly
    monkeypatch.setattr(network_latency_probe, "tls_rtt_ms", lambda *a, **kw: 15.0)
    for bad_status in (True, "200", None, 99, 600, object()):
        monkeypatch.setattr(network_latency_probe, "timed_http", lambda *a, _s=bad_status, **kw: (_s, 11.2, "ok"))
        assert network_latency_probe.main() == 1
        out = json.loads(capsys.readouterr().out)
        assert out["status"] == "FAIL"
        assert "invalid HTTP status" in out["error"]

    # Secrets straddling char 80 (auth_snippet) and char 120 (error reason) must not leak prefixes
    straddle_80 = ("A" * 70) + secret + ("B" * 40)
    monkeypatch.setattr(network_latency_probe, "timed_http", lambda *a, **kw: (502, 18.0, straddle_80))
    assert network_latency_probe.main() == 1
    net_out = json.loads(capsys.readouterr().out)
    assert net_out["status"] == "FAIL"
    assert secret[:10] not in net_out["auth_snippet"]
    assert "[REDACTED]" in net_out["auth_snippet"]
    assert secret[:10] not in net_out["error"]

    straddle_120 = ("C" * 110) + secret + ("D" * 40)
    for mod in (stt_probe, tts_probe, network_latency_probe):
        monkeypatch.setattr(mod, "timed_http", lambda *a, **kw: (500, 14.0, straddle_120))
        assert mod.main() == 1
        err_out = json.loads(capsys.readouterr().out)
        assert err_out["status"] == "FAIL"
        assert secret[:10] not in err_out["error"]
        assert "[REDACTED]" in err_out["error"]

def test_cycle684_barge_in_and_v2v_probe_redaction_and_self_check_guards(monkeypatch, capsys):
    """Cycle 684: barge_in_probe & v2v_budget_probe redact secrets in errors and fail on stub pipeline self-check regressions."""
    secret = "xai-cycle684-secret-token-987654321"
    monkeypatch.setenv(_common.KEY_ENV, secret)

    # 1. barge_in_probe redacts secrets when an exception is raised in main()
    monkeypatch.setattr(
        barge_in_probe,
        "local_cancel_loop_ms",
        lambda: (_ for _ in ()).throw(RuntimeError(f"boom {secret}")),
    )
    assert barge_in_probe.main() == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"
    assert secret not in out["error"]
    assert "[REDACTED]" in out["error"]

    # 2. barge_in_probe fails when bus_feeder_pipecat / whisper_loop / mode_switch_router miss runs
    monkeypatch.setattr(barge_in_probe, "local_cancel_loop_ms", lambda: 0.01)
    monkeypatch.setattr(barge_in_probe, "scripted_adapter_timeline", lambda: {"guard_correct": True})
    monkeypatch.setattr(barge_in_probe, "bus_xai_realtime_timing", lambda: {"runs": 5, "cancel_returned": 5})
    monkeypatch.setattr(
        barge_in_probe,
        "bus_feeder_pipeline_timing",
        lambda mode="pipecat": {"kind": "IN-PROCESS", "runs": 4, "stopped": 3 if mode == "pipecat" else 4},
    )
    monkeypatch.setattr(barge_in_probe, "mode_switch_router_timing", lambda: {"kind": "UNAVAILABLE", "reason": "no venv"})
    assert barge_in_probe.main() == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"
    assert "bus_feeder_pipecat stopped mismatch (3/4)" in out["error"]

    monkeypatch.setattr(
        barge_in_probe,
        "bus_feeder_pipeline_timing",
        lambda mode="pipecat": {"kind": "IN-PROCESS", "runs": 4, "stopped": 4},
    )
    monkeypatch.setattr(
        barge_in_probe,
        "mode_switch_router_timing",
        lambda: {
            "kind": "IN-PROCESS",
            "runs": 4,
            "switch_to_outgoing_tts_stop": {"stopped": 4},
            "bargein_to_incoming_tts_stop": {"stopped": 2},
            "incoming_kept_speaking_through_switch": 4,
        },
    )
    assert barge_in_probe.main() == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"
    assert "mode_switch_router self-check mismatch" in out["error"]

    # When all in-process runs succeed, main() proceeds to SKIP (no live duplex harness)
    monkeypatch.setattr(
        barge_in_probe,
        "mode_switch_router_timing",
        lambda: {
            "kind": "IN-PROCESS",
            "runs": 4,
            "switch_to_outgoing_tts_stop": {"stopped": 4},
            "bargein_to_incoming_tts_stop": {"stopped": 4},
            "incoming_kept_speaking_through_switch": 4,
        },
    )
    assert barge_in_probe.main() == 0
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "SKIPPED"

    # 3. v2v_budget_probe redacts secrets in main() exceptions and rejects non-dict self-check results
    monkeypatch.setattr(
        v2v_budget_probe,
        "scripted_self_check",
        lambda: (_ for _ in ()).throw(RuntimeError(f"v2v fail {secret}")),
    )
    assert v2v_budget_probe.main() == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"
    assert secret not in out["error"]
    assert "[REDACTED]" in out["error"]

    monkeypatch.setattr(v2v_budget_probe, "scripted_self_check", lambda: None)
    assert v2v_budget_probe.main() == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL"


def test_common_cycle718_bounds_control_chars_and_cycle_safe_redaction(monkeypatch):
    # 1. auth_headers rejects NUL / control chars beyond CR/LF
    for bad_key in ("abc\x07def", "abc\x1bdef", "abc\x7fdef"):
        monkeypatch.setenv(_common.KEY_ENV, bad_key)
        with pytest.raises(ValueError, match="control"):
            _common.auth_headers()

    # 2. voice_base and timed_http enforce MAX_URL_CHARS
    oversized_url = "https://api.x.ai/" + ("a" * (_common.MAX_URL_CHARS + 1))
    with pytest.raises(ValueError, match="exceeds"):
        _common.voice_base(oversized_url)
    with pytest.raises(ValueError, match="exceeds"):
        _common.timed_http("GET", oversized_url)

    # 3. timed_http enforces MAX_HTTP_BODY_BYTES for bytes and memoryview
    monkeypatch.setattr(_common, "MAX_HTTP_BODY_BYTES", 8)
    with pytest.raises(ValueError, match="exceeds maximum"):
        _common.timed_http("POST", "https://api.x.ai/v1/models", body=b"012345678")
    with pytest.raises(ValueError, match="exceeds maximum"):
        _common.timed_http("POST", "https://api.x.ai/v1/models", body=memoryview(b"012345678"))

    # 4. summarize_ms enforces MAX_SAMPLES
    monkeypatch.setattr(_common, "MAX_SAMPLES", 3)
    assert _common.summarize_ms([1.0, 2.0, 3.0])["n"] == 3
    with pytest.raises(ValueError, match="exceeds maximum"):
        _common.summarize_ms([1.0, 2.0, 3.0, 4.0])

    # 5. _redact_value rejects circular references and excessive nesting cleanly
    cyclic: dict = {}
    cyclic["self"] = cyclic
    with pytest.raises(ValueError, match="circular"):
        _common._redact_value(cyclic)

    deep: object = "leaf"
    for _ in range(_common.MAX_REDACT_DEPTH + 2):
        deep = [deep]
    with pytest.raises(ValueError, match="maximum depth"):
        _common._redact_value(deep)


def test_cycle728_probes_common_mapping_and_control_char_guards(monkeypatch, capsys):
    from types import MappingProxyType

    monkeypatch.setenv(_common.KEY_ENV, "xai-secret-728")

    # 1. _redact_value redacts secrets inside MappingProxyType and returns plain dict
    redacted = _common._redact_value(
        MappingProxyType({"k": MappingProxyType({"msg": "leak xai-secret-728"})})
    )
    assert isinstance(redacted, dict)
    assert redacted == {"k": {"msg": "leak [REDACTED]"}}

    # 2. ok() accepts MappingProxyType for timings_ms and extra
    rc = _common.ok(
        "probe_ok",
        MappingProxyType({"t_ms": 1.25}),
        MappingProxyType({"note": "saw xai-secret-728"}),
    )
    assert rc == 0
    out = json.loads(capsys.readouterr().out)
    assert out["timings_ms"] == {"t_ms": 1.25}
    assert out["note"] == "saw [REDACTED]"

    # 3. Control-character rejection in probe name, timing keys, extra keys, and HTTP method
    for bad in ("bad\nname", "bad\x00name", "bad\x7fname"):
        with pytest.raises(ValueError, match="probe"):
            _common.ok(bad, {"t": 1.0})
        with pytest.raises(ValueError, match="timing key"):
            _common.ok("p", {bad: 1.0})
        with pytest.raises(ValueError, match="extra key"):
            _common.ok("p", {"t": 1.0}, {bad: "v"})
    with pytest.raises(ValueError, match="HTTP method"):
        _common.timed_http("GET\r\n", "https://api.x.ai/v1/models")

    # 4. timed_http accepts MappingProxyType headers
    captured_headers = {}

    class _FakeResp:
        status = 200
        def read(self, _n=-1):
            return b"ok"
        def __enter__(self):
            return self
        def __exit__(self, *a):
            return False

    def _fake_urlopen(req, timeout=None):
        captured_headers.update(dict(req.header_items()))
        return _FakeResp()

    monkeypatch.setattr(_common.urllib.request, "urlopen", _fake_urlopen)
    status, _ms, body = _common.timed_http(
        "GET",
        "https://api.x.ai/v1/models",
        headers=MappingProxyType({"X-Test": "ok"}),
    )
    assert status == 200 and body == "ok"
    assert captured_headers.get("X-test") == "ok"


def test_cycle729_barge_in_and_v2v_mapping_and_bounds_guards(monkeypatch, capsys):
    """Cycle 729: barge_in_probe and v2v_budget_probe accept Mapping results and reject bool/non-positive/malformed router fields."""
    from types import MappingProxyType
    import barge_in_probe
    import v2v_budget_probe

    monkeypatch.delenv("XAI_VOICE_API_KEY", raising=False)

    # 1. barge_in_probe accepts MappingProxyType results across all self-checks
    monkeypatch.setattr(barge_in_probe, "local_cancel_loop_ms", lambda: 0.01)
    monkeypatch.setattr(
        barge_in_probe,
        "scripted_adapter_timeline",
        lambda: MappingProxyType({"guard_correct": True}),
    )
    monkeypatch.setattr(
        barge_in_probe,
        "bus_feeder_pipeline_timing",
        lambda mode="pipecat": MappingProxyType({"kind": "IN-PROCESS", "runs": 3, "stopped": 3}),
    )
    monkeypatch.setattr(
        barge_in_probe,
        "bus_xai_realtime_timing",
        lambda: MappingProxyType({"runs": 5, "cancel_returned": 5}),
    )
    monkeypatch.setattr(
        barge_in_probe,
        "mode_switch_router_timing",
        lambda: MappingProxyType({
            "kind": "IN-PROCESS",
            "runs": 2,
            "switch_to_outgoing_tts_stop": MappingProxyType({"stopped": 2}),
            "bargein_to_incoming_tts_stop": MappingProxyType({"stopped": 2}),
            "incoming_kept_speaking_through_switch": 2,
        }),
    )
    rc = barge_in_probe.main()
    assert rc == 0  # SKIPPED (key absent), not FAILED
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "SKIPPED"

    # 2. barge_in_probe rejects bool runs / None==None bypass and non-Mapping router sub-objects
    monkeypatch.setattr(
        barge_in_probe,
        "bus_xai_realtime_timing",
        lambda: {"runs": True, "cancel_returned": 1},
    )
    rc = barge_in_probe.main()
    assert rc == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL" and "bus_xai_realtime_timing" in out["error"]

    monkeypatch.setattr(
        barge_in_probe,
        "bus_xai_realtime_timing",
        lambda: {"runs": 5, "cancel_returned": 5},
    )
    monkeypatch.setattr(
        barge_in_probe,
        "mode_switch_router_timing",
        lambda: {
            "kind": "IN-PROCESS",
            "runs": 2,
            "switch_to_outgoing_tts_stop": "not-a-mapping",
            "bargein_to_incoming_tts_stop": {"stopped": 2},
            "incoming_kept_speaking_through_switch": 2,
        },
    )
    rc = barge_in_probe.main()
    assert rc == 1
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "FAIL" and "mode_switch_router" in out["error"]

    # 3. v2v_budget_probe accepts MappingProxyType from scripted_self_check and last_network
    monkeypatch.setattr(
        v2v_budget_probe,
        "scripted_self_check",
        lambda: MappingProxyType({
            "adapter_measured_equals_fixture": True,
            "verdict_logic_expected_fail": True,
        }),
    )
    monkeypatch.setattr(
        v2v_budget_probe,
        "last_network",
        lambda: MappingProxyType({"status": "OK", "timings_ms": {"tls_ms": 12.3}, "ts_unix_ms": 1}),
    )
    rc = v2v_budget_probe.main()
    assert rc == 0  # SKIPPED (key absent)
    out = json.loads(capsys.readouterr().out)
    assert out["status"] == "SKIPPED"


def test_cycle739_utility_and_budget_probes_hardening(tmp_path, monkeypatch, capsys):
    import importlib.util
    from pathlib import Path

    root = Path(__file__).resolve().parents[3]

    def _load_mod(name: str, rel: str):
        spec = importlib.util.spec_from_file_location(name, root / rel)
        assert spec is not None and spec.loader is not None
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    dry_mod = _load_mod("dry_construct_all_c739", "scripts/voice/dry_construct_all.py")
    synth_mod = _load_mod("make_synth_pause_clip_c739", "scripts/voice/make_synth_pause_clip.py")
    gaps_mod = _load_mod("make_gap_fixtures_c739", "scripts/voice/probes/make_gap_fixtures.py")
    live_mod = _load_mod("live_xai_realtime_probe_c739", "scripts/voice/probes/live_xai_realtime_probe.py")

    # 1. dry_construct_all._load rejects control chars in Path/str, bytes PathLike, and oversized paths
    class _BytesPath:
        def __fspath__(self):
            return b"/tmp/foo.py"

    for bad_path in (
        "bad\npath.py",
        Path("bad\rpath.py"),
        Path("   "),
        _BytesPath(),
        "a" * (dry_mod.MAX_PATH_CHARS + 1),
    ):
        with pytest.raises(ValueError):
            dry_mod._load("pipecat", bad_path)  # type: ignore[arg-type]

    # dry_construct_all.main enforces strict boolean out["ok"] is True
    monkeypatch.setattr(dry_mod, "run", lambda modes: {"ok": 1, "modes": {}})
    assert dry_mod.main(["--mode", "pipecat"]) == 1
    capsys.readouterr()

    # 2. barge_in_probe bounds _is_pos_int to sys.maxsize and rejects negative local_ms or non-mapping sub-results
    assert barge_in_probe._is_pos_int(sys.maxsize) is True
    assert barge_in_probe._is_pos_int(sys.maxsize + 1) is False

    monkeypatch.setattr(barge_in_probe, "local_cancel_loop_ms", lambda: -0.5)
    monkeypatch.setattr(barge_in_probe, "scripted_adapter_timeline", lambda: {"guard_correct": True})
    monkeypatch.setattr(barge_in_probe, "bus_feeder_pipeline_timing", lambda mode="pipecat": {"runs": 1, "stopped": 1})
    monkeypatch.setattr(barge_in_probe, "bus_xai_realtime_timing", lambda: {"runs": 1, "cancel_returned": 1})
    monkeypatch.setattr(
        barge_in_probe,
        "mode_switch_router_timing",
        lambda: {
            "runs": 1,
            "switch_to_outgoing_tts_stop": {"stopped": 1},
            "bargein_to_incoming_tts_stop": {"stopped": 1},
            "incoming_kept_speaking_through_switch": 1,
        },
    )
    assert barge_in_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL" and "negative local_cancel_flag_ms" in payload["error"]

    monkeypatch.setattr(barge_in_probe, "local_cancel_loop_ms", lambda: 0.1)
    monkeypatch.setattr(barge_in_probe, "bus_feeder_pipeline_timing", lambda mode="pipecat": "bad-bus")
    assert barge_in_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL" and "non-mapping" in payload["error"]

    monkeypatch.setattr(barge_in_probe, "bus_feeder_pipeline_timing", lambda mode="pipecat": {"runs": 1, "stopped": 1})
    monkeypatch.setattr(barge_in_probe, "mode_switch_router_timing", lambda: ["not-a-mapping"])
    assert barge_in_probe.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL" and "mode_switch_router returned non-mapping" in payload["error"]

    # 3. live_xai_realtime_probe.main rejects oversized VS_PROBE_PCM path before os.path.isfile
    monkeypatch.setenv("VS_PROBE_PCM", "x" * (live_mod.MAX_PATH_CHARS + 1))
    assert live_mod.main() == 1
    payload = json.loads(capsys.readouterr().out)
    assert payload["status"] == "FAIL" and "MAX_PATH_CHARS" in payload["error"]
    monkeypatch.delenv("VS_PROBE_PCM", raising=False)

    # 4. v2v_budget_probe.verdict enforces MAX_SAMPLES and last_network rejects oversized JSON
    monkeypatch.setattr(v2v_budget_probe, "MAX_SAMPLES", 3)
    with pytest.raises(ValueError, match="maximum length"):
        v2v_budget_probe.verdict([10, 20, 30, 40])

    fake_net = tmp_path / "network_latency.json"
    fake_net.write_text("{" + " " * (v2v_budget_probe.MAX_NETWORK_JSON_BYTES + 10) + "}", encoding="utf-8")
    monkeypatch.setattr(v2v_budget_probe.os.path, "join", lambda *parts: str(fake_net))
    assert v2v_budget_probe.last_network() is None

    # 5. make_synth_pause_clip.main and make_gap_fixtures.main reject str/bytes argv
    for mod in (synth_mod, gaps_mod):
        for bad_argv in ("out.pcm", b"out.pcm", memoryview(b"out.pcm")):
            assert mod.main(bad_argv) == 2  # type: ignore[arg-type]
            assert "argv must be a sequence" in capsys.readouterr().err
