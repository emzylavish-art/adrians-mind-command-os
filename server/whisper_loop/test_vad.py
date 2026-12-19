"""Opt-in real VAD stage (VS_VAD=silero) placement; no audio run."""
import sys
from pathlib import Path

import pytest

_HERE = Path(__file__).resolve().parent
for _p in (_HERE, _HERE.parent / "speak_state"):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

import loop  # noqa: E402


def test_vad_off_by_default(monkeypatch):
    monkeypatch.delenv("VS_VAD", raising=False)
    names = [type(p).__name__ for p in loop.build_processors()]
    assert "VADProcessor" not in names


def test_vad_silero_sits_before_stt(monkeypatch):
    pytest.importorskip("pipecat.audio.vad.silero")
    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.setenv("VS_VAD_STOP_SECS", "0.5")
    procs = loop.build_processors()
    names = [type(p).__name__ for p in procs]
    assert names[0] == "AudioFrameIn" and names[1] == "VADProcessor"
    assert procs[1]._vad_controller._vad_analyzer.params.stop_secs == 0.5


def test_vad_confidence_opt_in_wiring(monkeypatch):
    pytest.importorskip("pipecat.audio.vad.silero")
    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.delenv("VS_VAD_CONFIDENCE", raising=False)
    procs_default = loop.build_processors()
    assert procs_default[1]._vad_controller._vad_analyzer.params.confidence == 0.7
    monkeypatch.setenv("VS_VAD_CONFIDENCE", "0.5")
    procs_custom = loop.build_processors()
    assert procs_custom[1]._vad_controller._vad_analyzer.params.confidence == 0.5

def test_vad_min_volume_opt_in_wiring(monkeypatch):
    pytest.importorskip("pipecat.audio.vad.silero")
    monkeypatch.setenv("VS_VAD", "silero")
    monkeypatch.delenv("VS_VAD_MIN_VOLUME", raising=False)
    procs_default = loop.build_processors()
    assert procs_default[1]._vad_controller._vad_analyzer.params.min_volume == 0.6
    monkeypatch.setenv("VS_VAD_MIN_VOLUME", "0.4")
    procs_custom = loop.build_processors()
    assert procs_custom[1]._vad_controller._vad_analyzer.params.min_volume == 0.4
