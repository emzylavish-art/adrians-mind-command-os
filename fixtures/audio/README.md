# Probe audio fixtures

`probe_clip_24k.pcm`: raw PCM16 little-endian, mono, 24 kHz, 4.5 s (216000 bytes). First 4.5 s of
whisper.cpp `samples/jfk.wav` (JFK inaugural address, 20 Jan 1961, US government work, public domain),
source sha256 59dfb9a4acb36fe2a2affc14bacbee2920ff435cb13cc314a08c13f66ba7860e. Rebuild with
`scripts/voice/make_probe_clip.sh`. Used by `scripts/voice/probes/live_xai_realtime_probe.py`
(default when VS_PROBE_PCM is unset). It is real recorded human speech, not synthesized.
sha256 587898a38d5635c0a11224ff1cbd4b3f20a305cc1cc714d787c14d13cb43c197

`synth_pause_clip_24k.pcm`: SYNTHETIC speech, not a human recording. Piper en_US-lessac-low saying
"What is the weather like in Lagos" + 600 ms silence + "and should I bring an umbrella today?", with
300 ms silence before and after, PCM16 mono 24 kHz, 4.82 s. Rebuild with
`server/pipecat/.venv/bin/python scripts/voice/make_synth_pause_clip.py`.
sha256 af7e954e6bb320108ba2c406f40094affc8bda73a581254bfde0e7cf41c7cacd
