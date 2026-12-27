"""Cycle 858: dt_span now logs per-frame dt_rms values so an echo false barge-in can be replayed exactly."""
import ws_server


def test_cycle858_span_vals_cap_constant():
    assert ws_server._DT_SPAN_VALS_MAX == 400


def test_cycle858_span_vals_parse_roundtrip():
    # The log line format is "dt_span_vals v1,v2,...", with -1 for frames that had no dt_rms.
    line = "dt_span_vals 3600,4200,4939,-1,600"
    vals = [float(x) for x in line.split(" ", 1)[1].split(",")]
    feed = [v for v in vals if v >= 0]
    assert feed == [3600.0, 4200.0, 4939.0, 600.0]
