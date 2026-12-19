# Speak Path Plan — Voice Stream (cycles 001 to 022)

Branch: `fleet/voice-stream/pipeline`  
Base: `main@a53ed1b` (`a53ed1b1129729f6e3370cbe7e4a6eb6f68d8cdd`)  
Owner: Voice Stream (fleet contract `02_VOICE_STREAM.md`)  
Date: 2026-11-05 (America/Denver)

## Audit summary (main@a53ed1b)

| Finding | Evidence |
| --- | --- |
| Live duplex path is **xAI Realtime** in the browser | `src/lib/mind/voice-live/*` (e.g. `live-session.ts`, `use-live-voice-session.ts`, `barge-in.ts`, `mic-stream.ts`, `playback.ts`) |
| **No Pipecat** in the repo | Code search / tree: no `server/pipecat`, no `pipecat` dependency on main |
| **No Whisper loop** as a speak-path pipeline | No whisper-loop server under speak path; Whisper Flow elsewhere is dictation, not V2V |
| **No phone** width / telephony path | No Twilio/Telnyx/etc. speak transport on main for this lane |
| ~**844 ms** first-audio | Cited only from handoff notes — measurement file not present on the Voice Stream box; treat as **unconfirmed** until re-measured |
| `XAI_VOICE_API_KEY` | **Not configured** on the Voice Stream box (probes exit SKIPPED) |

