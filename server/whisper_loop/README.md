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

## Speed settings (all opt-in, measured in docs/voice/SPEAK_PATH_PLAN.md cycles 030 to 039)

| Variable | Effect |
| --- | --- |
| `VS_WHISPER_LOOP_PROFILE=fast` | Turns on the three settings below together. Unset or `default` leaves them off. |
| `VS_WHISPER_PREFIX=1` | Transcribe audio up to each mid-utterance pause (>= 300 ms) in the background while the caller keeps talking. |
| `VS_WHISPER_CHUNK=auto` (or seconds) | Smallest Whisper encoder window that fits the utterance plus 1 s (5 to 30 s), instead of 30 s. |
| `VS_LLM_STRIP_END=1` | Strip a trailing "." or "!" before the LLM (keeps "?"), so the reply does not depend on how the audio was split. |

An individual variable set explicitly wins over the profile. Local measured end of speech to
first audio with the fast settings, recorded and synthetic clips paced at real time on the box CPU:
about 330 to 450 ms p50, against about 470 to 520 ms with defaults. Not yet tested on a live mic.
