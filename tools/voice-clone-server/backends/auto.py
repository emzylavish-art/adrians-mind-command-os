"""Qwen-first, Kokoro-second Speak router.

The fallback is limited to default Speak synthesis. Saved cloned profiles never fall
back to a different voice: Qwen clone errors are returned instead of voice substitution.
"""
from __future__ import annotations

from .base import VoiceCloneBackend
from .qwen3_tts import Qwen3TTSBackend
from .kokoro import KokoroBackend
import os


class AutoVoiceBackend(VoiceCloneBackend):
    def __init__(self, *, qwen: VoiceCloneBackend | None = None, kokoro: VoiceCloneBackend | None = None, load_enabled: bool = False) -> None:
        self.qwen = qwen or Qwen3TTSBackend(load_enabled=load_enabled)
        self.kokoro = kokoro or KokoroBackend(load_enabled=load_enabled)

    def health(self) -> dict:
        qwen = self.qwen.health()
        kokoro = self.kokoro.health()
        clone_ready = bool(qwen.get("clone_ready"))
        speak_ready = bool(qwen.get("speak_ready") or kokoro.get("speak_ready"))
        ready = clone_ready or speak_ready
        weights_loaded = bool(qwen.get("weights_loaded") or qwen.get("custom_model_loaded"))
        return {
            "ok": ready, "status": "ready" if ready else "weights_not_loaded", "backend": "auto",
            "weights_loaded": weights_loaded, "clone_ready": clone_ready, "speak_ready": speak_ready,
            "clone_error": None if clone_ready else qwen.get("load_error") or "Qwen3-TTS Base model is not loaded; reference-voice cloning is unavailable.",
            "saved_voice_count": qwen.get("saved_voice_count", 0),
            "load_error": None if ready else "; ".join(filter(None, [qwen.get("load_error"), kokoro.get("load_error")])),
            "watermark": qwen.get("watermark") or kokoro.get("watermark"),
            "fallback_order": ["qwen3-tts", "kokoro"],
            "engines": {"qwen3-tts": qwen, "kokoro": kokoro},
            "note": "Qwen3-TTS is primary. Kokoro is used only when default Speak synthesis fails before audio is returned. Cloned profiles never change voice engines.",
        }

    def create_voice(self, *, voice_id: str, name: str, profile_id: str | None, audio: bytes, filename: str) -> str:
        return self.qwen.create_voice(voice_id=voice_id, name=name, profile_id=profile_id, audio=audio, filename=filename)

    def delete_voice(self, voice_id: str) -> bool:
        return self.qwen.delete_voice(voice_id)

    def tts(self, *, voice_id: str, text: str, format="wav"):
        return self.qwen.tts(voice_id=voice_id, text=text, format=format)

    def speak(self, *, text: str) -> tuple[bytes, str, str]:
        try:
            result = self.qwen.speak(text=text)
            if len(result) == 3:
                audio, mime, _ = result
            else:
                audio, mime = result
            if not audio or len(audio) < 32:
                raise RuntimeError("backend returned empty audio")
            return audio, mime, "qwen3-tts"
        except Exception as exc:  # noqa: BLE001 - only default un-cloned Speak may use Kokoro
            primary_error = "qwen3-tts: " + str(exc)[:240]
        if os.environ.get("VOICE_CLONE_DEFAULT_REFERENCE_WAV", "").strip():
            raise RuntimeError("The configured default reference voice failed. Kokoro was not called because that would change the speaker. " + primary_error)
        try:
            result = self.kokoro.speak(text=text)
            if len(result) == 3:
                audio, mime, _ = result
            else:
                audio, mime = result
            if not audio or len(audio) < 32:
                raise RuntimeError("backend returned empty audio")
            return audio, mime, "kokoro"
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError("All local speech engines failed. " + primary_error + " | kokoro: " + str(exc)[:240]) from exc