Speak State event bus (PR #15, `fleet/speak-state/audio`) publishes `pipeline.mode = xai_realtime` on live session start. Voice Stream confirmed that union addition (`xai_realtime | pipecat | whisper_loop`).

## Goals (contract)

- Audio in → speech out (no write-then-speak step)
- Instant barge-in (**target &lt; 150 ms** cancel-to-mute)
- Sub-1-second voice-to-voice
- Pipecat primary; whisper-loop low-latency alternative
- Phone last

## Plan

1. **Keep `xai_realtime` as the fast path** unless Jeff says otherwise. Measure real STT/TTS/barge/network timings with probes once `XAI_VOICE_API_KEY` is on the box.
2. **Pipecat primary in front** — Python skeleton under `server/pipecat/` (transport → STT → LLM → TTS, interruptions enabled). Wire later to Speak State bus events (`mic.*`, `vad.*`, `bargein`, `session.*`, `tts.*`, `stt.*`, `pipeline.mode`).
3. **Whisper-loop fallback** — low-latency STT loop for when Realtime/Pipecat path is unavailable; publish `pipeline.mode = whisper_loop`.
4. **Barge-in &lt; 150 ms** — harden cancel path; Speak State VAD barge gated on TTS + 400 ms echo guard (consume their contract).
5. **Phone last** — network-latency / phone-width probe first; telephony transport after browser path is green.

## Non-goals this cycle

- No merge to `main`, no PR, no deploy, no prod credentials
- No cloud agents (orch-003 consolidate)
- No simulated latency numbers claimed as measured

## Cycle 001 deliverables

- This plan doc
- `server/pipecat/` importable skeleton pinned to `pipecat-ai==1.15.0`
- `scripts/voice/probes/{stt,tts,barge_in,network_latency}.py` — real timings or clear SKIPPED

## Cycle 005 — whisper_loop skeleton

- Added `server/whisper_loop/` low-latency alternative (sibling to `server/pipecat/`).
- Reuses `SpeakStateBridge` from `server/pipecat/speak_state_bridge.py` via sys.path (no install); announces `pipeline.mode = whisper_loop`.
- Shape: audio frames → StubWhisperSTT → StubLLM → StubTTS → Speak State tap → out; barge-in via InterruptionFrame; no disk speak step.
- `--dry-construct` JSON ok; unit tests cover mode announce + bargein→InterruptionFrame.
- Live Whisper STT/TTS still blocked on `XAI_VOICE_API_KEY` (absent on box). Pipecat scaffold unchanged and still dry-constructs.

### Cycle 006 (2026-11-09)
- Extracted `SpeakStateBridge` to shared `server/speak_state/` (bridge + its tests). `server/pipecat/pipeline.py` and `server/whisper_loop/loop.py` both import it from there; whisper_loop no longer reaches into `server/pipecat/`.
- Guard: never put `server/` itself on sys.path, since `server/pipecat/` would shadow the real `pipecat` package.
- `.pytest_cache/` gitignored.
- pytest now runs under `--import-mode=importlib` (repo `pytest.ini`): default rootdir insertion put `server/` on sys.path and `server/pipecat/` shadowed the real package (pytest collection error, fixed).

### Cycle 007 (2026-11-09)
- Added `server/xai_realtime/adapter.py`: third pipeline.mode (xai_realtime) on the shared bridge contract. Maps input_audio_buffer.speech_started/stopped, input_audio_transcription partial/completed, response.output_audio.delta / response.audio.delta, response.done to pipeline.mode, stt.partial/final (latency from speech_stopped), tts.start/chunk_played/end. Barge-in mirrors barge-in.ts decideBargeInCutoff (idle, echo_guard 400 ms, budget_exhausted, speech_started) and returns response.cancel upstream. Mapping only; no socket until XAI_VOICE_API_KEY exists.

### Cycle 008 (2026-11-09)
- Added `scripts/voice/dry_construct_all.py`, a single push gate that dry-constructs pipecat, whisper_loop, xai_realtime by file path (kept outside server/ to avoid the pipecat shadow). Exit 0 only if every mode reports ok and the right mode name.

### Cycle 009 (2026-11-09)
- barge_in_probe now drives XaiRealtimeAdapter with a scripted timeline (injected clock). Echo guard verified: speech at +50/+399 ms ignored, +400/+600 ms cancels. In-process handling p50 0.0005 ms, p99 0.0019 ms (scripted, not voice-to-mute). Status still SKIPPED for live (no XAI_VOICE_API_KEY).
- Open design point: the 400 ms echo guard from main means barge-in during the first 400 ms of each reply is ignored; with echo cancellation on the mic this could be lowered toward the instant-barge-in goal. Needs a live measurement before changing.

### Cycle 010 (2026-11-09)
- XaiRealtimeAdapter now records v2v_ms per turn (speech_stopped to first reply audio delta); new test (5 passed).
- New `scripts/voice/probes/v2v_budget_probe.py` (target < 1000 ms, p95 verdict). Live SKIPPED without XAI_VOICE_API_KEY; scripted fixture self-check confirms the adapter measures the fixture gaps exactly and the verdict fails a set whose p95 is 1200 ms. Fixture values are not measurements. Result in probe-results/v2v_budget.json.

### Cycle 011 (2026-11-09)
- Fixed defect in both StubLLMs: InterimTranscriptionFrame and TranscriptionFrame subclass TextFrame, so the stubs replaced every transcript with a reply. Speak State never got stt.partial/stt.final from pipecat or whisper_loop, and every partial triggered a reply. Transcripts now pass through; StubTTS only speaks on reply text.
- whisper_loop early start: reply begins once per turn on the first partial with >= 3 words (EARLY_START_WORDS), else on the final.
- New server/whisper_loop/test_streaming.py using pipecat.tests.utils.run_test: reply emitted after the 3-word partial and before the final; short utterance replies once on final. Both fail on the old loop.py, pass now (whisper_loop 5 passed).

### Cycle 012 (2026-11-09)
- pipecat StubTTS now speaks only on reply text (same transcript fix as whisper_loop).
- Removed server/pipecat/__init__.py: under pytest importlib mode it made the local folder a package named `pipecat`, shadowing pipecat-ai (collection error). Nothing imported it as a package.
- New server/pipecat/test_pipecat_streaming.py (run_test, in-process): transcripts reach Speak State, reply only after final, partial alone does not speak, InterruptionFrame stops StubTTS once reply has landed (4 passed, 3 repeat runs).
- Finding: InterruptionFrame is a SystemFrame and jumps the queue, so a same-instant interruption is processed before a queued reply and the reply still starts. Real barge-in must cancel by turn/utterance id, not by arrival order. Recorded as a test.

### Cycle 013 (2026-11-09)
- pipecat StubTTS cancels by turn: StubLLM stamps each reply with the id of the transcript it answers (metadata vs_turn_src_id); on InterruptionFrame StubTTS records the interruption frame id and drops any reply whose source transcript id is lower (pipecat obj_id is a global increasing counter). A same-instant interruption now drops the queued stale reply; a new turn after the interruption still speaks. pipecat tests 5 passed on 5 repeat runs. whisper_loop still uses arrival order (next).

### Cycle 014 (2026-11-09)
- whisper_loop cancels by turn too. StubTTS drops replies whose source transcript predates the last InterruptionFrame (same rule as pipecat). StubLLM tracks the interruption id as well: an early-start reply only counts if its partial is newer than the last interruption, and it will not early-start from a stale partial.
- Race found and fixed while testing: the interruption could reset StubLLM before a queued partial, the partial then marked the turn as answered, and the next real final got no reply. Now covered by test_new_turn_after_interrupt_speaks (only the new reply plays).
- whisper_loop 7 passed on 5 repeat runs; pipecat 5, speak_state 4, xai_realtime 5; gate ok.

## Cycle 015 (2026-11-09): Speak State bus barge-in reaches the running pipeline
- `SpeakStateBridge.handle_speak_event(event)`: a live `bargein` calls pipecat `broadcast_interruption()`, so the InterruptionFrame reaches StubTTS upstream of the bridge tap and cancel-by-turn drops the interrupted reply.
- Stale guard: a `bargein` whose `tts_utterance_id` doesn't match the current utterance is ignored (counted in `BridgeState.stale_bargeins`) so it can't cut a newer reply.
- Tests: `server/pipecat/test_bus_bargein.py`, `server/whisper_loop/test_bus_bargein.py` (in-process run_test, no audio), plus a stale-id unit test. Test note: a transcript must be created after the interruption to survive cancel-by-turn, which matches live behaviour.

## Cycle 016 (2026-11-09): bus feeder seam
- `server/speak_state/bus_feeder.py` `SpeakStateBusFeeder`: the outside bus calls `publish(event)` (stamps `t_enq`), and `run()` hands each event to `SpeakStateBridge.handle_speak_event()` while the pipeline runs; `close()` stops it.
- `test_bus_feeder.py`: a barge-in published from outside a running pipecat pipeline stops StubTTS. In-process timing over 3 runs: bus to TTS-stop 1.39 to 1.43 ms (0.5 ms poll granularity), enqueue to handled 0.12 to 0.14 ms. Stub pipeline only, no network or audio, so not a voice-to-voice number.

## Cycle 017 (2026-11-09): bus feeder timing in the barge-in probe
- `scripts/voice/probes/barge_in_probe.py` adds `bus_feeder_pipecat`: 20 runs publishing a bargein from outside a running stub pipecat pipeline and timing until StubTTS stops. It is labelled IN-PROCESS and reports UNAVAILABLE if pipecat can't be imported. Run it with `server/pipecat/.venv/bin/python`. Overall probe status stays SKIPPED (no XAI_VOICE_API_KEY).

## Cycle 018 (2026-11-09): whisper-loop bus feeder timing
- `bus_feeder_pipeline_timing(mode=...)` now covers `pipecat` and `whisper_loop`; the probe reports `bus_feeder_whisper_loop` next to `bus_feeder_pipecat`.

## Cycle 019 (2026-11-09): bus barge-in into xai_realtime
- `XaiRealtimeAdapter.on_speak_event(event)`: a Speak State `bargein` while a reply plays ends the utterance (`tts.end`) and returns `response.cancel` to send upstream. The 400 ms server-VAD echo guard does not apply (Speak State already decided it is a barge-in). Same stale `tts_utterance_id` guard as the bridge. `vad.speech_end` starts the v2v clock.
- Probe field `bus_xai_realtime` (scripted adapter only, no socket).

## Cycle 020 (2026-11-09): one bus subscription, any mode
- `server/speak_state/mode_router.py` `SpeakModeRouter`: routes each Speak State event to the active `pipeline.mode` target. A `pipeline.mode` event switches mode: the outgoing mode gets a synthetic `bargein` (`source: mode_switch`) so no reply keeps playing, then the new mode is announced. Duck-typed, so it has no pipecat import. `test_mode_router.py` covers it.

## Cycle 021 (2026-11-09): mode switch timing
- The router exposes `handle_speak_event`, so `SpeakStateBusFeeder` feeds it directly. Probe field `mode_switch_router` runs stub pipecat and whisper_loop pipelines side by side and times the switch and the next barge-in.

## Current seam (cycle 022)
Speak State bus, then `SpeakStateBusFeeder.publish()`, then `SpeakModeRouter`, then the active target: `SpeakStateBridge.handle_speak_event()` for pipecat or whisper_loop (InterruptionFrame broadcast, cancel-by-turn), or `XaiRealtimeAdapter.on_speak_event()` for xai_realtime (`response.cancel` upstream).

## Numbers: measured in-process vs. not yet measured live
In-process figures from `probe-results/barge_in.json` (cycle 021 run, stub pipelines, no network, no audio, 0.5 ms poll). These are NOT voice-to-mute latency.

| Field | Result |
| --- | --- |
| `bus_feeder_pipecat` bus to TTS stop | 20/20, p50 1.39 ms |
| `bus_feeder_whisper_loop` bus to TTS stop | 20/20, p50 1.393 ms |
| `bus_xai_realtime` bus to `response.cancel` returned | 500/500, p50 0.0005 ms (cycle 019) |
| `mode_switch_router` switch to outgoing TTS stop | 20/20, p50 1.456 ms, max 1.613 ms |
| `mode_switch_router` post-switch bargein to incoming TTS stop | 20/20, p50 1.382 ms, max 1.553 ms |

Not measured (all need `XAI_VOICE_API_KEY` on the box plus xAI credit): live barge-in cancel-to-mute (target under 150 ms), STT latency, TTS time-to-first-audio, voice-to-voice (target under 1 s). `stt.json`, `tts.json`, `barge_in.json` and `v2v_budget.json` are SKIPPED; `network_latency.json` is PARTIAL (TLS handshake measured, authenticated RTT skipped). The ~844 ms first-audio figure stays unconfirmed.

## Cycles 023 to 029 (2026-11-09): live xAI harness and a fully local whisper_loop
- 023: `scripts/voice/probes/live_xai_realtime_probe.py` drives the real xAI realtime socket through `XaiRealtimeAdapter` (v2v, bargein to `response.cancel`, cancel to done, audio after cancel). SKIPPED without `XAI_VOICE_API_KEY`.
- 024: `fixtures/audio/probe_clip_24k.pcm`, a 4.5 s PCM16 24 kHz clip (JFK 1961 address, US public domain; provenance in `fixtures/audio/README.md`).
- 025 and 026: real faster-whisper STT (tiny.en, int8, CPU) standalone and inside the whisper_loop pipeline (`VS_WHISPER_STT=faster`).
- 027: real Piper TTS (en_US-lessac-low) in whisper_loop (`VS_WHISPER_TTS=piper`), paced at playback rate in probes.
- 028: real local LLM, llama.cpp with Qwen2.5-0.5B-Instruct q4_k_m (`VS_WHISPER_LLM=llama`); first clause goes to TTS as soon as it completes.
- 029: the v2v probe also runs with llama.cpp's cache cleared before every reply, so the LLM number is not flattered by reusing an identical earlier prompt.

### Local whisper_loop numbers (box CPU, recorded clip, no network, not live mic or speaker)
From `probe-results/whisper_loop_local_v2v.json` (cycle 029 run, 5 runs each). End of speech to first audio = STT + LLM first clause + Piper first audio, each measured in its processor.

| Field | Cache reused | Cache cleared |
| --- | --- | --- |
| End of speech to first audio p50 / max | 572.7 / 630.9 ms | 654.0 / 695.5 ms |
| LLM time to first token p50 | 39.5 ms | 116.5 ms |
| LLM first clause p50 | 150.2 ms | 239.9 ms |
| Bargein to TTS stop p50 | 0.6 ms, 0 chunks after | 0.6 ms, 0 chunks after |

STT p50 325.7 ms and Piper first audio p50 75.4 ms in the cache-reused runs. Run-to-run spread is large on this shared box: cycle 028 measured 430.2 ms p50 for the cache-reused case.

## Cycle 030: STT prefix commit (opt-in, VS_WHISPER_PREFIX=1)
- FasterWhisperSTT can now transcribe audio up to each mid-utterance pause (>= 300 ms below RMS 400) in the background while the caller keeps talking, leaving only the tail at end of speech.
- probe-results/whisper_prefix_stt.json, MEASURED LOCAL (faster-whisper tiny.en, box CPU, 4.5 s clip paced at real time, 5 runs per mode, 1 pause commit per run): end-of-speech STT p50 252.4 ms full vs 232.7 ms prefix (max 270.1 vs 260.3). An earlier run the same cycle gave 258.5 vs 250.6.
- Finding: only about 8 to 20 ms saved, because Whisper pads every call to a 30 s window, so the encoder cost per call is roughly fixed no matter how short the tail is. Prefix commit stays off by default. The bigger lever is a model or runtime with a cheaper per-call cost on short audio (a streaming STT, or trimming the encoder input), not splitting the utterance.

## Cycle 031: Whisper encoder window (opt-in, VS_WHISPER_CHUNK)
- probe-results/whisper_window_stt.json, MEASURED LOCAL (faster-whisper tiny.en int8, box CPU, whole 4.5 s clip per call, 5 runs each): p50 254.8 ms at the default 30 s window, 214.2 ms at 10 s, 222.3 ms at 6 s, 215.0 ms at 5 s. The 10, 6 and 5 s windows all transcribed "And so my fellow Americans ask not"; the 30 s setting's last run returned "Ask, not." and had one 1377.5 ms outlier, cause not yet checked.
- Finding: a shorter window saves about 40 ms per call (about 16%), less than hoped, so the decoder and fixed overhead are a large share. FasterWhisperSTT now takes VS_WHISPER_CHUNK (seconds) to use it; default unchanged. A 10 s window would cut off longer utterances, so pair it with prefix commit or pick the window from buffer length.

## Cycle 032: auto encoder window (VS_WHISPER_CHUNK=auto) end to end
- FasterWhisperSTT picks the smallest whole-second window that fits the utterance plus 1 s (5 to 30 s), so long utterances are not cut off.
- Full local v2v probe (real faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper, box CPU, recorded clip, unpaced input, 5 runs), run back to back:
  - Default 30 s window (probe-results/whisper_loop_local_v2v.json): end of speech to first audio p50 518.4 ms, max 642.9; STT p50 302.2 ms. Cache-cleared runs p50 622.1 ms.
  - Auto window (probe-results/whisper_loop_local_v2v_chunk_auto.json): p50 464.0 ms, max 525.1; STT p50 270.2 ms. Cache-cleared runs p50 629.9 ms.
  - Barge-in to TTS stop p50 0.6 ms in both. One cache-cleared default run pushed 1 audio chunk after barge-in; all other runs 0.
  - Both files record reply "" for the last run although LLM first-clause times were measured; not yet checked.
- Finding: the warm-cache p50 dropped 54 ms, but the cache-cleared p50 did not improve (622.1 vs 629.9 ms), so the gain is within noise on this shared box when the LLM must re-read its prompt. Kept opt-in.

## Cycle 033: empty reply in the v2v probe explained
- Cause: the probe barges in while Piper speaks; LocalLLM's barge-in handling cancels the reply mid-generation and returned before recording it, so replies stayed empty. Not a pipeline fault: the cut is the intended barge-in behavior.
- Fix: LocalLLM now keeps interrupted_replies (text generated up to the cut) and the probe reports it as reply_cut_by_bargein.
- Rerun (probe-results/whisper_loop_local_v2v.json, MEASURED LOCAL, default 30 s window, 5 runs): reply_cut_by_bargein "Do you believe in a strong, stable, and"; end of speech to first audio p50 527.7 ms, max 546.8; STT p50 254.5 ms; cache-cleared p50 594.2 ms; barge-in to TTS stop p50 0.7 ms, 0 chunks after in all 5 runs.

## Cycle 034: paced input, prefix commit + auto window together
- v2v probe gains VS_V2V_PACED=1 (input fed at real time, 20 ms sleep per 20 ms frame) and records prefix commits and STT env.
- MEASURED LOCAL (real faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper, box CPU, recorded clip paced at real time, not a live mic, 5 runs each, back to back):
  - Defaults (probe-results/whisper_loop_local_v2v_paced.json): end of speech to first audio p50 519.0 ms, max 565.5; STT p50 284.7 ms; cache-cleared p50 579.6 ms, max 684.1.
  - Prefix + auto window (probe-results/whisper_loop_local_v2v_paced_prefix_auto.json): p50 469.5 ms, max 509.4; STT p50 247.9 ms; 1 prefix commit per run; cache-cleared p50 524.8 ms, max 591.8.
  - Barge-in to TTS stop p50 1.3 ms vs 0.6 ms; 0 chunks after barge-in in all 20 runs.
- Finding: together they cut about 50 to 55 ms p50, both warm and cache-cleared. Side effect: the prefix transcript splits at the pause ("And so my fellow Americans. Ask not!") and the LLM reply changed with it ("I'm glad you found that helpful..." instead of "Do you believe in a strong, stable, and democratic America"), so prefix commit can change meaning. Kept opt-in.

## Cycle 035: smooth the prefix-commit join
- whisper_stt.join_parts drops the sentence break Whisper adds at the pause and lowercases the next word (keeps "I" and acronyms).
- Rerun, paced, prefix + auto window (probe-results/whisper_loop_local_v2v_paced_prefix_auto_join.json, MEASURED LOCAL, 5 runs): transcript "And so my fellow Americans ask not!" (full-buffer: "And so my fellow Americans ask not"); end of speech to first audio p50 478.5 ms, max 536.3; STT p50 235.2 ms; cache-cleared p50 535.3 ms; barge-in to TTS stop p50 1.6 ms, 0 chunks after in all 10 runs.
- Finding: the join is fixed but the LLM reply still differs ("I'm glad you found that. Let me know if you need" vs the full-buffer reply about a democratic America). The remaining difference is the trailing "!" from the tail piece; not yet tested whether it alone flips the reply.

## Cycle 036: end punctuation flips the LLM reply
- probe-results/llm_punctuation.json (MEASURED LOCAL, llama.cpp Qwen2.5-0.5B, temperature 0, cache cleared each): "...ask not" gives "Do you believe in a strong, stable, and democratic America?"; "...ask not!", "...ask not." and "...Americans. Ask not!" all give an off-topic "I'm glad you found that (helpful)..." reply. The end mark alone flips it.
- LocalLLM takes VS_LLM_STRIP_END=1 to strip a trailing "." or "!" (keeps "?") before generating.
- Paced, prefix + auto window + strip end (probe-results/whisper_loop_local_v2v_paced_prefix_auto_stripend.json, MEASURED LOCAL, 5 runs): reply back on topic ("Do you believe in a strong, stable, democratic system?", finished before the barge-in landed); end of speech to first audio p50 436.7 ms, max 885.4 (one STT outlier of 763.8 ms on the shared box); STT p50 201.0 ms; cache-cleared p50 456.2 ms; barge-in to TTS stop p50 0.6 ms, 0 chunks after in all 10 runs.
- The reply wording still differs slightly from the direct call ("system" vs "and democratic America"); not yet checked why.

## Cycle 037: repeat runs of the fast settings
- Settings: VS_WHISPER_PREFIX=1, VS_WHISPER_CHUNK=auto, VS_LLM_STRIP_END=1, input paced at real time. MEASURED LOCAL (real faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper, box CPU, recorded clip, 5 runs each).
- End of speech to first audio p50 across three runs: 436.7 ms (cycle 036), 452.6 ms (probe-results/whisper_loop_local_v2v_paced_fast_rep2.json), 408.2 ms (..._rep3.json). Cache-cleared p50: 456.2, 507.3, 538.6 ms. STT p50: 201.0, 200.3, 214.3 ms. Same-setup defaults in cycle 034: 519.0 ms, cache-cleared 579.6 ms.
- Barge-in to TTS stop p50 0.6 to 0.7 ms; 0 audio chunks after barge-in in all 20 runs this cycle.
- Replies stayed on topic in all three runs, but the wording varies between runs even at temperature 0 ("...prosperous United", "...democratic America", "...democratic system?"); cause not checked.
- Caveat before making these the whisper_loop defaults: only one 4.5 s recorded clip has been tested. Needs a second clip with a different pause pattern first.

## Cycle 038: second clip (synthetic, 600 ms mid-sentence pause)
- New fixture fixtures/audio/synth_pause_clip_24k.pcm (Piper-generated, labelled synthetic); v2v probe takes VS_PROBE_PCM.
- MEASURED LOCAL (real faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper, box CPU, synthetic clip paced at real time, 5 runs each):
  - Defaults (probe-results/whisper_loop_local_v2v_paced_synth.json): end of speech to first audio p50 469.2 ms, max 642.0; STT p50 255.4 ms; cache-cleared p50 587.1 ms. Transcript "What is the weather like in Lagos? And should I bring an umbrella today?"
  - Fast settings (..._synth_fast.json): p50 328.2 ms, max 435.3; STT p50 87.9 ms; cache-cleared p50 348.1 ms; 2 prefix commits per run. Transcript "What is the weather like in Lagos and should I bring an umbrella today?"
  - Both replies on topic ("The weather in Lagos is generally warm and sunny, with temperatures ranging..."); barge-in to TTS stop p50 0.6 to 0.7 ms, 0 chunks after in all 20 runs.
- Caveat: the clip's 300 ms tail silence already triggers the second prefix commit before the VAD stop frame, so almost nothing is left to transcribe at end of speech. In a live pipeline the VAD stop also waits on trailing silence, so this is close to real use, but the STT figure depends on pause_ms (300) being shorter than the VAD stop delay.

## Cycle 039: one switch for the fast settings
- server/whisper_loop/loop_profile.py: VS_WHISPER_LOOP_PROFILE=fast turns on prefix commit, auto window and end-mark strip; unset or "default" leaves them off; an explicitly set variable wins; an unknown profile raises. whisper_stt and local_llm read through it. 5 new tests.
- Profile check (probe-results/whisper_loop_local_v2v_paced_synth_profile_fast.json, MEASURED LOCAL, synthetic clip paced, only VS_WHISPER_LOOP_PROFILE=fast set, 5 runs): 2 prefix commits per run, so the profile reached the STT; end of speech to first audio p50 393.1 ms, max 523.7; STT p50 129.4 ms; cache-cleared p50 407.4 ms; barge-in to TTS stop p50 2.2 ms, 0 chunks after in all 10 runs. Slower than cycle 038's 328.2 ms with the same settings set one by one, within the run-to-run spread seen on this shared box (cycle 037 range 408 to 453 ms on the other clip). The file's stt_env field reads the raw variables, so it shows them unset.

## Cycle 040: probe records resolved settings; README documents them
- whisper_loop_local_v2v_probe now writes loop_profile and resolved_settings (read through loop_profile) instead of raw variables. Smoke check with only VS_WHISPER_LOOP_PROFILE=fast set: resolved_settings showed all three on. That smoke run was 1 run with unpaced input (680.7 ms), so it is a wiring check, not a latency figure, and was not saved.
- server/whisper_loop/README.md gains a speed settings table.

## Cycle 041: push gate covers the fast profile
- dry_construct_all.py gains mode whisper_loop_fast: builds whisper_loop with VS_WHISPER_STT=faster and VS_WHISPER_LOOP_PROFILE=fast, and passes only if the real FasterWhisperSTT (not the stub fallback) was built with prefix commit and the auto window on. loop.dry_construct now reports stt_settings. Env is restored after the mode runs.
- Result: all four modes ok (whisper_loop_fast 86.1 ms, stt_settings prefix true, chunk_auto true). Negative check: with VS_WHISPER_PREFIX=0 overriding the profile, whisper_loop_fast reports ok false and the script exits 1.

## Cycle 042
- `server/whisper_loop/loop.py`: make_stt, make_tts and make_llm now record why a requested real component (faster-whisper, Piper, llama.cpp) fell back to its stub, in `FALLBACKS` plus a warning log on `voice_stream.whisper_loop`. dry_construct reports `fallbacks`, so a live run can't quietly drop to a stub.
- New `server/whisper_loop/test_fallback_reason.py` (3 tests). whisper_loop suite 25 passed, pipecat 6, speak_state 9; dry-construct gate all four modes ok.

## Cycle 043
- `scripts/voice/probes/whisper_loop_local_v2v_probe.py`: the import guard no longer hides why the stub LLM was used. Results now carry `llm_fallback_reason` and `components` (stt/llm/tts class names), so a stub-LLM latency number can't be read as a real-LLM one.
- Check run (VS_V2V_RUNS=1, VS_V2V_LLM=stub, 1 warm-up): status OK, end-of-speech to first audio 388.4 ms (STT 329.2 ms + Piper first audio 59.2 ms, stub LLM 0 ms), bargein to TTS stop 2.2 ms, llm_fallback_reason "stub requested". One run only, not a p50 over many; not saved to probe-results.

## Cycle 044
- Saved `probe-results/whisper_loop_local_v2v_paced_profile_fast_components.json`: whisper_loop local v2v probe, real faster-whisper + real llama.cpp Qwen2.5-0.5B + real Piper on box CPU, VS_WHISPER_LOOP_PROFILE=fast, input paced at real time, 5 runs + 1 warm-up. components confirm LocalLLM (llm_fallback_reason null).
- End of speech to first audio p50 538.3 ms, max 636.1 ms (STT p50 266.8, LLM first clause p50 144.7, Piper first audio p50 75.7). Bargein to TTS stop p50 0.6 ms, max 2.3 ms, 0 audio chunks after bargein in all 5 runs. Cold-cache runs p50 499.5 ms, max 2327.5 ms (one slow outlier). Recorded clip, not live mic/speaker; box shared with other agents.

## Cycle 045
- v2v probe now records `per_run` stage timings (v2v, STT, LLM first clause, Piper first audio, prefix commits) for warm and cold-cache runs, plus cold STT and TTS stats. Before, cold runs had no per-stage numbers, so cycle 044's 2327.5 ms cold outlier couldn't be placed; its cold LLM first clause maxed at 306.8 ms, so the spike was in STT or TTS.
- Rerun, 8 warm + 8 cold runs, same real stack and fast profile, paced input: `probe-results/whisper_loop_local_v2v_paced_profile_fast_per_run.json`. Warm p50 557.1 ms, max 632.8 ms. Cold p50 596.9 ms, max 699.0 ms (cold STT max 295.5, cold LLM first clause max 253.1, cold Piper first audio max 160.1). The outlier did not reproduce in 8 cold runs: 16/16 runs under 1 s. Barge-in p50 1.9 ms, max 2.3 ms, 0 chunks after bargein in all 16. Most likely a one-off box-contention spike (box shared with other agents), not confirmed.

## Cycle 046
- v2v probe now times model load per component (`model_load_ms`) and keeps the warm-up run as `first_turn_after_start` (first reply in a fresh process, models already loaded) instead of discarding it.
- 3 separate processes (`probe-results/whisper_loop_local_v2v_first_turn.json`), real stack, fast profile, paced input. First turn after start: 619.8, 803.5, 574.6 ms (all under 1 s); the 803.5 ms one had STT 515.9 ms. The second turn in the same process: 486.8, 430.0, 480.1 ms. Barge-in 0.7 ms in all three, 0 chunks after. Model load: STT 486.0 to 621.5 ms, Piper 1158.2 to 1318.9 ms, LLM 485.4 to 705.7 ms (about 2.2 to 2.6 s total, sequential), so models must be loaded at session start, not on the first turn.

## Cycle 047
- Found: whisper_loop loads models lazily (each loader caches on first use), so the first live turn would pay about 2.2 to 2.6 s of model load (cycle 046).
- Added `preload_models()` in `server/whisper_loop/loop.py`: loads the env-selected real models at session start, in parallel threads by default; loaders cache, so make_stt/make_tts/make_llm reuse them; a failed load goes to FALLBACKS, never raised. CLI `--preload [--sequential]` prints timings. Tests `test_preload.py` (2); whisper_loop suite 27 passed.
- Measured (`probe-results/whisper_loop_preload.json`, 3 fresh processes each): parallel wall 1240.9, 1284.8, 1441.9 ms vs sequential 2255.3, 2175.3, 2254.9 ms. Parallel is bounded by Piper's load (about 1.2 to 1.4 s).
- The live entry point still isn't wired ("Live run not wired yet"); it must call preload_models() before accepting audio.

## Cycle 048
- Wired a minimal local live run for whisper_loop: `python server/whisper_loop/loop.py --run-file <pcm> [--unpaced]` (`run_file()`). It calls preload_models(), builds the same chain as live (build_processors), runs it in a PipelineWorker under a WorkerRunner, feeds 20 ms InputAudioRawFrames paced at real time, then VADUserStoppedSpeakingFrame. Speech out is counted in memory at AudioFrameOut (new optional on_frame sink), never written to disk. This is the base for a mic transport.
- Measured (`probe-results/whisper_loop_run_file.json`, 3 fresh processes, real stack, fast profile): end of speech to first audio out of the pipeline 534.0, 536.8, 518.5 ms; preload wall 1333.4, 1338.0, 1438.5 ms; 3.2 to 3.9 s of speech out; no fallbacks. A first run (before the duration fix) gave 728.8 ms with preload 1657.1 ms.
- New `test_run_file.py` (stub end-to-end, unpaced). whisper_loop 28 passed, pipecat + speak_state + probes 18 passed, dry-construct gate ok.
- Note: the whisper_loop unit tests assume the stub env; with VS_WHISPER_STT/TTS/LLM exported in the shell, 3 tests fail (seen once this cycle). Not a code regression; run tests with those unset.

## Cycle 049
- `run_file(..., bargein_after_s=S)` / `--bargein-after S`: publishes a Speak State bargein through SpeakStateBusFeeder S seconds after the first audio out, with Piper paced at playback rate, and measures bargein to TTS stop plus TTSAudioRawFrames that still reach AudioFrameOut afterwards. This checks barge-in on the live entry point, not only in the probe.
- Measured (`probe-results/whisper_loop_run_file_bargein.json`, 5 fresh processes, real stack, bargein 0.3 s after first audio): TTS speaking at bargein 5/5; bargein to TTS stop 0.8 to 1.8 ms; 0 audio frames out after bargein 5/5; speech out exactly 300.0 ms where recorded.
- First audio in this session: 650.6 to 1303.8 ms with bargein, 530.0 and 723.6 ms without; higher and noisier than cycle 048. Cause not determined; the 1 ms polling wait in the bargein scenario is a suspect, unconfirmed.
- Fixed: the bargein wait now ends when input feeding is done, so the stub test no longer waits about 30 s (suite 41.8 s to 7.7 s). whisper_loop 29 passed.

## Cycle 050
- run_file's wait for first audio is now an asyncio.Event set by the AudioFrameOut sink (plus an event when feeding is done), replacing the 1 ms polling loop. The 0.5 ms poll for TTS stop stays; it only runs after the bargein, so it can't touch first-audio timing.
- Measured (`probe-results/whisper_loop_run_file_bargein_events.json`, 10 fresh processes alternating, real stack, fast profile): first audio without bargein median 519.1 ms (498.6 to 643.3), with bargein median 561.0 ms (529.4 to 627.0); 10/10 under 1 s. Barge-in: speaking at bargein 5/5, stop 0.6 to 1.4 ms, 0 frames out after 5/5.
- Cycle 049's 650.6 to 1303.8 ms did not recur. The 42 ms median gap is inside run-to-run spread, and box load differed between sessions, so polling is not proven to be the cause. whisper_loop 29 passed.

## Cycle 051
- FasterWhisperSTT records `last_split` at end of speech (prefix jobs, prefix wait, tail STT ms, tail audio ms); run_file reports it as `stt_split` plus the transcript. Opt-in `VS_WHISPER_TRIM_TAIL=1` drops leading silence from the tail (keeps 100 ms before speech).
- Measured (`probe-results/whisper_loop_stt_split_trim.json`, 8 fresh processes, real stack, fast profile): the prefix job is always done before end of speech (wait 0.1 to 0.2 ms), so end-of-speech STT is all tail transcription, 217.3 to 294.2 ms for a 2.02 s tail. Trimming it to 1.32 s did not clearly help (217.3 to 275.6 ms vs 218.9 to 294.2 ms). Hunch, unverified: the auto window's 5 s minimum makes both tails use the same encoder window. Trim stays off.

## Cycle 052
- Tested the cycle 051 hunch directly (`probe-results/whisper_stt_tail_cost.json`): on the 2.02 s tail, encoder windows of 5, 4 and 3 s cost the same (medians 260.3, 255.9, 251.8 ms); 2 s is slower (404.8 ms, two windows). The full 4.5 s clip costs the same as the tail (250.9 vs 263.1 ms), so STT here is mostly a fixed cost per call. Decode options (no timestamps, no temperature fallback, thresholds off) didn't help (247.8 to 265.2 ms). Hunch rejected.
- Threads: 1 / 2 / 4 / 8 gave medians 310.0 / 256.1 / 217.9 / 196.4 ms; 8 had outliers of 767.2 and 626.6 ms and 2 had one of 1922.8 ms on this shared 8-core box. 4 stays the default; `VS_WHISPER_THREADS` makes it configurable (test added).

## Cycle 053 — speculative tail STT (VS_WHISPER_SPEC_MS, opt-in)
- After SPEC_MS of silence following speech, transcribe buf[commit:] in the background; reused by a later pause commit or at VAD stop if no speech followed; invalidated if speech resumes.
- MEASURED LOCAL, 3 alternating runs per cell (probe-results/whisper_loop_spec_tail.json): clip + 200 ms pad, first audio 594.3/541.2/576.0 ms off vs 362.1/350.5/358.3 ms with SPEC_MS=120 (tail wait ~250 -> ~50 ms). Clip + 400 ms pad: no gain (pause commit already covers tail).
- Tests: test_spec_tail.py (3). Suite 33 passed. Default stays off; next: cancel/skip stale jobs, try on multi-pause audio, then consider adding to fast profile.

## Cycle 054 (stale speculative STT jobs)
- whisper_stt.py: stale spec jobs (speech resumed, or unused at end of speech) are now retired: result ignored, errors swallowed, and tracked until their thread finishes. While a stale thread is still busy, a new spec launch is held (counted once per pause in `spec_skipped`) and goes ahead as soon as it frees. Threads cannot be interrupted (to_thread), so this bounds contention rather than cancelling work.
- Tests: test_spec_tail.py +2 (gate holds then releases; retired job error does not leak); whisper_loop suite 35 passed; dry-construct gate exit 0.
- New probe scripts/voice/probes/whisper_spec_multipause_probe.py + fixture probe_clip_24k_multipause.pcm. MEASURED: 4 launches, 3 misses per utterance (~650-700 ms wasted STT CPU), gate never triggered (stale jobs done before the next pause). See probe-results/whisper_spec_multipause.json.
- Implication: keep VS_WHISPER_SPEC_MS opt-in; before adding it to the fast profile, consider a higher spec_ms (e.g. 180-200) to cut misses on natural mid-sentence pauses, measured against the 576 -> 358 ms gain.

## Cycle 055 (spec_ms sweep)
- MEASURED: VS_WHISPER_SPEC_MS 120/160/200, 2 runs each, multipause + original clip: misses unchanged (3 per utterance on multipause, 0 on original); launches shift 40 ms later per step. The multipause fixture's gaps (200 ms + quiet neighbours) cross every tested value, so it cannot separate them. probe-results/whisper_spec_ms_sweep.json.
- Next: build a gap-length sweep fixture (120-280 ms gaps) and pair it with first-audio latency at each spec_ms before changing the fast profile. SPEC_MS stays opt-in.

## Cycle 056 (gap-length sweep)
- New scripts/voice/probes/make_gap_fixtures.py (exact zero gaps 120-280 ms between voiced recorded chunks). MEASURED matrix gap x spec_ms in probe-results/whisper_spec_gap_sweep.json: any gap in [spec_ms, 300) is a 100% speculative miss; shorter gaps launch nothing. Stale calls cost 156-1102 ms each; later calls grow because the uncommitted segment keeps growing and calls overlap.
- Implication: spec_ms alone cannot cut misses without giving up the end-of-speech gain. Next candidate: cap the speculative segment to audio since the last spec/commit plus a short overlap, or require spec_ms close to the VAD stop delay. SPEC_MS stays opt-in.

## Cycle 057 (spec promotion, negative result)
- whisper_stt.py: opt-in VS_WHISPER_SPEC_PROMOTE=1 turns a stale spec job into a prefix commit at its gap (spec_promoted counter). Tests +2; whisper_loop suite 37 passed.
- Probe now reports end-of-speech STT time and final text. MEASURED (probe-results/whisper_spec_promote.json): misses 3 -> 0, but short segments wreck tiny.en accuracy (multipause clip: "fellow members directed" vs "fellow American and ask not"; gap160 fixture hallucinated, 1980 ms end-of-speech STT in one run). Kept off by default; not for the fast profile.
- Next: instead of shorter segments, stop launching specs mid-utterance unless a cheap signal (e.g. partial text ending in sentence punctuation, or silence near the VAD-stop delay) says the turn is likely ending.

## Cycle 058 (real Silero VAD stop delay)
- New scripts/voice/probes/silero_vad_stop_probe.py (pipecat 1.15.0 SileroVADAnalyzer, real model). MEASURED (probe-results/silero_vad_stop.json): turn end after last speech is 120-140 ms at stop_secs 0.2 (pipecat default), 220 ms at 0.3, 420-460 ms at 0.5, 740-760 ms at 0.8. At 0.2 every mid-sentence pause also ends the turn (3 splits on the original clip, 4 on multipause).
- Gap found: no real VAD is wired in server/pipecat or server/whisper_loop; end of speech is an injected frame. Next: wire VADProcessor(SileroVADAnalyzer) ahead of STT in the whisper loop (stop_secs configurable, e.g. VS_VAD_STOP_SECS), run_file without the injected stop, and measure voice-to-voice from real VAD stop.

## Cycle 059 (real VAD wired, opt-in)
- loop.py: make_vad() adds pipecat VADProcessor(SileroVADAnalyzer) ahead of STT when VS_VAD=silero (VS_VAD_STOP_SECS, default 0.2). run_file with VAD feeds 16 kHz + 1.5 s silence, injects no stop, and times from the real end of speech to the first reply audio after the final VAD stop. loop.py also puts its own folder on sys.path (loop_profile import). tests: test_vad.py +2; whisper_loop + pipecat suites 45 passed; dry-construct exit 0.
- MEASURED (probe-results/whisper_loop_real_vad_v2v.json, 1 run/cell): v2v 458 / 736 / 956 ms at stop_secs 0.2 / 0.5 / 0.8, VAD wait 233-772 ms of it. All settings split the clip into 2-3 turns, each answered. Spec tail unused with a real VAD at >= 0.5 (pause commit covers the tail).
- Next: turn-merge or reply suppression for mid-sentence VAD stops (e.g. hold the LLM reply until a short grace window passes with no new speech, and cancel it on resume via the existing interruption path), then remeasure v2v and reply count.

## Cycle 060 (turn gate for mid-sentence VAD stops)
- New server/whisper_loop/turn_gate.py (opt-in VS_TURN_GRACE_MS, only with VS_VAD=silero): holds a final for the grace window, merges with the next final if the user is or starts speaking again (tracks VAD started/stopped, since finals land after the VAD start). run_file reports turns_released/turns_merged. Tests test_turn_gate.py (3); suites 48 passed.
- MEASURED (probe-results/whisper_loop_turn_gate.json): grace 300 cut multipause replies 5 -> 2 and original-clip releases 3 -> 2, for +220-290 ms v2v (519 -> 772/809, 608 -> 829 ms; all < 1 s).
- Next: replace the fixed grace with an early reply that starts at once and is cancelled on resume (existing interruption path), so the no-resume case pays no grace; compare v2v and audible partial replies.

## Cycle 061 (turn gate cancel mode)
- turn_gate.py: VS_TURN_MODE=cancel releases finals at once and revokes a reply with an InterruptionFrame if speech resumes within VS_TURN_GRACE_MS; finals that land while the user is speaking are still merged. run_file reports turn_mode and replies_cancelled. test_turn_gate.py +1 (4); suites 49 passed.
- MEASURED (probe-results/whisper_loop_turn_cancel.json): same merges/replies as hold mode, v2v 512/706 vs 870 ms (multipause) and 635/490 vs 763 ms (original). Revoke path unused on these clips. Cancel mode is the better default candidate for VS_TURN_GRACE_MS.
- Next: a clip whose resume lands after the final (pause between ~450 and ~750 ms) to exercise the revoke path for real, and count audio frames that escape before the cancel.

## Cycle 062 (local, not pushed)
- Turn gate cancel-mode revoke path exercised with spliced-pause fixtures (400-700 ms). MEASURED LOCAL, one run each: revoke fired 0 times. Resume VAD start reached the gate 569-874 ms after the first release, outside the 300 ms grace window. See `probe-results/whisper_loop_turn_revoke_sweep.json`.
- Added `gate_events` timeline output and `audio_ms_out_before_first_interrupt` to the loop's run-file report; feeder now paces on an absolute 20 ms schedule and reports `feed_max_late_ms` (0.0 in all runs).
- Next: anchor the revoke window to VAD stop, retest.

## Cycle 063 (local, not pushed)
- New opt-in `VS_TURN_REVOKE_MS`: cancel-mode revoke window measured from release, independent of the hold grace (default stays equal to grace).
- At 1000 ms the revoke path fires on real audio for 400-700 ms spliced pauses (cancelled 1 in every cell, MEASURED LOCAL, one run each). See `probe-results/whisper_loop_turn_revoke_window.json`. Reply audio still starts before the cut; heard-audio timing not yet measured.

## Cycle 064 (local, not pushed)
- Run-file report now models a real-time speaker and reports `heard_ms_before_first_interrupt` and `queued_unplayed_ms_at_first_interrupt` (modeled playback on measured frame arrival times).
- Revoke 1000 ms, two runs per pause 400-700 ms: revoke fired 8/8; modeled heard fragment 266-556 ms; v2v 579-758 ms, overlapping the revoke-300 baseline, so the cycle 063 latency rise is not confirmed. See `probe-results/whisper_loop_turn_revoke_heard.json`.

## Cycle 065 (local, not pushed)
- New opt-in `VS_VAD_START_SECS` (Silero start_secs; pipecat default 0.2).
- Sweep with revoke 1000 ms, one run per cell: modeled heard fragment of the revoked reply 196-494 ms at 0.2, 0-171 ms at 0.1, 0-150 ms at 0.05 (0.05 added a VAD split and a hallucinated word). 0.1 is the candidate; false-start risk on noise/echo is untested. See `probe-results/whisper_loop_vad_start_sweep.json`.

## Cycle 066 (local, not pushed)
- New `scripts/voice/probes/vad_false_start_probe.py`: real Silero VAD (pipecat, stop_secs 0.2) on SYNTHETIC non-user audio, counting speech onsets per start_secs 0.2 / 0.1 / 0.05. Results in `probe-results/vad_false_start.json`.
- MEASURED LOCAL: seeded white and pink noise at RMS 100-3000 for 10 s gave 0 onsets at every start_secs. The bot's own Piper voice attenuated -30 to -6 dB (a model of leftover speaker echo) gave 2 onsets at every start_secs, even at -30 dB; lowering start_secs only moved them earlier (900 to 800 to 780 ms at -30 dB). JFK control: 3 onsets at all settings, first onset 720 / 620 / 580 ms.
- Reading: start_secs 0.1 adds no noise false starts here, but echo of the bot voice trips the VAD regardless of start_secs or level, so the turn gate would revoke a reply because of its own playback. Not yet tested on a real room or a real echo canceller.
- Next: a self-speech guard, e.g. ignore VAD starts while reply audio is playing unless the input does not match the outgoing audio (energy/correlation against the playback reference), then rerun this probe with bot echo mixed into playback windows.

## Cycle 067 (local, not pushed)
- New `server/whisper_loop/echo_guard.py` (not wired into the pipeline yet): keeps the bot's outgoing audio as a reference and, per mic window, fits one gain per lag (0-300 ms) and reports the residual energy ratio; over 0.5 means "user", else "echo". Test `test_echo_guard.py` (1).
- New `scripts/voice/probes/vad_echo_guard_probe.py`, results in `probe-results/vad_echo_guard.json`. MEASURED LOCAL on SYNTHETIC mixes, Silero start_secs 0.1, 200 ms window at each onset:
  - Pure delayed bot echo (-20/-6 dB, 40/120 ms, with or without pink noise 300): 16 onsets, 0 passed as user (ratios 0.0-0.30).
  - Bot echo through a synthetic 250 ms room response: 8 onsets, 8 passed as user (ratios 0.72-0.87). The one-tap fit fails on reverb.
  - JFK over pure echo: 2 onsets, 1 passed (0.735); the other (0.052) sat where echo dominated. JFK over room echo: 2 of 2 passed.
- Next: replace the one-tap fit with a short multi-tap fit (least-squares FIR or NLMS over the reference) and rerun the room cases; then wire the guard into the turn gate's VAD-start path behind an opt-in flag.

## Cycle 068 (local, not pushed)
- `echo_guard.py` gains `NlmsEchoGuard`: 400 ms time-domain NLMS filter on the bot's playback, residual-to-mic energy ratio over the last 200 ms, threshold 0.5. Regulariser `delta = taps * floor_rms^2` (floor 100) added after the first run diverged (ratio pinned at 1.0) on noise during near-silent playback. Test +1 (`test_echo_guard.py`, 2).
- Probe: `VS_GUARD=nlms scripts/voice/probes/vad_echo_guard_probe.py`, results `probe-results/vad_echo_guard_nlms.json`. MEASURED LOCAL on the same SYNTHETIC mixes as cycle 067, Silero start_secs 0.1:
  - All 24 echo-only onsets (pure delay, with pink noise, and synthetic room response) rejected; ratios 0.047-0.364 (highest with pink noise at -20 dB echo).
  - All 4 JFK barge-in onsets passed (ratio 1.0, clipped).
  - Pure-Python per-sample loop: 14 cases of 4.8 s audio plus VAD ran in about 10 s on box CPU.
- Caveats: synthetic room and echo; the filter keeps adapting during double-talk; JFK over echo gives 2 VAD onsets vs 3 alone.
- Next: wire NlmsEchoGuard into the whisper_loop VAD-start path behind opt-in `VS_ECHO_GUARD=nlms` (needs the TTS output fed back as reference, sample-aligned), and move the filter to a block/FFT form if it can't keep real time.

## Cycle 069 (local, not pushed)
- NLMS speed measured: 2.68 ms per 20 ms frame in isolation (real-time factor 0.134); inside the live pipeline proc peaked at 12.87 ms per frame.
- New `server/whisper_loop/echo_cancel.py`: `PlaybackRef` (TTS audio on a modeled playback clock at 16 kHz, cut on interruption) and `EchoCancelIn` (runs NlmsEchoGuard on each mic frame, passes the residual to the VAD). Wired in `build_processors` behind opt-in `VS_ECHO_GUARD=nlms` (needs `VS_VAD=silero`); run_file reports an `echo_guard` block. Tests `test_echo_cancel.py` (2).
- MEASURED LOCAL, real models, JFK clip, NO echo in the mic (does-no-harm check), one run each, `probe-results/whisper_loop_echo_guard_run_file.json`: guard off v2v 508.8 ms, transcripts as before. Guard on: the filter adapted during double-talk and injected the bot's reply into the mic; STT heard it as a new turn ("Thanks for next time. Sorry."), v2v 3161.5 ms. Added a clamp (pass raw mic when the residual is louder): clean in 1 of 2 runs, phantom "Thank you." in the other.
- Status: VS_ECHO_GUARD must stay off. Default path unchanged.
- Next: double-talk detector that freezes adaptation while the user is talking; rerun the no-echo check, then an echo-mixed run_file.

## Cycle 070 (local, not pushed)
- Double-talk guard: `NlmsEchoGuard(dual=True)` (on by default in `EchoCancelIn`). Background filter always adapts; the output uses a foreground copy, refreshed only when the background residual over 200 ms is under half the foreground's (the guard window is refreshed on copy), and zeroed if it ever adds energy. Tests +2 (`test_echo_guard.py`, 4).
- MEASURED LOCAL, real models, JFK clip, no echo in the mic, 3 runs: no phantom turns (cycle 069 had 1-2), transcripts match guard off, v2v 393.4 / 428.1 / 438.6 ms, 4 reply starts vs 3 with guard off. `probe-results/whisper_loop_echo_guard_run_file.json`.
- Offline SYNTHETIC echo probe (`VS_GUARD=nlms_dual`, `probe-results/vad_echo_guard_nlms_dual.json`): 23 of 24 echo-only onsets rejected (one at 0.517 with pink noise and -20 dB echo), 4 of 4 JFK barge-ins passed. Before the window refresh, the first onset of each case passed (warm-up lag), 14 of 24.
- Next: echo-mixed run_file (feed modeled playback back into the mic at a set delay and gain) to count self-revokes with the guard off vs on.

## Cycle 071 (local, not pushed)
- run_file gains opt-in SIMULATED speaker echo (`VS_SIM_ECHO_DB`, `VS_SIM_ECHO_DELAY_MS`, default 60): modeled playback mixed back into the fed mic audio, plus `VS_VAD_TRAIL_S` to keep feeding mic while the final reply plays. Fed mic frames now carry `metadata["capture_end_t"]`, and EchoCancelIn reads the reference at that capture time.
- MEASURED LOCAL, real models, JFK clip, echo -12 dB / 60 ms, one run per row (`probe-results/whisper_loop_sim_echo_run_file.json`): the bot talks to itself. 5 s trail, guard off: 5-6 self-revokes, transcripts of its own replies ("Thanks.", "You will", "You are welcome."). Guard on: 6 revokes per run, with or without capture-time alignment. v2v 549-2234 ms across runs.
- Offline check on mic and reference captured live: reference lines up at 60 ms (correlation 0.434), NLMS leaves about 14% of echo energy (median ratio 0.138, roughly 8.6 dB). With cycle 066 showing Silero fires on the bot voice even at -30 dB, linear cancelling alone cannot stop self-barge-in.
- Next: residual echo suppression ahead of the VAD (attenuate or gate the cleaned audio while the guard judges it echo-dominated during playback); check why correlation is only 0.434 for a pure scaled delay (hunch: reference read ahead of what has been written).

## Cycle 072 — capture-grid clock for echo alignment (local, not pushed)
- `loop.py` run_file now stamps `capture_end_t` and reads the simulated echo on the ideal 20 ms capture grid (`t_feed0+(n+1)*0.02`) instead of the feed loop's wall time, as a sample-locked mic would.
- Live dump check (temporary instrumentation, removed): capture spacing exactly 20.0 ms; on 54 playback chunks the mic matched the scaled 60 ms-delayed reference to a median residual of 1.9e-6, exact (<0.01) on 64.8%. The cycle-071 hunch (wall-clock jitter misaligning reference) is confirmed and fixed.
- Real-model runs with simulated -12 dB echo, guard nlms: v2v 627.2 ms / n/a; replies cancelled 6/8 and 5/7 — self-barge-in persists. Results: `probe-results/whisper_loop_sim_echo_grid_clock.json`. Echo is simulated; models are real.
- Next: residual echo suppression ahead of the VAD (gate/attenuate cleaned audio while the frame is echo-dominated during playback), then rerun guard on/off.

## Cycle 073 — why the dual filter lets echo through (local, not pushed)
- Offline sweep (`scripts/voice/probes/echo_dump_erle_sweep.py`) over the cycle-072 live dump: on 53 echo-only playback chunks the dual-filter guard (the EchoCancelIn default) cuts echo by a median of only 0.0 dB (400 ms taps) to 1.9 dB (120 ms taps). Single-filter NLMS reaches 13.0 dB median at 80–120 ms taps but adds energy on double-talk chunks (clamped downstream). Echo is simulated; the audio otherwise comes from real models.
- Added opt-in `copy_erle` to NlmsEchoGuard (copy whenever the background filter beats the foreground and itself cancels). It gives a small gain only: 2.9 dB median at 120 ms. Defaults are unchanged; new test added (57 pass).
- Results: `probe-results/echo_dump_erle_sweep.json`.
- Next: shorter taps (about 120 ms) plus residual echo suppression ahead of the VAD, gated on the reference being active and the guard's predicted echo exceeding the residual. Then real-model run_file guard on/off.

## Cycle 074 — residual echo suppression, opt-in (local, not pushed)
- EchoCancelIn gains opt-in residual suppression (`res_k`, `res_gain` 0.1). While the speaker plays, a frame whose residual is weaker than res_k times the removed echo is scaled down. loop.py env: `VS_ECHO_TAPS_MS`, `VS_ECHO_DUAL=0`, `VS_ECHO_RES_K`. Defaults are unchanged. New strict processor test; 58 pass.
- Offline on the cycle-072 dump (echo simulated): single 120 ms filter + res_k 2 gives a median of 31 dB echo reduction (p10 6 dB), against 13 dB without.
- Real-model run_file, simulated -12 dB echo, 2 runs each. Replies cancelled: guard off 6/8 and 6/7; dual 400 ms 5/7 and 5/9; single 120 ms + RES 4/8 and 6/10. The phantom turns are still the bot's own words, so the offline gain did not carry over. The single filter clamps on 121–179 frames, and RES cannot act there because the removed-echo estimate is zero. Results: `probe-results/whisper_loop_res_run_file.json`.
- Next: on clamped frames during playback, judge echo from the reference itself (coupling estimate learned on echo-only frames) instead of from the filter output.

## Cycle 075 — correlation echo gate (local, not pushed)
- EchoCancelIn has an opt-in correlation gate (`res_rho`; env `VS_ECHO_RES_RHO`, gain `VS_ECHO_RES_GAIN`). It estimates the echo delay causally as the best-correlated lag (0–200 ms) of the last 400 ms of mic against the reference. A frame is echo-dominated when it correlates with the reference at that lag above res_rho. This works on frames the filter clamps.
- Offline on the cycle-072 dump: rho 0.85 gated 98% of 53 echo-only frames and 0 of 6 user-dominated frames, at 0.18 ms/frame. An energy-coupling gate was tried first and rejected, because it hit user speech more than echo. New test: 59 pass.
- Real-model run_file with simulated echo (pure 60 ms scaled delay): the delay locks at 60 ms. With gain 0.1 the bot still self-barges (cancelled 4/8 and 3/7 at -12 dB; 5/8 and 5/9 at -6 dB), because Silero hears -20 dB echo. With gain 0 (a hard gate) at -12 dB, cancels drop to 1/3 and 0/4 and the bot-word phantom turns are gone. The no-echo control also shows 3 turns ('ask', 'Not!'), so those extra turns are not echo. v2v came back null in both hard-gate echo runs, which is unexplained. Results: `probe-results/whisper_loop_corr_gate_run_file.json`.
- Caveat: simulated echo is an ideal delay. Room reverb lowers correlation, so this needs a real-speaker/mic check before it is turned on by default.
- Next: find why v2v is null under the hard gate, and test the gate against reverberant simulated echo (convolve with a decaying impulse response).

## Cycle 076 — null v2v under echo was a metric bug (local, not pushed)
- Cause: run_file took the "real end of speech" from the last loud fed frame after the simulated echo had been mixed in. The bot's own echo pushed it to 5581.5 and 9121.9 ms (clean: about 4401 ms), past every reply start, so v2v came back null. Fixed: end of speech now uses the clean user chunk. The report also gains `v2v_timeline_ms` (end of speech, last VAD stop, reply audio starts).
- After the fix, real models with simulated -12 dB echo and the hard correlation gate (`VS_ECHO_GUARD=nlms VS_ECHO_RES_RHO=0.85 VS_ECHO_RES_GAIN=0`): v2v was 450.3, 558.4 and 427.8 ms over 3 runs, with 1 cancel each. That is under 1 second with echo present. Results: `probe-results/whisper_loop_v2v_echo_metric_fix.json`.
- Correction: the simulated-echo v2v numbers from cycles 071–075 used the polluted end of speech and are not reliable. No-echo v2v figures are unaffected.
- Next: reverberant simulated echo (decaying impulse response) against the correlation gate.

## Cycle 077 — correlation gate vs reverberant echo (local, not pushed)
- run_file gains `VS_SIM_ECHO_RT60_MS`: simulated echo = direct path + exponentially decaying noise tail (fixed seed, energy-normalised so `VS_SIM_ECHO_DB` stays the total level). Still simulated, not a room.
- Real models, -12 dB, 60 ms echo. Guard off at RT60 400 ms: 5 cancels, v2v 5052.5 ms. Gate rho 0.85: only 20–36 frames gated, 2–4 cancels, v2v 1869–4814 ms, and bot-word phantom turns return. Reverb breaks the 0.85 gate, as cycle 075 warned. Gate rho 0.6 at RT60 400: 0 and 1 cancels, v2v 751.6 and 524.5 ms. But run 1 lost the final user turn ("Not!" missing), so 0.6 may gate the user. Results: `probe-results/whisper_loop_reverb_echo_run_file.json`.
- Next: a double-talk check for rho 0.6 (user speech over reverberant echo must still pass and barge in). Consider correlating against the filter's echo estimate rather than the raw reference, so reverb is modelled before the gate.

## Cycle 078 — offline double-talk check of the correlation gate under reverb (local, not pushed)
- New offline probe `scripts/voice/probes/echo_doubletalk_reverb_probe.py`: recovers the user audio from the cycle-072 dump, remixes it with reverberant echo built like `VS_SIM_ECHO_RT60_MS`, and also shifts the user's loudest 2 s onto the busiest playback stretch so real double-talk frames exist. Labels come from the known components. Echo and double-talk are simulated; audio is from real models.
- RT60 400 ms, double-talk mix: rho 0.6 gated 0 of 32 user-dominated frames (rho 0.5: 6.2%), but only 58.7% of 46 echo-only frames (rho 0.85: 28.3%). No reverb, double-talk mix: rho 0.6 gated 10% of 20 user-dominated frames, rho 0.7 gated 0% and still 100% of 35 echo-only frames. Cost 0.2–0.35 ms per frame.
- Reading: rho 0.6 does not clip loud user speech over reverberant echo offline, so the lost "Not!" turn in cycle 077 is not explained by gating user-dominated frames (it may be weaker user frames, or run-to-run variation; unverified). The bigger gap is that reverb lets about 40% of echo-only frames through the gate. Results: `probe-results/echo_doubletalk_reverb_probe.json`.
- Next: correlate the mic against a reverb-aware reference (the NLMS filter's echo estimate, or the reference convolved with a learned short tail) so the gate sees the reverberant echo, then rerun this probe and the real-model run_file.

## Cycle 079 — reverb-aware reference for the correlation gate, offline (local, not pushed)
- New offline probe `scripts/voice/probes/echo_reverb_aware_gate_probe.py`: the gate correlates the mic against the reference convolved with an echo path estimated causally by a batch Wiener fit (1 s FFT) on the first `VS_PROBE_TRAIN_S` seconds only, then scores frames after that span. Same simulated reverberant echo and double-talk mixes as cycle 078. Echo and double-talk are simulated; audio is from real models.
- 8 s training (few frames left to score): echo-only frames gated rose from 18.2% to 72.7% at RT60 400 ms (n=11, rho 0.6) and from 5.3% to 63.2% at RT60 800 ms (n=19), with 0 of 9 user-dominated frames gated. Too few frames to trust.
- 4 s training (more frames): no gain. RT60 400 ms, original mix, rho 0.6: raw 49.4% against Wiener 46.8% of 77 echo-only frames. Double-talk mix: Wiener gated 3.1% of 32 (RT60 400) and 4.3% of 46 (RT60 800) user-dominated frames, against 0% for raw.
- Reading: a one-shot fit only helps when it has seen enough echo, and then the test set is tiny. The result is inconclusive, so nothing changes in EchoCancelIn. Results: `probe-results/echo_reverb_aware_gate_probe_train4s.json`, `..._train8s.json`.
- Next: an adaptive echo-path estimate that keeps learning on echo-only frames (frequency-domain NLMS with a 400–800 ms tail), feeding its echo estimate to the gate; score over the whole dump.

## Cycle 080 — adaptive echo estimate for the correlation gate, offline (local, not pushed)
- New offline probe `scripts/voice/probes/echo_fdaf_gate_probe.py`: a partitioned frequency-domain NLMS filter (20 ms blocks, tails 200/500/900 ms) learns the echo path causally, adaptation is held on a Geigel double-talk test, and the gate correlates each mic frame with the filter's echo estimate. Scored over the whole dump after a 1 s warm-up. Same simulated reverberant echo and double-talk mixes as cycle 078; audio from real models.
- Bug found and fixed in the probe: the first version held adaptation whenever the mic exceeded 4x the predicted echo, so the empty filter never started learning (at most 8% of echo-only frames gated).
- After the fix, best tail is 200 ms: echo-only gated at rho 0.6 was 59.3% of 81 (RT60 400, original mix), 45.7% of 46 (RT60 400, double-talk), 42.0% of 112 (RT60 800). Longer tails did worse (900 ms: 11.1% at RT60 400), likely because the 30 s dump is too short to converge. User-dominated frames gated: 0% everywhere with reverb; 10% of 20 with no reverb at rho 0.6.
- Against the cycle-078 raw-reference lag gate (51.9% of 81 and 58.7% of 46 at RT60 400, 100% with no reverb), the adaptive estimate is no clear win. EchoCancelIn stays unchanged. Results: `probe-results/echo_fdaf_gate_probe.json`.
- Reading: three cycles of offline variants now top out around 50–60% of reverberant echo caught by any correlation gate. The next step should change approach: during playback, compare frame energy against the predicted echo level (learned echo-return loss plus reverb tail) and only pass frames clearly above it to the VAD, then measure cancels and v2v in the real-model run_file.

## Cycle 081 — echo level gate, offline (local, not pushed)
- New offline probe `scripts/voice/probes/echo_level_gate_probe.py`: while the reference is active, a frame counts as echo unless its energy is above K times the predicted echo level. The prediction is a learned echo-return-loss ratio (causal running average on Geigel echo-only frames) times a peak-hold envelope of delayed reference energy that decays over tau. Also scored OR-ed with the cycle-075 raw correlation gate (rho 0.6). Same simulated reverberant echo and double-talk mixes as cycle 078; audio from real models.
- Echo caught is now high: 91–100% of echo-only frames at every RT60 (0/400/800 ms), and 100% when OR-ed with the correlation gate. That is the first variant to clear the roughly 50–60% ceiling of cycles 078–080.
- The cost is the user. User-dominated double-talk frames gated: 15–20% of 20 (no reverb), 34–41% of 32 (RT60 400), 20–26% of 46 (RT60 800). K from 2 to 8 barely changes either number, which hints that the peak-hold envelope over-predicts echo during double-talk (unverified).
- Not wired into EchoCancelIn yet. Results: `probe-results/echo_level_gate_probe.json`.
- Next: wire the level gate as an opt-in EchoCancelIn mode and run the real-model run_file with simulated reverberant echo. That shows whether barge-in still fires when roughly a third of user frames are muted, and what it does to cancels and v2v. Then try a tighter envelope (a short reverb-shaped decay rather than a peak hold).

## Cycle 082 — opt-in level gate wired into EchoCancelIn + real-model reverb run_file (local, not pushed)
- Wired the cycle-081 echo level gate into `server/whisper_loop/echo_cancel.py` (`EchoCancelIn(..., level_k, level_tau_ms, level_lag_ms)`) and `server/whisper_loop/loop.py` (`VS_ECHO_LEVEL_K`, `VS_ECHO_LEVEL_TAU_MS`, `VS_ECHO_LEVEL_LAG_MS`), composing via OR with `VS_ECHO_RES_RHO`, and reporting `level_k`, `level_tau_ms`, `level_gated_frames`, and `level_erl` in `echo_guard`. Unit tests `test_echo_cancel.py` +2 (6 total; 76 passed across `server/`).
- Ran real-model `run_file` (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper + llama.cpp + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_MODE=cancel`, `VS_ECHO_RES_GAIN=0`) with SIMULATED reverberant echo (`-12 dB`, `60 ms` delay, `RT60 400 ms`), 2 runs each for `g60` (`rho=0.6`), `lvl4` (`K=4, tau=200`), `lvl4+corr60`, and `lvl2` (`K=2, tau=200`). Results: `probe-results/whisper_loop_level_gate_reverb_run_file.json`.
- Measured: 0 self-barges (`replies_cancelled: 0`) and 0 phantom bot-word turns across all 8 runs (vs 5 cancels / 5052.5 ms unguarded and 3–4 cancels / 4772–4813 ms at `rho=0.85` in cycle 077).
- Cost confirmed: hard-muting with the peak-hold envelope frequently killed user barge-in during playback — 5 of 8 runs (`g60_2`, `lvl4_2`, `lvl4_corr60_1`, `lvl4_corr60_2`, `lvl2_2`) lost the second user utterance completely (`v2v_ms: null`, only `"And so my fellow Americans."` transcribed). Where user speech survived, v2v stayed under 1 s (`g60_1`: 571.4 ms; `lvl4_1`: 627.7 ms; `lvl2_1`: 892.8 ms) with garbled final transcripts (`"and it's not!"`, `"And bye!"`, `"Stop!"`). Learned `level_erl` drifted from 0.0268 to 0.1447 (true `G^2 = 0.0631`).
- Status: `VS_ECHO_LEVEL_K` stays opt-in only (off by default).
- Next: replace peak-hold with a tighter reverb-shaped energy envelope, clamp/median-smooth ERL, and test soft attenuation (`VS_ECHO_RES_GAIN=0.1`–`0.2`) vs hard mute so user barge-in reliably survives playback without reintroducing self-barges.

### Cycle 083 (2026-12-19) — Reverb-shaped level-gate envelope + clamped median ERL + soft vs hard mute
- Updated `server/whisper_loop/echo_cancel.py` (`EchoCancelIn`): replaced the 200 ms peak-hold envelope with a direct + leaky-integrator reverb energy envelope (`0.5 * r_e + 0.5 * tail`, default `level_tau_ms=60.0`) and replaced the arithmetic EMA ERL with a clamped sliding median (`deque(maxlen=21)`, `[1e-4, 0.25]`). Updated `server/whisper_loop/loop.py` default `VS_ECHO_LEVEL_TAU_MS` to `60` and added a double-talk/decay unit test in `server/whisper_loop/test_echo_cancel.py` (77 tests pass).
- Real-model `run_file` (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, SIMULATED `-12 dB` `60 ms` `RT60=400 ms` echo, 12 runs): `probe-results/whisper_loop_level_gate_reverb_soft_run_file.json`.
  - ERL stayed tightly locked at `0.0534`–`0.0809` (median `0.0682` vs true `G^2 = 0.0631`), eliminating cycle 082's `0.0268`–`0.1447` drift.
  - Soft attenuation (`VS_ECHO_RES_GAIN=0.1` / `0.2`) leaked reverberant echo past Silero VAD into phantom bot-word turns (1/2 at `0.1`, 2/2 at `0.2`, pushing `last_vad_stop` to `7.8`–`9.7 s`).
  - Hard mute (`VS_ECHO_RES_GAIN=0`) had 0/8 phantom turns and 0/8 self-barges, with 2/8 runs keeping the second user utterance (`lvl4_t60_g0_3` v2v `667.3 ms`, `lvl4_c60_t60_g0_1` v2v `748.3 ms`) and 6/8 losing it during equal-level double-talk. `VS_ECHO_LEVEL_K` remains opt-in only.

### Cycle 084 (2026-12-19) — Opt-in MDF/PBFDAF echo canceller backend + shared PlaybackRef clock + real-model reverb run_file
- Added `MdfEchoGuard` (20 ms partitioned-block frequency-domain adaptive filter, dual shadow/foreground double-talk guard, optional soft Wiener spectral post-filter) to `server/whisper_loop/echo_guard.py`.
- Wired opt-in `VS_ECHO_GUARD=mdf` and `VS_ECHO_POSTFILTER` into `server/whisper_loop/echo_cancel.py` (`EchoCancelIn`) and `server/whisper_loop/loop.py`, exposing `backend` and `postfilter` in `echo_guard` telemetry. Also fixed `run_file`'s simulated-echo harness to share `echo_proc.ref`'s playback clock when `EchoCancelIn` is active (eliminating 2–12 sample synthetic burst-to-burst resampling jitter between two separate `PlaybackRef.write` calls).
- Unit tests: +2 in `test_echo_guard.py`, +1 in `test_echo_cancel.py` (80 passed across `server/`).
- Offline speech benchmark (`probe_clip_24k.pcm`, SIMULATED `-12 dB`, `60 ms` delay, `RT60=400 ms`, equal-RMS double-talk): `MdfEchoGuard` (`taps_ms=480, postfilter=1.0`) achieved `0.25 ms/frame` (vs `3.78 ms/frame` for time-domain NLMS), `19.9 dB` pre-DT / `26.1 dB` post-DT ERLE (vs `4.8 / -0.7 dB` for NLMS), and `25.0 dB` double-talk SNR (`corr=0.998` vs `0.921` for NLMS).
- Real-model `run_file` (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, SIMULATED `-12 dB` `60 ms` `RT60=400 ms` echo, 12 runs across `postfilter=0.0/1.0/2.0/3.0`): `probe-results/whisper_loop_mdf_reverb_run_file.json`.
  - User barge-in survival jumped to **12/12 runs** (vs 2/8 for cycle 083's hard-mute level gate), with `proc_ms_max` as low as `1.04–1.12 ms` (vs `10.7–12.5 ms` for NLMS) and `fg_copies` up to `46`.
  - Cold-start gap identified: all 12 runs still leaked a phantom bot-word turn during reply #2 (`v2v_ms` `3005–6097 ms`) because reply #1 has only ~300 ms of echo-only audio before double-talk starts — too short to identify a 480 ms reverberant tail before Silero VAD's 200 ms start trigger fires on reply #2. `VS_ECHO_GUARD=mdf` remains opt-in.
  - Next: test a hybrid cold-start gate (`MdfEchoGuard` + level gate active only while MDF is still unconverged, releasing once `fg_copies` / ERLE locks in) so cold-start echo cannot trip Silero VAD while converged double-talk passes through cleanly.

### Cycle 085 (2026-12-19) — Hybrid cold-start convergence gate in EchoCancelIn + real-model reverb run_file
- Added opt-in hybrid cold-start convergence gating to `server/whisper_loop/echo_cancel.py` (`EchoCancelIn(..., level_cold_erle_db, level_cold_frames=3)`) and `server/whisper_loop/loop.py` (`VS_ECHO_LEVEL_COLD_ERLE_DB`, `VS_ECHO_LEVEL_COLD_FRAMES`), exposing `level_cold_erle_db`, `aec_converged`, and `level_unlocked_frames` in `echo_guard` telemetry. While the adaptive filter is unconverged (cold start or after a foreground reset), the reverb-shaped level gate stays armed; once the filter achieves `>= level_cold_erle_db` ERLE for `level_cold_frames` consecutive active-playback frames after a foreground copy, the level gate releases so converged double-talk passes untouched while ERL/envelope tracking stays warm.
- Unit tests: +1 in `server/whisper_loop/test_echo_cancel.py` (81 passed across `server/`); `dry_construct_all.py` exit 0 (all 4 modes ok).
- Real-model `run_file` (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, `VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_POSTFILTER=1.0`, SIMULATED `-12 dB` `60 ms` `RT60=400 ms` echo, 12 runs across 4 configs): `probe-results/whisper_loop_mdf_cold_gate_reverb_run_file.json`.
  - `cold6_k4_g0` & `cold4_k4_g0` (`level_k=4.0`, `res_gain=0.0`, `level_cold_erle_db=6.0/4.0`): **4/6 runs** achieved **sub-1-second v2v (`625.6`, `672.0`, `747.7`, `836.0 ms`)** with **0 phantom bot-word turns** (vs 0/12 sub-1s runs in cycle 084 where every run leaked a phantom turn at `3005.4–6097.3 ms`), with MDF converging and releasing up to `73` frames (`cold4_k4_g0_1`). The remaining 2/6 (`cold6_k4_g0_3`, `cold4_k4_g0_3`) and 3/3 of `cold6_k2_g0` still dropped user turn #2 because reply #1 had `fg_copies=0` in its first ~300 ms before turn #2 began, leaving hard mute (`res_gain=0.0`) armed across turn #2.
  - `cold6_k4_g10` (`level_k=4.0`, `res_gain=0.1`, `level_cold_erle_db=6.0`): **3/3 runs** kept user turn #2 (`100%` barge-in survival), with 1/3 sub-1-second (`712.4 ms`, 0 phantom turns) and 2/3 leaking shorter phantom turns (`2271.5`, `2739.6 ms`).
  - Status: `VS_ECHO_LEVEL_COLD_ERLE_DB` stays opt-in only.
  - Next: tune cold-start convergence speed (`MdfEchoGuard` initial step/window or intermediate soft-mute `res_gain=0.03–0.05` + `fg_copies`-gated release) to get both 100% barge-in survival and 0 phantom turns under `-12 dB` `RT60=400 ms` reverb.

### Cycle 086 (2026-12-19) — Fix cascading foreground resets in EchoGuard + MDF mu=1.5 + soft-mute cold-start sweep
- Fixed a foreground-reset bug in `server/whisper_loop/echo_guard.py` (`NlmsEchoGuard` and `MdfEchoGuard`): when the diverged foreground filter is zeroed (`wf[:] = 0` / `Wf[:] = 0`), `res_hist` is now synced to `mic_hist` (matching the copy path's `res_hist[:] = bg_hist`), eliminating 10-frame cascading reset storms (offline speech benchmark: `fg_resets` dropped from `22` to `2`). Raised `MdfEchoGuard` default `mu` from `1.0` to `1.5` (offline speech benchmark on `-12 dB`, `60 ms`, `RT60=400 ms`: pre-DT ERLE `2.8 -> 5.2 dB`, DT SNR `9.1 -> 10.8 dB`, post-DT ERLE `6.2 -> 18.0 dB`; white noise post-DT ERLE `26.3 -> 30.4 dB`, 0 resets).
- Unit tests: +1 in `server/whisper_loop/test_echo_guard.py` (`test_mdf_fg_reset_syncs_res_hist`; `82 passed` across `server/`); `dry_construct_all.py` exit 0 (all 4 modes ok).
- Real-model `run_file` (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, `VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_POSTFILTER=1.0`, `VS_ECHO_LEVEL_K=4.0`, `VS_ECHO_LEVEL_COLD_ERLE_DB=6.0`, SIMULATED `-12 dB` `60 ms` `RT60=400 ms` echo, 12 runs across `VS_ECHO_RES_GAIN=0.0/0.03/0.04/0.05`): `probe-results/whisper_loop_mdf_soft_cold_reverb_run_file.json`.
  - `fg_resets` dropped from `10–16` (cycle 085) to `0–3` across all converged runs (up to `59` copies / `0` resets / `122` unlocked frames in `cold6_k4_g04_1`, `v2v_ms=370.8`), with `0` self-barges across all 12 runs.
  - `cold6_k4_g05` (`res_gain=0.05`): **3/3 runs (100% barge-in survival)**, with **2/3 sub-1-second (`378.4`, `590.6 ms`)** and 0 phantom turns (vs cycle 085's `res_gain=0.1` at 1/3 sub-1s and 2/3 phantom turns); 1/3 (`cold6_k4_g05_3`) leaked 1 phantom turn (`2988.2 ms`) after `aec_converged=true`.
  - `cold6_k4_g04` (`res_gain=0.04`): **2/3 runs sub-1-second (`370.8`, `715.9 ms`)** with 0 phantom turns, 1/3 dropped turn #2 (`fg_copies=0`).
  - `cold6_k4_g03` (`0.03`) and `cold6_k4_g0` (`0.0`): 1/3 runs each sub-1-second (`369.9`, `734.0 ms`, 0 phantom turns), 2/3 dropped turn #2 while `fg_copies=0`.
  - Status: `VS_ECHO_GUARD=mdf` and `VS_ECHO_LEVEL_COLD_ERLE_DB` remain opt-in only.
  - Next: test higher `VS_ECHO_LEVEL_COLD_ERLE_DB` (`8.0–10.0 dB`) and/or `VS_ECHO_POSTFILTER=1.5–2.0` with `VS_ECHO_RES_GAIN=0.05` on the same benchmark to eliminate the 1/3 post-unlock phantom turn while keeping 100% barge-in survival.

### Cycle 087 (2026-12-19) — Cold ERLE threshold & postfilter sweep with soft-mute res_gain=0.05 (real-model reverb run_file)
- Real-model `run_file` (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, `VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_LEVEL_K=4.0`, `VS_ECHO_LEVEL_COLD_FRAMES=3`, `VS_ECHO_RES_GAIN=0.05`, `fallbacks: {}`, SIMULATED `-12 dB` `60 ms` `RT60=400 ms` echo, 12 runs across 4 configs): `probe-results/whisper_loop_mdf_cold_erle_pf_reverb_run_file.json`.
  - `cold10_pf10_g05` (`VS_ECHO_LEVEL_COLD_ERLE_DB=10.0`, `VS_ECHO_POSTFILTER=1.0`): **3/3 runs (100% barge-in survival)**, **3/3 sub-1-second v2v (`396.3`, `385.3`, `647.3 ms`)**, **0 phantom turns**, **0 self-barges** (`cold10_pf10_g05_2` converged with `fg_copies=31`, `level_unlocked_frames=2`, `v2v=385.3 ms`).
  - `cold8_pf15_g05` (`VS_ECHO_LEVEL_COLD_ERLE_DB=8.0`, `VS_ECHO_POSTFILTER=1.5`): **3/3 runs (100% barge-in survival)**, **3/3 sub-1-second v2v (`405.9`, `671.2`, `405.9 ms`)**, **0 phantom turns**, **0 self-barges**.
  - `cold8_pf10_g05` (`8.0 dB`, `postfilter=1.0`): **3/3 barge-in survival**, **2/3 sub-1-second (`401.3`, `646.2 ms`)**, 1/3 (`cold8_pf10_g05_1`) leaked 1 phantom turn (`3476.5 ms`) after `aec_converged=true` (`level_unlocked_frames=56`).
  - `cold8_pf20_g05` (`8.0 dB`, `postfilter=2.0`): **3/3 barge-in survival**, 1/3 sub-1-second (`334.4 ms`), 2/3 leaked phantom turns (`5322.5`, `3385.8 ms`, including 1 with `aec_converged=false`).
  - Status: `VS_ECHO_GUARD=mdf` and `VS_ECHO_LEVEL_COLD_ERLE_DB` remain opt-in only.
  - Next: run a deeper stress sweep on the winning `cold10_pf10_g05` / `cold8_pf15_g05` settings across harsher simulated acoustic conditions (`-6 dB` louder echo, `RT60=800 ms` longer reverb, and/or `bargein_after_s` mid-reply barge-in) to verify stability before considering any default promotion.

### Cycle 088 (2026-12-19) — FFT-accelerated sim_echo reverb + harsher reverberant stress sweep (real-model run_file)
- Fixed a real-time pacing stall in `server/whisper_loop/loop.py` (`run_file` simulated reverb path): direct `np.convolve(_h, sim_ir, mode="valid")` on `RT60=800 ms` (`12,800` taps) exceeded the 20 ms frame budget, stalling paced `feed()` by `18.2–50.5 s` (`feed_max_late_ms`) and causing `sim_ref.read()` to miss `PlaybackRef`'s window (`frames_with_echo=0`). Added `_convolve_valid_fft` with precomputed `rfft` and a zero-input fast path; `feed_max_late_ms` dropped to `0.0 ms` across all 12 runs with `120–272` echo frames on `RT60=800 ms`.
- Unit tests: +1 in `server/whisper_loop/test_run_file.py` (`test_convolve_valid_fft_matches_direct_800ms`; `83 passed` across `server/`); `dry_construct_all.py` exit 0 (all 4 modes ok).
- Real-model `run_file` stress sweep (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, `VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_LEVEL_K=4.0`, `VS_ECHO_LEVEL_COLD_FRAMES=3`, `VS_ECHO_RES_GAIN=0.05`, `fallbacks: {}`, 12 runs comparing cycle 087 winners `cold10_pf10_g05` and `cold8_pf15_g05` across 3 SIMULATED harsher conditions): `probe-results/whisper_loop_mdf_stress_reverb_run_file.json`.
  - `reverb_800ms` (`-12 dB`, `60 ms`, `RT60=800 ms`): `cold8_pf15_g05` achieved **2/2 sub-1-second v2v (`817.5`, `808.3 ms`)**, **0 phantom turns** (1/2 converged with `fg_copies=22`, `level_unlocked_frames=28`); `cold10_pf10_g05` got **1/2 sub-1-second (`944.7 ms`)** and 1/2 dropped turn #2 (`ok=False`, `turns=1`).
  - `louder_m6db` (`-6 dB`, `60 ms`, `RT60=400 ms`): `cold10_pf10_g05` got **1/2 sub-1-second (`395.3 ms`, 0 phantom turns)** and 1/2 leaked 1 phantom turn (`1867.8 ms`); `cold8_pf15_g05` got **0/2 sub-1-second (`3224.9`, `2941.5 ms`)**, both unlocking (`44`, `20` frames) and leaking phantom turns (`turns=3, 4`).
  - `bargein_150ms` (`-12 dB`, `60 ms`, `RT60=400 ms`, `--bargein-after 0.15`): bus barge-in stopped TTS in **`0.6–1.6 ms`** on 4/4 runs (`speaking_at_bargein=True`, `bus_interrupts=1`); `cold8_pf15_g05` had **2/2 clean 2-turn transcripts** and **0 phantom turns** (`v2v=1045.6`, `1203.2 ms`); `cold10_pf10_g05` had 1/2 clean (`1008.3 ms`) and 1/2 leaked phantom turns (`turns=5`, `ok=False`).
  - Status: `VS_ECHO_GUARD=mdf` and `VS_ECHO_LEVEL_COLD_ERLE_DB` remain opt-in only.
  - Next: tighten `-6 dB` louder-echo rejection (e.g., adaptive/higher `level_cold_erle_db` or postfilter/ERL-scaled `res_gain` when `level_erl > 0.15`) so loud coupling doesn't leak phantom turns while keeping `RT60=800 ms` and `-12 dB` barge-in survival intact.

## Cycle 089 (opt-in ERL-aware cold-start total-attenuation gate + ERL-scaled soft-mute)
- `server/whisper_loop/echo_cancel.py`, `server/whisper_loop/loop.py`: added opt-in `level_cold_total_db` (`VS_ECHO_LEVEL_COLD_TOTAL_DB`), `res_gain_erl_ref` (`VS_ECHO_RES_GAIN_ERL_REF`), `level_erl_cap` (`VS_ECHO_LEVEL_ERL_CAP`, default `0.25`), and `level_erl_peak_ratio` (`VS_ECHO_LEVEL_ERL_PEAK_RATIO`, default `0.5`). Requiring `residual_ratio * level_erl <= 10**(-total_db/10)` prevents premature cold-start unlock under loud coupling (`-6 dB`, where 8 dB ERLE still leaves `-14 dB` residual), and ERL-scaled soft-mute lowers gated residual proportionally when `level_erl > res_gain_erl_ref`.
- `server/whisper_loop/test_echo_cancel.py`: +2 unit tests (`test_level_cold_total_db_holds_gate_on_loud_coupling`, `test_res_gain_erl_ref_scales_down_on_loud_coupling`); server suite **85 passed**.
- SIMULATED reverberant `run_file` verification on real local CPU models (`probe-results/whisper_loop_mdf_loud_erl_run_file.json`, 9 runs, `cold8_pf15_g05` + `VS_ECHO_LEVEL_COLD_TOTAL_DB=20.0`, `VS_ECHO_RES_GAIN_ERL_REF=0.063`, `VS_ECHO_LEVEL_ERL_CAP=0.5`, `VS_ECHO_LEVEL_ERL_PEAK_RATIO=0.75`, `fallbacks: {}`, `feed_max_late_ms=0.0`):
  - `louder_m6db` (`-6 dB`, `60 ms`, `RT60=400 ms`, 3 runs): **0/3 phantom turns** (vs 2/2 phantom-turn leaks on cycle 088 `cold8_pf15_g05`; `unlocked=0`, `erl=0.1684–0.2080`), **but 3/3 dropped turn #2** (`turns=1`, `ok=False`): at `level_k=4.0` and `erl≈0.20`, `4.0 * erl = 0.80 * env` gates the user's overlapping turn #2 and `res_gain_erl_ref` attenuates it to `~0.015` (`-36 dB`).
  - `bargein_150ms` (`-12 dB`, `60 ms`, `RT60=400 ms`, `--bargein-after 0.15`, 2 runs): **2/2 sub-1-second v2v (`510.9`, `514.8 ms`)**, bus TTS stop **`1.4 / 0.7 ms`**, 0 phantom replies (`reply_audio_starts=2`).
  - `reverb_800ms` (`-12 dB`, `RT60=800 ms`, 2 runs): 1/2 sub-1-second (`399.2 ms`, 0 phantom turns, `unlocked=33`), 1/2 dropped turn #2 (`turns=1`, `erl=0.0863`).
  - `reverb_400ms` (`-12 dB`, `RT60=400 ms`, 2 runs): 1/2 sub-1-second (`819.0 ms`, 0 phantom turns, `unlocked=51`), 1/2 dropped turn #2 (`turns=1`, `erl=0.0692`).
- Implication: keep all new knobs opt-in. Next: sweep lower `VS_ECHO_LEVEL_K` (`2.0–2.5`) and test `VS_ECHO_LEVEL_COLD_TOTAL_DB=20.0` without `VS_ECHO_RES_GAIN_ERL_REF` so user turn #2 breaks through loud `-6 dB` coupling without phantom-turn leaks.

## Cycle 090 (lower VS_ECHO_LEVEL_K=2.0/2.5 sweep without VS_ECHO_RES_GAIN_ERL_REF on loud/reverb/barge-in run_file)
- Real-model `run_file` sweep (`probe-results/whisper_loop_mdf_levelk_loud_run_file.json`, 12 runs, `fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, `VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_LEVEL_COLD_ERLE_DB=8.0`, `VS_ECHO_LEVEL_COLD_FRAMES=3`, `VS_ECHO_POSTFILTER=1.5`, `VS_ECHO_RES_GAIN=0.05`, `VS_ECHO_LEVEL_COLD_TOTAL_DB=20.0`, `VS_ECHO_LEVEL_ERL_CAP=0.5`, `VS_ECHO_LEVEL_ERL_PEAK_RATIO=0.75`, no `VS_ECHO_RES_GAIN_ERL_REF`, `fallbacks: {}`, `feed_max_late_ms=0.0`) testing `k20_noref` (`VS_ECHO_LEVEL_K=2.0`) and `k25_noref` (`VS_ECHO_LEVEL_K=2.5`) across 3 SIMULATED reverberant scenarios:
  - `reverb_800ms` (`-12 dB`, `60 ms`, `RT60=800 ms`): `k20_noref` achieved **2/2 sub-1-second v2v (`403.0`, `866.5 ms`)**, **0/2 phantom turns** (`turns=2`, `unlocked=31/0`, `erl=0.0734/0.0650`), improving over cycle 089's 1/2 dropped turn #2; `k25_noref` got 1/2 sub-1-second (`437.9 ms`, 0 phantom turns) and 1/2 phantom-turn leak (`2931.3 ms`, `turns=3`).
  - `louder_m6db` (`-6 dB`, `60 ms`, `RT60=400 ms`): `k20_noref` kept **0/2 phantom turns** (`unlocked=0`, `fg_copies=0`, `erl=0.1456–0.2199`) but still **2/2 dropped turn #2** (`turns=1`, `ok=False`, VAD fired on rep 1 at `3481–4008 ms` with empty STT); `k25_noref` leaked **2/2 phantom turns** (`turns=4/3`, `v2v=5248.2 / 2878.0 ms`, `fg_copies=1`, `unlocked=0`).
  - `bargein_150ms` (`-12 dB`, `60 ms`, `RT60=400 ms`, `--bargein-after 0.15`): bus TTS stop stayed sub-millisecond (**`0.6–0.9 ms`** across 4/4 runs), **but lowering `level_k` to `2.0–2.5` regressed phantom turns to 3/4** (`k20_noref_2`: `turns=4`, `k25_noref_1`: `turns=3`, `k25_noref_2`: `turns=4`, `ok=False`; only `k20_noref_1` stayed clean at `turns=2`, `v2v=1137.0 ms`), vs cycle 089's `level_k=4.0` which achieved 2/2 sub-1-second (`510.9 / 514.8 ms`) and 0/2 phantom turns.
- Diagnostic finding: `VS_ECHO_LEVEL_K=4.0` is needed to absorb the ~3–4x reverberant echo crest factor while MDF is cold (`aec_converged=false`); dropping `level_k` to `2.0–2.5` lets reverberant echo peaks slip past the gate during mid-reply barge-in. Meanwhile on `louder_m6db` (`-6 dB`), MDF stayed cold (`fg_copies=0–1`).
- Implication: keep `VS_ECHO_LEVEL_K=4.0` as the cold-gate baseline and all echo-guard knobs opt-in. Next: test `VS_ECHO_LEVEL_K=4.0` + `VS_ECHO_LEVEL_COLD_TOTAL_DB=20.0` **without** `VS_ECHO_RES_GAIN_ERL_REF` (isolating whether `res_gain=0.05` alone preserves turn #2 on `-6 dB` / `RT60=800 ms`), and inspect why `MdfEchoGuard` had `fg_copies=0–1` on `-6 dB` loud coupling.

### Cycle 091 (2026-12-19) — MdfEchoGuard silent-ref onset guard & cold-start shadow-divergence reset + loud/reverb/barge-in verification
- Root-cause diagnosis of cycle 089/090's `fg_copies=0` on `louder_m6db` (`-6 dB`): tracing `MdfEchoGuard` frame-by-frame during real-model `run_file` showed Piper TTS emits 2–3 leading near-zero frames (`ref_rms = 1.9–3.1`) while the mic carries ~280 RMS room noise, causing `|W|` to blow up to `22.8–53.9` and `bg/m` to explode to `486x` when speech starts during the 60 ms echo delay. Because `Wf == 0` (`efg == em`), the shadow-divergence guard (`efg < 0.8 * em`) never triggered, leaving `W` diverged for the entire first reply (`fg_copies = 0`).
- Updated `server/whisper_loop/echo_guard.py` (`MdfEchoGuard`):
  - Gate `_process_block` weight updates on active reference energy (`float(x @ x) >= self.ref_floor_e`, where `ref_floor_e = B * floor_rms**2`) so leading near-zero TTS onset frames do not corrupt `W`.
  - Allow cold-start shadow-filter divergence recovery when `ebg > 2.0 * max(efg, em)` (even while `Wf == 0`), resetting `W[:] = Wf` and syncing `bg_hist[:] = res_hist`.
- Added unit test `test_mdf_skips_silent_ref_onset_and_recovers_cold_shadow_divergence` in `server/whisper_loop/test_echo_guard.py` (86 passed across `server/`).
- Real-model `run_file` (`fixtures/audio/probe_clip_24k.pcm`, faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper + Silero VAD, `VS_VAD_TRAIL_S=4.0`, `VS_TURN_GRACE_MS=400`, `VS_TURN_MODE=cancel`, `VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_LEVEL_K=4.0`, `VS_ECHO_LEVEL_COLD_ERLE_DB=8.0`, `VS_ECHO_LEVEL_COLD_FRAMES=3`, `VS_ECHO_POSTFILTER=1.5`, `VS_ECHO_RES_GAIN=0.05`, `VS_ECHO_LEVEL_COLD_TOTAL_DB=20.0`, `VS_ECHO_LEVEL_ERL_CAP=0.5`, `VS_ECHO_LEVEL_ERL_PEAK_RATIO=0.75`, no `VS_ECHO_RES_GAIN_ERL_REF`, `fallbacks: {}`, `feed_max_late_ms=0.0`, 9 runs): `probe-results/whisper_loop_mdf_onset_guard_run_file.json`.
  - `fg_copies` was `>= 2` on 9/9 runs (eliminating `fg_copies=0` completely; up to `58–66` on converged runs).
  - `louder_m6db` (SIMULATED `-6 dB`, `60 ms`, `RT60=400 ms`): **2/3 `ok=True`** (up from 0/3 in cycle 089), including the **first sub-1-second clean run on `-6 dB` loud coupling** (`rep 2`: `v2v=397.1 ms`, `turns=2`, 0 phantom turns, `fg_copies=61`, `aec_converged=True`, `level_unlocked_frames=84`, `level_erl=0.2812`); `rep 1` got `v2v=1785.7 ms` with 1 phantom turn (`turns=3`, `fg_copies=58`, `aec_converged=True`); `rep 3` dropped turn #2 while cold (`turns=1`, `fg_copies=4`).
  - `reverb_800ms` (SIMULATED `-12 dB`, `60 ms`, `RT60=800 ms`): **2/2 sub-1-second v2v (`385.0 / 429.9 ms`)**, **0/2 phantom turns** (`turns=2`), **2/2 `aec_converged=True`** (`fg_copies=52 / 66`, `level_unlocked_frames=82 / 102`, `level_erl=0.0680 / 0.0622`).
  - `bargein_150ms` (SIMULATED `-12 dB`, `60 ms`, `RT60=400 ms`, `--bargein-after 0.15`): **2/2 sub-1-second v2v (`959.4 / 921.9 ms`)**, **0/2 phantom turns** (`turns=2`, clean `"ASK NOT!"` / `"Ask not!"`), sub-ms bus TTS stop (`0.6 / 0.6 ms`).
  - `reverb_400ms` (SIMULATED `-12 dB`, `60 ms`, `RT60=400 ms`): 0/2 phantom turns, but 2/2 dropped turn #2 (`turns=1`, `fg_copies=2 / 3`, `fg_resets=1`, `aec_converged=False`) while the cold gate (`level_k=4.0`, `res_gain=0.05`) still attenuated equal-level double-talk before MDF unlocked.
- Next: investigate why `reverb_400ms` (and `louder_m6db` rep 3) hit `fg_resets=1` during reply #1 double-talk before unlocking (check whether a slightly higher `copy_ratio` or double-talk-safe `MdfEchoGuard` reset threshold / `VS_ECHO_LEVEL_COLD_ERLE_DB=6.0` unlocks reliably on `reverb_400ms` without reintroducing phantom turns).
### Cycle 092 (2026-12-19) — Double-talk ERL poisoning guard & MdfEchoGuard silent-tail reset guard + loud/reverb/barge-in verification
- Root-cause diagnosis of cycle 091's `reverb_400ms` (0/2) and `louder_m6db` rep 3 turn-#2 drops + `fg_resets=1`: frame-by-frame tracing on real-model `run_file` revealed two distinct defects:
  1. **Double-talk ERL poisoning in `EchoCancelIn._level_echo_dominated`**: with `level_erl_peak_ratio=0.75`, overlapping user speech (`m_rms ≈ 7000–10000`) still satisfied `max(|mic|) < 0.75 * max(|r_win|)` and appended `ratio = 0.50` (`level_erl_cap`) into `_erl_hist` even on frames the level gate already classified as user speech. Within 6–8 frames, `_level_erl` jumped from `0.10` to `0.50` (on `-12 dB`) and from `0.26` to `0.50` (on `-6 dB`), causing `m_e < 4.0 * 0.50 * env` to soft-mute the user's own speech by `-26 dB`.
  2. **Spurious silent-tail foreground reset in `MdfEchoGuard.process`**: after playback ended (`r_rms ≈ 2.7–3.1`), residual late reverb/noise (`m_rms ≈ 98–107`) tripped `efg > 1.1 * em` and wiped the converged foreground filter `Wf[:] = 0.0` (`fg_resets=1`).
- Fixes:
  - `server/whisper_loop/echo_cancel.py`: reject `_erl_hist` updates when `self._level_erl is not None and m_e >= min(self.level_k, 2.0) * self._level_erl * self._level_env` so double-talk cannot pull the learned ERL upward.
  - `server/whisper_loop/echo_guard.py`: gate `MdfEchoGuard` foreground resets (`efg > 1.1 * em`) on active reference energy (`float(ref @ ref) >= self.ref_floor_e`) so silent playback tails preserve the converged `Wf`.
  - Added unit tests `test_level_gate_double_talk_does_not_poison_erl` (`test_echo_cancel.py`) and `test_mdf_skips_fg_reset_on_silent_ref_tail` (`test_echo_guard.py`); server suite **88 passed**.
- Real-model `run_file` verification (`probe-results/whisper_loop_erl_dt_guard_run_file.json`, 9 runs, same `base_env` and 4 SIMULATED reverberant scenarios as cycle 091, `fallbacks: {}`, `feed_max_late_ms=0.0`):
  - **0/9 phantom turns** across all 9 runs (down from 1 phantom turn on `louder_m6db` rep 1 in cycle 091); **7/9 `ok=True`** (up from 6/9).
  - `reverb_400ms` (SIMULATED `-12 dB`, `60 ms`, `RT60=400 ms`): **2/2 sub-1-second v2v (`383.8 / 417.7 ms`)**, **0/2 phantom turns** (`turns=2`), **2/2 `aec_converged=True`** (`fg_copies=59 / 50`, `level_unlocked_frames=46 / 46`, `level_erl=0.0407 / 0.0639`) — up from **0/2** in cycle 091.
  - `reverb_800ms` (SIMULATED `-12 dB`, `60 ms`, `RT60=800 ms`): **2/2 sub-1-second v2v (`470.0 / 448.9 ms`)**, **0/2 phantom turns** (`turns=2`, `fg_copies=57 / 66`, `level_unlocked_frames=44 / 68`, `level_erl=0.0667 / 0.0682`).
  - `bargein_150ms` (SIMULATED `-12 dB`, `60 ms`, `RT60=400 ms`, `--bargein-after 0.15`): **2/2 `ok=True`** (`781.3 / 1097.5 ms`), **0/2 phantom turns** (`turns=2`), sub-ms bus TTS stop (`0.6 / 0.8 ms`, `bus_interrupts=1`).
  - `louder_m6db` (SIMULATED `-6 dB`, `60 ms`, `RT60=400 ms`): `rep 1` achieved **sub-1-second v2v (`595.2 ms`)** with **0 phantom turns** (`turns=2`, `fg_copies=34`, `level_erl=0.1888`); `rep 2 & 3` eliminated silent-tail resets (`fg_resets=0`) and ERL poisoning (`level_erl=0.2181 / 0.2826`), but still dropped turn #2 while cold (`turns=1`) because at `level_k=4.0` and `erl≈0.28`, `4.0 * 0.28 = 1.12 * env` still gates equal-level double-talk until MDF unlocks.
- Next: test an opt-in ERL-adaptive cold gate ceiling (e.g. capping effective `level_k * erl` at `<= 0.75` during cold start or lowering `VS_ECHO_LEVEL_COLD_ERLE_DB=6.0` for faster unlock) so `louder_m6db` reaches 3/3 clean sub-1s turn-#2 survival without reintroducing phantom turns.

### Cycle 093 (2026-12-19) — Opt-in ERL-adaptive cold-gate ceiling (`VS_ECHO_LEVEL_MAX_RATIO`) + loud/reverb/barge-in verification
- Motivation: in cycle 092, `louder_m6db` (`-6 dB`, `RT60=400 ms`) eliminated ERL poisoning and silent-tail resets, but still dropped turn #2 on 2/3 reps while cold because `level_k=4.0 * erl≈0.28 = 1.12 * env` soft-muted equal-level double-talk until MDF unlocked.
- Changes (all opt-in, default `None` = unchanged):
  - `server/whisper_loop/echo_cancel.py`: added `level_max_ratio: float | None = None` to `EchoCancelIn`; when set, caps effective cold-gate ratio at `min(self.level_k * self._level_erl, self.level_max_ratio)` so loud `-6 dB` coupling (`erl≈0.25`) cannot push the cold-gate threshold above speaker reference energy while `-12 dB` coupling (`4.0 * 0.063 = 0.25`) stays untouched.
  - `server/whisper_loop/loop.py`: wired `VS_ECHO_LEVEL_MAX_RATIO` into `EchoCancelIn(..., level_max_ratio=...)`.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_level_gate_max_ratio_caps_loud_coupling_threshold`; server suite **89 passed**.
- Real-model `run_file` verification (`probe-results/whisper_loop_level_max_ratio_run_file.json`, 12 runs, `fixtures/audio/probe_clip_24k.pcm`, same cycle 092 `base_env`, `fallbacks: {}`, `feed_max_late_ms=0.0`, SIMULATED reverberant echo):
  - **0/12 phantom turns** across all 12 runs; **11/12 `ok=True`** (10/12 sub-1-second v2v).
  - `louder_m6db` (`-6 dB`, `60 ms`, `RT60=400 ms`) with `VS_ECHO_LEVEL_MAX_RATIO=0.75`: **3/3 sub-1-second v2v (`477.3 / 688.3 / 342.5 ms`)**, **0/3 phantom turns** (`turns=2`, `fg_copies=51 / 7 / 55`, `level_erl=0.2506 / 0.1544 / 0.2501`) — up from 1/3 in cycle 092 and 0/3 in cycle 089.
  - `louder_m6db` with `VS_ECHO_LEVEL_MAX_RATIO=0.65`: **2/3 sub-1-second v2v (`738.5 / 471.6 ms`)**, **0/3 phantom turns** (`rep 2` dropped turn #2 with `turns=1`, `fg_copies=5`).
  - `reverb_400ms` (`-12 dB`, `RT60=400 ms`, `max_ratio=0.65`): **2/2 sub-1-second v2v (`369.9 / 429.3 ms`)**, **0/2 phantom turns** (`turns=2`, `fg_copies=62 / 61`, `level_unlocked_frames=114 / 81`, `level_erl=0.0515 / 0.0700`).
  - `reverb_800ms` (`-12 dB`, `RT60=800 ms`, `max_ratio=0.65`): **2/2 sub-1-second v2v (`432.7 / 367.2 ms`)**, **0/2 phantom turns** (`turns=2`, `fg_copies=57 / 56`, `level_unlocked_frames=54 / 51`, `level_erl=0.0529 / 0.0748`).
  - `bargein_150ms` (`-12 dB`, `RT60=400 ms`, `--bargein-after 0.15`, `max_ratio=0.65`): **2/2 `ok=True`** (`930.8 / 1561.7 ms`), **0/2 phantom turns** (`turns=2`), sub-ms bus TTS stop (`0.6 / 0.6 ms`, `bus_interrupts=1`).
- Next: verify `VS_ECHO_LEVEL_MAX_RATIO=0.75` on `bargein_150ms` and harsher `-6 dB` + `bargein_150ms` (loud-coupling mid-reply barge-in), and inspect why `fg_resets` rose to `1–4` during double-talk on loud coupling (whether gating MDF foreground resets during detected double-talk keeps `aec_converged=True` across turns).

### Cycle 094 (2026-12-19) — Opt-in MDF double-talk foreground-reset guard & hysteresis (`VS_ECHO_FG_RESET_DT_GUARD`, `VS_ECHO_FG_RESET_RATIO`, `VS_ECHO_FG_RESET_FRAMES`) + loud/barge-in verification
- Diagnosis: instrumenting `MdfEchoGuard.process` on cycle 093's `VS_ECHO_LEVEL_MAX_RATIO=0.75` runs showed that `fg_resets=1..4` fired during double-talk on single 20 ms frames where `efg` barely crossed `1.1 * em` (`pre_efg_over_em ≈ 0.78–1.08`) while `mic_e / ref_e` was 2–30x above learned ERL. Without the guard, harsh `bargein_150ms` at `-6 dB` failed with 2 phantom turns (`turns=4`, `resets=3`, `conv=False`).
- Changes (all opt-in, defaults unchanged):
  - `server/whisper_loop/echo_guard.py`: added `fg_reset_ratio: float = 1.1`, `fg_reset_frames: int = 1`, consecutive-frame streak `_fg_reset_streak`, and `allow_fg_reset: bool = True` to `MdfEchoGuard.process`.
  - `server/whisper_loop/echo_cancel.py`: added opt-in `fg_reset_dt_guard: bool = False`, `fg_reset_ratio: float = 1.1`, `fg_reset_frames: int = 1`, and `fg_reset_dt_blocked` counter; when `fg_reset_dt_guard=True` and `m_e >= min(level_k or 2.0, 2.0) * level_erl * level_env`, passes `allow_fg_reset=False` to `MdfEchoGuard.process`.
  - `server/whisper_loop/loop.py`: wired `VS_ECHO_FG_RESET_DT_GUARD`, `VS_ECHO_FG_RESET_RATIO`, `VS_ECHO_FG_RESET_FRAMES` and reported `fg_reset_dt_blocked` in the `echo_guard` summary.
  - Added unit tests `test_mdf_fg_reset_hysteresis_and_allow_flag` (`test_echo_guard.py`) and `test_fg_reset_dt_guard_blocks_doubletalk_reset` (`test_echo_cancel.py`); server suite **91 passed**.
- Real-model `run_file` verification (`probe-results/whisper_loop_fg_reset_dt_guard_run_file.json`, 13 runs, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, `VS_ECHO_LEVEL_MAX_RATIO=0.75`, `VS_ECHO_FG_RESET_DT_GUARD=1`, `VS_ECHO_FG_RESET_RATIO=1.5`, `VS_ECHO_FG_RESET_FRAMES=3`, `fallbacks: {}`, `feed_max_late_ms=0.0`):
  - `reverb_400ms` (`-12 dB`, `RT60=400 ms`): **2/2 sub-1-second v2v (`381.9 / 404.2 ms`)**, **0/2 phantom turns**, **0/2 `fg_resets`**, **2/2 `aec_converged=True`** (`fg_copies=75 / 62`, `level_unlocked_frames=133 / 134`, `dt_blk=80 / 70`).
  - `bargein_150ms_m12db` (`-12 dB`, `RT60=400 ms`, `--bargein-after 0.15`): **3/3 sub-1-second v2v (`654.9 / 500.9 / 456.0 ms`)**, **0/3 phantom turns** (rep 3 split real user utterance into `"Bye ask!"` + `"Not!"`), sub-2 ms bus TTS stop (`1.7 / 0.6 / 0.6 ms`, `bus_interrupts=1`) — improved from `930.8 / 1561.7 ms` in cycle 093.
  - `bargein_150ms_m6db` (`-6 dB`, `RT60=400 ms`, `--bargein-after 0.15`): **2/3 sub-1-second v2v (`765.1 / 453.6 ms`)** with **0 phantom turns** (`turns=2`, `tts_stop=0.9 / 0.8 ms`); rep 3 had 1 phantom echo turn (`"What would you like to know?"`, `v2v=2862.7 ms`, `resets=2`, `erl=0.3049`).
  - Honest trade-off found on `louder_m6db` (`1/3 ok`, `630.2 ms`; reps 2–3 dropped turn #2 with `turns=1`, `resets=0`) and `reverb_800ms` (`0/2 ok`, `turns=1`, `resets=1 / 0`): keeping `Wf` alive across double-talk exposed `postfilter=1.5` (`gain = clip(1 - 1.5 * y_pow_fg / ef_pow, 0.01, 1.0)`) over-attenuating `"Ask not"` when `y_pow_fg` is non-zero during loud or poorly-converged echo (previously, spurious `fg_resets` had accidentally zeroed `Wf` and turned off the postfilter).
- Next: add an opt-in double-talk postfilter bypass/scaling (`VS_ECHO_POSTFILTER_DT_SCALE`, e.g. lowering or zeroing `postfilter` during detected double-talk) so `Wf` stays preserved (`resets=0`, `conv=True`) without `postfilter=1.5` crushing turn #2 on `louder_m6db` and `reverb_800ms`.

### Cycle 095 (2026-12-19) — Opt-in double-talk postfilter scaling (`VS_ECHO_POSTFILTER_DT_SCALE`) + 13-run real-model verification & cold-gate root-cause finding
- Changes (all opt-in, default `None` = unchanged):
  - `server/whisper_loop/echo_guard.py`: added `postfilter_scale: float = 1.0` to `MdfEchoGuard._process_block` and `MdfEchoGuard.process`; scales `eff_pf = self.postfilter * postfilter_scale` while still updating `self.e_prev = ef.copy()` when `eff_pf == 0.0` so entering/exiting double-talk has zero overlap-save discontinuity.
  - `server/whisper_loop/echo_cancel.py`: added opt-in `postfilter_dt_scale: float | None = None` and `postfilter_dt_scaled` counter on `EchoCancelIn`; shares the `dt_active` double-talk check (`m_e >= min(level_k or 2.0, 2.0) * level_erl * level_env`) with `fg_reset_dt_guard` and passes `postfilter_scale` to `MdfEchoGuard.process`.
  - `server/whisper_loop/loop.py`: wired `VS_ECHO_POSTFILTER_DT_SCALE` and reported `postfilter_dt_scale` and `postfilter_dt_scaled` in the `echo_guard` summary.
  - Added unit tests `test_mdf_postfilter_scale_bypasses_and_preserves_ef` (`test_echo_guard.py`) and `test_postfilter_dt_scale_preserves_doubletalk_speech` (`test_echo_cancel.py`); server suite **93 passed**.
- Real-model `run_file` verification (`probe-results/whisper_loop_postfilter_dt_scale_run_file.json`, 13 runs, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, same cycle 094 `base_env` + `VS_ECHO_POSTFILTER_DT_SCALE=0.0`, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=193.0`):
  - `reverb_800ms` (`-12 dB`, `RT60=800 ms`): **1/2 sub-1-second v2v** (`rep 1`: `448.6 ms`, `turns=2`, `resets=0`, `copies=62`, `conv=True`, `unlk=131`, `pf_dt=76`, `"And stop!"` — up from `0/2` in cycle 094); `rep 2` dropped turn #2 (`turns=1`, `copies=2`, `conv=False`, `gated=44`, `unlk=0`).
  - `louder_m6db` (`-6 dB`, `RT60=400 ms`): **1/3 sub-1-second v2v** (`rep 3`: `479.3 ms`, `turns=2`, `copies=53`, `conv=True`, `unlk=58`); `reps 1–2` dropped turn #2 (`turns=1`, `copies=3 / 4`, `conv=False`, `gated=38 / 43`, `unlk=0`).
  - `reverb_400ms` (`-12 dB`, `RT60=400 ms`): **1/2 sub-1-second v2v** (`rep 2`: `388.6 ms`, `turns=2`, `copies=52`); `rep 1` dropped turn #2 (`turns=1`, `copies=2`, `conv=False`, `gated=55`, `unlk=0`).
  - `bargein_150ms_m12db` (`-12 dB`, `RT60=400 ms`, `--bargein-after 0.15`): **3/3 sub-1-second v2v (`883.2 / 994.4 / 529.0 ms`)**, **0/3 phantom turns**, sub-2 ms bus TTS stop (`0.8 / 1.1 / 0.6 ms`, `bus_interrupts=1`).
  - Honest regression & root-cause finding:
    1. `bargein_150ms_m6db` (`-6 dB`, `RT60=400 ms`, `--bargein-after 0.15`): **0/3 ok** (all 3 reps looped to `turns=4` with phantom echo turns at `7959–9684 ms`, `bus_interrupts=1`, `tts_stop=0.6 ms`). Full postfilter bypass (`0.0`) on `dt_active` is too aggressive for `-6 dB` echo peaks, so `VS_ECHO_POSTFILTER_DT_SCALE` remains opt-in/off by default.
    2. Inspecting `v2v_timeline_ms` across all 4 `turns=1` drops (`louder_m6db_1/2`, `reverb_400ms_1`, `reverb_800ms_2`) showed that turn #1's reply (`1552–1712 ms`) overlapped turn #2 (`3600–4402 ms`) while `aec_converged=False` (`fg_copies=2–4`, `level_unlocked_frames=0`), meaning the **cold-start level gate (`res_gain=0.05`, `-26 dB`)**—not just the postfilter—was still locked and suppressing turn #2.
- Next: diagnose why `fg_copies` stalls at `2–4` during reply #1's 1.6 s playback on those runs (before `3600 ms`), and test a gentler intermediate `VS_ECHO_POSTFILTER_DT_SCALE` (e.g. `0.5`) or faster MDF cold-start unlock / `copy_erle` tuning so `louder_m6db` and `reverb_800ms` unlock before turn #2 without regressing `bargein_150ms_m6db`.

## Cycle 096 (cold-start timeline root-cause + VS_ECHO_POSTFILTER_DT_SCALE=0.5 diagnostic + opt-in VS_ECHO_LEVEL_SOFT_KNEE & 13-run real-model verification)
- Root-cause finding on cycle 095 `fg_copies=2–4` stall:
  - Measuring RMS on `fixtures/audio/probe_clip_24k.pcm` (resampled 16 kHz) showed turn #2 ("Ask not...") actually begins at **`3200 ms`** (`rms=4797.5` over `3200–3400 ms`, `9068.4` over `3400–3600 ms`, vs `258.8` over `3000–3200 ms`), not `3600 ms`. Because reply #1 starts at `2947–3341 ms`, MDF only receives **0–250 ms** of clean echo-only playback (less than half its 480 ms filter length) before double-talk begins; `fg_copies=52–62` and `aec_converged=True` on passing runs occur *after* turn #2 during reply #2's 4.5–8.0 s playback.
- 6-run real-model diagnostic with `VS_ECHO_POSTFILTER_DT_SCALE=0.5` (cycle 095 `base_env` except `0.5`, SIMULATED reverberant echo): `louder_m6db` **0/2** (`turns=1`), `reverb_800ms` **0/2** (`turns=1`), `bargein_150ms_m6db` **1/2** (`908.3 ms`, `tts_stop=2.1 ms`; rep 1 leaked phantom echo turn). Confirms that weakening the postfilter alone does not clear the cold-start hard level gate (`res_gain=0.05`, `-26 dB`).
- Code changes (all opt-in, default off):
  - `server/whisper_loop/echo_cancel.py`: added opt-in `level_soft_knee: bool = False` and `level_soft_frames` counter on `EchoCancelIn`; when enabled on `level_hit` (without `corr_hit`), ramps cold-gate gain quadratically (`alpha^2`) from `res_gain` at `learned_erl * level_env` to `1.0` at `eff_ratio * level_env`, keeping pure echo (`<= erl * env`) at full `-26 dB` while lifting double-talk frames above learned echo level.
  - `server/whisper_loop/loop.py`: wired `VS_ECHO_LEVEL_SOFT_KNEE` (`"1"`) and reported `level_soft_knee` and `level_soft_frames` in `echo_guard` summary.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_level_soft_knee_preserves_doubletalk_and_suppresses_echo` (server suite **94 passed**).
- 13-run real-model `run_file` verification (`probe-results/whisper_loop_level_soft_knee_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, cycle 094 `base_env` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `postfilter=1.5`, no `postfilter_dt_scale`, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=188.2`):
  - `reverb_800ms` (`-12 dB`, `RT60=800 ms`): **2/2 sub-1-second v2v (`417.7 / 352.3 ms`)**, **0/2 phantom turns** (`conv=True`, `copies=61`, `unlk=83 / 84`, `soft=76 / 74`) — up from `0/2` in cycle 094 and `1/2` in cycle 095.
  - `reverb_400ms` (`-12 dB`, `RT60=400 ms`): **1/2 sub-1-second v2v** (`rep 2`: `974.0 ms`, `turns=2`, `conv=True`, `unlk=103`); `rep 1` dropped turn #2 (`turns=1`, `soft=18`).
  - `bargein_150ms_m12db` (`-12 dB`, `RT60=400 ms`, `--bargein-after 0.15`): **2/3 sub-1-second v2v (`970.1 / 607.2 ms`, `tts_stop=0.8 / 2.3 ms`)**; `rep 1` leaked 1 phantom turn (`3586.5 ms`, `tts_stop=0.6 ms`).
  - Honest trade-offs: `louder_m6db` (`-6 dB`, `RT60=400 ms`) **0/3 ok** (`turns=1`, `soft=15–20`, dropped turn #2); `bargein_150ms_m6db` (`-6 dB`, `RT60=400 ms`, `--bargein-after 0.15`) **0/3 sub-1-second** (`rep 2`: `1003.1 ms`, `turns=2`, 0 phantom turns, `tts_stop=0.7 ms`; `reps 1 & 3` leaked phantom echo turns at `2759.0 / 3333.2 ms`, `tts_stop=0.6 / 0.7 ms`). Starting the soft knee at `1.0 * erl * env` lets `1.0–2.0x` echo peaks partially open the gate, so `VS_ECHO_LEVEL_SOFT_KNEE` remains opt-in/off by default.
- Next: raise the opt-in soft-knee floor from `1.0 * erl * env` to `2.0 * erl * env` (matching the `dt_active` boundary) so `1.0–2.0x` echo peaks stay pinned at `-26 dB` while `>2.0x` double-talk ramps smoothly, and verify across all 5 scenarios.

### Cycle 097 (2026-12-19) — Opt-in soft-knee floor `2.0 * erl * env` (`VS_ECHO_LEVEL_SOFT_KNEE_FLOOR`) + 13-run real-model verification
- Motivation: in cycle 096, starting the opt-in soft knee at `1.0 * erl * env` lifted `reverb_800ms` to 2/2 sub-1s, but let `1.0–2.0x` echo peaks partially open the cold gate, causing phantom echo leaks on `bargein_150ms_m12db` (1/3) and `bargein_150ms_m6db` (2/3).
- Changes (all opt-in, `VS_ECHO_LEVEL_SOFT_KNEE` still off by default):
  - `server/whisper_loop/echo_cancel.py`: added `level_soft_knee_floor: float = 2.0` to `EchoCancelIn`, raising `_lo` from `1.0 * erl * env` to `level_soft_knee_floor * erl * env` (default `2.0`, matching the `dt_active` boundary) so `1.0–2.0x` echo peaks stay pinned at `res_gain` (`-26 dB`) while `>2.0x` double-talk ramps quadratically to `1.0`.
  - `server/whisper_loop/loop.py`: wired `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR` (default `"2.0"`) and reported `level_soft_knee_floor` in `echo_guard` summary.
  - `server/whisper_loop/test_echo_cancel.py`: tightened `test_level_soft_knee_preserves_doubletalk_and_suppresses_echo` to verify `1.5x` echo peaks stay pinned (`<= 1.05x` hard-gate RMS) while `>2.0x` double-talk is preserved (`>2.5x` hard-gate RMS); server suite **94 passed**.
- Real-model `run_file` verification (`probe-results/whisper_loop_level_soft_knee_floor2_run_file.json`, 13 runs, `fixtures/audio/probe_clip_24k.pcm`, cycle 096 `base_env` + `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR=2.0`, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=187.4`, SIMULATED reverberant echo):
  - `bargein_150ms_m12db` (`-12 dB`, `RT60=400 ms`, `--bargein-after 0.15`): **3/3 `ok=True`**, **0/3 phantom echo turns** (`v2v=1222.7 / 1087.0 / 663.6 ms`, `tts_stop=0.7 / 0.8 / 0.7 ms`, `bus_interrupts=1`; rep 3 split user speech `"As"` / `"Not!"`) — eliminated the 1/3 phantom leak from cycle 096.
  - `bargein_150ms_m6db` (`-6 dB`, `RT60=400 ms`, `--bargein-after 0.15`): **2/3 `ok=True`** (`reps 2 & 3`: `1192.1 / 1149.7 ms`, `turns=2`, 0 phantom turns, `tts_stop=1.9 / 1.3 ms`); `rep 1` leaked 1 phantom turn (`turns=3`, `ok=False`, `tts_stop=0.7 ms`) — improved clean loud barge-in from 1/3 (cycle 096) to 2/3.
  - `louder_m6db` (`-6 dB`, `RT60=400 ms`): **1/3 `ok=True`** (`rep 3`: `1194.5 ms`, `turns=2`, `copies=39`, `soft=9`, 0 phantom turns — up from 0/3 in cycle 096); `reps 1 & 2` dropped turn #2 (`turns=1`, `soft=0 / 1`).
  - Honest trade-offs: `reverb_800ms` **1/2 `ok=True`** (`rep 2`: **432.5 ms** sub-1s v2v, `conv=True`, `copies=62`, `unlk=88`, `soft=6`; `rep 1` dropped turn #2 with `turns=1`, `soft=0`, down from 2/2 in cycle 096); `reverb_400ms` **0/2 `ok=True`** (`turns=1`, `soft=2 / 4`, down from 1/2 in cycle 096). Because `soft=0–9` (vs `15–76` at `floor=1.0`), most cold-start overlap frames sit below `2.0 * erl * env`.
- Next: isolate why cycle 093's `base_env` (without `VS_ECHO_FG_RESET_DT_GUARD=1` / `FG_RESET_RATIO=1.5` / `FG_RESET_FRAMES=3` and `POSTFILTER=1.5`) achieved 11/12 `ok=True` (10/12 sub-1s, 0/12 phantom turns) while cycles 094–097 dropped turn #2 on `reverb_400ms`/`reverb_800ms`/`louder_m6db`; run a targeted ablation on `VS_ECHO_POSTFILTER` (`1.0` vs `1.5`) and `VS_ECHO_FG_RESET_*` across all 5 scenarios.

### Cycle 098 (2026-12-19) — 2x2 ablation on `VS_ECHO_POSTFILTER` (1.5 vs 1.0) x `VS_ECHO_FG_RESET_*` (off vs on) across all 5 scenarios (40 real-model runs, local, not pushed)
- Motivation: isolate why cycle 093's `base_env` achieved 11/12 `ok=True` while cycles 094–097 dropped turn #2 on `reverb_400ms`/`reverb_800ms`/`louder_m6db`.
- Code diff check (`git diff 527d567..40bd048` on `echo_cancel.py` / `echo_guard.py`): confirmed zero default behavior changes when `fg_reset_dt_guard=False`, `fg_reset_ratio=1.1`, `fg_reset_frames=1`, `level_soft_knee=False`, `postfilter_dt_scale=None`.
- Real-model `run_file` 2x2 factorial ablation (`probe-results/whisper_loop_postfilter_fg_reset_ablation_run_file.json`, 40 runs across 4 configs x 5 SIMULATED reverberant scenarios x 2 reps, `fixtures/audio/probe_clip_24k.pcm`, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, `fallbacks: {}`, `elapsed_s=512.5`):
  - `pf15_fgr0` (`POSTFILTER=1.5`, `FG_RESET_*` off — exact cycle 093 config): **6/10 `ok=True`**, **3/10 clean 2-turn**, **4/10 sub-1s**, **4 drops**, **3 phantoms**, `max_late=0.0 ms` (`louder_m6db` 0/2; `reverb_400ms` 1/2 `370.7 ms`; `reverb_800ms` 1/2 `561.3 ms` with phantom `turns=3`; `bargein_150ms_m12db` 2/2 `798.2 / 861.6 ms`; `bargein_150ms_m6db` 2/2 `ok=True` but both phantom-leaked `turns=5 / 3`, `v2v=3179.3 / 3125.4 ms`). Proves the cycle 093 vs 094–097 gap was warm-preload / TTS-overlap timing variance (`reply_audio_starts[0]` `2774–3034 ms` covering cold-start turn #2), not a code regression.
  - `pf15_fgr1` (`POSTFILTER=1.5`, `FG_RESET_DT_GUARD=1 / RATIO=1.5 / FRAMES=3` — exact cycle 094 config): **4/10 `ok=True`**, **4/10 clean 2-turn**, **4/10 sub-1s**, **5 drops**, **1 phantom**, `max_late=0.0 ms` (`reverb_400ms` r2 `276.5 ms`; `bargein_150ms_m12db` 2/2 `874.2 / 767.4 ms`; `bargein_150ms_m6db` r1 `550.4 ms` clean).
  - `pf10_fgr0` (`POSTFILTER=1.0`, `FG_RESET_*` off): **4/10 `ok=True`**, **4/10 clean 2-turn**, **4/10 sub-1s**, **5 drops**, **1 phantom**, `max_late=25.7 ms` (`reverb_400ms` r2 `501.5 ms`; `bargein_150ms_m12db` 2/2 `802.2 / 516.7 ms`; `bargein_150ms_m6db` r1 `441.5 ms` clean).
  - `pf10_fgr1` (`POSTFILTER=1.0`, `FG_RESET_DT_GUARD=1 / RATIO=1.5 / FRAMES=3`): **6/10 `ok=True`**, **5/10 clean 2-turn**, **5/10 sub-1s**, **2 drops**, **3 phantoms**, `max_late=0.0 ms` — best overall clean 2-turn survival and fewest drops (`reverb_400ms` **2/2 sub-1s `506.0 / 348.1 ms`**, `reverb_800ms` **1/2 sub-1s `604.3 ms`**, `bargein_150ms_m12db` **2/2 sub-1s `460.1 / 493.7 ms`**). Trade-off: at `-6 dB` loud coupling (`louder_m6db`, `bargein_150ms_m6db`), 3/4 runs leaked phantom echo turns (`turns=3–4`).
- Next: combine `pf10_fgr1`'s clean `-12 dB` survival with ERL-adaptive postfilter scaling (or `VS_ECHO_RES_GAIN_ERL_REF`) so normal `-12 dB` coupling (`erl <= 0.12`) stays at `POSTFILTER=1.0` while loud `-6 dB` coupling (`erl > 0.12`) scales up toward `1.5` to eliminate loud phantom echo leaks without reintroducing `-12 dB` turn-#2 drops.

### Cycle 099 — Opt-in ERL-adaptive Wiener postfilter (`VS_ECHO_POSTFILTER_ERL_REF`) + 20-run real-model verification
- Implemented opt-in `postfilter_erl_ref` / `postfilter_erl_max_scale` (`VS_ECHO_POSTFILTER_ERL_REF`, `VS_ECHO_POSTFILTER_ERL_MAX_SCALE`, default `None` / `1.5`) in `server/whisper_loop/echo_cancel.py` and wired in `server/whisper_loop/loop.py` (zero default behavior change when unset). When learned `_level_erl > postfilter_erl_ref`, scales `MdfEchoGuard` Wiener postfilter by `min(max_scale, sqrt(_level_erl / postfilter_erl_ref))` so `-12 dB` coupling (`erl <= 0.12`) stays at `1.0x` while `-6 dB` loud coupling (`erl ~ 0.25`) ramps to `~1.44–1.5x`.
- Unit test added in `server/whisper_loop/test_echo_cancel.py::test_postfilter_erl_ref_boosts_only_loud_coupling` (`95 passed`).
- Real-model verification (`probe-results/whisper_loop_postfilter_erl_ref_run_file.json`, 20 runs on `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, `fallbacks: {}`, `elapsed_s=250.9`, exact same 5 scenarios x 2 reps as cycle 098):
  - `pf_erl` (`pf10_fgr1` + `VS_ECHO_POSTFILTER_ERL_REF=0.12`, `MAX_SCALE=1.5`): **6/10 `ok=True`**, **6/10 clean 2-turn** (new best across all configs, up from 5/10 on `pf10_fgr1`), **5/10 sub-1s**, **4 drops**, **0 phantoms** (down from 3/10 on `pf10_fgr1`), `max_late=3.0 ms` (`louder_m6db` 0/2 drop; `reverb_400ms` 1/2 `435.1 ms`; `reverb_800ms` 1/2 `725.7 ms`; `bargein_150ms_m12db` 2/2 `1056.9 / 446.3 ms`; `bargein_150ms_m6db` **2/2 clean sub-1s `905.3 / 901.7 ms`**).
  - `pf_erl_rg` (`pf_erl` + `VS_ECHO_RES_GAIN_ERL_REF=0.12`): **6/10 `ok=True`**, **6/10 clean 2-turn**, **5/10 sub-1s**, **4 drops**, **0 phantoms**, `max_late=0.0 ms` (`louder_m6db` 0/2 drop; `reverb_400ms` 1/2 `413.5 ms`; `reverb_800ms` 1/2 `363.8 ms`; `bargein_150ms_m12db` 2/2 `625.7 / 1104.1 ms`; `bargein_150ms_m6db` **2/2 clean sub-1s `826.3 / 914.2 ms`**).
- Next: test `pf_erl` combined with `VS_ECHO_LEVEL_SOFT_KNEE=1` (and inspect `louder_m6db` gate/ERL telemetry) to see if soft-knee gating recovers the remaining non-barge-in `louder_m6db` (0/4) turn-#2 drops while keeping 0 phantoms across all 5 scenarios.

### Cycle 100 — Real-model verification of `pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1` (`FLOOR=1.0` vs `1.5`) across all 5 scenarios (20 runs, local, not pushed)
- Motivation: cycle 099's `pf_erl` achieved 6/10 clean 2-turn and 0/20 phantoms across all scenarios, but dropped 4/4 non-barge-in `louder_m6db` turn #2s because `aec_converged=False` (`fg_copies=4–8`, `level_unlocked_frames=0`) left the cold-start level gate locked during turn #2. Tested combining `pf_erl` with opt-in `VS_ECHO_LEVEL_SOFT_KNEE=1` at `FLOOR=1.0` (`pf_erl_sk10`) and `FLOOR=1.5` (`pf_erl_sk15`).
- Real-model `run_file` verification (`probe-results/whisper_loop_pf_erl_soft_knee_run_file.json`, 20 runs on `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, `fallbacks: {}`, `elapsed_s=286.7`, identical 5 scenarios x 2 reps to cycles 098–099):
  - `pf_erl_sk10` (`pf_erl` + `SOFT_KNEE=1`, `FLOOR=1.0`): **7/10 `ok=True`** (up from 6/10), **4/10 clean 2-turn**, **3/10 sub-1s clean 2-turn**, **3 drops** (down from 4/10), **3 `n_t>2`** (1 real echo phantom loop on `bargein_150ms_m6db[1]` `n_t=5`, `v2v=2921.4 ms`; 2 user-speech splits `"As"`/`"Not!"` on `bargein_150ms_m12db` `839.2 / 711.1 ms`, `tts_stop=0.8 / 0.6 ms`), `max_late=0.0 ms`. Recovered `louder_m6db[1]` (**394.0 ms** clean 2-turn, `soft=60`, `unlk=77`), `reverb_400ms[1]` (**770.2 ms**), `reverb_800ms[0]` (**617.9 ms**, `soft=96`, `conv=False`), `bargein_150ms_m6db[0]` (**1109.6 ms** clean 2-turn).
  - `pf_erl_sk15` (`pf_erl` + `SOFT_KNEE=1`, `FLOOR=1.5`): **6/10 `ok=True`**, **5/10 clean 2-turn (all 5/5 sub-1s)**, **3 drops** (down from 4/10), **2 `n_t>2`** (1 real echo phantom `"What do you need?"` on `bargein_150ms_m12db[0]` `ok=False`; 1 user-speech split `"As"`/`"Not!"` on `bargein_150ms_m12db[1]` `578.7 ms`, `tts_stop=1.5 ms`), `max_late=42.5 ms`. Recovered `louder_m6db[0]` (**586.8 ms** clean 2-turn, `soft=30`, `conv=True`), `reverb_400ms[0]` (**924.5 ms** clean 2-turn, `soft=17`, `conv=False`), `reverb_800ms[1]` (**429.1 ms**), and kept `bargein_150ms_m6db` **2/2 clean 2-turn sub-1s (`894.4 / 976.8 ms`)** with 0 loud-echo phantoms.
- Honest conclusion: `pf_erl` without soft-knee (cycle 099) remains the strictest zero-phantom baseline (0/20 phantoms, 6/10 clean 2-turn), whereas adding soft-knee recovers non-barge-in `louder_m6db` (0/4 -> 2/4 clean sub-1s) and cuts drops (4/10 -> 3/10) at the cost of 1/10 real echo phantom and 1–2/10 barge-in user-speech splits.
- Next: test `pf_erl` + `SOFT_KNEE=1` with `FLOOR=2.0` (which eliminated `bargein_150ms_m12db` phantoms in cycle 097) or gate soft-knee off during active barge-in / smooth soft-knee gain transitions to eliminate `"As"`/`"Not!"` mid-utterance splits while keeping `louder_m6db` recovery and 0 phantoms.

### Cycle 101 (2026-12-19) — Opt-in soft-knee release smoothing (`VS_ECHO_LEVEL_SOFT_KNEE_RELEASE`) + 20-run real-model verification of `pf_erl` + `FLOOR=2.0` (local, not pushed)
- Implemented opt-in `level_soft_knee_release: float = 0.0` (`VS_ECHO_LEVEL_SOFT_KNEE_RELEASE`, default `0.0` = disabled, zero default behavior change) in `server/whisper_loop/echo_cancel.py` and wired/reported in `server/whisper_loop/loop.py` (`level_soft_knee_release`, `level_soft_release_frames`). When enabled, exponentially decays soft-knee gain across brief inter-syllable dips during double-talk while keeping pure echo pinned at `res_gain` and resetting immediately on `corr_hit` or playback silence.
- Added unit test `server/whisper_loop/test_echo_cancel.py::test_level_soft_knee_release_bridges_dip_without_opening_on_echo` (server suite **96 passed**).
- 20-run real-model `run_file` verification (`probe-results/whisper_loop_pf_erl_sk20_release_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–100, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=283.3` + 2 re-captured `ok=False` slots):
  - `pf_erl_sk20` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.0`): **9/10 `ok=True`**, **8/10 clean 2-turn (all 8/8 sub-1s)**, **0/10 drops**, **2/10 `n_t>2`** (both on `bargein_150ms_m6db`), `max_late=0.0 ms`: `louder_m6db` **2/2 sub-1s (`437.7 / 449.5 ms`)**, `reverb_400ms` **2/2 sub-1s (`442.9 / 344.4 ms`)**, `reverb_800ms` **2/2 sub-1s (`422.1 / 372.0 ms`)**, `bargein_150ms_m12db` **2/2 sub-1s (`592.9 / 925.6 ms`, `tts_stop=0.6 / 0.7 ms`, 0 splits, 0 phantoms)**, `bargein_150ms_m6db` **0/2 clean** (`[0]` `ok=False` `n_t=3` phantom; `[1]` `n_t=5` split + phantom loop `v2v=4249.8 ms`, `tts_stop=0.7 / 0.7 ms`).
  - `pf_erl_sk20_rel70` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`): **10/10 `ok=True`**, **8/10 clean 2-turn (7/10 sub-1s)**, **0/10 drops**, **2/10 `n_t>2`** (both on `bargein_150ms_m6db`), `max_late=0.0 ms`: `louder_m6db` **2/2 sub-1s (`359.5 / 749.6 ms`)**, `reverb_400ms` **2/2 sub-1s (`837.6 / 524.6 ms`)**, `reverb_800ms` **2/2 sub-1s (`712.0 / 600.6 ms`)**, `bargein_150ms_m12db` **2/2 clean (`1023.8 / 931.6 ms`, 2/2 exact `"Ask, not!"`, `tts_stop=0.8 / 0.7 ms`, 0 splits, 0 phantoms)**, `bargein_150ms_m6db` **0/2 clean** (`[0]` `n_t=3` 1 phantom `2930.3 ms`; `[1]` `n_t=3` split `"ask"`/`"Not!"` `604.3 ms`, 0 phantoms, `tts_stop=0.6 / 0.7 ms`).
- Honest finding: raising soft-knee floor to `2.0` under `pf_erl` (`pf_erl_sk20`) eliminates all non-barge-in and `-12 dB` barge-in drops/splits (**8/8 clean sub-1s** across `louder_m6db`, `reverb_400ms`, `reverb_800ms`, `bargein_150ms_m12db`), and `RELEASE=0.7` improves barge-in transcript completeness (`2/2` exact `"Ask, not!"`) at a slight v2v tail cost; however, both still leak on `bargein_150ms_m6db` (`-6 dB` loud coupling + `150 ms` barge-in), so both remain opt-in/off by default.
- Next: test ERL-aware soft-knee gating (e.g., tightening soft-knee or disabling release when learned `_level_erl > postfilter_erl_ref` after `PlaybackRef.cut()` barge-in) to eliminate the remaining `bargein_150ms_m6db` phantom leaks while preserving `pf_erl_sk20`'s 8/8 sub-1s clean survival.

### Cycle 102 (2026-12-19) — Opt-in ERL-aware soft-knee floor (`VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF`) + 20-run real-model verification & `bargein_150ms_m6db` root-cause falsification (local, not pushed)
- Implemented opt-in `level_soft_knee_erl_ref: float | None = None` (`VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF`, default `None` = disabled, zero default behavior change) in `server/whisper_loop/echo_cancel.py` and wired/reported in `server/whisper_loop/loop.py` (`level_soft_knee_erl_ref`, `level_soft_erl_tightened`). When enabled and `_level_erl > level_soft_knee_erl_ref`, scales the soft-knee floor by `sqrt(_level_erl / level_soft_knee_erl_ref)`. Added unit test `test_level_soft_knee_erl_ref_tightens_floor_at_high_erl` (`pytest -q server`: 97 passed; `dry_construct_all.py` exit 0).
- 20-run real-model `run_file` verification (`probe-results/whisper_loop_pf_erl_sk20_erl_ref_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–101, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=285.1`):
  - `pf_erl_sk20_erl12` (`pf_erl_sk20` + `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.12`): **5/10 `ok=True`**, **2/10 clean 2-turn (2/10 sub-1s)**, **4/10 drops** (`louder_m6db` 0/2, `reverb_400ms` 1/2 `303.2 ms`, `reverb_800ms` 1/2 `386.5 ms`), **4/10 `n_t>2`** (`bargein_150ms_m12db` 0/2 clean, `bargein_150ms_m6db` 0/2 clean `n_t=5 / 3`, `v2v=3744.8 / 2768.0 ms`, `tts_stop=1.4 / 0.7 ms`).
  - `pf_erl_sk20_erl15` (`pf_erl_sk20` + `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.15`): **6/10 `ok=True`**, **4/10 clean 2-turn (3/10 sub-1s)**, **3/10 drops** (`louder_m6db` 0/2, `reverb_400ms` 1/2 `401.6 ms` + 1 `ok=False`, `reverb_800ms` 1/2 `543.4 ms`), **2/10 `n_t>2`** (`bargein_150ms_m12db` 2/2 clean `1062.1 / 928.4 ms`, `tts_stop=0.6 / 0.6 ms`, exact `"Ask, not!"`; `bargein_150ms_m6db` 0/2 clean `n_t=5 / 4`, `v2v=3249.2 / 4031.7 ms`, `tts_stop=0.8 / 2.0 ms`).
- Honest root-cause finding: on `bargein_150ms_m6db`, `pf_erl_sk20_erl12` had **`level_soft_frames=0`** (`level_soft_erl_tightened == level_gated_frames`, 98/98 and 133/133 — the soft knee never opened once), yet still leaked phantom Reply-2 echo turns (`"What would you like to do?"`, `"I'm ready to assist."`). This falsifies the soft-knee-leakage hypothesis: the `bargein_150ms_m6db` phantoms come from pure `-6 dB` + `400 ms` reverberant echo frames **bypassing the level gate completely** (`m_e >= eff_ratio * _level_env`, where `eff_ratio` is capped at `VS_ECHO_LEVEL_MAX_RATIO=0.75` and `level_tau_ms=60 ms` decays faster than a 400 ms reverb tail while MDF is still unconverged after the 150 ms barge-in cut: `fg_copies=5–7`, `fg_resets=1`). Tightening the soft-knee floor hurt `louder_m6db` (0/4 turn #2s) without fixing `bargein_150ms_m6db`, so `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF` remains opt-in/off by default.
- Next: trace frame-level `m_e / _level_env` during Reply 2 of `bargein_150ms_m6db` where `level_hit=False` on pure echo, and test longer `VS_ECHO_LEVEL_TAU_MS` (e.g. `120–150 ms`) and/or `VS_ECHO_LEVEL_MAX_RATIO` (`1.0`) on top of `pf_erl_sk20` (`FLOOR=2.0`, no `ERL_REF`).

### Cycle 103 (2026-12-19) — Frame-level root-cause trace of `bargein_150ms_m6db` phantoms + 20-run real-model verification of `pf_erl_sk20` + `VS_ECHO_RES_GAIN_ERL_REF` (local, not pushed)
- Frame-level root-cause trace on `pf_erl_sk20` (`bargein_150ms_m6db`, phantom turn `"I'm not sure what you need."` at `5880–6245 ms`): instrumented `EchoCancelIn._level_echo_dominated` and post-cancel output RMS (`e_rms`) across all 425 frames. **Every single leaking Reply-2 frame (`13/13` frames with `e_rms >= 200` at `t >= 4.6 s`) had `raw_level_hit=1`** — falsifying the cycle-102 hypothesis that frames bypassed the level gate. Specifically, at `t = 6.320–6.440 s` (140 ms continuous), `raw_level_hit=1` and soft-knee remained closed (`soft=2`), yet `m_rms = 5509–10327` with `rr = 0.43–0.67` at `erl = 0.2634–0.3376` passed **`e_rms = 209–452 RMS`** of intelligible bot speech right through fixed `VS_ECHO_RES_GAIN=0.05` (plus occasional soft-knee bursts up to `2163.9 RMS` at `t = 7.320 s`).
- 20-run real-model `run_file` verification (`probe-results/whisper_loop_pf_erl_sk20_rg_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–102, `fallbacks: {}`, `elapsed_s=251.7`):
  - `pf_erl_sk20_rg12` (`pf_erl_sk20` + `VS_ECHO_RES_GAIN_ERL_REF=0.12`): **7/10 `ok=True`**, **5/10 clean 2-turn (all 5/5 sub-1s)**, **0/10 phantom echo turns**, **3/10 drops** (`louder_m6db` 0/2, `reverb_400ms[0]`), **2/10 harmless Turn-2 splits** (`reverb_400ms[1]` `441.9 ms`, `bargein_150ms_m12db[0]` `388.2 ms`, `tts_stop=0.6 ms`), `max_late=6.7 ms`: `reverb_800ms` **2/2 sub-1s (`408.7 / 605.3 ms`)**, `bargein_150ms_m12db[1]` **`759.4 ms` (`tts_stop=2.1 ms`, exact `"Ask, not!"`)**, `bargein_150ms_m6db` **2/2 clean sub-1s (`454.4 / 788.7 ms`, `tts_stop=0.6 / 0.6 ms`, 0 phantoms, 0 splits)**.
  - `pf_erl_sk20_rg08` (`pf_erl_sk20` + `VS_ECHO_RES_GAIN_ERL_REF=0.08`): **8/10 `ok=True`**, **6/10 clean 2-turn (all 6/6 sub-1s)**, **0/10 phantom echo turns**, **2/10 drops** (`louder_m6db` 0/2), **2/10 harmless Turn-2 splits** (`bargein_150ms_m12db` `521.0 / 571.5 ms`, `tts_stop=0.8 / 0.6 ms`), `max_late=0.0 ms`: `reverb_400ms` **2/2 sub-1s (`384.0 / 609.3 ms`)**, `reverb_800ms` **2/2 sub-1s (`628.8 / 352.7 ms`)**, `bargein_150ms_m6db` **2/2 clean sub-1s (`778.4 / 486.2 ms`, `tts_stop=0.6 / 0.6 ms`, 0 phantoms, 0 splits)**.
- Honest finding: combining `pf_erl_sk20` with `VS_ECHO_RES_GAIN_ERL_REF` completely eliminated all phantom echo turns (**0/20 phantoms**) and turned `bargein_150ms_m6db` from 0/4 clean phantom loops (cycles 101–102) into **4/4 clean sub-1s (`454.4–788.7 ms`, `tts_stop=0.6 ms`)**; however, linear ERL scaling of `res_gain` dropped 4/4 non-barge-in `louder_m6db` Turn #2s because the onset of Turn #2 below `FLOOR=2.0` is attenuated 2x–3x deeper. All echo-guard knobs remain opt-in/off by default.
- Next: test pairing `VS_ECHO_RES_GAIN_ERL_REF=0.12` with a lower soft-knee floor (`VS_ECHO_LEVEL_SOFT_KNEE_FLOOR=1.5`) or `VS_ECHO_LEVEL_SOFT_KNEE_RELEASE=0.7` (or gentler `sqrt` ERL scaling on `res_gain`) to recover `louder_m6db` Turn #2 while keeping 0/20 phantoms and 4/4 `bargein_150ms_m6db` clean sub-1s.

### Cycle 104 (2026-12-19) — 20-run real-model verification of `VS_ECHO_RES_GAIN_ERL_REF=0.12` paired with `FLOOR=1.5` vs `RELEASE=0.7` (local, not pushed)
- 20-run real-model `run_file` verification (`probe-results/whisper_loop_pf_erl_sk_rg12_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–103, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=280.4`):
  - `pf_erl_sk15_rg12` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=1.5`, `RELEASE=0.0`, `VS_ECHO_RES_GAIN_ERL_REF=0.12`): **5/10 `ok=True`**, **3/10 clean 2-turn (all 3/3 sub-1s)**, **0/10 phantom echo turns**, **5/10 drops** (`louder_m6db` 0/2, `reverb_400ms` 0/2, `reverb_800ms[1]`), **2/10 harmless Turn-2 splits** (`bargein_150ms_m12db[1]` `496.6 ms`, `tts_stop=0.6 ms`; `bargein_150ms_m6db[1]` `528.6 ms`, `tts_stop=0.7 ms`), `max_late=0.0 ms`: `reverb_800ms[0]` `402.7 ms`, `bargein_150ms_m12db[0]` `871.8 ms` (`tts_stop=0.7 ms`, exact `"Ask not!"`), `bargein_150ms_m6db[0]` `821.3 ms` (`tts_stop=1.4 ms`, `"S not"`).
  - `pf_erl_sk20_rel70_rg12` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.12`): **9/10 `ok=True`**, **6/10 clean 2-turn (all 6/6 sub-1s)**, **8/10 sub-1s**, **1/10 phantom** (`louder_m6db[0]` recovered Turn #2 `"Ask, stop!"` + 1 phantom `"How good. How good."`, `v2v=3289.9 ms`), **1/10 drop** (`louder_m6db[1]`), **2/10 harmless Turn-2 splits** (`reverb_400ms[0]` `389.6 ms`, `reverb_800ms[0]` `515.6 ms`), `max_late=0.0 ms`: `reverb_400ms` **2/2 sub-1s (`389.6 / 776.9 ms`)**, `reverb_800ms` **2/2 sub-1s (`515.6 / 569.4 ms`)**, `bargein_150ms_m12db` **2/2 clean sub-1s (`939.0 / 850.3 ms`, `tts_stop=0.6 / 0.6 ms`, exact `"Ask not!"` / `"Ask, not!"`, 0 phantoms, 0 splits)**, `bargein_150ms_m6db` **2/2 clean sub-1s (`854.3 / 890.9 ms`, `tts_stop=0.7 / 0.7 ms`, exact `"Ask, not!"` / `"Ask, not!"`, 0 phantoms, 0 splits)**.
- Honest finding: lowering `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR` from `2.0` to `1.5` under `rg12` failed to recover `louder_m6db` (0/2) and regressed `reverb_400ms` (0/2) and `reverb_800ms` (1/2). Pairing `VS_ECHO_RES_GAIN_ERL_REF=0.12` with `VS_ECHO_LEVEL_SOFT_KNEE_RELEASE=0.7` (`pf_erl_sk20_rel70_rg12`) reached **9/10 `ok=True`**, **8/10 sub-1s**, and **4/4 exact clean 2-turn sub-1s barge-in** across both `-12 dB` and `-6 dB` (eliminating both the `-12 dB` Turn-2 splits from cycle 103 and the `-6 dB` barge-in phantoms from cycle 101), while recovering 1/2 `louder_m6db` Turn #2 (1 phantom on rep 0, 1 drop on rep 1). All echo-guard knobs remain opt-in/off by default.
- Next: test gentler `sqrt` ERL scaling on `res_gain` (or `VS_ECHO_RES_GAIN_ERL_REF=0.16` with `RELEASE=0.5–0.7`) to achieve 2/2 clean sub-1s on `louder_m6db` while preserving `pf_erl_sk20_rel70_rg12`'s 4/4 exact clean barge-in and 4/4 reverb sub-1s.

### Cycle 105 — `pf_erl_sk20_rel50_rg16` vs `pf_erl_sk20_rel70_rg16` 20-run real-model verification (2026-12-19)
- `probe-results/whisper_loop_pf_erl_sk20_rel_rg16_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–104, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=280.5`):
  - `pf_erl_sk20_rel50_rg16` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.5`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`): **9/10 `ok=True`**, **9/10 sub-1s**, **6/10 clean 2-turn (all 6/6 sub-1s)**, **0/10 phantom echo turns**, **1/10 drop** (`louder_m6db[1]`), **3/10 harmless Turn-2 splits** (`reverb_400ms[1]` `391.9 ms`, `reverb_800ms[1]` `375.9 ms`, `bargein_150ms_m12db[1]` `523.7 ms`, `tts_stop=0.6 ms`), `max_late=0.0 ms`: `louder_m6db[0]` **clean 2-turn sub-1s (`773.6 ms`, `"And stop!"`, 0 phantoms)**, `reverb_400ms` **2/2 sub-1s (`847.1 / 391.9 ms`)**, `reverb_800ms` **2/2 sub-1s (`352.9 / 375.9 ms`)**, `bargein_150ms_m12db` **2/2 sub-1s (`922.6 / 523.7 ms`, `tts_stop=0.7 / 0.6 ms`)**, `bargein_150ms_m6db` **2/2 exact clean 2-turn sub-1s (`950.4 / 930.2 ms`, `tts_stop=0.6 / 0.6 ms`, `"Ask, not!"` / `"Ask, not!"`)**.
  - `pf_erl_sk20_rel70_rg16` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`): **10/10 `ok=True` (0 drops)**, **9/10 sub-1s**, **8/10 clean 2-turn (all 8/8 sub-1s)**, **1/10 phantom** (`louder_m6db[0]` `v2v=3616.7 ms`), **1/10 harmless Turn-2 split** (`reverb_400ms[1]` `408.0 ms`), `max_late=0.0 ms`: `louder_m6db[1]` **clean 2-turn sub-1s (`526.4 ms`, `"start."`, 0 phantoms)**, `reverb_400ms` **2/2 sub-1s (`483.8 / 408.0 ms`)**, `reverb_800ms` **2/2 clean 2-turn sub-1s (`852.8 / 469.9 ms`)**, `bargein_150ms_m12db` **2/2 exact clean 2-turn sub-1s (`899.1 / 862.2 ms`, `tts_stop=0.6 / 0.6 ms`, `"Ask, not!"` / `"Ask, not!"`)**, `bargein_150ms_m6db` **2/2 exact clean 2-turn sub-1s (`854.7 / 916.4 ms`, `tts_stop=0.6 / 0.6 ms`, `"Ask, not!"` / `"Ask, not!"`)**.
- Honest finding: raising `VS_ECHO_RES_GAIN_ERL_REF` from `0.12` to `0.16` with `RELEASE=0.7` reached **10/10 `ok=True` (0 drops)**, **9/10 sub-1s**, **8/10 clean 2-turn sub-1s**, and **4/4 exact clean 2-turn sub-1s barge-in (`tts_stop=0.6 ms`)**, with only 1 phantom on `louder_m6db[0]`. Lowering `RELEASE` to `0.5` eliminated all phantoms (**0/10 phantoms**, **9/10 sub-1s**) at the cost of 1 `louder_m6db` drop and 3 harmless Turn-2 splits. All echo-guard knobs remain opt-in/off by default.
- Next: test `VS_ECHO_LEVEL_SOFT_KNEE_RELEASE=0.6` with `VS_ECHO_RES_GAIN_ERL_REF=0.16` vs `0.14` (20-run real-model verification) to target 10/10 `ok=True`, 10/10 sub-1s, and 0/10 phantoms across all 5 scenarios.

### Cycle 106 (2026-12-19) — 20-run real-model verification of `VS_ECHO_LEVEL_SOFT_KNEE_RELEASE=0.6` with `VS_ECHO_RES_GAIN_ERL_REF=0.14` vs `0.16` (local, not pushed)
- 20-run real-model `run_file` verification (`probe-results/whisper_loop_pf_erl_sk20_rel60_rg_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–105, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=287.2`):
  - `pf_erl_sk20_rel60_rg14` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.6`, `VS_ECHO_RES_GAIN_ERL_REF=0.14`): **8/10 `ok=True`**, **5/10 sub-1s**, **7/10 clean 2-turn (4/7 sub-1s)**, **0/10 phantom echo turns**, **2/10 drops** (`louder_m6db[0]` and `[1]`), **1/10 harmless Turn-2 split** (`bargein_150ms_m12db[1]` `'As'`/`'Not!'` `753.2 ms`, `tts_stop=0.8 ms`), `max_late=0.0 ms`: `reverb_400ms` **2/2 clean 2-turn sub-1s (`879.5 / 587.9 ms`)**, `reverb_800ms` **2/2 clean 2-turn (`1029.1 / 809.9 ms`)**, `bargein_150ms_m12db` **2/2 sub-1s (`944.2 / 753.2 ms`, `tts_stop=0.8 / 0.8 ms`)**, `bargein_150ms_m6db` **2/2 exact clean 2-turn (`1041.0 / 1228.6 ms`, `tts_stop=0.8 / 0.7 ms`, `"Ask, not!"` / `"Ask, not!"`)**.
  - `pf_erl_sk20_rel60_rg16` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.6`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`): **8/10 `ok=True`**, **7/10 sub-1s**, **5/10 clean 2-turn (4/5 sub-1s)**, **0/10 phantom echo turns**, **2/10 drops** (`louder_m6db[0]`, `reverb_400ms[1]`), **3/10 harmless Turn-2 splits** (`bargein_150ms_m12db[0]` `'ask'`/`'Not!'` `619.1 ms`, `bargein_150ms_m12db[1]` `'As'`/`'Not!'` `498.0 ms`, `bargein_150ms_m6db[1]` `'Yes'`/`'Not!'` `530.2 ms`), `max_late=0.0 ms`: `louder_m6db[1]` **clean 2-turn sub-1s (`440.2 ms`, `"And stop!"`)**, `reverb_400ms[0]` **clean 2-turn (`1146.5 ms`)**, `reverb_800ms` **2/2 clean 2-turn sub-1s (`613.8 / 609.9 ms`)**, `bargein_150ms_m12db` **2/2 sub-1s (`619.1 / 498.0 ms`, `tts_stop=0.7 / 0.6 ms`)**, `bargein_150ms_m6db` **2/2 sub-1s (`932.3 / 530.2 ms`, `tts_stop=0.6 / 0.7 ms`, `[0]` exact `"Ask, not!"`)**.
- Honest finding: both `RELEASE=0.6` configs achieved **0/10 phantom echo turns**, but neither outperformed cycle 105's `pf_erl_sk20_rel70_rg16` (**10/10 `ok=True`**, **9/10 sub-1s**, **8/10 clean 2-turn sub-1s**, 1 phantom) or `pf_erl_sk20_rel50_rg16` (**9/10 `ok=True`**, **9/10 sub-1s**, **0/10 phantoms**, 1 drop). With `RELEASE=0.6`, `rg14` dropped 2/2 `louder_m6db` and slipped 3 runs above 1s, while `rg16` dropped 2/10 (`louder_m6db[0]`, `reverb_400ms[1]`) and had 3 Turn-2 splits. All echo-guard knobs remain opt-in/off by default.
- Next: inspect `pf_erl_sk20_rel70_rg16`'s single `louder_m6db[0]` phantom and test `VS_ECHO_LEVEL_SOFT_KNEE_RELEASE=0.7` + `VS_ECHO_RES_GAIN_ERL_REF=0.16` with `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR=2.2` vs `VS_ECHO_RES_GAIN_ERL_REF=0.18` (`FLOOR=2.0`) (20-run real-model verification) to eliminate that single phantom while preserving 10/10 `ok=True` and sub-1s barge-in.

### Cycle 107 — Real-model verification of `VS_ECHO_LEVEL_SOFT_KNEE_RELEASE=0.7` with `FLOOR=2.2` (`rg16`) vs `VS_ECHO_RES_GAIN_ERL_REF=0.18` (`FLOOR=2.0`) across all 5 scenarios (20 runs, local, not pushed)
- Motivation: cycle 105's `pf_erl_sk20_rel70_rg16` reached 10/10 `ok=True` and 9/10 sub-1s with a single phantom echo turn on `louder_m6db[0]` (`aec_converged=False`, `level_erl=0.1709`, `level_soft_frames=56`, `level_soft_release_frames=38`), while cycle 106's `RELEASE=0.6` configs dropped to 8/10 `ok=True`. Tested whether raising `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR` to `2.2` (`pf_erl_sk22_rel70_rg16`) or raising `VS_ECHO_RES_GAIN_ERL_REF` to `0.18` (`pf_erl_sk20_rel70_rg18`) at `RELEASE=0.7` eliminates the `-6 dB` phantom while preserving 10/10 `ok=True` and sub-1s barge-in.
- Evidence (`probe-results/whisper_loop_pf_erl_sk22_rg18_rel70_run_file.json`, 20 real-model `run_file` runs on `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=294.8`):
  - `pf_erl_sk22_rel70_rg16` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.2`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`): **8/10 `ok=True`**, **6/10 sub-1s**, **7/10 clean 2-turn (5/7 sub-1s)**, **1/10 phantom echo turn** (`bargein_150ms_m6db[0]` `ok=False`, `turns=3`, `tts_stop=0.6 ms`, `erl=0.2948`, `conv=False`, leaked `"I'm not sure what you mean. I'm not."`), **1/10 drop** (`louder_m6db[0]` `turns=1`, `erl=0.2134`, `conv=False`), **1/10 harmless Turn-2 split** (`reverb_800ms[1]` `'And'`/`'Stop!'` `409.8 ms`), `max_late=0.0 ms`: `louder_m6db[1]` **clean 2-turn sub-1s (`651.2 ms`)**, `reverb_400ms` **2/2 clean 2-turn sub-1s (`687.1 / 530.9 ms`)**, `reverb_800ms` **2/2 sub-1s (`441.2 / 409.8 ms`)**, `bargein_150ms_m12db` **2/2 clean 2-turn (`874.8 / 1018.1 ms`, `tts_stop=0.6 / 0.6 ms`, `"Ask, not!"` / `"ASK NOT!"`)**, `bargein_150ms_m6db[1]` **clean 2-turn (`1012.3 ms`, `tts_stop=0.6 ms`, `"Ask, not!"`)**.
  - `pf_erl_sk20_rel70_rg18` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.18`): **8/10 `ok=True`**, **7/10 sub-1s**, **6/10 clean 2-turn (5/6 sub-1s)**, **1/10 phantom echo turn** (`bargein_150ms_m6db[1]` `ok=False`, `turns=3`, `tts_stop=0.8 ms`, `erl=0.2968`, `conv=False`, leaked `"I don't know thank you for watching I don't know."`), **1/10 drop** (`louder_m6db[1]` `turns=1`, `erl=0.2379`, `conv=False`), **2/10 harmless Turn-2 splits** (`reverb_400ms[0]` `'As'`/`'Stop!'` `576.6 ms`, `bargein_150ms_m12db[1]` `'As'`/`'Not!'` `510.4 ms`), `max_late=0.0 ms`: `louder_m6db[0]` **clean 2-turn sub-1s (`788.7 ms`)**, `reverb_400ms` **2/2 sub-1s (`576.6 / 402.4 ms`)**, `reverb_800ms` **2/2 clean 2-turn (`1120.5 / 529.4 ms`)**, `bargein_150ms_m12db` **2/2 sub-1s (`951.3 / 510.4 ms`, `tts_stop=0.6 / 0.7 ms`)**, `bargein_150ms_m6db[0]` **clean 2-turn sub-1s (`944.0 ms`, `tts_stop=0.7 ms`, `"Ask not!"`)**.
- Honest finding: neither `FLOOR=2.2` nor `RG_ERL_REF=0.18` eliminated `-6 dB` phantoms at `RELEASE=0.7` (both had 1 drop on `louder_m6db` and 1 phantom on `bargein_150ms_m6db` when `aec_converged=False` and `level_erl≈0.295`), so cycle 105's `pf_erl_sk20_rel50_rg16` (**9/10 `ok=True`**, **9/10 sub-1s**, **0/10 phantoms**, 1 drop) remains the cleanest zero-phantom config and `pf_erl_sk20_rel70_rg16` (**10/10 `ok=True`**, **9/10 sub-1s**, 1 phantom) remains the highest `ok=True` config. All `-6 dB` phantoms across cycles 105–107 occurred with `RELEASE=0.7`, `aec_converged=False`, high `level_erl` (`0.17–0.30`), and `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF` unset (`null`). All echo-guard knobs remain opt-in/off by default.
- Next: test `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.14` on `pf_erl_sk20_rel70_rg16` (tightening soft-knee only under high `-6 dB` ERL without hurting `-12 dB`) vs `pf_erl_sk18_rel50_rg16` (`FLOOR=1.8`, `RELEASE=0.5`, `RG_ERL_REF=0.16`, to recover `pf_erl_sk20_rel50_rg16`'s single drop while keeping 0/10 phantoms) in a 20-run real-model verification.
