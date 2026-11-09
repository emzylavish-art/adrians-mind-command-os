# server/whisper_loop — low-latency alternative skeleton

Sibling to `server/pipecat/`. Publishes `pipeline.mode = whisper_loop` via the shared
`SpeakStateBridge` (imported from `../speak_state/speak_state_bridge.py` over sys.path).

- Shape: audio in → StubWhisperSTT → StubLLM → StubTTS → Speak State tap → out
- No intermediate write-to-disk speak step
- Barge-in: Speak State `bargein` → `InterruptionFrame`
- Until keys exist: `python -m loop --dry-construct`

## Run (reuse pipecat venv)

```bash
cd server/whisper_loop
../pipecat/.venv/bin/python -m loop --dry-construct
../pipecat/.venv/bin/python test_whisper_loop.py
```

Live Whisper STT/TTS is not wired; probes stay SKIPPED while `XAI_VOICE_API_KEY` is absent.
