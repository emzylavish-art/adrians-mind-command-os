# Voice model evaluation and decision record

**Reviewed:** 2026-12-14  
**Decision state:** research catalog implemented; no comparative winner selected.

## Current project state

- The local voice-clone server currently uses **Chatterbox** as its compatibility default and **Fun-CosyVoice3** as its secondary adapter.
- Those are configuration facts, not evidence that either model is the best choice for Adrian's Mind.
- The Speak settings already separate speech input from speech output. The main Speak output path now supports an explicit, opt-in browser-speech fallback when a selected cloud TTS provider fails; it does not try another cloud provider or resend the chat turn. The open-source TTS candidates below are not yet wired into the general Speak output path.
- The Qwen text model used by the Ollama orchestrator is a separate model and workload from Qwen3-TTS. Do not treat one as proof that the other is installed or available.
- The catalogue in `src/lib/mind/voice/model-catalog.ts` is read-only. It does not download weights, invoke providers, or make candidates selectable.

## Fallback semantics

The output fallback defaults to **off**. When the owner selects Browser speech as the fallback, a failed cloud speech-output request can speak the already-generated reply locally in the browser. It is not a second answer-model call, it does not retry the chat turn, and it never switches to another cloud provider. Aborted turns and free-only turns do not invoke this fallback. This setting does not make any open-source model in the research catalogue selectable.

## Candidate comparison

| Model | Upstream facts recorded | Runtime posture | Project status |
|---|---|---|---|
| Chatterbox | Current local server documentation states MIT; model/weight closure still needs verification | Existing local-server adapter | Compatibility default, provisional and unbenchmarked |
| Fun-CosyVoice3 0.5B-2512 | 0.5B; 9 languages; upstream streaming/150 ms latency claim; Apache-2.0 model-card metadata | Server/GPU evaluation | Existing secondary adapter; unbenchmarked |
| VoxCPM2 | 2B; 30 languages; 48 kHz; upstream RTX 4090 real-time-factor claim; Apache-2.0 model-card metadata | GPU-first evaluation | Candidate only; no project adapter |
| Qwen3-TTS 0.6B Base | 0.6B; 10 languages; upstream short-reference cloning and streaming claims; Apache-2.0 model-card metadata | GPU-oriented quickstart; CPU profile unknown | Candidate only; no project adapter |
| Pocket TTS | Upstream project targets CPU inference; MIT repository license | CPU-first evaluation | Candidate only; no project adapter |
| Kokoro-82M | 82M; English model card; Apache-2.0 model-card metadata | Small-model fallback evaluation | Optional fallback only; not a primary choice |

Upstream claims are not Adrian's Mind measurements. Model-card license metadata does not establish the license of every dependency, voice asset, training dataset, or generated output.

## Required benchmark before selecting a default

Run every integrated candidate against the same versioned test corpus and record:

1. **Hardware and runtime:** CPU model/cores, RAM, GPU and VRAM, OS, Python/PyTorch/CUDA versions, model revision, quantization, and server configuration.
2. **Latency and throughput:** cold start, warm start, time to first audio, total generation time, real-time factor, concurrent requests, and queue behavior.
3. **Resource use:** peak RAM, peak VRAM, CPU/GPU utilization, model download size, and resident model size.
4. **Speech quality:** blind human ratings for intelligibility, naturalness, pronunciation, prosody, artifacts, and speaker similarity; use the same prompts and reference audio.
5. **Language and voice coverage:** test only languages and voices explicitly required by the product; do not infer broad coverage from a model name.
6. **Privacy, consent and rights:** confirm authorization for reference voices and recordings; review code, weights, voice assets, datasets and output terms separately.

A candidate is not production-ready until its adapter, streaming/cancellation behavior, failure handling, resource profile, and license/consent review have evidence. No default switch is authorized by this research record.

## Integration and deployment boundary

`VOICE_CLONE_LOCAL_URL=http://127.0.0.1:7860` is only valid when the application server process and the voice-clone server run on the same machine. If the app backend is hosted on Vercel, `127.0.0.1` resolves to the Vercel runtime, not the user's PC. Do not set a user's localhost address as a Vercel environment value.

For remote use, deploy the voice service on an authorized private VPS/network endpoint with TLS, authentication, network restrictions and explicit remote-access approval. Do not expose a local voice service publicly. A browser-to-local bridge is a separate feature and must handle CORS/private-network protections and explicit user consent.

## Upstream references

- [VoxCPM2 model card](https://huggingface.co/openbmb/VoxCPM2)
- [Fun-CosyVoice3 0.5B-2512 model card](https://huggingface.co/FunAudioLLM/Fun-CosyVoice3-0.5B-2512)
- [Qwen3-TTS 0.6B Base model card](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base)
- [Pocket TTS project](https://github.com/kyutai-labs/pocket-tts)
- [Kokoro-82M model card](https://huggingface.co/hexgrad/Kokoro-82M)
- [Chatterbox upstream repository](https://github.com/resemble-ai/chatterbox)
