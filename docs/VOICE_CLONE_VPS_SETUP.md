# Authenticated local/VPS voice service

## Server setup

The app-side local HTTP adapter requires a server-only `VOICE_CLONE_API_TOKEN` of at least 32 characters. Configure the exact same random token in the app host and the dedicated voice host. Every voice-server route, including health checks, requires a Bearer token. Remote service URLs must be HTTPS and require `VOICE_CLONE_ALLOW_REMOTE=1`; the app rejects remote cleartext HTTP.

For real inference, configure the voice host with `VOICE_CLONE_BACKEND=voxcpm2` and install `tools/voice-clone-server/requirements-voxcpm2.txt` on that host only. The optional backend stores reference samples in `VOICE_CLONE_DATA_DIR`. The main Speak provider selector includes **Local VPS TTS (VoxCPM2)** as an output-only option and calls the authenticated `POST /speak` endpoint. It does not change the default voice provider, add a local transcription provider, or fall back automatically.

## Limits and acceptance

The local adapter returns WAV only. MP3 conversion, streaming, live realtime voice, and a human listening benchmark are not included in this adapter. A configured endpoint/token and successful health probe are required before the UI reports the service as available. The backend code is not evidence that a GPU host has downloaded the weights or passed a listening test.

The default provider remains unchanged. Do not promote VoxCPM2 to the default until the actual VPS has loaded the weights and human listening tests compare reference cloning, naturalness, latency, language coverage, and failure behavior against the existing providers.
