from __future__ import annotations

import io
import json
import os
import re
import shutil
import stat
import subprocess
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf

from .qwen3_tts import Qwen3TTSBackend


VOICE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$")
BUILTIN_VOICES = ("alba", "marius")
MAX_PROFILE_BYTES = 1_000_000
MAX_AUDIO_BYTES = 4_000_000
MAX_OUTPUT_BYTES = 4_000_000


class PocketTTSBackend:
    """Optional CPU-first Pocket TTS backend.

    It is deliberately opt-in: selecting this backend does not download model
    weights unless VOICE_CLONE_POCKET_AUTO_LOAD=1 is set on the voice host.
    """

    def __init__(
        self,
        data_dir: str | Path | None = None,
        load_enabled: bool | None = None,
        model: Any | None = None,
        export_state: Any | None = None,
        default_voice: str | None = None,
    ) -> None:
        root = Path(data_dir or os.environ.get("VOICE_CLONE_DATA_DIR", "data")).expanduser()
        self._root = root / "pocket-tts"
        self._root.mkdir(parents=True, exist_ok=True, mode=0o700)
        root_stat = self._root.lstat()
        if stat.S_ISLNK(root_stat.st_mode) or not stat.S_ISDIR(root_stat.st_mode):
            raise RuntimeError("Pocket TTS profile storage must be a real directory.")
        try:
            os.chmod(self._root, 0o700)
        except OSError:
            pass

        self._load_enabled = (
            os.environ.get("VOICE_CLONE_POCKET_AUTO_LOAD", "").strip().lower() in {"1", "true", "yes"}
            if load_enabled is None else bool(load_enabled)
        )
        self._default_voice = (default_voice or os.environ.get("VOICE_CLONE_POCKET_DEFAULT_VOICE", "alba")).strip()
        if self._default_voice not in BUILTIN_VOICES:
            self._default_voice = "alba"
        self._model = model
        self._export_model_state = export_state
        self._default_state: Any | None = None
        self._voice_states: dict[str, Any] = {}
        self._load_error: str | None = None
        self._voices = self._load_profiles()
        if self._model is not None:
            self._initialize_states()
        elif self._load_enabled:
            try:
                self._ensure_model()
            except RuntimeError:
                pass

    def _path(self, voice_id: str, suffix: str) -> Path:
        if not VOICE_ID_RE.fullmatch(voice_id):
            raise ValueError("Invalid voice id.")
        return self._root / f"{voice_id}{suffix}"

    @staticmethod
    def _regular_file(path: Path) -> bool:
        try:
            info = path.lstat()
        except FileNotFoundError:
            return False
        return stat.S_ISREG(info.st_mode) and not stat.S_ISLNK(info.st_mode)

    def _load_profiles(self) -> dict[str, dict[str, Any]]:
        path = self._root / "profiles.json"
        if path.is_symlink():
            self._load_error = "Pocket TTS profile metadata must not be a symlink."
            return {}
        if not path.exists():
            return {}
        if not self._regular_file(path):
            self._load_error = "Pocket TTS profile metadata is not a regular file."
            return {}
        try:
            if path.stat().st_size > MAX_PROFILE_BYTES:
                raise ValueError("profile metadata too large")
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                raise ValueError("profile metadata must be an object")
            profiles: dict[str, dict[str, Any]] = {}
            for voice_id, raw in payload.items():
                if not isinstance(voice_id, str) or not VOICE_ID_RE.fullmatch(voice_id) or not isinstance(raw, dict):
                    continue
                state_path = self._path(voice_id, ".safetensors")
                reference_path = self._path(voice_id, ".wav")
                if not self._regular_file(state_path) or not self._regular_file(reference_path):
                    continue
                profiles[voice_id] = {
                    "voice_id": voice_id,
                    "name": str(raw.get("name") or "Voice")[:64],
                    "profile_id": str(raw.get("profile_id") or "")[:128] or None,
                    "created_at": str(raw.get("created_at") or "")[:40],
                }
            return profiles
        except Exception:
            self._load_error = "Pocket TTS profile metadata could not be read."
            return {}

    def _save_profiles(self) -> None:
        path = self._root / "profiles.json"
        payload = json.dumps(self._voices, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(payload) > MAX_PROFILE_BYTES:
            raise RuntimeError("Pocket TTS profile metadata exceeded its size limit.")
        fd, temporary = tempfile.mkstemp(prefix=".profiles-", suffix=".json", dir=self._root)
        try:
            os.fchmod(fd, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write(payload)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, path)
        finally:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass

    def _ensure_model(self) -> Any:
        if self._model is not None:
            return self._model
        if not self._load_enabled:
            raise RuntimeError(
                "Pocket TTS weights are not loaded. Install the optional Pocket TTS requirements "
                "and set VOICE_CLONE_POCKET_AUTO_LOAD=1 on the dedicated voice host."
            )
        try:
            from pocket_tts import TTSModel, export_model_state

            self._model = TTSModel.load_model()
            self._export_model_state = export_model_state
            self._initialize_states()
            return self._model
        except Exception:
            self._load_error = "Pocket TTS model could not be loaded; verify host dependencies and model access."
            self._model = None
            raise RuntimeError(self._load_error) from None

    def _initialize_states(self) -> None:
        if self._model is None:
            return
        try:
            self._default_state = self._model.get_state_for_audio_prompt(self._default_voice)
        except Exception:
            self._default_state = None
        self._voice_states = {}
        for voice_id in self._voices:
            state_path = self._path(voice_id, ".safetensors")
            if not self._regular_file(state_path):
                continue
            try:
                self._voice_states[voice_id] = self._model.get_state_for_audio_prompt(str(state_path))
            except Exception:
                continue

    def health(self) -> dict[str, Any]:
        loaded = self._model is not None
        clone_ready = loaded and bool(getattr(self._model, "has_voice_cloning", False))
        speak_ready = loaded and self._default_state is not None
        return {
            "ok": bool(clone_ready or speak_ready),
            "backend": "pocket-tts",
            "weights_loaded": loaded,
            "clone_ready": bool(clone_ready),
            "speak_ready": bool(speak_ready),
            "voice_count": len(self._voices),
            "sample_rate": int(getattr(self._model, "sample_rate", 0) or 0) if loaded else None,
            "load_error": self._load_error,
            "watermark": {
                "enabled": False,
                "reason": "This backend does not embed a perceptual watermark; disclose generated audio as synthetic.",
            },
        }

    def list_voices(self) -> list[dict[str, Any]]:
        presets = [{"voice_id": voice, "name": voice.title(), "source": "built-in"} for voice in BUILTIN_VOICES]
        saved = [{**profile, "source": "cloned"} for profile in self._voices.values()]
        return presets + saved

    def create_voice(
        self, voice_id: str, name: str, profile_id: str | None, audio: bytes, filename: str
    ) -> dict[str, Any]:
        if not VOICE_ID_RE.fullmatch(voice_id):
            raise ValueError("Invalid voice id.")
        if not isinstance(audio, bytes) or len(audio) < 32 or len(audio) > MAX_AUDIO_BYTES:
            raise ValueError("Reference audio must be between 32 bytes and 4 MB.")
        model = self._ensure_model()
        if not bool(getattr(model, "has_voice_cloning", False)):
            raise RuntimeError("The loaded Pocket TTS checkpoint does not expose voice-cloning weights.")

        reference_path = self._path(voice_id, ".wav")
        state_path = self._path(voice_id, ".safetensors")
        if reference_path.exists() or reference_path.is_symlink() or state_path.exists() or state_path.is_symlink():
            raise ValueError("Voice id already exists.")

        samples, sample_rate = Qwen3TTSBackend._decode_reference(audio, filename)
        fd, temporary_wav = tempfile.mkstemp(prefix=".reference-", suffix=".wav", dir=self._root)
        os.close(fd)
        state_fd, temporary_state = tempfile.mkstemp(prefix=".state-", suffix=".safetensors", dir=self._root)
        os.close(state_fd)
        try:
            sf.write(temporary_wav, samples, sample_rate, format="WAV", subtype="PCM_16")
            os.chmod(temporary_wav, 0o600)
            os.replace(temporary_wav, reference_path)
            voice_state = model.get_state_for_audio_prompt(str(reference_path))
            exporter = self._export_model_state
            if exporter is None:
                from pocket_tts import export_model_state
                exporter = export_model_state
                self._export_model_state = exporter
            exporter(voice_state, temporary_state)
            os.chmod(temporary_state, 0o600)
            os.replace(temporary_state, state_path)
        except Exception:
            for path in (temporary_wav, str(reference_path), temporary_state, str(state_path)):
                try:
                    os.unlink(path)
                except FileNotFoundError:
                    pass
            raise RuntimeError("Pocket TTS could not create the consented voice profile.") from None

        profile = {
            "voice_id": voice_id,
            "name": (name or "Voice")[:64],
            "profile_id": (profile_id or "")[:128] or None,
            "created_at": datetime.now(timezone.utc).isoformat(),
        }
        self._voices[voice_id] = profile
        self._voice_states[voice_id] = voice_state
        try:
            self._save_profiles()
        except Exception:
            self._voices.pop(voice_id, None)
            self._voice_states.pop(voice_id, None)
            for path in (reference_path, state_path):
                try:
                    path.unlink()
                except FileNotFoundError:
                    pass
            raise RuntimeError("Pocket TTS profile metadata could not be saved.") from None
        return dict(profile)

    def delete_voice(self, voice_id: str) -> bool:
        if not isinstance(voice_id, str) or not VOICE_ID_RE.fullmatch(voice_id) or voice_id not in self._voices:
            return False
        for path in (self._path(voice_id, ".wav"), self._path(voice_id, ".safetensors")):
            if path.is_symlink():
                raise RuntimeError("Refusing to delete a symlinked Pocket TTS profile file.")
            try:
                if self._regular_file(path):
                    path.unlink()
            except OSError:
                raise RuntimeError("Pocket TTS profile could not be removed.") from None
        self._voice_states.pop(voice_id, None)
        self._voices.pop(voice_id, None)
        self._save_profiles()
        return True

    @staticmethod
    def _audio_array(audio: Any) -> np.ndarray:
        if hasattr(audio, "detach"):
            audio = audio.detach()
        if hasattr(audio, "cpu"):
            audio = audio.cpu()
        if hasattr(audio, "numpy"):
            audio = audio.numpy()
        samples = np.asarray(audio, dtype=np.float32).reshape(-1)
        if samples.size == 0 or not np.isfinite(samples).all():
            raise RuntimeError("Pocket TTS returned invalid audio.")
        return np.clip(samples, -1.0, 1.0)

    @staticmethod
    def _wav_bytes(samples: np.ndarray, sample_rate: int) -> bytes:
        output = io.BytesIO()
        sf.write(output, samples, sample_rate, format="WAV", subtype="PCM_16")
        return output.getvalue()

    @staticmethod
    def _mp3_bytes(wav_bytes: bytes) -> bytes:
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("MP3 output requires ffmpeg on the voice host; request WAV instead.")
        try:
            result = subprocess.run(
                [ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "pipe", "-f", "wav", "-i", "pipe:0",
                 "-codec:a", "libmp3lame", "-b:a", "192k", "-f", "mp3", "pipe:1"],
                input=wav_bytes, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20, check=False,
            )
        except subprocess.TimeoutExpired:
            raise RuntimeError("Pocket TTS MP3 encoding timed out.") from None
        if result.returncode != 0 or not result.stdout:
            raise RuntimeError("Pocket TTS MP3 encoding failed; request WAV instead.")
        return result.stdout

    def tts(self, voice_id: str, text: str, format: str = "wav") -> tuple[bytes, str]:
        if format not in {"wav", "mp3"}:
            raise ValueError("Unsupported audio format.")
        if not isinstance(text, str) or not text.strip() or len(text) > 500:
            raise ValueError("Text must contain between 1 and 500 characters.")
        model = self._ensure_model()
        try:
            if voice_id in self._voices:
                voice_state = self._voice_states.get(voice_id)
                if voice_state is None:
                    state_path = self._path(voice_id, ".safetensors")
                    if not self._regular_file(state_path):
                        raise KeyError(voice_id)
                    voice_state = model.get_state_for_audio_prompt(str(state_path))
                    self._voice_states[voice_id] = voice_state
            elif voice_id in BUILTIN_VOICES:
                voice_state = self._default_state if voice_id == self._default_voice else model.get_state_for_audio_prompt(voice_id)
                if voice_state is None:
                    raise RuntimeError("Pocket TTS default voice state is unavailable.")
            else:
                raise KeyError(voice_id)
        except KeyError:
            raise
        except RuntimeError:
            raise
        except Exception:
            raise RuntimeError("Pocket TTS could not load the requested voice state.") from None
        try:
            audio = model.generate_audio(voice_state, text.strip())
        except Exception:
            raise RuntimeError("Pocket TTS synthesis failed.") from None
        samples = self._audio_array(audio)
        sample_rate = int(getattr(model, "sample_rate", 0) or 0)
        if sample_rate < 8_000 or sample_rate > 192_000:
            raise RuntimeError("Pocket TTS returned an unsupported sample rate.")
        wav_bytes = self._wav_bytes(samples, sample_rate)
        if format == "mp3":
            encoded = self._mp3_bytes(wav_bytes)
            if len(encoded) > MAX_OUTPUT_BYTES:
                raise RuntimeError("Pocket TTS audio exceeded the 4 MB output limit.")
            return encoded, "audio/mpeg"
        if len(wav_bytes) > MAX_OUTPUT_BYTES:
            raise RuntimeError("Pocket TTS audio exceeded the 4 MB output limit.")
        return wav_bytes, "audio/wav"

    def speak(self, text: str) -> tuple[bytes, str, str]:
        audio, mime = self.tts(self._default_voice, text, format="wav")
        return audio, mime, "pocket-tts"
