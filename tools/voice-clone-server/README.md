# Adrian's Mind — local voice-clone server (Zack's PC)

Implements `docs/voice-cloning/local-endpoint.md`.

**Do not download TTS or cloning weights on the agent box.** Install optional models only on the dedicated voice host.

Research pick (2026-11-03): `/workspace/research/voice-cloning-models-2026-11.md`

| Rank | Backend env | Model | License | VRAM | Download (approx) | Watermark |
|------|-------------|-------|---------|------|-------------------|-----------|
| 1 (default) | `auto` | Qwen3-TTS (0.6B CustomVoice + Base) | Apache-2.0 | GPU dependent | downloaded on voice host | none built-in |
| fallback | `kokoro` | Kokoro-82M | Apache-2.0 | low | downloaded on voice host | none built-in |
| legacy optional | `chatterbox` | Chatterbox (Resemble AI) | MIT / MIT | ~4 GB | ~3.2 GB | PerTh (on) |
| 2 | `cosyvoice3` | Fun-CosyVoice3-0.5B | Apache-2.0 | ~8 GB | ~9.7 GB (`FunAudioLLM/Fun-CosyVoice3-0.5B-2512`) | none built-in |
| CPU candidate | `pocket-tts` | Kyutai Pocket TTS (100M) | MIT | CPU; ~2 GB RAM | downloaded on voice host | none built-in |
| test | `mock` | Deterministic tone | n/a | n/a | 0 | off |

## Setup on the dedicated voice host

```bash
cd tools/voice-clone-server
python3 -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### Legacy Chatterbox (optional)

```bash
# Install the Chatterbox / Resemble package for your CUDA/CPU stack (see ResembleAI/chatterbox).
# Example name — confirm against current README on GitHub/HF before installing:
#   pip install chatterbox-tts
# Download weights (~3.2 GB practical) from Hugging Face:
#   ResembleAI/chatterbox
export VOICE_CLONE_BACKEND=chatterbox
uvicorn app:app --host 127.0.0.1 --port 7860
```

Legacy optional engine only. It is not the default; the implementation remains a scaffold and is not accepted for production.

### Fun-CosyVoice3-0.5B (optional local engine)

CosyVoice3 has a working adapter in `backends/cosyvoice3.py`. It uses the upstream `CosyVoice3` model class, saves approved reference samples in a private per-engine directory, and calls the upstream `inference_cross_lingual` API. A default `/speak` voice is disabled until an authorised default reference WAV is configured.

Install on the dedicated voice host only. Keep the upstream package and model weights local:

```bash
git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git /opt/CosyVoice
python3.10 -m venv .venv-cosyvoice3
source .venv-cosyvoice3/bin/activate
pip install -r /opt/CosyVoice/requirements.txt
export PYTHONPATH="/opt/CosyVoice:${PYTHONPATH:-}"
python - <<'PY'
from huggingface_hub import snapshot_download
snapshot_download(
    repo_id="FunAudioLLM/Fun-CosyVoice3-0.5B-2512",
    local_dir="/var/lib/adrian-voice-models/Fun-CosyVoice3-0.5B-2512",
)
PY
export VOICE_CLONE_BACKEND=cosyvoice3
export VOICE_CLONE_COSYVOICE_AUTO_LOAD=1
export VOICE_CLONE_COSYVOICE_MODEL_DIR=/var/lib/adrian-voice-models/Fun-CosyVoice3-0.5B-2512
export VOICE_CLONE_DATA_DIR=/var/lib/adrian-voice-clone
export VOICE_CLONE_DEFAULT_REFERENCE_WAV=/var/lib/adrian-voice-clone/authorised-default.wav
export VOICE_CLONE_API_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
uvicorn app:app --host 127.0.0.1 --port 7860
```

Use only a reference recording you own or have explicit permission to use. The default Speak path requires the configured reference file to exist; saved Studio profiles use their own reference samples. WAV is the supported synthesis format for this adapter. The adapter refuses to download weights automatically when the configured model directory is missing. Its contract tests use a fake model; real GPU loading and human listening acceptance remain host-side tasks.

### Pocket TTS (optional CPU-first candidate)

Pocket TTS has an opt-in adapter in `backends/pocket_tts.py`. It supports the built-in `alba`/`marius` voices, consented reference-audio profiles, persisted voice states, WAV output and MP3 output when ffmpeg is installed. It is a lightweight CPU candidate, **not** the selected premium default; no human listening acceptance has been recorded.

Install only on the dedicated voice host. On Linux, install CPU-only PyTorch first so pip does not select a CUDA wheel:

```bash
python3.12 -m venv .venv-pocket
source .venv-pocket/bin/activate
pip install -r requirements.txt
pip install --index-url https://download.pytorch.org/whl/cpu "torch>=2.5"
pip install -r requirements-pocket-tts.txt
export VOICE_CLONE_BACKEND=pocket-tts
export VOICE_CLONE_POCKET_AUTO_LOAD=1
export VOICE_CLONE_POCKET_DEFAULT_VOICE=alba
export VOICE_CLONE_DATA_DIR=/var/lib/adrian-voice-clone
export VOICE_CLONE_API_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
uvicorn app:app --host 127.0.0.1 --port 7860
```

The model is loaded only when `VOICE_CLONE_POCKET_AUTO_LOAD=1` is set on the voice host. Do not install its model weights on the agent box. The adapter reports `clone_ready=false` if the loaded checkpoint does not include voice-cloning weights. Use only recordings you own or have explicit permission to use. The backend stores the reference WAV and exported `.safetensors` state in a private per-engine directory. Human listening tests and CPU latency measurements remain required before changing the default backend.

### Mock (Studio e2e only — mock-verified, not a real clone)

```bash
export VOICE_CLONE_BACKEND=mock
uvicorn app:app --host 127.0.0.1 --port 7860
```

## Point Adrian's Mind at the engine

```bash
export VOICE_CLONE_PROVIDER=local
export VOICE_CLONE_LOCAL_URL=http://127.0.0.1:7860
export VOICE_QWEN_URL=http://127.0.0.1:11434   # Qwen / Ollama orchestrator — install later
```

## Qwen orchestrator

Qwen (~18 GB) is the **last** step on Zack's PC. Reuse the existing Orchestrator/Ollama conductor in `src/lib/mind/voice/`. Studio TTS for cloned voices goes through this engine's `POST /tts`. An MCP server wrapping the contract is **future docs only**.

## Security

Bind `127.0.0.1` only. App rejects non-loopback URLs unless `VOICE_CLONE_ALLOW_REMOTE=1`.


## VoxCPM2 (optional recommended local Speak backend)

VoxCPM2 is available as an **opt-in** backend. It is not made the default and has not been accepted through human listening tests in this repository. It supports reference-audio cloning and voice design. Its official package requires Python 3.10–3.12, PyTorch 2.5+, and CUDA 12+ for the supported GPU path; the 2B model is about 5 GB on disk and typically needs around 8 GB VRAM.

Install on the dedicated voice host only:

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements-voxcpm2.txt
export VOICE_CLONE_BACKEND=voxcpm2
export VOICE_CLONE_DATA_DIR=/var/lib/adrian-voice-clone
export VOICE_CLONE_API_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
uvicorn app:app --host 127.0.0.1 --port 7860
```

