# server/pipecat — Voice Stream skeleton

Minimal Pipecat pipeline for Adrian's Mind speak path.

- Pin: `pipecat-ai==1.15.0` (see `requirements.txt`)
- Layout: transport → STT → LLM → TTS
- Barge-in: push `InterruptionFrame` (1.15 removed `PipelineParams.allow_interruptions`)
- Mode name when live: `pipeline.mode = pipecat` (Speak State bus)
- Until keys exist, use `python -m pipeline --dry-construct`

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m pipeline --dry-construct
```

## Live run (later)

Requires service keys (Deepgram/OpenAI/Cartesia or xAI equivalents) and a transport.
Do not commit secrets. Never deploy from this branch.
