"""Fun-CosyVoice3-0.5B adapter for the authenticated local voice service.

Weights and upstream dependencies are loaded only on the dedicated voice host
when VOICE_CLONE_COSYVOICE_AUTO_LOAD=1. The model path must already exist;
this adapter never downloads weights during app startup or CI.
"""
from __future__ import annotations

import io
import json
import os
import re
import tempfile
import threading
from pathlib import Path
from typing import Literal

import numpy as np
import soundfile as sf

from .base import VoiceCloneBackend


class CosyVoice3Backend(VoiceCloneBackend):
    MODEL_ID = "FunAudioLLM/Fun-CosyVoice3-0.5B-2512"

    def __init__(self, *, model=None, model_dir: str | None = None,
                 data_dir: str | None = None, load_enabled: bool | None = None) -> None:
        self._model = model
        self._load_error: str | None = None
        self._model_dir = Path(model_dir or os.environ.get(
            "VOICE_CLONE_COSYVOICE_MODEL_DIR", "pretrained_models/Fun-CosyVoice3-0.5B"
        )).expanduser()
        enabled = (os.environ.get("VOICE_CLONE_COSYVOICE_AUTO_LOAD", "0").strip() == "1"
                   if load_enabled is None else load_enabled)
        self._data_dir = Path(data_dir or os.environ.get(
            "VOICE_CLONE_DATA_DIR", "~/.local/share/adrian-voice-clone"
        )).expanduser()
        self._voice_dir = self._data_dir / "cosyvoice3-voices"
        self._profile_file = self._data_dir / "cosyvoice3-voices.json"
        self._voice_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(self._voice_dir, 0o700)
        except OSError:
            pass
        self._voices: dict[str, dict] = {}
        self._inference_lock = threading.Lock()
        self._load_profiles()

        if self._model is None and enabled:
            if not self._model_dir.is_dir():
                self._load_error = (
                    "Fun-CosyVoice3 model directory is missing. Download the weights "
                    "on the dedicated voice host and set VOICE_CLONE_COSYVOICE_MODEL_DIR. "
                    "Automatic model downloads are disabled."
                )
            else:
                try:
                    from cosyvoice.cli.cosyvoice import CosyVoice3
                    self._model = CosyVoice3(model_dir=str(self._model_dir))
                except Exception as exc:  # noqa: BLE001 - exposed only via authenticated health
                    self._load_error = f"Fun-CosyVoice3 could not load ({type(exc).__name__}): {exc}"

    @staticmethod
    def _valid_voice_id(value: str) -> bool:
        return bool(re.fullmatch(r"[a-zA-Z0-9_-]{2,128}", value))

    def _load_profiles(self) -> None:
        try:
            rows = json.loads(self._profile_file.read_text("utf-8"))
            if not isinstance(rows, dict):
                return
            for voice_id, row in rows.items():
                if not self._valid_voice_id(voice_id) or not isinstance(row, dict):
                    continue
                filename = row.get("filename")
                if filename != voice_id + ".wav":
                    continue
                path = self._voice_dir / filename
                if not path.is_symlink() and path.is_file():
                    self._voices[voice_id] = {
                        "name": str(row.get("name") or "voice")[:64],
                        "profile_id": row.get("profile_id") if isinstance(row.get("profile_id"), str) else None,
                        "path": path, "filename": filename,
                    }
        except FileNotFoundError:
            return
        except Exception as exc:  # noqa: BLE001
            self._load_error = self._load_error or (
                f"CosyVoice3 profile index could not be read ({type(exc).__name__})."
            )

    def _save_profiles(self) -> None:
        if self._profile_file.is_symlink():
            raise RuntimeError("Refusing to overwrite symlinked profile index.")
        payload = {voice_id: {"name": row["name"], "profile_id": row.get("profile_id"),
                              "filename": row["filename"]}
                   for voice_id, row in self._voices.items()}
        fd, tmp_name = tempfile.mkstemp(prefix=".cosyvoice3-voices.", suffix=".tmp", dir=str(self._data_dir))
        try:
            os.chmod(tmp_name, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, ensure_ascii=False)
            os.replace(tmp_name, self._profile_file)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    def _ready(self) -> None:
        if self._model is None:
            raise RuntimeError(self._load_error or
                "Fun-CosyVoice3 weights are not loaded. Configure the dedicated voice host.")

    @staticmethod
    def _audio_bytes(chunks, sample_rate: int) -> bytes:
        waveforms = []
        for output in chunks:
            if not isinstance(output, dict) or "tts_speech" not in output:
                continue
            speech = output["tts_speech"]
            if hasattr(speech, "detach"):
                speech = speech.detach().cpu().numpy()
            waveform = np.asarray(speech, dtype=np.float32).reshape(-1)
            if waveform.size:
                waveforms.append(waveform)
        if not waveforms:
            raise RuntimeError("Fun-CosyVoice3 returned no audio chunks.")
        waveform = np.concatenate(waveforms)
        if waveform.size > sample_rate * 60:
            raise RuntimeError("Fun-CosyVoice3 output exceeded the 60-second limit.")
        output = io.BytesIO()
        sf.write(output, waveform, sample_rate, format="WAV", subtype="PCM_16")
        audio = output.getvalue()
        if len(audio) < 32 or len(audio) > 4_000_000:
            raise RuntimeError("Fun-CosyVoice3 output is outside the 4 MB audio limit.")
        return audio

    def _synthesize(self, text: str, reference_wav: Path) -> tuple[bytes, str]:
        self._ready()
        if not text.strip() or len(text) > 500:
            raise ValueError("text must contain 1–500 characters")
        if not reference_wav.is_file():
            raise RuntimeError("The selected CosyVoice3 reference audio is unavailable.")
        sample_rate = int(getattr(self._model, "sample_rate", 0))
        if sample_rate < 8_000 or sample_rate > 192_000:
            raise RuntimeError("Fun-CosyVoice3 returned an invalid sample rate.")
        # Upstream cross-lingual inference uses reference audio without requiring
        # a transcript, matching the existing Studio sample-upload contract.
        with self._inference_lock:
            chunks = self._model.inference_cross_lingual(
                tts_text=text, prompt_wav=str(reference_wav), stream=False, speed=1.0
            )
            audio = self._audio_bytes(chunks, sample_rate)
        return audio, "audio/wav"

    def health(self) -> dict:
        ready = self._model is not None
        default_reference = Path(os.environ.get(
            "VOICE_CLONE_DEFAULT_REFERENCE_WAV", ""
        ).strip()).expanduser()
        speak_ready = ready and default_reference.is_file()
        return {
            "ok": ready, "status": "ready" if ready else "weights_not_loaded",
            "backend": "cosyvoice3", "repo": self.MODEL_ID, "license": "Apache-2.0",
            "vram_gb_approx": 8, "download_gb_approx": 9.7,
            "weights_loaded": ready, "clone_ready": ready, "speak_ready": speak_ready,
            "saved_voice_count": len(self._voices), "load_error": self._load_error,
            "watermark": {"enabled": False, "name": None,
                          "note": "Fun-CosyVoice3 does not provide a built-in perceptual watermark."},
            "note": ("Optional local speech engine. Saved profiles use their own reference audio. "
                     "Default Speak requires an authorised default reference WAV."),
        }

    def create_voice(self, *, voice_id: str, name: str, profile_id: str | None,
                     audio: bytes, filename: str) -> str:
        self._ready()
        if not self._valid_voice_id(voice_id):
            raise ValueError("invalid voice id")
        if voice_id in self._voices:
            raise ValueError("voice id already exists")
        if len(audio) < 32 or len(audio) > 4_000_000:
            raise ValueError("reference audio must be between 32 bytes and 4 MB")
        try:
            samples, sample_rate = sf.read(io.BytesIO(audio), dtype="float32", always_2d=True)
        except Exception as exc:  # noqa: BLE001
            raise ValueError("Fun-CosyVoice3 reference audio must be a valid WAV or FLAC file.") from exc
        duration = samples.shape[0] / max(1, int(sample_rate))
        if sample_rate < 8_000 or sample_rate > 192_000 or duration < 1 or duration > 60:
            raise ValueError("reference audio must be 1–60 seconds at 8–192 kHz")
        mono = np.mean(samples, axis=1)
        target = self._voice_dir / (voice_id + ".wav")
        temporary = target.with_suffix(".wav.tmp")
        sf.write(str(temporary), mono, int(sample_rate), format="WAV", subtype="PCM_16")
        try:
            os.chmod(temporary, 0o600)
        except OSError:
            pass
        os.replace(temporary, target)
        self._voices[voice_id] = {
            "name": (name or "voice")[:64], "profile_id": profile_id,
            "path": target, "filename": target.name,
        }
        try:
            self._save_profiles()
        except Exception:
            self._voices.pop(voice_id, None)
            target.unlink(missing_ok=True)
            raise
        return voice_id

    def delete_voice(self, voice_id: str) -> bool:
        row = self._voices.get(voice_id)
        if row is None:
            return False
        self._voices.pop(voice_id, None)
        try:
            self._save_profiles()
        except Exception:
            self._voices[voice_id] = row
            raise
        row["path"].unlink(missing_ok=True)
        return True

    def tts(self, *, voice_id: str, text: str,
            format: Literal["wav", "mp3"] = "wav") -> tuple[bytes, str]:
        if format != "wav":
            raise RuntimeError("Fun-CosyVoice3 output is WAV. Choose WAV format in Voice Cloning Studio.")
        row = self._voices.get(voice_id)
        if row is None:
            raise KeyError(voice_id)
        return self._synthesize(text, row["path"])

    def speak(self, *, text: str) -> tuple[bytes, str, str]:
        reference = Path(os.environ.get("VOICE_CLONE_DEFAULT_REFERENCE_WAV", "").strip()).expanduser()
        if not reference.is_file():
            raise RuntimeError(
                "Set VOICE_CLONE_DEFAULT_REFERENCE_WAV to an authorised reference WAV before using CosyVoice3 /speak."
            )
        audio, mime = self._synthesize(text, reference)
        return audio, mime, "cosyvoice3"
