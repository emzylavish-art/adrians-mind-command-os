"""Optional VoxCPM2 backend for the authenticated Adrian's Mind voice service.

Model loading is intentionally local to the configured voice host. The app repository
contains the adapter only; it never downloads model weights during CI or agent work.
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

from .base import VoiceCloneBackend


class VoxCPM2Backend(VoiceCloneBackend):
    def __init__(self, *, model=None, data_dir: str | None = None, model_id: str = "openbmb/VoxCPM2") -> None:
        self._model = model
        self._load_error: str | None = None
        self._model_id = model_id
        self._data_dir = Path(data_dir or os.environ.get("VOICE_CLONE_DATA_DIR", "~/.local/share/adrian-voice-clone")).expanduser()
        self._voice_dir = self._data_dir / "voices"
        self._profile_file = self._data_dir / "voices.json"
        self._voice_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        try:
            os.chmod(self._voice_dir, 0o700)
        except OSError:
            pass
        self._voices: dict[str, dict] = {}
        self._inference_lock = threading.Lock()
        if self._model is None:
            try:
                from voxcpm import VoxCPM
                self._model = VoxCPM.from_pretrained(model_id, load_denoiser=False)
            except Exception as exc:  # noqa: BLE001 - surfaced in authenticated health response
                self._load_error = f"VoxCPM2 could not load ({type(exc).__name__}): {exc}"
        self._load_profiles()

    def _load_profiles(self) -> None:
        try:
            rows = json.loads(self._profile_file.read_text("utf-8"))
            if not isinstance(rows, dict):
                return
            for voice_id, row in rows.items():
                if not re.fullmatch(r"[a-zA-Z0-9_-]{2,128}", voice_id) or not isinstance(row, dict):
                    continue
                filename = row.get("filename")
                if not isinstance(filename, str) or filename != voice_id + ".wav":
                    continue
                path = self._voice_dir / filename
                if not path.is_symlink() and path.is_file():
                    self._voices[voice_id] = {
                        "name": str(row.get("name") or "voice")[:64],
                        "profile_id": row.get("profile_id") if isinstance(row.get("profile_id"), str) else None,
                        "path": str(path),
                        "filename": filename,
                    }
        except FileNotFoundError:
            return
        except Exception as exc:  # noqa: BLE001
            self._load_error = self._load_error or f"Voice profile index could not be read ({type(exc).__name__})."

    def _save_profiles(self) -> None:
        if self._profile_file.is_symlink():
            raise RuntimeError("Refusing to overwrite symlinked profile index.")
        payload = {
            voice_id: {"name": row["name"], "profile_id": row.get("profile_id"), "filename": row["filename"]}
            for voice_id, row in self._voices.items()
        }
        fd, tmp_name = tempfile.mkstemp(prefix=".voices.", suffix=".tmp", dir=str(self._data_dir))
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
            raise RuntimeError(self._load_error or "VoxCPM2 weights are not loaded on this host.")

    def _wav_bytes(self, waveform) -> bytes:
        import numpy as np
        import soundfile as sf

        if hasattr(waveform, "detach"):
            waveform = waveform.detach().cpu().numpy()
        array = np.asarray(waveform, dtype=np.float32).reshape(-1)
        if array.size < 64:
            raise RuntimeError("VoxCPM2 returned an empty or invalid waveform.")
        sample_rate = int(getattr(self._model.tts_model, "sample_rate", 48_000))
        output = io.BytesIO()
        sf.write(output, array, sample_rate, format="WAV", subtype="PCM_16")
        return output.getvalue()

    def _generate(self, text: str, reference_wav_path: str | None = None):
        self._ready()
        kwargs = {
            "text": text,
            "cfg_value": 2.0,
            "inference_timesteps": 10,
            "normalize": True,
            "denoise": False,
        }
        if reference_wav_path:
            kwargs["reference_wav_path"] = reference_wav_path
        with self._inference_lock:
            return self._model.generate(**kwargs)

    def health(self) -> dict:
        ready = self._model is not None
        sample_rate = int(getattr(getattr(self._model, "tts_model", None), "sample_rate", 48_000)) if ready else None
        return {
            "ok": ready,
            "status": "ready" if ready else "weights_not_loaded",
            "backend": "voxcpm2",
            "repo": self._model_id,
            "license": "Apache-2.0",
            "vram_gb_approx": 8,
            "download_gb_approx": 4.96,
            "sample_rate": sample_rate,
            "weights_loaded": ready,
            "saved_voice_count": len(self._voices),
            "load_error": self._load_error,
            "watermark": {"enabled": False, "name": None, "note": "VoxCPM2 does not provide a built-in perceptual watermark. Obtain consent and disclose synthetic audio."},
            "note": "Optional backend. Model weights load only on this configured voice host; no default provider is changed.",
        }

    def create_voice(self, *, voice_id: str, name: str, profile_id: str | None, audio: bytes, filename: str) -> str:
        self._ready()
        if not re.fullmatch(r"[a-zA-Z0-9_-]{2,128}", voice_id):
            raise ValueError("invalid voice id")
        if len(audio) < 32 or len(audio) > 4_000_000:
            raise ValueError("reference audio must be between 32 bytes and 4 MB")
        try:
            import numpy as np
            import soundfile as sf
            samples, sample_rate = sf.read(io.BytesIO(audio), dtype="float32", always_2d=True)
        except Exception as exc:  # noqa: BLE001
            raise ValueError("VoxCPM2 reference audio must be a valid WAV or FLAC file.") from exc
        duration = samples.shape[0] / max(1, int(sample_rate))
        if sample_rate < 8_000 or sample_rate > 192_000 or duration < 1 or duration > 60:
            raise ValueError("reference audio must be 1–60 seconds at 8–192 kHz")
        mono = np.mean(samples, axis=1)
        target = self._voice_dir / (voice_id + ".wav")
        if target.is_symlink():
            raise ValueError("Refusing to overwrite symlinked voice file.")
        fd, tmp_name = tempfile.mkstemp(prefix=f".{voice_id}.", suffix=".wav.tmp", dir=str(self._voice_dir))
        os.close(fd)
        try:
            sf.write(tmp_name, mono, int(sample_rate), format="WAV", subtype="PCM_16")
            os.chmod(tmp_name, 0o600)
            os.replace(tmp_name, target)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
        self._voices[voice_id] = {
            "name": (name or "voice")[:64], "profile_id": profile_id,
            "path": str(target), "filename": target.name,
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
        Path(row["path"]).unlink(missing_ok=True)
        return True

    def tts(self, *, voice_id: str, text: str, format: Literal["wav", "mp3"] = "wav") -> tuple[bytes, str]:
        if format != "wav":
            raise RuntimeError("VoxCPM2 output is WAV. Choose WAV format in Voice Cloning Studio.")
        if not text.strip() or len(text) > 500:
            raise ValueError("text must contain 1–500 characters")
        row = self._voices.get(voice_id)
        if row is None:
            raise KeyError(voice_id)
        waveform = self._generate(text, row["path"])
        audio = self._wav_bytes(waveform)
        if len(audio) > 4_000_000:
            raise RuntimeError("VoxCPM2 audio exceeded the 4 MB response limit.")
        return audio, "audio/wav"

    def speak(self, *, text: str) -> tuple[bytes, str]:
        if not text.strip() or len(text) > 500:
            raise ValueError("text must contain 1–500 characters")
        reference = os.environ.get("VOICE_CLONE_DEFAULT_REFERENCE_WAV", "").strip()
        ref_path = Path(reference) if reference else None
        reference_path = str(ref_path) if ref_path and not ref_path.is_symlink() and ref_path.is_file() else None
        description = os.environ.get("VOICE_CLONE_DEFAULT_VOICE_DESCRIPTION", "").strip()[:200]
        target_text = "(" + description + ")" + text if description else text
        waveform = self._generate(target_text, reference_path)
        audio = self._wav_bytes(waveform)
        if len(audio) > 4_000_000:
            raise RuntimeError("VoxCPM2 audio exceeded the 4 MB response limit.")
        return audio, "audio/wav"
