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
