# Voice Stream local scaffold (cycle 001+)

Remote branch created: `fleet/voice-stream/pipeline` @ `a53ed1b1129729f6e3370cbe7e4a6eb6f68d8cdd`
(identical to main tip — scaffold commits are local until the 90% push rule fires).

## Push rule

Box `gh` is signed in as emzylavish-art. Per Jeff (Nov 5, 10:07 Lagos), this stays local until weekly usage reaches 90%,
then it is pushed (normal push, never force, never main, no PR) to `fleet/voice-stream/pipeline`.

## Layout

- `docs/voice/SPEAK_PATH_PLAN.md`
- `server/pipecat/` (pipecat-ai==1.15.0, dry-construct OK) — primary speak path
- `server/speak_state/speak_state_bridge.py` (shared by all pipelines) maps Pipecat frames to Speak State PipelineInbound events (PR #15 events.ts) and bargein to InterruptionFrame; tests: `../pipecat/.venv/bin/python -m pytest test_speak_state_bridge.py`
- `server/whisper_loop/` low-latency alternative skeleton; reuses SpeakStateBridge (mode=`whisper_loop`); dry-construct + unit tests via `../pipecat/.venv/bin/python`
- `scripts/voice/probes/` (stt, tts, barge_in, network_latency)
- `probe-results/` (last run output)
- `server/xai_realtime/` mode adapter: maps xAI realtime server events (per main@a53ed1b voice-live/live-session.ts) to Speak State events, Python port of decideBargeInCutoff (400 ms echo guard, response.cancel); dry-construct + 4 tests
- `scripts/voice/dry_construct_all.py`: one pass/fail gate for all three modes (exit 0 only if all ok); run before the 90% push
