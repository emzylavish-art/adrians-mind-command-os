"""Qwen3-TTS primary speech backend.

The package and model weights are optional and are loaded only on the dedicated voice
host when VOICE_CLONE_AUTO_LOAD=1 (or when this backend is explicitly selected).
No model download occurs during import or CI.
"""
from __future__ import annotations

import io
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Literal

import numpy as np
import soundfile as sf

from .base import VoiceCloneBackend


class Qwen3TTSBackend(VoiceCloneBackend):
    def __init__(
        self, *, custom_model=None, base_model=None, data_dir: str | None = None,
        custom_model_id: str | None = None, base_model_id: str | None = None,
        load_enabled: bool = False,
    ) -> None:
        self._custom = custom_model
        self._base = base_model
        self._custom_model_id = custom_model_id or os.environ.get(
            "VOICE_CLONE_QWEN_CUSTOM_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"
        )
        self._base_model_id = base_model_id or os.environ.get(
            "VOICE_CLONE_QWEN_BASE_MODEL", "Qwen/Qwen3-TTS-12Hz-0.6B-Base"
        )
        self._load_enabled = load_enabled
        self._load_error: str | None = None
        self._data_dir = Path(data_dir or os.environ.get(
            "VOICE_CLONE_DATA_DIR", "~/.local/share/adrian-voice-clone"
        )).expanduser()
        self._voice_dir = self._data_dir / "qwen-voices"
        self._profile_file = self._data_dir / "qwen-voices.json"
        self._voice_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(self._voice_dir, 0o700)
        except OSError:
            pass
        self._voices: dict[str, dict] = {}
        self._load_profiles()
        if load_enabled and self._custom is None:
            try:
                self._custom = self._load_model(self._custom_model_id)
            except Exception as exc:  # noqa: BLE001 - shown in authenticated health
                self._load_error = f"Qwen3-TTS custom voice model could not load ({type(exc).__name__}): {exc}"

    @staticmethod
    def _load_model(model_id: str):
        import torch
        from qwen_tts import Qwen3TTSModel

        if torch.cuda.is_available():
            device = "cuda:0"
            dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        else:
            device = "cpu"
            dtype = torch.float32
        return Qwen3TTSModel.from_pretrained(model_id, device_map=device, dtype=dtype)

    def _ensure_custom(self):
        if self._custom is not None:
            return self._custom
        if not self._load_enabled:
            raise RuntimeError("Qwen3-TTS is not loaded. Set VOICE_CLONE_AUTO_LOAD=1 on the dedicated voice host.")
        self._custom = self._load_model(self._custom_model_id)
        return self._custom

    def _ensure_base(self):
        if self._base is not None:
            return self._base
        if not self._load_enabled:
            raise RuntimeError("Qwen3-TTS voice cloning is not loaded. Set VOICE_CLONE_AUTO_LOAD=1 on the dedicated voice host.")
        self._base = self._load_model(self._base_model_id)
        return self._base

    def _load_profiles(self) -> None:
        try:
            if self._profile_file.is_symlink():
                self._load_error = self._load_error or "Refusing to read Qwen voice index through a symbolic link."
                return
            rows = json.loads(self._profile_file.read_text("utf-8"))
            if not isinstance(rows, dict):
                return
            for voice_id, row in rows.items():
                if not re.fullmatch(r"[A-Za-z0-9_-]{2,128}", voice_id) or not isinstance(row, dict):
                    continue
                filename = row.get("filename")
                if not isinstance(filename, str) or filename != voice_id + ".wav":
                    continue
                path = self._voice_dir / filename
                if path.is_file() and not path.is_symlink():
                    self._voices[voice_id] = {
                        "name": str(row.get("name") or "voice")[:64],
                        "profile_id": row.get("profile_id") if isinstance(row.get("profile_id"), str) else None,
                        "path": str(path), "filename": filename,
                    }
        except FileNotFoundError:
            return
        except Exception as exc:  # noqa: BLE001
            self._load_error = self._load_error or f"Qwen voice index could not be read ({type(exc).__name__})."

    def _save_profiles(self) -> None:
        if self._profile_file.is_symlink():
            raise OSError("Refusing to write Qwen voice index through a symbolic link.")
        payload = {
            key: {"name": row["name"], "profile_id": row.get("profile_id"), "filename": row["filename"]}
            for key, row in self._voices.items()
        }
        self._profile_file.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd, tmp_name = tempfile.mkstemp(prefix=".qwen-voices.", suffix=".tmp", dir=str(self._profile_file.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, ensure_ascii=False)
            os.chmod(tmp_name, 0o600)
            os.replace(tmp_name, self._profile_file)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise

    @staticmethod
    def _decode_reference(audio: bytes, filename: str) -> tuple[np.ndarray, int]:
        try:
            samples, rate = sf.read(io.BytesIO(audio), dtype="float32", always_2d=True)
        except Exception:
            # Browser MediaRecorder commonly emits WebM/Opus. Decode only through a
            # bounded local ffmpeg process; never fetch a remote media URL.
            ffmpeg = shutil.which("ffmpeg")
            if not ffmpeg:
                raise ValueError("Reference audio must be a valid WAV/FLAC or browser recording decodable by local ffmpeg.")
            try:
                result = subprocess.run(
                    [ffmpeg, "-nostdin", "-v", "error", "-protocol_whitelist", "pipe", "-i", "pipe:0", "-t", "30",
                     "-ac", "1", "-ar", "24000", "-f", "wav", "pipe:1"],
                    input=audio, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                    timeout=12, check=True,
                )
                if len(result.stdout) > 8_000_000:
                    raise ValueError("decoded reference audio is too large")
                samples, rate = sf.read(io.BytesIO(result.stdout), dtype="float32", always_2d=True)
            except Exception as exc:  # noqa: BLE001
                raise ValueError("Reference audio must be a valid WAV/FLAC or browser recording decodable by local ffmpeg.") from exc
        if rate < 8_000 or rate > 192_000 or samples.shape[0] < int(rate * 1.0) or samples.shape[0] > int(rate * 30):
            raise ValueError("Reference audio must be 1–30 seconds at 8–192 kHz.")
        mono = np.mean(samples, axis=1).astype(np.float32)
        return mono, int(rate)

    @staticmethod
    def _wav_bytes(waveform, sample_rate: int) -> bytes:
        if hasattr(waveform, "detach"):
            waveform = waveform.detach().cpu().numpy()
        array = np.asarray(waveform, dtype=np.float32).reshape(-1)
        if array.size < 64 or array.size > sample_rate * 60:
            raise RuntimeError("Qwen3-TTS returned an empty or oversized waveform.")
        output = io.BytesIO()
        sf.write(output, array, sample_rate, format="WAV", subtype="PCM_16")
        return output.getvalue()

    def health(self) -> dict:
        custom_ready = self._custom is not None
        base_ready = self._base is not None
        return {
            "ok": custom_ready or base_ready,
            "status": "ready" if custom_ready else "weights_not_loaded",
            "backend": "qwen3-tts",
            "repo": self._custom_model_id,
            "clone_repo": self._base_model_id,
            "license": "Apache-2.0",
            "weights_loaded": base_ready,
            "custom_model_loaded": custom_ready,
            "clone_ready": base_ready,
            "speak_ready": custom_ready,
            "clone_model_loaded": base_ready,
            "saved_voice_count": len(self._voices),
            "load_error": self._load_error,
            "watermark": {"enabled": False, "name": None, "note": "Qwen3-TTS does not provide a built-in perceptual watermark. Use only consented voices and disclose synthetic audio."},
            "note": "Primary open-source TTS. Voice cloning uses the Base model and an owner-authorized reference recording.",
        }

    def create_voice(self, *, voice_id: str, name: str, profile_id: str | None, audio: bytes, filename: str) -> str:
        self._ensure_base()
        if not re.fullmatch(r"[A-Za-z0-9_-]{2,128}", voice_id):
            raise ValueError("invalid voice id")
        if len(audio) < 32 or len(audio) > 4_000_000:
            raise ValueError("reference audio must be between 32 bytes and 4 MB")
        samples, rate = self._decode_reference(audio, filename)
        target = self._voice_dir / (voice_id + ".wav")
        if self._voice_dir.is_symlink() or target.is_symlink():
            raise OSError("Refusing to write Qwen voice sample through a symbolic link.")
        fd, tmp_name = tempfile.mkstemp(prefix=".qwen-sample.", suffix=".wav.tmp", dir=str(self._voice_dir))
        os.close(fd)
        try:
            sf.write(tmp_name, samples, rate, format="WAV", subtype="PCM_16")
            os.chmod(tmp_name, 0o600)
            os.replace(tmp_name, target)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        previous = self._voices.get(voice_id)
        self._voices[voice_id] = {
            "name": (name or "voice")[:64], "profile_id": profile_id,
            "path": str(target), "filename": target.name,
        }
        try:
            self._save_profiles()
        except Exception:
            if previous is None:
                self._voices.pop(voice_id, None)
                target.unlink(missing_ok=True)
            else:
                self._voices[voice_id] = previous
            raise
        return voice_id

    def delete_voice(self, voice_id: str) -> bool:
        row = self._voices.pop(voice_id, None)
        if row is None:
            return False
        try:
            Path(row["path"]).unlink(missing_ok=True)
        finally:
            self._save_profiles()
        return True

    def tts(self, *, voice_id: str, text: str, format: Literal["wav", "mp3"] = "wav") -> tuple[bytes, str]:
        if format != "wav":
            raise RuntimeError("Qwen3-TTS output is WAV. Choose WAV format in Voice Cloning Studio.")
        if not text.strip() or len(text) > 500:
            raise ValueError("text must contain 1–500 characters")
        row = self._voices.get(voice_id)
        if row is None:
            raise KeyError(voice_id)
        model = self._ensure_base()
        wavs, rate = model.generate_voice_clone(
            text=text, language="English", ref_audio=row["path"], x_vector_only_mode=True,
        )
        audio = self._wav_bytes(wavs[0], int(rate))
        if len(audio) > 4_000_000:
            raise RuntimeError("Qwen3-TTS audio exceeded the 4 MB response limit.")
        return audio, "audio/wav"

    def speak(self, *, text: str) -> tuple[bytes, str, str]:
        if not text.strip() or len(text) > 500:
            raise ValueError("text must contain 1–500 characters")
        reference = os.environ.get("VOICE_CLONE_DEFAULT_REFERENCE_WAV", "").strip()
        if reference and Path(reference).is_file() and not Path(reference).is_symlink():
            model = self._ensure_base()
            wavs, rate = model.generate_voice_clone(
                text=text, language="English", ref_audio=reference, x_vector_only_mode=True,
            )
        else:
            model = self._ensure_custom()
            speaker = os.environ.get("VOICE_CLONE_QWEN_SPEAKER", "Ryan").strip() or "Ryan"
            supported = model.get_supported_speakers() or []
            if supported and speaker not in supported:
                speaker = supported[0]
            wavs, rate = model.generate_custom_voice(text=text, speaker=speaker, language="English")
        audio = self._wav_bytes(wavs[0], int(rate))
        if len(audio) > 4_000_000:
            raise RuntimeError("Qwen3-TTS audio exceeded the 4 MB response limit.")
        return audio, "audio/wav", "qwen3-tts"
