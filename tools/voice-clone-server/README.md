# Adrian's Mind — local voice-clone server (Zack's PC)

Implements `docs/voice-cloning/local-endpoint.md`.

**Do not download the legacy Qwen text-orchestrator model (~18 GB) or cloning weights on the agent box.** The Qwen text model used by Ollama is not Qwen3-TTS; they are separate workloads.

Research and benchmark decision record: [docs/voice/model-evaluation.md](../../docs/voice/model-evaluation.md). The candidate catalogue is read-only and does not select or download models. No comparative winner has been established.

| Rank | Backend env | Model | License | VRAM | Download (approx) | Watermark |
|------|-------------|-------|---------|------|-------------------|-----------|
| Current default (provisional) | `chatterbox` | Chatterbox (Resemble AI) | MIT stated in current server docs; closure pending | Not measured | ~3.2 GB (server-doc estimate) | **PerTh** (on) |
| Existing secondary (unbenchmarked) | `cosyvoice3` | Fun-CosyVoice3-0.5B-2512 | Apache-2.0 model-card metadata; dependency closure pending | Not measured | ~9.7 GB (server-doc estimate) | none built-in |
| test | `mock` | Deterministic tone | n/a | n/a | 0 | off |

## Setup on Zack's PC

```bash
cd tools/voice-clone-server
python3 -m venv .venv
source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
```

### Chatterbox (current compatibility default; provisional, not a benchmark winner)

```bash
# Install the Chatterbox / Resemble package for your CUDA/CPU stack (see ResembleAI/chatterbox).
# Example name — confirm against current README on GitHub/HF before installing:
#   pip install chatterbox-tts
# Download weights (~3.2 GB practical) from Hugging Face:
#   ResembleAI/chatterbox
export VOICE_CLONE_BACKEND=chatterbox
uvicorn app:app --host 127.0.0.1 --port 7860
```

Zero-shot from ~5–10 s of reference audio. Synthesized audio carries the **PerTh** perceptual watermark — the Studio surfaces this in the provider banner.

### Fun-CosyVoice3-0.5B-2512 (existing secondary adapter; unbenchmarked)

```bash
# Follow FunAudioLLM CosyVoice install docs (torch, matching CUDA wheels).
# Weights (~9.7 GB): FunAudioLLM/Fun-CosyVoice3-0.5B-2512
# Official FastAPI server may be used instead of this wrapper; keep the same /health /voices /tts /voices/{id} contract if you proxy it.
export VOICE_CLONE_BACKEND=cosyvoice3
uvicorn app:app --host 127.0.0.1 --port 7860
```

Supports save/delete speaker profiles (`add_zero_shot_spk` / `save_spkinfo` in upstream).

### Mock (Studio e2e only — mock-verified, not a real clone)

```bash
export VOICE_CLONE_BACKEND=mock
uvicorn app:app --host 127.0.0.1 --port 7860
```

## Point Adrian's Mind at the engine

```bash
export VOICE_CLONE_PROVIDER=local
export VOICE_CLONE_LOCAL_URL=http://127.0.0.1:7860
export VOICE_QWEN_URL=http://127.0.0.1:11434   # legacy Qwen text/Ollama orchestrator; not Qwen3-TTS
```

## Qwen text orchestrator versus Qwen3-TTS

The legacy Qwen (~18 GB) item is a **text model** for the Ollama orchestrator and is the last local setup step. It is not the Qwen3-TTS speech model. Qwen3-TTS 0.6B Base is a separate TTS research candidate; it has no Adrian's Mind runtime adapter and must not be inferred to be installed because the text orchestrator is available.

Studio TTS for cloned voices goes through this server's `POST /tts` contract. A dedicated MCP wrapper for this voice server is not implemented by this README; the broader OS MCP connector registry is a separate integration.

## Deployment and security

Bind `127.0.0.1` only for a local development setup. `VOICE_CLONE_LOCAL_URL=http://127.0.0.1:7860` works only when the application backend and this voice server run on the same machine. If the app backend is hosted on Vercel, `127.0.0.1` resolves to the Vercel runtime, not the user's PC; do not set a user's localhost address as a Vercel environment value.

For remote use, deploy the voice service on an authorized private VPS/network endpoint with TLS, authentication and network restrictions. Do not enable `VOICE_CLONE_ALLOW_REMOTE=1` unless a trusted reverse proxy enforces authentication and TLS and the network is restricted. A browser-to-local bridge is a separate feature and must handle CORS/private-network protections and explicit user consent.
