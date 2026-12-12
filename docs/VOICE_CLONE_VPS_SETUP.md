# Authenticated local/VPS voice service

## Server setup

The app-side local HTTP adapter requires a server-only `VOICE_CLONE_API_TOKEN` of at least 32 characters. Configure the exact same random token in the app host and the dedicated voice host. Every voice-server route, including health checks, requires a Bearer token. Remote service URLs must be HTTPS and require `VOICE_CLONE_ALLOW_REMOTE=1`; the app rejects remote cleartext HTTP.

For real inference, configure the voice host with `VOICE_CLONE_BACKEND=voxcpm2` and install `tools/voice-clone-server/requirements-voxcpm2.txt` on that host only. The optional backend stores reference samples in `VOICE_CLONE_DATA_DIR`. The main Speak provider selector includes **Local VPS TTS (VoxCPM2)** as an output-only option and calls the authenticated `POST /speak` endpoint. It does not change the default voice provider, add a local transcription provider, or fall back automatically.

## Limits and acceptance

The local adapter returns WAV only. MP3 conversion, streaming, live realtime voice, and a human listening benchmark are not included in this adapter. A configured endpoint/token and successful health probe are required before the UI reports the service as available. The backend code is not evidence that a GPU host has downloaded the weights or passed a listening test.

The default provider remains unchanged. Do not promote VoxCPM2 to the default until the actual VPS has loaded the weights and human listening tests compare reference cloning, naturalness, latency, language coverage, and failure behavior against the existing providers.


## Current engine order (2026-12)

The default authenticated local speech service uses Qwen3-TTS as primary and Kokoro-82M as fallback for default Speak synthesis only. Saved voice profiles are cloned with Qwen3-TTS Base and never fall back to a different speaker. The service reports the selected engine in the `X-Voice-Engine` response header. Models are optional and loaded only on the dedicated voice host; no model weights are fetched during CI or ordinary application startup.

- `VOICE_CLONE_BACKEND=auto`
- `VOICE_CLONE_AUTO_LOAD=1`
- `VOICE_CLONE_QWEN_CUSTOM_MODEL=Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice`
- `VOICE_CLONE_QWEN_BASE_MODEL=Qwen/Qwen3-TTS-12Hz-0.6B-Base`
- `VOICE_CLONE_KOKORO_LANGUAGE=a`
- `VOICE_CLONE_KOKORO_VOICE=af_heart`

Install `requirements-qwen3.txt` and `requirements-kokoro.txt` on the dedicated voice host only. Human listening and hardware acceptance remain required before declaring output production-approved.


## Optional Fun-CosyVoice3 adapter

The voice server includes an optional Fun-CosyVoice3-0.5B adapter. Install the upstream CosyVoice dependencies and model on the dedicated voice host only, then set `VOICE_CLONE_BACKEND=cosyvoice3`, `VOICE_CLONE_COSYVOICE_AUTO_LOAD=1`, and `VOICE_CLONE_COSYVOICE_MODEL_DIR` to the pre-downloaded model directory. The adapter never downloads model weights at application startup. Set `VOICE_CLONE_DEFAULT_REFERENCE_WAV` to an authorised reference WAV before enabling its default `/speak` endpoint. Saved profiles persist their own reference WAV files and synthesize from those references. Real GPU health and human listening checks are still required; mocked contract tests do not establish audio quality.
