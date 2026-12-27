import json

import numpy as np

import whisper_stt as ws


def test_dump_off_by_default(tmp_path, monkeypatch):
    monkeypatch.delenv("VS_WHISPER_DUMP_DIR", raising=False)
    ws._maybe_dump_stt_input(np.zeros(160, np.float32), "x", "tiny.en")
    assert list(tmp_path.iterdir()) == []


def test_dump_writes_npy_and_index(tmp_path, monkeypatch):
    monkeypatch.setenv("VS_WHISPER_DUMP_DIR", str(tmp_path / "d"))
    audio = np.linspace(-0.5, 0.5, 1600, dtype=np.float32)
    ws._maybe_dump_stt_input(audio, "hello", "base.en")
    rows = [json.loads(l) for l in (tmp_path / "d" / "index.jsonl").read_text().splitlines()]
    assert rows[-1]["text"] == "hello" and rows[-1]["model"] == "base.en" and rows[-1]["secs"] == 0.1
    assert np.array_equal(np.load(tmp_path / "d" / rows[-1]["file"]), audio)


class _Seg:
    def __init__(self, text, nsp, lp, cr):
        self.text, self.no_speech_prob, self.avg_logprob, self.compression_ratio = text, nsp, lp, cr


def test_dump_records_raw_and_retry_segments(tmp_path, monkeypatch):
    monkeypatch.setenv("VS_WHISPER_DUMP_DIR", str(tmp_path / "d"))
    ws._maybe_dump_stt_input(np.zeros(1600, np.float32), "", "base.en",
                             segs=[_Seg(" you you you you you", 0.1, -0.4, 3.1)],
                             retry_segs=[_Seg(" hi", 0.7, -1.2, float("nan"))], retry_text="", decode_ms=1078.0)
    row = [json.loads(l) for l in (tmp_path / "d" / "index.jsonl").read_text().splitlines()][-1]
    assert row["raw"] == [{"t": " you you you you you", "nsp": 0.1, "lp": -0.4, "cr": 3.1}]
    assert row["retry_raw"] == [{"t": " hi", "nsp": 0.7, "lp": -1.2, "cr": None}]
    assert row["retry_text"] == "" and row["decode_ms"] == 1078.0


def test_seg_summary_tolerates_missing_attrs():
    assert ws._seg_summary([object()]) == [{"t": "", "nsp": None, "lp": None, "cr": None}]
    assert ws._seg_summary(None) == []


def test_dump_records_decode_stats(tmp_path, monkeypatch):
    monkeypatch.setenv("VS_WHISPER_DUMP_DIR", str(tmp_path / "d"))
    st = {"wall_ms": 1232.5, "proc_cpu_ms": 2400.0, "thread_cpu_ms": 30.0, "tokens": 90, "segments": 1, "py_threads": 9}
    ws._maybe_dump_stt_input(np.zeros(160, np.float32), "", "base.en", decode_stats=st)
    row = [json.loads(l) for l in (tmp_path / "d" / "index.jsonl").read_text().splitlines()][-1]
    assert row["decode_stats"] == st
