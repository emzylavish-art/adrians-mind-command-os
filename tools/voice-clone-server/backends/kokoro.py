"""Kokoro-82M lightweight speech backend (Apache-licensed weights)."""
from __future__ import annotations

import io
import os
from typing import Literal

import numpy as np
import soundfile as sf

from .base import VoiceCloneBackend


class KokoroBackend(VoiceCloneBackend):
    def __init__(self, *, pipeline=None, load_enabled: bool = False, language: str | None = None, voice: str | None = None) -> None:
        self._pipeline = pipeline
        self._load_error: str | None = None
        self._language = language or os.environ.get("VOICE_CLONE_KOKORO_LANGUAGE", "a")
        self._voice = voice or os.environ.get("VOICE_CLONE_KOKORO_VOICE", "af_heart")
        if load_enabled and self._pipeline is None:
            try:
                from kokoro import KPipeline
                self._pipeline = KPipeline(lang_code=self._language)
            except Exception as exc:  # noqa: BLE001
                self._load_error = f"Kokoro could not load ({type(exc).__name__}): {exc}"

    def health(self) -> dict:
        ready = self._pipeline is not None
        return {
            "ok": ready, "status": "ready" if ready else "weights_not_loaded",
            "backend": "kokoro", "repo": "hexgrad/Kokoro-82M", "license": "Apache-2.0",
            "weights_loaded": ready, "clone_ready": False, "speak_ready": ready, "voice": self._voice, "load_error": self._load_error,
            "watermark": {"enabled": False, "name": None, "note": "Kokoro does not provide a built-in perceptual watermark."},
            "note": "Lightweight 82M fallback for general speech. It does not clone a reference voice.",
        }

    def create_voice(self, *, voice_id: str, name: str, profile_id: str | None, audio: bytes, filename: str) -> str:
        raise RuntimeError("Kokoro does not clone or store reference voices. Use Qwen3-TTS Base for authorized voice cloning.")

    def delete_voice(self, voice_id: str) -> bool:
        return False

    def _generate(self, text: str, voice: str):
        if self._pipeline is None:
            raise RuntimeError(self._load_error or "Kokoro weights are not loaded on this host.")
        if not text.strip() or len(text) > 500:
            raise ValueError("text must contain 1–500 characters")
        chunks = []
        for _graphemes, _phonemes, audio in self._pipeline(text, voice=voice):
            if hasattr(audio, "detach"):
                audio = audio.detach().cpu().numpy()
            chunk = np.asarray(audio, dtype=np.float32).reshape(-1)
            if chunk.size:
                chunks.append(chunk)
        if not chunks:
            raise RuntimeError("Kokoro returned no audio chunks.")
        waveform = np.concatenate(chunks)
        if waveform.size > 24_000 * 60:
            raise RuntimeError("Kokoro output exceeded the 60-second limit.")
        output = io.BytesIO()
        sf.write(output, waveform, 24_000, format="WAV", subtype="PCM_16")
        encoded = output.getvalue()
        if len(encoded) > 4_000_000:
            raise RuntimeError("Kokoro output exceeded the 4 MB audio limit.")
        return encoded, "audio/wav"

    def tts(self, *, voice_id: str, text: str, format: Literal["wav", "mp3"] = "wav") -> tuple[bytes, str]:
        if format != "wav":
            raise RuntimeError("Kokoro output is WAV in this service. Choose WAV.")
        return self._generate(text, voice_id or self._voice)

    def speak(self, *, text: str) -> tuple[bytes, str, str]:
        audio, mime = self._generate(text, self._voice)
        return audio, mime, "kokoro"
