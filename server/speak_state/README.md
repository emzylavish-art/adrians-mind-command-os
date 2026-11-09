# server/speak_state

Shared Speak State bridge for every speak-path pipeline (pipecat, whisper_loop, xai_realtime).

Kept as a flat directory (not installed). Consumers insert this directory on sys.path
(see server/pipecat/pipeline.py and server/whisper_loop/loop.py). Do NOT put `server/` itself on sys.path:
`server/pipecat/` would shadow the real `pipecat` package.


Tests: `../pipecat/.venv/bin/python test_speak_state_bridge.py` or `-m pytest` (repo pytest.ini uses importlib mode).
