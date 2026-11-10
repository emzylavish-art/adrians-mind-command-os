"""run_file drives the live pipeline end to end; with stubs (no env) it must finish cleanly."""

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import loop  # noqa: E402


def test_run_file_stub_finishes(monkeypatch, tmp_path):
    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM"):
        monkeypatch.delenv(k, raising=False)
    pcm = tmp_path / "silence.pcm"
    pcm.write_bytes(b"\x00\x00" * (24000 // 5))  # 0.2 s
    out = asyncio.run(asyncio.wait_for(loop.run_file(str(pcm), paced=False, tail_s=0.2), timeout=20))
    assert out["mode"] == "whisper_loop"
    assert out["no_disk_speak_step"] is True
    assert out["components"][1] == "StubWhisperSTT"
    assert "run_wall_ms" in out


def test_run_file_bargein_field_stub(monkeypatch, tmp_path):
    for k in ("VS_WHISPER_STT", "VS_WHISPER_TTS", "VS_WHISPER_LLM"):
        monkeypatch.delenv(k, raising=False)
    pcm = tmp_path / "silence.pcm"
    pcm.write_bytes(b"\x00\x00" * (24000 // 5))
    out = asyncio.run(asyncio.wait_for(
        loop.run_file(str(pcm), paced=False, tail_s=0.2, bargein_after_s=0.1), timeout=40))
    assert out["bargein"] is not None
    assert out["bargein"]["after_first_audio_s"] == 0.1