The backend persists authorized reference samples under `VOICE_CLONE_DATA_DIR`. For the main Speak button, `POST /speak` uses `VOICE_CLONE_DEFAULT_REFERENCE_WAV` when configured, otherwise VoxCPM2's voice-design/default mode; an optional `VOICE_CLONE_DEFAULT_VOICE_DESCRIPTION` can shape that default voice. The existing Studio routes `/voices`, `/tts`, and `/voices/{id}` support saved reference profiles. Output is WAV; MP3 export is not implemented in this adapter.

### Service authentication and deployment

Every route, including `/health`, requires `Authorization: Bearer <VOICE_CLONE_API_TOKEN>`. Set the **same 32+ character token** in the app host and voice host. Put the voice service behind a TLS reverse proxy and keep Uvicorn bound to loopback. The app refuses remote HTTP URLs; remote VPS endpoints must use HTTPS and `VOICE_CLONE_ALLOW_REMOTE=1`. Never put the token in browser code, client storage, screenshots, logs, or a repository.

The local HTTP adapter reports unavailable until the token and health endpoint both pass. Mock mode is for contract tests only and is not evidence of real voice output.


## Qwen3-TTS primary + Kokoro fallback (current implementation)

The default backend is now `auto`: Qwen3-TTS handles default Speak and consented reference-voice profiles; Kokoro-82M is a lightweight fallback for default Speak only. A saved cloned profile never falls back to a different speaker. The service does not auto-download weights during import, CI or an unconfigured launch.

Dedicated voice host setup (Python 3.12 recommended):

```bash
cd tools/voice-clone-server
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements-qwen3.txt
pip install -r requirements-kokoro.txt
export VOICE_CLONE_BACKEND=auto
export VOICE_CLONE_AUTO_LOAD=1
export VOICE_CLONE_QWEN_CUSTOM_MODEL=Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice
export VOICE_CLONE_QWEN_BASE_MODEL=Qwen/Qwen3-TTS-12Hz-0.6B-Base
export VOICE_CLONE_KOKORO_LANGUAGE=a
export VOICE_CLONE_KOKORO_VOICE=af_heart
export VOICE_CLONE_API_TOKEN="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
uvicorn app:app --host 127.0.0.1 --port 7860
```

For Qwen3-TTS, the 0.6B CustomVoice model is used for default speech and the 0.6B Base model is loaded lazily for reference-voice cloning. Set local model paths in the model environment variables when pre-downloaded. Kokoro uses its 82M English pipeline and the `af_heart` voice by default. Install `espeak-ng` on Linux for phonemization support. Both engines are optional; no model is silently substituted for a saved cloned profile.

`POST /speak` includes `X-Voice-Engine: qwen3-tts|kokoro` so the app can record whether fallback occurred. The fallback only occurs before an audio response is returned. The service remains authenticated on every route, including health. For remote VPS deployment use HTTPS and explicit `VOICE_CLONE_ALLOW_REMOTE=1` on the app host.

## Deployment and security

Bind `127.0.0.1` only for a local development setup. `VOICE_CLONE_LOCAL_URL=http://127.0.0.1:7860` works only when the application backend and this voice server run on the same machine. If the app backend is hosted on Vercel, `127.0.0.1` resolves to the Vercel runtime, not the user's PC; do not set a user's localhost address as a Vercel environment value.

For remote use, deploy the voice service on an authorized private VPS/network endpoint with TLS, authentication and network restrictions. Do not enable `VOICE_CLONE_ALLOW_REMOTE=1` unless a trusted reverse proxy enforces authentication and TLS and the network is restricted. A browser-to-local bridge is a separate feature and must handle CORS/private-network protections and explicit user consent.
