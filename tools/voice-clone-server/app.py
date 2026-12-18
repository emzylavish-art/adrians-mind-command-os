"""
Adrian's Mind — local voice-clone HTTP contract (FastAPI).

Implements docs/VOICE_CLONE_VPS_SETUP.md.

Backends (VOICE_CLONE_BACKEND):
  - auto (default) — Qwen3-TTS primary; Kokoro fallback for default Speak only
  - qwen3-tts — Qwen3-TTS custom voice and consented reference-voice cloning
  - kokoro — Kokoro-82M general speech only; no voice cloning
  - legacy optional: chatterbox, cosyvoice3, voxcpm2
  - mock — deterministic tone for Studio e2e (mock-verified only)

DO NOT download Hugging Face weights from the agent box.
"""

from __future__ import annotations

import hmac
import os
import re
import uuid
from typing import Literal

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from backends.base import VoiceCloneBackend
from backends.chatterbox import ChatterboxBackend
from backends.cosyvoice3 import CosyVoice3Backend
from backends.mock import MockToneBackend
from backends.voxcpm2 import VoxCPM2Backend
from backends.qwen3_tts import Qwen3TTSBackend
from backends.kokoro import KokoroBackend
from backends.auto import AutoVoiceBackend

app = FastAPI(title="Adrian's Mind Voice Clone Local Engine", version="0.2.0")


def build_backend() -> VoiceCloneBackend:
    kind = (os.environ.get("VOICE_CLONE_BACKEND") or "auto").strip().lower()
    if kind in ("mock", "mock-tone"):
        return MockToneBackend()
    if kind in ("auto", "qwen-kokoro", "qwen3-tts-kokoro"):
        load_enabled = os.environ.get("VOICE_CLONE_AUTO_LOAD", "0").strip() == "1"
        return AutoVoiceBackend(load_enabled=load_enabled)
    if kind in ("qwen3-tts", "qwen"):
        return Qwen3TTSBackend(load_enabled=True)
    if kind in ("kokoro", "kokoro-82m"):
        return KokoroBackend(load_enabled=True)
    if kind in ("chatterbox", "resemble", "perth"):
        return ChatterboxBackend()
    if kind in ("cosyvoice3", "cosyvoice", "fun-cosyvoice3"):
        return CosyVoice3Backend()
    if kind in ("voxcpm2", "vox-cpm2"):
        return VoxCPM2Backend()
    if kind in ("pocket-tts", "pocket_tts"):
        from backends.pocket_tts import PocketTTSBackend
        return PocketTTSBackend()
    raise RuntimeError(
        f"Unknown VOICE_CLONE_BACKEND={kind!r}. Use auto | qwen3-tts | kokoro | chatterbox | cosyvoice3 | voxcpm2 | pocket-tts | mock."
    )


BACKEND: VoiceCloneBackend = build_backend()
MAX_UPLOAD_BYTES = 4_000_000


async def read_limited_upload(file: UploadFile) -> bytes:
    raw = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="audio too large")
    return raw


class TtsRequest(BaseModel):
    voice_id: str = Field(min_length=2, max_length=128)
    text: str = Field(min_length=1, max_length=500)
    format: Literal["wav", "mp3"] = "wav"


class SpeakRequest(BaseModel):
    text: str = Field(min_length=1, max_length=500)
    format: Literal["wav"] = "wav"


def require_api_token(authorization: str | None = Header(default=None)) -> None:
    expected = (os.environ.get("VOICE_CLONE_API_TOKEN") or "").strip()
    if len(expected) < 32:
        raise HTTPException(status_code=503, detail="Voice API token is not configured on this host.")
    supplied = authorization[7:].strip() if authorization and authorization.startswith("Bearer ") else ""
    if not supplied or not hmac.compare_digest(supplied, expected):
        raise HTTPException(status_code=401, detail="Unauthorized")


@app.get("/health")
def health(_: None = Depends(require_api_token)):
    # Always HTTP 200 with JSON so the Studio can read watermark + load_error even when weights are missing.
    body = BACKEND.health()
    return JSONResponse(body)


@app.post("/voices")
async def create_voice(
    file: UploadFile = File(...),
    name: str = Form("voice"),
    profile_id: str | None = Form(None),
    language: str = Form("en"),
    _: None = Depends(require_api_token),
):
    raw = await read_limited_upload(file)
    if len(raw) < 32:
        raise HTTPException(status_code=400, detail="audio too small")
    voice_id = f"loc_{uuid.uuid4().hex[:12]}"
    safe_name = (name or "voice")[:64]
    try:
        BACKEND.create_voice(
            voice_id=voice_id,
            name=safe_name,
            profile_id=profile_id,
            audio=raw,
            filename=file.filename or "sample.wav",
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "voice_id": voice_id,
        "name": safe_name,
        "language": language,
        "backend": BACKEND.health().get("backend"),
        "watermark": BACKEND.health().get("watermark"),
    }


@app.delete("/voices/{voice_id}")
def delete_voice(voice_id: str, _: None = Depends(require_api_token)):
    if not re.fullmatch(r"[A-Za-z0-9_-]{2,128}", voice_id):
        raise HTTPException(status_code=400, detail="invalid voice_id")
    ok = BACKEND.delete_voice(voice_id)
    if not ok:
        raise HTTPException(status_code=404, detail="voice not found")
    return {"ok": True, "deleted": True, "voice_id": voice_id}


@app.post("/tts")
def tts(body: TtsRequest, _: None = Depends(require_api_token)):
    try:
        audio, mime = BACKEND.tts(voice_id=body.voice_id, text=body.text, format=body.format)
    except KeyError:
        raise HTTPException(status_code=404, detail="voice not found") from None
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if len(audio) > 4_000_000:
        raise HTTPException(status_code=500, detail="tts too large")
    return Response(content=audio, media_type=mime)


@app.post("/speak")
def speak(body: SpeakRequest, _: None = Depends(require_api_token)):
    speak_method = getattr(BACKEND, "speak", None)
    if not callable(speak_method):
        raise HTTPException(status_code=503, detail="The selected backend does not expose a default Speak voice.")
    try:
        result = speak_method(text=body.text)
        engine = None
        if isinstance(result, tuple) and len(result) == 3:
            audio, mime, engine = result
        else:
            audio, mime = result
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if len(audio) > 4_000_000:
        raise HTTPException(status_code=500, detail="speak audio too large")
    return Response(content=audio, media_type=mime, headers={"X-Voice-Engine": engine} if engine else None)
