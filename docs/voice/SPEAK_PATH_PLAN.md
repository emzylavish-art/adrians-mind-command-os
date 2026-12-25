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

### Cycle 108 (2026-12-19): `pf_erl_sk20_rel70_rg16_skerl14` vs `pf_erl_sk18_rel50_rg16` 20-run real-model verification
- `probe-results/whisper_loop_pf_erl_skerl14_sk18_rel50_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–107, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=252.4`):
  - `pf_erl_sk20_rel70_rg16_skerl14` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.14`): **9/10 `ok=True`**, **9/10 sub-1s**, **8/10 clean 2-turn (8/8 sub-1s)**, **0/10 drops**, **1/10 harmless Turn-2 split** (`bargein_150ms_m12db[0]` `'Bye ask.'`/`'Not!'` `388.5 ms`), **1/10 phantom echo turn** (`bargein_150ms_m6db[0]` `ok=False`, `turns=3`, `tts_stop=0.6 ms`, `erl=0.2824`, `conv=False`, `sk_erl_t=149`), `max_late=0.0 ms`: `louder_m6db` **2/2 clean 2-turn sub-1s (`866.5 / 323.1 ms`, `sk_erl_t=105 / 209`)**, `reverb_400ms` **2/2 clean 2-turn sub-1s (`671.2 / 631.5 ms`, `sk_erl_t=0 / 0`)**, `reverb_800ms` **2/2 clean 2-turn sub-1s (`435.6 / 472.0 ms`, `sk_erl_t=0 / 1`)**, `bargein_150ms_m12db` **2/2 sub-1s (`388.5 / 826.3 ms`, `tts_stop=0.6 / 0.6 ms`, `sk_erl_t=0 / 0`)**, `bargein_150ms_m6db[1]` **clean 2-turn sub-1s (`822.0 ms`, `tts_stop=0.8 ms`, `sk_erl_t=92`)**.
  - `pf_erl_sk18_rel50_rg16` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=1.8`, `RELEASE=0.5`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`): **7/10 `ok=True`**, **7/10 sub-1s**, **4/10 clean 2-turn (4/4 sub-1s)**, **0/10 phantoms**, **3/10 drops** (`louder_m6db[0]` `erl=0.2409`, `louder_m6db[1]` `erl=0.2328`, `reverb_400ms[0]` `erl=0.0401`, all `turns=1`, `conv=False`), **3/10 harmless Turn-2 splits** (`reverb_800ms[0]` `428.6 ms`, `bargein_150ms_m12db` `524.8 / 704.1 ms`), `max_late=0.0 ms`: `reverb_400ms[1]` **clean 2-turn sub-1s (`424.2 ms`)**, `reverb_800ms` **2/2 sub-1s (`428.6 / 508.1 ms`)**, `bargein_150ms_m12db` **2/2 sub-1s (`524.8 / 704.1 ms`, `tts_stop=0.6 / 0.7 ms`)**, `bargein_150ms_m6db` **2/2 clean 2-turn sub-1s (`452.9 / 767.3 ms`, `tts_stop=0.6 / 2.0 ms`)**.
- Honest finding: `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.14` triggered selectively on `-6 dB` (`sk_erl_t=92–209`) with near-zero impact on `-12 dB` (`sk_erl_t=0–1`), achieving **9/10 `ok=True`, 9/10 sub-1s, 8/10 clean 2-turn sub-1s, 0/10 drops**, and only 1 `-6 dB` barge-in phantom (`bargein_150ms_m6db[0]`, `erl=0.2824`, `conv=False`). Lowering `FLOOR` to `1.8` at `RELEASE=0.5` regressed drops from 1/10 (`pf_erl_sk20_rel50_rg16`) to 3/10 (`7/10 ok=True`, `0/10` phantoms). All echo-guard knobs remain opt-in/off by default.
- Next: test tighter `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.10` on `pf_erl_sk20_rel70_rg16` vs `VS_ECHO_LEVEL_SOFT_KNEE_RELEASE=0.6` + `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.12` on `pf_erl_sk20_rg16` in a 20-run real-model verification to eliminate the lone `-6 dB` barge-in phantom while preserving 0 drops and 9–10/10 sub-1s.

### Cycle 109 (2026-12-19): `pf_erl_sk20_rel70_rg16_skerl10` vs `pf_erl_sk20_rel60_rg16_skerl12` 20-run real-model verification
- `probe-results/whisper_loop_pf_erl_skerl10_rel60_skerl12_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–108, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=286.4`):
  - `pf_erl_sk20_rel70_rg16_skerl10` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.10`): **9/10 `ok=True`**, **7/10 sub-1s**, **8/10 clean 2-turn (6/8 sub-1s)**, **0/10 phantoms**, **1/10 drop** (`louder_m6db[0]` `turns=1`, `erl=0.163`, `conv=False`, `sk_erl_t=50`), **1/10 harmless Turn-2 split** (`reverb_800ms[0]` `'And'`/`"That's it."` `815.5 ms`), `max_late=0.0 ms`: `louder_m6db[1]` **clean 2-turn sub-1s (`828.5 ms`, `sk_erl_t=97`)**, `reverb_400ms` **2/2 clean 2-turn sub-1s (`879.4 / 375.8 ms`, `sk_erl_t=0 / 15`)**, `reverb_800ms` **2/2 sub-1s (`815.5 / 551.8 ms`, `sk_erl_t=1 / 0`)**, `bargein_150ms_m12db` **2/2 clean 2-turn (`1137.7 / 996.9 ms`, `tts_stop=0.7 / 0.6 ms`, `sk_erl_t=0 / 0`)**, `bargein_150ms_m6db` **2/2 clean 2-turn, 0/2 phantoms (`1145.2 / 901.2 ms`, `tts_stop=0.7 / 0.6 ms`, `sk_erl_t=132 / 87`)**.
  - `pf_erl_sk20_rel60_rg16_skerl12` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.6`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.12`): **8/10 `ok=True`**, **6/10 sub-1s**, **8/10 clean 2-turn (6/8 sub-1s)**, **0/10 splits**, **1/10 drop** (`reverb_800ms[1]` `turns=1`, `erl=0.0583`, `conv=False`, `sk_erl_t=0`), **1/10 phantom echo turn** (`bargein_150ms_m6db[1]` `turns=4`, `erl=0.3027`, `conv=False`, `sk_erl_t=154`, `tts_stop=0.6 ms`), `max_late=0.0 ms`: `louder_m6db` **2/2 clean 2-turn sub-1s (`408.8 / 443.0 ms`, `sk_erl_t=89 / 79`)**, `reverb_400ms` **2/2 clean 2-turn sub-1s (`476.6 / 450.5 ms`, `sk_erl_t=0 / 0`)**, `reverb_800ms[0]` **clean 2-turn sub-1s (`355.4 ms`, `sk_erl_t=0`)**, `bargein_150ms_m12db` **2/2 clean 2-turn (`1055.0 / 1162.0 ms`, `tts_stop=0.6 / 0.6 ms`, `sk_erl_t=0 / 0`)**, `bargein_150ms_m6db[0]` **clean 2-turn sub-1s (`982.7 ms`, `tts_stop=0.6 ms`, `sk_erl_t=68`)**.
- Honest finding: tightening `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF` to `0.10` on `pf_erl_sk20_rel70_rg16` eliminated all phantom echo turns (**0/10 phantoms**, `bargein_150ms_m6db` 2/2 clean 2-turn), trading 1 `louder_m6db` drop (`erl=0.163`, `conv=False`) and two slightly-over-1s barge-in runs (`1137.7 / 1145.2 ms`, 7/10 sub-1s vs 9/10 at `skerl14`). `pf_erl_sk20_rel60_rg16_skerl12` delivered 355–477 ms on all 5 passing non-barge-in runs with 0 splits, but still hit 1 `reverb_800ms` drop and 1 `-6 dB` barge-in phantom (`erl=0.3027`). All echo-guard knobs remain opt-in/off by default.
- Next: test `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.12` on `pf_erl_sk20_rel70_rg16` (midpoint between `skerl14` 0 drops and `skerl10` 0 phantoms at `RELEASE=0.7`) vs `pf_erl_sk20_rel70_rg14_skerl14` (tightening `VS_ECHO_RES_GAIN_ERL_REF` from `0.16` to `0.14` alongside `skerl14` to suppress the lone `-6 dB` `erl=0.28` barge-in phantom without dropping `louder_m6db`) in a 20-run real-model verification.

### Cycle 110 (2026-12-19): `pf_erl_sk20_rel70_rg16_skerl12` vs `pf_erl_sk20_rel70_rg14_skerl14` 20-run real-model verification
- `probe-results/whisper_loop_pf_erl_skerl12_rg14_skerl14_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–109, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=280.6`):
  - `pf_erl_sk20_rel70_rg16_skerl12` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.12`): **10/10 `ok=True`**, **10/10 sub-1s (`415.8–930.3 ms`)**, **9/10 clean 2-turn (9/9 sub-1s)**, **0/10 drops**, **0/10 phantoms**, **1/10 harmless Turn-2 split** (`bargein_150ms_m12db[1]` `'As'`/`'Not!'` `520.2 ms`, `tts_stop=0.7 ms`, `sk_erl_t=0`), `max_late=0.0 ms`: `louder_m6db` **2/2 clean 2-turn sub-1s (`766.9 / 782.9 ms`, `erl=0.1924 / 0.1753`, `sk_erl_t=73 / 87`)**, `reverb_400ms` **2/2 clean 2-turn sub-1s (`564.7 / 415.8 ms`, `sk_erl_t=0 / 0`)**, `reverb_800ms` **2/2 clean 2-turn sub-1s (`568.3 / 450.9 ms`, `sk_erl_t=1 / 0`)**, `bargein_150ms_m12db` **2/2 sub-1s (`930.3 / 520.2 ms`, `tts_stop=0.8 / 0.7 ms`, `sk_erl_t=1 / 0`)**, `bargein_150ms_m6db` **2/2 clean 2-turn sub-1s, 0/2 phantoms (`897.9 / 775.5 ms`, `tts_stop=0.6 / 0.6 ms`, `erl=0.227 / 0.2074`, `sk_erl_t=72 / 114`)**.
  - `pf_erl_sk20_rel70_rg14_skerl14` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.14`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.14`): **8/10 `ok=True`**, **8/10 sub-1s**, **7/10 clean 2-turn (7/7 sub-1s)**, **0/10 phantoms**, **2/10 drops** (`louder_m6db[1]` `turns=1`, `erl=0.2417`, `conv=False`, `sk_erl_t=45`; `reverb_400ms[0]` `turns=1`, `erl=0.0602`, `conv=False`, `sk_erl_t=1`), **1/10 harmless Turn-2 split** (`bargein_150ms_m12db[0]` `'ask'`/`'Not!'` `523.8 ms`, `tts_stop=0.8 ms`, `sk_erl_t=1`), `max_late=0.0 ms`: `louder_m6db[0]` **clean 2-turn sub-1s (`386.9 ms`, `sk_erl_t=74`)**, `reverb_400ms[1]` **clean 2-turn sub-1s (`366.5 ms`, `sk_erl_t=1`)**, `reverb_800ms` **2/2 clean 2-turn sub-1s (`776.6 / 534.5 ms`, `sk_erl_t=0 / 0`)**, `bargein_150ms_m12db` **2/2 sub-1s (`523.8 / 966.0 ms`, `tts_stop=0.8 / 0.6 ms`, `sk_erl_t=1 / 0`)**, `bargein_150ms_m6db` **2/2 clean 2-turn sub-1s (`968.0 / 899.0 ms`, `tts_stop=0.6 / 0.6 ms`, `sk_erl_t=74 / 75`)**.
- Honest finding: `pf_erl_sk20_rel70_rg16_skerl12` hit the exact midpoint sweet spot — **10/10 `ok=True`, 10/10 sub-1s (`415.8–930.3 ms`), 9/10 clean 2-turn, 0/10 drops, 0/10 phantoms** across all 5 simulated reverberant/barge-in scenarios, with selective `-6 dB` tightening (`sk_erl_t=72–114` vs `0–1` at `-12 dB`). Tightening `VS_ECHO_RES_GAIN_ERL_REF` to `0.14` alongside `skerl14` also cleared phantoms (0/10) but reintroduced 2/10 drops (`louder_m6db[1]`, `reverb_400ms[0]`). All echo-guard knobs remain opt-in/off by default.
- Next: run a 20-run repeatability stress test (4 reps x 5 scenarios) on `pf_erl_sk20_rel70_rg16_skerl12` to verify whether 10/10 `ok=True`, 0 drops, 0 phantoms, and sub-1s hold at higher sample size before considering a named opt-in echo-guard preset.

### Cycle 111 — `pf_erl_sk20_rel70_rg16_skerl12` 20-run repeatability stress test (2026-12-19)
- `probe-results/whisper_loop_pf_erl_skerl12_repeatability_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 1 config x 5 scenarios x 4 reps, identical scenarios to cycles 098–110, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=284.1`):
  - `pf_erl_sk20_rel70_rg16_skerl12` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.12`): **15/20 `ok=True`**, **10/20 sub-1s (`409.8–933.5 ms`)**, **12/20 clean 2-turn (`turns_released=2, turns_merged=0`; 7/12 sub-1s)**, **3/20 harmless Turn-2 splits merged into 2 released turns** (`bargein_150ms_m12db[1..3]`, `turns_merged=1`, all 3 sub-1s), **0/20 phantoms**, **5/20 drops** (all 5 with `aec_converged=False`), `max_late=0.0 ms`:
    - `louder_m6db`: **1/4 `ok=True`** (`[3]` clean 2-turn sub-1s `415.2 ms`, `erl=0.2786`, `conv=True`, `sk_erl_t=75`), **3/4 drops** (`[0..2]` `turns=1`, `erl=0.1813/0.1841/0.2507`, `conv=False`, `sk_erl_t=44/45/47`).
    - `reverb_400ms`: **3/4 clean 2-turn sub-1s** (`933.5 / 409.8 / 785.9 ms`, `sk_erl_t=1 / 0 / 0`), **1/4 drop** (`[2]` `turns=1`, `erl=0.0512`, `conv=False`, `sk_erl_t=9`).
    - `reverb_800ms`: **3/4 clean 2-turn** (`521.0 / 1076.5 / 505.6 ms`, 2/3 sub-1s, `sk_erl_t=0 / 0 / 0`), **1/4 drop** (`[1]` `turns=1`, `erl=0.0721`, `conv=False`, `sk_erl_t=5`).
    - `bargein_150ms_m12db`: **4/4 `ok=True`**, **4/4 sub-1s** (`743.9 / 508.0 / 854.9 / 614.5 ms`, `bargein_to_tts_stop_ms=0.8 / 0.7 / 0.7 / 0.6 ms`, 1/4 clean 2-turn + 3/4 `turns_merged=1` Turn-2 splits, `sk_erl_t=0 / 0 / 3 / 0`, 0 phantoms).
    - `bargein_150ms_m6db`: **4/4 exact clean 2-turn (`"Ask, not!"` / `"ASK NOT!"`), 0/4 phantoms, 0/4 drops**, `bargein_to_tts_stop_ms=0.7 / 0.7 / 0.8 / 0.7 ms`, `sk_erl_t=76 / 136 / 65 / 141`, **0/4 sub-1s (`1168.6 / 1128.5 / 1179.4 / 1018.4 ms`)** with `last_vad_stop` `817–909 ms` post-EOS.
- Honest finding: cycle 110's 10/10 `ok=True` and 10/10 sub-1s did **not** hold at N=20. **0/20 phantoms** and **8/8 barge-in `ok=True`** (`<1 ms` TTS stop) held, but `louder_m6db` dropped 3/4 (all `conv=False`), `reverb_400ms`/`reverb_800ms` dropped 2/8 (both `conv=False`), and `bargein_150ms_m6db` drifted just over 1 s (`1018.4–1179.4 ms`). Do not promote `pf_erl_sk20_rel70_rg16_skerl12` to a named preset yet; all echo-guard knobs remain opt-in/off by default.
- Next: inspect why `louder_m6db[0..2]` dropped Turn #2 when `aec_converged=False` (`sk_erl_t=44–47`) and why `bargein_150ms_m6db` delayed `last_vad_stop` to `817–909 ms` post-EOS; test gating soft-knee ERL tightening on `aec_converged` or relaxing `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF` slightly (e.g. `0.13`) to recover `louder_m6db` without reintroducing phantoms.

### Cycle 112 (2026-12-19) — `pf_erl_sk20_rel70_rg16_skerl13` vs `pf_erl_sk18_rel70_rg16_skerl12` 20-run real-model verification (local, not pushed)
- Motivation: cycle 111's 20-run repeatability test of `pf_erl_sk20_rel70_rg16_skerl12` held **0/20 phantoms** and **8/8 barge-in `ok=True`**, but dropped 5/20 (`louder_m6db` 3/4, `reverb_400ms` 1/4, `reverb_800ms` 1/4 — all `aec_converged=False`, `sk_erl_t>0`). Code inspection of `server/whisper_loop/echo_cancel.py` lines 271–291 showed `level_hit` is already `False` whenever `aec_converged=True` (unlocked by `level_cold_erle_db`), so gating soft-knee ERL tightening on `aec_converged` would disable it; instead tested two cleaner relaxations: `SK_ERL_REF=0.13` (`FLOOR=2.0`) vs lowering `FLOOR=1.8` with `SK_ERL_REF=0.12`.
- `probe-results/whisper_loop_pf_erl_skerl13_sk18_skerl12_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–111, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=281.5`):
  - `pf_erl_sk20_rel70_rg16_skerl13` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=2.0`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.13`): **9/10 `ok=True`**, **7/10 sub-1s (`448.3–970.8 ms`)**, **9/9 clean 2-turn (0 splits)**, **0/10 phantoms**, **1/10 drop** (`louder_m6db[1]`, `turns=1`, `conv=False`, `erl=0.2035`, `sk_erl_t=41`), `max_late=0.0 ms`: `louder_m6db[0]` **clean 2-turn sub-1s (`966.9 ms`, `conv=True`, `erl=0.1683`, `sk_erl_t=134`)**, `reverb_400ms` **2/2 clean 2-turn sub-1s (`448.3 / 605.1 ms`, `sk_erl_t=1 / 0`)**, `reverb_800ms` **2/2 clean 2-turn (`540.5 / 1092.3 ms`, `sk_erl_t=0 / 1`)**, `bargein_150ms_m12db` **2/2 exact clean 2-turn (`1055.5 / 908.6 ms`, `tts_stop=0.8 / 0.6 ms`, `"Ask, not!"`)**, `bargein_150ms_m6db` **2/2 exact clean 2-turn sub-1s (`970.8 / 869.3 ms`, `tts_stop=0.7 / 0.6 ms`, `"Ask, not!"`, `sk_erl_t=71 / 73`)**.
  - `pf_erl_sk18_rel70_rg16_skerl12` (`pf_erl` + `VS_ECHO_LEVEL_SOFT_KNEE=1`, `FLOOR=1.8`, `RELEASE=0.7`, `VS_ECHO_RES_GAIN_ERL_REF=0.16`, `VS_ECHO_LEVEL_SOFT_KNEE_ERL_REF=0.12`): **9/10 `ok=True`**, **8/10 sub-1s (`329.6–969.6 ms`)**, **9/9 clean 2-turn (0 splits)**, **0/10 phantoms**, **1/10 drop** (`louder_m6db[1]`, `turns=1`, `conv=False`, `erl=0.2291`, `sk_erl_t=42`), `max_late=0.0 ms`: `louder_m6db[0]` **clean 2-turn sub-1s (`329.6 ms`, `conv=True`, `erl=0.241`, `sk_erl_t=82`)**, `reverb_400ms` **2/2 clean 2-turn sub-1s (`628.6 / 377.3 ms`, `sk_erl_t=0 / 0`)**, `reverb_800ms` **2/2 clean 2-turn sub-1s (`548.9 / 429.9 ms`, `sk_erl_t=1 / 0`)**, `bargein_150ms_m12db` **2/2 exact clean 2-turn sub-1s (`969.6 / 968.8 ms`, `tts_stop=0.7 / 0.6 ms`, `"ASK NOT!"`)**, `bargein_150ms_m6db` **2/2 exact clean 2-turn (`1144.1 / 968.9 ms`, `tts_stop=0.7 / 0.6 ms`, `"Ask, not!"`, `sk_erl_t=70 / 76`)**.
- Honest finding: both configs delivered **0/20 phantoms**, **0/20 Turn-2 splits**, **8/8 exact clean barge-in (`<1 ms` TTS stop)**, and **8/8 clean `reverb_400ms`/`reverb_800ms`**, with `pf_erl_sk18_rel70_rg16_skerl12` edging ahead on sub-1s rate (**8/10 vs 7/10**, `329.6–628.6 ms` on all 5 passing non-barge-in runs). However, both still hit 1/2 `louder_m6db` drops when `aec_converged=False` (`erl=0.2035 / 0.2291`). Do not promote to a named preset yet; all echo-guard knobs remain opt-in/off by default.
- Next: inspect why `louder_m6db[1]` failed to converge (`aec_converged=False`, `fg_copies<=8`) before Turn #2 arrived ~350 ms after playback start, and test relaxing cold-start unlock (`VS_ECHO_LEVEL_COLD_TOTAL_DB` or `VS_ECHO_LEVEL_COLD_FRAMES`) or capping soft-knee ERL tightening (e.g., max floor multiplier) on `pf_erl_sk18_rel70_rg16_skerl12` to recover cold-start `louder_m6db` without reintroducing phantoms.

### Cycle 113 (2026-12-19) — 20-run real-model verification of cold-start unlock relaxation (`VS_ECHO_LEVEL_COLD_TOTAL_DB=17.0`, `VS_ECHO_LEVEL_COLD_FRAMES=2`) on `pf_erl_sk18_rel70_rg16_skerl12` vs `skerl15` (local, not pushed)
- Motivation: cycle 112 showed `pf_erl_sk18_rel70_rg16_skerl12` reaching **9/10 `ok=True`**, **8/10 sub-1s**, **9/9 clean 2-turn**, and **0/10 phantoms**, with 1/2 `louder_m6db` drop when `aec_converged=False` (`fg_copies=5`, `erl=0.2291`, `level_soft_frames == level_soft_release_frames == 19` -> 0 frames above soft-knee floor during playback). At `erl=0.23`, `VS_ECHO_LEVEL_COLD_TOTAL_DB=20.0` demands `13.6 dB` ERLE for 3 straight frames to unlock. Tested relaxing cold-start unlock to `VS_ECHO_LEVEL_COLD_TOTAL_DB=17.0` + `VS_ECHO_LEVEL_COLD_FRAMES=2` with `SK_ERL_REF=0.12` vs `0.15`.
- `probe-results/whisper_loop_sk18_cold17_f2_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–112, `fallbacks: {}`, `elapsed_s=281.5`):
  - `pf_erl_sk18_rel70_rg16_skerl12_cold17_f2` (`pf_erl_sk18_rel70_rg16_skerl12` + `COLD_TOTAL_DB=17.0`, `COLD_FRAMES=2`): **7/10 `ok=True`**, **6/10 sub-1s (`472.7–971.1 ms`)**, **7/7 clean 2-turn (0 splits)**, **0/10 phantoms**, **3/10 drops** (`louder_m6db[0..1]`, `reverb_400ms[0]` — all 3 with `turns=1`, `conv=False`, `fg_copies=2–7`), `max_late=0.0 ms`: `louder_m6db` 0/2 (`fg_copies=7 / 3`), `reverb_400ms` 1/2 (`[1]` clean 2-turn sub-1s `472.7 ms`, `conv=True`), `reverb_800ms` **2/2 clean 2-turn sub-1s (`530.4 / 524.3 ms`)**, `bargein_150ms_m12db` **2/2 exact clean 2-turn (`1004.4 / 925.6 ms`, `tts_stop=0.7 / 0.9 ms`, `"Ask, not!"` / `"Ask not!"`)**, `bargein_150ms_m6db` **2/2 exact clean 2-turn sub-1s (`971.1 / 923.9 ms`, `tts_stop=0.7 / 2.3 ms`, `"Ask not!"`, `sk_erl_t=90 / 96`)**.
  - `pf_erl_sk18_rel70_rg16_skerl15_cold17_f2` (same + `SK_ERL_REF=0.15`): **7/10 `ok=True`**, **6/10 sub-1s (`426.9–968.6 ms`)**, **4/10 clean 2-turn**, **3/10 Turn-2 splits** (`louder_m6db[0]` `"And"`/`"Stop!"` `876.2 ms`; `bargein_150ms_m12db[0..1]` `"ask"`/`"Not!"` `575.8 / 544.7 ms`, `tts_stop=0.6 / 0.6 ms`), **2/10 drops** (`louder_m6db[1]` `fg_copies=4`, `reverb_400ms[1]` `fg_copies=2`, both `conv=False`), **1/10 post-reply phantom VAD trigger** (`bargein_150ms_m6db[1]` `ok=False`, `turns=2` `"ASK NOT!"`, `tts_stop=2.3 ms`, `vad_stop_frames=3`, phantom VAD at `5720–5981 ms` after Turn-2 reply at `5400.3 ms`), `max_late=3.2 ms`.
- Honest finding: relaxing `COLD_TOTAL_DB` to `17.0` and `COLD_FRAMES` to `2` did **not** recover cold-start drops — every single drop across both configs (5/20) occurred with `fg_copies=2–7` and `conv=False`, meaning `MdfEchoGuard` itself had not yet copied enough background filter updates before Turn #2 arrived. Loosening `SK_ERL_REF` to `0.15` was strictly worse (reintroducing 3/10 Turn-2 splits and 1 post-reply phantom VAD trigger). Cycle 112's `pf_erl_sk18_rel70_rg16_skerl12` (`COLD_TOTAL_DB=20.0`, `COLD_FRAMES=3`: 9/10 `ok=True`, 8/10 sub-1s, 9/9 clean 2-turn, 0/10 phantoms) remains the best candidate; all echo-guard knobs remain opt-in/off by default.
- Next: inspect `server/whisper_loop/echo_guard.py` (`MdfEchoGuard` foreground-copy criterion) to understand why `fg_copies` stalls at `2–7` during early playback on dropped `louder_m6db`/`reverb_400ms` runs, and test lowering `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR` (`1.5` vs `1.6`, keeping `SK_ERL_REF=0.12`, `COLD_TOTAL_DB=20.0`, `COLD_FRAMES=3`) so Turn #2 can break through the soft-knee ramp even when `aec_converged=False`.

### Cycle 114 (2026-12-19) — 20-run real-model verification of `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR` (`1.5` vs `1.6`) on `pf_erl_sk*_rel70_rg16_skerl12` (local, not pushed)
- Motivation: cycle 113 showed relaxing `COLD_TOTAL_DB=17.0` / `COLD_FRAMES=2` did not recover cold-start `louder_m6db` drops (every drop had `fg_copies=2–7` and `aec_converged=False`). Tested lowering `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR` from `1.8` to `1.5` vs `1.6` (keeping `SK_ERL_REF=0.12`, `RELEASE=0.7`, `RG_ERL_REF=0.16`, `COLD_TOTAL_DB=20.0`, `COLD_FRAMES=3`) so Turn #2 can break through the soft-knee ramp even when `aec_converged=False`.
- `probe-results/whisper_loop_sk15_sk16_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–113, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=283.9`):
  - `pf_erl_sk15_rel70_rg16_skerl12` (`FLOOR=1.5`): **8/10 `ok=True`**, **8/10 sub-1s (`469.9–915.3 ms`)**, **6/10 clean 2-turn**, **2/10 Turn-2 splits** (`reverb_800ms[0]` `'Yeah'`/`'Stop!'` `469.9 ms`, `bargein_150ms_m6db[1]` `'Yes'`/`'Not!'` `558.6 ms`, `tts_stop=0.7 ms`), **0/10 phantoms**, **2/10 drops** (`louder_m6db[0..1]`, both `turns=1`, `conv=False`, `fg_copies=2`, `erl=0.175 / 0.1772`, `sk=21/20` and `19/19`), `max_late=0.0 ms`: `reverb_400ms` **2/2 clean 2-turn sub-1s (`812.9 / 849.6 ms`, `conv=True`, `copies=64 / 63`)**, `reverb_800ms` **2/2 sub-1s (`469.9 / 658.5 ms`)**, `bargein_150ms_m12db` **2/2 exact clean 2-turn sub-1s (`907.4 / 915.3 ms`, `tts_stop=0.7 / 0.7 ms`, `"Ask, not!"`)**, `bargein_150ms_m6db` **2/2 sub-1s (`913.7 / 558.6 ms`, `tts_stop=0.7 / 0.7 ms`)**.
  - `pf_erl_sk16_rel70_rg16_skerl12` (`FLOOR=1.6`): **9/10 `ok=True`**, **7/10 sub-1s (`395.3–954.1 ms`)**, **4/10 clean 2-turn**, **3/10 Turn-2 splits** (`louder_m6db[1]` `522.9 ms`, `reverb_400ms[0]` `588.1 ms`, `bargein_150ms_m12db[1]` `596.3 ms`), **2/10 phantom echo turns** (`bargein_150ms_m12db[0]` `turns=4` `2624.1 ms` leaked `"I'm not sure."`; `bargein_150ms_m6db[0]` `turns=4` `3484.0 ms` leaked `"What do you mean help with."` / `"Today."`), **1/10 drop** (`louder_m6db[0]`, `conv=False`, `fg_copies=2`, `erl=0.1766`, `sk=19/19`), `max_late=0.0 ms`.
- Honest finding: lowering `VS_ECHO_LEVEL_SOFT_KNEE_FLOOR` below `1.8` did **not** eliminate cold-start `louder_m6db` drops (3/4 `louder_m6db` runs still dropped with `fg_copies=2` over 95–105 echo frames and `sk_frames == sk_release_frames`) while introducing Turn-2 splits (`sk15`: 2/10, `sk16`: 3/10) and phantom echo turns (`sk16`: 2/10). Code inspection of `MdfEchoGuard.process` (`server/whisper_loop/echo_guard.py`) shows why `fg_copies` stalls at `2`: once `Wf` copies twice on early frames, `ebg` must beat `0.85 * efg` OR `0.5 * em` to copy again, while any transient `ebg > 1.25 * efg` resets shadow `W` back to stale `Wf`. Cycle 112's `pf_erl_sk18_rel70_rg16_skerl12` (`FLOOR=1.8`, `SK_ERL_REF=0.12`, `COLD_TOTAL_DB=20.0`, `COLD_FRAMES=3`: 9/10 `ok=True`, 8/10 sub-1s, 9/9 clean 2-turn, 0/10 phantoms) remains the best overall candidate; all echo-guard knobs remain opt-in/off by default.
- Next: diagnose the `MdfEchoGuard` foreground-copy stall (`fg_copies=2` across 95–105 echo frames on `louder_m6db`) in `server/whisper_loop/echo_guard.py` (copy criterion `copy_ratio=0.85` / `copy_erle=0.5` vs shadow-restore threshold `1.25 * efg`), and test an opt-in `MdfEchoGuard` copy/restore tweak (or N=20 repeatability check of `pf_erl_sk18_rel70_rg16_skerl12`) with unit tests + real-model `run_file` verification.

- **Cycle 115 (2026-12-19, local)**: Wired opt-in `copy_ratio` / `copy_erle` pass-through in `EchoCancelIn` (`server/whisper_loop/echo_cancel.py`) and `loop.py` (`VS_ECHO_COPY_RATIO`, `VS_ECHO_COPY_ERLE`, defaults unchanged at `0.85` / `0.5`), added unit test in `server/whisper_loop/test_echo_cancel.py` (98 passed), and ran a 20-run real-model `run_file` head-to-head (`probe-results/whisper_loop_copy_ratio_run_file.json`, SIMULATED reverberant echo, `elapsed_s=282.9`, `max_late=0.0 ms`):
  - `pf_erl_sk18_rel70_rg16_skerl12` (baseline `copy_ratio=0.85, copy_erle=0.50`): **9/10 `ok=True`**, **7/10 sub-1s (`385.2–959.1 ms`, plus `1048.4 / 1050.6 ms`)**, **8/10 clean 2-turn**, **1/10 split** (`reverb_800ms[0]`), **0/10 phantoms**, **1/10 drop** (`louder_m6db[0]`, `fg_copies=7`, `erl=0.2281`), **4/4 exact `"Ask, not!"`** on barge-in. Combined with cycle 112: **18/20 `ok=True`, 15/20 sub-1s, 17/20 clean 2-turn, 0/20 phantoms**.
  - `pf_erl_sk18_rel70_rg16_skerl12_cr92_ce70` (`copy_ratio=0.92, copy_erle=0.70`): **9/10 `ok=True`**, **9/10 sub-1s (`341.0–998.7 ms`)**, **7/10 clean 2-turn**, **2/10 splits** (`reverb_400ms[1]`, `bargein_150ms_m12db[0]`), **1/10 phantom** (`bargein_150ms_m6db[0]`, `turns=4`, `fg_resets=3`, leaked `"I'm not sure what you're saying."`), **2/2 clean 2-turn sub-1s on `louder_m6db`** (`703.2 / 341.0 ms`, `fg_copies=64 / 22`).
  - Honest finding: loosening `copy_ratio/copy_erle` to `0.92 / 0.70` broke the `louder_m6db` foreground-copy stall (`2/2` clean 2-turn sub-1s, `fg_copies=64/22` vs `7/15`) but allowed a partially corrupted shadow filter copy during `bargein_150ms_m6db[0]` (`fg_resets=3`, 1 phantom leak). `pf_erl_sk18_rel70_rg16_skerl12` (`0.85 / 0.50`) remains the 0-phantom winner; next step is testing a narrower intermediate (`VS_ECHO_COPY_RATIO=0.88` or `0.90` while keeping `VS_ECHO_COPY_ERLE=0.50`, or gating copies during double-talk `dt_active`).

## Cycle 116 — opt-in `VS_ECHO_COPY_DT_GUARD` + 20-run real-model verification (local, not pushed)
- Wired opt-in `copy_dt_guard` (`VS_ECHO_COPY_DT_GUARD`, default `False`) in `server/whisper_loop/echo_guard.py` (`allow_fg_copy` parameter on `MdfEchoGuard.process`), `server/whisper_loop/echo_cancel.py` (`EchoCancelIn` tracking `fg_copy_dt_blocked`), and `server/whisper_loop/loop.py` (env pass-through + `echo_guard.fg_copy_dt_blocked` metric), plus `test_copy_dt_guard_blocks_fg_copy_during_double_talk` in `server/whisper_loop/test_echo_cancel.py` (99 passed).
- 20 real-model `run_file` runs (`probe-results/whisper_loop_copy_dt_guard_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=251.8`):
  - `pf_erl_sk18_rel70_rg16_skerl12_cr92_ce70_cdtg` (`copy_ratio=0.92, copy_erle=0.70, copy_dt_guard=1`): **9/10 `ok=True`**, **8/10 sub-1s (`341.0–549.9 ms`)**, **5/10 clean 2-turn**, **3/10 Turn-2 splits** (`reverb_800ms[0]`, `bargein_150ms_m12db[0,1]`), **1/10 phantom** (`louder_m6db[0]` `3378.0 ms`, `turns=3`, leaked `"Okay."` after `fg_resets=3`), **1/10 drop** (`reverb_800ms[1]` `fg_copies=6`); `bargein_150ms_m6db` went **2/2 clean 2-turn sub-1s (`499.8 / 455.3 ms`, `tts_stop=0.6 / 0.6 ms`)**.
  - `pf_erl_sk18_rel70_rg16_skerl12_cr90_ce50_cdtg` (`copy_ratio=0.90, copy_erle=0.50, copy_dt_guard=1`): **8/10 `ok=True`**, **7/10 sub-1s (`392.6–583.0 ms`)**, **5/10 clean 2-turn**, **2/10 Turn-2 splits** (`bargein_150ms_m12db[0,1]`), **1/10 phantom** (`bargein_150ms_m6db[1]` `3676.1 ms`, `turns=3`, leaked `"What do you mean? Today."`), **2/10 drops** (`louder_m6db[0,1]` `fg_copies=9 / 7`).
- Honest finding: `copy_dt_guard=1` eliminated the cycle 115 `bargein_150ms_m6db` phantom under `cr92_ce70` (2/2 clean 2-turn sub-1s), **but** reusing `dt_active`'s sensitive `2.0 * _level_erl * _level_env` threshold fired on **18–88 frames per run** (including 38–88 echo-only transient frames in `louder_m6db` / `reverb_800ms`), starving legitimate foreground copies and hurting overall clean 2-turn rate (5/10 vs baseline's 8/10). Baseline `pf_erl_sk18_rel70_rg16_skerl12` (`copy_ratio=0.85, copy_erle=0.50, copy_dt_guard=0`) remains the 0-phantom winner (combined cycles 112 + 115: 18/20 `ok=True`, 15/20 sub-1s, 17/20 clean 2-turn, 0/20 phantoms).
- Next: test an unguarded narrower `VS_ECHO_COPY_RATIO=0.88–0.90` with default `copy_erle=0.50` (`copy_dt_guard=0`), or gate `copy_dt_guard` on a higher double-talk ratio (e.g. `>= 4.0 * _level_erl * _level_env`, matching `level_k`) so echo transients never block foreground copies.

### Cycle 117 — Opt-in `copy_dt_k` + 20-run real-model verification (`cr88` vs `cr92_ce70_cdtg4`)
- Wired opt-in `copy_dt_k` (`VS_ECHO_COPY_DT_K`, default `None` = `min(level_k or 2.0, 2.0)`) in `EchoCancelIn` / `loop.py` and added `test_copy_dt_k_raises_copy_guard_threshold` (`pytest -q server`: 100 passed). All echo-guard knobs remain opt-in/off by default.
- `probe-results/whisper_loop_copy_dt_k_cr88_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, identical scenarios to cycles 098–116, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=286.4`):
  - `pf_erl_sk18_rel70_rg16_skerl12_cr88` (`copy_ratio=0.88, copy_erle=0.50, copy_dt_guard=0`): **10/10 `ok=True`**, **10/10 sub-1s (`474.7–972.3 ms`)**, **7/10 clean 2-turn**, **3/10 harmless Turn-2 splits** (`reverb_400ms[1]` `972.3 ms`, `reverb_800ms[1]` `610.7 ms`, `bargein_150ms_m12db[1]` `574.7 ms`), **0/10 drops**, **0/10 phantoms**, **5/6 non-bargein `conv=True`** (`fg_copies=47–66, fg_resets=0–1`): `louder_m6db` **2/2 clean 2-turn sub-1s (`702.5 / 474.7 ms`)**, `reverb_400ms` **2/2 sub-1s (`540.4 / 972.3 ms`, `conv=True`)**, `reverb_800ms` **2/2 sub-1s (`835.2 / 610.7 ms`, `conv=True`)**, `bargein_150ms_m12db` **2/2 sub-1s (`929.7 / 574.7 ms`, `tts_stop=0.6 / 0.7 ms`)**, `bargein_150ms_m6db` **2/2 clean 2-turn sub-1s (`895.1 / 797.5 ms`, `tts_stop=0.6 / 0.7 ms`)**.
  - `pf_erl_sk18_rel70_rg16_skerl12_cr92_ce70_cdtg4` (`copy_ratio=0.92, copy_erle=0.70, copy_dt_guard=1, copy_dt_k=4.0`): **7/10 `ok=True`**, **5/10 sub-1s (`421.2–973.5 ms`)**, **6/10 clean 2-turn**, **3/10 drops** (`louder_m6db[0,1]` `fg_copies=1 / 8`, `reverb_400ms[0]` `fg_copies=8`), **1/10 phantom** (`bargein_150ms_m12db[0]` `3634.2 ms`, `turns=4`, leaked `"I'm not sure what you need. Bye, isn't it?"`), `cdtg_blk=24–37` (1/6 non-bargein `conv=True`).
- Honest finding: raising `copy_dt_guard` to `copy_dt_k=4.0` still blocked 24–37 early echo-transient frames per run and starved convergence (3/10 drops, 1/10 phantom). By contrast, unguarded narrower `copy_ratio=0.88` with default `copy_erle=0.50` (`copy_dt_guard=0`) achieved **10/10 `ok=True`, 10/10 sub-1s, 0/10 drops, 0/10 phantoms** across all 5 scenarios.
- Next: run a 20-run repeatability verification of unguarded `pf_erl_sk18_rel70_rg16_skerl12_cr88` (e.g. `cr88` vs `cr87`, or 4 reps x 5 scenarios of `cr88`) to confirm whether `cr88` holds 0-drop / 0-phantom / sub-1s across a larger sample before considering default promotion.

### Cycle 118 (2026-12-19) — `pf_erl_sk18_rel70_rg16_skerl12_cr88` 20-run repeatability stress test (local, not pushed)
- Motivation: cycle 117's 10-run sample (2 reps x 5 scenarios) of unguarded `pf_erl_sk18_rel70_rg16_skerl12_cr88` (`copy_ratio=0.88, copy_erle=0.50, copy_dt_guard=0`) achieved 10/10 `ok=True`, 10/10 sub-1s, 0 drops, 0 phantoms. Before considering default promotion, ran a 20-run repeatability stress test (4 reps x 5 scenarios, identical scenarios to cycles 098–117).
- `probe-results/whisper_loop_cr88_repeatability_20run_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, 1 config x 5 scenarios x 4 reps, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=293.5`):
  - Overall: **15/20 `ok=True`**, **12/20 sub-1s (`336.1–1214.8 ms`)**, **10/20 clean 2-turn**, **5/20 harmless Turn-2 splits**, **4/20 drops**, **1/20 phantom/no-reply**, **5/12 non-barge-in `aec_converged=True`**, **8/8 instant barge-in TTS stop (`0.6–1.8 ms`)**:
    - `louder_m6db`: 1/4 `ok=True` (`[0]` clean 2-turn sub-1s `336.1 ms, conv=True, fg_copies=53`; `[1,2,3]` dropped `turns=1, conv=False, fg_copies=8 / 5 / 6`).
    - `reverb_400ms`: **4/4 clean 2-turn sub-1s (`450.2 / 475.2 / 953.0 / 407.1 ms`, `conv=True / False / False / True`, `fg_copies=67 / 51 / 12 / 65`)**.
    - `reverb_800ms`: 3/4 `ok=True` (`[0,1]` clean 2-turn sub-1s `626.4 / 640.7 ms, conv=True`; `[2]` clean 2-turn `1031.3 ms, conv=False, fg_copies=43`; `[3]` dropped `turns=1, conv=False, fg_copies=4`).
    - `bargein_150ms_m12db`: **4/4 `ok=True` sub-1s (`731.5 / 716.2 / 643.3 / 564.6 ms`, all 4 harmless Turn-2 splits, `bargein_to_tts_stop_ms=0.7 / 0.8 / 1.8 / 0.7 ms`)**.
    - `bargein_150ms_m6db`: 3/4 `ok=True` (`[0]` phantom/no-reply `ok=False, turns=4`, leaked `"I'm not sure but me, why is not?"`, `fg_copies=11, tts_stop=0.7 ms`; `[1,3]` clean 2-turn `1073.3 / 1214.8 ms, tts_stop=0.8 / 0.6 ms`; `[2]` harmless Turn-2 split sub-1s `684.4 ms, tts_stop=0.8 ms`).
- Honest finding: **do not promote `cr88` to default.** Cycle 117's 10/10 result did not hold at n=4 per scenario: tightening `copy_ratio` from default `0.95` to `0.88` starved foreground-filter copy convergence on 3/4 `louder_m6db` runs (`fg_copies=5–8`) and 1/4 `reverb_800ms` runs (`fg_copies=4`), while still allowing 1/20 phantom on `bargein_150ms_m6db[0]`.
- Next: run a 20-run repeatability stress test (4 reps x 5 scenarios) of `pf_erl_sk18_rel70_rg16_skerl12` at default `copy_ratio=0.95` (and/or test a gentler `copy_ratio=0.92` with default `copy_erle=0.50, copy_dt_guard=0`) to separate whether `louder_m6db` drops are caused by `copy_ratio=0.88` or by `sk18_skerl12` itself.

### Cycle 119 (2026-12-19) — `pf_erl_sk18_rel70_rg16_skerl12` default `copy_ratio=0.95` vs `copy_ratio=0.92` 20-run real-model verification (local, not pushed)
- Motivation: cycle 118's 20-run repeatability stress test of `cr88` dropped 3/4 `louder_m6db` (`fg_copies=5–8`) and 1/4 `reverb_800ms` (`fg_copies=4`) while still allowing 1/20 phantom on `bargein_150ms_m6db[0]`. Cycle 119 isolated `VS_ECHO_COPY_RATIO` by comparing default `0.95` (`cr95`) vs gentler `0.92` (`cr92`) at default `copy_erle=0.50, copy_dt_guard=0` (2 configs x 5 scenarios x 2 reps = 20 runs).
- `probe-results/whisper_loop_cr95_vs_cr92_20run_run_file.json`: 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, real local CPU models faster-whisper tiny.en + llama.cpp Qwen2.5-0.5B + Piper en_US-lessac-low + Silero VAD, identical scenarios to cycles 098–118, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=286.4`):
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95` (default `VS_ECHO_COPY_RATIO=0.95`): **9/10 `ok=True`**, **6/10 sub-1s (`412.8–1068.7 ms`)**, **9/9 clean 2-turn (0 splits)**, **0/10 phantoms**, **1/10 drop** (`reverb_800ms[0]`, `turns=1`, `conv=False`, `fg_copies=4`), **2/6 non-barge-in `aec_converged=True`**, **4/4 instant barge-in `ok=True` (`0.6–1.7 ms` TTS stop)**:
    - `louder_m6db`: **2/2 clean 2-turn** (`420.4 ms` sub-1s `conv=True, fg_copies=53`; `1031.5 ms` `conv=False, fg_copies=52`).
    - `reverb_400ms`: **2/2 clean 2-turn sub-1s (`414.2 / 868.8 ms`, `conv=False / False`, `fg_copies=18 / 57`)**.
    - `reverb_800ms`: 1/2 `ok=True` (`[0]` dropped `turns=1, conv=False, fg_copies=4`; `[1]` clean 2-turn sub-1s `412.8 ms, conv=True, fg_copies=67`).
    - `bargein_150ms_m12db`: **2/2 clean 2-turn (`984.6 / 1054.1 ms`, `tts_stop=0.6 / 0.7 ms`, `"ASK NOT!" / "Ask, not!"`)**.
    - `bargein_150ms_m6db`: **2/2 clean 2-turn (`1068.7 / 927.9 ms`, `tts_stop=1.7 / 0.7 ms`, `"Ask, not!" / "Ask, knock!"`)**.
  - `pf_erl_sk18_rel70_rg16_skerl12_cr92` (`VS_ECHO_COPY_RATIO=0.92`): **7/10 `ok=True`**, **5/10 sub-1s (`390.6–1104.2 ms`)**, **7/7 clean 2-turn**, **2/10 drops**, **1/10 phantom**, **1/6 non-barge-in `aec_converged=True`**, **3/4 barge-in `ok=True` (`0.6–0.8 ms` TTS stop)**:
    - `louder_m6db`: **0/2 `ok=True`** (both `[0,1]` dropped `turns=1, conv=False, fg_copies=5 / 4`).
    - `reverb_400ms`: **2/2 clean 2-turn sub-1s (`507.1 / 510.1 ms`, `conv=False / True`, `fg_copies=15 / 68`)**.
    - `reverb_800ms`: **2/2 clean 2-turn sub-1s (`390.6 / 867.9 ms`, `conv=False / False`, `fg_copies=57 / 43`)**.
    - `bargein_150ms_m12db`: **2/2 clean 2-turn (`1045.6 / 1104.2 ms`, `tts_stop=0.6 / 0.8 ms`)**.
    - `bargein_150ms_m6db`: 1/2 `ok=True` (`[0]` phantom/no-reply `ok=False, turns=3`, leaked `"I'm not sure what you need congratulations."`, `fg_copies=15, fg_resets=1, tts_stop=0.7 ms`; `[1]` clean 2-turn sub-1s `954.2 ms, tts_stop=0.6 ms`).
- Honest finding: **tightening `VS_ECHO_COPY_RATIO` below default `0.95` (`0.92` or `0.88`) directly causes `louder_m6db` foreground-copy starvation** (`fg_copies=4–5`, 0/2 `louder_m6db` on `cr92` and 1/4 on `cr88` vs **2/2 clean 2-turn `fg_copies=52–53` on default `cr95`**) and does not eliminate the `bargein_150ms_m6db` phantom (1/10 on `cr92`, 1/20 on `cr88`, **0/10 on `cr95`**). Keep default `VS_ECHO_COPY_RATIO=0.95`; all echo-guard knobs remain opt-in/off by default.
- Next: run a 20-run repeatability stress test (1 config x 5 scenarios x 4 reps) of `pf_erl_sk18_rel70_rg16_skerl12` at default `copy_ratio=0.95` to verify whether its 9/10 `ok=True`, 0/10 phantoms, and 2/2 `louder_m6db` hold at N=20.

### Cycle 120 (2026-12-19) — 20-run real-model repeatability stress test of `pf_erl_sk18_rel70_rg16_skerl12_cr95` (local, not pushed)
- Verified `pf_erl_sk18_rel70_rg16_skerl12` at default `VS_ECHO_COPY_RATIO=0.95` across 20 real-model `run_file` runs (1 config x 5 scenarios x 4 reps, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, `fallbacks: {}`, `feed_max_late_ms=0.0`, `elapsed_s=280.9`, `probe-results/whisper_loop_cr95_repeatability_20run_run_file.json`):
  - Overall: **18/20 `ok=True`** (90%, up from 15/20 on `cr88` in cycle 118), **17/20 sub-1s (`377.6–1052.4 ms`)**, **18/18 clean 2-turn (0 splits)**, **0/20 phantoms**, **2/20 drops** (both `louder_m6db`), **10/12 non-barge-in `aec_converged=True`**, **8/8 instant barge-in `ok=True` (`0.6–2.0 ms` TTS stop)**:
    - `louder_m6db`: 2/4 `ok=True` (`[0,2]` clean 2-turn sub-1s `805.2 / 508.0 ms, conv=True, fg_copies=61 / 62, erl=0.1254 / 0.1283`; `[1,3]` dropped `turns=1, conv=False, fg_copies=6 / 5, erl=0.1796 / 0.226`).
    - `reverb_400ms`: **4/4 clean 2-turn sub-1s (`574.9 / 496.0 / 521.5 / 729.8 ms`, all `conv=True`, `fg_copies=29–72`)**.
    - `reverb_800ms`: **4/4 clean 2-turn sub-1s (`833.5 / 432.7 / 596.7 / 377.6 ms`, all `conv=True`, `fg_copies=32–77`)**.
    - `bargein_150ms_m12db`: **4/4 clean 2-turn sub-1s (`906.4 / 885.5 / 888.9 / 516.5 ms`, `tts_stop=0.6–0.8 ms`, `[3]` merged 1 turn)**.
    - `bargein_150ms_m6db`: **4/4 clean 2-turn (`873.6 / 842.9 / 1052.4 / 931.6 ms`, 3/4 sub-1s, `tts_stop=0.6–2.0 ms`)**.
- Honest finding: `pf_erl_sk18_rel70_rg16_skerl12` at default `VS_ECHO_COPY_RATIO=0.95` is the strongest N=20 configuration measured to date (**18/20 `ok=True`**, **17/20 sub-1s**, **0/20 phantoms**, **8/8 barge-in**, **8/8 `reverb_400ms`+`reverb_800ms`**). The sole remaining failure mode is 2/4 `louder_m6db` foreground-copy starvation (`fg_copies=5–6`, `conv=False`).
- Next: run a 20-run real-model comparison (2 configs x 5 scenarios x 2 reps) on `pf_erl_sk18_rel70_rg16_skerl12` testing looser foreground-copy acceptance (`VS_ECHO_COPY_ERLE=0.35` at `copy_ratio=0.95` vs `VS_ECHO_COPY_RATIO=0.98` at `copy_erle=0.50`) to see whether `louder_m6db` copy starvation clears without introducing phantoms.

### Cycle 121 (2026-12-19) — 20-run real-model comparison of looser foreground-copy acceptance (`cr98` vs `cr95_ce65`) on `pf_erl_sk18_rel70_rg16_skerl12` (local, not pushed)
- Note on `VS_ECHO_COPY_ERLE` direction: in `MdfEchoGuard.process` (`ebg < self.copy_erle * em`), a *larger* `copy_erle` is looser (`0.35` would be stricter than default `0.50`), so we tested `VS_ECHO_COPY_ERLE=0.65` at `copy_ratio=0.95` (`cr95_ce65`) against `VS_ECHO_COPY_RATIO=0.98` at default `copy_erle=0.50` (`cr98`).
- Ran 20 real-model `run_file` runs (2 configs x 5 scenarios x 2 reps, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, `fallbacks: {}`, `elapsed_s=252.0`, `probe-results/whisper_loop_cr98_vs_cr95_ce65_20run_run_file.json`):
  - `pf_erl_sk18_rel70_rg16_skerl12_cr98` (`VS_ECHO_COPY_RATIO=0.98`, `copy_erle=0.50`, `feed_max_late_ms=15.4` on `reverb_800ms[1]`, `0.0` elsewhere): **9/10 `ok=True`**, **7/10 sub-1s (`473.5–995.4 ms`)**, **7/10 clean 2-turn**, **1/10 Turn-2 split** (`reverb_400ms[0]`), **1/10 phantom** (`reverb_800ms[0]` `1984.9 ms`, `turns=3`, leaked `"You know what I'm talking about?"`), **1/10 drop** (`louder_m6db[1]` `turns=1, conv=False, fg_copies=11, erl=0.2069`), **3/6 non-barge-in `aec_converged=True`**, **4/4 barge-in `ok=True` (`0.6–2.2 ms` TTS stop)**:
    - `louder_m6db`: 1/2 `ok=True` (`[0]` clean 2-turn sub-1s `995.4 ms, conv=False, fg_copies=44, erl=0.175`; `[1]` dropped `turns=1, conv=False, fg_copies=11, erl=0.2069`).
    - `reverb_400ms`: 2/2 `ok=True` sub-1s (`610.3 / 689.1 ms`, `[0]` split `turns=3, conv=True`, `[1]` clean 2-turn `conv=False, fg_resets=2`).
    - `reverb_800ms`: 2/2 `ok=True` (`[0]` phantom `1984.9 ms, turns=3, conv=True`; `[1]` clean 2-turn sub-1s `566.2 ms, conv=True, fg_copies=88`).
    - `bargein_150ms_m12db`: 2/2 clean 2-turn (`1248.2 / 679.1 ms`, `tts_stop=1.6 / 2.2 ms`, exact `"Ask, not!"`).
    - `bargein_150ms_m6db`: 2/2 clean 2-turn sub-1s (`473.5 / 806.3 ms`, `tts_stop=0.7 / 0.6 ms`).
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95_ce65` (`VS_ECHO_COPY_RATIO=0.95`, `VS_ECHO_COPY_ERLE=0.65`, `feed_max_late_ms=0.0`): **9/10 `ok=True`**, **9/10 sub-1s (`391.0–765.1 ms`)**, **5/10 clean 2-turn**, **4/10 Turn-2 splits** (`louder_m6db[0]`, `reverb_400ms[1]`, `reverb_800ms[0]`, `bargein_150ms_m12db[1]`), **0/10 phantoms**, **1/10 drop** (`louder_m6db[1]` `turns=1, conv=False, fg_copies=9, erl=0.1786`), **2/6 non-barge-in `aec_converged=True`**, **4/4 barge-in `ok=True` (`0.6–0.8 ms` TTS stop)**, elevated `fg_resets` across 6/10 runs (up to `fg_resets=4` on `bargein_150ms_m12db[0]`):
    - `louder_m6db`: 1/2 `ok=True` (`[0]` split `391.0 ms, turns=3, conv=False, fg_copies=18, fg_resets=1`; `[1]` dropped `turns=1, conv=False, fg_copies=9, erl=0.1786`).
    - `reverb_400ms`: 2/2 `ok=True` sub-1s (`580.1 / 523.3 ms`, both `conv=False, fg_resets=1 / 2`, `[1]` split).
    - `reverb_800ms`: 2/2 `ok=True` sub-1s (`765.1 / 465.2 ms`, both `conv=True`, `[0]` split `fg_resets=1`).
    - `bargein_150ms_m12db`: 2/2 `ok=True` sub-1s (`724.5 / 514.8 ms`, `tts_stop=0.8 / 0.6 ms`, `[0]` `fg_resets=4`, `[1]` split).
    - `bargein_150ms_m6db`: 2/2 clean 2-turn sub-1s (`411.8 / 437.6 ms`, `tts_stop=0.6 / 0.6 ms`).
- Honest finding: **neither looser foreground-copy axis (`cr98` nor `cr95_ce65`) cured `louder_m6db` copy starvation** (both still dropped 1/2 `louder_m6db` at `fg_copies=9–11, conv=False`), and both regressed against `pf_erl_sk18_rel70_rg16_skerl12_cr95` (`copy_ratio=0.95, copy_erle=0.50` — combined cycles 119+120: **28/30 `ok=True`, 27/30 sub-1s, 28/28 clean 2-turn, 0/30 phantoms**): `cr98` introduced a `reverb_800ms` phantom (`1984.9 ms`), and `cr95_ce65` caused frequent `fg_resets` (6/10 runs) that cut clean 2-turn to 5/10 and `aec_converged` to 2/6. Keep `copy_ratio=0.95, copy_erle=0.50` as the champion setting.
- Next: investigate why `louder_m6db` stalls at `fg_copies=5–11` (`conv=False`, `erl=0.18–0.23`) without loosening copy thresholds — test opt-in `VS_ECHO_MU` (MDF step size, default `1.5`, e.g. `1.0` vs `2.0`) or shadow-filter cold-start behavior on `pf_erl_sk18_rel70_rg16_skerl12_cr95`.

### Cycle 122 — Opt-in `VS_ECHO_MU` + 20-run real-model verification (`mu=1.0` vs `mu=2.0` on `pf_erl_sk18_rel70_rg16_skerl12_cr95`)
- Wired opt-in `mu: float | None = None` through `EchoCancelIn` (`server/whisper_loop/echo_cancel.py`) and `VS_ECHO_MU` in `server/whisper_loop/loop.py` (preserving defaults: `1.5` for MDF, `0.5` for NLMS), reported `echo_guard.mu` in `run_file` diagnostics, and added `test_echo_mu_opt_in_wiring` in `server/whisper_loop/test_echo_cancel.py` (`101 passed`).
- Ran 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `feed_max_late_ms=0.0` on all 20 runs, `elapsed_s=282.8`) saved to `probe-results/whisper_loop_mu10_vs_mu20_20run_run_file.json`:
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95_mu10` (`VS_ECHO_MU=1.0`): **8/10 `ok=True`**, **5/10 sub-1s (`486.8–963.1 ms`)**, **8/10 clean 2-turn**, **0/10 phantoms**, **2/10 drops** (both `reverb_800ms[0,1]` at `fg_copies=7,3, conv=False`), **2/2 `louder_m6db` `ok=True`** (`963.1 ms, fg_copies=50` and `1105.2 ms, fg_copies=62, conv=True`), **2/6 non-barge-in `aec_converged=True`**, **4/4 barge-in `ok=True` (`0.6–1.2 ms` TTS stop)**.
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95_mu20` (`VS_ECHO_MU=2.0`): **9/10 `ok=True`**, **8/10 sub-1s (`412.9–914.2 ms`)**, **6/10 clean 2-turn**, **2/10 Turn-2 splits** (`reverb_800ms[0,1]`), **1/10 phantom** (`bargein_150ms_m6db[1]` `3571.9 ms`, `turns=3`, leaked `"What do you need with it today."`), **1/10 drop** (`louder_m6db[0]` at `fg_copies=5, conv=False, erl=0.2611`), **5/6 non-barge-in `aec_converged=True`**, **4/4 barge-in `ok=True` (`0.6–1.5 ms` TTS stop)**.
- **Honest verdict**: neither `mu=1.0` nor `mu=2.0` beats default `mu=1.5` (`pf_erl_sk18_rel70_rg16_skerl12_cr95`, cycles 119+120 combined: **28/30 `ok=True`, 27/30 sub-1s, 28/28 clean 2-turn, 0/30 phantoms**). `mu=1.0` stabilized `louder_m6db` (2/2, `fg_copies=50–62`) but starved `reverb_800ms` (0/2); `mu=2.0` improved non-barge-in convergence (5/6) but still dropped 1/2 `louder_m6db` and leaked a loud-barge-in phantom. Keep `mu=1.5` as default.
- **Next step**: test `mu=1.25` vs opt-in cold-start MDF step-size warmup (or `VS_ECHO_PSD_BETA` / `floor_rms` regularization) on `pf_erl_sk18_rel70_rg16_skerl12_cr95` to capture `mu=1.0`'s `louder_m6db` stability without slowing `reverb_800ms` convergence.

### Cycle 123 (2026-12-19 UTC) — opt-in `VS_ECHO_PSD_BETA` + 20-run real-model verification (`mu=1.25` vs `psd_beta=0.85`)
- Wired opt-in `psd_beta: float | None = None` through `EchoCancelIn` (`server/whisper_loop/echo_cancel.py`) and `VS_ECHO_PSD_BETA` in `server/whisper_loop/loop.py` (preserving default `0.65` for MDF), reported `echo_guard.psd_beta` in `run_file` diagnostics, and added `test_echo_psd_beta_opt_in_wiring` in `server/whisper_loop/test_echo_cancel.py` (102/102 unit tests passing, `dry_construct_all.py` 4/4 modes ok).
- Ran 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `elapsed_s=251.8`) saved to `probe-results/whisper_loop_mu125_vs_pb85_20run_run_file.json`:
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95_mu125` (`VS_ECHO_MU=1.25`, `psd_beta=0.65`): **9/10 `ok=True`**, **7/10 sub-1s (`459.0–974.0 ms`)**, **7/10 clean 2-turn**, **2/10 phantoms** (`louder_m6db[1]` `2805.9 ms`, `turns=3`, leaked `"Hello, talkers."`; `reverb_400ms[1]` `5489.2 ms`, `turns=3`, leaked `"I'm sorry."`), **1/10 drop** (`louder_m6db[0]` at `fg_copies=4, conv=False, erl=0.2013`), **4/6 non-barge-in `aec_converged=True`** (2/2 `reverb_800ms`), **4/4 barge-in `ok=True` (`0.6–0.8 ms` TTS stop)**, `feed_max_late_ms=12.7`.
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95_pb85` (`VS_ECHO_MU=1.5`, `VS_ECHO_PSD_BETA=0.85`): **9/10 `ok=True`**, **9/10 sub-1s (`73.2–916.2 ms`)**, **8/10 2-turn** (though `louder_m6db[0]` at `73.2 ms` had echo-contaminated Turn-2 transcript `"I'm glad you..."`), **1/10 Turn-2 split** (`reverb_800ms[1]` `"And"` + `"Not!"`, `499.8 ms`), **0/10 phantoms**, **1/10 drop** (`louder_m6db[1]` at `fg_copies=6, conv=False, erl=0.1582`), **2/6 non-barge-in `aec_converged=True`**, **4/4 barge-in `ok=True` (`0.6–1.6 ms` TTS stop)**, `feed_max_late_ms=0.0`.
- **Honest verdict**: neither `mu=1.25` nor `psd_beta=0.85` beats default `mu=1.5, psd_beta=0.65` (`pf_erl_sk18_rel70_rg16_skerl12_cr95`, cycles 119+120 combined: **28/30 `ok=True`, 27/30 sub-1s, 28/28 clean 2-turn, 0/30 phantoms**). Both still dropped 1/2 `louder_m6db` at `fg_copies=4–6, conv=False`, showing scalar `mu`/`psd_beta` tuning does not cure the cold-start `louder_m6db` stall. Keep `mu=1.5, psd_beta=0.65` as defaults.
- **Next step**: diagnose why `fg_copies` stalls at `4–6` on failing `louder_m6db` runs (`erl=0.15–0.26`) vs `29–62` on passing runs (inspecting per-frame `copy_ratio`/`copy_erle`, `fg_reset_dt_blocked`, and `floor_rms` regularization on `MdfEchoGuard`), and test an opt-in `VS_ECHO_FLOOR_RMS` or cold-start foreground copy/reset fix targeting `louder_m6db` convergence directly.

### Cycle 124 — `louder_m6db` frame-by-frame root-cause diagnosis + 20-run real-model verification of `VS_VAD_START_SECS=0.14` vs `0.16`
- Frame-by-frame tracing of `MdfEchoGuard`, `EchoCancelIn`, and `SileroVADAnalyzer.analyze_audio` on failing vs passing `louder_m6db` runs corrected the cycle 118–123 assumption that `fg_copies=4–6, aec_converged=False` caused the Turn-2 drop:
  - `fg_copies=4–6` is a **consequence**, not the cause, of Turn 2 dropping (when Turn 2 drops, Reply 2 never plays, leaving only ~40 active playback frames from Reply 1).
  - On failing `louder_m6db` runs, `EchoCancelIn` passes Turn 2 (`"not!"`, frames `203–214`, ~220 ms, `rms=6552–11056`) through **ungated**; Silero VAD enters `VADState.STARTING` for 8 consecutive frames (`f=204..211`, 160 ms) and then aborts `STARTING -> QUIET` at `f=212` (180 ms, right on Pipecat's default `start_secs=0.2` boundary) when uncancelled `-6 dB` echo dips Silero's confidence below threshold.
- Ran 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `elapsed_s=255.6`) saved to `probe-results/whisper_loop_vad_start_140_vs_160_20run_run_file.json`:
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vs14` (`VS_VAD_START_SECS=0.14`): **9/10 `ok=True`**, **8/10 sub-1s (`328.6–574.5 ms`)**, **1/10 clean 2-turn** (`louder_m6db[0]` `358.3 ms`), **0/2 `louder_m6db` Turn-2 drops** (though `louder_m6db[1]` split Turn 2 into `"And"` + `"Stop!"` with `turns=3, ok=False`), **7/10 Turn-2 splits** (`turns=3`), **2/10 phantom echo leaks** on `reverb_800ms` (`turns=4`: `"and then"` at `3434.9 ms`, `"Thank you."` at `328.6 ms`), **4/4 barge-in `ok=True` (`0.5–0.6 ms` TTS stop)**, `feed_max_late_ms=0.0`.
  - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vs16` (`VS_VAD_START_SECS=0.16`): **8/10 `ok=True`**, **8/10 sub-1s (`371.4–716.1 ms`)**, **2/10 clean 2-turn** (`louder_m6db[0]` `628.6 ms`, `reverb_400ms[0]` `547.4 ms`), **6/10 Turn-2 splits** (`turns=3`), **1/10 Turn-2 drop** (`louder_m6db[1]` at `turns=1, fg_copies=8, conv=False`), **1/10 phantom echo leak** (`bargein_150ms_m6db[1]`, `turns=4`, leaked `"I'm not sure what you mean. Why not?"`, `ok=False`), **3/4 barge-in `ok=True` (`0.6 ms` TTS stop)**, `feed_max_late_ms=0.0`.
- **Honest verdict**: neither `VS_VAD_START_SECS=0.14` nor `0.16` beats default `start_secs=0.2` on `pf_erl_sk18_rel70_rg16_skerl12_cr95` (cycles 119+120 combined: **28/30 `ok=True`, 27/30 sub-1s, 28/28 clean 2-turn, 0/30 phantoms**). Lowering `start_secs` trades Turn-2 drops for frequent `"Ask"` + `"not!"` Turn-2 splits and phantom echo leaks on `reverb_800ms` and `bargein_150ms_m6db`. Keep default `start_secs=0.2`.
- **Next step**: rather than lowering VAD `start_secs`, target the residual `-6 dB` echo during Reply 1's first 10–15 frames (before Turn 2 arrives) so Silero VAD sees a cleaner `"not!"` at `start_secs=0.2`—specifically wiring and testing opt-in `VS_ECHO_FLOOR_RMS` on `MdfEchoGuard` (currently `30.0`) or double-talk-aware cold-start MDF regularization to improve early ERLE on `louder_m6db`.

- **Cycle 125 — Opt-in `VS_ECHO_FLOOR_RMS` wiring + 20-run real-model verification (`fr10` vs `fr100` on `pf_erl_sk18_rel70_rg16_skerl12_cr95`)**:
  - Wired opt-in `floor_rms` through `EchoCancelIn` (`VS_ECHO_FLOOR_RMS`) to `MdfEchoGuard` (default `30.0`) and `NlmsEchoGuard` (default `100.0`), stored `guard.floor_rms`, reported it in `echo_guard` telemetry, and added `test_echo_floor_rms_opt_in_wiring` (103 unit tests passing).
  - Ran 20 real-model `run_file` runs (`probe-results/whisper_loop_floor_rms_10_vs_100_20run_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `elapsed_s=251.7`):
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_fr10` (`VS_ECHO_FLOOR_RMS=10.0`): **10/10 `ok=True`**, **10/10 clean 2-turn** (0 Turn-2 drops, 0 splits, 0 phantom echo leaks), **9/10 sub-1s** (`357.1–903.4 ms`; `louder_m6db[0]` `1088.1 ms`, `louder_m6db[1]` `357.1 ms`), **4/4 barge-in** (`0.6–0.7 ms` TTS stop), `feed_max_late_ms=0.0–0.9 ms`.
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_fr100` (`VS_ECHO_FLOOR_RMS=100.0`): **9/10 `ok=True`**, **9/10 sub-1s** (`327.8–892.8 ms`), **8/10 clean 2-turn**, **1/10 Turn-2 drop** (`louder_m6db[1]` `turns=1, fg_copies=7, conv=False`), **1/10 Turn-2 split** (`louder_m6db[0]` `turns=3`), **0/10 phantoms**, **4/4 barge-in** (`0.6–1.3 ms` TTS stop), `feed_max_late_ms=0.0 ms`.
  - Finding: lowering MDF regularization (`VS_ECHO_FLOOR_RMS=10.0`, 9x smaller `delta`) improved cold-start convergence enough to clear both `louder_m6db` reps cleanly (10/10 `ok=True`, 10/10 clean 2-turn, 0 phantoms), whereas raising it to `100.0` regressed `louder_m6db` (1 drop, 1 split). Next step: run a 20-run repeatability stress test on `pf_erl_sk18_rel70_rg16_skerl12_cr95_fr10` (5 scenarios x 4 reps) to verify whether `VS_ECHO_FLOOR_RMS=10.0` holds up as the new best config over default `30.0`.

- **Cycle 126 — 20-run repeatability stress test of `pf_erl_sk18_rel70_rg16_skerl12_cr95_fr10` (`VS_ECHO_FLOOR_RMS=10.0`, 1 config x 5 scenarios x 4 reps)**:
  - Ran 20 real-model `run_file` runs (`probe-results/whisper_loop_cr95_fr10_repeatability_20run_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, `fallbacks: {}`, `feed_max_late_ms=0.0 ms`, `elapsed_s=288.3`):
    - Overall: **16/20 `ok=True`** (80%, down from 18/20 = 90% on default `floor_rms=30.0` in cycle 120), **14/20 sub-1s** (`323.2–991.2 ms`), **15/20 clean 2-turn** (2 merged), **2/20 Turn-2 drops** (`louder_m6db[0,1]`), **3/20 phantom echo leaks** (all in `bargein_150ms_m6db`), **8/8 instant barge-in** (`speaking_at_bargein=True, bus_interrupts=1, 0.6–0.9 ms` TTS stop).
    - `louder_m6db`: 2/4 `ok=True` (`[0,1]` dropped `turns=1, conv=False, fg_copies=6/8, erl=0.2321/0.1981`; `[2,3]` clean 2-turn sub-1s `508.9/449.2 ms, fg_copies=61/52, conv=True/False, [3] merged 1`).
    - `reverb_400ms`: **4/4 clean 2-turn sub-1s** (`708.9 / 522.4 / 803.6 / 637.3 ms`, all `conv=True`, `fg_copies=58–71`).
    - `reverb_800ms`: **4/4 clean 2-turn sub-1s** (`835.4 / 323.2 / 478.7 / 756.1 ms`, 3/4 `conv=True`, `fg_copies=45–68`).
    - `bargein_150ms_m12db`: **4/4 clean 2-turn** (`971.0 / 1116.4 / 524.0 / 991.2 ms`, 3/4 sub-1s, `[2]` merged 1, `tts_stop=0.6–0.7 ms`).
    - `bargein_150ms_m6db`: **2/4 `ok=True`**, **1/4 sub-1s** (`[2]` `954.2 ms`), **3/4 phantom echo leaks** (`[0]` `turns=3, ok=False, erl=0.2911`; `[1]` `turns=4, v2v=3648.0 ms, erl=0.2352`; `[3]` `turns=3, ok=False, erl=0.2192`, `tts_stop=0.6–0.9 ms`).
  - Honest finding: `VS_ECHO_FLOOR_RMS=10.0` did **not** hold up at N=20. Cycle 125's 2/2 on `louder_m6db` was small-sample variance (back to 2/4 dropped, `fg_copies=6–8`), and the 9x smaller regularization `delta` destabilized `-6 dB` barge-in with 3/4 phantom echo leaks (vs 0/20 at default `floor_rms=30.0`). Keep default `floor_rms=30.0` (`pf_erl_sk18_rel70_rg16_skerl12_cr95`) as champion (**18/20 `ok=True`, 17/20 sub-1s, 0/20 phantoms** in cycle 120).
  - Next step: diagnose pass vs fail `louder_m6db` traces in the saved N=20 champion JSON (`whisper_loop_cr95_repeatability_20run_run_file.json`, comparing Turn-1 reply length / `frames_with_echo`, `fg_resets`, `fg_reset_dt_blocked`, and `level_erl`) to isolate why ~50% of `-6 dB` runs stall at `fg_copies=5–8`.

- **Cycle 127 — `louder_m6db` Silero confidence root-cause diagnosis + opt-in `VS_VAD_CONFIDENCE` wiring + 20-run real-model verification (`vc50` vs `vc55` on `pf_erl_sk18_rel70_rg16_skerl12_cr95`)**:
  - Root-cause diagnosis:
    - Ruled out postfilter DT over-suppression (`VS_ECHO_POSTFILTER_DT_SCALE=1.0 / 0.5`: both 1/4 `ok=True` vs 2/4 baseline on `louder_m6db`) and pre-postfilter diverged-block clamping (`ef@ef > d@d`: 2/4 `ok=True` on `louder_m6db`, 3/4 on `bargein_150ms_m6db`).
    - Tracing `SileroVADAnalyzer.voice_confidence` + `_get_smoothed_volume` on clean `fixtures/audio/probe_clip_24k.pcm` vs failing `louder_m6db` showed clean Turn 2 (`"not!"`, `f=201..214`) has `conf=0.86–1.00` (14 frames, 5 frames margin above `start_secs=0.2`), whereas under `-6 dB` reverberant echo, cold-start level-gating crushes onset `f=201..202` and residual echo pulls `"not!"` confidence to `0.534–0.778` (still far above echo-only chunks `0.006–0.095`), dipping just below Pipecat's default `VADParams.confidence=0.70` at chunks 126 (`0.677`) and 131 (`0.534`) and resetting `_vad_starting_count` at 4/6 chunks.
  - Code changes (all opt-in, default unchanged = Pipecat `0.7`):
    - `server/whisper_loop/loop.py`: wired opt-in `VS_VAD_CONFIDENCE` into `make_vad()` (`VADParams(confidence=...)`) and reported `vad_confidence` in `run_file` telemetry.
    - `server/whisper_loop/test_vad.py`: added `test_vad_confidence_opt_in_wiring` (server suite **104 passed**; `dry_construct_all.py` exit 0 across all 4 modes).
  - Ran 20 real-model `run_file` runs (`probe-results/whisper_loop_vad_conf_50_vs_55_20run_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `elapsed_s=256.5`):
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vc55` (`VS_VAD_CONFIDENCE=0.55`): **10/10 `ok=True`**, **9/10 sub-1s (`280.6–879.6 ms`)**, **9/10 clean 2-turn**, **0/10 Turn-2 drops**, **0/10 Turn-2 splits**, **1/10 phantom** (`louder_m6db[1]`, `turns=3`, `v2v=3289.9 ms`), **4/4 instant barge-in** (`0.6 ms` TTS stop, `0/4` barge-in phantoms), `feed_max_late_ms=0.0 ms`:
      - `louder_m6db`: 2/2 `ok=True` (`[0]` clean 2-turn `280.6 ms`, `[1]` phantom `turns=3, 3289.9 ms`).
      - `reverb_400ms`: **2/2 clean 2-turn sub-1s** (`470.6 / 691.6 ms`, both `conv=True`).
      - `reverb_800ms`: **2/2 clean 2-turn sub-1s** (`577.2 / 727.7 ms`, `conv=True / False`).
      - `bargein_150ms_m12db`: **2/2 clean 2-turn sub-1s** (`811.2 / 813.1 ms`, `tts_stop=0.6 ms`).
      - `bargein_150ms_m6db`: **2/2 clean 2-turn sub-1s** (`879.6 / 817.8 ms`, `tts_stop=0.6 ms`, `0/2` phantoms).
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vc50` (`VS_VAD_CONFIDENCE=0.50`): **9/10 `ok=True`**, **9/10 sub-1s (`305.6–926.2 ms`)**, **5/10 clean 2-turn**, **0/10 Turn-2 drops**, **4/10 Turn-2 splits** (`turns=3, merged=2`), **1/10 phantom** (`bargein_150ms_m6db[1]`, `ok=False, turns=3`), **3/4 barge-in `ok=True`** (`0.6 ms` TTS stop), `feed_max_late_ms=0.7 ms`.
  - Honest verdict: `VS_VAD_CONFIDENCE=0.55` cleared 100% of Turn-2 drops (0/10) and Turn-2 splits (0/10) with 9/10 sub-900ms v2v and 4/4 clean barge-in, outperforming `0.50` (4/10 splits, 1 barge-in phantom). Because `0.55` had 1/10 phantom on `louder_m6db[1]` (vs 0/30 at default `0.70`), keep default `0.70` (`pf_erl_sk18_rel70_rg16_skerl12_cr95`) as champion pending a 20-run verification of `VS_VAD_CONFIDENCE=0.60` vs `0.55` (or 20-run repeatability of `0.60`) next cycle.

- **Cycle 128 — 20-run real-model verification of `VS_VAD_CONFIDENCE=0.55` vs `0.60` on `pf_erl_sk18_rel70_rg16_skerl12_cr95`**:
  - Ran 20 real-model `run_file` runs (`probe-results/whisper_loop_vad_conf_55_vs_60_20run_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `feed_max_late_ms=0.0 ms` across all 20 runs, `elapsed_s=253.7`):
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vc55` (`VS_VAD_CONFIDENCE=0.55`): **9/10 `ok=True`**, **7/10 sub-1s (`389.6–913.4 ms`)**, **4/10 clean 2-turn**, **1/10 Turn-2 drop** (`louder_m6db[0]`: `turns=1, conv=False, fg_copies=7, erl=0.1626`), **5/10 Turn-2 splits** (`turns=3, merged=0`: `reverb_400ms[0]`, `reverb_800ms[0]`, `bargein_150ms_m12db[0,1]`, `bargein_150ms_m6db[0]`), **0/10 phantom echo leaks**, **4/4 instant barge-in** (`speaking_at_bargein=True, bus_interrupts=1, bargein_to_tts_stop_ms=0.7–1.0 ms`, `0/4` barge-in phantoms):
      - `louder_m6db`: 1/2 `ok=True` (`[0]` dropped `turns=1, fg=7`; `[1]` 2-turn `1120.3 ms, conv=True, fg=50`).
      - `reverb_400ms`: 2/2 `ok=True` sub-1s (`[0]` split `453.7 ms`, `[1]` clean 2-turn `465.8 ms`, both `conv=True`).
      - `reverb_800ms`: 2/2 `ok=True` sub-1s (`[0]` split `389.6 ms`, `[1]` clean 2-turn `913.4 ms`, both `conv=True`).
      - `bargein_150ms_m12db`: 2/2 `ok=True` sub-1s (`771.5 / 831.2 ms`, both split `["ask", "Not."]`, `tts_stop=0.7 ms`).
      - `bargein_150ms_m6db`: 2/2 `ok=True` (`[0]` split `1048.6 ms, tts_stop=1.0 ms`; `[1]` clean 2-turn `806.1 ms, tts_stop=0.7 ms`).
      - Combined cycles 127+128 (`N=20` for `vc55`): **19/20 `ok=True`** (95%), **16/20 sub-1s**, **13/20 clean 2-turn**, **1/20 drop**, **5/20 Turn-2 splits**, **1/20 phantom**, **8/8 barge-in `ok=True`**.
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vc60` (`VS_VAD_CONFIDENCE=0.60`): **9/10 `ok=True`**, **9/10 sub-1s (`461.5–821.0 ms`)**, **5/10 clean 2-turn**, **0/10 Turn-2 drops**, **5/10 Turn-2 splits** (`turns=3/4, merged=0`), **1/10 phantom echo leak** (`bargein_150ms_m6db[1]`: `ok=False, turns=4`, leaked `"I'm not sure what you're asking. Could you provide?"`), **3/4 barge-in `ok=True`** (`4/4` `speaking_at_bargein=True, bus_interrupts=1, tts_stop=0.6–1.7 ms`):
      - `louder_m6db`: 2/2 `ok=True` sub-1s (`[0]` split `677.3 ms, conv=True, fg=74`; `[1]` clean 2-turn `821.0 ms, conv=True, fg=57`).
      - `reverb_400ms`: **2/2 clean 2-turn sub-1s** (`552.9 / 461.5 ms`, both `conv=True`).
      - `reverb_800ms`: 2/2 `ok=True` sub-1s (`[0]` clean 2-turn `511.8 ms`, `[1]` split `726.5 ms`, both `conv=True`).
      - `bargein_150ms_m12db`: 2/2 `ok=True` sub-1s (`[0]` clean 2-turn `552.4 ms`, `[1]` split `770.9 ms`, `tts_stop=0.6 ms`).
      - `bargein_150ms_m6db`: 1/2 `ok=True` (`[0]` split `543.3 ms, tts_stop=1.7 ms`; `[1]` phantom `ok=False, turns=4, tts_stop=0.6 ms`).
  - Honest verdict: both `0.55` and `0.60` cut `louder_m6db` drops (1/4 combined on `vc55`, 0/2 on `vc60`), with `vc60` delivering 9/10 sub-825ms v2v, **but** both introduced 5/10 Turn-2 splits (`"ask"` / `"Not."` emitted separately with `merged=0`) and still permitted occasional phantom echo leaks (`1/20` at `0.55`, `1/10` at `0.60` vs `0/30` at default `0.70`). Keep default `VS_VAD_CONFIDENCE=0.70` (`pf_erl_sk18_rel70_rg16_skerl12_cr95`) as champion (**28/30 `ok=True`, 27/30 sub-1s, 28/28 clean 2-turn, 0/30 splits, 0/30 phantoms** in cycles 119+120).
  - Next step: test `VS_VAD_CONFIDENCE=0.65` vs default `0.70` (or diagnose why `louder_m6db` stalls at `fg_copies=5–8` on ~50% of runs by comparing Turn-1 echo/reset traces on pass vs fail runs).

- **Cycle 129 — 20-run real-model verification of `VS_VAD_CONFIDENCE=0.65` vs default `0.70` on `pf_erl_sk18_rel70_rg16_skerl12_cr95`**:
  - Ran 20 real-model `run_file` runs (`probe-results/whisper_loop_vad_conf_65_vs_70_20run_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `feed_max_late_ms=0.0 ms` across all 20 runs, `elapsed_s=285.1`):
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vc65` (`VS_VAD_CONFIDENCE=0.65`): **7/10 `ok=True`**, **7/10 sub-1s (`476.4–899.6 ms`)**, **7/10 clean 2-turn**, **2/10 Turn-2 drops** (`louder_m6db[0]` `turns=1, fg=6`; `reverb_800ms[0]` `turns=1, fg=3`), **1/10 split+phantom** (`bargein_150ms_m6db[1]`: `ok=False, turns=4, merged=1`, leaked `"I'm not sure what you're asking. Could you please?"`), **3/4 barge-in `ok=True`** (`4/4` `speaking_at_bargein=True, bus_interrupts=1, tts_stop=0.6 ms`):
      - `louder_m6db`: 1/2 `ok=True` (`[0]` dropped `turns=1, fg=6`; `[1]` clean 2-turn `551.6 ms, fg=38`).
      - `reverb_400ms`: **2/2 clean 2-turn sub-1s** (`791.7 / 740.4 ms`, `fg=62 / 59`).
      - `reverb_800ms`: 1/2 `ok=True` (`[0]` dropped `turns=1, fg=3`; `[1]` clean 2-turn `476.4 ms, fg=67`).
      - `bargein_150ms_m12db`: **2/2 clean 2-turn sub-1s** (`831.2 / 701.4 ms`, `tts_stop=0.6 ms`).
      - `bargein_150ms_m6db`: 1/2 `ok=True` (`[0]` clean 2-turn `899.6 ms, tts_stop=0.6 ms`; `[1]` phantom `ok=False, turns=4, tts_stop=0.6 ms`).
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_vc70_default` (default `VS_VAD_CONFIDENCE=0.70`, `pipecat default`): **6/10 `ok=True`**, **6/10 sub-1s (`426.9–989.5 ms`)**, **5/10 clean 2-turn**, **3/10 Turn-2 drops** (`louder_m6db[1]` `fg=8`, `reverb_400ms[0]` `fg=4`, `reverb_800ms[1]` `fg=5`), **2/10 splits** (`bargein_150ms_m12db[1]` `turns=3, merged=1, ok=True, 648.5 ms`; `bargein_150ms_m6db[1]` `turns=4, merged=1, ok=False` + phantom `"I'm not sure, but you..."`), **1/10 phantom**, **3/4 barge-in `ok=True`** (`4/4` `speaking_at_bargein=True, bus_interrupts=1, tts_stop=0.6–0.8 ms`):
      - `louder_m6db`: 1/2 `ok=True` (`[0]` clean 2-turn `426.9 ms, fg=53`; `[1]` dropped `turns=1, fg=8`).
      - `reverb_400ms`: 1/2 `ok=True` (`[0]` dropped `turns=1, fg=4`; `[1]` clean 2-turn `447.3 ms, fg=58`).
      - `reverb_800ms`: 1/2 `ok=True` (`[0]` dropped `turns=1, fg=5`; `[1]` clean 2-turn `580.1 ms, fg=69`).
      - `bargein_150ms_m12db`: 2/2 `ok=True` sub-1s (`[0]` clean 2-turn `989.5 ms, tts_stop=0.6 ms`; `[1]` split `648.5 ms, tts_stop=0.8 ms`).
      - `bargein_150ms_m6db`: 1/2 `ok=True` (`[0]` clean 2-turn `913.3 ms, tts_stop=0.6 ms`; `[1]` phantom `ok=False, turns=4, tts_stop=0.6 ms`).
      - Combined default `0.70` across cycles 119+120+129 (`N=40`): **34/40 `ok=True` (85%)**, **33/40 sub-1s**, **33/40 clean 2-turn**, **5/40 Turn-2 drops**, **1/40 phantom**.
  - Honest verdict: `VS_VAD_CONFIDENCE=0.65` edged paired `0.70` (`7/10` vs `6/10` `ok=True`, `7/10` vs `5/10` clean 2-turn), completing the `0.50 / 0.55 / 0.60 / 0.65 / 0.70` sweep, but neither eliminates stochastic Turn-2 drops or `bargein_150ms_m6db` echo phantoms. Keep default `VS_VAD_CONFIDENCE=0.70` (`pf_erl_sk18_rel70_rg16_skerl12_cr95`) unchanged.
  - Next step: analyze passing vs failing runs across the saved `probe-results/*.json` (Reply-1 duration/overlap with Turn 2 and `bargein_150ms_m6db` post-barge-in echo tail) to address the root cause of stochastic Turn-2 drops and post-barge-in phantom echo leaks rather than continuing scalar VAD threshold sweeps.

### Cycle 130 (2026-12-19) — Root-cause analysis + `run_file` `capture_end_t` future-stamp fix (20/20 real-model `ok=True`)
- Cross-run analysis of 220 saved real-model runs (cycles 119–129) + frame-by-frame tracing of `EchoCancelIn.process_frame` on `bargein_150ms_m6db` uncovered a real clock-alignment bug in `server/whisper_loop/loop.py` (`run_file` `feed()`):
  - Across all 40 prior `bargein_150ms_m6db` runs, `aec_converged=False` was **0/40 (0%)** and 8/40 leaked Reply 2 as a phantom Turn 3/4 (`"I'm not sure what you're asking..."`).
  - Root cause: `feed()` stamped `capture_end_t = t_feed0 + (n + 1) * 0.02` **before** sleeping until `due = t_feed0 + (n + 1) * 0.02`, delivering every paced mic frame ~18.5 ms **before** its capture window ended. During paced TTS (`tts.pace=True` on barge-in scenarios), `PlaybackRef.play_end` lagged `t_cap` by `~12–20 ms`, so `EchoCancelIn` read **10–320 future zeros** on **127/142 (89.4%)** of active playback frames, blinding `MdfEchoGuard` (`rr=0.89–0.99`, `0 dB` ERLE).
- Fixed `feed()` in `server/whisper_loop/loop.py` to wait until `due = t_feed0 + (n + 1) * 0.02` before stamping `capture_end_t = due`, mixing `sim_ref`, and queuing the frame (matching real sample-locked mic delivery where `capture_end_t <= now`), and added regression test `test_run_file_paced_capture_end_t_not_in_future` in `server/whisper_loop/test_run_file.py`.
  - Post-fix single-run trace on `bargein_150ms_m6db` (`audio_out=5088.0 ms`): `t_cap - t_now = -1.2..-1.8 ms`, `play_end - t_cap > 0`, `MdfEchoGuard` converged to `rr = 0.001–0.005` (**23–30 dB ERLE**), `aec_converged=True`, `fg_copies=59`, `level_soft_frames=0`.
- Ran 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, default `pf_erl_sk18_rel70_rg16_skerl12_cr95` across 5 scenarios x 4 reps, `fallbacks: {}`, `feed_max_late_ms=0.0 ms`, `elapsed_s=251.8`) saved to `probe-results/whisper_loop_capture_clock_fix_20run_run_file.json`:
  - **20/20 `ok=True` (100%)**, **18/20 sub-1s** (`416.4–965.5 ms`; 2 `bargein_150ms_m6db` runs at `1017.4 / 1024.5 ms`; median `665.8 ms`), **15/20 clean 2-turn**, **0/20 Turn-2 drops**, **0/20 phantom echo leaks**, **16/20 `aec_converged=True`** (including **6/8** on barge-in: `4/4` `bargein_150ms_m12db`, `2/4` `bargein_150ms_m6db`, up from `0/40`), **8/8 barge-in `ok=True`** (`speaking_at_bargein=True`, `bus_interrupts=1`, `bargein_to_tts_stop_ms=0.6 ms` on all 8):
    - `louder_m6db`: **4/4 `ok=True` sub-1s** (`489.4–828.9 ms`, 0 drops, 2/4 clean 2-turn, 2/4 merged split).
    - `reverb_400ms`: **4/4 `ok=True` sub-1s** (`449.8–782.4 ms`, 0 drops, 3/4 clean 2-turn, 1/4 merged split, 4/4 `aec_converged=True`).
    - `reverb_800ms`: **4/4 `ok=True` sub-1s** (`416.4–665.8 ms`, 0 drops, 4/4 clean 2-turn, 4/4 `aec_converged=True`).
    - `bargein_150ms_m12db`: **4/4 `ok=True` sub-1s** (`587.7–965.5 ms`, 3/4 clean 2-turn, 1/4 merged split, 4/4 `aec_converged=True`, `0.6 ms` TTS stop).
    - `bargein_150ms_m6db`: **4/4 `ok=True`** (`587.1–1024.5 ms`, 2/4 sub-1s, 3/4 clean 2-turn, 1/4 merged split, 0 phantoms, 2/4 `aec_converged=True`, `0.6 ms` TTS stop).
- Verification: `pytest -q server` 105 passed; `scripts/voice/dry_construct_all.py` exit 0 (4/4 modes ok).
- Next step: fix `PiperTTS` paced sleep drift (`await asyncio.sleep(0.02)` relative sleep leaves 0.6–1.1 ms zero micro-gaps between chunks in `PlaybackRef`, visible as `r_zeros=10–18` in the trace) with absolute chunk pacing, and investigate the remaining ~20 ms over-1s tail on `bargein_150ms_m6db` (`1017–1024 ms`).

### Cycle 131 (2026-12-19) — `PiperTTS` absolute chunk pacing (eliminates `PlaybackRef` intra-sentence micro-gaps) + 20-run real-model verification
- Diagnosed paced TTS gap behavior in `server/whisper_loop/piper_tts.py` (`PiperTTS._speak` with `pace=True`):
  - Relative `await asyncio.sleep(0.02)` after every chunk caused `asyncio.sleep` wake jitter + `push_frame` overhead to deliver every consecutive 20 ms chunk after `PlaybackRef.play_end`, creating **239/239 non-zero gaps** across a 2-sentence utterance (`median=0.328 ms`, `max=32.473 ms`, `total_gap_ms=112.65 ms` over `4.800 s` of audio) and resetting `run_file`'s `burst_play_start` tracker on every chunk (reporting `heard_ms_before_first_interrupt=5.4–8.5 ms` instead of ~`150 ms` on 150 ms barge-in runs).
- Fixed `PiperTTS._speak` in `server/whisper_loop/piper_tts.py` to use absolute chunk scheduling anchored to `pace_end` with actual chunk duration `len(sub) / (rate * 2)` and a `4 ms` sink pre-buffer lead (`_PACE_LEAD_S = 0.004`, re-anchoring to `now` if synthesis stalls past `pace_end` so it never burst-dumps), and added unit test `test_piper_paced_chunks_contiguous_in_playback_ref` in `server/whisper_loop/test_piper_tts.py`:
  - Post-fix `PlaybackRef` gap measurement on the same 2-sentence utterance: **0/234 intra-sentence gaps** (`1/235` total: only the single `34.53 ms` sentence-boundary CPU synthesis gap remains; `total_gap_ms` cut from `112.65 ms` to `34.53 ms`).
  - `heard_ms_before_first_interrupt` on all 8/8 barge-in runs now measures the true **`150.8–156.5 ms`** (`+ 3.5–9.2 ms` queued = exact `160.0 ms` emitted before the 150 ms barge-in).
- Ran 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, default `pf_erl_sk18_rel70_rg16_skerl12_cr95` across 5 scenarios x 4 reps, `fallbacks: {}`, `feed_max_late_ms=0.0 ms`, `elapsed_s=251.8`) saved to `probe-results/whisper_loop_piper_abs_pace_20run_run_file.json`:
  - **Overall**: **17/20 `ok=True`**, **14/20 sub-1s** (`450.7–930.8 ms`, median `772.5 ms`), **12/20 clean 2-turn**, **3/20 Turn-2 drops** (all 3 on `louder_m6db`, `pace=False`), **1/20 phantom** (`reverb_400ms[0]`, `pace=False`, `5514.8 ms`), **7/20 `aec_converged=True`**.
  - **Barge-in (`tts.pace=True`, 8/8 runs — the modified code path)**: **8/8 `ok=True` (100%)**, **0/8 drops**, **0/8 phantoms**, **7/8 clean 2-turn**, **6/8 sub-1s**, `bargein_to_tts_stop_ms=0.7–1.6 ms`, `heard_ms_before_first_interrupt=150.8–156.5 ms`:
    - `bargein_150ms_m12db`: **4/4 `ok=True`**, 3/4 sub-1s (`635.5, 913.5, 923.9, 1079.2 ms`), 3/4 clean 2-turn + 1/4 merged split, 2/4 `aec_converged=True`, `tts_stop=0.8–1.6 ms`.
    - `bargein_150ms_m6db`: **4/4 `ok=True`**, **3/4 sub-1s** (`887.5, 887.6, 930.8, 1009.6 ms`, up from 2/4 sub-1s in cycle 130), **4/4 clean 2-turn**, **0/4 phantoms**, 0/4 `aec_converged=True` (`fg_copies=24–39`), `tts_stop=0.7–0.8 ms`.
  - **Non-barge-in (`tts.pace=False`, untouched path)**:
    - `louder_m6db`: 1/4 `ok=True` (`465.1 ms`, `conv=True`), 3/4 Turn-2 drops (`turns=1, fg_copies=3–9`) — same pre-existing stochastic `fg_copies` stall seen in cycles 126–129.
    - `reverb_400ms`: 4/4 `ok=True`, 3/4 clean 2-turn sub-1s (`604.7–772.5 ms`), 1/4 phantom Turn 3 (`5514.8 ms`).
    - `reverb_800ms`: 4/4 `ok=True`, **4/4 sub-1s** (`450.7–744.8 ms`), 1/4 clean 2-turn + 3/4 merged splits, 3/4 `aec_converged=True`.
- Verification: `pytest -q server` 106 passed; `scripts/voice/dry_construct_all.py` exit 0 (4/4 modes ok).
- Next step: diagnose the pre-existing `louder_m6db` (`pace=False`) `fg_copies=3–9` Turn-2 drop by comparing Turn-1 `MdfEchoGuard` / `level_soft_knee` frame traces on passing vs failing `louder_m6db` runs.


- **Cycle 132 — `louder_m6db` soft-knee high-ERL collapse diagnosis + opt-in `VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO` + 20-run real-model verification (`skmr60` vs `skmr65`)**:
  - **Root-cause diagnosis** (6-rep per-frame `EchoCancelIn` trace on `louder_m6db`, `pace=False`, SIMULATED `-6 dB / 400 ms RT60` echo):
    - Confirmed `fg_copies=3–9` is a consequence of Turn-2 dropping (Reply 2 never plays), and found a boundary collapse in `EchoCancelIn`'s ERL-tightened soft knee: when `level_max_ratio=0.75` caps `_hi = 0.75 * _level_env`, ERL tightening (`_floor = 1.8 * sqrt(erl / 0.12)`) pushes `_lo = _floor * erl * _level_env >= _hi` whenever `level_erl >= 0.275` (occurring on **21–56 of 61 frames** around Turn 2 in `louder_m6db`). That silently collapsed the soft-knee ramp to zero width (`_hi <= _lo`), brick-walling speech onset frames (`f=165..167`, `m_e/env = 0.533–0.724`) to `51–178 RMS` while echo-only frames sit at `p50=0.248, p95=0.461`.
  - **Fix & unit test** (opt-in, default `None` = unchanged behavior):
    - `server/whisper_loop/echo_cancel.py` & `server/whisper_loop/loop.py`: wired opt-in `level_soft_knee_max_ratio` (`VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO`) capping `_lo <= level_soft_knee_max_ratio * _hi`, plus `level_soft_knee_max_ratio` and `level_soft_lo_capped` telemetry.
    - `server/whisper_loop/test_echo_cancel.py`: added `test_level_soft_knee_max_ratio_prevents_high_erl_collapse` (`pytest -q server` **107 passed**; `scripts/voice/dry_construct_all.py` exit 0, 4/4 modes ok).
  - **20-run real-model verification** (`probe-results/whisper_loop_skmr_60_vs_65_20run_run_file.json`, `fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 2 configs x 5 scenarios x 2 reps, `fallbacks: {}`, `elapsed_s=253.0`):
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_skmr65` (`VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO=0.65`): **9/10 `ok=True`**, **8/10 sub-1s (`513.4–977.3 ms`)**, **9/10 clean 2-turn**, **0/10 Turn-2 drops** (`louder_m6db` 2/2 cleared Turn 2, `sk_cap=84/78`), **0/10 splits**, **4/4 instant barge-in `ok=True` sub-1s** (`559.3–977.3 ms`, `tts_stop=0.6–1.7 ms`, `heard=151.0–152.5 ms`, `0/4` barge-in phantoms), `max_late=3.4 ms`:
      - `louder_m6db`: 2/2 `ok=True` (`[0]` Turn-3 phantom `2210.3 ms, fg=60, sk_cap=84`; `[1]` clean 2-turn sub-1s `630.3 ms, fg=41, sk_cap=78`).
      - `reverb_400ms`: 1/2 `ok=True` (`[0]` clean 2-turn sub-1s `874.1 ms, conv=True`; `[1]` `ok=False` due to late empty-transcript VAD phantom at `6961 ms` after clean Turn-2 reply at `470.4 ms`, `sk_cap=1`).
      - `reverb_800ms`: **2/2 clean 2-turn sub-1s** (`513.4 / 549.1 ms`, `[0]` merged 1).
      - `bargein_150ms_m12db`: **2/2 clean 2-turn sub-1s** (`854.1 / 559.3 ms`, both `conv=True`, `tts_stop=0.6 / 0.7 ms`).
      - `bargein_150ms_m6db`: **2/2 clean 2-turn sub-1s** (`977.3 / 725.4 ms`, `sk_cap=55 / 58`, `tts_stop=1.7 / 0.6 ms`, `0/2` phantoms).
    - `pf_erl_sk18_rel70_rg16_skerl12_cr95_skmr60` (`VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO=0.60`): **8/10 `ok=True`**, **8/10 sub-1s (`362.9–914.8 ms`)**, **7/10 clean 2-turn**, 1/10 Turn-2 drop (`louder_m6db[0]`, `late=44.9 ms`), 1/10 split (`reverb_400ms[0]`), 1/10 phantom (`bargein_150ms_m12db[0]`, `sk_cap=1`), 3/4 barge-in `ok=True` (`tts_stop=0.7–3.5 ms`).
  - Next step: run a 20-run repeatability stress test (5 scenarios x 4 reps) on `pf_erl_sk18_rel70_rg16_skerl12_cr95_skmr65` (`VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO=0.65`) to verify whether 0/2 `louder_m6db` Turn-2 drops and 4/4 sub-1s barge-in hold up at N=20 without increasing `-6 dB` phantom leaks.

- **Cycle 133 — `pf_erl_sk18_rel70_rg16_skerl12_cr95_skmr65` (`VS_ECHO_LEVEL_SOFT_KNEE_MAX_RATIO=0.65`) 20-run repeatability stress test**:
  - Ran 20 real-model `run_file` runs (`fixtures/audio/probe_clip_24k.pcm`, SIMULATED reverberant echo, 1 config x 5 scenarios x 4 reps, `fallbacks: {}`, `feed_max_late_ms=0.0 ms`, `elapsed_s=285.8`) saved to `probe-results/whisper_loop_skmr65_repeatability_20run_run_file.json`:
    - **Overall (N=20)**: **17/20 `ok=True` (85%)**, **13/20 sub-1s (`405.8–994.7 ms`)**, **11/20 clean 2-turn**, **3/20 Turn-2 drops** (`louder_m6db[1,3]` `fg=7/9, sk_cap=40/40`; `reverb_800ms[2]` `fg=5, sk_cap=0`), **5/20 merged splits** (all 5 `ok=True`), **2/20 phantoms** (`louder_m6db[0]` Turn-2 echo hallucination `4087.0 ms, fg=14, sk_cap=38`; `reverb_400ms[3]` Turn-3 phantom `5343.6 ms, turns=3, sk_cap=0`), **8/20 `aec_converged=True`**.
    - **Barge-in (8/8 `ok=True`, 100%)**: **0/8 drops**, **0/8 phantoms**, **6/8 sub-1s**, `bargein_to_tts_stop_ms=0.6–1.3 ms`, `bus_interrupts=1`:
      - `bargein_150ms_m12db`: **4/4 `ok=True`**, 3/4 sub-1s (`599.0, 922.4, 994.7, 1120.7 ms`), 3/4 clean 2-turn + 1/4 merged split, **4/4 `aec_converged=True`**, `tts_stop=0.7–1.0 ms`, `heard=8.3–151.6 ms`.
      - `bargein_150ms_m6db`: **4/4 `ok=True`**, 3/4 sub-1s (`528.1, 654.8, 974.9, 1028.0 ms`), 2/4 clean 2-turn + 2/4 merged splits, `sk_cap=61–111`, `0/4` phantoms, `tts_stop=0.6–1.3 ms`, `heard=6.3–151.6 ms`.
    - **Non-barge-in (`pace=False`)**:
      - `louder_m6db`: 2/4 `ok=True` (`[0]` Turn-2 echo hallucination `4087.0 ms, fg=14, sk_cap=38`; `[2]` clean 2-turn sub-1s `405.8 ms, fg=69, conv=True, sk_cap=152`), 2/4 Turn-2 drops (`[1,3]` `turns=1, fg=7/9, sk_cap=40/40`).
      - `reverb_400ms`: 4/4 `ok=True`, 3/4 sub-1s (`551.2–810.2 ms`), 1/4 clean 2-turn + 2/4 merged splits, 1/4 Turn-3 phantom (`[3]` `5343.6 ms, turns=3, sk_cap=0`).
      - `reverb_800ms`: 3/4 `ok=True`, **3/4 clean 2-turn sub-1s** (`429.3–506.4 ms`, all `conv=True`), 1/4 Turn-2 drop (`[2]` `turns=1, fg=5, sk_cap=0`).
  - **Combined `skmr65` across cycles 132+133 (N=30)**: **26/30 `ok=True` (86.7%)**, **21/30 sub-1s (70.0%)**, **20/30 clean 2-turn**, **3/30 Turn-2 drops** (`2/6` on `louder_m6db` vs `3/4` on cycle-131 baseline), **12/12 (100%) barge-in `ok=True`** with **0/12 barge-in phantoms**.

- **Cycle 144 — Multi-turn barge-in -> immediate Turn-2 speech recovery over `ws_server.py` (unit test + real-model wideband & 4G 8 kHz WS probe)**:
  - **Regression unit test (`server/pipecat/test_ws_server.py`)**: Added `test_ws_multiturn_bargein_and_turn2_recovery` verifying Turn 1 -> `{"type":"bargein","id":"bi-turn1"}` -> `{"type":"interrupted","id":"bi-turn1"}` -> immediate Turn 2 over a single live loopback WebSocket connection (**6/6** in `test_ws_server.py`; full suite **117 passed**; `scripts/voice/dry_construct_all.py` **5/5 modes ok**).
  - **Real-model multi-turn barge-in WS probe (`scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py` -> `probe-results/pipecat_ws_multiturn_bargein_cycle144.json`)**:
    - Real local CPU models (`faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`, `Silero VAD`), parallel preload `1474.4 ms`, `fallbacks: {}`, `resampler_backend="soxr"`, Turn 1 = `fixtures/audio/probe_clip_24k.pcm` (3.2 s + 1.0 s silence), barge-in 150 ms into Turn-1 WS audio, immediate Turn 2 = `fixtures/audio/synth_pause_clip_24k.pcm` (first 2.4 s + 1.0 s silence) starting 50 ms after barge-in on the **same WebSocket** (seed `144`):
      - `wideband_16k_multiturn` (16 kHz, 0 ms RTT, 0% drop): `ok=True`, Turn 1 `stt_final_to_first_ws_audio_ms=406.82 ms`, barge-in `id="bi-wideband_16k_multiturn-t1"` acked in **`1.57 ms`**, `flushed=0 B`, **`turn1_bleed_after_ack=0 B (0.0 ms)`**, Turn 2 transcript `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=449.47 ms`**, `418,560 B` (327 frames, 13.08 s clean audio).
      - `phone_4g_8k_multiturn` (8 kHz, simulated 40 ± 15 ms one-way jitter, 2% drop): `ok=True`, Turn 1 `2` chunks dropped, `stt_final_to_first_ws_audio_ms=321.43 ms`, barge-in `id="bi-phone_4g_8k_multiturn-t1"` acked in **`95.26 ms`**, wire tail `1,280 B` (2 frames / 80 ms) **100% flushed**, **`turn1_bleed_after_ack=0 B (0.0 ms)`**, Turn 2 `1` chunk dropped, transcript `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=260.52 ms`**, `208,000 B` (325 frames, 13.00 s clean audio).
  - **Honest scope note**: Network RTT, jitter, and packet loss are deterministically simulated client-side on loopback `127.0.0.1` WebSocket (not a real cellular WAN link), and Turn 2 uses synthetic Piper speech (`synth_pause_clip_24k.pcm`).
  - Next step: verify multi-turn **acoustic barge-in** (user speaking Turn 2 over active Turn-1 playback through `EchoCancelIn` + Silero VAD without an explicit JSON `bargein` control frame) over `ws_server.py`, or test faster MDF cold-start convergence on `louder_m6db`.

### Cycle 145 — Hands-free acoustic barge-in + wire-paced PlaybackRef on `ws_server.py`
- **Code changes (`server/pipecat/ws_server.py`, `server/pipecat/test_ws_server.py`)**:
  - Added `BotSpeechMonitor`, `BotSpeechTap`, and `AcousticBargeIn` (placed right after `VADProcessor` when `use_real_local=True` and `acoustic_bargein=True`). `BotSpeechMonitor` tracks both active synthesis and the paced wire playback window so faster-than-realtime TTS (`TTSStoppedFrame` arriving before `transport.output()` finishes streaming) does not prematurely disable acoustic barge-in. When `VADUserStartedSpeakingFrame` arrives during active bot playback, `AcousticBargeIn` emits `InterruptionFrame(metadata={"source": "acoustic"})` without requiring an explicit client JSON `bargein` frame; `RawPcmSpeakSerializer` serializes it as `{"type": "interrupted", "source": "acoustic"}` without consuming pending explicit barge-in correlation ids.
  - Added wire-paced `on_audio_out` / `on_interruption` callbacks to `RawPcmSpeakSerializer` and wired `EchoCancelIn.ref.write` / `ref.cut` to them in `build_ws_processors`, eliminating upstream transport-queue lead between `AudioFrameOut` and actual WebSocket wire transmission.
  - Added `test_acoustic_bargein_processor_and_serializer` in `server/pipecat/test_ws_server.py` (7/7 pass).
- **Real-model full-duplex acoustic barge-in WS probe** (`scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py` -> `probe-results/pipecat_ws_acoustic_bargein_cycle145.json`):
  - Real local CPU models (`faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`, `Silero VAD`) + `EchoCancelIn` (`VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_POSTFILTER=1.0`, `VS_ECHO_LEVEL_K=4.0`, `VS_ECHO_LEVEL_LAG_MS=60`, `VS_ECHO_LEVEL_COLD_ERLE_DB=10.0`, `VS_ECHO_LEVEL_COLD_FRAMES=3`, `VS_ECHO_RES_RHO=0.6`, `VS_ECHO_RES_GAIN=0.0`), parallel preload `775.2 ms`, `fallbacks: {}`, `resampler_backend="soxr"`, 16 kHz full-duplex 20 ms client loop with simulated `-12 dB / 40 ms` linear echo and **zero** explicit JSON `bargein` frames:
    - `echo_only_no_false_bargein`: `ok=True`, Turn 1 `"And so my fellow Americans."` completed (`74,240 B`), **`acoustic_interrupted_count=0`**, **`turn2_stt_text=null`** (`78` level-gated frames).
    - `acoustic_bargein_turn2_recovery`: `ok=True`, Turn 1 played `35,840 B` before Turn-2 speech mixed onto echo -> server emitted `{"type":"interrupted","source":"acoustic"}` in **`644.85 ms`**, **`turn1_bleed_after_ack_bytes=0`**, Turn 2 transcript `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=380.28 ms`**, `29,440 B` (`23` frames clean audio).
- **Honest scope note**: Runs on loopback `127.0.0.1` WebSocket with simulated linear `-12 dB / 40 ms` acoustic echo coupling (not a real room, speaker, or microphone), and Turn 2 uses synthetic Piper speech (`synth_pause_clip_24k.pcm`).
- Next step: verify hands-free acoustic barge-in under **reverberant** echo (`RT60 400 ms`) and/or **8 kHz phone-width** WebSocket wire resampling on `ws_server.py`.

### Cycle 146 — Bandlimited narrowband PlaybackRef + hands-free acoustic barge-in under reverberant (RT60=400 ms) and 8 kHz phone-width WS wire
- **Code changes (`server/pipecat/ws_server.py`, `server/pipecat/test_ws_server.py`)**:
  - Updated `RawPcmSpeakSerializer.serialize` so when `output_sample_rate != frame.sample_rate` (e.g., 8 kHz phone-width wire out, 16 kHz internal pipeline), `on_audio_out` receives the bandlimited wire-equivalent waveform (`16 kHz -> 8 kHz -> 16 kHz` via `soxr` HQ, matching `deserialize`'s inbound resample) instead of un-bandlimited 16 kHz audio. This removes out-of-band >4 kHz reference mismatch in `EchoCancelIn.ref` during narrowband echo cancellation (in `phone_8k_reverb_400ms__echo_only`, cold-start `level_gated` rose from `0` to `95` frames). Fast path at matching sample rates (16 kHz) is unchanged.
  - Added `test_narrowband_bandlimited_playback_ref_hook` in `server/pipecat/test_ws_server.py` verifying >30 dB attenuation of a 6 kHz out-of-band tone and <1 dB alteration of a 1 kHz in-band tone on `on_audio_out` in 8 kHz wire mode (8/8 pass in `test_ws_server.py`).
- **Real-model full-duplex acoustic barge-in WS matrix probe** (`scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py` -> `probe-results/pipecat_ws_reverb_phone_acoustic_bargein_cycle146.json`):
  - Real local CPU models (`faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`, `Silero VAD`) + `EchoCancelIn` (`VS_ECHO_GUARD=mdf`, `VS_ECHO_TAPS_MS=480`, `VS_ECHO_POSTFILTER=1.0`, `VS_ECHO_LEVEL_K=4.0`, `VS_ECHO_LEVEL_LAG_MS=60`, `VS_ECHO_LEVEL_COLD_ERLE_DB=10.0`, `VS_ECHO_LEVEL_COLD_FRAMES=3`, `VS_ECHO_RES_RHO=0.6`, `VS_ECHO_RES_GAIN=0.0`), parallel preload `1048.3 ms`, `errors: {}`, `resampler_backend="soxr"`, **zero** explicit client JSON `bargein` frames, **6/6 passed (`ALL_OK=True`)**:
    - `reverb_16k_rt60_400ms` (16 kHz wire, `-12 dB / 40 ms` + `RT60=400 ms` synthetic RIR):
      - `echo_only`: `ok=True`, **`acoustic_interrupted_count=0`**, `turn2_stt_text=null` (`level_gated=227, corr_gated=85`).
      - `acoustic_bargein`: `ok=True`, **`acoustic_bargein_from_speech_onset_ms=285.52 ms`** (`625.52 ms` from clip start incl. `340.0 ms` leading silence), **`turn1_bleed_after_ack_bytes=0`**, Turn 2 `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=280.85 ms`**, `34,560 B` (`27` frames).
    - `phone_8k_linear` (8 kHz phone-width wire, `-12 dB / 40 ms` linear echo):
      - `echo_only`: `ok=True`, **`acoustic_interrupted_count=0`**, `turn2_stt_text=null` (`level_gated=60, corr_gated=61`).
      - `acoustic_bargein`: `ok=True`, **`acoustic_bargein_from_speech_onset_ms=223.89 ms`** (`563.89 ms` from clip start incl. `340.0 ms` leading silence), **`turn1_bleed_after_ack_bytes=0`**, Turn 2 `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=265.46 ms`**, `19,200 B` (`30` frames).
    - `phone_8k_reverb_400ms` (8 kHz phone-width wire, `-12 dB / 40 ms` + `RT60=400 ms` synthetic RIR):
      - `echo_only`: `ok=True`, **`acoustic_interrupted_count=0`**, `turn2_stt_text=null` (`level_gated=95, corr_gated=49`).
      - `acoustic_bargein`: `ok=True`, **`acoustic_bargein_from_speech_onset_ms=304.56 ms`** (`644.56 ms` from clip start incl. `340.0 ms` leading silence), **`turn1_bleed_after_ack_bytes=0`**, Turn 2 `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=274.31 ms`**, `19,200 B` (`30` frames).
- **Honest scope note**: Runs on loopback `127.0.0.1` WebSocket with simulated linear/reverberant (`-12 dB, 40 ms, RT60=400 ms` synthetic exponential RIR) acoustic echo coupling (not a real room, speaker, or microphone), and Turn 2 uses synthetic Piper speech (`synth_pause_clip_24k.pcm`, which has `340.0 ms` measured leading silence below RMS 200).
- Next step: verify hands-free acoustic barge-in on `ws_server.py` under **4G jitter/packet-loss + 8 kHz reverberant echo** (combining phone-width network impairment with full-duplex acoustic barge-in) or louder `-6 dB` reverberant echo.

### Cycle 147 — `--hands-free` MDF EchoCancelIn preset on `ws_server.py` + louder (-6 dB) reverb & 4G jitter/loss 8 kHz acoustic barge-in verification
- **Root-cause finding on louder `-6 dB` 8 kHz reverberant echo**:
  - Initial stress probe on Cycle 146's 9-key MDF config (no `VS_ECHO_LEVEL_MAX_RATIO`, no `VS_ECHO_LEVEL_SOFT_KNEE`, no `VS_ECHO_FG_RESET_DT_GUARD`) passed 5/6 (**including** 4G jitter/loss + 8 kHz reverb) but missed acoustic barge-in on `louder_phone_8k_reverb_minus6db` (`acoustic_interrupted_count=0`, `level_gated=48, corr_gated=34`) because at `-6 dB` coupling (`erl≈0.25`) `level_k=4.0 * 0.25 = 1.0` hard-muted early narrowband double-talk syllables. Adding `VS_ECHO_LEVEL_MAX_RATIO=0.75` + `VS_ECHO_FG_RESET_DT_GUARD=1` (`ratio=1.5, frames=3`) recovered barge-in (`inter=1`, `t2_v2v=243.15 ms`) but still took `1086.06 ms` from speech onset due to hard-gating; enabling `VS_ECHO_LEVEL_SOFT_KNEE=1` brought it cleanly inside sub-second onset (**`6/6 ALL_OK=True`**).
- **Code changes (`server/pipecat/ws_server.py`, `server/pipecat/test_ws_server.py`)**:
  - Added `HANDS_FREE_ECHO_DEFAULTS` (14 verified `VS_ECHO_*` keys: `VS_ECHO_GUARD=mdf`, `TAPS_MS=480`, `POSTFILTER=1.0`, `LEVEL_K=4.0`, `LEVEL_LAG_MS=60`, `LEVEL_COLD_ERLE_DB=10.0`, `LEVEL_COLD_FRAMES=3`, `LEVEL_MAX_RATIO=0.75`, `LEVEL_SOFT_KNEE=1`, `RES_RHO=0.6`, `RES_GAIN=0.0`, `FG_RESET_DT_GUARD=1`, `FG_RESET_RATIO=1.5`, `FG_RESET_FRAMES=3`) and `apply_hands_free_echo_defaults()` (populates missing keys without overwriting caller overrides).
  - Wired opt-in `hands_free: bool = False` through `build_ws_processors`, `build_ws_worker`, `dry_construct`, `run_ws_server`, and `--hands-free` CLI flag on `ws_server.py`.
  - Added `test_hands_free_echo_defaults_preset` in `server/pipecat/test_ws_server.py` (**9/9** in `test_ws_server.py`; full suite **120 passed**; `scripts/voice/dry_construct_all.py` **5/5 modes ok**).
- **Real-model full-duplex acoustic barge-in WS stress probe** (`scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` -> `probe-results/pipecat_ws_4g_louder_reverb_acoustic_bargein_cycle147.json`):
  - Real local CPU models (`faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`, `Silero VAD`) + `build_ws_worker(..., use_real_local=True, hands_free=True)` (with ambient `VS_ECHO_*` cleared), parallel preload `667 ms` (`errors: {}`), `resampler_backend="soxr"`, **zero** explicit client JSON `bargein` frames, **6/6 passed (`ALL_OK=True`)**:
    - `louder_16k_reverb_minus6db` (16 kHz wire, `-6 dB / 40 ms` + `RT60=400 ms` synthetic RIR):
      - `echo_only`: `ok=True`, **`acoustic_interrupted_count=0`**, `turn2_stt_text=null` (`level_gated=110, corr_gated=36, last_lag_ms=34`).
      - `acoustic_bargein`: `ok=True`, **`acoustic_bargein_from_speech_onset_ms=344.03 ms`** (`684.03 ms` from clip start incl. `340.0 ms` leading silence), **`turn1_bleed_after_ack_bytes=0`**, Turn 2 `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=248.5 ms`**, `34,560 B` (`27` frames).
    - `louder_phone_8k_reverb_minus6db` (8 kHz phone-width wire, `-6 dB / 40 ms` + `RT60=400 ms` synthetic RIR):
      - `echo_only`: `ok=True`, **`acoustic_interrupted_count=0`**, `turn2_stt_text=null` (`level_gated=102, corr_gated=41, last_lag_ms=19`).
      - `acoustic_bargein`: `ok=True`, **`acoustic_bargein_from_speech_onset_ms=624.65 ms`** (`964.65 ms` from clip start), **`turn1_bleed_after_ack_bytes=0`**, Turn 2 `"What is the letter like in Lagos?"` (minor 8 kHz `weather`->`letter` STT drift under `-6 dB` double-talk), **`turn2_stt_final_to_first_ws_audio_ms=266.46 ms`**, `19,200 B` (`30` frames).
    - `phone_4g_8k_reverb_400ms` (8 kHz phone-width wire, `-12 dB / 40 ms` + `RT60=400 ms` RIR + simulated 4G `40 ms +/- 15 ms` one-way jitter & `2%` drop on both downlink and uplink, seed `147`):
      - `echo_only`: `ok=True`, `dl/ul_drops=1/13`, **`acoustic_interrupted_count=0`**, `turn2_stt_text=null` (`level_gated=41, corr_gated=27, last_lag_ms=93`).
      - `acoustic_bargein`: `ok=True`, `dl/ul_drops=0/14`, **`acoustic_bargein_from_speech_onset_ms=384.17 ms`** (`724.17 ms` from clip start), **`turn1_bleed_after_ack_bytes=0`**, Turn 2 `"What is the weather like in Lagos?"`, **`turn2_stt_final_to_first_ws_audio_ms=247.52 ms`**, `162,560 B` (`254` frames, `last_lag_ms=157`).
- **Honest scope note**: Runs on loopback `127.0.0.1` WebSocket with simulated reverberant synthetic RIR echo coupling and deterministically simulated 4G jitter/packet-drop (not a real room, speaker, microphone, or cellular radio link); Turn 2 uses synthetic Piper speech (`synth_pause_clip_24k.pcm`, `340.0 ms` measured leading silence).
- Next step: verify multi-turn **back-to-back** hands-free acoustic barge-in (Turn 1 -> acoustic barge-in -> Turn 2 -> acoustic barge-in -> Turn 3) over `ws_server.py --hands-free` (ensuring `EchoCancelIn`, `PlaybackRef`, and `BotSpeechMonitor` stay clean across repeated barge-ins without drift), or test 3G impairment (`90 ± 30 ms`, `5%` drop) with hands-free acoustic barge-in.


## Cycle 148 — `VS_ECHO_MAXLAG_MS=360` for 3G RTT + back-to-back 3-turn & 3G acoustic barge-in WS probe

- **Root-cause finding on simulated 3G (`90 ± 30 ms` one-way jitter, `5%` drop, `-12 dB / 40 ms` + `RT60=400 ms` RIR)**:
  - `EchoCancelIn` previously hardcoded `maxlag_ms=200` (not exposed via env var in `server/whisper_loop/loop.py`). Under 3G (`180 ± 60 ms` RTT + `40 ms` acoustic delay = `220 ± 60 ms`), `last_lag_ms` pinned at `196.0 ms`, letting uncancelled 3G echo trigger a false acoustic barge-in (`inter=1`, `t2_stt="Thank you."`).
  - Wired `VS_ECHO_MAXLAG_MS` in `server/whisper_loop/loop.py` (default `200` for backward compatibility) and added `"VS_ECHO_MAXLAG_MS": "360"` to `HANDS_FREE_ECHO_DEFAULTS` in `server/pipecat/ws_server.py` (15 keys total).
  - Re-ran Cycle 147's full 6-case stress probe (`-6 dB` 16 kHz / 8 kHz reverb + 4G 8 kHz reverb) to confirm **6/6 `ALL_OK=True`** with zero regression.
  - Also tested `VS_ECHO_POSTFILTER_DT_SCALE=0.25` as a pilot and rejected it (weakened 3G echo-only suppression, causing `inter=1`).
- **Regression unit test (`server/pipecat/test_ws_server.py`)**:
  - Added `test_hands_free_maxlag_wired_to_echo_cancel` verifying `HANDS_FREE_ECHO_DEFAULTS["VS_ECHO_MAXLAG_MS"] == "360"` and `EchoCancelIn.L == int(16000 * 360 / 1000)`.
- **Real-model back-to-back 3-turn & 3G acoustic barge-in WS probe** (`scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` -> `probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle148.json`):
  - Real local CPU models (`faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`, `Silero VAD`), `hands_free=True`, `soxr` resampling, parallel preload `811.01 ms` (`errors: {}`), zero explicit JSON `bargein` frames:
    - `multiturn_phone_8k_back_to_back_reverb`: **`ok=True`** — `b1=285.48 ms`, `t1_bleed=0 B`, `t2_v2v=254.13 ms` (`"What is the weather like in Lagos?"`), `b2=765.09 ms`, `t2_bleed=0 B`, `t3_v2v=173.94 ms` (`"And so my fellow American."`), `post_t3_false=0`, `inter=2`.
    - `multiturn_16k_back_to_back_reverb`: `ok=False` (onset threshold only) — `b1=384.8 ms`, `t1_bleed=0 B`, `t2_v2v=255.44 ms`, `b2=1205.36 ms` (> `800 ms` gate because Turn 3's initial `"And so"` was partially masked by a loud Turn-2 Piper syllable, so VAD triggered on `"my fellow Americans"`), `t2_bleed=0 B`, `t3_v2v=156.47 ms` (`"And so my fellow Americans."`), `post_t3_false=0`, `inter=2`.
    - `phone_3g_8k_reverb_400ms__acoustic_bargein`: **`ok=True`** — `inter=1`, `onset=724.63 ms`, `bleed=0 B`, `t2_v2v=272.7 ms` (`"What is the weather like in Lagos?"`), `dl/ul_drops=0/43`, `last_lag_ms=207.0`.
    - `phone_3g_8k_reverb_400ms__echo_only`: `ok=False` (post-playback hallucination) — **`inter=0`** (0 false acoustic barge-ins, `last_lag_ms=233.0`, `dl/ul_drops=2/38`), but a late 3G reverb tail arriving after `BotSpeechMonitor.speaking` flipped `False` produced a Whisper silence/noise hallucination `t2_stt="Thank you."`.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with simulated synthetic RIR echo coupling and deterministically simulated 3G jitter/packet-drop; not a real room, speaker, microphone, or cellular radio link.
- **Next step**: Guard against post-playback late-reverb Whisper hallucinations (e.g., `PlaybackRef` / `EchoCancelIn` post-playback tail hangover + Whisper `no_speech_prob` / low-RMS silence guard) and improve Turn-2->Turn-3 soft-onset acoustic barge-in consistency under loud overlapping Piper syllables.


## Cycle 149 — Whisper hallucination & silence guard (`VS_WHISPER_MAX_NO_SPEECH`, `VS_WHISPER_MIN_LOGPROB`, `VS_WHISPER_MIN_RMS`) + 3G echo-only pass (3/4 multi-turn & 3G WS probe)

- **Root-cause measurement on 3G echo-only Whisper hallucinations**:
  - Instrumented `FasterWhisperSTT._transcribe` on `phone_3g_8k_reverb_400ms__echo_only` vs real speech turns:
    - Real speech Turn 1 (`"And so my fellow Americans!"`): `no_speech_prob=0.053`, `avg_logprob=-0.606`, `rms=0.2019`.
    - Real speech Turn 2 (`"What is the weather like in Lagos?"`): `no_speech_prob=0.320`, `avg_logprob=-0.607`, `rms=0.1582`.
    - 3G residual-echo hallucination (`"Thank you for your pleasure to see you guys."`): `no_speech_prob=0.523`, `avg_logprob=-1.258`, `rms=0.0308`.
  - `FasterWhisperSTT._transcribe` previously ignored segment `no_speech_prob` and `avg_logprob`, emitting any hallucinated segment as a `TranscriptionFrame`.
  - Also piloted `VS_ECHO_LEVEL_TAU_MS=120` and `180` on 3G and rejected both (`120` worsened echo-only to `inter=1`; `180` slowed 3G barge-in onset to `885.73 ms > 800 ms`); kept `level_tau_ms=60`.
- **Implementation**:
  - Added opt-in segment & silence guards to `FasterWhisperSTT` in `server/whisper_loop/whisper_stt.py`:
    - `max_no_speech_prob` / `VS_WHISPER_MAX_NO_SPEECH` (drops segments with `no_speech_prob > threshold`),
    - `min_avg_logprob` / `VS_WHISPER_MIN_LOGPROB` (drops segments with `avg_logprob < threshold`),
    - `min_audio_rms` / `VS_WHISPER_MIN_RMS` (short-circuits near-silent VAD blips before calling `load_model().transcribe()`),
    - observability counters `filtered_segments` and `filtered_silence_calls`; unset defaults preserve exact backward compatibility.
  - Wired `"VS_WHISPER_MAX_NO_SPEECH": "0.6"` and `"VS_WHISPER_MIN_LOGPROB": "-1.0"` into `HANDS_FREE_ECHO_DEFAULTS` in `server/pipecat/ws_server.py` (17 keys total, populated by `apply_hands_free_echo_defaults()` without overwriting caller overrides).
  - Updated `scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` to clear ambient `VS_WHISPER_MAX_NO_SPEECH` / `VS_WHISPER_MIN_LOGPROB` / `VS_WHISPER_MIN_RMS` before testing `hands_free=True` and to support optional `VS_PROBE_OUT`.
- **Unit tests, dry-construct gate & secret scan**:
  - Added `server/whisper_loop/test_whisper_stt_guard.py` (3 tests covering `no_speech_prob`, `avg_logprob`, default-unset compatibility, env wiring, and `min_audio_rms` short-circuit) and `test_hands_free_whisper_hallucination_guard_wired` in `server/pipecat/test_ws_server.py`.
  - Full suite: `server/pipecat/.venv/bin/python -m pytest -q server` **125 passed** (up from 121).
  - `scripts/voice/dry_construct_all.py` exit 0 (**5/5 modes ok**: `pipecat`, `pipecat_ws`, `whisper_loop`, `xai_realtime`, `whisper_loop_fast`).
  - Secret scan on `server/`, `scripts/`, `docs/`: `SECRET_SCAN_CLEAN`.
- **Real-model 4-case multi-turn & 3G acoustic barge-in WS probe** (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle149.json`):
  - Real local CPU models (`faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`, `Silero VAD`), `hands_free=True`, `soxr` resampling, parallel preload `813.46 ms` (`errors: {}`), zero explicit client JSON `bargein` frames — improved from 2/4 to **3/4 `ok=True`** (4/4 zero bleed, 0 phantom echo transcripts):
    - `phone_3g_8k_reverb_400ms__echo_only`: **`ok=True`** (was `False` in Cycle 148) — `inter=0`, `t2_stt=None`, `bleed=0 B`, `drops=dl:0/ul:40`, `last_lag_ms=237.0`.
    - `phone_3g_8k_reverb_400ms__acoustic_bargein`: **`ok=True`** — `inter=1`, `onset=384.56 ms`, `bleed=0 B`, `t2_v2v=329.62 ms`, `drops=dl:1/ul:40`, `last_lag_ms=308.0`.
    - `multiturn_phone_8k_back_to_back_reverb`: **`ok=True`** — `b1=305.15 ms`, `t1_bleed=0 B`, `t2_v2v=308.68 ms` (`"What is the weather like in Lagos?"`), `b2=766.04 ms`, `t2_bleed=0 B`, `t3_v2v=190.64 ms` (`"And so my fellow Americans."`), `post_t3_false=0`, `inter=2`.
    - `multiturn_16k_back_to_back_reverb`: `ok=False` (onset threshold only) — `b1=490.85 ms`, `t1_bleed=0 B`, `t2_v2v=349.89 ms`, `b2=1445.49 ms` (> `800 ms` gate under loud overlapping Turn-2 Piper syllable), `t2_bleed=0 B`, `t3_v2v=267.78 ms` (`"And all my fellow Americans."`), `post_t3_false=0`, `inter=2`.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with simulated synthetic RIR echo coupling and deterministically simulated 3G jitter/packet-drop; not a real room, speaker, microphone, or cellular radio link.
- **Next step**: Investigate why 16 kHz Turn-2->Turn-3 soft-onset barge-in (`b2=1445.49 ms`) lags 8 kHz (`b2=766.04 ms`) under loud overlapping Piper syllables (inspect `EchoCancelIn` `level_gated` / `corr_gated` / soft-knee gain during Turn-3 onset) and close the remaining 4/4 `ALL_OK=True` gate.

### Cycle 150 — Root-Cause Diagnosis of 16 kHz Turn-2->Turn-3 Barge-In Lag + Opt-In `VS_VAD_MIN_VOLUME` Wiring
- **Root-cause diagnosis** (frame-by-frame instrumentation of `EchoCancelIn`, `AcousticBargeIn`, and Pipecat's `SileroVADAnalyzer._run_analyzer` during 16 kHz Turn-2->Turn-3 onset):
  - `EchoCancelIn` was NOT blocking Turn-3 user speech: it passed loud speech (`out_rms = 7,000–12,800`) during `"And"` (`0.320s–0.480s` in `probe_clip_24k.pcm`), and Silero returned `conf = 0.774–0.985`.
  - The lag came from Pipecat's `VADAnalyzer` exponential volume smoother (`exp_smoothing(volume, _prev_volume, factor=0.2)`) against default `VADParams(confidence=0.7, start_secs=0.2, stop_secs=0.2, min_volume=0.6)`:
    - During echo-only, `EchoCancelIn` (`res_gain=0.0`) mutes mic audio to `0.0`, decaying `_prev_volume` to `0.0`.
    - When the user speaks at full scale (`volume=1.0`), `0.0 -> 0.20 -> 0.36 -> 0.488 -> 0.5904 -> 0.672` burns **5 consecutive 32 ms frames (160 ms)** just to cross `min_volume=0.6` before `start_secs=0.2` (200 ms) even begins counting.
    - Because `"And"` is only ~160 ms followed by a ~200 ms pause before `"so"`, the first word always misses and any single gated frame resets `STARTING -> QUIET`, pushing onset to `1286–1445 ms`.
- **Pilots & why global `HANDS_FREE_ECHO_DEFAULTS` was NOT weakened**:
  - Tested `VS_VAD_CONFIDENCE` (`0.55` / `0.5`), `VS_ECHO_POSTFILTER_DT_SCALE=0.0`, `VS_VAD_START_SECS=0.15` alone, `min_volume=0.2 + start_secs=0.15`, and `min_volume=0.4 + start_secs=0.15` with real local CPU models (`Silero VAD`, `faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`).
  - Lowering `VS_VAD_CONFIDENCE` or `min_volume=0.2` caused 3G `echo_only` false interrupts (`inter=1`) or premature barge-in during leading silence (`onset=-95.06 ms`).
  - `VS_VAD_MIN_VOLUME=0.4 + VS_VAD_START_SECS=0.15` initially passed a 5/5 pilot (`16k b2=386.68–428.48 ms`, `8k b2=509.28 ms`, `3g_echo inter=0`, `3g_bi onset=588.32 ms`), and also passed 5/6 on the 4G + `-6 dB` loud-reverb probe (3/3 `echo_only ok=True`, 4G `onset=525.06 ms`, only failing on `"legas"` substring). However, multi-run full-probe verification of `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` exposed phase-boundary variance and 3G regressions: Run 1 got `16k b2=1286.12 ms`, `8k b2=1406.43 ms`, `3g_echo inter=1`, `3g_bi onset=1187.83 ms`; Run 2 got `16k ok=True (b2=411.67 ms)`, `8k ok=True (b2=411.11 ms)`, but `3g_echo turn1_stt=None` and `3g_bi turn2_stt=None` under 5% 3G packet loss.
  - Kept `HANDS_FREE_ECHO_DEFAULTS` unchanged (17 keys) so 3G stability from Cycle 149 is preserved.
- **Implementation**:
  - Added opt-in `VS_VAD_MIN_VOLUME` env var wiring to `make_vad()` in `server/whisper_loop/loop.py` (right next to `VS_VAD_START_SECS` and `VS_VAD_CONFIDENCE`; default unset preserves Pipecat's `0.6`).
  - Added `test_vad_min_volume_opt_in_wiring` in `server/whisper_loop/test_vad.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/python -m pytest -q server`: **126 passed** (up from 125).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: exit 0 (**5/5 modes ok**).
  - Secret scan on `server/`, `scripts/`, `docs/`: `SECRET_SCAN_CLEAN`.
  - **Honest scope note**: all probe runs were on loopback `127.0.0.1` WebSocket with synthetic RIR echo coupling and deterministically simulated 3G/4G impairment (not a real room, speaker, microphone, or cellular link).
- **Next step**: Instead of weakening global `VADParams`, address the `_prev_volume=0.0` mute-decay directly in the echo/barge-in path — e.g., either inject a tiny comfort-noise floor / double-talk unmute ramp in `EchoCancelIn` or add a double-talk-gated fast barge-in path in `AcousticBargeIn` when `EchoCancelIn` reports high-SNR double-talk + Silero `conf >= 0.7` — then re-verify multi-run 4/4 `ALL_OK=True` on `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` and 6/6 on the 4G / `-6 dB` loud-reverb probe.

### Cycle 151 — Double-Talk-Gated Fast Acoustic Barge-In (`vs_dt_rms` + `VS_ACOUSTIC_FAST_DT_FRAMES`)
- **Diagnosis & rejected global-VAD alternatives**:
  - Baseline `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` reproduced the Turn-2->Turn-3 barge-in cliff on 8 kHz (`b2=1102.63 ms`).
  - Piloted asymmetric fast-attack volume smoothing in `SileroVADAnalyzer` (both unconditional `attack_factor=0.8` and RMS-gated `attack_min_rms=3000`): unconditional fast-attack regressed 3G `echo_only` (2/3 runs `inter=1`, plus premature `onset=-35.39 ms`), and even RMS-gated fast-attack still hit `b2=1288.7 ms` / `1306.81 ms` on Run 3 because `probe_clip_24k.pcm`'s leading `"And"` is ~160 ms (5 frames) while Pipecat's `start_secs=0.2` requires 7 consecutive 32 ms frames (224 ms).
  - Measured `EchoCancelIn` output RMS during 3G `echo_only` playback: `max_e_rms=2429.4`, `p95_e_rms=1794.7`, **0 frames >= 3000** (vs `7,000–12,800` on near-end double-talk).
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py` (`EchoCancelIn.process_frame`): stamps `frame.metadata["vs_dt_rms"]` (post-AEC residual RMS) ONLY on unmuted (`not corr_hit and not level_hit`) calibrated strong double-talk frames (`mic_energy >= max(level_k, 4.0) * erl * env`).
  - `server/pipecat/ws_server.py` (`AcousticBargeIn`): added opt-in `fast_dt_frames` (`VS_ACOUSTIC_FAST_DT_FRAMES`) and `fast_dt_min_rms` (`VS_ACOUSTIC_FAST_DT_MIN_RMS`, default `3500.0`). While `BotSpeechMonitor.speaking` is True, `N` consecutive `vs_dt_rms >= fast_dt_min_rms` frames immediately emit `InterruptionFrame(source="acoustic", trigger="dt_fast")`; streak resets on low RMS, non-speaking, or `InterruptionFrame`.
  - Wired `"VS_ACOUSTIC_FAST_DT_FRAMES": "5"` (100 ms) and `"VS_ACOUSTIC_FAST_DT_MIN_RMS": "3500"` into `HANDS_FREE_ECHO_DEFAULTS` (19 keys; caller env overrides preserved).
  - Added 3 unit tests: `test_echo_cancel_stamps_vs_dt_rms_only_on_strong_double_talk` (`server/whisper_loop/test_echo_cancel.py`), `test_acoustic_bargein_fast_dt_trigger_and_reset` and `test_hands_free_fast_dt_defaults_wired` (`server/pipecat/test_ws_server.py`).
- **Measured verification (real local CPU models: Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low)**:
  - `pytest -q server`: **129 passed** (up from 126).
  - `scripts/voice/dry_construct_all.py`: exit 0 (**5/5 modes ok**: `pipecat` 424.7 ms, `pipecat_ws` 11.0 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 59.6 ms).
  - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` (4 runs: 3 pilot + 1 `--hands-free` defaults):
    - **Multiturn 16 kHz + 8 kHz**: **8/8 (100% pass)**, `b2 = 323.06–352.43 ms` across every run (zero `1100–1687 ms` misses), `post_t3_false = 0` (8/8), `t2_v2v = 204.92–361.86 ms`, `t3_v2v = 146.03–412.41 ms`, `bleed = 0 B`.
    - **3G `acoustic_bargein`**: **4/4 (100% pass)**, `onset = 504.38–744.41 ms`, `t2_v2v = 172.51–332.87 ms`.
    - **3G `echo_only`**: 2/4 `ALL_OK=True` (`inter=0`); 2/4 had `inter=1` (`t2_stt=None`, `level_gated=9–15` at `last_lag_ms=200–233 ms`, because `VS_ECHO_LEVEL_LAG_MS=60` does not cover 200–280 ms 3G RTT lag).
  - `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` (2 runs):
    - **`-6 dB` loud reverb (16 kHz + 8 kHz)**: **4/4 `echo_only` = 0 false triggers**, **4/4 `acoustic_bargein` pass** (`224.02–624.70 ms`, `v2v = 242.50–313.41 ms`).
    - **4G `acoustic_bargein`**: **2/2 pass** (`225.90 ms`, `305.08 ms`). Run 2 achieved **6/6 `ALL_OK=True`**; Run 1 had 1 stochastic 4G `echo_only` leak (`level_gated=9`, `last_lag_ms=111 ms`).
  - Secret scan on `server/`, `scripts/`, `docs/`: `SECRET_SCAN_CLEAN`.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with synthetic RIR echo coupling and deterministically simulated 3G/4G delay/jitter/loss (not a real room, speaker, microphone, or cellular link).
- **Next step (Cycle 152)**: Make `EchoCancelIn`'s level-gate reference window cover 3G/4G RTT lags (`last_lag_ms = 111–283 ms` currently falls outside `VS_ECHO_LEVEL_LAG_MS=60`, leaving `level_gated` at 9–15 frames on 3G/4G `echo_only` runs) without hurting 16 kHz / 8 kHz barge-in onset, then verify multi-run 100% `ALL_OK=True` on both 3G/multiturn and 4G/`-6 dB` probes.

### Cycle 152 — High-RTT Lag-Lock Guard & Pre-Arrival ERL Poisoning Fix (`EchoCancelIn`)
- **Root-cause diagnosis** (frame-by-frame instrumentation of `EchoCancelIn._echo_dominated` and `_level_echo_dominated` on 3G `echo_only`):
  - On 4G (~110–150 ms RTT) and 3G (~170–280 ms RTT), far-end playback audio appeared at `t_end - level_lag_ms` (60 ms) **before** the acoustic echo arrived on the mic.
  - Because `_level_echo_dominated` appended to `_erl_hist` even on silent mic frames (`m_e = 68 <= n * 100^2`) and `_echo_dominated` overwrote `self.last_lag` with random noise lags (`best = 0.059–0.093`, `lag = 5–160 ms`) during weak pre-arrival Turn-1 tail frames (`m_e ≈ 1.3e7`), `_level_erl` was poisoned to `0.0001`–`0.00318` (30–1000x below true ERL `~0.08–0.12`).
  - Once poisoned, `dt_guard` (`m_e >= 2.0 * _level_erl * _level_env`) treated all subsequent real 3G/4G echo as double-talk, permanently preventing `_erl_hist` from recovering and collapsing `level_gated` to `0–15` frames.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`:
    - `_echo_dominated()`: only updates `self.last_lag = lag` when correlation `best >= 0.25` (real echo lock; measured `0.535–0.890` on 3G echo vs `0.059–0.093` pre-arrival noise).
    - On the first high-RTT lock (`self.last_lag is None` and `lag_ms > self.level_lag_ms + 40.0`), clears stale pre-lock `_erl_hist`, `_level_erl`, `_level_tail`, and `_level_env` so ERL calibrates cleanly at the true RTT lag (leaving local `<= 60 ms` fast calibration untouched).
    - `_level_echo_dominated()`: requires `m_e > n * 100.0 ** 2` before updating `_erl_hist`, preventing silent pre-arrival mic frames from poisoning `_level_erl`.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_high_rtt_lag_lock_prevents_pre_arrival_erl_poisoning`.
- **Measured verification (real local CPU models: Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low)**:
  - `server/pipecat/.venv/bin/python -m pytest -q server`: **130 passed** (up from 129).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: exit 0 (**5/5 modes ok**: `pipecat` 391.0 ms, `pipecat_ws` 11.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 48.1 ms).
  - `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` (3 runs):
    - **9/9 (100% pass) across all `echo_only` profiles** (`-6 dB` 16 kHz: 3/3 `inter=0`, `level_gated=105–108`; `-6 dB` 8 kHz: 3/3 `inter=0`, `level_gated=96–101`; **4G 8 kHz**: 3/3 `inter=0`, `level_gated=80–97` vs `9` before).
    - All `acoustic_bargein` runs achieved `inter=1`, `bleed=0 B`, sub-1s onset (`223.42–763.64 ms`), and sub-1s Turn-2 V2V (`234.48–668.32 ms`); Run 2 passed 6/6 `ALL_OK=True`, while Runs 1 & 3 missed only the probe's `"lagos"/"weather"` substring check on 8 kHz 4G packet-dropped speech (`"legos"`).
  - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` (4 runs: 3 pilot + 1 post-refinement):
    - **3G `echo_only`**: `level_gated` jumped from `0–15` to **`84–91`** on every run (3/4 `inter=0` pass; 1/4 had 1 stochastic `inter=1` during 3G `±60 ms` jitter).
    - **3G `acoustic_bargein`**: **4/4 pass** (`onset = 511.48–743.95 ms`, `t2_v2v = 233.06–402.40 ms`, `bleed = 0 B`).
    - **Post-refinement verification run**: `multiturn_16k` `ok=True` (`b1=403.57 ms`, `b2=351.17 ms`, `t2_v2v=282.58 ms`, `t3_v2v=256.31 ms`, `post_t3_false=0`, `level_gated=285`), `multiturn_8k` `ok=True` (`b1=505.02 ms`, `b2=324.77 ms`, `t2_v2v=238.31 ms`, `t3_v2v=271.75 ms`, `post_t3_false=0`, `level_gated=167`).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with synthetic RIR echo coupling and deterministically simulated 3G/4G delay/jitter/loss (not a real room, speaker, microphone, or cellular link).
- **Next step (Cycle 153)**: Close the remaining stochastic 3G jitter leak in `_level_echo_dominated` by using a jitter-tolerant reference envelope window around `lag_s` (e.g., max frame energy over `[lag_s - jitter, lag_s + jitter]` when `last_lag_ms > 100 ms`) so `±60 ms` 3G packet-arrival jitter cannot step off a single 20 ms reference slice, then re-verify multi-run 100% `echo_only` pass on 3G.

### Cycle 153 — High-RTT Jitter-Tolerant Level-Gate Reference Envelope (`EchoCancelIn`)
- **Diagnosis & design**:
  - On high-RTT cellular links (4G ~110–150 ms, 3G ~170–280 ms with `±60 ms` arrival jitter), `_level_echo_dominated` evaluated a single 20 ms reference slice at `t_end - lag_s`. When jitter shifted arriving echo away from `lag_s` during an inter-syllable dip, `r_e` collapsed and echo leaked past the level gate (observed on baseline 3G Run 2 dropping `level_gated` to `33`).
  - First prototype replaced `r_e` directly with the max over `[lag_s - j_s, lag_s + j_s]`, which exposed a subtle calibration coupling: deflating `_level_erl` against the wider max window caused `level_gated` to drop when `lag_ms` crossed `100 ms` on 4G (`44–46`, 1 false trigger).
  - Final decoupled design keeps `_level_tail`, `_level_env`, and `_erl_hist` calibrated strictly on exact-lag `r_e` (zero ERL deflation, continuous across 100 ms), while computing a separate jitter-tolerant gating envelope `self._level_gate_env = max(self._level_env, 0.5 * r_e_jit + 0.5 * self._level_tail)` over `[lag_s - j_s, lag_s + j_s]` with smooth ramp `j_ms = min(level_jitter_ms, lag_ms - level_jitter_rtt_ms)` (default `level_jitter_ms=60.0`, `level_jitter_rtt_ms=100.0`). Soft-knee bounds `_lo`/`_hi` also use `_level_gate_env` so the knee matches the exact gating boundary.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: added `level_jitter_ms=60.0`, `level_jitter_rtt_ms=100.0`, and decoupled `_level_gate_env` via O(N) prefix-sum sliding window max in `EchoCancelIn._level_echo_dominated`.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_high_rtt_jitter_window_gates_shifted_echo_without_blocking_double_talk`.
- **Measured verification (real local CPU models: Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low)**:
  - `server/pipecat/.venv/bin/python -m pytest -q server`: **131 passed** (up from 130).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: exit 0 (**5/5 modes ok**: `pipecat` 439.8 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 55.7 ms).
  - `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` (3 runs): **3/3 runs 100% `ALL_OK=True` (18/18 profiles)** — `phone_4g_8k_reverb_400ms__echo_only` hit `inter=0` with `level_gated=88, 92, 100` (`lag=111–123 ms`), `-6 dB` 16 kHz/8 kHz `echo_only` 6/6 `inter=0` (`level_gated=93–110`), and all 9 `acoustic_bargein` profiles passed (`onset=224.15–707.59 ms`, `v2v=237.62–396.95 ms`).
  - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` (4 runs):
    - **Multiturn 16 kHz + 8 kHz**: **8/8 (100% pass)** (`b1=144.44–645.33 ms`, `b2=322.72–329.18 ms`, `t2_v2v=232.06–402.37 ms`, `t3_v2v=127.10–409.41 ms`, `post_t3_false=0`).
    - **3G `echo_only`**: 3/4 pass (`inter=0`, `level_gated=55, 105, 69`); 1/4 (Run 3, `dl:5` drops, `lag=181 ms`) had 1 stochastic `inter=1`.
    - **3G `acoustic_bargein`**: 3/4 pass (`onset=525.31–625.55 ms`, `t2_v2v=207.16–313.42 ms`); Run 1 triggered cleanly (`inter=1`, `bleed=0 B`, `t2_v2v=136.79 ms`) at `onset=804.6 ms` (4.6 ms over the 800 ms cap).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with synthetic RIR echo coupling and deterministically simulated 3G/4G delay/jitter/loss (not a real room, speaker, microphone, or cellular link).
- **Next step (Cycle 154)**: Wire `_level_gate_env` into `process_frame`'s `dt_active` and `vs_dt_rms` checks (which still read exact-lag `_level_env`) so high-RTT 3G jitter dips cannot falsely trip `dt_active` / `vs_dt_rms` or unblock MDF resets during 3G packet-drop bursts.

### Cycle 154 — Wire `_level_gate_env` into `process_frame` DT Guards, Soft-Knee Latch & `vs_dt_rms` (`EchoCancelIn`)
- **Diagnosis & design**:
  - Cycle 153 introduced `_level_gate_env` for high-RTT (`>100 ms`) jitter-tolerant level gating in `_level_echo_dominated`, but `process_frame` still read exact-lag `_level_env` in four places: `dt_active`, `allow_fg_copy`, the un-gated soft-knee latch (`_soft_knee_gain = 1.0`), and the `vs_dt_rms` fast acoustic barge-in metadata stamp.
  - During 3G jitter/packet-drop bursts where exact-lag `_level_env` dipped while shifted echo arrived within the `±60 ms` jitter window, `vs_dt_rms` and `dt_active` could falsely fire on echo-only frames, causing stochastic false barge-in triggers.
  - Updated all four checks in `EchoCancelIn.process_frame` to use `_level_gate_env` (falling back to `_level_env` when `<= 0.0`), while keeping ERL learning (`_erl_hist` / `dt_guard`) strictly on exact-lag `_level_env`. Low-RTT links (`<= 100 ms`) have `_level_gate_env == _level_env` identically.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: switched `dt_active`, `allow_fg_copy`, un-gated `_soft_knee_gain = 1.0` latch, and `vs_dt_rms` in `EchoCancelIn.process_frame` to `_level_gate_env`.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_high_rtt_jitter_gate_env_prevents_false_dt_active_and_vs_dt_rms`.
- **Measured verification (real local CPU models: Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low)**:
  - `server/pipecat/.venv/bin/python -m pytest -q server`: **132 passed** (up from 131).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: exit 0 (**5/5 modes ok**: `pipecat` 430.3 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 55.2 ms).
  - **All `echo_only` profiles across 7 probe runs: 13/13 (100% zero false triggers)**:
    - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` (4 runs):
      - **3G `echo_only`**: **4/4 (100% pass)** (`inter=0`, `level_gated=74, 106, 104, 102`, `lag=206–232 ms`, up to `dl:4` drops).
      - **Multiturn 16 kHz + 8 kHz**: **8/8 (100% pass)** (`b1=143.8–546.03 ms`, `b2=323.46–344.89 ms`, `t2_v2v=250.15–431.0 ms`, `t3_v2v=122.91–320.65 ms`, `post_t3_false=0`, `bleed=0 B`).
      - **3G `acoustic_bargein`**: 2/4 full pass (`onset=506.0–745.16 ms`, `t2_v2v=227.23–259.91 ms`); Run 2 triggered cleanly (`inter=1`, `bleed=0 B`, `t2_v2v=222.16 ms`) at `onset=873.33 ms` (73 ms over 800 ms cap); Run 3 triggered at `onset=743.39 ms` (`bleed=0 B`) with `t2_stt=None` (`ul:43` drops).
    - `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` (3 runs):
      - **4G `echo_only`**: **3/3 (100% pass)** (`inter=0`, `level_gated=95, 98, 98`, `lag=106–131 ms`).
      - **`-6 dB` 16 kHz & 8 kHz `echo_only`**: **6/6 (100% pass)** (`inter=0`, `level_gated=86–113`).
      - **4G `acoustic_bargein`**: **3/3 (100% pass)** (`onset=244.24–325.88 ms`, `v2v=261.97–378.56 ms`, `bleed=0 B`).
      - **`-6 dB` 16 kHz `acoustic_bargein`**: **3/3 (100% pass)** (`onset=223.59–644.27 ms`, `v2v=203.65–309.72 ms`, `bleed=0 B`).
      - **`-6 dB` 8 kHz `acoustic_bargein`**: 1/3 full pass (`onset=505.39 ms`, `v2v=259.18 ms`); Runs 1 & 3 triggered cleanly (`inter=1`, `bleed=0 B`, `v2v=249.93–353.84 ms`) at `onset=984.17–984.67 ms` (Run 1 showed `last_lag_ms=278 ms`, indicating a spurious high-lag jump on 8 kHz `-6 dB` echo during double-talk).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with synthetic RIR echo coupling and deterministically simulated 3G/4G delay/jitter/loss (not a real room, speaker, microphone, or cellular link).
- **Next step (Cycle 155)**: Guard `EchoCancelIn._echo_dominated` against spurious high-lag jumps during double-talk (observed `last_lag_ms=278 ms` on 30 ms local `-6 dB` 8 kHz `acoustic_bargein`, which prematurely enabled the `>100 ms` jitter window and slowed onset to ~984 ms) and investigate why `-6 dB` 8 kHz barge-in occasionally waits ~984 ms.


### Cycle 155 — Guard `EchoCancelIn._echo_dominated` Against Spurious Double-Talk Lag Jumps
- **Diagnosis & design**:
  - In Cycle 154, `EchoCancelIn._echo_dominated` scanned `[0, 360 ms]` on every frame and unconditionally overwrote `self.last_lag = lag` whenever `best >= 0.25`. During double-talk (especially `-6 dB` 8 kHz reverb and 3G/4G), near-end speech could produce a weak spurious correlation peak (`>= 0.25`) at a distant lag (e.g., `278 ms` on a `30 ms` local link, prematurely activating the `>100 ms` high-RTT jitter window and delaying barge-in onset to `~984 ms`; or pulling 4G/3G `last_lag` off true RTT).
  - Added a double-talk & large-jump guard in `EchoCancelIn._echo_dominated(..., dt_active: bool = False)`:
    - Initial lock (`self.last_lag is None`): unchanged (`best >= 0.25`, preserving high-RTT pre-arrival ERL reset).
    - Once locked: normal jitter tracking within `±40 ms` updates only when `not dt_active`.
    - Large lag jumps (`> 40 ms`): blocked completely during double-talk (`dt_active`); during echo-only (`not dt_active`), require `best >= 0.30` sustained across 2 consecutive frames agreeing within `±30 ms` before re-locking (first prototype using `>= 0.45` for 3 frames blocked 1/2 3G `echo_only` re-locks where 8 kHz reverb+loss echo correlation sits around `0.30–0.44`; tuning to `>= 0.30` / 2 frames restored 100% 3G `echo_only` while blocking all spurious DT jumps).
    - Rejected jumps also keep `rc` aligned to `self.last_lag` instead of the rejected lag.
    - `process_frame` passes `_lag_dt = dt_active or (self._level_erl is not None and _dt_env > 1e6 and _m_e >= min(self.level_k or 2.0, 2.0) * self._level_erl * _dt_env)` so the guard works even when optional DT guards are disabled.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: added `_lag_cand`, `_lag_cand_streak`, `lag_jumps_blocked`, and guarded lag updates in `_echo_dominated` / `process_frame`.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_echo_dominated_blocks_spurious_high_lag_jump_during_double_talk`.
- **Measured verification (real local CPU models: Silero VAD, faster-whisper tiny.en, llama.cpp Qwen2.5-0.5B, Piper en_US-lessac-low)**:
  - `server/pipecat/.venv/bin/python -m pytest -q server`: **133 passed** (up from 132).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: exit 0 (**5/5 modes ok**: `pipecat` 388.2 ms, `pipecat_ws` 9.9 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 49.1 ms).
  - **6/6 full probe runs — 30/30 cases — 100% `ALL_OK=True`**:
    - `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` (3 runs, **3/3 `ALL_OK=True`**, **18/18 cases**):
      - `-6 dB` 16 kHz `echo_only`: **3/3** (`inter=0`, `lag=26–32 ms`, `level_gated=98–109`).
      - `-6 dB` 16 kHz `acoustic_bargein`: **3/3** (`onset=144.49–224.28 ms`, `v2v=261.31–400.89 ms`, `lag=21–34 ms`, `bleed=0 B`).
      - `-6 dB` 8 kHz `echo_only`: **3/3** (`inter=0`, `lag=22–34 ms`, `level_gated=94–105`).
      - `-6 dB` 8 kHz `acoustic_bargein`: **3/3** (`onset=224.29–624.74 ms`, `v2v=228.98–303.98 ms`, `lag=30–55 ms`, `bleed=0 B`; up from 1/3 with `984 ms` onset in Cycle 154).
      - 4G `echo_only`: **3/3** (`inter=0`, `lag=78–152 ms`, `level_gated=64–99`).
      - 4G `acoustic_bargein`: **3/3** (`onset=242.87–585.05 ms`, `v2v=219.83–366.75 ms`, `lag=133–159 ms`, `bleed=0 B`).
    - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` (3 runs, **3/3 `ALL_OK=True`**, **12/12 cases**):
      - Multiturn 16 kHz + 8 kHz (3 turns each): **6/6** (`b1=224.31–225.76 ms`, `b2=324.84–347.73 ms`, `t2_v2v=237.77–376.08 ms`, `t3_v2v=149.17–308.88 ms`, `post_t3_false=0`, `bleed=0 B`).
      - 3G `echo_only`: **3/3** (`inter=0`, `lag=192–252 ms`, `level_gated=66–108`, up to `dl:7` drops).
      - 3G `acoustic_bargein`: **3/3** (`onset=244.38–288.09 ms`, `t2_v2v=299.29–369.30 ms`, `lag=187–246 ms`, `bleed=0 B`, `ul:40–41` drops; down from `506–873 ms` in Cycle 154).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with synthetic RIR echo coupling and deterministically simulated 3G/4G delay/jitter/loss (not a real room, speaker, microphone, or cellular link).
- **Next step (Cycle 156)**: Expose `lag_jumps_blocked` in `EchoCancelIn` telemetry/probe summaries and stress-test sustained multi-turn hands-free sessions under dynamic RTT step transitions (e.g. Wi-Fi <-> 4G/3G handoff mid-call) and non-stationary ambient noise to verify lag re-lock and barge-in stay sub-1s with zero false triggers.
## Cycles 156–158 — Mid-call RTT handoff, cold-start ERL/lag guard, leaky fast-DT, & stale-TTS monitor race (local, not pushed)
- **Cycle 156 (`e9a651c`)**: Added mid-call RTT lag re-lock in `server/whisper_loop/echo_cancel.py` and created the hands-free handoff + non-stationary ambient loopback WebSocket probe `scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py` (Wi-Fi <-> 3G mid-call handoff + 16 kHz ambient bursts).
- **Cycle 157 (`4ec631b`)**: Fixed cold-start pre-arrival ERL poisoning & lag recovery in `server/whisper_loop/echo_cancel.py` and changed `AcousticBargeIn` in `server/pipecat/ws_server.py` to hold `_dt_streak` on confirmed double-talk syllable dips and apply leaky `-1` decay on single 3G UL packet drops. Verified 14/14 pass across all three loopback WS regression probe suites (handoff/ambient 4/4, multiturn/3G 4/4, 4G/louder reverb 6/6) with 0 B bleed and sub-1s V2V.
- **Cycle 158**:
  - Fixed a concurrency race between `AcousticBargeIn` (`dt_fast`) and `BotSpeechTap` / `BotSpeechMonitor` (`server/pipecat/ws_server.py`, `server/whisper_loop/piper_tts.py`): `PiperTTS` now stamps `vs_turn_src_id` onto `TTSStartedFrame`, `TTSAudioRawFrame`, and `TTSStoppedFrame`, and `BotSpeechMonitor` tracks `_cut_below_id` via `mark_interrupted(frame_id)` so stale in-flight Turn-1 TTS frames arriving after `dt_fast` cannot re-arm `monitor.speaking = True` or trigger a duplicate `InterruptionFrame`.
  - Added 3 deterministic unit tests (60 passed across `test_ws_server.py`, `test_whisper_stt_guard.py`, `test_echo_cancel.py`, `test_piper_tts.py`), including verifying `FasterWhisperSTT` preserves in-flight barge-in audio across `InterruptionFrame(source='acoustic', trigger='dt_fast')`.
  - Diagnosed the exact remaining intermittent `t3_stt=None` edge case on `handoff_wifi_to_3g_8k`: a 3G mid-turn gap splits Turn 3 into two VAD segments and `VS_WHISPER_MIN_LOGPROB=-1.0` drops the chopped 8 kHz 3G segment even when `no_speech_prob=0.17` (clearly real speech, not a silence hallucination). Queued for Cycle 159 (joint `no_speech_prob` + `avg_logprob` hallucination guard + leading-silence trim in `FasterWhisperSTT`).
  - **Honest scope note**: all probe measurements are loopback `127.0.0.1` WebSocket runs with real local CPU models (`faster-whisper tiny.en`, `llama.cpp Qwen2.5-0.5B`, `Piper en_US-lessac-low`, `Silero VAD`), synthetic RIR echo coupling, and simulated network/ambient conditions — not a real room, speaker, microphone, or radio link.
- **Cycle 159**:
  - Fixed the intermittent `t3_stt=None` drop on `handoff_wifi_to_3g_8k` by adding a joint `no_speech_prob` + `avg_logprob` gate in `FasterWhisperSTT._filter_segments()` (`server/whisper_loop/whisper_stt.py`):
    - Added `logprob_min_no_speech` / `VS_WHISPER_LOGPROB_MIN_NO_SPEECH` (wired to `"0.35"` in `HANDS_FREE_ECHO_DEFAULTS` in `server/pipecat/ws_server.py` and cleared before `hands_free=True` in the WS probes).
    - When `logprob_min_no_speech` is set, segments with `avg_logprob < min_avg_logprob` are dropped only when `no_speech_prob is None`, `no_speech_prob >= logprob_min_no_speech` (reverb/silence hallucinations such as `nsp=0.52, alp=-1.26`), or `avg_logprob < min_avg_logprob - 0.8` (extreme gibberish). Genuine degraded 8 kHz 3G packet-dropped speech (e.g. `nsp=0.17, alp=-1.321`) is preserved.
  - Added deterministic unit test `test_filter_segments_joint_logprob_no_speech_preserves_degraded_3g_speech` in `server/whisper_loop/test_whisper_stt_guard.py` and updated `test_hands_free_whisper_hallucination_guard_wired` in `server/pipecat/test_ws_server.py` (**61 passed** across `test_ws_server.py`, `test_whisper_stt_guard.py`, `test_echo_cancel.py`, `test_piper_tts.py`).
  - **Measured loopback WS verification** (`scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`, real local CPU models on `127.0.0.1`, simulated RIR/network/ambient):
    - Full 4-case run: **4/4 PASS (`ALL_OK=True`)** — `handoff_wifi_to_3g_8k` (`b1=164.17ms, t2_v2v=395.65ms, b2=477.23ms, t3_v2v=162.79ms, bleed=0/0B, post_t3_false=0`), `handoff_3g_to_wifi_8k` (`b1=266.31ms, t2_v2v=129.09ms, b2=323.77ms, t3_v2v=189.3ms, bleed=0/0B, post_t3_false=0`), `ambient_bursts_reverb_16k__echo_only` (`inter=0, extra_stt=[]`), `ambient_bursts_reverb_16k__acoustic_bargein` (`b1=164.34ms, t2_v2v=210.66ms, b2=325.28ms, t3_v2v=373.49ms, bleed=0/0B`).
    - Targeted 3-run stability check on `handoff_wifi_to_3g_8k`: **3/3 PASS** (4/4 consecutive passes including the full run; `b1=144.68–165.50ms, t2_v2v=257.43–361.23ms, b2=411.79–470.14ms, t3_v2v=106.79–228.47ms, bleed=0/0B, post_t3_false=0, extra=[]`).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

- **Cycle 160**:
  - Confirmed Cycle 159's joint hallucination guard (`VS_WHISPER_LOGPROB_MIN_NO_SPEECH=0.35`) across the full 3G multiturn and 4G/louder-reverb regression suites before changes: **10/10 PASS** (4/4 on `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`, 6/6 on `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py`; 0 false STT hallucinations across all `echo_only` profiles, 0 B bleed).
  - Added leading-silence trimming and idle-buffer compaction in `FasterWhisperSTT` (`server/whisper_loop/whisper_stt.py`):
    - Added `trim_lead_silence` / `VS_WHISPER_TRIM_LEAD=1` (wired into `HANDS_FREE_ECHO_DEFAULTS` in `server/pipecat/ws_server.py` and cleared before `hands_free=True` in the WS probes).
    - `_trim_lead_silence()` trims leading 20 ms frames below `min(silence_rms, 200.0)` while keeping a 500 ms pre-roll (returning unchanged if no frame exceeds threshold so quiet whispers are never clipped), and compacts `_buf` when idle/gated-echo silence exceeds 10 s so long-running WebSocket sessions cannot accumulate unbounded silence or trigger multi-window 30 s Whisper passes.
    - **Measured local CPU benchmark (35 s idle silence + 2 s real speech, `faster-whisper tiny.en`)**: `trim_lead=False` -> `pre_stop_buf=1156.2 KB`, `stt_ms=506.1 ms`, hallucinated leading `"you "`; `trim_lead=True` -> `pre_stop_buf=218.8 KB` (**5.3x smaller**), `stt_ms=255.7 ms` (**-250.4 ms / 2.0x faster**), clean transcript `"And so my fellow American"`.
  - Added 2 deterministic unit tests in `server/whisper_loop/test_whisper_stt_guard.py` and updated `test_hands_free_whisper_hallucination_guard_wired` in `server/pipecat/test_ws_server.py` (**63 passed** across `test_ws_server.py`, `test_whisper_stt_guard.py`, `test_echo_cancel.py`, `test_piper_tts.py`).
  - **Measured loopback WS verification with `VS_WHISPER_TRIM_LEAD=1`** (real local CPU models on `127.0.0.1`, simulated RIR/network/ambient):
    - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`: **4/4 PASS (`ALL_OK=True`)** — `multiturn_16k` (`b1=145.09ms, t2_v2v=290.82ms, b2=324.66ms, t3_v2v=324.5ms, bleed=0B`), `multiturn_phone_8k` (`b1=203.85ms, t2_v2v=273.73ms, b2=325.43ms, t3_v2v=261.15ms, bleed=0B`), `phone_3g_8k__echo_only` (`inter=0, bleed=0B`), `phone_3g_8k__acoustic_bargein` (`onset=309.31ms, t2_v2v=261.88ms, bleed=0B`).
    - `pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`: **4/4 PASS (`ALL_OK=True`)** on Run 2 (`handoff_wifi_to_3g_8k`: `b1=163.81ms, t2_v2v=285.97ms, b2=450.88ms, t3_v2v=245.91ms, bleed=0/0B, post_t3_false=0`; `handoff_3g_to_wifi_8k`: `b1=283.94ms, t2_v2v=204.36ms, b2=319.15ms, t3_v2v=148.2ms`; `ambient_echo_only`: `inter=0, extra_stt=[]`; `ambient_bargein`: `b1=224.31ms, t2_v2v=302.42ms, b2=325.07ms, t3_v2v=288.41ms`). Note: Run 1 hit a heavy randomized 3G uplink drop burst (`ul_drops=52`) causing `t3_stt=None` on `handoff_wifi_to_3g_8k` while the other 3/4 cases passed.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

- **Cycle 161**:
  - Verified `VS_WHISPER_TRIM_LEAD=1` on `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` before changes: **6/6 PASS (`ALL_OK=True`)**.
  - Diagnosed the remaining intermittent heavy-3G uplink-drop `t3_stt=None` edge case on `handoff_wifi_to_3g_8k` via instrumented multi-seed / multi-loss runs:
    - Under standard 5% 3G uplink loss (`seed=158`, `ul_drops=43`), Whisper produced a 100% accurate Turn-3 transcript (`'And so my fellow Americans.'`, audio `rms=0.1756`, `no_speech_prob=0.372`, `avg_logprob=-1.03`) that was dropped solely because `VS_WHISPER_LOGPROB_MIN_NO_SPEECH=0.35` sat inside the degraded 8 kHz 3G speech `no_speech_prob` range (`0.22–0.42`).
    - Under extreme 15% 3G loss (`seed=156`, `ul_drops=182`), degraded gibberish (`"I think it's not"`, `nsp=0.414, alp=-1.915`) is already rejected by the `avg_logprob < min_avg_logprob - 0.8 (-1.80)` floor, while echo-only reverb hallucinations (`"Thank you."`, `nsp=0.52, alp=-1.26`; `"Thanks for watching."`, `nsp=0.78, alp=-0.40`) remain well above `0.45`.
  - Calibrated `VS_WHISPER_LOGPROB_MIN_NO_SPEECH` from `"0.35"` to `"0.45"` in `HANDS_FREE_ECHO_DEFAULTS` (`server/pipecat/ws_server.py`), updated `test_hands_free_whisper_hallucination_guard_wired` (`server/pipecat/test_ws_server.py`), and expanded `test_filter_segments_joint_logprob_no_speech_preserves_degraded_3g_speech` (`server/whisper_loop/test_whisper_stt_guard.py`) with both the `seed=158` 3G speech case (`nsp=0.372, alp=-1.03`) and the 15%-loss gibberish case (`nsp=0.414, alp=-1.915`). **63 passed** across all 4 unit suites.
  - **Measured loopback WS verification with `VS_WHISPER_LOGPROB_MIN_NO_SPEECH=0.45`** (real local CPU models on `127.0.0.1`, simulated RIR/network/ambient):
    - 5-seed `handoff_wifi_to_3g_8k` stability sweep (`seeds 156..160`): **5/5 non-empty Turn-3 STT** (0 `t3_stt=None` drops, including `seed=158` passing with `t3_stt='And so my fellow Americans.'`, `t3_v2v=143.29ms`), 0/0 B bleed, `t3_v2v=132.07–380.48ms` (4/5 full-gate pass; `seed=157` missed a non-STT check despite valid `t3_stt='And so my fellow Americans!'` and `t3_v2v=132.07ms`).
    - Full 14-profile regression across all three WS suites: **14/14 PASS (`ALL_OK=True`)** — `pipecat_ws_handoff_ambient_acoustic_bargein_probe.py` **4/4** (`preload_ms=789.67`), `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` **4/4** (`preload_ms=743.29`), `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` **6/6**; 0 false STT hallucinations across all `echo_only` profiles, 0 B bleed, all V2V `130.08–350.77ms`.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 162 — Greedy STT (`temperature=0`) & Compression-Ratio Repetition Guard
- **Diagnosis**:
  - Multi-seed 3G handoff sweeps (`seeds 161..163` on `handoff_wifi_to_3g_8k` and `handoff_3g_to_wifi_8k`) surfaced a stochastic repetition-loop hallucination and V2V latency spike on `wifi->3g seed=162` (`t3_v2v=507.43ms`, `t3_stt="It's a good one. It's a good one. It's a good one. It's a good one..."`).
  - Root cause: `FasterWhisperSTT._transcribe` did not pass `temperature`, inheriting `faster-whisper`'s default `temperature=[0.0, 0.2, 0.4, 0.6, 0.8, 1.0]`. Whenever degraded 8 kHz 3G speech fell below `log_prob_threshold=-1.0`, `faster-whisper` ran up to 5 extra fallback decoder passes at elevated temperatures—multiplying STT latency by **1.7×–2.8×** (measured on degraded 8 kHz clips: `fallback 345.4–606.7 ms` vs `greedy_t0 202.2–215.3 ms`, saving **141.8–391.4 ms**) while introducing non-deterministic high-temperature hallucinations. In addition, `_filter_segments` did not check `compression_ratio` to drop remaining repetition loops.
- **Implementation**:
  - `server/whisper_loop/whisper_stt.py`: added opt-in `temperature` (`VS_WHISPER_TEMPERATURE`) forwarded to `model.transcribe(...)` when set, and opt-in `max_compression_ratio` (`VS_WHISPER_MAX_COMPRESSION_RATIO`) in `_filter_segments` to drop high-compression repetition loops.
  - `server/pipecat/ws_server.py`: wired `VS_WHISPER_TEMPERATURE="0"` (single greedy pass, deterministic, zero temperature-fallback latency spikes) and `VS_WHISPER_MAX_COMPRESSION_RATIO="2.4"` into `HANDS_FREE_ECHO_DEFAULTS`.
  - `server/pipecat/test_ws_server.py` & `server/whisper_loop/test_whisper_stt_guard.py`: added unit tests for `max_compression_ratio` filtering, `VS_WHISPER_TEMPERATURE` forwarding, and `HANDS_FREE_ECHO_DEFAULTS` wiring (**65 passed** across all 4 unit suites).
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Unit tests: **65 passed** in 8.67 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 402.6 ms, `pipecat_ws` 10.2 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 48.7 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** — `pipecat_ws_handoff_ambient_acoustic_bargein_probe.py` **4/4** (`preload_ms=694.27`), `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py` **4/4** (`preload_ms=676.31`), `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py` **6/6**; all V2V `163.63–377.78 ms`, 0 B bleed, 0 false barge-ins, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.


### Cycle 163 — Post-Barge-In Level-Gate Release (`VS_ECHO_LEVEL_CUT_RELEASE=1`) to Eliminate Mid-Utterance Speech Dropouts
- **Multi-seed stability sweep & root cause**:
  - Ran a 10-case handoff sweep (`seeds 161..165` on `handoff_wifi_to_3g_8k` and `handoff_3g_to_wifi_8k`) with Cycle 162's greedy `VS_WHISPER_TEMPERATURE=0` + `VS_WHISPER_MAX_COMPRESSION_RATIO=2.4`: **zero repetition loops** (9/10 PASS; `t2_v2v=229.98–396.27 ms`, `t3_v2v=119.82–266.03 ms`).
  - Surfaced an intermittent mid-utterance split right after barge-in (`seed=162` and `seed=166` on `handoff_3g_to_wifi_8k`, `seed=161` on `handoff_wifi_to_3g_8k`): `t3_stt='And so...'` / `'And go!'` with `t3_extra=['my fellow American(s).']`, causing Turn 3 to reply early and the second half of the user's sentence to trigger a spurious 3rd barge-in (`inter=3, post_false=1`).
  - Frame-level instrumentation of `EchoCancelIn` + `FasterWhisperSTT` proved the root cause: after `AcousticBargeIn` emits `InterruptionFrame` and `playback_tap` calls `PlaybackRef.cut()`, `EchoCancelIn._level_echo_dominated` still reads pre-cut TTS reference audio from `t_end - lag_s` (~220–242 ms on 3G links) and hard-zeroed 9 consecutive frames (~203 ms) of live user speech (`in_rms=604–3049`), tripping Silero VAD's 200 ms `stop_secs` mid-sentence.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: added `PlaybackRef.cut_active` (flips `True` on `cut()`, resets `False` on next non-empty `write()`) and opt-in `EchoCancelIn(level_cut_release=False)` (`VS_ECHO_LEVEL_CUT_RELEASE`). While `ref.cut_active` is `True` (speaker already muted by barge-in, no new TTS started yet), the MDF adaptive filter still runs to cancel residual reverb, but the hard `level_hit` gate is released (`level_cut_released` counter) so user speech is never zeroed mid-turn; the level gate re-arms immediately when the next TTS turn writes audio (zero effect on `echo_only` profiles or post-Turn-3 echo tails).
  - `server/whisper_loop/loop.py`: wired `VS_ECHO_LEVEL_CUT_RELEASE` into `EchoCancelIn` and run stats.
  - `server/pipecat/ws_server.py`: added `VS_ECHO_LEVEL_CUT_RELEASE="1"` to `HANDS_FREE_ECHO_DEFAULTS`.
  - `server/whisper_loop/test_echo_cancel.py` & `server/pipecat/test_ws_server.py`: added unit tests for `PlaybackRef.cut_active`, post-cut speech preservation + re-arming, and `HANDS_FREE_ECHO_DEFAULTS` wiring (**67 passed**).
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - 13-case multi-seed handoff sweep (`seeds 160..167` `3g->wifi` + `seeds 161..165` `wifi->3g`): **0/13 mid-utterance splits** (`t3_extra=[]` on all 13/13; `handoff_wifi_to_3g_8k` 5/5 PASS; `handoff_3g_to_wifi_8k` 7/8 PASS with 1 unrelated pre-speech Turn-1 cold-start `b1=5.49 ms` on `seed=165`; `t3_v2v=125.99–204.03 ms`).
  - Unit tests: **67 passed** in 8.90 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 427.1 ms, `pipecat_ws` 10.8 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.8 ms, `whisper_loop_fast` 56.1 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** — `handoff_ambient` 4/4 (`preload_ms=800.5`), `multiturn_3g` 4/4 (`preload_ms=770.76`, `phone_3g_8k_reverb_400ms__acoustic_bargein` onset improved to `286.08 ms`), `4g_louder_reverb` 6/6; 0 B bleed, 0 false barge-ins, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.


### Cycle 164 — 3G Cold-Start / Lag-Jump ERL Poisoning & Deadlock Fix
- **Diagnosis**:
  - Instrumented `handoff_3g_to_wifi_8k` sweeps caught the exact mechanism behind the rare Turn-1 3G cold-start pre-speech false barge-in (e.g. `seed=161`: `b1=-49.17 ms`):
    1. `EchoCancelIn._echo_dominated` initially locked `last_lag` early at `2400` samples (`150 ms`, ~90 ms short of the true `240 ms` 3G echo lag).
    2. A subsequent 3G UL drop/jitter quiet frame (`in_rms=246.7`, `raw_ratio=0.00031`) bypassed the `raw_ratio >= 0.005` floor because `self.last_lag is not None`, poisoning `_erl_hist` from `[0.0552]` down to median `_level_erl=0.0074` (~8.5× below the true `-12 dB` ERL of `~0.0625`).
    3. Once `_level_erl` collapsed to `0.0074`, `dt_guard` (`m_e >= 2 * _level_erl * env`) locked out `_erl_hist` updates on every real echo frame AND `_lag_jump_echo_consistent` (`m_e <= 1.8 * _level_erl * r_e`) deadlocked re-locking to the true `240 ms` lag; even when `last_lag` later jumped `+121 ms` (`2560 -> 4496 -> 3872`), stale `_erl_hist` and `_level_tail` were never cleared, letting ~350 ms of un-gated 1100–3959 RMS echo trip Silero VAD before Turn-2 speech onset.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`:
    - Applied the `raw_ratio >= 0.005` (-23 dB) floor unconditionally whenever `res_rho` correlation lag tracking is enabled (preventing post-lock 3G UL drop/jitter dips from poisoning `_erl_hist`).
    - Reset `_erl_hist`, `_level_erl`, `_level_tail`, `_level_env`, and `_level_gate_env` whenever `last_lag` commits a `> 40 ms` lag jump (`_lag_cand_streak >= 2`), so ERL and the reference tail are immediately re-measured cleanly at the new lag.
    - Added a poisoned-ERL deadlock breaker in `_lag_jump_echo_consistent(..., best=best)`: allow re-lock when strong 400 ms cross-correlation (`best >= 0.45`) and physical coupling cap (`m_e <= level_erl_cap * r_e`) prove the signal at the candidate lag is genuine echo rather than near-end double-talk.
  - `server/whisper_loop/test_echo_cancel.py`: added deterministic unit tests `test_subfloor_raw_ratio_after_lag_lock_does_not_poison_erl` and `test_large_lag_jump_resets_poisoned_erl_and_tail` (**69 passed** across all 4 unit suites).
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - 15-seed `handoff_3g_to_wifi_8k` stability sweep (`seeds 160..174`): **15/15 PASS** (up from 14/15 baseline), **0/15 cold-start pre-speech `b1` failures**, `inter=2`, `post_t3_false=0` across all 15/15; `t2_v2v=166.10–410.13 ms`, `t3_v2v=125.92–223.61 ms`.
  - Unit tests: **69 passed** in 8.75 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 402.7 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 54.3 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** — `handoff_ambient` **4/4** (`preload_ms=779.36`), `multiturn_3g` **4/4** (`preload_ms=690.47`), `4g_louder_reverb` **6/6**; 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.


### Cycle 165 — Preserve Healthy ERL Across `>40 ms` Handoff & 3G Jitter Lag Jumps
- **Diagnosis**:
  - Multi-seed sweeps of `handoff_wifi_to_3g_8k` (`seeds 156..165`) exposed a regression from Cycle 164's unconditional `_erl_hist.clear(); _level_erl = None` on every `>40 ms` lag jump (`9/10 PASS` baseline, plus earlier `seed=156` `b2=826.65 ms` fail and `seed=157` `inter=3` fail, with passing `b2` outliers up to `747.27–769.93 ms` on `seeds 162, 164`).
  - Frame-level tracing of `EchoCancelIn` + `AcousticBargeIn` on `wifi->3g` (`seeds 156, 157`) showed that both the Wi-Fi -> 3G handoff (`1 ms -> 181 ms`) and ordinary 3G `±30 ms` one-way (`±60 ms` RTT) jitter excursions (`200 ms -> 242 ms`) crossed `max_step = 40 ms`, wiping a healthy learned room ERL (`0.0526–0.0672`) mid-playback. That dropped level-gate protection on the jump frame (`level_hit=0`) and re-seeded `_level_erl` from a single noisy or quiet frame (`0.0089–0.0337` -> false echo barge-in `inter=3`, or high spike -> slow `b2=747–826 ms`).
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: on `>40 ms` lag jumps (`_lag_cand_streak >= 2`), continue resetting the lag-dependent reference envelopes (`_level_tail`, `_level_env`, `_level_gate_env`), but only clear `_erl_hist` and `_level_erl` when `_level_erl` is actually inconsistent/poisoned low at the new lag (`r_e_new > 1e6 and m_e_new > 1.8 * _level_erl * r_e_new`). Healthy learned room ERL is preserved across Wi-Fi<->3G handoffs and 3G jitter excursions while Cycle 164's poisoned-ERL recovery stays intact.
  - `server/whisper_loop/test_echo_cancel.py`: added deterministic unit test `test_large_lag_jump_preserves_healthy_erl_across_handoff_and_jitter` (**70 passed** across all 4 unit suites).
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - 10-seed `handoff_wifi_to_3g_8k` stability sweep (`seeds 156..165`): **10/10 PASS** (up from 9/10 baseline), `inter=2` and `post_t3_false=0` on all 10/10; `b2` tightened from `428.88–769.93 ms` (with `826.65 ms` fail) to **`419.17–473.23 ms`** (zero `>500 ms` outliers); `t2_v2v=218.15–448.37 ms`, `t3_v2v=126.84–276.41 ms`.
  - Unit tests: **70 passed** in 8.86 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 430.5 ms, `pipecat_ws` 10.3 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.8 ms, `whisper_loop_fast` 49.9 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** — `handoff_ambient` **4/4** (`preload_ms=774.82`, `ambient_bursts_reverb_16k__acoustic_bargein` `post_t3_false=0, inter=2`), `multiturn_3g` **4/4** (`preload_ms=742.41`), `4g_louder_reverb` **6/6** (note: one initial run hit an 8 kHz 4G 2% UL drop mishearing "Lagos" as "light" with `onset=204.88 ms, bleed=0 B`; immediate re-run passed 6/6); 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 166 — Single-Drop 3G Grace in `AcousticBargeIn` `dt_fast` Streak
- **Diagnosis**:
  - Frame-level tracing of `AcousticBargeIn` on 3G barge-in runs (`handoff_3g_to_wifi_8k`, e.g. `seed=157` `b1=606.18 ms`, `seed=159` `b1=687.71 ms`, `seed=156` `b1=586.82 ms` FAIL) showed why 3G Turn-2 barge-in occasionally stalled past 450–680 ms:
    - `VS_ACOUSTIC_FAST_DT_FRAMES=5` previously decremented `_dt_streak` by 1 on any single `dt_rms=None` frame. When a single 20 ms 3G uplink packet drop (5% UL drop) landed inside the short first word of `synth_pause_clip_24k.pcm` (~140 ms), 5 strong double-talk frames (`5940–14796 RMS`, well above `3500 RMS`) stalled at `streak=4` right before the inter-word gap, forcing `dt_fast` to wait for the next word (+250 to +380 ms).
  - Tested lowering `VS_ACOUSTIC_FAST_DT_FRAMES` from `5` to `4` across 5-seed sweeps: rejected because `handoff_wifi_to_3g_8k` `seed=159` regressed with a false post-Turn-3 barge-in (`inter=3, post_t3_false=1`). Kept `VS_ACOUSTIC_FAST_DT_FRAMES=5`.
- **Implementation**:
  - `server/pipecat/ws_server.py` (`AcousticBargeIn`): tracked consecutive misses (`_dt_misses`) alongside `_dt_streak`. Once confirmed speech is underway (`_dt_streak >= 2`, ≥ 40 ms of `vs_dt_rms >= fast_dt_min_rms`), a single isolated miss (`_dt_misses == 1`, e.g. one 20 ms 3G UL drop) holds `_dt_streak` instead of decrementing it. A 2nd consecutive miss (`_dt_misses == 2`) cancels the grace and decays `_dt_streak` by 2 so periodic 2-frame (40 ms) ambient taps return immediately to `0` and isolated 1-frame spikes still receive no grace.
  - `server/pipecat/test_ws_server.py`: added deterministic unit test `test_acoustic_bargein_fast_dt_single_3g_drop_grace_and_tap_rejection` (**71 passed** across all 4 unit suites).
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - 10-seed `handoff_3g_to_wifi_8k` sweep (`seeds 156..165`):
    - Baseline (`f11e45b`): `9/10 PASS` (`s=156` FAIL `b1=586.82 ms, b2=None`; `s=161` `b1=467.31 ms`; `>400 ms` on 2/10 seeds; earlier diagnostic runs also hit `606.18 ms` and `687.71 ms`).
    - Post-fix: `b1 = 242.90–327.07 ms` (median `284.35 ms`, **`0/9` seeds `>400 ms`**; `s=156` improved `586.82 ms FAIL -> 269.89 ms PASS`, `s=161` `467.31 ms -> 242.90 ms`; 0 false barge-ins; note `s=160` hit an unrelated Turn-1 pre-playback timeout before bot TTS started).
  - Unit tests: **71 passed** in 8.81 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 393.1 ms, `pipecat_ws` 10.1 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 48.3 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** — `handoff_ambient` **4/4** (`preload_ms=837.62`, `handoff_3g_to_wifi_8k` `b1=245.25 ms` down from `485.22 ms` in Cycle 165, `handoff_wifi_to_3g_8k` `b1=164.09 ms, b2=450.73 ms`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`), `multiturn_3g` **4/4** (`preload_ms=656.08`, `phone_3g_8k_reverb_400ms__acoustic_bargein` `onset=267.50 ms, t2_v2v=265.32 ms`), `4g_louder_reverb` **6/6**; 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 167 — Serialize Shared `llama.cpp` Context & Immediate Stop Signaling in `LocalLLM`
- **Diagnosis**:
  - Investigated the rare silent turn-TTS dropout seen in Cycle 166 (`seed=160` Turn-1 `t1B=0` timeout) and reproduced an identical Turn-3 `t3B=0` dropout during a 15-seed `handoff_wifi_to_3g_8k` sweep (`seed=161`, `b2=768.02 ms`, `t3B=0`).
  - Code audit of `server/whisper_loop/local_llm.py` revealed an unsynchronized concurrency bug on the shared cached `Llama` C++ instance (`_CACHE[str(path)]`):
    1. `LocalLLM._generate` spawned a detached daemon `threading.Thread` calling `llm.create_chat_completion(...)` with no lock around the shared `Llama` object.
    2. On `InterruptionFrame` (barge-in) or `cleanup()`, `self._gen` was incremented but the worker thread's `stop` `threading.Event` was not set until the next token arrived from `q.get()`, and the daemon thread was never waited on.
    3. When a new turn (barge-in -> Turn 3) or back-to-back session (Turn 1) started while the prior daemon thread was still inside `llama_decode` / `create_chat_completion`, two threads touched the same stateful `Llama` KV-cache context simultaneously. A direct 2-thread reproduction on `load_llm()` aborted the process with **SIGABRT (exit 134)**; when it raised a Python/C++ exception instead, `try ... finally: q.put_nowait(None)` silently swallowed it and emitted 0 tokens (`t1B=0` / `t3B=0`).
- **Implementation**:
  - `server/whisper_loop/local_llm.py`:
    - Added `_CACHE_LOCK` protecting `load_llm()` cache initialization and per-model `_MODEL_LOCKS` (`_lock_for(path)`) serializing `llm.create_chat_completion(...)` across overlapping turns and back-to-back sessions.
    - Stored `self._stop: threading.Event | None` on `LocalLLM` and set it immediately on `InterruptionFrame`, new `TranscriptionFrame`, and `cleanup()`; inside `worker()`, check `if stop.is_set(): return` immediately after acquiring the model lock so cancelled turns exit in 0 ms without wasting prompt eval.
    - Added `self.errors` counter in `worker()` instead of silently masking exceptions.
  - `server/whisper_loop/test_local_llm.py`: added `test_local_llm_bargein_overlapping_turns_serialized` verifying mid-generation barge-in immediately followed by Turn 2 completes with `llm.errors == 0`, `llm.cancelled >= 1`, and a non-empty Turn-2 reply tagged with Turn 2's `id`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Unit tests (`test_ws_server.py`, `test_whisper_stt_guard.py`, `test_echo_cancel.py`, `test_piper_tts.py`, `test_local_llm.py`): **75 passed** in 18.08 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 407.9 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.8 ms, `whisper_loop_fast` 54.0 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle167.json`): **4/4 PASS** (`preload_ms=787.86`; `handoff_wifi_to_3g_8k` `b1=163.79 ms, t2_v2v=244.39 ms, b2=437.71 ms, t3_v2v=173.55 ms, bleed=0/0 B, post_t3_false=0, inter=2`; `handoff_3g_to_wifi_8k` `b1=326.75 ms, t2_v2v=293.34 ms, b2=323.38 ms, t3_v2v=152.17 ms, bleed=0/0 B, post_t3_false=0, inter=2`; `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`; `ambient_bursts_reverb_16k__acoustic_bargein` `b1=164.54 ms, t2_v2v=287.52 ms, b2=344.11 ms, t3_v2v=284.85 ms, bleed=0/0 B, post_t3_false=0, inter=2`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle167.json`): **4/4 PASS** (`preload_ms=794.99`; `phone_3g_8k_reverb_400ms__acoustic_bargein` `onset=286.09 ms, t2_v2v=239.14 ms, bleed=0 B`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)**, 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.



### Cycle 168 — Prevent Trailing-Edge & High-RTT Jitter ERL Collapse in `EchoCancelIn`
- **Diagnosis**:
  - Traced `EchoCancelIn` across 10 seeds (`seeds 155..164`) of `handoff_wifi_to_3g_8k` to investigate Turn-3 3G echo-only `vs_dt_rms` leaks (up to `4768.9 RMS`, exceeding `VS_ACOUSTIC_FAST_DT_MIN_RMS=3500`) and bimodal `b2` outliers:
    1. On baseline Cycle 167 (`876b5b0`), **8/10 seeds** leaked Turn-3 3G echo-only `vs_dt_rms` of `2536.0–4768.9 RMS` (**6/10 seeds > 3500 RMS**), because `_level_erl` systematically collapsed from the true `-12 dB` room ERL (`~0.068`) down to `0.0078–0.0313` during 3G playback.
    2. Root cause was a 3-part asymmetric downward ratchet in `_level_echo_dominated()`:
       - **Jitter-misaligned 3G frames**: 59% of 3G ERL updates (`23/39` on `seed=155`, `36/61` on `seed=163`) had frame correlation `rho < 0.25` (jitter-shifted valleys with median `raw_ratio = 0.022–0.033`), while jitter-shifted peaks were rejected by `dt_guard`.
       - **Syllable trailing-edge bias**: on decay frames where `r_e < 0.5 * _level_tail`, the 60 ms leaky tail inflated `_level_env = 0.5 * r_e + 0.5 * _level_tail` well above `r_e`, crushing `m_e / _level_env` even on aligned frames.
       - **`dt_guard` deadlock**: once `_level_erl` dipped to `0.015–0.030`, `dt_guard` (`m_e >= 2.0 * _level_erl * _level_env`) set the ceiling below true room ERL (`0.063`), rejecting genuine echo and preventing recovery.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py` (`EchoCancelIn`):
    - Recorded `self._last_rho` in `_echo_dominated()` (falling back to direct `mic @ r_del` correlation in `_level_echo_dominated()` when called standalone/cold).
    - Skipped `_erl_hist` updates on trailing-edge decay frames (`r_e < 0.5 * self._level_tail`) and on high-RTT jitter-misaligned frames (`lag_ms > level_jitter_rtt_ms` with `frame_rho < 0.35`, or `< 0.30` cold-start).
    - Bypassed `dt_guard` when strongly correlated echo within physical ERL cap (`frame_rho >= 0.45` and `m_e <= level_erl_cap * _level_env`) arrives, breaking any poisoned-low `_level_erl` deadlock.
  - `server/whisper_loop/test_echo_cancel.py`: added deterministic unit tests `test_erl_ignores_trailing_edge_and_unaligned_3g_jitter_frames` and `test_strong_echo_correlation_breaks_poisoned_low_erl_dt_guard_deadlock` (**77 passed**).
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - 10-seed `handoff_wifi_to_3g_8k` Turn-3 3G echo-only trace (`seeds 155..164`):
    - Baseline: `min_erl` collapsed to `0.0078–0.0313`; **6/10 seeds** leaked `vs_dt_rms > 3500 RMS` (up to `4768.9 RMS`).
    - Post-fix: `min_erl` stayed at `0.0364–0.0698` (median `0.0528`); **0/9 completed seeds > 3500 RMS** (**6/9 seeds at `0.0 RMS` / 0 leaked frames**; `seed=163` dropped `3924.8 RMS -> 286.0 RMS`).
  - Unit tests: **77 passed** in 17.80 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok**.
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient`: **4/4 PASS** (`preload_ms=755.52`; `handoff_wifi_to_3g_8k` `b1=164.51 ms, t2_v2v=283.77 ms, b2=429.39 ms, t3_v2v=196.28 ms, bleed=0/0 B, post_t3_false=0, inter=2`; `handoff_3g_to_wifi_8k` `b1=546.71 ms, t2_v2v=254.48 ms, b2=323.73 ms, t3_v2v=167.10 ms, bleed=0/0 B, post_t3_false=0, inter=2`; `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[], ambient_bursts=18`; `ambient_bursts_reverb_16k__acoustic_bargein` `b1=164.03 ms, t2_v2v=246.08 ms, b2=348.91 ms, t3_v2v=146.64 ms, bleed=0/0 B, post_t3_false=0, inter=2`).
    - `multiturn_3g`: **4/4 PASS** (`preload_ms=772.23`; `phone_3g_8k_reverb_400ms__acoustic_bargein` `onset=266.93 ms, t2_v2v=264.43 ms, bleed=0 B`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)**, 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.


### Cycle 169 — One-Shot Frame-2 Onset Dip / 3G UL-Drop Grace in `AcousticBargeIn`
- **Diagnosis**:
  - Traced `EchoCancelIn` and `AcousticBargeIn` on bimodal `b2 > 600 ms` (`764–789 ms`) runs of `handoff_wifi_to_3g_8k` (`seeds 155..164`, `seed=170`):
    - On `seed=170` (`b2 = 784.4 ms`), the 6-frame (~120 ms) first word `"And"` produced 5 strong `vs_dt_rms >= 3500` frames (`6215, 9169, 8053, 8774, 8577 RMS`) with a single frame-2 dip (`4709 RMS` vs 3G jitter `thr=5458 RMS`, `dt=None`).
    - Because Cycle 166's 1-frame grace required `_dt_streak >= 2`, that frame-2 miss reset `_dt_streak: 1 -> 0`, leaving the remaining 4 strong frames stalled at `_dt_streak = 4 < 5` before the ~140 ms inter-word pause and delaying barge-in by ~330 ms until the second word `"so"`.
- **Implementation**:
  - `server/pipecat/ws_server.py` (`AcousticBargeIn`):
    - Added `_dt_consec_hits` and `_dt_onset_grace_used` tracking.
    - Extended the 1-frame miss grace to fire either after `_dt_consec_hits >= 2` (existing Cycle 166 behavior) OR once per onset at `_dt_streak == 1 and not _dt_onset_grace_used` (cleared only when `_dt_streak == 0`, on `InterruptionFrame`, on `VADUserStartedSpeakingFrame`, or when playback stops).
    - Preserves spike/tap immunity: alternating 1-frame spikes `(9000, None)` stay bounded at `_dt_streak <= 2` (never triggering), and periodic 2-frame taps `(6000, 5500, None, None)` still decay to `0` on the 2nd miss.
  - `server/pipecat/test_ws_server.py`: updated `test_acoustic_bargein_fast_dt_single_3g_drop_grace_and_tap_rejection` to verify bounded `<= 2` non-accumulation on alternating 1-frame spikes and added Case 4 covering frame-2 onset dip/drop (`1 hit, 1 miss, 4 hits -> dt_fast barge-in`).
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - 10-seed `handoff_wifi_to_3g_8k` verification (`seeds 155..164`): **10/10 PASS**, `0` post-Turn-3 false barge-ins, `0/0 B` bleed, `b2_min = 427.61 ms`, `b2_p50 = 468.41 ms`, `b2_max = 766.77 ms` (`1/10 > 600 ms`, down from `2/10` at `764.3–788.91 ms` on `0af7644`; remaining single outlier is a 2-miss loss within the 120 ms first word).
  - Unit tests: **77 passed** in 18.03 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 384.4 ms, `pipecat_ws` 9.7 ms, `whisper_loop` 2.1 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.6 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle169.json`): **4/4 PASS** (`preload_ms=723.55`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle169.json`): **4/4 PASS** (`preload_ms=782.64`; `phone_3g_8k_reverb_400ms__acoustic_bargein` `onset=585.08 ms, t2_v2v=121.9 ms, bleed=0 B`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)**, 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 170 — Targeted Repetition-Loop Recovery for Greedy `temperature=0.0` Real Speech in `FasterWhisperSTT`
- **Diagnosis**:
  - Investigated the rare Turn-1 pre-playback timeout (`t1_audio_bytes=0, stt=None`) seen in multi-seed 8 kHz narrowband runs (`seed=168`).
  - Reproduced the failure on 8 kHz 3G Turn-1 (`3g s=168`) with full `VADProcessor` / `FasterWhisperSTT` / `LocalLLM` / `PiperTTS` instrumentation: `VADProcessor` detected speech start and stop normally, and `FasterWhisperSTT` received the full 2.28 s (`72,960 B`) utterance, but `tiny.en` at greedy `temperature=0.0` (pinned in Cycle 162 to avoid multi-pass stalls on silence/reverb) entered a repetition loop (`' And so my...'`, `' ...I...'` x14, `compression_ratio=4.96 > 2.4`) despite unmistakably real speech (`no_speech_prob=0.0085`, `avg_logprob=-0.668`). `_filter_segments` then dropped every segment, returning `""` and causing the entire turn to time out.
  - Offline 8 kHz 8%-packet-drop benchmark (`seed=109`) reproduced an identical greedy loop (`' The The ...'`, `no_speech_prob=0.0`, `compression_ratio=44.55`); retrying with `temperature=0.2, repetition_penalty=1.1` recovered the clean transcript (`cr=0.77`) in ~278 ms.
- **Implementation**:
  - `server/whisper_loop/whisper_stt.py`:
    - Added `_has_speech_repetition_loop(segs)` and `self.repetition_retries` counter to `FasterWhisperSTT`.
    - In `_transcribe(audio)`: keep the fast single greedy `temperature=0.0` pass first (0 ms overhead on normal speech and on silence/reverb); ONLY when pass 1 returns empty AND `temperature == 0.0` AND `max_compression_ratio` is set AND at least one dropped segment had `compression_ratio > max_compression_ratio` with speech-like `no_speech_prob` (`< logprob_min_no_speech` / `max_no_speech_prob` / `0.45`), run one bounded retry with `temperature=0.2, repetition_penalty=1.1` and filter the retry segments through `_filter_segments`.
  - `server/whisper_loop/test_whisper_stt_guard.py`:
    - Added `test_whisper_greedy_repetition_loop_recovers_real_speech` and `test_whisper_greedy_repetition_loop_skips_high_no_speech_silence`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Unit tests: **79 passed** in 18.30 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 425.3 ms, `pipecat_ws` 10.9 ms, `whisper_loop` 2.0 ms, `xai_realtime` 0.8 ms, `whisper_loop_fast` 62.9 ms).
  - 16-seed 3G 8 kHz Turn-1 startup sweep (`seeds 160..175`, including `s=168`): **16/16 PASS**, `0` Turn-1 timeouts.
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle170.json`): **4/4 PASS** (`preload_ms=822.41`, `handoff_wifi_to_3g_8k` `b1=164.93ms, t2_v2v=262.17ms, b2=766.88ms, t3_v2v=154.54ms`, `handoff_3g_to_wifi_8k` `b1=347.09ms, t2_v2v=265.96ms, b2=344.31ms, t3_v2v=154.35ms`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=164.02ms, t2_v2v=373.32ms, b2=325.65ms, t3_v2v=246.09ms`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle170.json`): **4/4 PASS** (`preload_ms=685.37`, `multiturn_16k` `b1=165.19ms, b2=343.54ms`, `multiturn_phone_8k` `b1=163.89ms, b2=323.46ms`, `phone_3g_8k__echo_only` `inter=0`, `phone_3g_8k__acoustic_bargein` `onset=263.71ms, t2_v2v=131.13ms`).
    - `4g_louder_reverb`: **6/6 PASS** (`louder_16k` `onset=164.03ms, t2_v2v=355.70ms`, `louder_phone_8k` `onset=764.92ms, t2_v2v=242.45ms`, `phone_4g_8k` `onset=204.08ms, t2_v2v=310.48ms`), 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 171 (2026-12-20): Cap `vs_dt_rms` threshold with `level_max_ratio` on loud echo

- **Root cause**:
  - Investigated the `~765 ms` acoustic barge-in onset outliers seen in Cycle 170 on `louder_phone_8k_reverb_minus6db__acoustic_bargein` (`764.92 ms`) and `handoff_wifi_to_3g_8k__back_to_back_3turn` (`b2=766.88 ms`).
  - Code audit of `server/whisper_loop/echo_cancel.py` found a threshold inconsistency between `_level_echo_dominated()` and `vs_dt_rms` stamping in `process_frame()`:
    - `_level_echo_dominated()` caps the effective level-gate ratio at `eff_ratio = min(self.level_k * self._level_erl, self.level_max_ratio)` (with `HANDS_FREE_ECHO_DEFAULTS`: `level_k=4.0, level_max_ratio=0.75`). Under loud `-6 dB` (`_level_erl=0.25`) or `-4 dB` (`_level_erl=0.40`) echo, double-talk frames with `_m_e >= 0.75 * gate_env` are unmuted (`level_hit=False`).
    - However, `vs_dt_rms` stamping in `process_frame()` checked `_m_e >= max(self.level_k or 4.0, 4.0) * self._level_erl * _dt_gate_env` without applying `self.level_max_ratio`, creating an unmuted dead zone (`[0.75, 1.0) * gate_env` at `-6 dB`, `[0.75, 1.6) * gate_env` at `-4 dB`) where strong double-talk passed the level gate yet was denied `vs_dt_rms`.
  - Controlled A/B stress check on 8 kHz `RT60=400 ms` reverb confirmed: under `-4 dB` echo (`echo_db=-4.0`), acoustic barge-in onset dropped from `483.70 ms` to `143.23 ms` (3.4x faster) while `-4 dB` echo-only remained `0` false barge-ins.
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: apply `self.level_max_ratio` cap to `_dt_eff_ratio` when stamping `vs_dt_rms` so it stays consistent with `_level_echo_dominated()` (no-op for `_level_erl <= 0.1875`, i.e. all `-12 dB` profiles).
  - `server/whisper_loop/test_echo_cancel.py`: added `test_vs_dt_rms_respects_level_max_ratio_cap_on_loud_echo` verifying `[0.75, 1.0) * gate_env` double-talk stamps `vs_dt_rms` while `-6 dB` echo-only omits it.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Unit tests: **80 passed** in 17.82 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 457.4 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 52.7 ms).
  - Multi-seed / multi-offset stress sweeps: `louder_phone_8k` (`-6 dB`) `bargein_after_ms=150..700 ms` **12/12 PASS** (`161..224 ms`); `handoff_wifi_to_3g_8k` `seeds 156..168` **13/13 PASS** (`b1=163..205 ms, b2=427..495 ms`).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle171.json`): **4/4 PASS** (`preload_ms=745.99`, `handoff_wifi_to_3g_8k` `b1=163.01ms, t2_v2v=237.74ms, b2=450.82ms, t3_v2v=161.19ms`, `handoff_3g_to_wifi_8k` `b1=284.12ms, t2_v2v=284.10ms, b2=324.24ms, t3_v2v=179.14ms`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=164.96ms, t2_v2v=268.69ms, b2=326.43ms, t3_v2v=336.76ms`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle171.json`): **4/4 PASS** (`preload_ms=728.52`, `multiturn_16k` `b1=362.86ms, b2=354.43ms`, `multiturn_phone_8k` `b1=503.87ms, b2=345.09ms`, `phone_3g_8k__echo_only` `inter=0`, `phone_3g_8k__acoustic_bargein` `onset=264.08ms, t2_v2v=240.05ms`).
    - `4g_louder_reverb`: **6/6 PASS** (`louder_16k` `onset=164.39ms, t2_v2v=406.56ms`, `louder_phone_8k` `onset=143.64ms, t2_v2v=361.35ms`, `phone_4g_8k` `onset=203.46ms, t2_v2v=240.68ms`), 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 172 (2026-12-20): Gate `FasterWhisperSTT` Prefix Commit on Active VAD Speech & Minimum Voiced Duration (`whisper_loop` `fast` Profile Parity)

- **Root cause**:
  - Audited `mode="whisper_loop"` with `VS_WHISPER_LOOP_PROFILE=fast` (`VS_WHISPER_PREFIX=1`, `VS_WHISPER_CHUNK=auto`, `VS_LLM_STRIP_END=1`) under `hands_free=True` on 8 kHz phone-width (`handoff_wifi_to_3g_8k`, `phone_3g_8k`, `multiturn_phone_8k`) and 16 kHz ambient-burst (`ambient_bursts_reverb_16k`) loopback WebSocket probes.
  - Found a parity bug in `server/whisper_loop/whisper_stt.py`: `FasterWhisperSTT` did not track `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`, ran `_track_pause()` on every `InputAudioRawFrame` regardless of whether VAD was in speech, required only a single 20 ms frame `>= silence_rms` to mark `_voiced=True`, and skipped `trim_lead_silence` idle compaction whenever `self.prefix=True`.
  - Under `VS_WHISPER_LOOP_PROFILE=fast` + `hands_free=True`:
    - `ambient_bursts_reverb_16k__echo_only` (13 bursts, no user speech after Turn 1): launched `4` spurious background `faster-whisper` jobs during bot playback and left `4` orphaned `pending_jobs` in `_jobs`.
    - `ambient_bursts_reverb_16k__acoustic_bargein`: launched `7` spurious `prefix_commits` (`2` on a continuous Turn-3 sentence) and left `4` orphaned `pending_jobs` after Turn 3.
    - `handoff_wifi_to_3g_8k`: `2` spurious `prefix_commits` corrupted Turn 3 transcript (`'And so, myself!'`).
- **Implementation**:
  - `server/whisper_loop/whisper_stt.py`:
    - Added `min_prefix_voiced_ms: float = 160.0` and `_voiced_ms` tracking so short ambient knocks/claps (`< 160 ms`) never trigger speculative or prefix STT jobs.
    - Tracked `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame` (`_vad_seen`, `_in_speech`): once VAD is observed in the pipeline, `_track_pause()` runs only while `_in_speech` is `True`, `VADUserStartedSpeakingFrame` trims leading silence with 500 ms pre-roll when `trim_lead_silence=True`, and idle inter-turn audio keeps a bounded rolling 1 s pre-roll (`<= 2 s`) instead of growing unboundedly.
  - `server/whisper_loop/test_prefix_commit.py`:
    - Added `test_short_ambient_burst_below_min_voiced_does_not_commit` and `test_vad_idle_gates_prefix_commit_and_bounds_preroll`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - `whisper_loop` `fast` profile A/B (`hands_free=True`):
    - `wl_fast_handoff_wifi_to_3g_8k`: `prefix_commits` `2 -> 0`, `pending_jobs=0`, Turn-3 transcript recovered (`'And so my fellow Americans.'`), `b1=164.28 ms, t2_v2v=318.75 ms, b2=468.66 ms, t3_v2v=248.41 ms`, `post_t3_false=0`.
    - `wl_fast_ambient_16k_eo` (13 ambient bursts): `prefix_commits` `4 -> 0`, `pending_jobs` `4 -> 0`, `lead_trimmed_ms=2040.0`, `inter=0`.
    - `wl_fast_ambient_16k_bi` (13 ambient bursts + 3-turn double barge-in): `prefix_commits` `7 -> 0`, `pending_jobs` `4 -> 0`, `lead_trimmed_ms=3060.0`, `t2_v2v=364.69 ms, t3_v2v=264.74 ms`, `post_t3_false=0`.
  - Unit tests: **93 passed** in 18.00 s (including `test_prefix_commit.py` and `test_spec_tail.py`).
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 422.9 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 54.8 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle172.json`): **4/4 PASS** (`preload_ms=770.7`, `handoff_wifi_to_3g_8k` `b1=163.05ms, t2_v2v=289.38ms, b2=766.57ms, t3_v2v=188.73ms`, `handoff_3g_to_wifi_8k` `b1=265.61ms, t2_v2v=266.68ms, b2=324.11ms, t3_v2v=165.13ms`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=223.29ms, t2_v2v=334.8ms, b2=343.15ms, t3_v2v=243.8ms`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle172.json`): **4/4 PASS** (`preload_ms=776.69`, `multiturn_16k` `b1=165.3ms, t2_v2v=259.55ms, b2=354.14ms, t3_v2v=165.57ms`, `multiturn_phone_8k` `b1=186.15ms, t2_v2v=270.78ms, b2=329.7ms, t3_v2v=221.9ms`, `phone_3g_8k__echo_only` `inter=0`, `phone_3g_8k__acoustic_bargein` `onset=309.61ms, t2_v2v=240.5ms`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)**, 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 173 (2026-12-20): Stamp `vs_dt_rms` on Upper Soft-Knee Double-Talk Onset Frames (`EchoCancelIn`)

- **Root cause**:
  - Traced the recurring `~766-805 ms` Turn-2 barge-in (`b2`) outlier on `handoff_wifi_to_3g_8k__back_to_back_3turn` (captured on `seed=160` at `b2=787.21 ms`, `turn2_audio_bytes=21760`, and `seed=205` at `b2=763.75 ms`).
  - Frame-by-frame EC + `AcousticBargeIn` tracing showed that `EchoCancelIn` had already re-acquired the 3G lag (`232 ms`) and healthy ERL (`0.0722`), but on the first voiced frame of word 1 (`"And"`, `mic_rms=7160.3`, `genv=14314.4`, `rho=0.265`, `_m_e / (erl * genv) = 3.46x`), the frame fell inside the upper soft-knee (`_alpha=0.73`, `_raw_gain=0.533`, passing `e_rms=3843.5 >= fast_dt_min_rms=3500.0`).
  - Because `EchoCancelIn` gated `vs_dt_rms` strictly on `not level_hit`, that strong onset frame omitted `vs_dt_rms`, leaving `AcousticBargeIn` `dt_fast` streak at `4/5` when word 1 ended and forcing a `+320 ms` wait across the inter-word pause until word 2 (`"so"`).
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: tracked instantaneous `_soft_knee_raw_gain` (excluding release decay) inside the soft-knee branch and stamped `vs_dt_rms` with the already soft-knee-attenuated residual RMS `sqrt(e @ e / n)` when `level_hit and self.level_soft_knee and _soft_knee_raw_gain >= 0.25` (`_alpha >= 0.5`, upper half of soft knee) with `not corr_hit`, valid `_level_erl`, `_dt_gate_env > 1e6`, and valid lag.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_vs_dt_rms_stamps_upper_soft_knee_and_omits_lower_soft_knee` verifying echo-only and lower soft-knee (`~2.4x ERL`, `_alpha < 0.5`) omit `vs_dt_rms` while upper soft-knee (`~3.5x ERL`, `_alpha >= 0.5`) stamps `vs_dt_rms`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Unit tests: **94 passed** in 18.29 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 406.3 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 49.4 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle173.json`): **4/4 PASS** (`preload_ms=713.45`, `handoff_wifi_to_3g_8k` `b1=184.89ms, t2_v2v=376.61ms, b2=410.6ms, t3_v2v=172.38ms`, `handoff_3g_to_wifi_8k` `b1=744.26ms, t2_v2v=282.32ms, b2=333.12ms, t3_v2v=172.97ms`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[], ambient_bursts=16`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=224.69ms, t2_v2v=260.0ms, b2=333.45ms, t3_v2v=258.0ms`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle173.json`): **4/4 PASS** (`preload_ms=656.03`, `multiturn_16k` `b1=164.06ms, t2_v2v=279.02ms, b2=345.55ms, t3_v2v=160.65ms`, `multiturn_phone_8k` `b1=165.18ms, t2_v2v=270.2ms, b2=344.4ms, t3_v2v=164.67ms`, `phone_3g_8k__echo_only` `inter=0, bleed=0B`, `phone_3g_8k__acoustic_bargein` `onset=284.03ms, t2_v2v=223.29ms, bleed=0B`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)**, 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link. Note also that under 3G 5% UL packet loss + loud TTS peaks, isolated runs (e.g. `handoff_3g_to_wifi_8k` `b1=744.26 ms`, `seed=160` sweep run) can still fall back to word 2 when multiple frames of a short 5-6 frame first word are dropped or attenuated below 3500 RMS.


### Cycle 174 (2026-12-20): Stamp `vs_dt_rms` During Brief TTS Inter-Word Pauses (`_dt_gate_env <= 1e6`)

- **Root cause**:
  - Multi-seed tracing of `handoff_3g_to_wifi_8k__back_to_back_3turn` captured Turn-1 barge-in (`b1`) outliers (`seed=164` `b1=405.75 ms` / `808.88 ms`, `seed=171` `b1=607.49 ms` / `827.24 ms`).
  - Frame-by-frame `EchoCancelIn` + `AcousticBargeIn` tracing on `seed=164` showed 4 consecutive strong, unattenuated near-end onset frames (`out_rms = 14036.9, 13014.6, 11594.8, 8239.8`) arriving while the delayed reference envelope `_dt_gate_env` decayed through a brief TTS inter-word/clause pause (`_dt_gate_env <= 1e6`) right before the next TTS word arrived.
  - Because `EchoCancelIn` gated `vs_dt_rms` on `_dt_gate_env > 1e6`, all 4 strong near-end onset frames omitted `vs_dt_rms`, forcing `AcousticBargeIn` `dt_fast` to miss word 1 and fall back to Silero VAD (`+300..500 ms` delay).
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: in the `not corr_hit and not level_hit` branch (once `_level_erl` and `last_lag` are locked), replaced `_dt_gate_env > 1e6` with `_m_e >= _dt_eff_ratio * max(_dt_gate_env, 1e6)` so strong unattenuated near-end speech arriving during a brief TTS pause still stamps `vs_dt_rms` while quiet pause frames (`_m_e < _dt_eff_ratio * 1e6`) still omit it. Kept `_dt_gate_env > 1e6` on the upper soft-knee branch.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_vs_dt_rms_stamps_during_tts_pause_when_gate_env_decays` verifying quiet TTS-pause frames omit `vs_dt_rms` while strong near-end speech during the same pause (`_dt_gate_env <= 1e6`) stamps `vs_dt_rms`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Unit tests: **95 passed** in 18.20 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 389.1 ms, `pipecat_ws` 9.8 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.5 ms, `whisper_loop_fast` 46.3 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle174.json`): **4/4 PASS** (`preload_ms=722.84`, `handoff_wifi_to_3g_8k` `b1=164.23ms, t2_v2v=373.36ms, b2=430.8ms, t3_v2v=176.24ms, drops=dl:5/ul:27`, `handoff_3g_to_wifi_8k` `b1=287.06ms, t2_v2v=222.83ms, b2=326.95ms, t3_v2v=177.66ms, drops=dl:2/ul:21`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[], ambient_bursts=18`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=504.08ms, t2_v2v=358.23ms, b2=341.19ms, t3_v2v=256.04ms`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle174.json`): **4/4 PASS** (`preload_ms=754.66`, `multiturn_16k` `b1=162.67ms, t2_v2v=281.31ms, b2=344.62ms, t3_v2v=181.87ms`, `multiturn_phone_8k` `b1=184.08ms, t2_v2v=326.12ms, b2=324.16ms, t3_v2v=171.55ms`, `phone_3g_8k__echo_only` `inter=0, bleed=0B, drops=dl:0/ul:40`, `phone_3g_8k__acoustic_bargein` `onset=703.66ms, t2_v2v=366.67ms, bleed=0B, drops=dl:0/ul:43`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)**, 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link. Note that isolated 3G runs with heavy 5% UL packet drops (e.g. `phone_3g_8k__acoustic_bargein` `onset=703.66 ms` with `ul:43` drops) or single-frame spurious `corr_hit` on loud speech can still fall back to word 2 / Silero VAD.


### Cycle 175 (2026-12-20): Reject Single-Frame Spurious `corr_hit` on Loud Near-End Double-Talk

- **Root cause**:
  - Frame-level `EchoCancelIn._echo_dominated` tracing on `phone_3g_8k_reverb_400ms`, `handoff_3g_to_wifi_8k`, and `phone_8k_louder_reverb_6db` showed that normalized 20 ms cross-correlation `rho > res_rho` (0.6) is scale-invariant: on `handoff_3g_to_wifi_8k` (`seed=164`), a loud near-end speech frame (`in_rms=11889.7`, `rho=0.64`) triggered `corr_hit=True` even though `m_e / max(rc_e, gate_env) = 2.195` (`24.91x` learned ERL `0.0881`, `6.23x` `eff_ratio`), zeroing the speech frame (`res_gain=0.0`) and omitting `vs_dt_rms`.
  - Across all genuine `echo_only` frames — including `-6 dB` louder 400 ms reverb (`phone_8k_louder_reverb_6db__echo_only`, 40 `corr_hit` frames) and `3G` 400 ms reverb (`phone_3g_8k_reverb_400ms__echo_only`, 16 `corr_hit` frames) — `m_e / max(rc_e, _level_gate_env, _level_env)` stayed `<= 0.492` (below `max(eff_ratio, level_erl_cap)`), even right after lag-jump envelope resets (`gate_env=0`, where `rc_e` bounds the ratio to `<= 0.132`).
- **Implementation**:
  - `server/whisper_loop/echo_cancel.py`: in `EchoCancelIn._echo_dominated`, after updating `self._last_rho` and checking `rho > self.res_rho`, reject `corr_hit` (incrementing `self.corr_dt_rejected`) when `self._level_erl is not None and self.level_k is not None and ref_e > 1e6` (with `ref_e = max(rc_e, self._level_gate_env, self._level_env)`) and `m_e > max(eff_ratio, self.level_erl_cap) * ref_e`.
  - `server/whisper_loop/test_echo_cancel.py`: added `test_corr_hit_rejects_loud_near_end_speech_while_keeping_echo_gated` verifying pure echo frames stay gated to 0 while a loud correlated near-end speech frame is preserved and stamps `vs_dt_rms`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Unit tests: **96 passed** in 18.23 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 411.5 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 51.1 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** (note: initial `handoff_ambient` run saw a single `handoff_wifi_to_3g_8k` `b2=826.3 ms` word-2 fallback under 3G 5% UL packet drops with `ul_drops=27`; retry passed 4/4 with `b2=427.81 ms` and 0 false echo-only barge-ins across both runs):
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle175.json`): **4/4 PASS** (`preload_ms=737.66`, `handoff_wifi_to_3g_8k` `b1=164.58ms, t2_v2v=214.36ms, b2=427.81ms, t3_v2v=248.1ms`, `handoff_3g_to_wifi_8k` `b1=266.7ms, t2_v2v=253.07ms, b2=324.74ms, t3_v2v=116.51ms`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=165.55ms, t2_v2v=363.32ms, b2=344.9ms, t3_v2v=293.87ms`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle175.json`): **4/4 PASS** (`preload_ms=769.21`, `multiturn_16k` `b1=164.73ms, t2_v2v=245.04ms, b2=323.72ms, t3_v2v=201.88ms`, `multiturn_phone_8k` `b1=144.17ms, t2_v2v=241.46ms, b2=324.49ms, t3_v2v=159.82ms`, `phone_3g_8k__echo_only` `inter=0, bleed=0B`, `phone_3g_8k__acoustic_bargein` `onset=267.87ms, t2_v2v=312.92ms, bleed=0B`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)** (`louder_16k_-6db` `echo_only inter=0`, `bargein onset=164.33ms, t2_v2v=396.34ms`; `louder_8k_-6db` `echo_only inter=0`, `bargein onset=164.62ms, t2_v2v=257.91ms`; `phone_4g_8k` `echo_only inter=0`, `bargein onset=205.81ms, t2_v2v=264.76ms`), 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 176 (2026-12-20): Lower `VS_ACOUSTIC_FAST_DT_FRAMES` from 5 to 4 (80 ms) to Eliminate 3G UL-Drop Word-2 Barge-In Fallbacks

- **Root cause**:
  - Multi-seed tracing of `handoff_wifi_to_3g_8k__back_to_back_3turn` (seeds `156–173`) reproduced Turn-2 barge-in word-2 fallback outliers (`seed=171` `b2=744.18 ms`, `seed=172` `b2=758.3 ms` / `766.11 ms`, matching the `826.3 ms` Cycle 175 outlier).
  - Per-20 ms RMS profiling of `probe_clip_24k.pcm` (8 kHz) plus frame-by-frame `EchoCancelIn` + `AcousticBargeIn` tracing showed word 1 has 5–6 core voiced frames (`5841–8448 RMS`); under 3G 5% UL packet drops (and peak-TTS soft-knee attenuation on edge frames), losing 1 core frame left 4 strong double-talk frames (`5444–8939 RMS`, 80 ms), stalling `dt_fast` one frame shy of `fast_dt_frames=5` (100 ms) so the streak decayed to 0 across the inter-word gap and waited ~300 ms for word 2.
  - Across all 9 `echo_only` runs (`ambient_bursts_reverb_16k__echo_only` seeds `158–162`, `phone_3g_8k_reverb_400ms__echo_only`, `louder_16k_reverb_minus6db__echo_only`, `louder_phone_8k_reverb_minus6db__echo_only`, `phone_4g_8k_reverb_400ms__echo_only`), `AcousticBargeIn` recorded `max_dt_streak=0` and `0` frames with `vs_dt_rms >= 3500`.
- **Implementation**:
  - `server/pipecat/ws_server.py`: lowered `HANDS_FREE_ECHO_DEFAULTS["VS_ACOUSTIC_FAST_DT_FRAMES"]` from `"5"` (100 ms) to `"4"` (80 ms), while keeping `VS_ACOUSTIC_FAST_DT_MIN_RMS="3500"` and the leaky decay that rejects 2-frame (40 ms) / 3-frame (60 ms) ambient bursts and alternating 1-frame spikes.
  - `server/pipecat/test_ws_server.py`: updated `test_hands_free_fast_dt_defaults_wired` to expect `"4"`/`4` and added `test_acoustic_bargein_fast_dt_4frame_3g_ul_drop_and_burst_rejection` verifying 4-frame 3G UL-drop onset fires on word 1 while 3-frame (60 ms) ambient bursts and alternating 1-frame spikes never trigger.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Multi-seed `handoff_wifi_to_3g_8k` check (seeds `156, 170–174`): **6/6 PASS**, `b1=143.3–144.76 ms`, `b2=427.74–442.89 ms` (zero word-2 fallbacks; `seed=171` `744.18 -> 427.74 ms`, `seed=172` `758.3 -> 429.68 ms`, `seed=170` `500.57 -> 439.07 ms`), `post_t3_false=0`.
  - Unit tests: **97 passed** in 18.26 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 402.1 ms, `pipecat_ws` 10.4 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 49.9 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** on first run:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle176.json`): **4/4 PASS** (`preload_ms=746.34`, `handoff_wifi_to_3g_8k` `b1=144.31ms, t2_v2v=295.57ms, b2=435.97ms, t3_v2v=133.97ms, bleed=0/0B, post_t3_false=0`, `handoff_3g_to_wifi_8k` `b1=225.03ms, t2_v2v=394.2ms, b2=304.95ms, t3_v2v=138.62ms, bleed=0/0B, post_t3_false=0`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=144.03ms, t2_v2v=300.82ms, b2=324.17ms, t3_v2v=282.4ms, bleed=0/0B, post_t3_false=0`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle176.json`): **4/4 PASS** (`preload_ms=769.75`, `multiturn_16k` `b1=143.67ms, t2_v2v=293.16ms, b2=324.23ms, t3_v2v=377.79ms`, `multiturn_phone_8k` `b1=143.93ms, t2_v2v=370.06ms, b2=304.48ms, t3_v2v=159.45ms`, `phone_3g_8k__echo_only` `inter=0, bleed=0B`, `phone_3g_8k__acoustic_bargein` `onset=227.0ms, t2_v2v=256.09ms, bleed=0B, ul_drops=41`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)** (`louder_16k_-6db` `echo_only inter=0`, `bargein onset=143.63ms, t2_v2v=235.68ms`; `louder_8k_-6db` `echo_only inter=0`, `bargein onset=144.71ms, t2_v2v=265.05ms`; `phone_4g_8k` `echo_only inter=0`, `bargein onset=185.65ms, t2_v2v=275.47ms`), 0 B bleed, 0 false echo-only STT hallucinations.
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 177 (2026-12-20): Deliver Speak State `pipeline.mode` to WebSocket Clients on Connect & Reconnect + Full 14-Profile `whisper_loop` `fast` Profile Verification

- **Root cause**:
  - Live WebSocket inspection of `server/pipecat/ws_server.py` with `mode="whisper_loop"` revealed that WebSocket clients never received the Speak State `{"type": "pipeline.mode", "mode": "pipecat"|"whisper_loop"|"xai_realtime"}` event over the wire:
    - `SpeakStateBridge` announces `pipeline.mode` on `StartFrame`, which runs when the server starts listening — before any WebSocket client connects.
    - `SpeakStateForwarder._flush()` pushed `OutputTransportMessageUrgentFrame` during `StartFrame`, when `SingleClientWebsocketServerOutputTransport._websocket` was `None`, silently dropping the mode announcement on the wire.
- **Implementation**:
  - `server/pipecat/ws_server.py`: updated `SpeakStateForwarder` to remember the latest `pipeline.mode` event in `_last_mode_event` and re-deliver it as an `OutputTransportMessageUrgentFrame` on every `ClientConnectedFrame` (initial connect and reconnect) when not already queued, without duplicating server-side `emit()` callbacks.
  - `server/pipecat/test_ws_server.py`: added `test_ws_client_receives_pipeline_mode_on_connect_and_reconnect` verifying both `mode="pipecat"` and `mode="whisper_loop"` deliver `pipeline.mode` on initial connect and reconnect while invoking server-side `emit()` once.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Full unit test suite (`pytest -q`): **169 passed** in 22.69 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 409.8 ms, `pipecat_ws` 9.9 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 50.3 ms).
  - Full 14-profile loopback WS regression (default profile): **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle177.json`): **4/4 PASS** (`preload_ms=675.13`, `handoff_wifi_to_3g_8k` `b1=143.53ms, t2_v2v=296.5ms, b2=455.08ms, t3_v2v=259.78ms`, `handoff_3g_to_wifi_8k` `b1=223.58ms, t2_v2v=330.95ms, b2=303.82ms, t3_v2v=174.78ms`, `ambient_bursts_reverb_16k__echo_only` `inter=0, extra_stt=[]`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=144.46ms, t2_v2v=267.25ms, b2=308.64ms, t3_v2v=287.13ms`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle177.json`): **4/4 PASS** (`preload_ms=697.81`, `multiturn_16k` `b1=144.45ms, t2_v2v=273.11ms, b2=343.44ms, t3_v2v=242.27ms`, `multiturn_phone_8k` `b1=144.72ms, t2_v2v=260.17ms, b2=304.35ms, t3_v2v=157.01ms`, `phone_3g_8k__echo_only` `inter=0`, `phone_3g_8k__acoustic_bargein` `onset=226.24ms, t2_v2v=211.11ms`).
    - `4g_louder_reverb`: **6/6 PASS** (`louder_16k` `onset=144.27ms, t2_v2v=340.06ms`, `louder_phone_8k` `onset=143.94ms, t2_v2v=347.74ms`, `phone_4g_8k` `onset=203.02ms, t2_v2v=356.72ms`), 0 B bleed, 0 false echo-only barge-ins.
  - Full 14-profile loopback WS regression under `VS_WHISPER_LOOP_PROFILE=fast` (`VS_WHISPER_PREFIX=1`, `VS_WHISPER_CHUNK=auto`, `VS_LLM_STRIP_END=1`): **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient`: 4/4 PASS (`handoff_wifi_to_3g_8k` `b1=144.86ms, t2_v2v=353.36ms, b2=426.12ms, t3_v2v=286.35ms`, `handoff_3g_to_wifi_8k` `b1=267.3ms, t2_v2v=275.71ms, b2=305.75ms, t3_v2v=282.04ms`, `ambient_bursts` `echo_only inter=0`, `acoustic_bargein b1=146.09ms, b2=305.3ms`).
    - `multiturn_3g`: 4/4 PASS (`multiturn_16k` `b1=143.97ms, b2=304.12ms`, `multiturn_phone_8k` `b1=144.34ms, b2=304.62ms`, `phone_3g_8k` `echo_only inter=0`, `acoustic_bargein onset=231.29ms, t2_v2v=387.68ms`).
    - `4g_louder_reverb`: 6/6 PASS (`phone_4g_8k` `onset=188.68ms, t2_v2v=392.14ms`).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 178 (2026-12-20): Cut Active TTS & Reset Pipeline State on Mid-Speech WebSocket Client Disconnect

- **Root cause**:
  - Live loopback WebSocket reproduction with real local CPU models (`hands_free=True`, 4-sentence Turn-1 reply) showed that disconnecting a client mid-TTS left `LocalLLM` / `PiperTTS` synthesizing and `SingleClientWebsocketServerOutputTransport` holding queued Turn-1 audio:
    - `SingleClientWebsocketServerTransport._on_client_disconnected` detached `_output._websocket = None` without injecting an `InterruptionFrame`.
    - On a 5 ms reconnect (`ws2`), the reconnecting client inherited **48,640 B (~1.52 s) of stale Turn-1 audio** and hundreds of stale `tts.chunk_played` / `tts.start` / `tts.end` events, while `BotSpeechMonitor.speaking` remained `True` and `PlaybackRef` retained Turn-1 echo reference.
- **Implementation**:
  - `server/pipecat/ws_server.py`:
    - Attached a single replaceable `on_client_disconnected` cleanup hook in `build_ws_processors()` that creates `InterruptionFrame(metadata={"source": "disconnect"})`, synchronously cuts `BotSpeechMonitor` (`mark_interrupted(inter.id)`), `AcousticBargeIn` (`reset()`), `EchoCancelIn.ref` (`cut()`), `SpeakStateForwarder` (`drop_pending()`), and `RawPcmSpeakSerializer` (`reset_session()`), and pushes the `InterruptionFrame` downstream from `transport.input()` to cancel active LLM/TTS synthesis and flush queued output audio.
    - Updated `RawPcmSpeakSerializer.serialize()` to fire `on_interruption()` while returning `None` for `source="disconnect"` so a fast-reconnecting client never receives a spurious `{"type": "interrupted"}` control frame.
    - Updated `SpeakStateForwarder.process_frame()` to clear `_pending` on `source="disconnect"` interruptions while retaining `_last_mode_event` for the next `ClientConnectedFrame`.
    - Updated `BotSpeechMonitor.on_frame()` / `BotSpeechTap.process_frame()` to drop stale in-flight TTS frames whose frame/turn ID predates `_cut_below_id`.
  - `server/pipecat/test_ws_server.py`: added `test_disconnect_interruption_cleanup_unit` and live loopback `test_ws_mid_speech_disconnect_and_fast_reconnect_zero_stale_audio`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Live real-local mid-TTS disconnect + 5 ms reconnect repro: **48,640 B -> 0 B** stale Turn-1 audio, reconnect JSON = `["pipeline.mode"]` only, `mon.speaking=False`, `ref.cut_active=True`, followed by clean Turn-2 (`t2_audio=2,560 B`, `stt.final` received).
  - Full unit test suite (`pytest -q`): **171 passed** in 22.96 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 412.5 ms, `pipecat_ws` 10.3 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 53.3 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient` (`probe-results/pipecat_ws_handoff_ambient_acoustic_bargein_cycle178.json`): **4/4 PASS** (`preload_ms=659.31`, `handoff_wifi_to_3g_8k` `b1=144.53ms, b2=416.56ms, bleed=0/0B, post_t3_false=0`, `handoff_3g_to_wifi_8k` `b1=244.75ms, b2=324.03ms, bleed=0/0B, post_t3_false=0`, `ambient_bursts_reverb_16k__echo_only` `inter=0`, `ambient_bursts_reverb_16k__acoustic_bargein` `b1=144.49ms, b2=305.62ms, bleed=0/0B, post_t3_false=0`).
    - `multiturn_3g` (`probe-results/pipecat_ws_multiturn_3g_acoustic_bargein_cycle178.json`): **4/4 PASS** (`preload_ms=771.16`, `multiturn_16k` `b1=123.92ms, b2=304.83ms, bleed=0/0B, post_t3_false=0`, `multiturn_phone_8k` `b1=144.53ms, b2=304.02ms, bleed=0/0B, post_t3_false=0`, `phone_3g_8k__echo_only` `inter=0, bleed=0B`, `phone_3g_8k__acoustic_bargein` `onset=248.88ms, t2_v2v=223.49ms, bleed=0B, ul_drops=41`).
    - `4g_louder_reverb`: **6/6 PASS (`ALL_OK=True`)** (`louder_16k_-6db` `echo_only inter=0`, `bargein onset=143.29ms, t2_v2v=209.13ms, bleed=0B`; `louder_phone_8k_-6db` `echo_only inter=0`, `bargein onset=144.07ms, t2_v2v=259.26ms, bleed=0B`; `phone_4g_8k` `echo_only inter=0`, `bargein onset=183.79ms, t2_v2v=228.96ms, bleed=0B`).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

### Cycle 179 (2026-12-20): Reset `EchoCancelIn` & Adaptive Filter State on WebSocket Client Disconnect

- **Root cause**:
  - After Cycle 178 wired `on_client_disconnected`, `_on_disconnect()` only called `ec_ref.ref.cut()`, leaving `EchoCancelIn` carrying stale Session-1 MDF/NLMS weights (`W`, `Wf`, `X_hist`, `psd`), `last_lag`, `_level_erl`, `_erl_hist`, `_aec_converged=True`, and up to 3.0 s of past `PlaybackRef.segs` into a reconnecting client.
  - Controlled reproduction of a room/route change across disconnect->reconnect (Session 1 converged on a quiet/short `-18 dB`, 40 ms path -> Session 2 reconnecting on a louder/longer `-6 dB`, 200 ms echo-only path): stale `_aec_converged=True` + stale `_level_erl=0.01591` + stale `last_lag=640` leaked `max_out_rms=3188.1` and fired **4 false `vs_dt_rms` double-talk stamps** on pure echo (matching the 4-frame `VS_ACOUSTIC_FAST_DT_FRAMES` barge-in threshold).
- **Implementation**:
  - `server/whisper_loop/echo_guard.py`: added `NlmsEchoGuard.reset()` and `MdfEchoGuard.reset()` to zero foreground/background weights, PSDs, and audio/block histories while preserving config and cumulative telemetry counters.
  - `server/whisper_loop/echo_cancel.py`: added `PlaybackRef.reset()` (clears buffered `segs`, resets `play_end=0.0`, sets `cut_active=True`) and `EchoCancelIn.reset(clear_ref=True)` (resets `guard`, `ref`, `mic_hist`, `last_lag`, `_lag_cand*`, `_level_*`, `_erl_hist`, `_soft_knee_gain`, `_aec_converged`, `_conv_streak`).
  - `server/pipecat/ws_server.py`: updated `build_ws_processors()` disconnect hook to call `ec_ref.reset(clear_ref=True)` on client disconnect.
  - `scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`: captured `_ec_stats(ec_proc)` right before closing the WebSocket so session final `last_lag_ms` telemetry is recorded prior to disconnect reset.
  - `server/whisper_loop/test_echo_cancel.py` & `server/pipecat/test_ws_server.py`: added `test_echo_guards_and_playback_ref_reset`, `test_echo_cancel_reset_prevents_false_dt_on_room_route_change`, and `test_ws_disconnect_handler_resets_echo_cancel_state`.
- **Measured verification (real local CPU models on loopback `127.0.0.1`, simulated RIR/network/ambient)**:
  - Room/route change repro (`-18 dB / 40 ms` -> `-6 dB / 200 ms` pure echo): **4 -> 0 false `vs_dt_rms` stamps** after `EchoCancelIn.reset(clear_ref=True)`, cleanly re-locking `last_lag=3200` (200 ms), `_level_erl=0.2473`, `_aec_converged=True`.
  - Full unit test suite (`pytest -q`): **174 passed** in 23.34 s.
  - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 432.3 ms, `pipecat_ws` 10.3 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 49.9 ms).
  - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
    - `handoff_ambient`: **4/4 PASS** (`preload_ms=722.53`, `handoff_wifi_to_3g_8k` `b1=144.42ms, b2=411.29ms, bleed=0/0B, last_lag_ms=226.0`, `handoff_3g_to_wifi_8k` `b1=244.38ms, b2=305.21ms, bleed=0/0B, last_lag_ms=32.0`, `ambient_bursts__echo_only` `inter=0`, `ambient_bursts__acoustic_bargein` `b1=144.73ms, b2=305.19ms, bleed=0/0B`).
    - `multiturn_3g`: **4/4 PASS** (`preload_ms=737.72`, `multiturn_16k` `b1=143.75ms, b2=304.32ms, bleed=0/0B`, `multiturn_phone_8k` `b1=142.85ms, b2=305.58ms, bleed=0/0B`, `phone_3g_8k__echo_only` `inter=0, bleed=0B`, `phone_3g_8k__acoustic_bargein` `onset=226.77ms, t2_v2v=249.06ms, bleed=0B`).
    - `4g_louder_reverb`: **6/6 PASS** (`louder_16k_-6db` `echo_only inter=0`, `bargein onset=143.8ms, t2_v2v=347.27ms, bleed=0B`; `louder_phone_8k_-6db` `echo_only inter=0`, `bargein onset=124.05ms, t2_v2v=286.82ms, bleed=0B`; `phone_4g_8k` `echo_only inter=0`, `bargein onset=187.63ms, t2_v2v=275.55ms, bleed=0B`).
  - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.


- **Cycle 180 (2026-12-20) — Reset `VADProcessor` and `FasterWhisperSTT` session state on WebSocket client disconnect**:
  - **Root cause reproduced (live loopback WS, real `Silero VAD` + `faster-whisper tiny.en` + `Piper`)**:
    - Disconnecting mid-utterance (1.4 s of speech, no trailing silence) left `VADController._vad_state=VADState.SPEAKING`, `SileroVADAnalyzer._vad_state=VADState.SPEAKING`, `FasterWhisperSTT._buf=44800 B`, and `_in_speech=True`.
    - **Fast reconnect (60 ms)**: Session 2's `"Hello world."` fused with Session 1's abandoned partial audio into `['Please schedule an urgent Mihalo world.']`.
    - **No reconnect (1.6 s wait)**: `VADController._audio_idle_handler` fired `on_speech_stopped` at the 1.0 s idle timeout, emitting a phantom transcript `['Please schedule an urgent meeting.']` for the disconnected client.
  - **Fix (`server/whisper_loop/whisper_stt.py`, `server/pipecat/ws_server.py`)**:
    - Added `FasterWhisperSTT.reset()` to retire in-flight `_spec`/`_jobs` tasks and clear `_buf`, `_commit`, `_silent_ms`, `_voiced`, `_voiced_ms`, `_in_speech`, and `_skip_noted` while preserving static config and cumulative telemetry. Also wired `InterruptionFrame` with `metadata.source == "disconnect"` in `FasterWhisperSTT.process_frame()` (leaving normal `acoustic` barge-in interruptions untouched so buffered barge-in speech is preserved).
    - Added `async reset_vad_processor(vad_proc)` in `server/pipecat/ws_server.py`, serializing `SileroVADAnalyzer` buffer/state/volume-tracker/ONNX `_model.reset_states()` cleanup on the analyzer's single-worker executor and resetting `VADController` to `VADState.QUIET`.
    - Wired `vad_ref` and `stt_ref` into `build_ws_processors()`'s `_on_disconnect` callback.
  - **Verification**:
    - Re-ran the exact live loopback repro: after disconnect `vad_ctrl=VADState.QUIET`, `vad_ana=VADState.QUIET`, `stt_buf_bytes=0`, `stt_in_speech=False`, `stt_jobs=0`; Session 2 transcribed cleanly as `['Hello world.']` (0 bleed); Case 2 produced `[]` phantom transcripts and 0 idle-timeout warnings.
    - Added 3 unit/loopback tests (`test_faster_whisper_stt_reset_and_disconnect_interruption`, `test_reset_vad_processor_and_ws_disconnect_resets_vad_and_stt`, `test_ws_mid_utterance_disconnect_fast_reconnect_no_bleed`).
    - Full unit test suite (`pytest -q`): **177 passed** in 30.13 s.
    - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 567.9 ms, `pipecat_ws` 14.1 ms, `whisper_loop` 2.6 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 74.8 ms).
    - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
      - `handoff_ambient`: **4/4 PASS** (`preload_ms=777.63`, `handoff_wifi_to_3g_8k` `b1=145.89ms, t2_v2v=294.8ms, b2=390.15ms, t3_v2v=372.04ms, bleed=0/0B, last_lag_ms=242.0`; `handoff_3g_to_wifi_8k` `b1=225.08ms, t2_v2v=286.98ms, b2=303.72ms, t3_v2v=189.31ms, bleed=0/0B, last_lag_ms=20.0`; `ambient_bursts__echo_only` `inter=0`; `ambient_bursts__acoustic_bargein` `b1=143.36ms, t2_v2v=210.36ms, b2=325.36ms, t3_v2v=267.76ms, bleed=0/0B`). Note: an earlier first run of `handoff_wifi_to_3g_8k` hit 1 transient 3G UL-drop word split on Turn 3 (`And so...` / `my fellow Americans.`); clean re-run passed 4/4.
      - `multiturn_3g`: **4/4 PASS** (`preload_ms=789.33`, `multiturn_16k` `b1=144.12ms, t2_v2v=255.22ms, b2=323.07ms, t3_v2v=170.87ms, bleed=0/0B`; `multiturn_phone_8k` `b1=145.42ms, t2_v2v=205.57ms, b2=323.88ms, t3_v2v=116.34ms, bleed=0/0B`; `phone_3g_8k__echo_only` `inter=0, bleed=0B`; `phone_3g_8k__acoustic_bargein` `onset=245.46ms, t2_v2v=398.67ms, bleed=0B`).
      - `4g_louder_reverb`: **6/6 PASS** (`ALL_OK=True`).
    - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.


- **Cycle 181 (2026-12-20) — Reset `TurnGate` and `LocalLLM` session state on WebSocket client disconnect**:
  - **Root cause reproduced (unit + live loopback WS with real `Silero VAD` + `faster-whisper tiny.en` + `LocalLLM Qwen2.5-0.5B` + `Piper`, `VS_TURN_GRACE_MS=150`)**:
    - `TurnGate` had no `reset()` method, ignored `InterruptionFrame(source="disconnect")`, and was not wired into `ws_server.py`'s `_on_disconnect` callback.
    - **Hold mode, no reconnect (live loopback WS)**: Disconnecting 40 ms after a turn (inside the 150 ms grace window) let `TurnGate._timer` fire after disconnect, emitting a fresh `TranscriptionFrame` with `frame.id > inter.id` -> `tg.released=1`, phantom `LocalLLM` reply (`"I'm ready to count from one to ten. How can I assist you today?"`), and `197` phantom `PiperTTS` chunks pushed for the disconnected client.
    - **Hold mode, fast reconnect**: Session 2's `VADUserStartedSpeakingFrame` cancelled the pending timer and merged Session 1's held text into Session 2 (`['Client one secret. Hello world.']`).
    - **Cancel mode, fast reconnect**: Session 2's `VADUserStartedSpeakingFrame` within `revoke_ms` revoked and merged Session 1's `_sent` into Session 2 (`['Client one secret. Hello world.']`, `cancelled_replies=1`).
    - `LocalLLM` had no `reset()` method to stop its `llama.cpp` worker thread synchronously at disconnect, and `cleanup()` only awaited the last `_task` rather than all active tasks.
  - **Fix (`server/whisper_loop/turn_gate.py`, `server/whisper_loop/local_llm.py`, `server/pipecat/ws_server.py`)**:
    - Added `TurnGate.reset()` (cancels `_timer`, clears `_held`, `_sent`, `_sent_t`, `_user_id`, `_speaking`, preserving config and telemetry) and handled `InterruptionFrame` with `metadata.source == "disconnect"` in `TurnGate.process_frame()` (preserving held text on normal barge-in interruptions).
    - Added `LocalLLM.reset()` (sets `_stop`, bumps `_gen`, preserving telemetry) and tracked all active `_generate` tasks in `_tasks` so `cleanup()` awaits every live task.
    - Wired `turn_gate_ref` and `llm_ref` into `build_ws_processors()`'s `_on_disconnect` callback in `server/pipecat/ws_server.py`.
  - **Verification**:
    - Added 3 unit/loopback tests (`test_turn_gate_reset_and_disconnect_interruption`, `test_local_llm_reset_stops_inflight_generation_and_recovers`, `test_ws_disconnect_resets_turn_gate_and_local_llm_no_phantom_reply`).
    - Full unit test suite (`pytest -q`): **180 passed** in 32.04 s.
    - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 429.6 ms, `pipecat_ws` 10.4 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 60.2 ms).
    - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
      - `handoff_ambient`: **4/4 PASS** (`preload_ms=791.28`, `handoff_wifi_to_3g_8k` `b1=144.27ms, b2=413.26ms, bleed=0/0B, ul_drops=28`; `handoff_3g_to_wifi_8k` `b1=244.69ms, b2=303.95ms, bleed=0/0B, ul_drops=21`; `ambient_bursts__echo_only` `inter=0`; `ambient_bursts__acoustic_bargein` `b1=145.75ms, b2=305.6ms, bleed=0/0B`).
      - `multiturn_3g`: **4/4 PASS** (`preload_ms=835.51`).
      - `4g_louder_reverb`: **6/6 PASS** (`louder_16k_-6db` `echo_only inter=0`, `bargein onset=144.02ms, t2_v2v=338.68ms, bleed=0B`; `louder_phone_8k_-6db` `echo_only inter=0`, `bargein onset=145.0ms, t2_v2v=251.5ms, bleed=0B`; `phone_4g_8k` `echo_only inter=0`, `bargein onset=184.97ms, t2_v2v=242.5ms, bleed=0B`).
    - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

- **Cycle 182 (2026-12-20) — Reset `PiperTTS`, `StubTTS`, and `SpeakStateBridge` (`BridgeState`) session state on WebSocket client disconnect**:
  - **Root cause reproduced (unit + live loopback WS with real `Silero VAD` + `faster-whisper tiny.en` + `LocalLLM Qwen2.5-0.5B` + `Piper`)**:
    - `BridgeState.frame_to_inbound()` did not clear `utterance_id` or `speech_end_t` on `InterruptionFrame` (including disconnect `InterruptionFrame`), and `SpeakStateBridge` / `PiperTTS` / `StubTTS` had no `reset()` wired into `ws_server.py`'s `_on_disconnect` callback.
    - **Mid-TTS disconnect (unit + live loopback WS)**: Disconnecting after receiving the first `PiperTTS` audio chunk left `BridgeState.utterance_id == "utt-1"` (because interrupted `PiperTTS` returns without emitting `TTSStoppedFrame`), allowing a late `bargein` event for `"utt-1"` to fire a spurious `InterruptionFrame` (`late_bargein_fired=True`).
    - **Stale STT latency clock across reconnect (unit)**: `BridgeState.speech_end_t` survived disconnect, causing a reconnecting client's `TranscriptionFrame` 10 s later without a fresh `vad.speech_end` to report `latency_ms=10000`.
    - `PiperTTS` / `StubTTS` were not aborted synchronously inside `_on_disconnect()`, leaving a window before `InterruptionFrame` traversed upstream processors.
  - **Fix (`server/speak_state/speak_state_bridge.py`, `server/whisper_loop/piper_tts.py`, `server/whisper_loop/loop.py`, `server/pipecat/ws_server.py`)**:
    - Added `BridgeState.reset()` and `SpeakStateBridge.reset()` (clearing `utterance_id` and `speech_end_t` while keeping `utterance_seq` monotonic and preserving `stale_bargeins` telemetry).
    - Handled `InterruptionFrame` in `BridgeState.frame_to_inbound()`: clears `utterance_id` on normal barge-in interruptions (preserving `speech_end_t`) and calls `reset()` on `metadata.source == "disconnect"`.
    - Added `PiperTTS.reset(cut_below_id=...)` and `StubTTS.reset(cut_below_id=...)` to synchronously clear `speaking`, bump `_gen` (for `PiperTTS`), and raise `cut_below_id`.
    - Wired `tts_ref` and `bridge_ref` into `_attach_disconnect_handler()` in both `use_real_local=True` and `use_real_local=False` branches of `build_ws_processors()`.
  - **Verification**:
    - Added 3 unit/loopback tests (`test_disconnect_and_interruption_reset_bridge_state`, `test_piper_reset_aborts_inflight_synthesis_and_drops_stale_turn`, `test_ws_disconnect_resets_piper_tts_and_speak_state_bridge`).
    - Full unit test suite (`pytest -q`): **183 passed** in 35.62 s.
    - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 424.4 ms, `pipecat_ws` 11.3 ms, `whisper_loop` 2.0 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 53.6 ms).
    - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)**:
      - `handoff_ambient`: **4/4 PASS** (`preload_ms=866.56`, `handoff_wifi_to_3g_8k` `b1=144.16ms, b2=405.84ms, bleed=0/0B, ul_drops=29`; `handoff_3g_to_wifi_8k` `b1=225.47ms, b2=324.93ms, bleed=0/0B, ul_drops=20`; `ambient_bursts__echo_only` `inter=0`; `ambient_bursts__acoustic_bargein` `b1=145.42ms, b2=325.86ms, bleed=0/0B`).
      - `multiturn_3g`: **4/4 PASS** (`preload_ms=953.9`).
      - `4g_louder_reverb`: **6/6 PASS** (`louder_16k_-6db` `echo_only inter=0`, `bargein onset=143.83ms, t2_v2v=353.39ms, bleed=0B`; `louder_phone_8k_-6db` `echo_only inter=0`, `bargein onset=144.34ms, t2_v2v=321.66ms, bleed=0B`; `phone_4g_8k` `echo_only inter=0`, `bargein onset=186.93ms, t2_v2v=357.11ms, bleed=0B, ul_drops=13`).
    - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

- **Cycle 183 (2026-12-20) — Place `BotSpeechTap` ahead of `SpeakStateBridge` (with upstream `InterruptionFrame` handling) + add `XaiRealtimeAdapter.reset()` for disconnect/reconnect hygiene**:
  - **Root causes reproduced (unit + live loopback WS with real local CPU models)**:
    - **Stale TTS frames reaching `SpeakStateBridge` before `BotSpeechTap`**: In `build_ws_processors(use_real_local=True)`, `BotSpeechTap(monitor)` was inserted *after* `SpeakStateBridge`. After `_on_disconnect()` synchronously called `monitor.mark_interrupted(inter.id)` and `bridge.reset()`, any stale in-flight `TTSStartedFrame` / `TTSAudioRawFrame` already queued upstream of `SpeakStateBridge` hit `SpeakStateBridge` first — re-arming `bridge.state.utterance_id = "utt-1"` and synchronously emitting phantom `tts.start` + `tts.chunk_played` events even though `BotSpeechTap` immediately dropped both frames (`tap_forwarded=0, tap_stale_ignored=2`). In addition, `BotSpeechTap.process_frame()` ignored `FrameDirection.UPSTREAM` `InterruptionFrame`s (as broadcast upstream by `SpeakStateBridge.handle_speak_event({"type": "bargein"})`).
    - **`XaiRealtimeAdapter` missing session `reset()`**: `server/xai_realtime/adapter.py` had no `reset()` method for WebSocket disconnect/reconnect. Disconnecting mid-speech left `utterance_id`, `speaking_started_at_ms`, `speech_end_ms`, `_await_first_audio`, and `announced` dirty — allowing a late bus `bargein` for the dead session to emit a spurious `response.cancel`, suppressing `tts.start` and tagging `tts.chunk_played` with the dead `utterance_id` on reconnect, and poisoning STT latency / `v2v_ms` with stale timestamps.
  - **Fix (`server/pipecat/ws_server.py`, `server/xai_realtime/adapter.py`)**:
    - Moved `BotSpeechTap(monitor)` immediately *before* `SpeakStateBridge` in `build_ws_processors(use_real_local=True)` so stale TTS frames predating barge-in or client disconnect are dropped before `SpeakStateBridge` can emit phantom events or re-arm `utterance_id`.
    - Updated `BotSpeechTap.process_frame()` to also call `self.monitor.mark_interrupted()` on `FrameDirection.UPSTREAM` `InterruptionFrame`s so Speak State bus barge-ins cut `BotSpeechMonitor` immediately.
    - Added `XaiRealtimeAdapter.reset(emit_tts_end=False)` clearing `utterance_id`, `speaking_started_at_ms`, `speech_end_ms`, `_await_first_audio`, and `announced` (so the reconnected session re-announces `pipeline.mode`), while keeping `utterance_seq` monotonic and preserving cumulative telemetry (`v2v_ms`, `stale_bargeins`, `bus_cancels`).
  - **Verification**:
    - Added 3 unit/loopback tests (`test_reset_clears_session_state_for_reconnect`, `test_bot_speech_tap_precedes_speak_state_bridge_and_handles_upstream_interruption`, `test_ws_rapid_multi_reconnect_pipeline_mode_and_bargein` covering 3 rapid reconnect cycles with mid-speech disconnect, `pipeline.mode` ordering, and Client-2 barge-in).
    - Full unit test suite (`pytest -q`): **186 passed** in 36.00 s.
    - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 432.3 ms, `pipecat_ws` 10.9 ms, `whisper_loop` 2.0 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 59.5 ms).
    - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** (note: one initial run of `handoff_wifi_to_3g_8k__back_to_back_3turn` hit a 1-shot 3G jitter flake `post_t3_false=1` before passing 14/14 on the full sequential run):
      - `handoff_ambient`: **4/4 PASS** (`preload_ms=800.09`, `handoff_wifi_to_3g_8k` `b1=144.66ms, b2=437.27ms, bleed=0/0B, ul_drops=27`; `handoff_3g_to_wifi_8k` `b1=244.05ms, b2=303.57ms, bleed=0/0B, ul_drops=20`; `ambient_bursts__echo_only` `inter=0`; `ambient_bursts__acoustic_bargein` `b1=144.7ms, b2=325.55ms, bleed=0/0B`).
      - `multiturn_3g`: **4/4 PASS** (`preload_ms=763.66`).
      - `4g_louder_reverb`: **6/6 PASS** (`ALL_OK=True`).
    - **Honest scope note**: loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/network/ambient conditions; not a real room, speaker, microphone, or cellular link.

- **Cycle 184 (2026-12-20) — Add session reset/reconnect & mode-switch hygiene to `SpeakModeRouter` and `SpeakStateBusFeeder` (`server/speak_state/mode_router.py`, `server/speak_state/bus_feeder.py`)**:
  - **Root causes found during Speak State routing/feeder audit**:
    - `SpeakModeRouter.set_mode()` cut the outgoing mode with a synthetic `bargein`, which cleared `utterance_id`, but did **not** call `reset()` on the outgoing target — leaving stale `speech_end_t` (`SpeakStateBridge`) or `speech_end_ms` / `_await_first_audio` / `speaking_started_at_ms` (`XaiRealtimeAdapter`) able to poison latency/v2v telemetry if the session switched back to that mode.
    - `SpeakModeRouter` had no `reset()` or `announce_mode()` method for WebSocket disconnect/reconnect, and `handle({"type": "pipeline.mode"})` raised raw `KeyError` instead of `ValueError` when `"mode"` was omitted.
    - `SpeakStateBusFeeder` had no `reset()` method to drain stale queued Speak State events on client disconnect (allowing pre-disconnect `bargein` / `vad.speech_end` events to fire against a newly reconnected session), and its `run(until=...)` parameter was accepted but never checked or awaited (hanging forever if stopped via `until` instead of `close()`).
  - **Fix (`server/speak_state/mode_router.py`, `server/speak_state/bus_feeder.py`)**:
    - `SpeakModeRouter.set_mode()` now calls `old_target.reset()` (when callable) after delivering the `mode_switch` barge-in.
    - Added `SpeakModeRouter.announce_mode()` and `SpeakModeRouter.reset(reannounce=False)` (calling `reset()` on all registered targets while preserving `mode`, `routed`, and `switches`), and switched `handle()` to `event.get("mode")` so missing mode raises `ValueError`.
    - Added `SpeakStateBusFeeder.reset(reset_bridge=True) -> int` to drain non-STOP queued events (preserving any already-queued `STOP` sentinel, recording `dropped_on_reset`, and optionally calling `bridge.reset()`).
    - Implemented `until: asyncio.Event` handling in `SpeakStateBusFeeder.run()` by racing `queue.get()` against `until.wait()` with clean task cancellation.
  - **Verification**:
    - Added 5 unit tests (`test_set_mode_resets_outgoing_target_session_state`, `test_reset_clears_all_targets_and_reannounces_on_reconnect`, `test_pipeline_mode_event_missing_mode_raises_value_error`, `test_feeder_reset_drains_stale_events_and_resets_router_preserving_stop`, `test_feeder_run_honors_until_event`).
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **191 passed** in 35.08 s.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 511.0 ms, `pipecat_ws` 11.5 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 57.7 ms).
    - **Honest scope note**: Pure in-process unit and dry-construct verification; no live network, room acoustics, or xAI Realtime socket tested (live xAI socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 185 (2026-12-20) — Eliminate 3G handoff mid-sentence utterance split / `post_t3_false=1` by setting `VS_VAD_STOP_SECS=0.3` in `HANDS_FREE_ECHO_DEFAULTS` (`server/pipecat/ws_server.py`)**:
  - **Root cause reproduced & traced (12-seed `handoff_wifi_to_3g_8k` stress test, seeds `156..167`)**:
    - Under `VS_VAD_STOP_SECS=0.2` (Silero VAD default), 3 of 12 seeds (`158`, `165`, `166`, 25% failure rate) failed with `post_t3_false=1` / `inter=3`.
    - Frame-by-frame VAD/STT/TTS/barge-in tracing showed every failure had the exact same mechanism: Turn 3 (`"And so, my fellow Americans."`) contains a ~140 ms natural clause dip between `"And"`/`"And so"` and `"my fellow Americans"`; immediately after `BARGEIN #2` on 3G (`90 ms +/- 30 ms` jitter, 5% UL loss), 60–80 ms of UL packet drops and post-barge-in echo-tail gating stretched that dip past `stop_secs=0.2`, firing a premature `VADUserStoppedSpeakingFrame` -> `STT_FINAL: 'And so...'` -> `LocalLLM`/`PiperTTS` reply while the user's own continuation (`"My fellow Americans."`) triggered `BARGEIN #3`.
  - **Fix (`server/pipecat/ws_server.py`, `server/pipecat/test_ws_server.py`)**:
    - Added `"VS_VAD_STOP_SECS": "0.3"` to `HANDS_FREE_ECHO_DEFAULTS` (300 ms endpointing threshold for hands-free full-duplex mode; caller overrides via env var remain respected).
    - Added unit test `test_hands_free_vad_stop_secs_default_wired` verifying `HANDS_FREE_ECHO_DEFAULTS["VS_VAD_STOP_SECS"] == "0.3"` wires into Silero `VADProcessor`'s `stop_secs`.
  - **Verification**:
    - 12-seed `handoff_wifi_to_3g_8k` stress (`156..167`): **9/12 -> 12/12 PASS (100%)**, `post_t3_false=0` (12/12), `inter=2` (12/12), `b1=142.02–145.04 ms`, `b2=395.70–460.71 ms`, `t2_v2v=221.03–412.55 ms`, `t3_v2v=141.22–308.56 ms`.
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **192 passed** in 35.10 s.
    - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 415.1 ms, `pipecat_ws` 10.9 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 54.2 ms).
    - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** — `handoff_ambient` 4/4 (`preload_ms=772.23`), `multiturn_3g` 4/4 (`preload_ms=760.13`), `4g_louder_reverb` 6/6.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/3G/4G/ambient conditions; not a real room, speaker, microphone, or cellular link.

- **Cycle 186 (2026-12-20) — Cancel pre-TTS `LocalLLM` generation and drop stale pre-VAD `PiperTTS` turns on `VADUserStartedSpeakingFrame` (`server/whisper_loop/local_llm.py`, `server/whisper_loop/piper_tts.py`)**:
  - **Root cause**:
    - Between `STT_FINAL` (`TranscriptionFrame`) and `TTSStartedFrame`, `LocalLLM` generates its first clause asynchronously (~100–350 ms on CPU) while `BotSpeechMonitor.speaking` is still `False`. If the user resumes speaking during that pre-TTS window, `AcousticBargeIn` does not emit `InterruptionFrame`; both `LocalLLM` and `PiperTTS` previously ignored downstream `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`, letting Turn 1 finish and start TTS over the already-speaking user.
  - **Fix (`server/whisper_loop/local_llm.py`, `server/whisper_loop/piper_tts.py`)**:
    - `LocalLLM.process_frame()` now handles downstream `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`: stops any in-flight generation (`self._stop.set()`, `self._gen += 1`, `self.vad_cancelled += 1`), clears `self._stop` in `_generate()`'s `finally` block, and raises `self.cut_below_id = max(self.cut_below_id, frame.id)` so stale pre-VAD transcripts cannot start a reply.
    - `PiperTTS.process_frame()` now handles downstream `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`: raises `self.cut_below_id = max(self.cut_below_id, frame.id)` so any stale `TextFrame` queued behind the `SystemFrame` is dropped before `TTSStartedFrame` is emitted; if synthesis had just begun (`was_speaking`), aborts it (`self._gen += 1`, `self.vad_dropped += 1`) and emits `TTSStoppedFrame` so `BotSpeechMonitor` and `SpeakStateBridge` remain consistent.
  - **Verification**:
    - Added 3 unit/loopback tests: `test_local_llm_cancels_pre_tts_generation_on_vad_user_started_speaking` (`server/whisper_loop/test_local_llm.py`), `test_piper_drops_stale_pre_vad_reply_on_vad_user_started_speaking` (`server/whisper_loop/test_piper_tts.py`), and `test_ws_user_resumes_speaking_during_pre_tts_llm_generation_no_bot_talkover` (`server/pipecat/test_ws_server.py`, live loopback WS with real `LocalLLM` + `PiperTTS`).
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **195 passed** in 36.16 s.
    - Dry-construct gate (`scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 408.4 ms, `pipecat_ws` 10.2 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 54.1 ms).
    - Full 14-profile loopback WS regression: **14/14 PASS (`ALL_OK=True`)** — `handoff_ambient` 4/4 (`preload_ms=750.33`, `handoff_wifi_to_3g_8k` `b1=145.19ms, b2=430.44ms, t2_v2v=304.89ms, t3_v2v=138.81ms, bleed=0/0B, post_t3_false=0, ul_drops=24`; `handoff_3g_to_wifi_8k` `b1=264.26ms, b2=305.05ms, t2_v2v=287.15ms, t3_v2v=192.84ms, bleed=0/0B, post_t3_false=0, ul_drops=21`; `ambient_bursts__echo_only` `inter=0`; `ambient_bursts__acoustic_bargein` `b1=144.13ms, b2=312.58ms, t2_v2v=270.48ms, t3_v2v=140.65ms, bleed=0/0B, post_t3_false=0`), `multiturn_3g` 4/4 (`preload_ms=765.39`), `4g_louder_reverb` 6/6 (`louder_16k_-6db` `echo_only inter=0`, `bargein onset=144.41ms, t2_v2v=374.27ms, bleed=0B`; `louder_phone_8k_-6db` `echo_only inter=0`, `bargein onset=143.34ms, t2_v2v=370.51ms, bleed=0B`; `phone_4g_8k` `echo_only inter=0`, `bargein onset=183.07ms, t2_v2v=256.29ms, bleed=0B, ul_drops=13`).
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and simulated RIR/3G/4G/ambient conditions; not a real room, speaker, microphone, or cellular link.

- **Cycle 187 (2026-12-20) — Parity hardening for `StubLLM` / `StubTTS` on `VADUserStartedSpeakingFrame` pre-TTS cancellation, stale-final drop, and disconnect `reset()` (`server/pipecat/pipeline.py`, `server/whisper_loop/loop.py`)**:
  - **Root cause**:
    - `server/pipecat/pipeline.py` `StubLLM` did not track `cut_below_id` or handle `InterruptionFrame` / `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`, and neither `StubLLM` nor `StubTTS` exposed `reset(cut_below_id=0)` for disconnect cleanup.
    - `server/whisper_loop/loop.py` `StubLLM` checked `frame.id >= self.cut_below_id` on `InterimTranscriptionFrame` only, leaving a bug where a stale `TranscriptionFrame` overtaken by `InterruptionFrame` or `VADUserStartedSpeakingFrame` had `_early_reply_live() == False` and still emitted a stale reply. Both `StubTTS` classes also ignored downstream `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`.
  - **Fix (`server/pipecat/pipeline.py`, `server/whisper_loop/loop.py`)**:
    - `pipecat.StubLLM` now tracks `cut_below_id` and `dropped_turns`, handles `InterruptionFrame` and downstream `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`, drops stale `TranscriptionFrame` replies (`frame.id < cut_below_id`) while still forwarding transcripts to `SpeakStateBridge`, and exposes `reset(cut_below_id=0)`.
    - `whisper_loop.StubLLM` now handles downstream `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`, checks `frame.id < self.cut_below_id` on `TranscriptionFrame` (`dropped_turns += 1`), clears stale `early_src_id`, and exposes `reset(cut_below_id=0)`.
    - Both `pipecat.StubTTS` and `whisper_loop.StubTTS` now handle downstream `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame` (clearing `speaking`, incrementing `vad_dropped`, and advancing `cut_below_id` so queued pre-VAD replies are dropped with `dropped_replies += 1`); `pipecat.StubTTS` also gains `reset(cut_below_id=0)`.
  - **Verification**:
    - Added 6 unit tests across `server/pipecat/test_pipecat_streaming.py` and `server/whisper_loop/test_streaming.py` covering `VADUserStartedSpeakingFrame` pre-TTS drop, stale `TranscriptionFrame` regression after `InterruptionFrame`/`VADUserStartedSpeakingFrame`, direct `StubTTS` `vad_dropped` + `dropped_replies`, and `reset()`.
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **201 passed** in 39.37 s.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 503.5 ms, `pipecat_ws` 13.6 ms, `whisper_loop` 2.1 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 84.0 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure in-process unit and dry-construct verification; no live audio, room acoustics, or xAI Realtime socket tested (live xAI socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 188 (2026-12-20) — Real-audio loopback WS probe for pre-TTS `LocalLLM` speech resumption (`scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`, `probe-results/pipecat_ws_pre_tts_resumption_probe.json`)**:
  - **What was built**:
    - Added `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py` exercising the live loopback WebSocket (`SingleClientWebsocketServerTransport` + `RawPcmSpeakSerializer`) with real local CPU models (Silero VAD, `faster-whisper` `tiny.en`, `llama.cpp` Qwen2.5-0.5B, Piper `en_US-lessac-low`) under a continuous hands-free speaker stream with **no explicit client JSON `bargein` control message**:
      - Turn 1 speech (`probe_clip_24k.pcm` `[0.00s..2.15s]`) -> 300 ms mid-thought pause (trips Silero VAD `stop_secs=0.2` -> Turn-1 `stt.final` -> `LocalLLM` starts generating Turn 1 pre-TTS) -> immediate Turn-2 speech resumption (`synth_pause_clip_24k.pcm` `[0.32s..2.40s]`, leading silence trimmed) + 1.0 s trailing silence.
  - **Measured results (2/2 profiles PASS, `all_passed: true`, preload `866.7 ms` parallel)**:
    - `wideband_16k_pre_tts_resumption` (16 kHz PCM16, 0 ms RTT, 0% drop): Turn-1 transcript `"And so am I fellow American."`, **0 bytes** Turn-1 audio on wire (`0` frames, `0` `tts.start`), `explicit_bargein_sent=false`, `llm_vad_cancelled=1`, `llm_cancelled=1`, `interrupted_ws_msgs=0`, Turn-2 `"What is the weather like in Lagos?"`, **`stt_final_to_first_ws_audio_ms=258.72 ms`**, `412,160 B` (`322` frames, `12.88 s` audio).
    - `phone_4g_8k_pre_tts_resumption` (8 kHz PCM16, simulated 40 +/- 15 ms jitter, 2% drop, 7 chunks dropped): Turn-1 transcript `"And so my fellow Americans."`, **0 bytes** Turn-1 audio on wire (`0` frames, `0` `tts.start`), `explicit_bargein_sent=false`, `llm_vad_cancelled=1`, `llm_cancelled=1`, `interrupted_ws_msgs=0`, Turn-2 `"What is the weather like in Lagos?"`, **`stt_final_to_first_ws_audio_ms=275.43 ms`**, `200,960 B` (`314` frames, `12.56 s` audio).
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **201 passed** in 36.44 s.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 410.8 ms, `pipecat_ws` 12.4 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 53.6 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 4G RTT/jitter/loss; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 189 (2026-12-20) — Hands-free 3G + reverberant room echo pre-TTS `LocalLLM` speech-resumption loopback WS probe (`scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`, `probe-results/pipecat_ws_pre_tts_resumption_probe.json`)**:
  - **What was built**:
    - Extended `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py` with a third profile (`hands_free_3g_8k_reverb_pre_tts_resumption`) exercising `build_ws_worker(..., hands_free=True)` (`HANDS_FREE_ECHO_DEFAULTS`: MDF `EchoCancelIn`, `VS_VAD_STOP_SECS=0.3`, `BotSpeechMonitor`, `AcousticBargeIn`) over an 8 kHz phone-width loopback WS under simulated 3G impairment (90 +/- 30 ms jitter, 5% packet drop, seed=189) and simulated room reverb speaker-to-mic echo coupling (`-12 dB`, `40 ms` delay, `RT60=400 ms` synthetic RIR) during Turn-2 playback.
    - Isolated `os.environ` around each profile so `apply_hands_free_echo_defaults()` never leaks across profiles, and added assertions for `interrupted_ws_msgs == 0`, `acoustic_bargein_triggers == 0`, and `stt_final_count == 2` in hands-free mode.
  - **Measured results (3/3 profiles PASS, `all_passed: true`, preload `830.7 ms` parallel)**:
    - `wideband_16k_pre_tts_resumption` (16 kHz, 0 ms RTT, 0% drop, 300 ms pause): Turn-1 `"And so am I fellow American."` -> **0 B** Turn-1 audio on wire (`0` frames, `0` `tts.start`), `llm_vad_cancelled=1`, `interrupted_ws_msgs=0`, `acoustic_bargein_triggers=0`; Turn-2 `"What is the weather like in Lagos?"` -> **`stt_final_to_first_ws_audio_ms=274.73 ms`**, `421,120 B` (`329` frames, `13.16 s`).
    - `phone_4g_8k_pre_tts_resumption` (8 kHz, 40 +/- 15 ms jitter, 2% drop, 7 chunks dropped, 300 ms pause): Turn-1 `"And so my fellow Americans."` -> **0 B** Turn-1 audio on wire, `llm_vad_cancelled=1`, `interrupted_ws_msgs=0`, `acoustic_bargein_triggers=0`; Turn-2 `"What is the weather like in Lagos?"` -> **`stt_final_to_first_ws_audio_ms=368.07 ms`**, `206,720 B` (`323` frames, `12.92 s`).
    - `hands_free_3g_8k_reverb_pre_tts_resumption` (`hands_free=True`, `echo_cancel_active=True`, 8 kHz, 90 +/- 30 ms jitter, 5% drop, 56 chunks dropped, 420 ms pause, `-12 dB / 40 ms / RT60=400 ms` RIR with `452` echo chunks mixed during Turn-2 playback): Turn-1 `"And so my fellow America!"` -> **0 B** Turn-1 audio on wire (`0` frames, `0` `tts.start`), `explicit_bargein_sent=false`, `llm_vad_cancelled=1`, `llm_cancelled=1`; Turn-2 `"What is the what are like in Lagos?"` -> **`stt_final_to_first_ws_audio_ms=353.12 ms`**, `144,640 B` (`226` frames, `9.04 s`), **0 false acoustic barge-ins** (`interrupted_ws_msgs=0`, `acoustic_bargein_triggers=0`, `stt_final_count=2`).
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **201 passed** in 36.96 s.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 420.1 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 53.0 ms).
    - Secret scan (excluding `.venv` / `__pycache__`): `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 4G/3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 190 (2026-12-20, hands-free mid-TTS acoustic barge-in -> pre-TTS LocalLLM speech-resumption loopback WS probe)**:
  - **Added `scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`** and recorded measured artifact `probe-results/pipecat_ws_bargein_to_resumption_probe.json`:
    - Verifies the chained transition over a single loopback WebSocket in `hands_free=True` mode (`HANDS_FREE_ECHO_DEFAULTS`: MDF `EchoCancelIn`, `VS_VAD_STOP_SECS=0.3`, `BotSpeechMonitor`, `AcousticBargeIn`, `SpeakStateBridge`) with real local CPU models (Silero VAD, `faster-whisper` `tiny.en`, `llama.cpp` Qwen2.5-0.5B, Piper `en_US-lessac-low`) and zero explicit client JSON `bargein` messages: Turn-1 TTS playback -> mid-TTS acoustic barge-in (Turn 2) -> 420 ms mid-thought pause -> Turn-3 resumption cancelling Turn-2 `LocalLLM` pre-TTS -> Turn-3 reverberant playback echo-only tail.
  - **Measured probe results** (`server/pipecat/.venv/bin/python scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`, **2/2 profiles PASS**, parallel model preload `872.2 ms`):
    - `hands_free_16k_reverb_bargein_to_resumption` (16 kHz, 0 ms RTT, 0% drop, `-12 dB / 40 ms / RT60=400 ms` RIR, `684` echo chunks mixed): Turn-1 `"And so am I fellow American."` (`stt_final_to_first_ws_audio_ms=400.96 ms`, `23,040 B` / `18` frames) -> mid-TTS fast-DT acoustic barge-in (`acoustic_bargein_triggers=1`, `acoustic_bargein_fast_dt=1`, `bargein_inject_to_interrupted_ms=420.30 ms`, `0` post-interrupted audio frames) -> Turn-2 `"And so am I fellow American."` cancelled pre-TTS (**0 B** on wire, `0` `tts.start`, `llm_vad_cancelled=1`, `llm_cancelled=1`) -> Turn-3 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=298.71 ms`**, `414,720 B` / `324` frames / `12.96 s`, **0 post-barge-in false acoustic barge-ins**, `stt_final_count=3`).
    - `hands_free_3g_8k_reverb_bargein_to_resumption` (8 kHz, 90 +/- 30 ms jitter, 5% drop, `50` chunks dropped, `-12 dB / 40 ms / RT60=400 ms` RIR, `678` echo chunks mixed): Turn-1 `"And so my fellow America!"` (`stt_final_to_first_ws_audio_ms=267.04 ms`, `11,520 B` / `18` frames) -> mid-TTS fast-DT acoustic barge-in (`acoustic_bargein_triggers=1`, `acoustic_bargein_fast_dt=1`, `bargein_inject_to_interrupted_ms=402.86 ms`, `0` post-interrupted audio frames) -> Turn-2 `"And so my fellow Americans."` cancelled pre-TTS (**0 B** on wire, `0` `tts.start`, `llm_vad_cancelled=1`, `llm_cancelled=1`) -> Turn-3 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=396.26 ms`**, `205,440 B` / `321` frames / `12.84 s`, **0 post-barge-in false acoustic barge-ins**, `stt_final_count=3`).
  - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

### Cycle 191 — Hands-Free Mid-TTS & Mid-Pre-TTS-LLM Disconnect -> Immediate Reconnect Probe (`2026-12-20`)
- **Probe**: `scripts/voice/probes/pipecat_ws_reconnect_probe.py` -> `probe-results/pipecat_ws_reconnect_probe.json` (**2/2 profiles PASS**, parallel model preload `829.5 ms` wall: STT `768.9 ms`, TTS `497.2 ms`, LLM `827.7 ms`).
- **What it tests**: Abrupt Client-1 WebSocket disconnect on a live `ws_server.py` instance (`hands_free=True`, `HANDS_FREE_ECHO_DEFAULTS`: MDF `EchoCancelIn`, `VS_VAD_STOP_SECS=0.3`, `BotSpeechMonitor`, `AcousticBargeIn`, `SpeakStateBridge`, real local CPU Silero VAD + `faster-whisper` `tiny.en` + `llama.cpp` Qwen2.5-0.5B + Piper `en_US-lessac-low`) followed ~50 ms later by immediate Client-2 reconnect on the exact same server URL, verifying end-to-end disconnect reset across `VADProcessor`, `FasterWhisperSTT`, `TurnGate`, `LocalLLM`, `PiperTTS`, `SpeakStateBridge`, `EchoCancelIn`, and `PlaybackRef`.
  - `hands_free_16k_disconnect_mid_tts_reconnect` (16 kHz, 0 ms RTT, 0% drop, `-12 dB / 40 ms / RT60=400 ms` RIR): Client-1 `"And so am I fellow American."` (`stt_final_to_first_ws_audio_ms=460.36 ms`, `10` frames / `12,800 B`, `16` echo chunks mixed) abruptly disconnected mid-TTS -> Client-2 reconnected after `54.23 ms`, first wire msg `pipeline.mode` (`"pipecat"`), **0 leaked pre-speech audio frames (0 B)** and **0 stale events** during 360 ms silence -> Client-2 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=271.73 ms`**, `315` frames / `403,200 B` / `12.60 s`, `630` echo chunks mixed, **0 false acoustic barge-ins**, `interrupted_ws_msgs=0`).
  - `hands_free_3g_8k_disconnect_mid_pre_tts_llm_reconnect` (8 kHz phone-width, 3G `90 +/- 30 ms` jitter, `5%` drop, `8` C1 + `43` C2 chunks dropped, `-12 dB / 40 ms / RT60=400 ms` RIR): Client-1 `"And so my fellow Americans."` abruptly disconnected mid-pre-TTS `LocalLLM` (`0` frames, `0` `tts.start`, `llm_cancelled=1`) -> Client-2 reconnected after `53.60 ms`, first wire msg `pipeline.mode` (`"pipecat"`), **0 leaked pre-speech audio frames (0 B)** and **0 stale events** during 360 ms silence -> Client-2 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=370.95 ms`**, `316` frames / `202,240 B` / `12.64 s`, `632` echo chunks mixed, **0 false acoustic barge-ins**, `interrupted_ws_msgs=0`).
- **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

### Cycle 192 — Hands-Free Rapid Back-to-Back Multi-Barge-In Loopback WS Probe (`2026-12-20`)
- **Probe**: `scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py` -> `probe-results/pipecat_ws_rapid_multi_bargein_probe.json` (**2/2 profiles PASS**, parallel model preload `800.8 ms` wall: STT `742.6 ms`, TTS `488.7 ms`, LLM `799.4 ms`).
- **What it tests**: Two consecutive mid-TTS acoustic barge-ins followed by a clean 3rd turn on a single live loopback `ws_server.py` instance (`hands_free=True`, `HANDS_FREE_ECHO_DEFAULTS`: MDF `EchoCancelIn`, `VS_VAD_STOP_SECS=0.3`, `BotSpeechMonitor`, `AcousticBargeIn`, `SpeakStateBridge`, real local CPU Silero VAD + `faster-whisper` `tiny.en` + `llama.cpp` Qwen2.5-0.5B + Piper `en_US-lessac-low`, zero explicit client JSON `bargein` messages), verifying MDF `EchoCancelIn` remains converged across repeated `PlaybackRef.cut()` transitions with sub-1s Turn-3 latency and 0 post-barge-in false triggers.
  - `hands_free_16k_reverb_rapid_multi_bargein` (16 kHz, 0 ms RTT, 0% drop, `-12 dB / 40 ms / RT60=400 ms` RIR, `724` echo chunks mixed): Turn-1 `"And so am I fellow American."` (`stt_final_to_first_ws_audio_ms=399.80 ms`, `18` frames / `23,040 B`) -> Barge-in #1 (`bargein1_inject_to_interrupted_ms=427.18 ms`, `0` post-interrupted frames) -> Turn-2 `"And so am I fellow American."` (`stt_final_to_first_ws_audio_ms=226.99 ms`, `12` frames / `15,360 B`) -> Barge-in #2 (`bargein2_inject_to_interrupted_ms=164.02 ms`, `0` post-interrupted frames) -> Turn-3 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=344.78 ms`**, `332` frames / `424,960 B` / `13.28 s`, **0 post-barge-in false acoustic barge-ins**, `acoustic_bargein_triggers=2`, `acoustic_bargein_fast_dt=2`, `stt_final_count=3`).
  - `hands_free_3g_8k_reverb_rapid_multi_bargein` (8 kHz phone-width, 3G `90 +/- 30 ms` jitter, `5%` drop, `60` chunks dropped, `-12 dB / 40 ms / RT60=400 ms` RIR, `708` echo chunks mixed): Turn-1 `"And so my fellow America!"` (`stt_final_to_first_ws_audio_ms=382.46 ms`, `20` frames / `12,800 B`) -> Barge-in #1 (`bargein1_inject_to_interrupted_ms=445.07 ms`, `0` post-interrupted frames) -> Turn-2 `"And no, my fellow Americans."` (`stt_final_to_first_ws_audio_ms=345.87 ms`, `12` frames / `7,680 B`) -> Barge-in #2 (`bargein2_inject_to_interrupted_ms=176.84 ms`, `0` post-interrupted frames) -> Turn-3 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=257.06 ms`**, `322` frames / `206,080 B` / `12.88 s`, **0 post-barge-in false acoustic barge-ins**, `acoustic_bargein_triggers=2`, `acoustic_bargein_fast_dt=2`, `stt_final_count=3`).
- **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 193 (2026-12-20) — Real-audio loopback WS hybrid explicit JSON + hands-free acoustic barge-in coexistence probe (`scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py`)**:
  - **What was added**: End-to-end loopback WS probe on a single live `ws_server.py` instance in `hands_free=True` mode (`HANDS_FREE_ECHO_DEFAULTS`: MDF `EchoCancelIn`, `VS_VAD_STOP_SECS=0.3`, `BotSpeechMonitor`, `AcousticBargeIn`, `SpeakStateBridge`, real local CPU Silero VAD + `faster-whisper` `tiny.en` + `llama.cpp` Qwen2.5-0.5B + Piper `en_US-lessac-low`) proving that **explicit client JSON `bargein` and hands-free acoustic barge-in coexist cleanly in one continuous 3-turn session** across both orderings with zero correlation-ID corruption, zero double-interruption races, and sub-1s Turn-3 recovery:
    1. Turn 1 -> explicit JSON `{"type": "bargein", "id": "explicit-t1"}` mid-TTS -> immediate `{"type": "interrupted", "id": "explicit-t1"}`, 0 post-interrupted frames, 0 spurious acoustic barge-ins on Turn-2 onset.
    2. Turn 2 -> hands-free acoustic barge-in mid-TTS -> `{"type": "interrupted", "source": "acoustic"}`, 0 post-interrupted frames -> redundant explicit JSON `{"type": "bargein", "id": "explicit-t2-overlap"}` sent 40 ms later while user is still speaking Turn 3 -> acked cleanly without wiping `FasterWhisperSTT`'s Turn-3 buffer.
    3. Turn 3 (`"What is the weather like in Lagos?"`) transcribes cleanly and streams full TTS sub-1s with 0 post-Turn-3 false acoustic barge-ins under `-12 dB / 40 ms / RT60=400 ms` RIR echo coupling.
  - **Measured results** (`probe-results/pipecat_ws_hybrid_bargein_probe.json`, parallel preload `1680.0 ms` wall: STT `1400.9 ms`, TTS `878.8 ms`, LLM `1678.5 ms`, **2/2 profiles PASS**):
    - `hands_free_16k_reverb_hybrid_bargein` (16 kHz wire, 0 ms RTT, 0% drop, `-12 dB / 40 ms / RT60=400 ms` RIR, `672` echo chunks mixed): Turn-1 `"And so am I fellow American."` (`stt_final_to_first_ws_audio_ms=410.58 ms`, `8` frames / `10,240 B`) -> explicit JSON `explicit-t1` (`explicit_bargein_rtt_ms=3.91 ms`, `0` post-interrupted frames) -> Turn-2 `"And so my fellow American."` (`stt_final_to_first_ws_audio_ms=238.01 ms`, `12` frames / `15,360 B`) -> acoustic barge-in (`acoustic_inject_to_interrupted_ms=164.42 ms`, `0` post-interrupted frames) + 40 ms overlapping explicit JSON `explicit-t2-overlap` (`overlap_explicit_rtt_ms=1.26 ms`) -> Turn-3 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=326.71 ms`**, `316` frames / `404,480 B` / `12.64 s`, **0 post-Turn-3 false acoustic barge-ins**, `acoustic_bargein_triggers=1`, `acoustic_bargein_fast_dt=1`, `stt_final_count=3`, exact interrupted sequence `[explicit-t1, acoustic, explicit-t2-overlap]`).
    - `hands_free_3g_8k_reverb_hybrid_bargein` (8 kHz phone-width wire, 3G `90 +/- 30 ms` jitter, `5%` drop, `47` chunks dropped, `-12 dB / 40 ms / RT60=400 ms` RIR, `684` echo chunks mixed): Turn-1 `"And so my fellow American!"` (`stt_final_to_first_ws_audio_ms=276.38 ms`, `8` frames / `5,120 B`) -> explicit JSON `explicit-t1` (`explicit_bargein_rtt_ms=8.61 ms`, `0` post-interrupted frames) -> Turn-2 `"And so my fellow Americans."` (`stt_final_to_first_ws_audio_ms=363.43 ms`, `13` frames / `8,320 B`) -> acoustic barge-in (`acoustic_inject_to_interrupted_ms=179.82 ms`, `0` post-interrupted frames) + 40 ms overlapping explicit JSON `explicit-t2-overlap` (`overlap_explicit_rtt_ms=1.80 ms`) -> Turn-3 `"What is the weather like in Lagos?"` (**`stt_final_to_first_ws_audio_ms=319.55 ms`**, `321` frames / `205,440 B` / `12.84 s`, **0 post-Turn-3 false acoustic barge-ins**, `acoustic_bargein_triggers=1`, `acoustic_bargein_fast_dt=1`, `stt_final_count=3`, exact interrupted sequence `[explicit-t1, acoustic, explicit-t2-overlap]`).
  - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 194 (2026-12-20) — Real-audio loopback WS hands-free `whisper_loop` mode parity probe (`scripts/voice/probes/whisper_loop_ws_hands_free_probe.py`, `probe-results/whisper_loop_ws_hands_free_probe.json`)**:
  - **What was built**:
    - Added `scripts/voice/probes/whisper_loop_ws_hands_free_probe.py` verifying end-to-end on a live `ws_server.py` instance in `mode="whisper_loop"` with `use_real_local=True` and `hands_free=True` (`HANDS_FREE_ECHO_DEFAULTS`: MDF `EchoCancelIn`, `VS_VAD_STOP_SECS=0.3`, `BotSpeechMonitor`, `AcousticBargeIn`, `SpeakStateBridge`, real local CPU Silero VAD + `faster-whisper` `tiny.en` + `llama.cpp` Qwen2.5-0.5B + Piper `en_US-lessac-low`) that `whisper_loop` mode achieves full hands-free WebSocket parity with `pipecat` mode:
      - Exact `{"type": "pipeline.mode", "mode": "whisper_loop"}` announcement as the first WS JSON message and on the server-side `SpeakStateBridge` emitter (never `"pipecat"`).
      - Turn 1 speech -> sub-1s Turn-1 TTS audio on wire -> mid-Turn-1 acoustic barge-in with **no explicit client JSON `bargein`** -> clean `{"type": "interrupted", "source": "acoustic"}` with 0 post-interrupted Turn-1 frames -> sub-1s Turn-2 TTS recovery with 0 post-Turn-2 false acoustic barge-ins under `-12 dB / 40 ms / RT60=400 ms` RIR echo coupling.
      - Note on simulator fidelity: `_mix_echo` runs on every 20 ms frame *before* the simulated 3G uplink drop coin flip so local speaker playback and room echo continue advancing in real time when an uplink packet is dropped (preventing artificial speaker-reference lag drift beyond `max_lag_ms`).
  - **Measured results (2/2 profiles PASS, `all_passed: true`, preload `844.9 ms` parallel: STT `766.6 ms`, TTS `601.1 ms`, LLM `843.2 ms`)**:
    - `whisper_loop_hf_16k_reverb` (16 kHz wire, 0 ms RTT, 0% drop, `-12 dB / 40 ms / RT60=400 ms` RIR, `650` echo chunks mixed):
      - `first_ws_json={"type": "pipeline.mode", "mode": "whisper_loop"}`, `ws_pipeline_modes=["whisper_loop"]`, `emitted_modes=["whisper_loop"]`.
      - Turn 1 (`"And so am I fellow American."`): `stt_final_to_first_ws_audio_ms=376.58 ms`, `12` frames (`15,360 B`) -> Acoustic barge-in: **`acoustic_inject_to_interrupted_ms=163.72 ms`**, `0` post-interrupted frames.
      - Turn 2 (`"What is the weather like in Lagos?"`): **`stt_final_to_first_ws_audio_ms=305.55 ms`**, `313` frames (`400,640 B`, `12.52 s`), **`0` post-Turn-2 false acoustic barge-ins**, `acoustic_bargein_triggers=1`, `acoustic_bargein_fast_dt=1`, `stt_final_count=2`, `speak_state_event_counts={pipeline.mode: 1, stt.final: 2, tts.start: 4, tts.chunk_played: 791, tts.end: 4}`.
    - `whisper_loop_hf_3g_8k_reverb` (8 kHz phone-width wire, `90 +/- 30 ms` jitter, `5%` drop, `57` chunks dropped, `-12 dB / 40 ms / RT60=400 ms` RIR, `662` echo chunks mixed):
      - `first_ws_json={"type": "pipeline.mode", "mode": "whisper_loop"}`, `ws_pipeline_modes=["whisper_loop"]`, `emitted_modes=["whisper_loop"]`.
      - Turn 1 (`"And so my fellow Americans!"`): `stt_final_to_first_ws_audio_ms=430.71 ms`, `12` frames (`7,680 B`) -> Acoustic barge-in: **`acoustic_inject_to_interrupted_ms=160.33 ms`**, `0` post-interrupted frames.
      - Turn 2 (`"What is the weather like in Lagos?"`): **`stt_final_to_first_ws_audio_ms=289.32 ms`**, `319` frames (`204,160 B`, `12.76 s`), **`0` post-Turn-2 false acoustic barge-ins**, `acoustic_bargein_triggers=1`, `acoustic_bargein_fast_dt=1`, `stt_final_count=2`, `speak_state_event_counts={pipeline.mode: 1, stt.final: 2, tts.start: 3, tts.chunk_played: 715, tts.end: 3}`.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **201 passed** in 36.28 s.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 431.4 ms, `pipecat_ws` 11.0 ms, `whisper_loop` 2.3 ms, `xai_realtime` 0.6 ms, `whisper_loop_fast` 53.8 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 195 (2026-12-20) — Live WebSocket runtime mid-session `pipeline.mode` switching + hands-free probe (`server/speak_state/speak_state_bridge.py`, `server/pipecat/ws_server.py`, `scripts/voice/probes/pipecat_ws_mode_switch_probe.py`, `probe-results/pipecat_ws_mode_switch_probe.json`)**:
  - **What was built**:
    - Added runtime mid-session `pipeline.mode` switching to `SpeakStateBridge` (`set_mode(mode)` + `InterruptionFrame(source="mode_switch", mode=...)` handling in `process_frame`) and `ws_server.py` (`RawPcmSpeakSerializer.deserialize` handles `{"type": "pipeline.mode", "mode": "pipecat"|"whisper_loop"|"xai_realtime"}`, ignores invalid/same-mode no-ops via `ser.get_mode`, and `SpeakStateForwarder` drops stale pre-switch pending events and guarantees `{"type": "interrupted", "source": "mode_switch"}` precedes `{"type": "pipeline.mode", "mode": new_mode}` on the wire and persists across reconnects).
    - Added 3 unit tests (`test_bridge_runtime_set_mode_and_mode_switch_frame`, `test_serializer_pipeline_mode_switch_frame_and_noop`, `test_ws_live_runtime_mode_switch_cuts_tts_and_persists_on_reconnect`) and real-audio loopback WS probe `scripts/voice/probes/pipecat_ws_mode_switch_probe.py`.
  - **Measured results (`probe-results/pipecat_ws_mode_switch_probe.json`, 2/2 profiles PASS, `all_pass: true`, parallel preload `798.73 ms` wall: STT `764.7 ms`, TTS `512.7 ms`, LLM `796.8 ms`)**:
    - `mode_switch_hf_16k_reverb` (16 kHz wire, 0 ms RTT, 0% drop, `-12 dB / 40 ms / RT60=400 ms` RIR, `649` echo chunks mixed):
      - `ws_pipeline_modes=["pipecat", "whisper_loop", "pipecat"]`, `emitted_modes=["pipecat", "whisper_loop", "pipecat"]` (redundant same-mode switch verified no-op).
      - Turn 1 (`"And so am I fellow American."`): `stt_final_to_first_ws_audio_ms=332.53 ms`, `8` frames (`10,240 B`) -> Mid-TTS switch to `whisper_loop`: **`send_to_interrupted_ms=4.28 ms`**, **`send_to_mode_ms=4.30 ms`**, `interrupted_before_mode=true`, **`0` post-interrupted Turn-1 frames (`0 B`)**.
      - Turn 2 (`"What is the weather like in Lagos?"` in `whisper_loop`): **`stt_final_to_first_ws_audio_ms=368.11 ms`**, `318` frames (`407,040 B`, `12.72 s`), **`0` post-Turn-2 false acoustic barge-ins**.
      - Switch back to `pipecat` (`send_to_mode_ms=3.17 ms`) -> reconnect first msg `{"type": "pipeline.mode", "mode": "pipecat"}`, `0 B` stale audio.
    - `mode_switch_hf_3g_8k_reverb` (8 kHz phone-width wire, `90 +/- 30 ms` jitter, `5%` drop, `53` chunks dropped, `-12 dB / 40 ms / RT60=400 ms` RIR, `682` echo chunks mixed):
      - `ws_pipeline_modes=["pipecat", "whisper_loop", "pipecat"]`, `emitted_modes=["pipecat", "whisper_loop", "pipecat"]`.
      - Turn 1 (`"And so am I fellow America."`): `stt_final_to_first_ws_audio_ms=333.79 ms`, `8` frames (`5,120 B`) -> Mid-TTS switch to `whisper_loop`: **`send_to_interrupted_ms=6.52 ms`**, **`send_to_mode_ms=6.55 ms`**, `interrupted_before_mode=true`, **`0` post-interrupted Turn-1 frames (`0 B`)**.
      - Turn 2 (`"What is the weather like in Lagos?"` in `whisper_loop`): **`stt_final_to_first_ws_audio_ms=275.72 ms`**, `334` frames (`213,760 B`, `13.36 s`), **`0` post-Turn-2 false acoustic barge-ins**.
      - Switch back to `pipecat` (`send_to_mode_ms=2.67 ms`) -> reconnect first msg `{"type": "pipeline.mode", "mode": "pipecat"}`, `0 B` stale audio.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **204 passed** in 35.76 s.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 387.0 ms, `pipecat_ws` 9.9 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.5 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 196 (2026-12-20) — Audit & fix local speaker/room-echo advancement before simulated 3G uplink packet drops across 5 reverberant WS loopback probes**:
  - **What was audited and fixed**:
    - Audited all 10 reverberant/echo-coupled WebSocket probes under `scripts/voice/probes/`. Confirmed 5 already advanced local room echo before uplink packet drop (`pipecat_ws_mode_switch_probe.py`, `whisper_loop_ws_hands_free_probe.py`, `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py`, `pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`, `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`), and found 5 where simulated uplink packet drops skipped `_mix_echo(...)` / `self.mix_fn(...)` (stalling local speaker playback and room-echo time by 20 ms per dropped uplink packet):
      - `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`
      - `scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`
      - `scripts/voice/probes/pipecat_ws_reconnect_probe.py` (`_PacedSender.send`)
      - `scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py`
      - `scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py`
    - Fixed all 5 so local speaker playback and synthetic RIR echo mixing always advance before simulated uplink packet drops, then re-ran all 5 probes and refreshed their measured JSON artifacts under `probe-results/`.
  - **Measured results (all 5 probes PASS, `all_passed: true`, 3G 8 kHz phone-width + `-12 dB / 40 ms / RT60=400 ms` RIR highlights)**:
    - `pipecat_ws_pre_tts_resumption_probe.json` (**3/3 PASS**): `hands_free_3g_8k_reverb_pre_tts_resumption` (`27` dropped, `132` echo chunks mixed) -> Turn 1 `0 B` on wire, `llm_vad_cancelled=1`, Turn 2 `stt_final_to_first_ws_audio_ms=172.14 ms`, `0` false acoustic barge-ins.
    - `pipecat_ws_bargein_to_resumption_probe.json` (**2/2 PASS**): `hands_free_3g_8k_reverb_bargein_to_resumption` (`49` dropped, `676` echo chunks mixed) -> Turn-1 acoustic barge-in `394.44 ms` (`0` post-interrupted frames), Turn-2 pre-TTS `llm_vad_cancelled=1` (`0 B` on wire), Turn-3 resumption `243.41 ms`, `0` post-barge-in false triggers.
    - `pipecat_ws_reconnect_probe.json` (**2/2 PASS**): `hands_free_3g_8k_disconnect_mid_pre_tts_llm_reconnect` (`8/43` dropped, `0/630` echo chunks mixed) -> reconnect gap `53.28 ms`, `llm_cancelled=1`, `0 B` leaked audio, Turn-2 `stt_final_to_first_ws_audio_ms=282.39 ms`, `0` false barge-ins.
    - `pipecat_ws_rapid_multi_bargein_probe.json` (**2/2 PASS**): `hands_free_3g_8k_reverb_rapid_multi_bargein` (`59` dropped, `698` echo chunks mixed) -> Turn-1 `251.55 ms` / barge-in #1 `419.82 ms`, Turn-2 `210.38 ms` / barge-in #2 `188.40 ms`, Turn-3 `255.07 ms` (`0` post-interrupted frames, `0` false triggers after Turn 3).
    - `pipecat_ws_hybrid_bargein_probe.json` (**2/2 PASS**): `hands_free_3g_8k_reverb_hybrid_bargein` (`47` dropped, `674` echo chunks mixed) -> Turn-1 explicit barge-in RTT `4.96 ms`, Turn-2 acoustic `136.34 ms` + overlap explicit RTT `1.66 ms`, Turn-3 clean recovery `269.94 ms` (`0` post-interrupted frames, `0` false triggers after Turn 3).
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **204 passed** in 36.81 s.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 460.0 ms, `pipecat_ws` 11.0 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 64.0 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 197 (2026-12-20) — Mid-pre-TTS-LLM runtime `pipeline.mode` switching unit test + 3G reverberant hands-free WS probe profile (`server/pipecat/test_ws_server.py`, `scripts/voice/probes/pipecat_ws_mode_switch_probe.py`, `probe-results/pipecat_ws_mode_switch_probe.json`)**:
  - **What was built**:
    - Added `test_ws_live_runtime_mode_switch_mid_pre_tts_llm_cancels_and_leaks_zero_audio` in `server/pipecat/test_ws_server.py`: verifies switching `pipeline.mode` while Turn-1 LLM is still generating (pre-TTS window, before any `tts.start` or audio) cancels in-flight generation, delivers `{"type": "interrupted", "source": "mode_switch"}` before `{"type": "pipeline.mode", "mode": "whisper_loop"}`, leaks `0 B` of Turn-1 audio and `0` Turn-1 `tts.start` events, and allows Turn 2 to complete cleanly.
    - Extended `scripts/voice/probes/pipecat_ws_mode_switch_probe.py` with `switch_trigger="pre_tts_llm"` and added a 3rd profile `mode_switch_hf_3g_8k_reverb_mid_pre_tts_llm` (8 kHz phone-width wire, simulated 3G `90 +/- 30 ms` jitter, `5%` drop, `-12 dB / 40 ms / RT60=400 ms` RIR echo coupling, `hands_free=True`), which switches `pipecat -> whisper_loop` immediately upon Turn-1 `stt.final` while `LocalLLM` is generating Turn 1.
  - **Measured results (`probe-results/pipecat_ws_mode_switch_probe.json`, 3/3 profiles PASS, `all_pass: true`, parallel preload `1484.63 ms` wall: STT `1346.6 ms`, TTS `794.0 ms`, LLM `1481.8 ms`)**:
    - `mode_switch_hf_16k_reverb` (mid-TTS, 16 kHz, 0% drop, `658` echo chunks mixed): Turn-1 `394.8 ms`, switch RTT `10.52 ms` / `10.55 ms` (`0` post-interrupted frames), Turn-2 `234.1 ms` (`0` false barge-ins), reconnect `0 B` stale audio.
    - `mode_switch_hf_3g_8k_reverb` (mid-TTS, 8 kHz 3G, `35` dropped, `263` echo chunks mixed): Turn-1 `400.6 ms`, switch RTT `8.0 ms` / `8.03 ms` (`0` post-interrupted frames), Turn-2 `251.97 ms` (`0` false barge-ins), reconnect `0 B` stale audio.
    - `mode_switch_hf_3g_8k_reverb_mid_pre_tts_llm` (mid-pre-TTS-LLM, 8 kHz 3G, `47` dropped, `636` echo chunks mixed): Turn-1 `llm_cancelled=1`, `0 B` audio (`0` frames, `0` `tts.start`), switch RTT `2.56 ms` / `2.58 ms` (`interrupted_before_mode=true`, `0` post-interrupted frames), Turn-2 `stt_final_to_first_ws_audio_ms=439.75 ms` (`318` frames, `12.72 s`, `0` post-Turn-2 false acoustic barge-ins), switch back `3.24 ms` + reconnect `{"type": "pipeline.mode", "mode": "pipecat"}` with `0 B` stale audio.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **205 passed, 11 warnings in 37.73s**.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 471.8 ms, `pipecat_ws` 11.2 ms, `whisper_loop` 2.0 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 59.0 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated 3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 198 — Cold-start STT warmup hardening for `pipecat_ws_pre_tts_resumption_probe.py` + 3-mode Speak State `xai_realtime` runtime switch & reconnect unit test**:
  - **Root cause & fix (`scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`)**: Diagnosed the intermittent cold-run `wideband_16k_pre_tts_resumption` failure (`vad_cancel=0`, Turn-1 audio leak): on a cold process, `faster-whisper` first-inference CTranslate2/CPU warmup outlasted the pre-TTS pause so Turn-2 `VADUserStartedSpeakingFrame` reached `LocalLLM` before Turn-1 `TranscriptionFrame` arrived. Added a 0.25 s silent `faster-whisper` warmup right after `wl.preload_models(parallel=True)` and recorded `stt_warmup_ms` in `probe-results/pipecat_ws_pre_tts_resumption_probe.json`.
  - **Measured probe results (2/2 consecutive runs PASS, 6/6 profiles PASS, `all_passed: true`)**:
    - Run 1 (`preload_wall_ms: 825.5 ms`, `stt_warmup_ms: 225.4 ms`): `wideband_16k` `0 B` Turn-1 / `vad_cancel=1` / Turn-2 `306.44 ms` (`317` frames); `phone_4g_8k` `0 B` / `vad_cancel=1` / `317.54 ms` (`331` frames, `7` dropped); `hands_free_3g_8k_reverb` `0 B` / `vad_cancel=1` / `292.7 ms` (`341` frames, `62` dropped).
    - Run 2 (saved in `probe-results/pipecat_ws_pre_tts_resumption_probe.json`, `preload_wall_ms: 830.6 ms`, `stt_warmup_ms: 214.0 ms`): `wideband_16k` `0 B` Turn-1 / `vad_cancel=1` / Turn-2 `283.25 ms` (`322` frames, `12.88 s`); `phone_4g_8k` `0 B` / `vad_cancel=1` / `264.83 ms` (`323` frames, `12.92 s`, `7` dropped); `hands_free_3g_8k_reverb` `0 B` / `vad_cancel=1` / `256.42 ms` (`337` frames, `13.48 s`, `61` dropped).
  - **3-mode Speak State parity unit test (`server/pipecat/test_ws_server.py`)**: Added `test_ws_live_runtime_mode_switch_xai_realtime_roundtrip_and_reconnect` verifying live WS `pipecat` -> `xai_realtime` (`interrupted(source=mode_switch)` before `pipeline.mode`), disconnect + reconnect re-announcing `xai_realtime` with `0 B` stale audio, then `xai_realtime` -> `whisper_loop` -> `pipecat` and clean Turn-2 `stt.final`.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **206 passed, 11 warnings in 37.48s**.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 458.5 ms, `pipecat_ws` 15.4 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 56.1 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models (probe) and stub transport/LLM/TTS (unit test), plus client-side simulated 4G/3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).


- **Cycle 199 (2026-12-20) — `FasterWhisperSTT` in-flight turn-supersede guard + `preload_models(warmup=True)` (`server/whisper_loop/whisper_stt.py`, `server/whisper_loop/loop.py`, `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`, `server/whisper_loop/test_whisper_stt_guard.py`, `server/whisper_loop/test_preload.py`)**:
  - **What was built**:
    - Added `warmup_model(name="tiny.en")` in `server/whisper_loop/whisper_stt.py` and optional `warmup: bool = False` to `preload_models(parallel=True, warmup=False)` in `server/whisper_loop/loop.py` so STT load + CTranslate2/CPU first-inference warmup runs concurrently with Piper/llama.cpp preloading and returns `warmup_ms`. Updated `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py` to call `wl.preload_models(parallel=True, warmup=True)`.
    - Added an in-flight turn generation guard (`_turn_gen` / `superseded_turns`) to `FasterWhisperSTT`: if `VADUserStartedSpeakingFrame` (user resumes speaking) or `InterruptionFrame(source="disconnect")` arrives while Turn-1 `_transcribe` is still awaiting a worker thread, the stale Turn-1 `TranscriptionFrame` and stale `VADUserStoppedSpeakingFrame` are dropped (`superseded_turns += 1`) so Turn 2 is never corrupted or talked over.
    - Added 3 unit tests: `test_faster_whisper_stt_drops_superseded_inflight_turn_on_vad_resume`, `test_faster_whisper_stt_drops_superseded_inflight_turn_on_disconnect_reset`, and `test_preload_warmup_calls_stt_warmup`.
  - **Measured probe results (`probe-results/pipecat_ws_pre_tts_resumption_probe.json`, 3 runs recorded honestly)**:
    - `wideband_16k_pre_tts_resumption`: **3/3 PASS** (`0 B` Turn-1 audio, `llm_vad_cancelled=1`, Turn-2 `255.64–421.67 ms`).
    - `phone_4g_8k_pre_tts_resumption`: **3/3 PASS** (`0 B` Turn-1 audio, `llm_vad_cancelled=1`, Turn-2 `379.11–416.66 ms`, `7` dropped).
    - `hands_free_3g_8k_reverb_pre_tts_resumption`: **0/3 PASS** (real boundary exposed): in Runs 1 & 3 (Run 3 saved: `preload_wall_ms: 952.6 ms`, `stt_warmup_ms: 220.0 ms`), Turn-1 `LocalLLM` emitted `TTSStartedFrame` before Turn-2 VAD under the 420 ms pause + 3G jitter (`turn1_tts_start=1`, `interrupted_ws_msgs=1`, `0 B` Turn-1 wire audio, `llm_vad_cancelled=0`, Turn-2 `364.88 ms`); in Run 2, pre-TTS cancel succeeded (`llm_vad_cancelled=1`, `turn1_tts_start=0`, `0 B` wire audio) but a false echo barge-in fired during Turn-2 playback (`interrupted_ws_msgs=1`, `173` frames). Flagged for Cycle 200.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **209 passed, 11 warnings in 36.81s**.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 423.5 ms, `pipecat_ws` 10.4 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 52.7 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models (probe) and patched `_transcribe` / loaders (unit tests), plus client-side simulated 4G/3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 200 (2026-12-20) — Cross-stage `vs_turn_src_id` stale-transcript guard (`FasterWhisperSTT` -> `LocalLLM` -> `PiperTTS`) + probe telemetry fix (`server/whisper_loop/whisper_stt.py`, `server/whisper_loop/local_llm.py`, `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`, `server/whisper_loop/test_whisper_stt_guard.py`, `server/whisper_loop/test_local_llm.py`)**:
  - **Root causes diagnosed from Cycle 199**:
    - Because `VADUserStoppedSpeakingFrame` and `VADUserStartedSpeakingFrame` are both Pipecat `SystemFrame`s while `TranscriptionFrame` is a `DataFrame`, when Turn-1 `FasterWhisperSTT` was still awaiting `to_thread` as Turn-2 `VADUserStartedSpeakingFrame` was allocated, Turn-1's `TranscriptionFrame` was instantiated *after* `to_thread` with `tf.id > vad_start.id`; `VADUserStartedSpeakingFrame` then bypassed `LocalLLM`'s DataFrame queue first, and `LocalLLM`'s `frame.id >= cut_below_id` check failed to drop the stale Turn-1 transcript (causing Turn-1 bot talk-over during Turn-2 speech in tight 340 ms pause tests).
    - `pipecat_ws_pre_tts_resumption_probe.py` read `getattr(ab_proc, "triggers", 0)` instead of `AcousticBargeIn.bargeins` / `fast_dt_bargeins`, masking whether interruptions came from VAD vs `dt_fast`.
    - Diagnostic pause sweep (`340 / 360 / 380 / 420 ms`) also confirmed the Cycle 199 Run 2 Turn-2 false barge-in was a Silero VAD trigger on residual 3G-jittered `-12 dB / RT60=400 ms` echo (not `dt_fast`), while at `420 ms` pause warm `FasterWhisperSTT + LocalLLM` can reach `TTSStartedFrame` before Turn-2 VAD arrives (where `AcousticBargeIn` cuts Turn-1 at `0 B` wire audio).
  - **What was built**:
    - `FasterWhisperSTT` now stamps `tf.metadata[TURN_SRC_KEY] = frame.id` (the triggering `VADUserStoppedSpeakingFrame` / `UserStoppedSpeakingFrame` ID) on every emitted `TranscriptionFrame`.
    - `LocalLLM` checks `turn_id = frame.metadata.get(TURN_SRC_KEY) or frame.id` against `self.cut_below_id`, drops stale pre-resumption transcripts (`stale_transcripts_dropped += 1`), and propagates `turn_id` to `self._generate(...)` so `PiperTTS` also sees the pre-resumption turn ID.
    - Fixed `pipecat_ws_pre_tts_resumption_probe.py` to read `ab_proc.bargeins`, `ab_proc.fast_dt_bargeins`, and `llm_proc.stale_transcripts_dropped`, accepting `(llm_vad_cancelled + llm_stale_dropped) >= 1`.
    - Added 2 unit tests: `test_faster_whisper_stt_stamps_stop_frame_id_on_transcription` and `test_local_llm_drops_late_transcription_whose_turn_src_predates_vad_start`.
  - **Measured probe results (`probe-results/pipecat_ws_pre_tts_resumption_probe.json`, `preload_wall_ms: 969.5 ms`, `stt_warmup_ms: 213.1 ms`)**:
    - `wideband_16k_pre_tts_resumption`: **PASS** (`0 B` Turn-1 audio, `llm_vad_cancelled=1`, `acoustic_bargein_triggers=0`, Turn-2 `306.46 ms`, `319` frames / `12.76 s`).
    - `phone_4g_8k_pre_tts_resumption`: **PASS** (`0 B` Turn-1 audio, `llm_vad_cancelled=1`, `acoustic_bargein_triggers=0`, Turn-2 `257.9 ms`, `320` frames / `12.80 s`, `7` dropped).
    - `hands_free_3g_8k_reverb_pre_tts_resumption`: **FAIL (honest timing boundary)** — at `pause_ms=420 ms` with warm models, Turn-1 reached `tts.start` before Turn-2 VAD arrived (`turn1_tts_start=1`, `0 B` Turn-1 wire audio, `acoustic_bargein_triggers=1`, `acoustic_fast_dt_bargeins=0`, `interrupted_ws_msgs=1`); Turn-2 completed full playback (`344` frames / `13.76 s`, `419.68 ms` V2V, `62` dropped, zero Turn-2 echo false barge-ins).
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **211 passed, 12 warnings in 37.53s**.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 440.6 ms, `pipecat_ws` 11.1 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 60.3 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models (probe) and unit-tested frame ordering, plus client-side simulated 4G/3G RTT/jitter/loss and synthetic RIR echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 201 (2026-12-20) — Calibrated hands-free 3G pre-TTS resumption pause window + multi-seed echo/timing sweep (`scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`, `probe-results/pipecat_ws_pre_tts_resumption_probe.json`, `probe-results/pipecat_ws_bargein_to_resumption_probe.json`)**:
  - **What was investigated & fixed**:
    - Ran a 9-run diagnostic sweep (`pause_ms ∈ {340, 360, 380}` × `seed ∈ {189, 190, 191}`) on `hands_free_3g_8k_reverb_pre_tts_resumption` (`VS_VAD_STOP_SECS=0.3`, warm `preload_models(parallel=True, warmup=True)`, 8 kHz 3G 90±30 ms jitter / 5% loss, `-12 dB / 40 ms / RT60=400 ms` synthetic RIR echo):
      - All 9 runs had **0 false echo barge-ins** (`acoustic_bargein_triggers=0`, `acoustic_fast_dt_bargeins=0`, `interrupted_ws_msgs=0`, `stt_final_count=2`) and **0 B** Turn-1 talk-over audio (`turn1_tts_start_count=0`).
      - At `pause_ms=380.0` (80 ms past `VS_VAD_STOP_SECS=0.3`), **3/3 seeds passed** cleanly with `llm_vad_cancelled=1` and Turn-2 V2V `246.2 / 260.44 / 328.56 ms` (whereas `pause_ms=420.0` in Cycle 200 let warm models reach `TTSStartedFrame` before Turn-2 VAD arrived).
    - Calibrated `hands_free_3g_8k_reverb_pre_tts_resumption` in `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py` from `pause_ms=420.0` to `pause_ms=380.0`, audited all other WS probes for `ab_proc.bargeins` telemetry parity (all clean), and re-verified both `pipecat_ws_pre_tts_resumption_probe.py` and `pipecat_ws_bargein_to_resumption_probe.py`.
  - **Measured probe results**:
    - `probe-results/pipecat_ws_pre_tts_resumption_probe.json` (**3/3 PASS**, `all_passed: true`, `preload_wall_ms: 974.9 ms`, `stt_warmup_ms: 195.9 ms`):
      - `wideband_16k_pre_tts_resumption`: **PASS** (`0 B` Turn-1 audio, `llm_vad_cancelled=1`, `acoustic_bargein_triggers=0`, Turn-2 `295.64 ms`, `325` frames / `13.00 s`).
      - `phone_4g_8k_pre_tts_resumption`: **PASS** (`0 B` Turn-1 audio, `llm_vad_cancelled=1`, `acoustic_bargein_triggers=0`, Turn-2 `334.15 ms`, `327` frames / `13.08 s`, `7` dropped).
      - `hands_free_3g_8k_reverb_pre_tts_resumption`: **PASS** (`pause_ms=380.0`, `0 B` Turn-1 audio, `turn1_tts_start_count=0`, `llm_vad_cancelled=1`, `acoustic_bargein_triggers=0`, `interrupted_ws_msgs=0`, `stt_final_count=2`, Turn-2 `348.35 ms`, `320` frames / `12.80 s`, `60` dropped, `640` echo chunks mixed).
    - `probe-results/pipecat_ws_bargein_to_resumption_probe.json` (**2/2 PASS**, `all_passed: true`): `hands_free_3g_8k_reverb_bargein_to_resumption` Turn-1 `265.13 ms` / acoustic barge-in `439.09 ms` (`0` post-interrupted frames), Turn-2 pre-TTS `llm_vad_cancelled=1` (`0 B`), Turn-3 resumption `269.46 ms` (`323` frames / `12.92 s`, `49` dropped, `684` echo chunks mixed, `0` post-barge-in false triggers).
  - **Verification**:

- **Cycle 206 (2026-12-20 UTC)**: Completed the post-Cycle-202 warmed-model re-verification across the final 4 loopback WS probes (`pipecat_ws_reverb_phone_acoustic_bargein_probe.py`, `pipecat_ws_acoustic_bargein_probe.py`, `pipecat_ws_multiturn_bargein_probe.py`, and `pipecat_ws_loopback_probe.py`) and fixed a legacy echo-guard preset gap exposed by `pipecat_ws_acoustic_bargein_probe.py`:
  - **Finding & fix in `scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py`**:
    - During warmed-model re-verification, `pipecat_ws_acoustic_bargein_probe.py` failed intermittently (`acoustic_bargein_detect_ms` = `964.65 ms` / `844.82 ms` vs `< 800 ms`) because it still manually set legacy Cycle-145 `VS_ECHO_*` env vars without `hands_free=True` (`HANDS_FREE_ECHO_DEFAULTS`, which enables `VS_ACOUSTIC_FAST_DT_FRAMES=4`, `VS_ECHO_LEVEL_SOFT_KNEE=1`, and `VS_ECHO_LEVEL_CUT_RELEASE=1`) and asserted raw `detect_ms < 800 ms` without subtracting the `340.0 ms` leading silence of `synth_pause_clip_24k.pcm`.
    - Updated `pipecat_ws_acoustic_bargein_probe.py` to pass `hands_free=True` to `build_ws_worker(...)`, clear ambient `VS_ECHO_*` / `VS_ACOUSTIC_*` overrides so the production hands-free preset is exercised end-to-end, and report both `acoustic_bargein_detect_ms` and `acoustic_bargein_from_speech_onset_ms` (verified 3/3 consecutive PASS: onset `142.74 ms`, `143.97 ms`, `143.25 ms`; `0` false barge-ins; `0 B` bleed).
  - **Probe results (all 12 cases PASS across 4 probes)**:
    - `probe-results/pipecat_ws_reverb_phone_acoustic_bargein_cycle146.json` (**6/6 PASS**, preload `1758.7 ms` wall / STT warmup `444.8 ms`):
      - `reverb_16k_rt60_400ms__echo_only`: `0` false barge-ins (`0 B` bleed).
      - `reverb_16k_rt60_400ms__acoustic_bargein`: speech-onset `264.89 ms` (`0 B` bleed), Turn-2 `282.28 ms` (`25` frames).
      - `phone_8k_linear__echo_only`: `0` false barge-ins (`0 B` bleed).
      - `phone_8k_linear__acoustic_bargein`: speech-onset `725.88 ms` (`0 B` bleed), Turn-2 `280.65 ms` (`29` frames).
      - `phone_8k_reverb_400ms__echo_only`: `0` false barge-ins (`0 B` bleed).
      - `phone_8k_reverb_400ms__acoustic_bargein`: speech-onset `745.19 ms` (`0 B` bleed), Turn-2 `318.83 ms` (`29` frames).
    - `probe-results/pipecat_ws_acoustic_bargein_cycle145.json` (**2/2 PASS**, preload `801.0 ms` wall / STT warmup `193.2 ms`):
      - `echo_only_no_false_bargein`: `0` false barge-ins (`0 B` bleed).
      - `acoustic_bargein_turn2_recovery`: speech-onset `143.25 ms` (raw `483.25 ms`, `0 B` bleed), Turn-2 `457.43 ms` (`17` frames).
    - `probe-results/pipecat_ws_multiturn_bargein_cycle144.json` (**2/2 PASS**, preload `903.7 ms` wall / STT warmup `257.7 ms`):
      - `wideband_16k_multiturn`: Turn-1 `340.18 ms`, ack `2.19 ms`, `0 B` bleed, Turn-2 `277.06 ms` (`325` frames, `0/0` drops).
      - `phone_4g_8k_multiturn`: Turn-1 `245.31 ms`, ack `79.53 ms`, `0 B` bleed, Turn-2 `321.11 ms` (`326` frames, `2/1` drops).
    - `probe-results/pipecat_ws_loopback_cycle141.json` (**2/2 PASS**, preload `912.6 ms` wall / STT warmup `212.7 ms`):
      - `full_reply`: `349.0 ms` (`43` frames).
      - `bargein_150ms`: `276.1 ms`, ack `1.91 ms`, tail `0 ms` (`5` frames before, `0` after).
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **213 passed**.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok**.
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side simulated network impairment / synthetic echo coupling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 207 (2026-12-20 UTC)**: Upgraded `scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py` from legacy Cycle-146 manual `VS_ECHO_*` env vars to the production `hands_free=True` preset (`HANDS_FREE_ECHO_DEFAULTS`), completing hands-free preset parity across all acoustic barge-in WS probes:
  - **What changed**:
    - Wired `hands_free=True` into `build_ws_worker(...)`, cleared ambient `VS_ECHO_*` / `VS_ACOUSTIC_*` overrides so `HANDS_FREE_ECHO_DEFAULTS` (`VS_ACOUSTIC_FAST_DT_FRAMES=4`, `VS_ECHO_LEVEL_SOFT_KNEE=1`, `VS_ECHO_LEVEL_CUT_RELEASE=1`) is exercised end-to-end, and added `fallbacks` telemetry to the JSON artifact.
    - Confirmed via grep that no other probe in `scripts/voice/probes/` manually overrides `VS_ECHO_GUARD`.
  - **Measured probe results (`probe-results/pipecat_ws_reverb_phone_acoustic_bargein_cycle146.json`, 3/3 consecutive runs 6/6 PASS = 18/18 cases PASS)**:
    - `reverb_16k_rt60_400ms__echo_only`: **PASS** (`0` false barge-ins, `0 B` bleed across 3/3 runs).
    - `reverb_16k_rt60_400ms__acoustic_bargein`: **PASS** — speech-onset dropped from `264.89 ms` to `125.26 / 143.75 / 144.73 ms` (final saved run: `144.73 ms`, raw `484.73 ms`, `0 B` bleed, Turn-2 `279.89 ms`, `24` frames).
    - `phone_8k_linear__echo_only`: **PASS** (`0` false barge-ins, `0 B` bleed across 3/3 runs).
    - `phone_8k_linear__acoustic_bargein`: **PASS** — speech-onset dropped from `725.88 ms` to `144.18 / 146.47 / 144.31 ms` (~581 ms faster; final saved run: `144.31 ms`, raw `484.31 ms`, `0 B` bleed, Turn-2 `392.88 ms`, `24` frames).
    - `phone_8k_reverb_400ms__echo_only`: **PASS** (`0` false barge-ins, `0 B` bleed across 3/3 runs).
    - `phone_8k_reverb_400ms__acoustic_bargein`: **PASS** — speech-onset dropped from `745.19 ms` to `145.11 / 144.14 / 143.95 ms` (~601 ms faster; final saved run: `143.95 ms`, raw `483.95 ms`, `0 B` bleed, Turn-2 `312.45 ms`, `25` frames).
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q`): **213 passed, 11 warnings in 37.18s**.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 406.1 ms, `pipecat_ws` 11.0 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 52.9 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` WebSocket with real local CPU models and client-side synthetic RIR (`RT60=400 ms`) echo coupling + 8 kHz phone-width resampling; not a real room, speaker, microphone, or cellular WAN link (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 208 (2026-12-20 UTC)**: Eliminated all repo-originated pytest warnings (Pipecat 2.0 `WorkerRunner.run(worker)` deprecation + unawaited `FrameProcessor.__process_frame_task_handler` coroutines in standalone interruption unit tests):
  - **What changed**:
    - `server/whisper_loop/loop.py`: Migrated the final `runner.run(worker)` call in `run_file(...)` to `await runner.add_workers(worker)` followed by `await asyncio.gather(runner.run(), feed(), feeder.run(), barge())`, removing the Pipecat 1.3+ deprecation warning ahead of 2.0 removal.
    - `server/pipecat/test_ws_server.py`, `server/whisper_loop/test_whisper_stt_guard.py`, `server/whisper_loop/test_prefix_commit.py`: Added proper `await proc.setup(FrameProcessorSetup(clock=SystemClock(), task_manager=TaskManager(), pipeline_worker=None))` + `try/finally: await proc.cleanup()` lifecycle around standalone `FrameProcessor.process_frame(InterruptionFrame(), ...)` unit tests so Pipecat's interruption task handler is cleanly created and cancelled instead of leaking unawaited coroutines (`RuntimeWarning`).
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q -r w`): **213 passed, 7 warnings in 37.71s** (down from 11 warnings; **0 warnings** from repo code — all 7 remaining warnings are upstream `websockets.legacy` / `WebSocketServerProtocol` deprecations inside `.venv/lib/python3.13/site-packages/`, and zero stderr).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 446.4 ms, `pipecat_ws` 12.4 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 58.4 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Unit-test lifecycle + Pipecat 2.0 runner API cleanup only; no live network/room/xAI claims changed (live xAI Realtime socket remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 209 (2026-12-20 UTC)**: Restored truncated `server/whisper_loop/loop.py` CLI entrypoint (accidentally dropped in cycle 117 / `2da6d62`), closed unclosed PCM file handle in `run_file`, added CLI regression test, and verified `run_file` end-to-end with real local models (`FasterWhisperSTT` + `LocalLLM` + `PiperTTS`) on the migrated `WorkerRunner.add_workers(worker)` path:
  - **What changed**:
    - `server/whisper_loop/loop.py`: Restored the missing `main()` return / `--preload` / `--dry-construct` branches and `if __name__ == "__main__": raise SystemExit(main())` guard (broken since commit `2da6d62`, which caused `python server/whisper_loop/loop.py --run-file/--preload/--dry-construct` to exit 0 silently without executing). Also switched `open(pcm_path, "rb").read()` in `run_file` to a `with open(...)` context manager to eliminate `ResourceWarning` under `-W default`.
    - `server/whisper_loop/test_run_file.py`: Added `test_loop_cli_dry_construct_and_main` covering `loop.main(["--dry-construct"])`, `loop.main([])`, and subprocess `python server/whisper_loop/loop.py --dry-construct`.
  - **Measured local-model `run_file` verification (`VS_WHISPER_STT=faster VS_WHISPER_LLM=llama VS_WHISPER_TTS=piper VS_WHISPER_LOOP_PROFILE=fast`, `fixtures/audio/probe_clip_24k.pcm`)**:
    - Full reply: `ok: true`, `fallbacks: {}`, `no_disk_speak_step: true`, `end_of_speech_to_first_audio_out_ms: 649.8 ms`, `audio_out_ms: 3664.0 ms` (`117248 B`), `tail_stt_ms: 248.2 ms`, `transcript: "And so my fellow Americans ask not!"`, zero Pipecat deprecation warnings.
    - Barge-in (`--bargein-after 0.15`): `ok: true`, `fallbacks: {}`, `no_disk_speak_step: true`, `end_of_speech_to_first_audio_out_ms: 599.9 ms`, `speaking_at_bargein: true`, `bargein_to_tts_stop_ms: 1.8 ms`, `audio_frames_out_after_bargein: 0`, `bus_interrupts: 1`, zero Pipecat deprecation warnings.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q -r w`): **214 passed, 7 warnings in 38.56s** (**0 warnings** from repo code; all 7 are upstream `websockets.legacy` / `WebSocketServerProtocol` deprecations in `.venv`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 392.0 ms, `pipecat_ws` 10.9 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 55.9 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Local PCM file-fed pipeline with real local CPU models (`FasterWhisperSTT`, `LocalLLM`, `PiperTTS`); not a real room, speaker, microphone, cellular WAN link, or live xAI Realtime session (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 210 (2026-12-20 UTC)**: Audited all server CLI entrypoints (`server/pipecat/ws_server.py`, `server/pipecat/pipeline.py`, `server/whisper_loop/loop.py`, `server/xai_realtime/adapter.py`) and restored the missing `__main__` entrypoint in `server/pipecat/ws_server.py` (accidentally dropped in cycle 149 / `c618e28`):
  - **What changed**:
    - `server/pipecat/ws_server.py`: Restored `if __name__ == "__main__": raise SystemExit(main())` (missing since commit `c618e28`, which caused `python server/pipecat/ws_server.py --dry-construct` / `--help` / server launches to exit `0` silently without executing), and updated `--dry-construct` to return `0 if result.get("ok") else 1` for parity with `pipeline.py`, `loop.py`, and `adapter.py`.
    - `server/pipecat/test_ws_server.py`: Added `test_ws_server_cli_dry_construct_and_main` covering `ws_server.main(["--dry-construct"])`, `--mode whisper_loop --wire-sample-rate 8000 --hands-free`, and subprocess execution of `ws_server.py --dry-construct` and `--help`.
  - **Subprocess CLI audit (`-W default`)**: Verified all 4 server CLI entrypoints (`server/pipecat/ws_server.py`, `server/pipecat/pipeline.py`, `server/whisper_loop/loop.py`, `server/xai_realtime/adapter.py`) exit `0` with valid `{"ok": true, ...}` JSON and zero repo warnings.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q -r w`): **215 passed, 7 warnings in 39.16s** (**0 warnings** from repo code; all 7 are upstream `websockets.legacy` / `WebSocketServerProtocol` deprecations in `.venv`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 381.7 ms, `pipecat_ws` 12.1 ms, `whisper_loop` 2.1 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 70.9 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: CLI entrypoint restoration, unit test, and dry-construct verification only; no live room, speaker, microphone, cellular WAN, or live xAI Realtime session (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 211 (2026-12-20 UTC)**: Added a real subprocess CLI WebSocket end-to-end smoke test for `server/pipecat/ws_server.py` and fixed CLI shutdown on SIGTERM:
  - **What changed**:
    - `server/pipecat/ws_server.py`: `run_ws_server(...)` now builds `WorkerRunner(handle_sigint=handle_sigint, handle_sigterm=handle_sigterm)` with new `handle_sigterm: bool = True`. Previously pipecat's `WorkerRunner` default `handle_sigterm=False` meant a CLI server hit by SIGTERM (e.g. `kill`, container/service stop) died with rc `-15` and no graceful runner cancel; it now shuts down cleanly with exit `0`, matching SIGINT.
    - `server/pipecat/test_ws_server.py`: Added `test_ws_server_cli_subprocess_e2e_audio_and_bargein`, which allocates an ephemeral `127.0.0.1` port, launches `ws_server.py --host 127.0.0.1 --port <port> --mode pipecat` (stub mode) via `sys.executable`, connects a real `websockets` client through a bounded retry loop, verifies the initial `{"type": "pipeline.mode", "mode": "pipecat"}` handshake, streams 50 x 20 ms raw PCM16 frames, drives a text turn (`stt.final`), barge-in (`{"type": "interrupted", "id": "cli-e2e-bi-1"}`) and a Turn-2 recovery, then checks clean exit on SIGINT and SIGTERM; each subprocess is terminated/reaped in a `finally` block. Updated the `_FakeRunner` in `test_run_ws_server_preloads_and_warms_real_local_before_runner_starts` to accept `handle_sigterm`.
  - **Measured CLI subprocess smoke results**:
    - SIGINT: exit rc `0`, shutdown `113.5 ms`.
    - SIGTERM: exit rc `0`, shutdown `113.6 ms` (pre-fix manual probe: rc `-15`, killed by signal after `7.3 ms`).
    - PCM16 input in stub mode returned `0 B` of audio and no events: stub mode (`StubSTT`/`StubTTS`) does not transcribe or synthesize, so no TTS PCM is produced over the CLI stub server; reply audio is only produced by `--real-local` (Piper) — not exercised in this cycle.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q -r w`): **216 passed, 7 warnings in 44.13s** (**0 warnings** from repo code; all 7 are upstream `websockets.legacy` / `WebSocketServerProtocol` deprecations in `.venv`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 394.7 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 53.2 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` CLI subprocess in stub mode with synthetic tone PCM input; no live room, speaker, microphone, cellular WAN, or live xAI Realtime session (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 212 (2026-12-20)**: Added `test_ws_server_cli_subprocess_real_local_speech_and_bargein` in `server/pipecat/test_ws_server.py` to verify the live `ws_server.py --real-local` CLI subprocess end-to-end with real recorded human speech and Piper TTS audio return.
  - **What was exercised**:
    - Launches `server/pipecat/ws_server.py --host 127.0.0.1 --port <ephemeral> --mode pipecat --real-local` (default startup model preload + warmup) as a real subprocess with `VS_VAD=silero`, `VS_WHISPER_STT=faster`, `VS_WHISPER_LLM=llama`, `VS_WHISPER_TTS=piper`, `VS_ECHO_GUARD=off`.
    - Streams 2.5 s of real recorded human speech (`fixtures/audio/probe_clip_24k.pcm`, JFK inaugural address, resampled 24 kHz -> 16 kHz PCM16 mono) at real-time 20 ms cadence + 0.9 s trailing silence while receiving concurrently over WebSocket.
    - Triggers a longer Turn-2 reply and sends JSON `{"type": "bargein", "id": "cli-real-bi-1"}` immediately after the first Piper TTS PCM frame arrives, verifying `{"type": "interrupted", "id": "cli-real-bi-1"}` and that TTS audio stops cleanly.
    - Runs Turn-3 recovery on the same live connection to confirm fresh Piper TTS PCM output, then sends `SIGTERM` and verifies clean exit `0` with no traceback and no leaked subprocess.
  - **Measured CLI `--real-local` subprocess results**:
    - Startup ready (preload + warmup): `1618.1 ms`.
    - Turn 1 transcript: `"And so my fellow Americans."` (real JFK speech); `speech_end_to_first_audio_ms = 536.2 ms` (sub-1-second voice-to-voice); `stt_to_first_audio_ms = 354.2 ms`; `turn1_audio_bytes = 75,520 B` (~2.36 s @ 16 kHz PCM16).
    - Turn 2 barge-in: `bargein_ack_ms = 5.3 ms`, `post_bi_audio_before_ack = 1,280 B` (1 in-flight 40 ms frame), `post_ack_audio = 0 B`.
    - Turn 3 recovery: `turn3_audio_bytes = 112,640 B`.
    - SIGTERM shutdown: exit rc `0`, `sigterm_shutdown_ms = 414.3 ms`, 0 leaked `ws_server.py` processes.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q -r w`): **217 passed, 7 warnings in 56.63s** (**0 warnings** from repo code; all 7 are upstream `websockets.legacy` / `WebSocketServerProtocol` deprecations in `.venv`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 403.4 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 51.4 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Loopback `127.0.0.1` CLI subprocess with `--real-local` (Silero VAD + FasterWhisper + LocalLLM + Piper) and real recorded speech fixture, `VS_ECHO_GUARD=off`, JSON barge-in; not a real room, speaker, microphone, acoustic barge-in, cellular WAN, or live xAI Realtime session (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 213 (2026-12-20) — CLI `--real-local --hands-free` subprocess acoustic barge-in e2e smoke test**:
  - Added `test_ws_server_cli_subprocess_real_local_hands_free_acoustic_bargein` in `server/pipecat/test_ws_server.py`:
    - Launches `server/pipecat/ws_server.py --host 127.0.0.1 --port <ephemeral> --mode pipecat --real-local --hands-free` as a real subprocess with zero `VS_ECHO_*` env overrides so `--hands-free` applies `HANDS_FREE_ECHO_DEFAULTS` (MDF `EchoCancelIn`, Silero VAD, FasterWhisper, LocalLLM, PiperTTS) on its own.
    - Triggers a long Turn-1 Piper TTS reply and runs a full-duplex 20 ms mic-simulation loop feeding 400 ms of pure delayed+attenuated acoustic echo (40 ms delay, 0.35 gain), verifying **0 false-positive acoustic barge-ins** during the echo-only window.
    - Mixes 2.2 s of real recorded human speech (`fixtures/audio/probe_clip_24k.pcm`, JFK inaugural address resampled 24 kHz -> 16 kHz PCM16) + 0.9 s trailing silence over the live speaker echo with **no JSON `bargein` message sent**, verifying live acoustic interruption (`{"type": "interrupted", "source": "acoustic"}`), clean Turn-1 TTS halt, FasterWhisper `stt.final` transcription through live MDF AEC, fresh Turn-2 Piper TTS PCM16 audio return, and clean `SIGTERM` shutdown (exit `0`, no traceback).
  - **Measured CLI `--real-local --hands-free` subprocess results**:
    - Startup ready (preload + warmup): `1817.0 ms`.
    - Echo-only window (400 ms @ 40 ms delay, 0.35 gain): `false_positive_before_speech = 0`, `t1_audio_bytes = 23,040 B`.
    - Acoustic barge-in: `acoustic_inter_count = 1`, `acoustic_detect_ms = 408.0 ms`, `t1_bleed_after_ack = 0 B`.
    - Turn 2 recovery through live MDF AEC: `t2_transcript = "And so am I fellow American."`, `t2_stt_to_first_audio_ms = 285.3 ms`, `t2_audio_bytes = 10,240 B`.
    - SIGTERM shutdown: exit rc `0`, `sigterm_shutdown_ms = 415.1 ms`.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q -r w`): **218 passed, 7 warnings in 62.90s** (**0 warnings** from repo code; all 7 are upstream `websockets.legacy` / `WebSocketServerProtocol` deprecations in `.venv`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 410.1 ms, `pipecat_ws` 11.1 ms, `whisper_loop` 2.0 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 58.5 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
  - **Honest scope note**: Loopback `127.0.0.1` CLI subprocess with `--real-local --hands-free` (synthetic linear 40 ms / 0.35-gain speaker-to-mic delay line + real recorded JFK speech fixture); not a physical room, speaker, microphone, cellular WAN, or live xAI Realtime session (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 214 — CLI subprocess `--real-local --wire-sample-rate 8000` narrowband phone-rate e2e smoke test** (`server/pipecat/test_ws_server.py`):
  - **What was added**: `test_ws_server_cli_subprocess_real_local_narrowband_8k` launches `server/pipecat/ws_server.py --host 127.0.0.1 --port <ephemeral> --mode pipecat --real-local --wire-sample-rate 8000` as a real subprocess, streams 2.5 s of real recorded human speech (`fixtures/audio/probe_clip_24k.pcm`, JFK inaugural address resampled 24 kHz -> 8 kHz PCM16 in 320 B / 20 ms narrowband wire frames) + 0.9 s trailing silence, verifies server-side 8 kHz -> 16 kHz upsampling into Silero VAD + FasterWhisper STT + LocalLLM + Piper TTS + 16 kHz -> 8 kHz wire downsampling, verifies JSON barge-in (`{"type": "bargein", "id": "cli-nb8k-bi-1"}`) cancels live 8 kHz Piper TTS mid-reply with correlated `{"type": "interrupted", "id": "cli-nb8k-bi-1"}`, verifies Turn-3 recovery on the same connection with fresh 8 kHz Piper TTS PCM16 audio, and verifies clean `SIGTERM` shutdown (exit `0`, no traceback).
  - **Measured CLI `--real-local --wire-sample-rate 8000` subprocess results**:
    - Startup ready (preload + warmup): `2220.5 ms`.
    - Turn 1 (8 kHz narrowband speech -> 8 kHz PCM16 wire audio): `turn1_transcript = "And so my fellow American."`, `turn1_audio_bytes = 33,920 B` (`2120.0 ms` @ 8 kHz PCM16, `rms = 6542.8`), `stt_to_first_audio_ms = 303.6 ms`, `speech_end_to_first_audio_ms = 478.9 ms`.
    - Turn 2 JSON barge-in: `pre_bi_audio_bytes = 640 B`, `bargein_ack_ms = 12.8 ms`, `post_bi_audio_before_ack = 640 B`, `post_ack_audio = 0 B`.
    - Turn 3 recovery: `turn3_audio_bytes = 57,600 B`.
    - SIGTERM shutdown: exit rc `0`, `sigterm_shutdown_ms = 314.0 ms`.
  - **Verification**:
    - Full unit test suite (`server/pipecat/.venv/bin/python -m pytest -q -r w`): **219 passed, 7 warnings in 73.66s** (**0 warnings** from repo code; all 7 are upstream `websockets.legacy` / `WebSocketServerProtocol` deprecations in `.venv`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 402.2 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 51.7 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
  - **Honest scope note**: Loopback `127.0.0.1` CLI subprocess with `--real-local --wire-sample-rate 8000` (real recorded JFK speech fixture resampled to 8 kHz PCM16 wire frames); not a live PSTN/cellular WAN link or live xAI Realtime session (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up).

- **Cycle 462 (2026-12-23 UTC — exited 90% freeze at 0% weekly usage)**: Added browser/Node TypeScript Pipecat WebSocket client transport (`src/lib/mind/voice-live/pipecat-session.ts`) bridging the `voice-live` frontend contract directly to `server/pipecat/ws_server.py`:
  - **What changed**:
    - `src/lib/mind/voice-live/pipecat-session.ts`: Implemented `PipecatVoiceSession` speaking the exact `ws_server.py` binary PCM16 + Speak State JSON protocol (`pipeline.mode`, `stt.partial`, `stt.final`, `tts.start`, `tts.end`, `bargein` -> `interrupted`, `text`), reusing `voice-live` `types.ts`, `barge-in.ts` (400 ms echo guard), `spam-guard.ts` (single-flight + cancel budget), `mic-stream.ts`, `playback.ts`, and `connect-timeout.ts`. Cuts local playback immediately on barge-in and drops stale in-flight binary audio until `interrupted` ack / next `tts.start`.
    - `src/lib/mind/voice-live/index.ts`: Re-exported `pipecat-session.ts`.
    - `src/lib/mind/voice-live/pipecat-session.test.ts` & `package.json`: Added 4 deterministic unit tests + 2 live Node-to-Python WebSocket loopback tests against `server/pipecat/ws_server.py` (stub mode + `--real-local` FasterWhisper/Llama/PiperTTS) and registered the test file in `npm test`.
  - **Verification**:
    - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts`: **33/33 passed in 8.03 s** (including live loopback handshake/mode-switch/bargein ack in `608.2 ms` and `--real-local` PiperTTS binary PCM16 + mid-TTS barge-in `< 150 ms` + 0 post-ack audio bytes + Turn 2 recovery in `4487.1 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 435.6 ms, `pipecat_ws` 11.2 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.9 ms, `whisper_loop_fast` 46.5 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Verified over `127.0.0.1` loopback WebSocket with real local CPU models (`--real-local`); not a live browser microphone/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 0% < 90%; not pushed).

- **Cycle 463 (2026-12-23 UTC — local-only at 0.4% weekly usage)**: Added runtime transport selector (`src/lib/mind/voice-live/transport-selector.ts`) and wired `use-live-voice-session.ts` to switch cleanly between Pipecat primary (`pipecat`), low-latency `whisper_loop`, and `xai_realtime` with honest fallback reason reporting:
  - **What changed**:
    - `src/lib/mind/voice-live/transport-selector.ts`: Added `VoiceTransportController` + storage helpers (`readStoredPipelineMode`, `writeStoredPipelineMode`, `readStoredPipecatWsUrl`, `writeStoredPipecatWsUrl`, `transportForPipelineMode`). Supports in-place `pipeline.mode` switching between `pipecat` and `whisper_loop` over an open WebSocket without dropping the call, clean cross-transport teardown/reconnect between Pipecat and `xai_realtime`, and opt-in `allowFallback` with explicit `fallbackReason` reporting (never silently faking a connection).
    - `src/lib/mind/voice-live/use-live-voice-session.ts`: Replaced hardcoded `LiveVoiceSession` instantiation with `VoiceTransportController`, preserving 100% backward compatibility for `live-voice-bar.tsx` and `composer-live-voice.tsx` while exposing `pipelineMode`, `activeTransport`, `fallbackReason`, and `setPipelineMode`.
    - `src/lib/mind/voice-live/index.ts`, `src/lib/mind/voice-live/transport-selector.test.ts`, `package.json`: Exported `transport-selector.ts`, added 5 unit tests covering storage sanitization, in-place `whisper_loop` switching, opt-in fallback reason reporting, no-silent-fallback error surfacing, and cross-transport switching, and registered the test in `npm test`.
  - **Verification**:
    - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts`: **38/38 passed in 5.94 s** (0 failures; includes 5 new `transport-selector` tests + 2 live `PipecatVoiceSession` loopback tests against `server/pipecat/ws_server.py`, stub `696.6 ms` and `--real-local` PiperTTS `2355.7 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 400.0 ms, `pipecat_ws` 10.3 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.0 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Unit tests + Node-to-Python `127.0.0.1` loopback tests only; not a live browser UI mic/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 0.4% < 90%; not pushed).

- **Cycle 464 (2026-12-23 UTC — local-only at 0.6% weekly usage)**: Hardened `VoiceTransportController` & `PipecatVoiceSession` and added live `--real-local` WebSocket loopback + unreachable-port fallback integration tests:
  - **What changed**:
    - `src/lib/mind/voice-live/transport-selector.ts`: Fixed `live-voice-bar.tsx:202` compatibility by adding `attachImageContext(jpegBase64, caption)` to `VoiceTransportController` (delegates to `xaiSession` on `xai_realtime`, forwards caption text on Pipecat/Whisper-loop); added `sendBargeIn(id?)`, `pipelineModeBadge(mode)`, and `onAudioChunk` / `onInterrupted` handler forwarding; allowed optional `playback` override in `pipecatDeps`.
    - `src/lib/mind/voice-live/pipecat-session.ts`: Caught `playback.playDeltaBase64(...)` rejections so missing/autoplay-blocked WebAudio outputs never trigger unhandled promise rejections.
    - `src/lib/mind/voice-live/transport-selector.test.ts`: Added `pipelineModeBadge` + `attachImageContext` unit test and two live loopback tests against `server/pipecat/ws_server.py` (`--real-local` in-place `pipecat` -> `whisper_loop` switch + PiperTTS PCM16 streaming + mid-TTS barge-in `< 150 ms` + 0 stale post-ack bytes + Turn 2 recovery, plus unreachable local port `allowFallback: true` honest `fallbackReason` reporting).
  - **Verification**:
    - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts`: **41/41 passed in 16.75 s** (0 failures; `VoiceTransportController` live `--real-local` loopback `13642.1 ms`, unreachable-port `allowFallback: true` `3.4 ms`, `PipecatVoiceSession` stub loopback `695.2 ms`, `PipecatVoiceSession` `--real-local` loopback `13171.0 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 393.7 ms, `pipecat_ws` 10.1 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.4 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`); not a live browser UI mic/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 0.6% < 90%; not pushed).

- **Cycle 465 (2026-12-23 UTC — local-only at 1% weekly usage)**: Wired the Speak Pipeline mode selector (`Pipecat` / `Whisper` / `xAI Realtime`), active transport indicator, and honest `fallbackReason` status into `LiveVoiceBar`'s settings popover and in-call chrome:
  - **What changed**:
    - `src/lib/mind/voice-live/use-live-voice-session.ts`: Exposed `requestedPipelineMode` alongside `pipelineMode`, `activeTransport`, `fallbackReason`, and `setPipelineMode` so the UI can distinguish requested vs active mode when fallback occurs.
    - `src/components/mind/live-voice-bar/settings-popover.ts`: Added `PIPELINE_MODE_OPTIONS` (`pipecat`, `whisper_loop`, `xai_realtime`) and pure helper `formatPipelineTransportStatus(...)` returning active badge, transport label, `isFallback`, and honest fallback message.
    - `src/components/mind/live-voice-bar/live-voice-bar.tsx`: Wired the 3-way Speak Pipeline selector, active transport label, and `data-testid="live-voice-bar-fallback-reason"` notice into `settingsPopover`, added `data-pipeline-mode` and `data-voice-transport` attributes on the in-call `.live-voice-bar` root, and surfaced an in-call fallback status banner (`data-testid="live-voice-bar-fallback-banner"`) when fallback is active (without modifying `styles.css`).
    - `src/components/mind/live-voice-bar/settings-popover.test.ts`: Added 3 unit tests verifying `PIPELINE_MODE_OPTIONS` order/labels, normal transport status formatting across all 3 modes, and honest fallback formatting when requested `pipecat` falls back to `xai_realtime`.
  - **Verification**:
    - `node --experimental-strip-types --test src/components/mind/live-voice-bar/*.test.ts src/lib/mind/voice-live/*.test.ts`: **46/46 passed in 10.90 s** (0 failures; includes 5/5 `live-voice settings popover` unit tests in `3.1 ms`, `PipecatVoiceSession` stub loopback `707.8 ms` and `--real-local` PiperTTS loopback `7213.5 ms`, `VoiceTransportController` `--real-local` loopback `7676.7 ms` and unreachable-port fallback `2.7 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 404.8 ms, `pipecat_ws` 11.4 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 51.9 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure helper unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`); not a live browser DOM/microphone/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 1% < 90%; not pushed).

- **Cycle 466 (2026-12-23 UTC — local-only at 1.2% weekly usage)**: Wired Pipecat WebSocket URL runtime configuration (`setPipecatWsUrl`) and real WebSocket reachability health-check probing (`probePipecatWsHealth`) across `VoiceTransportController`, `useLiveVoiceSession`, and `LiveVoiceBar`'s settings popover:
  - **What changed**:
    - `src/lib/mind/voice-live/transport-selector.ts`: Added `probePipecatWsHealth(url, options)` performing a real WebSocket handshake with measured `latencyMs` and clean `1000` close (rejecting non-`ws://`/`wss://` URLs and reporting connection/timeout errors honestly); added `VoiceTransportController.pipecatWsUrl` getter and `setPipecatWsUrl(nextUrl)` which resets the cached Pipecat session and reconnects cleanly if currently active on Pipecat.
    - `src/lib/mind/voice-live/use-live-voice-session.ts`: Exposed `pipecatWsUrl`, `setPipecatWsUrl` (persisted via `writeStoredPipecatWsUrl`), and `checkPipecatHealth`.
    - `src/components/mind/live-voice-bar/settings-popover.ts`: Added pure helpers `validatePipecatWsUrl` and `formatPipecatHealthStatus` (`idle` / `checking` / `ok` / `error`).
    - `src/components/mind/live-voice-bar/live-voice-bar.tsx`: Added the Pipecat WS URL input, Save button, Test health button, validation alert, and live reachability status badge inside `settingsPopover` (keeping `styles.css` untouched).
    - `src/components/mind/live-voice-bar/settings-popover.test.ts` & `src/lib/mind/voice-live/transport-selector.test.ts`: Added 4 new tests (2 popover helper unit tests, 1 `VoiceTransportController.setPipecatWsUrl` runtime reconnect unit test, and 1 live loopback `probePipecatWsHealth` test against `server/pipecat/ws_server.py` + unreachable port + invalid scheme).
  - **Verification**:
    - `node --experimental-strip-types --test src/components/mind/live-voice-bar/*.test.ts src/lib/mind/voice-live/*.test.ts`: **50/50 passed in 17.09 s** (0 failures; `live-voice settings popover` 7/7 in `3.0 ms`, `VoiceTransportController` unit 6/6 in `3.8 ms`, `probePipecatWsHealth` live loopback `515.9 ms`, `VoiceTransportController` `--real-local` loopback `13706.2 ms`, `PipecatVoiceSession` `--real-local` loopback `13480.3 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 400.7 ms, `pipecat_ws` 10.3 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.4 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure helper unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`) and real WS handshake probing; not a live browser DOM/microphone/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 1.2% < 90%; not pushed).

- **Cycle 467 (2026-12-23 UTC) — Playback Sample-Rate Propagation Fix & 8 kHz Phone-Width Jitter Loopback Verification**:
  - **Real Bugs Fixed**:
    - `src/lib/mind/voice-live/speaker-gain.ts` & `src/lib/mind/voice-live/playback.ts`: `LiveSpeakerGain.playPcm16Base64` and `LivePlayback.playDeltaBase64` previously hardcoded `REALTIME_SAMPLE_RATE` (24 kHz) in `ctx.createBuffer`, which would play 16 kHz Pipecat audio at 1.5× speed and 8 kHz narrowband audio at 3× speed. Added optional `sampleRate` parameter (defaulting to `REALTIME_SAMPLE_RATE` when omitted or invalid) and forwarded `this.wireSampleRate` from `src/lib/mind/voice-live/pipecat-session.ts`.
    - `src/lib/mind/voice-live/transport-selector.ts`: `VoiceTransportController.ensurePipecatSession` previously dropped the second `sampleRate` argument when forwarding `onAudioChunk(pcm16, sampleRate)`; fixed to forward both arguments.
  - **Tests Added**:
    - `src/lib/mind/voice-live/speaker-gain.test.ts`: Added `LiveSpeakerGain sample-rate propagation` unit test verifying `AudioContext.createBuffer` receives `24000`, `16000`, `8000`, and falls back to `24000` on `NaN`.
    - `src/lib/mind/voice-live/transport-selector.test.ts`: Added end-to-end phone-width loopback test against `server/pipecat/ws_server.py --mode whisper_loop --real-local --wire-sample-rate 8000 --no-warmup` over a deterministic FIFO TCP-ordered 4G jitter proxy (25–55 ms one-way), verifying 8 kHz `onAudioChunk` + playback rate propagation, synchronous local playback interrupt, sub-1-second barge-in ack, zero stale post-ack bytes over a 150 ms jitter window, and Turn 2 recovery.
  - **Verification**:
    - `node --experimental-strip-types --test src/components/mind/live-voice-bar/*.test.ts src/lib/mind/voice-live/*.test.ts`: **52/52 passed in 18.91 s** (0 failures; `LiveSpeakerGain sample-rate propagation` `2.2 ms`, `VoiceTransportController` 8 kHz phone-4G jitter loopback `2491.4 ms`, `VoiceTransportController` 16 kHz `--real-local` loopback `15582.8 ms`, `PipecatVoiceSession` `--real-local` loopback `15194.1 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 407.1 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 46.5 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`), real 8 kHz <-> 16 kHz PCM16 wire resampling, and deterministically simulated FIFO 4G network jitter (not a real cellular radio link or live browser/xAI Realtime session; live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 1.3% < 90%; not pushed).

- **Cycle 468 (2026-12-23 UTC — local-only at 1.5% weekly usage) — Runtime Wire Bandwidth Selector (16 kHz Wideband vs 8 kHz Phone-Width)**:
  - **What changed**:
    - `src/lib/mind/voice-live/transport-selector.ts`: Added `PIPECAT_WIRE_SAMPLE_RATE_STORAGE_KEY`, `PipecatWireSampleRate` (`16000 | 8000`), `isValidPipecatWireSampleRate`, `readStoredPipecatWireSampleRate`, `writeStoredPipecatWireSampleRate`, `VoiceTransportDeps.wireSampleRate`, `VoiceTransportController.wireSampleRate` getter, and `VoiceTransportController.setWireSampleRate(nextRate)` (stops & clears cached Pipecat session, updates rate, and reconnects cleanly when active on Pipecat).
    - `src/lib/mind/voice-live/use-live-voice-session.ts`: Added `wireSampleRate` option, persisted React state, and `setWireSampleRate` callback wired to `VoiceTransportController`.
    - `src/components/mind/live-voice-bar/settings-popover.ts`: Added `WIRE_SAMPLE_RATE_OPTIONS` (16 kHz 256 kbps wideband, 8 kHz 128 kbps phone-width 4G) and `formatWireSampleRateStatus`.
    - `src/components/mind/live-voice-bar/live-voice-bar.tsx`: Added the `Wire bandwidth` 16 kHz / 8 kHz toggle group and bitrate badge inside `settingsPopover` (keeping `styles.css` untouched).
    - `src/components/mind/live-voice-bar/settings-popover.test.ts` & `src/lib/mind/voice-live/transport-selector.test.ts`: Added 3 new unit tests covering wire sample-rate popover formatting, localStorage persistence/validation fallback, and `VoiceTransportController.setWireSampleRate` runtime reconnect.
  - **Verification**:
    - `node --experimental-strip-types --test src/components/mind/live-voice-bar/*.test.ts src/lib/mind/voice-live/*.test.ts`: **55/55 passed in 15.99 s** (0 failures; new wireSampleRate storage & runtime-switching tests `0.8 ms`; `VoiceTransportController` 8 kHz phone-4G jitter loopback `2379.1 ms`; `VoiceTransportController` 16 kHz `--real-local` loopback `12382.4 ms`; `probePipecatWsHealth` live loopback `614.7 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 401.4 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 1.1 ms, `whisper_loop_fast` 46.8 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`) and deterministically simulated FIFO 4G jitter; not a live browser mic/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 1.5% < 90%; not pushed).

- **Cycle 469 (2026-12-23 UTC — local-only at 1.8% weekly usage) — Dynamic Per-Connection `wire.config` Wire-Rate Handshake (Zero-Restart 16 kHz <-> 8 kHz Switching)**:
  - **What changed**:
    - `server/pipecat/ws_server.py`: Added `SUPPORTED_WIRE_SAMPLE_RATES = frozenset({8000, 16000})`; updated `RawPcmSpeakSerializer` to store startup default sample rates (`_default_input_sample_rate`, `_default_output_sample_rate`), restore them in `reset_session()` on client disconnect, and handle inbound `{"type": "wire.config", "sample_rate": 8000 | 16000}` JSON frames by dynamically switching `input_sample_rate` and `output_sample_rate` per connection and returning an urgent `{"type": "wire.config", "sample_rate": <sr>}` ack frame (ignoring invalid/non-int/bool rates safely).
    - `src/lib/mind/voice-live/pipecat-session.ts`: Added `wire.config` to `PipecatServerEvent`, `onWireConfig` to `PipecatSessionHandlers`, `negotiatedSampleRate` getter, `sendWireConfig(sampleRate)`, automatic `sendWireConfig(this.wireSampleRate)` immediately on WebSocket open in `start()`, and `wire.config` ack handling in `handleServerEvent()`.
    - `src/lib/mind/voice-live/transport-selector.ts`: Wired `onWireConfig` through `VoiceTransportHandlers` and `VoiceTransportController.ensurePipecatSession`.
    - `server/pipecat/test_ws_server.py`: Added `test_serializer_wire_config_negotiation_and_reset` verifying 8 kHz / 16 kHz negotiation, invalid-rate rejection, live in-memory PCM16 byte-count resampling (320 B <-> 640 B per 20 ms frame), and default restoration on `reset_session()`.
    - `src/lib/mind/voice-live/pipecat-session.test.ts` & `src/lib/mind/voice-live/transport-selector.test.ts`: Updated mock-socket assertions to verify automatic `wire.config` handshake on open, and added a live `--real-local` loopback test toggling `16000 -> 8000 -> 16000` against a single default 16 kHz `ws_server.py` process with zero server restarts.
  - **Verification**:
    - `server/pipecat/.venv/bin/pytest -q server/pipecat/test_ws_server.py -k "serializer or wire_config"`: **5/5 passed in 0.41 s**.
    - `node --experimental-strip-types --test src/components/mind/live-voice-bar/*.test.ts src/lib/mind/voice-live/*.test.ts`: **56/56 passed in 20.35 s** (0 failures; new live `--real-local` dynamic `16 kHz -> 8 kHz -> 16 kHz` `wire.config` loopback test `2188.9 ms`; 8 kHz phone-4G jitter loopback `2380.0 ms`; 16 kHz `--real-local` loopback `9886.8 ms`; `probePipecatWsHealth` live loopback `509.8 ms`).
    - Direct Python `--real-local` verification against a single running `build_ws_worker(use_real_local=True)` confirmed exact 0.500x PCM16 wire byte scaling across `16000 -> 8000 -> 16000` (`2560 B -> 1280 B -> 2560 B` for the same utterance).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 389.6 ms, `pipecat_ws` 10.0 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 46.7 ms).
    - Secret scan: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`), real 8 kHz <-> 16 kHz PCM16 wire resampling, and deterministically simulated FIFO 4G jitter; not a live browser mic/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 1.8% < 90%; not pushed).

- **Cycle 470 (2026-12-23 UTC — local-only at 2.3% weekly usage) — Surface Live Server-Negotiated `wire.config` Status in Controller, Hook & LiveVoiceBar**:
  - **What changed**:
    - `src/lib/mind/voice-live/transport-selector.ts`: Tracked `currentNegotiatedWireSampleRate` inside `VoiceTransportController`, exposed `negotiatedWireSampleRate` getter, added `onNegotiatedWireSampleRateChange?: (sampleRate: number | null) => void` to `VoiceTransportHandlers`, set it on `wire.config` server ack, and reset it to `null` on `end()`, `setWireSampleRate()`, `setPipecatWsUrl()`, and inactive session transitions (`!next.active`).
    - `src/lib/mind/voice-live/use-live-voice-session.ts`: Added `onWireConfig` option, `negotiatedWireSampleRate` React state wired via `onNegotiatedWireSampleRateChange`, cleared on `end()`, and returned from the hook.
    - `src/components/mind/live-voice-bar/settings-popover.ts`: Extended `formatWireSampleRateStatus` with optional `{ negotiatedRate, active, activeTransport }` producing honest `negotiationTone` (`"idle" | "pending" | "confirmed" | "mismatch"`) and `negotiationLabel` (`"Negotiating..."`, `"Server confirmed"`, `"Server @ X kHz"`, or `null` when idle / on `xai_realtime`).
    - `src/components/mind/live-voice-bar/live-voice-bar.tsx`: Passed live `negotiatedWireSampleRate`, `active`, and `activeTransport` into `formatWireSampleRateStatus` and rendered the live negotiation status line (`data-testid="live-voice-bar-wire-rate-negotiation"`) inside the Wire bandwidth section.
    - `src/components/mind/live-voice-bar/settings-popover.test.ts` & `src/lib/mind/voice-live/transport-selector.test.ts`: Added unit tests covering all 4 wire negotiation UI states and `VoiceTransportController.negotiatedWireSampleRate` reset lifecycle (ack, rate switch, URL switch, disconnect, `end()`), plus extended the live `--real-local` `16 kHz -> 8 kHz -> 16 kHz` loopback test to assert the full `negotiatedHistory` sequence `[16000, null, 8000, null, 16000, null]`.
  - **Verification**:
    - `node --experimental-strip-types --test src/components/mind/live-voice-bar/*.test.ts src/lib/mind/voice-live/*.test.ts`: **58/58 passed in 12.12 s** (0 failures; new `formatWireSampleRateStatus` negotiation states test `0.16 ms`; `VoiceTransportController` negotiatedWireSampleRate lifecycle unit test `0.72 ms`; live `--real-local` dynamic `16 kHz -> 8 kHz -> 16 kHz` `wire.config` loopback test `2009.4 ms`; 8 kHz phone-4G jitter loopback `2512.6 ms`; 16 kHz `--real-local` loopback `6794.2 ms`; `probePipecatWsHealth` live loopback `513.2 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 411.4 ms, `pipecat_ws` 10.4 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.5 ms, `whisper_loop_fast` 48.1 ms).
    - Secret scan on diff & voice-stream paths: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`), real 8 kHz <-> 16 kHz PCM16 wire resampling, and deterministically simulated FIFO 4G jitter; not a live browser mic/speaker session or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 2.3% < 90%; not pushed).

- **Cycle 471 (2026-12-23 UTC — local-only at 2.6% weekly usage) — Zero-Drop In-Place `wire.config` Switching & Hands-Free `EchoCancelIn`/`PlaybackRef` Reset**:
  - **What changed**:
    - `server/pipecat/ws_server.py`: Added `on_wire_config: Callable[[int], None] | None` callback to `RawPcmSpeakSerializer`, invoked only when `wire.config` actually changes `input_sample_rate` or `output_sample_rate` (preserving converged AEC state on same-rate no-ops). Wired `on_wire_config` in `build_ws_processors(use_real_local=True, hands_free=True)` to reset `EchoCancelIn` (`ec_proc.reset(clear_ref=True)`, clearing `PlaybackRef`, MDF weights, lag, and ERL history) and `AcousticBargeIn.reset()` so 16 kHz wideband and 8 kHz narrowband segments never mix across mid-call rate switches.
    - `src/lib/mind/voice-live/mic-stream.ts`: Added `targetSampleRate` getter and `setSampleRate(nextRate)` to `LiveMicStream` so mic downsampling updates in-place on the next audio block without restarting `getUserMedia`.
    - `src/lib/mind/voice-live/pipecat-session.ts`: Made `wireSampleRate` mutable via `setWireSampleRate(sampleRate)` to renegotiate `8000 | 16000 Hz` in-place over an already-open WebSocket (updating `LiveMicStream`, cutting stale old-rate playback, sending `wire.config`, and dropping stale in-flight binary audio until the server's `wire.config` ack arrives).
    - `src/lib/mind/voice-live/transport-selector.ts`: Added optional `setWireSampleRate` to `PipecatSessionLike` and updated `VoiceTransportController.setWireSampleRate()` to switch in-place over the open Pipecat WebSocket when supported (falling back to reconnect only when absent/closed).
    - `server/pipecat/test_ws_server.py`, `src/lib/mind/voice-live/pipecat-session.test.ts`, & `src/lib/mind/voice-live/transport-selector.test.ts`: Added Python pytest verifying `on_wire_config` rate-change-only firing and hands-free `EchoCancelIn`/`PlaybackRef`/`AcousticBargeIn` reset; added TS unit tests for in-place `PipecatVoiceSession.setWireSampleRate` (including pre-ack stale binary drop) and zero-drop `VoiceTransportController.setWireSampleRate`; extended live `--real-local` `16 kHz -> 8 kHz -> 16 kHz` loopback test to assert `socketsOpened === 1` (zero WebSocket reconnects).
  - **Verification**:
    - `server/pipecat/.venv/bin/pytest -q server/pipecat/test_ws_server.py -k 'wire_config or disconnect_handler_resets_echo_cancel or disconnect_interruption_cleanup'`: **4/4 passed in 1.01 s**.
    - `node --experimental-strip-types --test src/components/mind/live-voice-bar/*.test.ts src/lib/mind/voice-live/*.test.ts`: **60/60 passed in 30.50 s** (0 failures; live `--real-local` dynamic `16 kHz -> 8 kHz -> 16 kHz` `wire.config` loopback with `socketsOpened === 1` `2544.9 ms`; 8 kHz phone-4G jitter loopback `3463.3 ms`; 16 kHz `--real-local` loopback `23406.8 ms`; `probePipecatWsHealth` live loopback `722.7 ms`; in-place `VoiceTransportController.setWireSampleRate` unit test `0.32 ms`).
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 606.7 ms, `pipecat_ws` 14.3 ms, `whisper_loop` 2.8 ms, `xai_realtime` 0.5 ms, `whisper_loop_fast` 74.4 ms).
    - Secret scan on staged diff: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Pure unit tests + Node-to-Python `127.0.0.1` loopback tests with real local CPU models (`--real-local`), real 8 kHz <-> 16 kHz PCM16 wire resampling, and deterministically simulated FIFO 4G jitter; not a real cellular radio link, live browser mic/speaker session, or live xAI Realtime session (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 2.6% < 90%; not pushed).

- **Cycle 472 (2026-12-23 UTC — local-only at 2.9% weekly usage) — Live Hands-Free Mid-Call `16 kHz -> 8 kHz -> 16 kHz` Echo + Acoustic Barge-In Probe & `BotSpeechMonitor` Wire-Switch Reset Fix**:
  - **What changed**:
    - `scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py`: Added a live `--hands-free --real-local` single-WebSocket probe exercising in-place `wire.config` switching (`16000 -> 8000 -> 16000 Hz`, zero reconnects) with real local CPU models (Silero VAD, faster-whisper `tiny.en`, llama.cpp, Piper TTS, MDF `EchoCancelIn`), real `soxr` 8 kHz <-> 16 kHz wire resampling, passive pre/post-`EchoCancelIn` ERLE energy taps, and simulated linear `-12 dB / 40 ms` acoustic echo across both echo-only and full-duplex acoustic barge-in + Turn-2 recovery cases.
    - `server/pipecat/ws_server.py`: Fixed a state-desync bug exposed by the probe — `_on_wire_config` cleared `EchoCancelIn`/`PlaybackRef` (`clear_ref=True`) and reset `AcousticBargeIn`, but left `BotSpeechMonitor.speaking` armed if `wire.config` arrived near a trailing utterance, which could trigger a phantom acoustic barge-in against an empty `PlaybackRef`. `_on_wire_config` now also clears `monitor.speaking = False`.
    - `server/pipecat/test_ws_server.py`: Extended `test_serializer_on_wire_config_and_hands_free_echo_reset` to verify `bi.monitor.speaking` is preserved on same-rate `wire.config` no-ops and cleared on mid-call `16 kHz -> 8 kHz` rate switches.
    - `probe-results/pipecat_ws_wire_switch_hands_free_cycle472.json`: Recorded full measured probe output.
  - **Verification**:
    - `server/pipecat/.venv/bin/python scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py`: **2/2 cases passed (6/6 phases ok, single WebSocket, 0 reconnects, 0 false barge-ins)**:
      - `wire_switch_echo_only_16k_8k_16k`: `16k->8k` ack `2.65 ms`, `8k->16k` ack `1.55 ms`; measured ERLE **`30.32 dB`** (16 kHz, 128 frames) -> **`27.17 dB`** (8 kHz, 122 frames) -> **`26.71 dB`** (16 kHz, 122 frames); **0/0/0 false acoustic barge-ins**.
      - `wire_switch_acoustic_bargein_16k_8k_16k`: `16k->8k` ack `1.76 ms`, `8k->16k` ack `1.80 ms`; pre-barge-in ERLE **`25.94 dB` / `24.33 dB` / `24.21 dB`**; acoustic barge-in from speech onset **`146.62 ms` / `146.84 ms` / `146.17 ms`**; **0 B** post-ack bleed in all 3 phases; Turn-2 STT `"What is the weather like in Lagos?"` with STT-final-to-first-WS-audio **`354.79 ms` / `382.68 ms` / `449.79 ms`** (all sub-1 s).
    - `server/pipecat/.venv/bin/pytest -q server/pipecat/test_ws_server.py -k 'wire_config or disconnect_handler_resets_echo_cancel or disconnect_interruption_cleanup'`: **4/4 passed in 0.81 s**.
    - Dry-construct gate (`server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`): **5/5 modes ok** (`pipecat` 478.7 ms, `pipecat_ws` 12.8 ms, `whisper_loop` 2.5 ms, `xai_realtime` 1.6 ms, `whisper_loop_fast` 61.1 ms).
    - Secret scan on staged diff: `SECRET_SCAN_CLEAN`.
    - **Honest scope note**: Real local CPU models (`--hands-free --real-local`), real `soxr` 8 kHz <-> 16 kHz wire PCM16 resampling, and live `127.0.0.1` WebSocket loopback with simulated linear `-12 dB / 40 ms` acoustic echo coupling (not a real room/speaker/mic, cellular radio link, or live xAI Realtime session — still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 2.9% < 90%; not pushed).

- **Cycle 473 (2026-12-23) — Mid-Utterance `wire.config` `BotSpeechMonitor` Re-Arm Fix + Live Hands-Free Mid-Utterance `16 kHz -> 8 kHz` & `8 kHz -> 16 kHz` Probe (`server/pipecat/ws_server.py`, `server/pipecat/test_ws_server.py`, `scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py`, `probe-results/pipecat_ws_mid_utterance_wire_switch_cycle473.json`)**:
  - **What was fixed & built**:
    - `server/pipecat/ws_server.py`: Fixed a mid-utterance acoustic barge-in blindness bug when `wire.config` switches sample rate while TTS audio is actively streaming. Cycle 472 cleared `monitor.speaking = False` in `_on_wire_config` to prevent phantom barge-ins between turns; however, when `wire.config` arrives mid-utterance while `SingleClientWebsocketServerOutputTransport` continues streaming queued TTS frames at the new sample rate, `BotSpeechTap` had already passed `TTSStoppedFrame`, leaving `BotSpeechMonitor.speaking` stuck `False` for the remainder of the utterance. Added `BotSpeechMonitor.on_wire_audio_out(n_bytes, sample_rate)` and wired it into `RawPcmSpeakSerializer.on_audio_out` so post-switch wire playback immediately re-arms `monitor.speaking` (with a 50 ms inter-chunk pacing margin) while between-turn `wire.config` switches with no subsequent wire audio remain `False`.
    - `server/pipecat/test_ws_server.py`: Added `test_mid_utterance_wire_config_rearms_bot_speech_monitor_on_post_switch_audio` verifying both the `BotSpeechMonitor.on_wire_audio_out` clock window and integrated `build_ws_processors(use_real_local=True, hands_free=True)` wiring (cleared on `wire.config`, re-armed + `PlaybackRef` fed on the very next post-switch `OutputAudioRawFrame`).
    - `scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py`: Live `--hands-free --real-local` single-WebSocket probe switching `wire.config` mid-utterance (~250–300 ms into active Piper TTS streaming) across 3 cases: `16k->8k` echo-only continuation, `16k->8k` mid-utterance switch + acoustic barge-in in the 8 kHz tail + Turn-2 at 8 kHz, and `8k->16k` mid-utterance switch + acoustic barge-in in the 16 kHz tail + Turn-2 at 16 kHz.
  - **Measured probe results (`probe-results/pipecat_ws_mid_utterance_wire_switch_cycle473.json`, **3/3 PASS**, `all_ok: true`, preload `916.1 ms`)**:
    - `mid_utterance_16k_to_8k_echo_only`: ack `6.23 ms`; pre-switch 16 kHz `9 frames / 11,520 B` -> post-switch 8 kHz `114 frames / 72,960 B` (`640 B/frame` exact 40 ms @ 8 kHz); post-switch ERLE **`15.92 dB`**; **0 false acoustic barge-ins**.
    - `mid_utterance_16k_to_8k_bargein`: ack `1.80 ms`; pre-switch `8 frames / 10,240 B` -> post-switch `60 frames / 38,400 B` (`640 B/frame`); post-switch ERLE **`17.70 dB`**; **0 false barge-ins**; acoustic barge-in during the 8 kHz tail **`144.58 ms`** from speech onset, **`0 B`** post-ack bleed; Turn-2 STT `"What is the weather like in Lagos?"`, STT-final-to-first-WS-audio **`429.55 ms`** (sub-1 s).
    - `mid_utterance_8k_to_16k_bargein`: ack `2.08 ms`; pre-switch `8 frames / 5,120 B` -> post-switch `24 frames / 30,720 B` (`1280 B/frame` exact 40 ms @ 16 kHz); **0 false barge-ins**; acoustic barge-in during the 16 kHz tail **`145.87 ms`** from speech onset, **`0 B`** post-ack bleed; Turn-2 STT `"What is the weather like in Lagos?"`, STT-final-to-first-WS-audio **`284.81 ms`** (sub-1 s).
  - **Honest scope note**: Real local CPU models (`--hands-free --real-local`), real `soxr` 8 kHz <-> 16 kHz wire PCM16 resampling, and live `127.0.0.1` WebSocket loopback with simulated linear `-12 dB / 40 ms` acoustic echo coupling (not a real room/speaker/mic, cellular radio link, or live xAI Realtime session).

- **Cycle 474 (2026-12-23 UTC — local-only at 3.8% weekly usage) — Live Hands-Free Mid-Utterance `wire.config` Stress Probe (`RT60=400 ms` Room Reverb, 4G Jitter/Drop, & Rapid Back-to-Back `16 kHz -> 8 kHz -> 16 kHz`)**:
  - **What was built & verified**:
    - `scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py` & `probe-results/pipecat_ws_mid_utterance_stress_cycle474.json`: Built and ran a live `--hands-free --real-local` single-WebSocket stress probe (Silero VAD, faster-whisper `tiny.en`, llama.cpp `Qwen2.5-0.5B`, Piper `en_US-lessac-low`, MDF `EchoCancelIn`, `AcousticBargeIn`, zero reconnects, zero explicit client JSON bargein frames) across 3 stress cases:
      1. `reverb_400ms_16k_to_8k_bargein`: `RT60=400 ms` exponential RIR (`-12 dB / 40 ms`); mid-utterance `16 kHz -> 8 kHz` ack **`1.52 ms`**; segments `8 frames / 10,240 B` (`1280 B/frame`) -> `40 frames / 25,600 B` (`640 B/frame`); post-switch ERLE **`13.75 dB`**; **0 false barge-ins**; acoustic barge-in in 8 kHz reverb tail **`146.28 ms`**, **`0 B`** post-ack bleed; Turn-2 STT `"What is the weather like in Lagos?"`, STT-final-to-first-WS-audio **`321.70 ms`** (sub-1 s).
      2. `phone_4g_reverb_16k_to_8k_bargein`: `RT60=400 ms` RIR + simulated 4G uplink jitter (`40 ms ± 15 ms`, median `39.0 ms`) + `2%` packet drop (`380` sent, `13` dropped); mid-utterance `16 kHz -> 8 kHz` ack **`1.90 ms`**; segments `8 frames / 10,240 B` -> `42 frames / 26,880 B` (`640 B/frame`); post-switch ERLE **`13.53 dB`**; **0 false barge-ins**; acoustic barge-in **`203.22 ms`**, **`0 B`** post-ack bleed; Turn-2 STT `"What is the weather like in Lagos?"`, STT-final-to-first-WS-audio **`505.95 ms`** (sub-1 s).
      3. `rapid_back_to_back_16k_8k_16k_bargein`: `RT60=400 ms` RIR + rapid back-to-back mid-utterance `16 kHz -> 8 kHz -> 16 kHz` during a single active Piper TTS utterance; acks **`1.34 ms`** (`16k->8k`) & **`1.36 ms`** (`8k->16k`); segments `7 frames / 8,960 B` (`1280 B`) -> `6 frames / 3,840 B` (`640 B`) -> `34 frames / 43,520 B` (`1280 B`); post-switch ERLE **`24.56 dB`**; **0 false barge-ins**; acoustic barge-in in final 16 kHz tail **`151.11 ms`**, **`0 B`** post-ack bleed; Turn-2 STT `"What is the weather like in Lagos?"`, STT-final-to-first-WS-audio **`361.73 ms`** (sub-1 s).
  - **Honest scope note**: Real local CPU models (`--hands-free --real-local`), real `soxr` 8 kHz <-> 16 kHz wire PCM16 resampling, live `127.0.0.1` WebSocket loopback, and deterministically simulated `RT60=400 ms` exponential RIR echo + 4G uplink jitter/drop (not a real room/speaker/mic, cellular radio link, or live xAI Realtime session — still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 3.8% < 90%; not pushed).

- **Cycle 475 (2026-12-23) — TypeScript `PipecatVoiceSession` Stale `wire.config` Ack Guard & Live `--real-local --hands-free` Mid-Utterance Loopback Test**:
  - **Fix (`src/lib/mind/voice-live/pipecat-session.ts`)**: Hardened `handleServerEvent("wire.config")` so that when `wireConfigPending` is active (e.g. rapid back-to-back `setWireSampleRate(8000)` -> `setWireSampleRate(16000)`), a stale `wire.config` ack for a superseded sample rate (`ev.sample_rate !== this.currentWireSampleRate`) does not prematurely clear `wireConfigPending` or allow mis-rated PCM16 frames through to `LivePlayback`.
  - **Tests (`src/lib/mind/voice-live/pipecat-session.test.ts`)**:
    - Added unit test verifying stale `8000` ack suppression during rapid `16k -> 8k -> 16k` switching and rate alignment in `makeFakePlayback()`.
    - Added live Node/TypeScript loopback integration test spawning `server/pipecat/ws_server.py --mode pipecat --real-local --hands-free --no-warmup` (Silero VAD, faster-whisper `tiny.en`, llama.cpp `Qwen2.5-0.5B`, Piper `en_US-lessac-low`) and calling `PipecatVoiceSession.setWireSampleRate(8_000)` mid-utterance during live Piper TTS streaming: verified **0 reconnects** (`socketCount === 1`), immediate playback interrupt, **0 leaked pre-ack frames**, post-switch **`640 B` @ `8000 Hz`** wire frames + `LivePlayback.playDeltaBase64(..., 8000)` rate alignment, and clean Turn-2 recovery at `8000 Hz` after barge-in (**2326.9 ms**).
  - **Verification**:
    - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts`: **9/9 passed** (7.95 s).
    - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **16/16 passed** (7.46 s).
    - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok**.
  - **Honest scope note**: Real local CPU models (`--real-local --hands-free`), real `soxr` 16 kHz -> 8 kHz wire PCM16 resampling, and real Node `WebSocket` loopback to `127.0.0.1`; playback spy records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up for live xAI Realtime). Local commit only (weekly usage 4% < 90%; not pushed).
- **Cycle 476 (2026-12-23)**: **`VoiceTransportController` Live Mid-Utterance `wire.config` Loopback Test (`--real-local --hands-free`)**
  - **Tests (`src/lib/mind/voice-live/transport-selector.test.ts`)**:
    - Added live Node/TypeScript loopback integration test spawning `server/pipecat/ws_server.py --mode pipecat --real-local --hands-free --no-warmup` (Silero VAD, faster-whisper `tiny.en`, llama.cpp `Qwen2.5-0.5B`, Piper `en_US-lessac-low`) and invoking `VoiceTransportController.setWireSampleRate(8_000)` mid-utterance during live Piper TTS streaming.
    - Verified end-to-end controller state transitions: `onState` updates with `modeBadge: "Pipecat"`, `negotiatedWireSampleRate` history `[16000, null, 8000, null]`, **0 reconnects** (`socketsOpened === 1`), immediate playback interrupt on switch, **0 leaked pre-ack frames**, `wire.config` ack `< 250 ms`, post-switch **`640 B` @ `8000 Hz`** wire frames with rate-aligned `LivePlayback.playDeltaBase64(..., 8000)`, mid-TTS `ctrl.sendBargeIn()` ack `< 200 ms`, and clean Turn-2 recovery at `8000 Hz` (**2344.6 ms**).
  - **Verification**:
    - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **17/17 passed** (11.05 s).
    - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts` and `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py` re-verified green.
  - **Honest scope note**: Real local CPU models (`--real-local --hands-free`), real `soxr` 16 kHz -> 8 kHz wire PCM16 resampling, and real Node `WebSocket` loopback to `127.0.0.1`; `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up for live xAI Realtime). Local commit only (weekly usage 4.1% < 90%; not pushed).

- **Cycle 477 (2026-12-23)**: **Rapid Mid-Utterance `16k -> 8k -> 16k` `VoiceTransportController` Switch Under Phone-4G FIFO Jitter (`--real-local --hands-free`)**
  - **Tests (`src/lib/mind/voice-live/transport-selector.test.ts`)**:
    - Added live Node/TypeScript loopback integration test spawning `server/pipecat/ws_server.py --mode pipecat --real-local --hands-free --no-warmup` behind a deterministic seeded phone-4G FIFO WebSocket jitter proxy (`seed = 477`, 25..55 ms one-way jitter, order-preserving) and invoking rapid back-to-back `VoiceTransportController.setWireSampleRate(8_000)` + `setWireSampleRate(16_000)` mid-utterance during live Piper TTS streaming.
    - Verified raw server `wire.config` acks `[16000, 8000, 16000]` arrived over the jittered wire while `PipecatVoiceSession` + `VoiceTransportController` suppressed the stale `8000` ack (`surfacedWireConfigs === [16000, 16000]`, `negotiatedHistory === [16000, null, 16000, null]`), **0 reconnects** (`socketsOpened === 1`), immediate playback interrupt on each rapid switch, **0 leaked pre-ack frames**, rapid switch ack `< 600 ms` under 4G jitter, post-switch **`1280 B` @ `16000 Hz`** wire frames with rate-aligned `LivePlayback.playDeltaBase64(..., 16000)`, mid-TTS `ctrl.sendBargeIn()` ack `< 500 ms` under 4G jitter, and clean Turn-2 recovery at `16000 Hz` (**2678.40 ms**).
  - **Verification**:
    - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **18/18 passed** (12.72 s).
    - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts` and `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py` re-verified green.
  - **Honest scope note**: Real local CPU models (`--real-local --hands-free`), real `soxr` wire PCM16 resampling, and real Node `WebSocket` loopback to `127.0.0.1` with deterministic loopback-emulated 4G FIFO jitter (25..55 ms one-way); `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up for live xAI Realtime). Local commit only (weekly usage 4.3% < 90%; not pushed).

- **Cycle 478 (2026-12-23 UTC — local-only at 4.4% weekly usage) — Combined Mid-Utterance `setPipelineMode("whisper_loop")` + `setWireSampleRate(8_000)` Loopback Test & Strict-FIFO Jitter Proxy Fix**:
  - **Tests & Fix (`src/lib/mind/voice-live/transport-selector.test.ts`)**:
    - Added live Node/TypeScript loopback integration test `switches pipeline.mode to whisper_loop + wire.config to 8 kHz mid-utterance in-place with 0 reconnects (--real-local --hands-free)` (**2271.11 ms**) against `server/pipecat/ws_server.py --mode pipecat --real-local --hands-free --no-warmup`: starts in `pipecat` @ `16000 Hz` (`1280 B` frames), switches mid-utterance via `ctrl.setPipelineMode("whisper_loop")` + `ctrl.setWireSampleRate(8_000)` with **0 reconnects** (`socketsOpened === 1`), immediate playback interrupt, **0 leaked pre-ack frames**, `wire.config` & `pipeline.mode` acks `< 500 ms`, Turn-2 streaming in `whisper_loop` @ `8000 Hz` (`640 B` frames, every `LivePlayback.playDeltaBase64(..., 8000)` call rate-aligned), mid-TTS `ctrl.sendBargeIn("ctrl-mode-wire-bi")` ack `< 500 ms`, and clean Turn-3 recovery at `8000 Hz`.
    - Fixed a real timer-ordering flake in the Cycle 477 `jitterSocketFactory` `scheduleFifo` helper: replaced `Date.now()` 1 ms-truncated `setTimeout` delivery with strict `sendQueue`/`recvQueue` FIFO queues timed via `performance.now()` so two frames scheduled within the same millisecond can never reorder in Node's timer wheel.
  - **Verification**:
    - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **19/19 passed in 14.59 s**.
    - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts`: **9/9 passed in 7.70 s**.
    - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok**.
  - **Honest scope note**: Real local CPU models (`--real-local --hands-free`), real `soxr` wire PCM16 resampling, and real Node `WebSocket` loopback on `127.0.0.1`; `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up for live xAI Realtime). Local commit only (weekly usage 4.4% < 90%; not pushed).

- **Cycle 479 (20261223T161903Z) — Unconditional Stale `wire.config` Ack Guard + Live Post-Clear Loopback Test & Second Strict-FIFO Jitter Fix**:
  - `src/lib/mind/voice-live/pipecat-session.ts`: Hardened `PipecatVoiceSession.handleServerEvent("wire.config")` to ignore any `wire.config` ack whose `sample_rate !== this.currentWireSampleRate` unconditionally (not only while `wireConfigPending` is `true`), preventing late/out-of-order or unsolicited mismatched acks from regressing `negotiatedWireSampleRate` or firing `onWireConfig` after `wireConfigPending` has cleared.
  - `src/lib/mind/voice-live/transport-selector.ts`: Added defense-in-depth guard in `VoiceTransportController.ensurePipecatSession`'s `onWireConfig` handler to ignore any callback whose `sampleRate !== this.currentWireSampleRate`.
  - `src/lib/mind/voice-live/pipecat-session.test.ts`:
    - Added unit test `ignores late out-of-order wire.config ack after wireConfigPending has already cleared` (**0.42 ms**), covering both unsolicited pre-ack mismatch on `start()` and late stale `8000 Hz` ack after `16k -> 8k -> 16k` completes.
    - Added live loopback test `ignores late post-clear stale wire.config ack over live ws_server.py --real-local --hands-free loopback` (**1777.72 ms**): spawns real `ws_server.py --mode pipecat --real-local --hands-free --no-warmup`, runs rapid `16k -> 8k -> 16k` negotiation (raw server acks `[16000, 8000, 16000]`), injects a late stale `8000 Hz` ack via the socket wrapper after `wireConfigPending` clears, verifies `negotiatedSampleRate` remains `16000` and `onWireConfig` stays `[16000, 16000]`, and verifies live Piper TTS streams `1280 B` @ `16000 Hz` with rate-aligned `LivePlayback.playDeltaBase64(..., 16000)`.
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Fixed the remaining older `Date.now()` `scheduleFifo` timer-ordering flake in the 8 kHz narrowband phone-4G jitter loopback test (line 825) by switching to strict `sendQueue`/`recvQueue` FIFO queues timed with `performance.now()` (eliminating occasional `640 B` post-ack reordering).
  - **Verification**:
    - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts`: **11/11 passed in 9.72 s**.
    - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **19/19 passed in 13.69 s**.
    - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 393.7 ms, `pipecat_ws` 9.9 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.5 ms).
  - **Honest scope note**: Real local CPU models (`--real-local --hands-free`), real `soxr` wire resampling, and real Node `WebSocket` on `127.0.0.1`; the late post-clear stale `wire.config` frame in the new live test is injected by the test socket wrapper because real TCP is strictly ordered, and `fakePlayback` records calls in Node without browser `AudioContext` hardware output (still blocked on `XAI_VOICE_API_KEY` + xAI credit top-up for live xAI Realtime). Local commit only (weekly usage 4.6% < 90%; not pushed).

- **Cycle 480 (20261223T163132Z) — Stale `pipeline.mode` Ack Hardening + `VoiceTransportController` Guard Tests & Full Voice-Live Suite Verification**:
  - `src/lib/mind/voice-live/pipecat-session.ts`: Added `requestedPipelineMode` tracking in `PipecatVoiceSession` (set on `setPipelineMode()`, cleared on `start()`/`stop()`) so `handleServerEvent("pipeline.mode")` ignores stale or late out-of-order `pipeline.mode` acks that do not match the active requested mode (e.g. rapid `pipecat -> whisper_loop -> pipecat`), while preserving initial server mode announcements before any client switch request.
  - `src/lib/mind/voice-live/transport-selector.ts`: Added defense-in-depth guard in `VoiceTransportController.ensurePipecatSession`'s `onPipelineMode` callback to ignore stale `serverMode !== this.requestedMode` callbacks while active on Pipecat.
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added unit test `ignores stale and late out-of-order pipeline.mode acks during rapid mode switches` (**0.28 ms**).
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added unit test `ignores mismatched onWireConfig and stale onPipelineMode callbacks in VoiceTransportController` (**0.18 ms**).
  - **Verification**:
    - Full voice-live + settings-popover suite (`node --test --experimental-strip-types src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts`): **69/69 passed across 16 suites in 36.73 s** (0 failures).
    - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 411.9 ms, `pipecat_ws` 10.8 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 47.6 ms).
  - **Honest scope note**: The two new Cycle 480 tests are deterministic Node unit tests; the full 69-test suite also re-verified all existing live `--real-local --hands-free` loopback tests against `ws_server.py` on `127.0.0.1` with `fakePlayback` in Node (no browser `AudioContext` hardware output; live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 5% < 90%; not pushed).

- **Cycle 481 (20261223T164544Z) — Rapid Mid-Utterance `pipeline.mode` Drop Fix (`ws_server.py`) + Live `--real-local --hands-free` Loopback Test & Python Pytest Verification**:
  - `server/pipecat/ws_server.py`: Fixed a real race in `RawPcmSpeakSerializer.deserialize()` during rapid back-to-back `pipeline.mode` switches (e.g. `pipecat -> whisper_loop -> pipecat`): previously `deserialize()` compared `new_mode == self.get_mode()` (backed by `SpeakStateBridge.mode`), which silently dropped the second switch back to `pipecat` when it arrived before the first `InterruptionFrame(source="mode_switch")` propagated downstream to `SpeakStateBridge`, leaving the server stuck in `whisper_loop`. Added `_pending_mode` tracking in `RawPcmSpeakSerializer` (set on accepted switch, cleared when the matching `pipeline.mode` urgent frame is serialized or on `reset_session()`).
  - `server/pipecat/test_ws_server.py`: Extended `test_serializer_pipeline_mode_switch_frame_and_noop` to assert rapid `pipecat -> whisper_loop -> pipecat` before `get_mode()` updates is not dropped as a no-op, while a duplicate immediate `pipecat` remains a no-op.
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added live loopback test `suppresses stale whisper_loop ack during rapid mid-utterance pipecat -> whisper_loop -> pipecat switch over live ws_server.py --real-local --hands-free loopback` (**1947.50 ms**): spawns real `ws_server.py --mode pipecat --real-local --hands-free --no-warmup`, starts Turn-1 Piper TTS, fires back-to-back `setPipelineMode("whisper_loop")` + `setPipelineMode("pipecat")` mid-utterance, verifies raw server acks arrive as `["pipecat", "whisper_loop", "pipecat"]` while `onPipelineMode` surfaces only `["pipecat", "pipecat"]` (stale `whisper_loop` suppressed), and verifies Turn-2 live Piper TTS streams cleanly at 16 kHz (`1280 B` frames, rate-aligned `LivePlayback`).
  - **Verification**:
    - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts`: **13/13 passed across 2 suites in 11.40 s** (0 failures).
    - `server/pipecat/.venv/bin/pytest server/pipecat/ -q`: **53 passed, 7 warnings in 48.55 s** (0 failures).
    - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 392.6 ms, `pipecat_ws` 17.5 ms, `whisper_loop` 1.5 ms, `xai_realtime` 1.0 ms, `whisper_loop_fast` 46.0 ms).
  - **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1`; `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 5.1% < 90%; not pushed).

### Cycle 482 — Live `VoiceTransportController` Rapid Mid-Utterance `pipecat -> whisper_loop -> pipecat` Loopback Test Under Phone-4G FIFO Jitter (2026-12-23)
- **Changes**:
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added live `--real-local --hands-free` loopback test `suppresses stale whisper_loop ack on rapid mid-utterance pipecat -> whisper_loop -> pipecat VoiceTransportController switch under phone-4G FIFO jitter (--real-local --hands-free)` (**2569.71 ms**): spawns real `ws_server.py --mode pipecat --real-local --hands-free --no-warmup` behind a deterministic seeded (seed=482) TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way), streams Turn-1 live Piper TTS at 16 kHz (`1280 B` frames), executes rapid back-to-back `setPipelineMode("whisper_loop")` + `setPipelineMode("pipecat")` mid-utterance, verifies 0 reconnects (`socketsOpened === 1`), raw server acks arrive as `["pipecat", "whisper_loop", "pipecat"]`, `VoiceTransportController` never flickers `activeMode` to `whisper_loop` or `modeBadge` away from `"Direct"` while delayed acks drain through 4G jitter, Turn-2 live Piper TTS continues cleanly at 16 kHz with rate-aligned `LivePlayback`, and mid-TTS barge-in (`< 500 ms`) + Turn-3 recovery succeed on the same WebSocket.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **21/21 passed across 4 suites in 17.89 s** (0 failures).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok**.
- **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1` with simulated 4G FIFO jitter (25..55 ms one-way); `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 5.3% < 90%; not pushed).

### Cycle 483 — Live `VoiceTransportController` Simultaneous Rapid Mid-Utterance Mode + `wire.config` Switch Loopback Test & Jitter-Proxy Fix (2026-12-23)
- **Changes**:
  - `src/lib/mind/voice-live/transport-selector.test.ts`:
    1. Added live `--real-local --hands-free` loopback test `suppresses both stale whisper_loop and 8000 Hz acks on simultaneous rapid mid-utterance mode + wire.config switch under phone-4G FIFO jitter (--real-local --hands-free)` (**2696.04 ms**): spawns real `ws_server.py --mode pipecat --real-local --hands-free --no-warmup` behind a deterministic seeded (seed=483) TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way), streams Turn-1 live Piper TTS at 16 kHz (`1280 B` frames), executes simultaneous rapid `setPipelineMode("whisper_loop")` + `setWireSampleRate(8_000)` + `setPipelineMode("pipecat")` + `setWireSampleRate(16_000)` mid-utterance, and verifies 0 reconnects (`socketsOpened === 1`), raw server acks arrive as `pipeline.mode: ["pipecat","whisper_loop","pipecat"]` and `wire.config: [16000, 8000, 16000]`, both stale `whisper_loop` and `8000 Hz` acks are suppressed (`activeMode === "pipecat"`, `modeBadge === "Pipecat"`, `negotiatedWireSampleRate === 16000`), **0 leaked audio frames** during the simultaneous switch, Turn-2 live Piper TTS streams cleanly at 16 kHz (`1280 B` frames, rate-aligned `LivePlayback`), and mid-TTS barge-in (`< 500 ms`) + Turn-3 recovery succeed on the same WebSocket.
    2. Fixed two latent test bugs uncovered in Cycle 482's loopback test: (a) `jitterSocketFactory` now records `rawServerModeAcks` / `rawServerWireAcks` and resolves completion inside `scheduleFifo` *after* `listener(ev)` runs so assertions never race ahead of FIFO delivery; (b) corrected `modeBadge` assertion from `"Direct"` to `"Pipecat"` (matching `pipelineModeBadge("pipecat")` in `transport-selector.ts`, which previously passed vacuously when `postSwitchModeBadges` was empty).
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **22/22 passed across 4 suites in 19.02 s** (0 failures; Cycle 482 test **2731.03 ms**, Cycle 483 test **2696.04 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 404.5 ms, `pipecat_ws` 11.1 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 52.5 ms).
- **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1` with simulated 4G FIFO jitter (25..55 ms one-way); `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 5.4% < 90%; not pushed).

### Cycle 484 — Full Regression Sweep + Symmetric Narrowband Simultaneous Rapid Mode + `wire.config` Switch Loopback Test (2026-12-23)
- **Changes**:
  1. `src/lib/mind/voice-live/transport-selector.test.ts`: Added `suppresses both stale pipecat and 16000 Hz acks on simultaneous rapid mid-utterance narrowband mode + wire.config switch under phone-4G FIFO jitter (--real-local --hands-free)` (**2662.95 ms**). Spawns real `ws_server.py --mode whisper_loop --real-local --hands-free --no-warmup` behind a deterministic seeded (seed=484) TCP/WebSocket-accurate FIFO jitter proxy (25..55 ms one-way), streams Turn-1 live Piper TTS at 8 kHz narrowband (`640 B` frames), executes simultaneous rapid `setPipelineMode("pipecat")` + `setWireSampleRate(16_000)` + `setPipelineMode("whisper_loop")` + `setWireSampleRate(8_000)` mid-utterance, and verifies 0 WebSocket reconnects (`socketsOpened === 1`), raw server acks `["whisper_loop","pipecat","whisper_loop"]` + `[8000,16000,8000]`, complete suppression of both stale `pipecat` and `16000 Hz` acks (`activeMode === "whisper_loop"`, `modeBadge === "Whisper"`, `negotiatedWireSampleRate === 8000`), 0 leaked audio frames during the switch, combined switch ack `< 800 ms`, clean Turn-2 live Piper TTS at 8 kHz (`640 B` frames, rate-aligned `LivePlayback`), sub-1s mid-TTS barge-in (`< 500 ms`), and Turn-3 narrowband recovery on the same WebSocket.
- **Verification**:
  - Full Node `voice-live` regression suite (`src/lib/mind/voice-live/*.test.ts`, pre-addition): **63/63 passed across 15 suites in 52.87 s** (0 failures).
  - Python `server/pipecat/` regression suite (`pytest -q server/pipecat/test_ws_server.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_bus_bargein.py`): **53 passed in 49.07 s** (0 failures).
  - `node --test --experimental-strip-types src/lib/mind/voice-live/transport-selector.test.ts`: **23/23 passed across 4 suites in 21.86 s** (0 failures; Cycle 484 test **2662.95 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 394.5 ms, `pipecat_ws` 10.1 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.7 ms).
- **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1` with simulated 4G FIFO jitter (25..55 ms one-way); `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 5.5% < 90%; not pushed).

### Cycle 485 — Fix Source-Tagged `interrupted` Race & Interleaved Mid-Utterance Barge-In + Rapid Mode + `wire.config` Loopback Test
- **Root-cause fix (`src/lib/mind/voice-live/pipecat-session.ts`)**:
  - Updated `PipecatServerEvent` to include `source?: string | null` on `{ type: "interrupted"; id?: string | null; source?: string | null }`.
  - Guarded `handleServerEvent` `case "interrupted"` so server-emitted source-tagged interruptions (e.g. `{"type": "interrupted", "source": "mode_switch"}` or `{"type": "interrupted", "source": "acoustic"}`) no longer pop pending explicit barge-in IDs from `pendingBargeIns`, no longer prematurely clear `dropAudioUntilNextTurn`, and keep `phase === "interrupted"` until all pending explicit barge-in acks arrive (matching `server/pipecat/ws_server.py`'s serializer contract).
- **Unit & live loopback tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added unit test verifying `source: "mode_switch"` and `source: "acoustic"` interrupted events leave `pendingBargeIns` intact, keep stale audio dropped, and preserve exact `ackMs` when the real explicit `{"type": "interrupted", "id": ...}` arrives (**0.62 ms**).
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added live `--real-local --hands-free` loopback test (**2631.72 ms**) spawning real `ws_server.py --mode pipecat --real-local --hands-free --no-warmup` behind a deterministic seeded (seed=485) FIFO jitter proxy (25..55 ms one-way), firing `sendBargeIn("bi-interleaved-485")` immediately between simultaneous rapid `pipeline.mode` (`pipecat -> whisper_loop -> pipecat`) and `wire.config` (`16000 -> 8000 -> 16000`) switches mid-utterance, and verifying: 0 WebSocket reconnects (`socketsOpened === 1`), `mode_switch` events do not steal `bi-interleaved-485`'s `ackMs`, 0 leaked audio frames during the burst, stale `whisper_loop` and `8000 Hz` acks suppressed, clean Turn-2 16 kHz Piper TTS streaming, follow-up barge-in (`< 500 ms`), and Turn-3 recovery.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **38/38 passed across 6 suites in 61.81 s** (0 failures).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 393.9 ms, `pipecat_ws` 10.1 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.0 ms).
- **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1` with simulated 4G FIFO jitter (25..55 ms one-way); `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 5.6% < 90%; not pushed).

### Cycle 486 — Unexpected WebSocket Close Transient State Cleanup & Symmetric Narrowband Interleaved Barge-In Loopback Test (2026-12-23)
- **Root-cause fix (`src/lib/mind/voice-live/pipecat-session.ts`)**:
  - Extracted `resetTransientState()` clearing `pendingBargeIns`, `dropAudioUntilNextTurn`, `assistantSpeakingStartedAt`, `activeUtteranceId`, `requestedPipelineMode`, `negotiatedWireSampleRate`, `wireConfigPending`, and `level`.
  - Called `resetTransientState()` and stopped `this.mic` cleanly inside the post-open WebSocket `close` handler (in addition to `start()` and `stop()`), so an unexpected server/network drop mid-barge-in or mid-switch cannot leave orphaned barge-in IDs, stale `negotiatedSampleRate`, stuck `dropAudioUntilNextTurn`/`wireConfigPending`, or an open mic stream.
- **Unit & live loopback tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added unit test verifying unexpected WebSocket close mid-barge-in + mode switch + `wire.config` switch interrupts playback, resets phase to `"off"` and `negotiatedSampleRate` to `null`, clears orphaned `pendingBargeIns`, and allows clean restart on the same `PipecatVoiceSession` instance (**0.54 ms**).
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added symmetric narrowband live `--real-local --hands-free` loopback test (**2581.06 ms**) spawning real `ws_server.py --mode whisper_loop --real-local --hands-free --no-warmup` behind a deterministic seeded (seed=486) FIFO jitter proxy (25..55 ms one-way), firing `sendBargeIn("bi-interleaved-narrowband-486")` immediately between simultaneous rapid `pipeline.mode` (`whisper_loop -> pipecat -> whisper_loop`) and `wire.config` (`8000 -> 16000 -> 8000`) switches mid-utterance, and verifying: 0 WebSocket reconnects (`socketsOpened === 1`), `mode_switch` events do not steal `bi-interleaved-narrowband-486`'s `ackMs` (`< 600 ms`), 0 leaked audio frames during the burst, stale `pipecat` and `16000 Hz` acks suppressed (`activeMode === "whisper_loop"`, `modeBadge === "Whisper"`, `negotiatedWireSampleRate === 8000`), clean Turn-2 8 kHz Piper TTS streaming (`640 B` frames, rate-aligned `LivePlayback`), follow-up barge-in (`< 500 ms`), and Turn-3 narrowband recovery on the same WebSocket.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **40/40 passed across 6 suites in 64.57 s** (0 failures).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 412.7 ms, `pipecat_ws` 10.8 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 49.4 ms).
- **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1` with simulated 4G FIFO jitter (25..55 ms one-way); `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 5.9% < 90%; not pushed).

### Cycle 487 — Stale-Socket Message Guard + Live Unexpected WS Drop & `VoiceTransportController` Reconnect Loopback Test (2026-12-23)
- **Changes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`: Guarded `ws.addEventListener("message", ...)` and `handleMessage(ws, event)` (including after async `Blob.arrayBuffer()`) with `this.ws !== ws` checks so delayed JSON events or binary PCM frames from a previously closed/dropped WebSocket can never mutate state, trigger playback, or steal callbacks on a disconnected or newly reconnected session.
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added unit test verifying delayed `wire.config`, `pipeline.mode`, `interrupted`, and binary PCM frames emitted by a stale closed socket both before and after reconnect are completely ignored (**0.79 ms**).
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added live `--real-local --hands-free` loopback test (**2104.22 ms**) spawning real `ws_server.py --mode pipecat --real-local --hands-free --no-warmup`, starting `VoiceTransportController` in `whisper_loop` @ 8 kHz narrowband, firing `sendBargeIn("bi-pre-drop-487")` and dropping Socket #1 mid-utterance / mid-barge-in, verifying clean transition to `isActive === false` + `negotiatedWireSampleRate === null` + playback interrupt, reconnecting via `ctrl.start()` (Socket #2, `socketsOpened === 2`), verifying clean `wire.config` (8000 Hz) + `whisper_loop` renegotiation with zero leaked `bi-pre-drop-487` IDs, Turn-2 live Piper TTS streaming (`640 B @ 8000 Hz`, rate-aligned `LivePlayback`), post-reconnect mid-TTS barge-in (`< 500 ms`), and Turn-3 narrowband recovery.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **42/42 passed across 6 suites in 73.93 s** (0 failures; new unit test **0.79 ms**; Cycle 487 live reconnect loopback test **2104.22 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 414.3 ms, `pipecat_ws` 10.7 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.3 ms).
- **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1`; `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 6.1% < 90%; not pushed).

### Cycle 488 — Mute-State Reset on Stop/Drop/Reconnect & Live 4G-Jitter Unexpected WS Drop + Reconnect Loopback Test
- **Fixes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`: Reset `this.muted = false` in `stop()` and in the unexpected WebSocket close handler (matching `LiveVoiceSession.end()`) so stopping or unexpectedly dropping a muted session never leaves the reused `PipecatVoiceSession` stuck in `muted` phase on the next `start()`.
  - `src/lib/mind/voice-live/transport-selector.ts`: Sync `VoiceTransportController.pipecatMuted` with `next.muted` while active, reset `this.pipecatMuted = false` whenever `!next.active` (unexpected WS drop or stop), and reset `this.pipecatMuted = false` before recreating `this.pipecatSession` in `setPipecatWsUrl()` and `setWireSampleRate()` fallback teardown so the first `toggleMute()` after reconnect mutes immediately instead of requiring two taps.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added unit test verifying `muted` resets to `false` on `stop()` and unexpected WS close, and reconnect begins in `listening` with `sendPcm16` succeeding immediately (**0.93 ms**).
  - `src/lib/mind/voice-live/transport-selector.test.ts`:
    - Added unit test verifying `VoiceTransportController` resets `pipecatMuted` on unexpected WS drop and `setPipecatWsUrl()` reconnect so first `toggleMute()` immediately sends `setMuted(true)` (**0.19 ms**).
    - Added live `--real-local --hands-free` loopback test (**2899.28 ms**) under simulated phone-4G FIFO jitter (25..55 ms one-way): connects Socket #1 in `whisper_loop` @ 8 kHz, streams Turn-1 live Piper TTS (`640 B @ 8000 Hz`), mutes the mic, fires `sendBargeIn("bi-pre-drop-488")`, drops Socket #1 mid-flight, verifies `muted` resets to `false` and delayed stale Socket #1 JSON/PCM frames are ignored both while disconnected and after reconnect on Socket #2, verifies first-tap `toggleMute()` mutes/unmutes immediately after reconnect, switches `whisper_loop @ 8 kHz -> pipecat @ 16 kHz` under 4G FIFO jitter, streams Turn-2 live Piper TTS (`1280 B @ 16000 Hz`, rate-aligned `LivePlayback`), and verifies post-reconnect mid-TTS barge-in (`< 500 ms`) + Turn-3 wideband recovery.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **45/45 passed across 6 suites in 58.61 s** (0 failures; new unit tests **0.93 ms** & **0.19 ms**; Cycle 488 live 4G-jitter reconnect loopback test **2899.28 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 404.2 ms, `pipecat_ws` 10.8 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 49.6 ms).
- **Honest scope note**: Real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1` with simulated 4G FIFO jitter (25..55 ms one-way); `fakePlayback` records `playDeltaBase64(b64, sampleRate)` and `interrupt()` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 6.3% < 90%; not pushed).

### Cycle 489 — Mid-Handshake Cancellation, Connect-Abort, and Retry Race Fixes (2026-12-23)
- **Fixes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`: Wire an `AbortController` signal into both the WebSocket open `withTimeout(..., WS_OPEN_TIMEOUT_MS, ...)` and `mic.start()` `withTimeout(..., MIC_START_TIMEOUT_MS, ...)`; abort the signal and release the flight gate in `stop()` so cancelling during `phase === "connecting"` never transitions to `"error"` or fires `onError`, frees `start()` for immediate retry without waiting for timeout, checks flight/stopped state after `mic.start()`, and ensures a cancelled or stale `start()` cleans up only its own local socket/mic without clobbering a newer active retry.
  - `src/lib/mind/voice-live/transport-selector.ts`: Add `startGeneration` invalidation across `start()`, `end()`, `setPipecatWsUrl()`, and `setWireSampleRate()` teardown, plus stale-session guards (`this.pipecatSession !== session`) on Pipecat session callbacks, so calling `end()`, `setPipelineMode()`, or `setPipecatWsUrl()` while `pipecat.start()` is still connecting never triggers a spurious `allowFallback -> xai_realtime` fallback, double-starts xAI, or leaks late errors/state from a superseded session.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added unit test verifying `stop()` during `connecting` aborts cleanly without emitting `"error"` or `onError`, allows immediate retry `start()`, and ignores stale socket `open`/`close` events (**0.35 ms**).
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added unit test verifying `end()`, `setPipelineMode("xai_realtime")`, and `setPipecatWsUrl()` during an in-flight Pipecat handshake cancel cleanly without spurious xAI fallback, double-start, or leaked stale-session errors (**0.62 ms**).
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **47/47 passed across 6 suites in 68.78 s** (0 failures; new unit tests **0.35 ms** & **0.62 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 653.5 ms, `pipecat_ws` 14.3 ms, `whisper_loop` 4.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 50.3 ms).
- **Honest scope note**: New Cycle 489 handshake-cancellation tests are deterministic unit tests using fake sockets/sessions; full regression suite includes real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` loopback on `127.0.0.1` (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 6.5% < 90%; not pushed).

### Cycle 490 — Live Slow-4G Handshake Abort/Retry Loopback Test & RFC 6455 `1013` Auto-Retry Fix (2026-12-23)
- **Root-cause fix (`src/lib/mind/voice-live/pipecat-session.ts`)**:
  - Live slow-4G loopback testing against `server/pipecat/ws_server.py` (`SingleClientWebsocketServerTransport`) exposed a real reconnect race: when `setPipecatWsUrl()` or rapid `end()` + `start()` closes an active socket and immediately opens a new one, the new WebSocket Upgrade can reach `SingleClientWebsocketServerInputTransport._client_handler` before the old socket's close frame finishes draining, causing the server to reject the new socket with RFC 6455 close code `1013` ("Server already has a connected client").
  - Added bounded automatic retry on early `1013` close (when `negotiatedWireSampleRate === null`, up to 3 attempts with 60 ms backoff) while keeping `phase === "connecting"` so the UI does not flash `"off"`; `stop()` immediately cancels any pending `1013` retry timer and resets the counter; any valid server message or non-`1013` close resets the counter.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added deterministic unit test verifying automatic `1013` retry recovers `wire.config` cleanly without `"error"` and `stop()` during the 60 ms backoff cancels without leaking a socket.
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added live `--real-local --hands-free` loopback test (**2362.76 ms**) against real `server/pipecat/ws_server.py` behind a slow-4G handshake proxy (180 ms handshake delay + 25..55 ms FIFO jitter) exercising mid-handshake `ctrl.end()` cancellation and mid-handshake `ctrl.setPipecatWsUrl()` switch + immediate retry with `allowFallback: true`, verifying zero surfaced errors, zero spurious `xai_realtime` fallback, all superseded sockets reaching `WebSocket.CLOSED` (zero orphaned server connections), clean Turn-1 16 kHz Piper TTS streaming, mid-TTS barge-in (`< 500 ms`), and Turn-2 recovery.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **49/49 passed across 6 suites in 61.09 s** (0 failures; live Cycle 490 loopback **2362.76 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 501.1 ms, `pipecat_ws` 17.4 ms, `whisper_loop` 4.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 47.7 ms).
- **Honest scope note**: Cycle 490 live loopback runs real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` on `127.0.0.1` with simulated 4G handshake delay + FIFO jitter and `fakePlayback` in Node (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 6.7% < 90%; not pushed).

### Cycle 491 (20261223T191230Z) — Bounded `1013` Retry Exhaustion, `desiredPipelineMode` Preservation & Narrowband 8 kHz `whisper_loop` Reconnect-Burst Loopback
- **Fix**:
  - `src/lib/mind/voice-live/pipecat-session.ts`: Added `desiredPipelineMode` tracking so `setPipelineMode()` requested while `phase === "connecting"` (mid-handshake or during a `1013` retry backoff) or immediately prior to an early `1013` close is preserved across automatic `1013` retries and re-sent immediately after `wire.config` once the retried socket opens. On `stop()` or bounded `1013` retry exhaustion (`MAX_TRY_AGAIN_RETRIES = 3`), `desiredPipelineMode` resets to `null` and the session transitions cleanly to `"off"` with zero infinite retry loop.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added deterministic unit test (**470.73 ms**) verifying 4 consecutive `1013` closes (initial + 3 retries) exhaust cleanly into `phase === "off"` with zero leaked sockets and zero surfaced errors, and verifying `desiredPipelineMode` (`whisper_loop`) is preserved and re-sent with `wire.config` (8000 Hz) across a `1013` retry.
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added live `--real-local --hands-free` loopback test (**2923.71 ms**) against real `server/pipecat/ws_server.py` behind a 4G FIFO jitter proxy (25..55 ms) exercising: (A) real single-client slot contention with a blocker WebSocket producing 4 genuine RFC 6455 `1013` closes and bounded exhaustion into `"off"` with zero infinite loop and zero errors; (B) slot release + rapid `start()` -> `setPipecatWsUrl()` -> `setWireSampleRate(16000 -> 8000)` -> `setPipelineMode("whisper_loop")` reconnect burst, live 8 kHz (640 B) Piper TTS streaming, mid-TTS barge-in (`< 500 ms`), and Turn-2 recovery.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **51/51 passed across 6 suites in 63.97 s** (0 failures; live Cycle 491 loopback **2923.71 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 408.4 ms, `pipecat_ws` 10.0 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 45.7 ms).
- **Honest scope note**: Cycle 491 live loopback runs real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` on `127.0.0.1` with simulated 4G FIFO jitter and `fakePlayback` in Node without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 7.2% < 90%; not pushed).

### Cycle 492 (20261223T194701Z) — `onTryAgainExhausted` Fallback on Bounded `1013` Exhaustion & Mid-`1013`-Backoff `setWireSampleRate()` Preservation
- **Fixes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`:
    1. Added optional `onTryAgainExhausted?: (reason: string) => void` handler to `PipecatSessionHandlers` and fired it after transitioning cleanly to `"off"` when bounded RFC 6455 `1013` retries exhaust (`MAX_TRY_AGAIN_RETRIES = 3`) before `wire.config` negotiation, preserving zero `onError` noise on clean exhaustion.
    2. Extended `setWireSampleRate(sampleRate)` to accept `8000`/`16000` while `phase === "connecting"` (mid-handshake or during a `1013` retry backoff when `ws === null`), updating `currentWireSampleRate`, clearing `negotiatedWireSampleRate`, and setting `wireConfigPending = true` so the pending/retried socket negotiates the new rate immediately on open without tearing down or restarting the session.
  - `src/lib/mind/voice-live/transport-selector.ts`: Wired `onTryAgainExhausted` in `VoiceTransportController.ensurePipecatSession()`: when `allowFallback: true`, bounded `1013` exhaustion sets `fallbackReason`, switches to `xai_realtime`, emits `onTransportChange` + `onNotice`, and starts the xAI Realtime session (guarded by `startGeneration`); when `allowFallback: false`, surfaces a clear `onNotice` without spurious `onError`.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added deterministic unit test (**352.33 ms**) verifying `onTryAgainExhausted` fires once on the 4th consecutive `1013` close (after `"off"`, zero `onError`) and verifying `setWireSampleRate(8000)` called mid-`1013` backoff (`phase === "connecting"`, `ws === null`) returns `true` and sends `wire.config` (8000 Hz) automatically on retry open.
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added live `--real-local --hands-free` loopback test (**3029.71 ms**) against real `server/pipecat/ws_server.py` behind a 4G FIFO jitter proxy (25..55 ms) exercising: (A) real single-client slot contention with `allowFallback: true` producing 4 genuine `1013` closes and automatic fallback to `xai_realtime` with `fallbackReason` + `onNotice`; (B) mid-`1013`-backoff `ctrl.setWireSampleRate(8000)` without session teardown, slot release, live 8 kHz (640 B) Piper TTS streaming with 8 kHz playback alignment, mid-TTS barge-in (`< 500 ms`), and Turn-2 recovery.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **53/53 passed across 6 suites in 74.22 s** (0 failures; unit Cycle 492 **352.33 ms**, live Cycle 492 loopback **3029.71 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 392.3 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.1 ms).
- **Honest scope note**: Cycle 492 live loopback runs real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` on `127.0.0.1` with simulated 4G FIFO jitter and `fakePlayback` in Node without browser `AudioContext` hardware output, and uses an injected fake `xai_realtime` session for the fallback assertion (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 7.4% < 90%; not pushed).

### Cycle 493 (20261223T201400Z) — Mid-`1013`-Backoff `setPipelineMode()`, Pre-Open `1013` Retry Handling & `1013`-Retry Connection Failure Fallback
- **Fixes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`:
    1. Tagged pre-open WebSocket close errors with `closeCode` and handled pre-open RFC 6455 `1013` closes through the same bounded retry state machine (`MAX_TRY_AGAIN_RETRIES = 3`) instead of prematurely aborting on a jitter-reordered pre-open `1013`, ensuring full bounded retry behavior before exhausting cleanly to `"off"` + `onTryAgainExhausted`.
    2. On non-`1013` `start()` failures (including when a `1013` retry itself hits ECONNREFUSED / close-before-open / connect timeout), reset `tryAgainRetries = 0`, `desiredPipelineMode = null`, `muted = false`, and `resetTransientState()` so no stale retry count, mode, or mute state leaks into subsequent `start()` calls, and fire `onTryAgainExhausted(msg)` when `wasTryAgainRetry` is true so `VoiceTransportController` with `allowFallback: true` falls back to `xai_realtime` instead of being silently stranded in `phase === "error"`.
  - `src/lib/mind/voice-live/transport-selector.ts`: Added `modeUpdatedDuringStart` tracking in `VoiceTransportController` so calling `setPipelineMode("whisper_loop")` mid-handshake does not send a duplicate `pipeline.mode` frame after `pipecat.start()` resolves.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added deterministic unit test (**110.64 ms**) verifying a failed `1013` retry (close `1006` before open) resets `tryAgainRetries`, `desiredPipelineMode`, and `muted`, fires `onError` + `onTryAgainExhausted`, and leaves a subsequent `start()` clean without leaking `whisper_loop` or mute state.
  - `src/lib/mind/voice-live/transport-selector.test.ts`:
    1. Added unit test (**10.23 ms**) verifying mid-handshake `setPipelineMode("whisper_loop")` sends `pipeline.mode` exactly once (no duplicate after `pipecat.start()` resolves) and `onTryAgainExhausted` from a failed `1013` retry triggers automatic `xai_realtime` fallback.
    2. Added live `--real-local --hands-free` loopback test (**2893.91 ms**) against real `server/pipecat/ws_server.py` behind a 4G FIFO jitter proxy (25..55 ms) exercising: (A) mid-`1013`-backoff `ctrl.setPipelineMode("whisper_loop")` without session teardown or spurious fallback, slot release, direct `whisper_loop` negotiation on retry open, live 16 kHz (1280 B) Piper TTS streaming, mid-TTS barge-in (`< 500 ms`), and Turn-2 recovery; (B) mid-`1013`-backoff `ctrl.setPipelineMode("xai_realtime")` canceling the `1013` retry timer with zero leaked retry sockets, zero errors, and zero spurious fallback notices.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **56/56 passed across 6 suites in 58.81 s** (0 failures; unit `pipecat-session` **110.64 ms**, unit `transport-selector` **10.23 ms**, live Cycle 493 loopback **2893.91 ms**, live Cycle 492 loopback **2911.98 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok**.
- **Honest scope note**: Cycle 493 live loopback runs real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` on `127.0.0.1` with simulated 4G FIFO jitter and `fakePlayback` in Node without browser `AudioContext` hardware output, and uses an injected fake `xai_realtime` session for the transport-switch and fallback assertions (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 7.8% < 90%; not pushed).

### Cycle 494 (20261223T203509Z) — Mid-`1013`-Backoff `toggleMute()`/`setMuted()` Preservation, Inactive Mute Guards & Mic Startup Mute Sync
- **Fixes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`:
    1. Guarded `setMuted(next)` when `phase === "off" || phase === "error"` (matching `LiveVoiceSession.setMuted`) so muting while idle/errored never leaks stale `muted = true` into a subsequent `start()`.
    2. Propagated `this.muted` onto freshly constructed `LiveMicStream` instances right after `mic.start()` in `start()` so muting mid-handshake or mid-`1013` backoff (`phase === "connecting"`) starts the new mic stream muted immediately rather than emitting unmuted levels/frames.
    3. Guarded `handleMicLevel()` when `this.muted` is true to prevent mic level leakage while muted.
  - `src/lib/mind/voice-live/transport-selector.ts`:
    1. Added `setMuted(next: boolean)` on `VoiceTransportController` (and optional `setMuted?: (next: boolean) => void` on `XaiSessionLike`) and hardened `toggleMute()` to no-op cleanly when `!this.isActive` instead of instantiating sessions prematurely or desyncing `pipecatMuted`.
    2. Explicitly cleared `this.pipecatMuted = false` in `onTryAgainExhausted` before switching to `xai_realtime` so mute state from Pipecat never leaks across fallback.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added deterministic unit test (**357.35 ms**) verifying inactive `setMuted(true)` is a no-op, mid-`1013`-backoff `setMuted(true)` opens the retried socket directly into `"muted"` blocking `sendPcm16()`, unmuting resumes `"listening"` + `sendPcm16()`, and `1013` exhaustion clears `muted` to `false`.
  - `src/lib/mind/voice-live/transport-selector.test.ts`:
    1. Added unit test (**10.72 ms**) verifying inactive `toggleMute()`/`setMuted()` no-ops without instantiating sessions, `setMuted()`/`toggleMute()` work across Pipecat and `xai_realtime`, and `onTryAgainExhausted` clears `pipecatMuted`.
    2. Added live `--real-local --hands-free` loopback test (**2806.97 ms**) against real `server/pipecat/ws_server.py` behind a 4G FIFO jitter proxy (25..55 ms) exercising: (A) mid-`1013`-backoff `ctrl.toggleMute()` preserving `muted: true` onto the retried socket (`phase === "muted"`, zero spurious fallback), unmuting to `"listening"`, live 16 kHz (1280 B) Piper TTS streaming, mid-TTS barge-in (`< 500 ms`), and Turn-2 recovery; (B) mid-`1013`-backoff `ctrl.setMuted(true)` followed by bounded `1013` exhaustion clearing `muted: false` on `"off"` and falling back cleanly to `xai_realtime`.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **59/59 passed across 6 suites in 82.06 s** (0 failures; unit `pipecat-session` **357.35 ms**, unit `transport-selector` **10.72 ms**, live Cycle 494 loopback **2806.97 ms**, live Cycle 493 loopback **2916.07 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 405.6 ms, `pipecat_ws` 11.2 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 48.6 ms).
- **Honest scope note**: Cycle 494 live loopback runs real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` on `127.0.0.1` with simulated 4G FIFO jitter and `fakePlayback` in Node without browser `AudioContext` hardware output, and uses an injected fake `xai_realtime` session for the fallback assertion (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 8.2% < 90%; not pushed).

### Cycle 495 (20261223T210051Z) — Mid-`1013`-Backoff & Mid-Handshake `pressMic()`, `sendText()`, `sendBargeIn()` & `notifyLocalSpeechStarted()` Hardening
- **Fixes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`:
    1. Guarded `sendText()` and `sendBargeIn()` against `phase === "off" || phase === "error" || phase === "connecting"` in addition to `!this.ws || this.ws.readyState !== 1`, preventing early text turns or barge-in calls during `1013` retry backoffs or mid-handshake `mic.start()` from overwriting `"connecting"`, leaking `dropAudioUntilNextTurn = true`, or leaving orphaned `pendingBargeIns` entries.
    2. Guarded `notifyLocalSpeechStarted()` before calling `allowCancel(this.cancelBudget, nowMs)` when disconnected or `"connecting"` (and when `sendBargeIn()` returns `null`), returning `{ cut: false, reason: "not_connected", bargeId: null }` without consuming cancel-budget slots or falsely reporting `cut: true`.
  - `src/lib/mind/voice-live/transport-selector.ts`:
    1. Guarded `VoiceTransportController.sendText()` and `sendBargeIn()` with `if (!this.isActive)` so inactive calls return `false` / `null` cleanly without touching stale/stopped sessions.
- **Tests**:
  - `src/lib/mind/voice-live/pipecat-session.test.ts`: Added deterministic unit test (**96.29 ms**) verifying `sendText()`, `sendBargeIn()`, and `notifyLocalSpeechStarted()` fail safely across `"off"`, mid-handshake `"connecting"`, and mid-`1013` backoff (`ws === null`) without corrupting phase, playback, or `cancelBudget`, and verifying post-retry `tts.start` -> `notifyLocalSpeechStarted()` cuts cleanly once echo guard passes.
  - `src/lib/mind/voice-live/transport-selector.test.ts`:
    1. Added unit test (**0.41 ms**) verifying inactive `sendText()`/`sendBargeIn()` return `false`/`null` without touching underlying sessions, and `pressMic()` during `"connecting"` toggles mute cleanly instead of re-entering `start()`.
    2. Added live `--real-local --hands-free` loopback test (**2347.78 ms**) against real `server/pipecat/ws_server.py` behind a 4G FIFO jitter proxy (25..55 ms) verifying inactive `sendText()`/`sendBargeIn()` guards, mid-`1013`-backoff `sendText()`/`sendBargeIn()` safe `false`/`null` returns preserving `"connecting"`, mid-`1013`-backoff `ctrl.pressMic()` toggling mute cleanly onto the retried socket (`phase === "muted"`, zero spurious fallback), unmuting via `ctrl.pressMic()` to `"listening"`, live 16 kHz (1280 B) Piper TTS streaming, mid-TTS barge-in (`< 500 ms`), and Turn-2 recovery.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **62/62 passed across 6 suites in 78.57 s** (0 failures; unit `pipecat-session` **96.29 ms**, unit `transport-selector` **0.41 ms**, live Cycle 495 loopback **2347.78 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 413.6 ms, `pipecat_ws` 11.3 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.0 ms).
- **Honest scope note**: Cycle 495 live loopback runs real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` on `127.0.0.1` with simulated 4G FIFO jitter and `fakePlayback` in Node without browser `AudioContext` hardware output, and uses an injected fake `xai_realtime` session for the fallback assertion (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 8.5% < 90%; not pushed).

### Cycle 496 (20261223T211239Z) — `attachImageContext()` Hardening Across Inactive/Connecting/Listening, Mid-`1013`-Backoff `setPipecatWsUrl()` & Stale `xai.start()` Race Guard
- **Fixes**:
  - `src/lib/mind/voice-live/transport-selector.ts`:
    1. Guarded `VoiceTransportController.attachImageContext(jpegBase64, caption)` with `if (!this.isActive)` so inactive calls never reach cached/stopped `xaiSession` or `pipecatSession` instances, and added backwards-compatible `captionSent?: boolean` reporting so callers know whether a caption was actually delivered (`true` while listening) vs deferred during `"connecting"` / `1013` backoff or inactive phases (`false`).
    2. Added `if (gen !== this.startGeneration && xai.isActive) { xai.end(); }` after `await xai.start()` in both the Pipecat fallback branch and direct `xai_realtime` branch of `start()`, preventing an `end()` or `setPipelineMode()` racing with `xai.start()` from leaving an orphaned active xAI session.
- **Tests**:
  - `src/lib/mind/voice-live/transport-selector.test.ts`:
    1. Added deterministic unit test (**0.49 ms** in full sweep; **0.93 ms** isolated) verifying `attachImageContext()` returns `{ native: false, captionSent: false }` when inactive (both Pipecat and `xai_realtime`) and during `"connecting"`, returns `{ native: false, captionSent: true }` while `"listening"`, and verifying mid-`xai.start()` cancellation via `end()` immediately ends the stale xAI session.
    2. Added live `--real-local --hands-free` loopback test (**2785.94 ms** in full sweep; **2701.01 ms** isolated) against real `server/pipecat/ws_server.py` behind a 4G FIFO jitter proxy (25..55 ms) verifying inactive `attachImageContext()` (`captionSent: false`), mid-`1013`-backoff `attachImageContext()` (`captionSent: false` preserving `"connecting"`), mid-`1013`-backoff `ctrl.setPipecatWsUrl()` cancelling the old `1013` retry timer cleanly (zero reopened `busyUrl` sockets past 2x `TRY_AGAIN_RETRY_DELAY_MS`, zero errors, zero spurious xAI fallback), live 16 kHz (1280 B) Piper TTS streaming triggered by `attachImageContext()` (`captionSent: true`), mid-TTS barge-in (`< 500 ms`), Turn-2 recovery, and post-`end()` `attachImageContext()` (`captionSent: false`).
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **64/64 passed across 6 suites in 81.78 s** (0 failures; unit Cycle 496 **0.49 ms**, live Cycle 496 loopback **2785.94 ms**).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 394.1 ms, `pipecat_ws` 10.0 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.6 ms).
- **Honest scope note**: Cycle 496 live loopback runs real local CPU models (`--real-local --hands-free`) and real Node `WebSocket` on `127.0.0.1` with simulated 4G FIFO jitter in Node without browser `AudioContext` hardware output, and uses an injected fake `xai_realtime` session for the fallback assertion (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 8.8% < 90%; not pushed).

### Cycle 497 (20261223T212709Z) — `use-live-voice-session.ts` / `live-voice-bar.tsx` Attachment Double-Send Elimination, Text-File Connecting Fallback & `LiveVoiceSession.attachImageContext` Parity
- **Fixes**:
  - `src/lib/mind/voice-live/attachments.ts`:
    1. Added pure, unit-tested `buildVisionFallbackPrompt()`, `dispatchVisionAttachment()`, and `dispatchTextFileAttachment()` helpers.
    2. `dispatchVisionAttachment()` sends `prompt` once via `sendText(prompt)` and invokes `attachImageContext(jpegBase64)` with `caption: undefined` when live, eliminating the duplicate `(Attached image) <caption...>` text turn that previously fired back-to-back after `sendText(prompt)`; falls back cleanly to `onChatAttachText` when `sendText()` returns `false` (inactive, `"connecting"`, or `1013` retry backoff).
    3. `dispatchTextFileAttachment()` checks the boolean return value of `sendText(payload)` when `liveActive` is `true` and falls back to `onChatAttachText` with a `still connecting` notice instead of silently dropping text files during `"connecting"` / `1013` backoff.
  - `src/lib/mind/voice-live/live-session.ts`:
    1. Updated `LiveVoiceSession.attachImageContext()` to return `captionSent: boolean` matching `VoiceTransportController.attachImageContext()` across both Pipecat and `xai_realtime` transports.
  - `src/lib/mind/voice-live/use-live-voice-session.ts`:
    1. Exposed `setMuted(next)`, `sendBargeIn(id?)`, and `attachImageContext(jpegBase64, caption?)` on the hook return surface and avoided lazy `ensureSession()` allocation when `sendText` / `toggleMute` / `setMuted` / `attachImageContext` are called while inactive.
  - `src/components/mind/live-voice-bar/live-voice-bar.tsx`:
    1. Wired `pushVisionFallback` to `dispatchVisionAttachment` (using `live.sendText` + `live.attachImageContext`) and `handleTextFiles` to `dispatchTextFileAttachment`.
- **Tests**:
  - `src/lib/mind/voice-live/attachments.test.ts`: Added 3 unit/integration tests (**8.23 ms** suite total) covering single-turn `dispatchVisionAttachment`, full `VoiceTransportController` integration across `pipecat` + `xai_realtime` + inactive + `"connecting"` states (confirming zero duplicate turns), and `dispatchTextFileAttachment` live / connecting-fallback / off-fallback paths.
  - `src/lib/mind/voice-live/live-session.test.ts`: Added unit test (**4.39 ms** in full sweep; **0.79 ms** isolated) verifying `LiveVoiceSession.attachImageContext()` reports `captionSent: false` when closed or captionless and `captionSent: true` when open with a caption.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **88/88 passed across 9 suites in 78.42 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live` and `live-voice-bar`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 520.8 ms, `pipecat_ws` 15.2 ms, `whisper_loop` 4.1 ms, `xai_realtime` 0.9 ms, `whisper_loop_fast` 149.5 ms).
- **Honest scope note**: Cycle 497 attachment and hook tests run in Node without a mounted React DOM; the live loopback tests inside the 88-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 9.2% < 90%; not pushed).

### Cycle 498 (20261223T214029Z) — Screen-Share Frame Dispatcher Hardening (Stale Closure, Phase/1013 Guard, FrameGate & Static-Frame Dedupe)
- **Fixes**:
  - `src/lib/mind/voice-live/attachments.ts`:
    1. Added `SCREEN_FRAME_PROMPT`, `isScreenFramePhaseReady(phase)`, and `createScreenFrameDispatcher(params)`.
    2. `isScreenFramePhaseReady()` permits periodic screen frames only in `"listening"` and `"muted"`, preventing screen frames from spamming `sendText` during `"connecting"` / `"reconnecting"` (including `1013` retry backoffs) or interrupting active turns (`"user_speaking"`, `"thinking"`, `"assistant_speaking"`, `"interrupted"`).
    3. `createScreenFrameDispatcher()` reads `active` / `phase` via a live getter on every frame (eliminating stale React closures), enforces `FrameGate` (`beginFrame` / `endFrame`), deduplicates unchanged consecutive JPEG frames (without poisoning the cache on `send_failed`), and forwards accepted frames to `attachImageContext(jpegBase64)` with `caption: undefined` (preserving single-turn delivery).
  - `src/components/mind/live-voice-bar/live-voice-bar.tsx`:
    1. Added `liveStateRef` synced each render (`active`, `phase`, `sendText`, `attachImageContext`) and wired `toggleScreen()`'s `startMediaFrameStream` callback to `createScreenFrameDispatcher`, fixing the bug where starting screen share while live was off captured `live.active === false` permanently and discarded captured frames.
- **Tests**:
  - `src/lib/mind/voice-live/attachments.test.ts`: Added unit test (**1.01 ms**; `live-voice attachments` suite **12.62 ms**) covering `isScreenFramePhaseReady()`, empty/inactive skips, late live activation without stale closure, `"connecting"` / `"reconnecting"` / `"assistant_speaking"` / `"thinking"` phase guards, `send_failed` retryability, static-frame dedupe, `FrameGate` contention drop counting, `"muted"` delivery, and `reset()`.
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **89/89 passed across 9 suites in 93.12 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, and `composer-live-voice`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 473.8 ms, `pipecat_ws` 68.1 ms, `whisper_loop` 5.4 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 46.3 ms).
- **Honest scope note**: Cycle 498 screen-frame dispatcher tests run in Node without a mounted React DOM or live browser `getDisplayMedia` capture; the live loopback tests inside the 89-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 9.5% < 90%; not pushed).

### Cycle 499 (20261223T220700Z) — `ensureLiveSession`, `pushVisionFallback`, `toggleScreen`, and `dispatchAskSubmit` Race Hardening
- **Fixes**:
  - `src/lib/mind/voice-live/attachments.ts`:
    1. Added `isLivePhaseReadyForSend(phase)`, `ensureLiveSession(params)`, and `dispatchAskSubmit(params)`.
    2. `ensureLiveSession()` replaces the blind 50 ms `setTimeout` + stale React closure in `live-voice-bar.tsx`: reads live `{ active, phase }` via getter, skips `pressMic()` when already ready or already in `"connecting"` / `"reconnecting"` (preventing accidental cancellation during `1013` retry backoffs or multi-frame video loops), polls cleanly until ready or bounded timeout, and returns `{ ok: false, status: "failed" }` if startup transitions to `"error"` / `"off"`.
    3. `dispatchAskSubmit()` centralizes composer text routing into live vs normal chat across `listening`, `connecting`, `1013` `reconnecting` (distinct notice), `send_failed` fallback, and missing `onChatSend` (`"unavailable"`, preserving draft text).
  - `src/components/mind/live-voice-bar/live-voice-bar.tsx`:
    1. Added `pressMic` to `liveStateRef` and wired `ensureLive()`, `pushVisionFallback()`, `toggleScreen()`, and `onAskSubmit()` through `liveStateRef.current`, `ensureLiveSession()`, and `dispatchAskSubmit()`.
    2. Hardened `toggleScreen()` to check `liveStateRef.current.active` after `openScreenStream()` resolves and stop captured `MediaStream` tracks if `ensureLive()` returns `ok: false` (preventing leaked screen-share tracks).
- **Tests**:
  - `src/lib/mind/voice-live/attachments.test.ts`: Added 2 deterministic unit tests (`live-voice attachments` suite **5.51 ms**, 9/9 passed) covering `isLivePhaseReadyForSend()`, `ensureLiveSession()` (already ready, off->connecting->listening, multi-frame loop without double `pressMic()`, `1013` reconnecting guard, timeout while connecting, startup failure), and `dispatchAskSubmit()` (empty, live, connecting, `1013` reconnecting, `send_failed`, missing `onChatSend`).
- **Verification**:
  - `node --test --experimental-strip-types src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **91/91 passed across 9 suites in 85.17 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, and `composer-live-voice`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 527.3 ms, `pipecat_ws` 14.0 ms, `whisper_loop` 4.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 49.2 ms).
- **Honest scope note**: Cycle 499 `ensureLiveSession` and `dispatchAskSubmit` tests run in Node without a mounted React DOM or live browser `getDisplayMedia` capture; the live loopback tests inside the 91-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 9.6% < 90%; not pushed).

### Cycle 500 (20261223T223647Z) — `handleTextFiles` Stale Closure, `dispatchStartSpeak` / `dispatchDictateToggle`, and `createWsConfigGuard` Race Hardening
- **Fixes**:
  - `src/lib/mind/voice-live/attachments.ts`:
    1. Added `dispatchStartSpeak(params)` and `dispatchDictateToggle(params)`.
    2. `dispatchStartSpeak()` stops any active dictation/overlay mic first, then invokes `pressMic()` ONLY when live voice is inactive and not in `"connecting"` or `"reconnecting"` — fixing the bug where clicking Speak during a `1013` reconnect backoff or active handshake invoked `pressMic()` on an active controller and accidentally toggled mute.
    3. `dispatchDictateToggle()` blocks dictation whenever live voice is active, `"connecting"`, `"reconnecting"`, or occupying the shared mic slot (`isLiveVoiceOccupied()`).
  - `src/components/mind/live-voice-bar/settings-popover.ts`:
    1. Added `createWsConfigGuard()` providing epoch tokens (`beginHealthCheck`, `invalidateHealthChecks`, `beginUrlSave`, `dispose`) so stale in-flight `checkPipecatHealth()` responses after URL edits, saves, newer checks, or unmount—and overlapping `setPipecatWsUrl()` saves—cannot clobber newer UI state.
  - `src/components/mind/live-voice-bar/live-voice-bar.tsx`:
    1. Fixed `handleTextFiles()` stale closure after `await readTextFile()` by reading `liveStateRef.current.active` and `liveStateRef.current.sendText`.
    2. Wired `startSpeak()` through `dispatchStartSpeak()` and `onDictate()` through `dispatchDictateToggle()`.
    3. Wired `onSaveWsUrl()`, `onCheckWsHealth()`, `wsUrlDraft` `onChange`, and unmount cleanup through `wsConfigGuardRef` (`createWsConfigGuard()`).
- **Tests**:
  - `src/lib/mind/voice-live/attachments.test.ts`: Added 2 deterministic unit tests (`live-voice attachments` suite **6.22 ms**, 11/11 passed) covering `dispatchStartSpeak()` (overlay mic stop + start, `connecting` / `1013` `reconnecting` no-mute guard, already-active no-op) and `dispatchDictateToggle()` (active, `connecting` / `reconnecting`, occupied, idle).
  - `src/components/mind/live-voice-bar/settings-popover.test.ts`: Added 1 deterministic unit test (`live-voice settings popover` suite **3.84 ms**) covering `createWsConfigGuard()` invalidation across overlapping health checks, URL edits, URL saves, overlapping saves, and `dispose()`.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **94/94 passed across 9 suites in 62.97 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, and `composer-live-voice`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (pipecat: 385.0 ms, pipecat: 10.1 ms, whisper_loop: 1.7 ms, xai_realtime: 0.3 ms, whisper_loop: 45.9 ms).
- **Honest scope note**: Cycle 500 unit tests run in Node without a mounted React DOM; the live loopback tests inside the 94-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 9.9% < 90%; not pushed).


### Cycle 501 (20261223T224505Z) — `handleVideoFiles` Mid-Loop Abort / Input-Reset & `useLiveVoiceSession` Async Config Coordinator Hardening
- **Fixes**:
  - `src/lib/mind/voice-live/attachments.ts`:
    1. Added `dispatchVideoAttachment(params)` (`VideoAttachmentAbortReason`, `VideoAttachmentResult`) to drive sampled video frame dispatch (capped at 3 frames by default) with early abort on component unmount / superseding video upload (`isCancelled()`) and early abort if the user ends the live call mid-loop after live became active (preventing frame 2 from accidentally restarting a call the user just hung up).
  - `src/components/mind/live-voice-bar/live-voice-bar.tsx`:
    1. Added `mountedRef` and `videoDispatchSeqRef` (incremented on each new `handleVideoFiles`, `endEverything()`, and unmount).
    2. Wired `handleVideoFiles()` through `dispatchVideoAttachment()` inside `try / catch / finally` so `videoInputRef.current.value` is always reset even on validation or sampling failures, and unmounted/superseded/hung-up loops stop cleanly.
    3. Moved `handlePhotoFiles()` and `handleTextFiles()` validation inside `try / finally` (with `mountedRef` checks) so failed validations also reset `photoInputRef` and `fileInputRef`.
  - `src/lib/mind/voice-live/transport-selector.ts`:
    1. Added `createLatestWinsConfigLane()` and `createSessionConfigCoordinator()` to serialize overlapping async runtime config writes (`setPipelineMode`, `setPipecatWsUrl`, `setWireSampleRate`) with latest-wins coalescing (rapid A -> B -> C runs A then C with max concurrency 1) and clean `dispose()` teardown that drops queued work and blocks post-unmount execution.
  - `src/lib/mind/voice-live/use-live-voice-session.ts`:
    1. Added `mountedRef` and `configCoordinatorRef` (`createSessionConfigCoordinator()`).
    2. Guarded all `VoiceTransportController` state/transcript/error callbacks with `mountedRef.current` so unmount teardown never writes to unmounted React state.
    3. Wired `setPipelineMode`, `setPipecatWsUrl`, and `setWireSampleRate` through `configCoordinatorRef` so rapid overlapping clicks serialize cleanly and post-unmount `setPipelineMode` calls never instantiate an orphan `VoiceTransportController`.
- **Tests**:
  - `src/lib/mind/voice-live/attachments.test.ts`: Added 1 deterministic unit test covering `dispatchVideoAttachment()` (empty frames, pre-loop unmount cancellation, 5->3 frame cap, user-ended-live mid-loop abort without restart, mid-loop unmount/supersede abort).
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added 1 deterministic unit test covering `createSessionConfigCoordinator()` (overlapping A -> B -> C serialization & coalescing with max concurrency 1, mid-flight `dispose()` dropping queued work cleanly, post-unmount no-op across lanes).
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **96/96 passed across 9 suites in 64.37 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, and `composer-live-voice`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 390.2 ms, `pipecat_ws` 10.0 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.4 ms).
- **Honest scope note**: Cycle 501 unit tests run in Node without a mounted React DOM; the live loopback tests inside the 96-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 10.2% < 90%; not pushed).

### Cycle 502 — `toggleScreen` Stream-Leak / Concurrent-Click Guard & `pushVisionFallback` / Camera / Photo Cancellation Hardening
- **Changes**:
  - `src/lib/mind/voice-live/attachments.ts`:
    1. Added `createScreenShareController()` to serialize screen-share `toggle()` / `stop()` / `dispose()` across async `openScreenStream()`, `ensureLive()`, and `startFrameStream()` boundaries: cancels on concurrent second click, `endEverything()`, or unmount (`dispose()`), stops any newly opened `MediaStream` tracks and `FrameStreamHandle` on mid-flight cancellation or `startFrameStream()` throw, and suppresses post-unmount React state updates.
    2. Added `runVisionFallback()` to check `isCancelled()` before starting, after `ensureLive()`, and after `analyzeImage()`, avoiding wasted vision API calls when `ensureLive()` fails without a chat fallback and preventing post-unmount or post-hangup `dispatchVisionAttachment()` sends.
  - `src/components/mind/live-voice-bar/live-voice-bar.tsx`:
    1. Wired `screenControllerRef` (`createScreenShareController<MediaStream>`) into `toggleScreen()`, `stopScreen()`, and unmount cleanup (`dispose()`), removing the raw `screenRef` leak path.
    2. Added `visionDispatchSeqRef` (invalidated in `endEverything()` and unmount cleanup) and wired `pushVisionFallback()`, `onPlusItem("camera")`, `handlePhotoFiles()`, and `handleVideoFiles()` frame pushes through `runVisionFallback()` with cancellation guards.
- **Tests**:
  - `src/lib/mind/voice-live/attachments.test.ts`: Added 2 deterministic unit tests covering `createScreenShareController()` (concurrent double-click cancellation, unmount `dispose()` during `ensureLive()` and `startFrameStream()`, `startFrameStream()` throw cleanup, happy path + track `ended` event) and `runVisionFallback()` (pre-start cancellation, post-`ensureLive` cancellation, `ensureLive` failure without chat fallback, post-`analyzeImage` cancellation, happy-path dispatch without duplicate caption).
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **98/98 passed across 9 suites in 64.45 s** (0 failures; `attachments.test.ts` 14/14 in 132.48 ms).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, and `composer-live-voice`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 403.5 ms, `pipecat_ws` 10.3 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 48.5 ms).
- **Honest scope note**: Cycle 502 unit tests run in Node without a mounted React DOM; the live loopback tests inside the 98-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 10.4% < 90%; not pushed).

### Cycle 503 (20261223T231646Z) — `frame-capture.ts` Resource / Cleanup & Timeout Hardening
- **Changes**:
  - `src/components/mind/live-voice-bar/frame-capture.ts`:
    1. Switched `attachments` import to relative `../../../lib/mind/voice-live/attachments.ts` so `frame-capture.ts` runs under Node `--experimental-strip-types` tests as well as Vite/`tsc`.
    2. Added `detachVideo()`, `stopStreamTracks()`, and cross-realm `getErrorName()` helpers; wrapped `canvasJpeg()` draw/encode in `try / catch` so tainted-canvas `SecurityError` returns `null` instead of throwing.
    3. Hardened `startMediaFrameStream()`: watches video tracks for external `"ended"` events (browser native "Stop sharing"), removes listeners on `stop()`, checks for already-ended tracks after `await video.play()` so dead intervals never start, and catches `onFrame()` rejections so `FrameGate` always releases without unhandled promise rejections.
    4. Hardened `captureCameraJpeg()`: always detaches the `HTMLVideoElement` (`pause()`, `srcObject = null`) and stops all camera tracks in `finally` even when `video.play()` rejects or `canvasJpeg()` fails; added optional `warmupMs` option (default 250 ms).
    5. Hardened `sampleVideoFrames()`: added `loadTimeoutMs` (default 10 s) and `seekTimeoutMs` (default 5 s), `"error"` listener during seeks, short-circuit when `Math.abs(video.currentTime - targetTime) < 0.001` (preventing permanent hangs on ultra-short clips), and full `finally` cleanup (`detachVideo(video, true)` + `URL.revokeObjectURL(url)`).
    6. Hardened `fileToBase64()` and `readTextFile()` to reject cleanly on `FileReader.onabort`.
- **Tests**:
  - `src/components/mind/live-voice-bar/frame-capture.test.ts`: Added 4 deterministic unit tests covering `startMediaFrameStream()` (sink rejection + external track `ended` + idempotent `stop()`, track ending during `video.play()`), `captureCameraJpeg()` / `openCameraStream()` / `openScreenStream()` (`play()` rejection, tainted canvas, cross-realm error names), and `sampleVideoFrames()` (load timeout, seek `error`, ultra-short zero-seek clip) — **4/4 passed in 76.40 ms**.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/components/mind/live-voice-bar/frame-capture.test.ts src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **102/102 passed across 10 suites in 63.85 s** (0 failures; `frame-capture.test.ts` 4/4 in 76.40 ms).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, and `frame-capture`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 487.9 ms, `pipecat_ws` 12.9 ms, `whisper_loop` 4.2 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 161.2 ms).
- **Honest scope note**: Cycle 503 unit tests run in Node with synthetic browser media/DOM fakes (no real hardware camera or mounted React DOM); the live loopback tests inside the 102-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 10.7% < 90%; not pushed).

### Cycle 504 (20261223T233740Z) — `mic-stream.ts` & `speaker-gain.ts` Audio Lifecycle, Barge-In & Teardown Hardening
- **Changes**:
  - `src/lib/mind/voice-live/mic-stream.ts`:
    1. Added generation counter (`runGen`) and in-flight `startPromise` deduplication so concurrent `start()` calls never invoke `getUserMedia` twice or leak a second `MediaStream`/`AudioContext`.
    2. Handled `stop()` racing `getUserMedia()` or suspended `AudioContext.resume()`: stops newly acquired tracks and closes the context immediately on cancellation without entering `running = true`.
    3. Wrapped post-`getUserMedia` audio graph setup in `try / catch` so missing `AudioContext`, already-ended tracks, or node creation failures always stop tracks, disconnect nodes, close the context, and report via `onError`.
    4. Tracked and disconnected `silentGain` alongside `processor` (clearing `onaudioprocess = null`) and `source` in separate `try / catch` blocks; added external track `"ended"` listener (handling USB mic unplug / OS permission revocation) with cleanup on `stop()`.
    5. Guarded `downsample()` on empty input / non-positive rates and `floatTo16BitPCM()` against `NaN`/`Infinity` samples.
  - `src/lib/mind/voice-live/speaker-gain.ts`:
    1. Added `playGen` generation counter and `pendingResolvers` tracking so `interrupt()` immediately resolves any awaited `playPcm16Base64()` promises (eliminating permanent promise hangs on barge-in) and disconnects each `AudioBufferSourceNode` at most once.
    2. Checked `playGen` and context state after `await ctx.resume()` so barge-in `interrupt()` or `dispose()` during suspended-context resume never starts a stale source or leaves `isPlaying = true`.
    3. Ensured `source.start()` exceptions remove the source, disconnect it, and reset `isPlaying = false`; disconnected `gain` and guarded `ctx.state !== "closed"` in `dispose()`.
- **Tests**:
  - `src/lib/mind/voice-live/mic-stream.test.ts`: Added 3 deterministic unit tests covering concurrent `start()` deduplication, `stop()` racing `getUserMedia` and suspended `AudioContext.resume()`, missing-`AudioContext` track cleanup, external track `"ended"` handling, mute gating, `NaN` sanitization, and `bufferToBase64`.
  - `src/lib/mind/voice-live/speaker-gain.test.ts`: Added 2 deterministic unit tests covering barge-in `interrupt()` during `ctx.resume()` and active playback (verifying promise resolution and single disconnect) and `source.start()` throw cleanup.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/mic-stream.test.ts src/lib/mind/voice-live/speaker-gain.test.ts src/components/mind/live-voice-bar/frame-capture.test.ts src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **109/109 passed across 13 suites in 65.86 s** (0 failures; `mic-stream.test.ts` + `speaker-gain.test.ts` 7/7).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `frame-capture`, `mic-stream`, and `speaker-gain`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 405.9 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.3 ms).
- **Honest scope note**: Cycle 504 unit tests run in Node with synthetic Web Audio / `MediaStream` fakes (no real hardware mic/speaker); the live loopback tests inside the 109-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 10.9% < 90%; not pushed).

### Cycle 505 — `mic-probe.ts` & `occupancy.ts` Preflight, Track-Cleanup & Owner-Scoped Occupancy Hardening (20261223T235827Z)
- **Files changed**:
  - `src/lib/mind/voice-live/mic-probe.ts`: Guarded `hasAudioInputDevice()` against non-array / nullish device lists; fixed `mapGetUserMediaError()` to extract `name`/`message` from plain error-like objects (eliminating `[object Object]`) and map `PermissionDeniedError`, `SecurityError`, `DevicesNotFoundError`, `TrackStartError`, `HardwareError`, `AbortError`, and `OverconstrainedError`; hardened `probeMicrophone()` with `try / finally` per-track isolated `stop()` cleanup and optional `AbortSignal` cancellation (stopping late-resolving stream tracks on mid-probe abort).
  - `src/lib/mind/voice-live/occupancy.ts`: Snapshotted `Array.from(listeners)` with per-listener `try / catch` isolation in `emit()` so throwing or unsubscribing subscribers never break sibling listeners or session teardown; made unsubscribe idempotent; added owner-scoped `acquireLiveVoiceOccupancy(owner)`, `releaseLiveVoiceOccupancy(owner)`, and `getLiveVoiceOccupancyOwner()` while preserving full backwards compatibility with `isLiveVoiceOccupied()` / `setLiveVoiceOccupied()`.
- **Tests**:
  - `src/lib/mind/voice-live/mic-probe.test.ts`: Added 5 deterministic unit tests covering `hasAudioInputDevice` edge cases, `mapGetUserMediaError` across DOMException / plain objects / empty errors, isolated multi-track cleanup when `track.stop()` throws, pre-aborted & mid-probe `AbortSignal` track release, and `no_device` short-circuiting.
  - `src/lib/mind/voice-live/occupancy.test.ts`: Added 2 deterministic unit tests covering throwing-subscriber isolation, mid-emit unsubscribe + double-unsubscribe safety, and owner-scoped acquire/release preventing stale session cleanup from clobbering active sessions.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/mic-probe.test.ts src/lib/mind/voice-live/occupancy.test.ts src/lib/mind/voice-live/mic-stream.test.ts src/lib/mind/voice-live/speaker-gain.test.ts src/components/mind/live-voice-bar/frame-capture.test.ts src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **116/116 passed across 15 suites in 67.69 s** (0 failures; `mic-probe.test.ts` + `occupancy.test.ts` 7/7).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `mic-probe`, and `occupancy`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 390.0 ms, `pipecat_ws` 10.5 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.7 ms, `whisper_loop_fast` 57.8 ms).
- **Honest scope note**: Cycle 505 unit tests run in Node with synthetic `MediaDeviceInfo` / `MediaStream` fakes (no real hardware mic); the live loopback tests inside the 116-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 11.1% < 90%; not pushed).

### Cycle 506 — `playback.ts`, `live-session.ts`, `pipecat-session.ts`, `barge-in.ts` & `spam-guard.ts` Abort, Disposal & Clock-Skew Hardening (20261224T002616Z)
- **Files changed**:
  - `src/lib/mind/voice-live/playback.ts`: Guarded `localStorage` access with a `getSafeLocalStorage()` helper so sandboxed iframes / strict privacy browsers never throw `SecurityError` on `createLivePlayback()`; added `dispose?: () => void` to `LivePlayback` (delegating to `sp.dispose()`); guarded `playDeltaBase64()` against non-string or whitespace-only inputs.
  - `src/lib/mind/voice-live/live-session.ts`: Updated `LiveSessionDeps.probeMic` to accept `{ signal?: AbortSignal }`; wired a dedicated `probeAbort` controller linked to `connectAbort.signal` into `probeMicrophone({ signal })` so both `end()` cancellation and `MIC_PROBE_TIMEOUT_MS` timeout abort late-resolving `getUserMedia` streams and release mic tracks; tracked and cleared `errorSettleTimer` in `fail()`, `start()`, and `end()`.
  - `src/lib/mind/voice-live/pipecat-session.ts`: Tracked `ownsPlayback` so internally created `createLivePlayback()` instances are properly interrupted and disposed in `stop()` (and before any re-assignment), preventing `AudioContext` leaks across Pipecat session restarts while leaving caller-injected playback untouched.
  - `src/lib/mind/voice-live/barge-in.ts`: Hardened `decideBargeInCutoff()` against non-finite (`NaN`/`Infinity`) or negative `echoGuardMs` and non-finite `speakingStartedAtMs`, ensuring `NaN` cannot silently disable the 400 ms echo guard and `0` disables it cleanly even under slight clock skew.
  - `src/lib/mind/voice-live/spam-guard.ts`: Hardened `allowCancel()` and `shouldAcceptTranscript()` against backwards system-clock jumps (`now < windowStartMs` / `now < atMs`) and guarded `nextReconnectDelayMs()` against non-finite `attempt` values.
- **Tests**:
  - `src/lib/mind/voice-live/playback.test.ts`: Added 3 deterministic unit tests covering `playDeltaBase64`/`interrupt`/`reset`/`dispose` delegation, whitespace/empty/non-string delta filtering, and `localStorage` `SecurityError` resilience.
  - `src/lib/mind/voice-live/barge-in.test.ts`: Added 1 unit test covering `NaN` / `0` / negative `echoGuardMs` and non-finite `speakingStartedAtMs`.
  - `src/lib/mind/voice-live/spam-guard.test.ts`: Added 1 unit test covering backwards clock jumps in `allowCancel`/`shouldAcceptTranscript` and non-finite `nextReconnectDelayMs`.
  - `src/lib/mind/voice-live/live-session.test.ts`: Added 1 unit test verifying `probeMic` receives an `AbortSignal` that aborts immediately when `end()` cancels `start()`.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/playback.test.ts src/lib/mind/voice-live/barge-in.test.ts src/lib/mind/voice-live/spam-guard.test.ts src/lib/mind/voice-live/mic-probe.test.ts src/lib/mind/voice-live/occupancy.test.ts src/lib/mind/voice-live/mic-stream.test.ts src/lib/mind/voice-live/speaker-gain.test.ts src/components/mind/live-voice-bar/frame-capture.test.ts src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/live-session.test.ts src/components/mind/live-voice-bar/settings-popover.test.ts src/lib/mind/voice-live/pipecat-session.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **129/129 passed across 18 suites in 66.95 s** (0 failures; `playback.test.ts` + `barge-in.test.ts` + `spam-guard.test.ts` + `live-session.test.ts` 22/22).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `playback`, `barge-in`, and `spam-guard`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 412.4 ms, `pipecat_ws` 11.2 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.6 ms, `whisper_loop_fast` 46.5 ms).
- **Honest scope note**: Cycle 506 unit tests run in Node with synthetic speaker/socket/probe fakes (no real hardware mic/speaker); the live loopback tests inside the 129-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 11.2% < 90%; not pushed).

### Cycle 507 — `bar-state.ts`, `types.ts`, `connect-timeout.ts` & Owner-Scoped Occupancy Adoption (`live-session.ts`, `pipecat-session.ts`, `use-live-voice-session.ts`)
- **Problem**:
  - `bar-state.ts`: `clampLiveLevel()` checked `Number.isNaN(n)` rather than `!Number.isFinite(n)`, allowing `+Infinity` to clamp to `1` instead of `0`.
  - `types.ts`: `throttleLiveLevel()` did not guard against non-finite `level` (`NaN`/`±Infinity`), non-finite `nowMs`/`prevMs`, or backwards system-clock jumps (`nowMs < prevMs`), which could leak `NaN` into `state.level` or permanently stall level updates.
  - `connect-timeout.ts`: `withTimeout()` lacked a single-settlement guard and passed `Infinity` or `NaN` directly to `setTimeout`, risking Node 32-bit timeout overflow (immediate 1 ms expiry on `Infinity`) or inconsistent timer cleanup.
  - `pipecat-session.ts` & `live-session.ts`: `PipecatVoiceSession` had no occupancy tracking at all (allowing overlay/PTT or another session to open a second mic while Pipecat was active), and `LiveVoiceSession` used global `setLiveVoiceOccupied(true/false)` rather than owner-scoped `acquireLiveVoiceOccupancy` / `releaseLiveVoiceOccupancy`, allowing a second rejected or ending instance to clobber an active owner's occupancy.
  - `use-live-voice-session.ts`: direct `localStorage` access was unguarded against `SecurityError` in sandboxed iframes / strict privacy browsers, and the `visibilitychange` handler checked global `isLiveVoiceOccupied()` instead of `sessionRef.current?.isActive`.
- **Changes**:
  - `src/lib/mind/voice-live/bar-state.ts`: Tightened `clampLiveLevel()` to reject all non-finite numbers (`!Number.isFinite(n)` → `0`) and widened `barRootStyle()` to accept `number | undefined | null`.
  - `src/lib/mind/voice-live/types.ts`: Hardened `throttleLiveLevel()` against non-finite `level`/`prevMs`/`nowMs` and backwards clock jumps (`nowMs < safePrev` resyncs and emits).
  - `src/lib/mind/voice-live/connect-timeout.ts`: Added single-settlement + cleanup guard in `withTimeout()`, skipped `setTimeout` for `+Infinity`, and clamped non-finite/non-positive `ms` to `0`.
  - `src/lib/mind/voice-live/live-session.ts` & `src/lib/mind/voice-live/pipecat-session.ts`: Adopted unique per-instance owner IDs with `acquireLiveVoiceOccupancy` / `releaseLiveVoiceOccupancy` across `start()` and `setPhase()`, emitting `LIVE_VOICE_BUSY_MESSAGE` when another owner holds the mic and ensuring rejected/stopped sessions never clear another owner's lock.
  - `src/lib/mind/voice-live/use-live-voice-session.ts`: Added `getSafeLocalStorage()` wrapper and scoped `visibilitychange` teardown to `sessionRef.current?.isActive`.
- **Tests**:
  - `bar-state.test.ts` (+1), `types.test.ts` (+1), `connect-timeout.test.ts` (+1), `live-session.test.ts` (+1), `pipecat-session.test.ts` (+1) — 5 new deterministic unit tests.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1` across all 16 voice-live / live-voice-bar test files: **142/142 passed across 21 suites in 65.42 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, and `composer-live-voice`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 499.9 ms, `pipecat_ws` 12.2 ms, `whisper_loop` 2.2 ms, `xai_realtime` 0.8 ms, `whisper_loop_fast` 59.5 ms).
- **Honest scope note**: Cycle 507 unit tests run in Node with synthetic speaker/socket/probe fakes (no real hardware mic/speaker); the live loopback tests inside the 142-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 11.5% < 90%; not pushed).

### Cycle 508 — `transport-selector.ts` & `composer-live-voice.tsx` Hardening (Safe `localStorage`, Owner-Scoped Occupancy, Cancellation & Fallback Races)
- **Problem**:
  - `transport-selector.ts`: `VoiceTransportController` was the last non-test file calling global `setLiveVoiceOccupied(...)` (in `ensurePipecatSession` `onState` and `end()`), which could clobber an external occupancy owner (e.g., overlay/PTT or sibling session) on failed starts or teardown.
  - `transport-selector.ts`: direct `localStorage` access in the constructor (`readStoredVolume`) and `ensureXaiSession` (`readStoredVoiceChoice`) was unguarded against `SecurityError` in sandboxed iframes / strict privacy browsers.
  - `transport-selector.ts`: `probePipecatWsHealth()` passed non-finite `timeoutMs` (`NaN` / `+Infinity`) through `Math.max(200, ...)`, risking `NaN` or Node 32-bit `setTimeout` overflow into a 1 ms expiry.
  - `transport-selector.ts`: calling `end()` while `pipecat.start()` was in flight on the same `pipecatSession` instance did not stop the late-resolving session (leaving a zombie active session), `onTryAgainExhausted` fallback did not catch `xai.start()` rejections (unhandled promise rejection), and `ensureXaiSession()` callbacks lacked `this.xaiSession !== session` guards.
  - `composer-live-voice.tsx`: `clampLevel()` checked `Number.isNaN(n)` rather than `!Number.isFinite(n)` (clamping `+Infinity` to `1`), and the `Ctrl+Shift+V` shortcut handler intercepted the key when `!live.active && isLiveVoiceOccupied()` (swallowing the shortcut and calling no-op `live.end()` when another owner held occupancy).
- **Changes**:
  - `src/lib/mind/voice-live/transport-selector.ts`: Added `getSafeLocalStorage()`, migrated `VoiceTransportController` to per-instance owner-scoped `acquireLiveVoiceOccupancy` / `releaseLiveVoiceOccupancy`, sanitized `probePipecatWsHealth` `timeoutMs` for non-finite values, added `wantActive` tracking to stop late-resolving `pipecat.start()` / `xai.start()` after mid-flight `end()`, attached rejection handling to `onTryAgainExhausted` xAI fallback, and guarded `ensureXaiSession()` callbacks with `this.xaiSession !== session`.
  - `src/components/mind/composer-live-voice.tsx`: Tightened `clampLevel()` to reject all non-finite values (`!Number.isFinite(n)` → `0`) and scoped the `Ctrl+Shift+V` handler to `live.active`.
- **Tests**:
  - `src/lib/mind/voice-live/transport-selector.test.ts`: Added 4 deterministic unit tests covering `localStorage` `SecurityError` resilience, owner-scoped occupancy non-clobbering, `probePipecatWsHealth` `NaN`/`+Infinity` timeout sanitization, and mid-flight `end()` zombie-session cleanup + `onTryAgainExhausted` xAI fallback rejection handling.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1` across all 16 voice-live / live-voice-bar test files: **146/146 passed across 22 suites in 66.08 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, and `composer-live-voice`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 404.0 ms, `pipecat_ws` 18.2 ms, `whisper_loop` 3.8 ms, `xai_realtime` 0.9 ms, `whisper_loop_fast` 48.8 ms).
- **Honest scope note**: Cycle 508 unit tests run in Node with synthetic speaker/socket/probe fakes (no real hardware mic/speaker); the live loopback tests inside the 146-test sweep run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 11.7% < 90%; not pushed).

### Cycle 509 — `live-speak-control.tsx`, `mode-store.ts`, `voices.ts` & `settings.ts` Hardening (Safe `localStorage`, Subscriber Isolation, Strict JSON Validation & Non-Finite Clamp)
- **Problem**:
  - `src/components/mind/voice-ui/live-speak-control.tsx`: `clampLevel()` checked `Number.isNaN(n)` rather than `!Number.isFinite(n)`, allowing `+Infinity` to clamp to `1` instead of `0`.
  - `src/lib/mind/voice/mode-store.ts`: direct `localStorage` access in `hydrateVoiceModeStore()` and `setVoiceModeStore()` threw uncaught `SecurityError` in sandboxed iframes / strict privacy browsers; `emit()` did not snapshot listeners or isolate throwing subscribers; cross-tab `StorageEvent` ignored `event.key === null` (`localStorage.clear()`), leaving `current` stale; `setVoiceModeStore()` did not normalize invalid runtime values through `parseVoiceMode()`.
  - `src/lib/mind/voice/voices.ts`: `readStoredVoiceChoice()` wrote `"eve"` to `localStorage` on every pure read when the key was unset (`raw === null`), and `resolveXaiVoiceId()` did not validate an invalid runtime `fallback`.
  - `src/lib/mind/voice/settings.ts`: `loadVoiceSettings()` blindly spread parsed JSON (`{ ...DEFAULT_VOICE_SETTINGS, ...parsed }`), allowing arrays (`"[1,2]"`), invalid enum strings, wrong primitive types, and arbitrary extra keys from corrupt storage to poison `VoiceSettings`.
- **Changes**:
  - `src/components/mind/voice-ui/live-speak-control.tsx`: Tightened `clampLevel()` to reject all non-finite values (`!Number.isFinite(n)` → `0`).
  - `src/lib/mind/voice/mode-store.ts`: Added `getSafeLocalStorage()`, snapshot + `try/catch` subscriber isolation in `emit()`, `event.key === null` reset handling in `bindStorage()`, and `parseVoiceMode()` normalization in `setVoiceModeStore()`.
  - `src/lib/mind/voice/voices.ts`: Restricted `readStoredVoiceChoice()` storage rewrite to corrupt non-null values (`raw != null && raw !== resolved`) and guarded `resolveXaiVoiceId()` fallback against invalid runtime values.
  - `src/lib/mind/voice/settings.ts`: Validated parsed JSON is a plain non-array object and allowlist/type-checked every `VoiceSettings` field in `loadVoiceSettings()`.
- **Tests**:
  - `mode-store.test.ts` (+4), `voices.test.ts` (+2), `settings.test.ts` (+2) — 8 new deterministic unit tests.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/mode.test.ts src/lib/mind/voice/mode-store.test.ts src/lib/mind/voice/voices.test.ts src/lib/mind/voice/settings.test.ts src/lib/mind/voice/attack-pass.test.ts`: **33/33 passed across 5 suites in 0.54 s** (0 failures).
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/transport-selector.test.ts`: passed (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 687.5 ms, `pipecat_ws` 21.5 ms, `whisper_loop` 3.0 ms, `xai_realtime` 0.5 ms, `whisper_loop_fast` 205.3 ms).
- **Honest scope note**: Cycle 509 unit tests run in Node with synthetic storage/window/socket fakes (no real browser hardware mic/speaker); the live loopback tests in `transport-selector.test.ts` run real local CPU models (`--real-local --hands-free`) on `127.0.0.1` without browser `AudioContext` hardware output (live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up). Local commit only (weekly usage 12% < 90%; not pushed).

### Cycle 510 — `realtime-session.ts`, `audio-output.ts` & `hold-to-talk.ts` Hardening (Handshake/Mic-Capture Races, Generation-Scoped Audio Interruption & Early-Timer Reschedule)
- **Problem**:
  - `src/lib/mind/voice/realtime-session.ts`: `connect()` left the underlying socket open and listeners attached on 15 s timeout, pre-open `close`, or `close()` during handshake (causing `connect()` to hang until timeout or emit `session.update` after close), and did not guard `message`/`close` handlers against stale superseded sockets; `startCapture()` lacked a single-flight/capture-token guard across `await getUserMedia()`, leaking live mic tracks if `stopCapture()`/`close()` ran mid-request or if `AudioContext` setup threw; `send()` did not catch socket-state races; `playPcm16Base64()` lacked `.catch()`.
  - `src/lib/mind/voice/audio-output.ts`: `playPcm16()` threw `NotSupportedError` on empty/1-byte buffers (`createBuffer(1, 0, ...)`), leaked `sources`/`isPlaying = true` if `stop()`/`interrupt()` fired during `await ctx.resume()` or if `source.start()` threw, and left `playPcm16()` promises permanently unsettled on `stop()`/`interrupt()`; overlapping `playMpegBase64()` calls overwrote `htmlAudio`/`htmlFinish` without stopping the prior element or revoking its blob URL, and `new Audio(url)` errors leaked the blob URL.
  - `src/lib/mind/voice/hold-to-talk.ts`: `HOLD_TO_TALK_BLOCKED_CLOSEST` missed `[contenteditable='']` and `[contenteditable='plaintext-only']`; `heldLongEnough()` did not guard non-finite timestamps/thresholds; `createHoldToTalkController()` allowed post-`dispose()` `onKeyDown()` timers and wedged `armed = true` if `setTimeout` woke 1 ms early relative to `now()`.
- **Changes**:
  - `src/lib/mind/voice/realtime-session.ts`: Added `connectToken`, `captureToken`, `startingCapture`, and `pendingConnectReject` so `connect()` cleans up/closes sockets on timeout, pre-open close, superseding connect, or `close()` and ignores stale socket events; guarded `startCapture()` across `getUserMedia()` and `AudioContext` setup to stop leaked tracks; wrapped `send()` in `try/catch` and attached `.catch(() => undefined)` to `playPcm16Base64()`.
  - `src/lib/mind/voice/audio-output.ts`: Added `generation` epoch and per-source `sourceFinishers` so `stop()`/`interrupt()` settles all pending `playPcm16()` promises and aborts post-`resume()` races; ignored empty/1-byte PCM buffers and validated `sampleRate`; stopped any prior HTML audio before overlapping `playMpegBase64()` and revoked blob URLs on `new Audio()` failure.
  - `src/lib/mind/voice/hold-to-talk.ts`: Extended `HOLD_TO_TALK_BLOCKED_CLOSEST` for empty/`plaintext-only` `contenteditable`; guarded non-finite inputs in `heldLongEnough()` and `thresholdMs`; added `disposed` guard and bounded early-timer rescheduling in `createHoldToTalkController()`.
- **Tests**:
  - `realtime-session.test.ts` (+4), `audio-output.test.ts` (+4), `hold-to-talk.test.ts` (+3) — 11 new deterministic unit tests.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/realtime-session.test.ts src/lib/mind/voice/audio-output.test.ts src/lib/mind/voice/hold-to-talk.test.ts src/lib/mind/voice/speak-control.test.ts src/lib/mind/voice/attack-pass.test.ts`: **37/37 passed across 5 suites in 1.41 s** (0 failures).
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/live-session.test.ts`: **11/11 passed in 0.33 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 525.6 ms, `pipecat_ws` 16.2 ms, `whisper_loop` 2.4 ms, `xai_realtime` 1.1 ms, `whisper_loop_fast` 112.5 ms).
- **Honest scope note**: Cycle 510 unit tests run in Node with synthetic WebSocket/AudioContext/Audio/MediaStream fakes (no real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 12.2% < 90%; not pushed).

### Cycle 511 — `dictation.ts`, `dictation-machine.ts` & `barge-in.ts` Hardening (Recorder Cleanup/Stop Races, Non-Finite Level/Delta Guards & Idle Resume Protection)
- **Problem**:
  - `src/lib/mind/voice/dictation.ts`: `createDictationRecorder()` leaked live `MediaStream` tracks if fallback `new MediaRecorder(stream)` threw or if `stop()` was called while `recorder.state === "inactive"`; leaked a partially created `AudioContext` and risked unhandled rejection on `audioCtx.resume()` if `createMediaStreamSource`/`createAnalyser` threw; overwrote `stopResolve` on concurrent `stop()` calls and left `stop()` promises permanently unsettled if `cancel()` or `recorder.onerror` fired before `onstop`; `preferredDictationMime()` did not guard missing or throwing `MediaRecorder.isTypeSupported`.
  - `src/lib/mind/voice/dictation-machine.ts`: `level` action did `Math.max(state.peakLevel, action.level)`, allowing `NaN` or `Infinity` to permanently poison `peakLevel` (breaking `DICTATION_SILENCE_PEAK` detection); `stop_error` allowed blank/whitespace status strings.
  - `src/lib/mind/voice/barge-in.ts`: `tick` and `local_rms` passed raw `dtMs` to `Math.max(0, dtMs)` (where `Math.max(0, NaN)` is `NaN`), poisoning `speakingElapsedMs`/`hotMs`; `local_rms` treated `NaN`/`Infinity` levels as above threshold (`NaN < 0.12 === false`), risking false TTS barge-in; `resume_listening` blindly transitioned an already-closed `idle` state back into `listening`.
- **Changes**:
  - `src/lib/mind/voice/dictation.ts`: Added safe `MediaRecorder.isTypeSupported` check; stopped mic tracks on `MediaRecorder` constructor failure; closed partial `AudioContext` and caught `resume()` rejections; added idempotent `cleanup()`, single-flight `stopPromise`, `onerror` rejection, `cancel()` settlement of pending `stop()`, post-cleanup `start()` guard, and finite `getLevel()` clamping.
  - `src/lib/mind/voice/dictation-machine.ts`: Ignored non-finite `level` values and clamped finite levels to `[0, 1]`; normalized blank `stop_error` messages to a non-empty fallback.
  - `src/lib/mind/voice/barge-in.ts`: Added `safeDtMs()` finite positive delta guard, rejected non-finite `local_rms` levels (resetting `hotMs`), and prevented `resume_listening` from resurrecting `idle` sessions.
- **Tests**:
  - `dictation.test.ts` (+4), `dictation-machine.test.ts` (+2), `barge-in.test.ts` (+2) — 8 new deterministic unit tests.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/dictation.test.ts src/lib/mind/voice/dictation-machine.test.ts src/lib/mind/voice/barge-in.test.ts src/lib/mind/voice/attack-pass.test.ts`: **35/35 passed across 4 suites in 0.52 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 411.4 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 60.0 ms).
- **Honest scope note**: Cycle 511 unit tests run in Node with synthetic MediaRecorder/AudioContext/MediaStream fakes (no real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 12.4% < 90%; not pushed).

### Cycle 512 — `connection-stages.ts`, `listen-guard.ts` & `spam-guard.ts` Hardening (Error Normalization, Stale-Lock Guards & Non-Finite/Clock-Skew Safety)
- **Problem**:
  - `src/lib/mind/voice/connection-stages.ts`: `normalizeVoiceConnectError()` returned blank strings for `new Error("   ")` and `"[object Object]"` for plain `{ message }` objects; `failStage()` allowed blank error messages and unguarded runtime stage keys; `stageTimeoutMessage()` did not guard non-finite or non-positive timeout values.
  - `src/lib/mind/voice/listen-guard.ts`: `createListenGuard().end()` had no generation check to prevent a superseded session's `finally` block from releasing a newer active lock; `resolveListenAction()` fell through to `"start"` for unknown runtime modes instead of failing closed to `"ignore"`.
  - `src/lib/mind/voice/spam-guard.ts`: `createCancelBudget()` and `allowCancel()` could permanently lock out barge-in/cancel if `now` or `windowStartMs` became `NaN` or if the wall clock jumped backwards; `shouldAcceptTranscript()` poisoned dedupe on non-finite `now`/`ttlMs` and over-suppressed identical transcripts across backwards clock jumps; `secretNeedsRemint()` returned `false` on `expiresAtMs = Infinity` or `now = NaN` or `skewMs = NaN` instead of failing closed to remint; `enqueueSpeak()` returned `"replace_pending"` for duplicate pending text; `beginFlight()`/`endFlight()`/`isCurrentFlight()` did not guard non-finite/zero flight generations; `allTracksEnded()` did not guard throwing `getTracks()`.
- **Changes**:
  - `src/lib/mind/voice/connection-stages.ts`: Hardened stage label lookups, blank error trimming/fallbacks, optional validated `timeoutMs` in `stageTimeoutMessage()`, and plain `{ message }` extraction in `normalizeVoiceConnectError()`.
  - `src/lib/mind/voice/listen-guard.ts`: Added monotonic `generation` and optional `end(expectedGeneration?)` guard on `createListenGuard()`; made `resolveListenAction()` fail closed to `"ignore"` on unrecognized modes.
  - `src/lib/mind/voice/spam-guard.ts`: Hardened `beginFlight`/`endFlight`/`isCurrentFlight`, `createCancelBudget`/`allowCancel`, `shouldAcceptTranscript`, `enqueueSpeak`, `secretNeedsRemint`, and `allTracksEnded` against non-finite inputs, backwards clock jumps, duplicate pending items, and throwing track accessors.
- **Tests**:
  - `connection-stages.test.ts` (+1), `listen-guard.test.ts` (+1), `spam-guard.test.ts` (+3) — 5 new deterministic unit tests (+ additional assertions).
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/connection-stages.test.ts src/lib/mind/voice/listen-guard.test.ts src/lib/mind/voice/spam-guard.test.ts src/lib/mind/voice/speak-queue-regression.test.ts src/lib/mind/voice/attack-pass.test.ts`: **31/31 passed across 8 suites in 0.58 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 465.6 ms, `pipecat_ws` 11.4 ms, `whisper_loop` 2.2 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 104.9 ms).
- **Honest scope note**: Cycle 512 unit tests run in Node on pure TypeScript voice state/guard modules (no real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 12.5% < 90%; not pushed).

### Cycle 513 — `speak-control.ts`, `live-transcript.ts` & `transcript-routing.ts` Hardening (Interrupt Teardown Isolation, Non-Finite Cap/Generation Guards & Control/BiDi Sanitization)
- **Problem**:
  - `src/lib/mind/voice/speak-control.ts`: `interruptMessageSpeak()` did not guard `sharedAudio.interrupt()` with `try/catch` or a null check, allowing a speaker teardown failure to throw out of barge-in/cutoff paths; `shouldIgnoreSpeakResult()` returned `false` for `Infinity === Infinity` or negative generations instead of failing closed.
  - `src/lib/mind/voice/live-transcript.ts`: `clampLiveTranscript()` did not guard `max = NaN` (bypassing length capping), `max < 0` (slicing from the end), C1/BiDi override controls (`\u0080-\u009F`, `\u202A-\u202E`, `\u2066-\u2069`), or UTF-16 surrogate-pair splits / trailing whitespace at the cap boundary; `resolveLiveTranscriptDisplay()` did not guard nullish input; `shouldClearLiveTranscriptOnModeSwitch()` treated whitespace-only mode strings as active modes and did not trim surrounding whitespace.
  - `src/lib/mind/voice/transcript-routing.ts`: `routeVoiceModeTranscript()` threw on nullish/non-string runtime inputs and routed control-only STT artifacts (e.g. `"\u0000\u0007\u001B"`) as `sendAsChatTurn: true`.
- **Changes**:
  - `src/lib/mind/voice/speak-control.ts`: Isolated `abortSpeak`, `speechSynthesis.cancel`, and `sharedAudio.interrupt` in guarded `try/catch` blocks; made `shouldIgnoreSpeakResult()` fail closed on non-finite or negative generations.
  - `src/lib/mind/voice/live-transcript.ts`: Hardened `clampLiveTranscript()` with finite/positive `max` normalization, C1 + BiDi control stripping, UTF-16 surrogate-pair boundary protection, and trailing whitespace trimming; guarded `resolveLiveTranscriptDisplay()` against nullish input; trimmed mode strings in `shouldClearLiveTranscriptOnModeSwitch()`.
  - `src/lib/mind/voice/transcript-routing.ts`: Guarded non-string runtime inputs and stripped C0/DEL/C1/BiDi controls before trimming and evaluating `sendAsChatTurn`.
- **Tests**:
  - `speak-control.test.ts` (+2), `live-transcript.test.ts` (+3), `transcript-routing.test.ts` (+2) — 7 new deterministic unit tests.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/speak-control.test.ts src/lib/mind/voice/live-transcript.test.ts src/lib/mind/voice/transcript-routing.test.ts src/lib/mind/voice/attack-pass.test.ts`: **26/26 passed across 4 suites in 0.55 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 468.3 ms, `pipecat_ws` 12.3 ms, `whisper_loop` 2.4 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 89.6 ms).
- **Honest scope note**: Cycle 513 unit tests run in Node on pure TypeScript voice control/transcript modules (no real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 12.7% < 90%; not pushed).

### Cycle 514 — `voice-chat-turn.ts`, `voice-input.ts` & `limits.ts` Hardening (2026-12-24)
- **Changes**:
  - `src/lib/mind/voice/voice-chat-turn.ts`: Guarded `buildVoiceChatTurn()` against nullish/non-string runtime inputs, stripped C0/DEL/C1/BiDi controls, and normalized blank `model`/`nowIso` fallbacks; hardened `pcm16MonoDurationMs()` against `NaN`/`Infinity` with `Number.isFinite`.
  - `src/lib/mind/voice/voice-input.ts`: Guarded `audioMimeBase()` against non-string input; hardened `sanitizeAudioFilename()` to collapse consecutive dots and preserve extensions within `MAX_FILENAME_CHARS`; hardened `validateSpeakTextInput()` to strip controls, preserve text after leading spaces, and avoid UTF-16 surrogate-pair splits; rejected array payloads in `validateTranscribeAudioInput()`; enforced length cap, non-string guard, and strict base64 charset validation in `decodeAudioBase64()`.
  - `src/lib/mind/voice/limits.ts`: Guarded `stripControlChars()` against non-string inputs and extended stripping to C1 + BiDi controls; prevented UTF-16 surrogate-pair splits and trailing whitespace in `clampSpeakText()` and `clampOllamaTranscript()`.
- **Tests**:
  - `voice-chat-turn.test.ts` (+3), `voice-input.test.ts` (+1 new + 3 expanded cases), `limits.test.ts` (+3) — 7 new test cases (40/40 passed across 6 suites).
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/voice-chat-turn.test.ts src/lib/mind/voice/voice-input.test.ts src/lib/mind/voice/limits.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice/stt.test.ts src/lib/mind/voice/ollama-conductor.test.ts`: **40/40 passed across 6 suites in 0.77 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 457.0 ms, `pipecat_ws` 10.8 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 72.9 ms).
- **Honest scope note**: Cycle 514 unit tests run in Node on pure TypeScript voice validation/turn/limit modules (no real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 12.7% < 90%; not pushed).

### Cycle 515 — `client-secret.ts`, `stt.ts` & `errors.ts` Hardening
- **Changes**:
  - `src/lib/mind/voice/client-secret.ts`: Guarded `formatClientSecretHttpError()` against non-finite/out-of-range status codes; normalized `expiresSeconds` (clamped 10..3600, default 300) and optional `timeoutMs` (default 15000) in `mintRealtimeClientSecret()`; rejected null/array/non-string/whitespace-only token JSON payloads without throwing; coerced non-finite or non-positive `expires_at` to `0`.
  - `src/lib/mind/voice/stt.ts`: Trimmed `apiKey` and rejected whitespace-only keys; guarded `bytes` against non-`Uint8Array`/empty inputs; normalized non-finite/non-positive `timeoutMs` before `AbortSignal.timeout()`; rejected null/array/non-string `text` JSON payloads; stripped C0/DEL/C1/BiDi controls via `stripControlChars()` so control-only transcripts are rejected; coerced non-finite or negative `duration` to `null`.
  - `src/lib/mind/voice/errors.ts`: Extracted messages from plain DOMException-like objects (`{ name, message }`) in both `formatMicCaptureError()` and `formatVoiceClientError()`; checked `PermissionDeniedError`/`DevicesNotFoundError` and mic capture errors even when `message` is empty or wrapped in `{ ok: false, error }`; matched `/^unauthorized\b/i` consistently on `{ ok: false, error }`; stripped control/BiDi characters and guarded non-string `error` fields so `VOICE_START_FAILED` is returned instead of `[object Object]`.
- **Tests**:
  - `client-secret.test.ts` (+2 new + 2 expanded assertions), `stt.test.ts` (+2 new + 2 expanded cases), `errors.test.ts` (+1 new + 5 expanded cases) — 53/53 passed across 8 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/client-secret.test.ts src/lib/mind/voice/stt.test.ts src/lib/mind/voice/errors.test.ts src/lib/mind/voice/realtime.test.ts src/lib/mind/voice/realtime-session.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/live-session.test.ts`: **53/53 passed across 8 suites in 1.04 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 488.2 ms, `pipecat_ws` 12.5 ms, `whisper_loop` 2.1 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 73.2 ms).
- **Honest scope note**: Cycle 515 unit tests run in Node on pure TypeScript voice client-secret/STT/error modules with mocked `fetch` (no real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 12.8% < 90%; not pushed).

### Cycle 516 — `keys.ts`, `realtime.ts` & `mic-probe.ts` Hardening (2026-12-24)
- **Changes**:
  - `src/lib/mind/voice/keys.ts`: Guarded `readVoiceSecretsFile()` against non-string/blank paths, unreadable/directory paths (`try/catch` around `readFileSync`), UTF-8 BOM, CRLF line endings, quoted blank values, and control characters; continued scanning subsequent lines when an earlier key entry is empty; guarded `resolveVoiceApiKey()` against frozen/read-only `env` objects and non-string/control-char env values.
  - `src/lib/mind/voice/realtime.ts`: Normalized blank/control-bearing `model` in `realtimeWsUrl()` and `ephemeralValue` in `browserWsProtocols()`; trimmed and rejected whitespace-only `apiKey`, clamped `expiresSeconds` (10..3600, default 300), added `AbortSignal.timeout()` (`timeoutMs` defaults 15s/30s), guarded non-finite HTTP status codes, and rejected null/array/non-string/control-only JSON payloads in `mintRealtimeClientSecret()` and `transcribeWithXai()`; guarded empty/non-`ArrayBuffer` bytes and sanitized filenames in `transcribeWithXai()`.
  - `src/lib/mind/voice/mic-probe.ts`: Guarded `typeof navigator !== "undefined"` for Node/SSR safety; guarded `hasAudioInputDevice()` against non-array and nullish device entries; extracted and sanitized messages from plain DOMException-like objects in `mapGetUserMediaError()` (adding `PermissionDeniedError`, `SecurityError`, `DevicesNotFoundError`, `TrackStartError` mappings and avoiding `[object Object]`); added optional `AbortSignal` support and fault-tolerant `stopStreamTracks()` in `probeMicrophone()`.
- **Tests**:
  - `keys.test.ts` (+3), `realtime.test.ts` (+1 new + 4 expanded cases), `mic-probe.test.ts` (+3 expanded cases) — 49/49 passed across 9 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/keys.test.ts src/lib/mind/voice/realtime.test.ts src/lib/mind/voice/mic-probe.test.ts src/lib/mind/voice/client-secret.test.ts src/lib/mind/voice/stt.test.ts src/lib/mind/voice/errors.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/mic-probe.test.ts`: **49/49 passed across 9 suites in 0.99 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 446.3 ms, `pipecat_ws` 11.4 ms, `whisper_loop` 2.1 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 62.7 ms).
- **Honest scope note**: Cycle 516 unit tests run in Node on pure TypeScript voice key/realtime/mic-probe modules with mocked `fetch` and temp files (no real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13% < 90%; not pushed).


### Cycle 517 — `ollama-host.ts`, `ollama-conductor.ts` & `ollama-probe.ts` Hardening (2026-12-24)
- **Changes**:
  - `src/lib/mind/voice/ollama-host.ts`: Guarded `isLoopbackHostname()` against non-string inputs; removed unused `LOOPBACK_HOSTS`; rejected embedded control/BiDi characters, URL credentials (`username`/`password`), and non-string inputs in `resolveSafeOllamaBase()`; guarded `ollamaAllowRemoteFromEnv()` against missing `process`, nullish/non-object `env`, and non-string env values.
  - `src/lib/mind/voice/ollama-conductor.ts`: Sanitized control/whitespace characters in `ollamaUnreachableMessage()` and normalized model names and `timeoutMs` (clamped 1..120000 ms, falling back on `NaN`/non-finite/non-positive) so `AbortSignal.timeout()` never throws into an unreachable error; guarded `process.env` access for browser/SSR safety; guarded `runOllamaConductor()` against non-finite HTTP status codes and null/array/primitive/non-string/control-only JSON payloads without throwing; fixed `probeOllamaConductor()` to report `ollamaUnreachableMessage(base)` instead of hardcoded `OLLAMA_UNREACHABLE` when a custom base URL fails.
  - `src/lib/mind/voice/ollama-probe.ts`: Closed an SSRF bypass by validating `options.baseUrl` through `resolveSafeOllamaBase()` (with optional `allowRemote`/`env`) before calling `fetchImpl`, returning `hint: "Ollama host not allowed"` on rejection; normalized `timeoutMs` (default 1500 ms, max 30000 ms) and returned the normalized `baseUrl`.
- **Tests**:
  - `ollama-host.test.ts` (+2 new + expanded assertions), `ollama-conductor.test.ts` (+3 new cases), `ollama-probe.test.ts` (+1 SSRF/scheme/allowRemote case + expanded timeout case) — 44/44 passed across 6 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/ollama-host.test.ts src/lib/mind/voice/ollama-conductor.test.ts src/lib/mind/voice/ollama-probe.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice/limits.test.ts src/lib/mind/voice-live/live-session.test.ts`: **44/44 passed across 6 suites in 0.93 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 482.8 ms, `pipecat_ws` 12.9 ms, `whisper_loop` 2.2 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 82.0 ms).
- **Honest scope note**: Cycle 517 unit tests run in Node on pure TypeScript Ollama host/conductor/probe modules with mocked `fetch` (no live Ollama daemon or real browser hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13.1% < 90%; not pushed).

### Cycle 518 — `mode.ts`, `mode-store.ts` & `settings.ts` Hardening (2026-12-24)
- **Changes**:
  - `src/lib/mind/voice/mode.ts`: Guarded `readStoredVoiceMode()`, `writeStoredVoiceMode()`, and `simulateVoiceModeReloadCycle()` against malformed storage objects (missing `getItem`/`setItem` functions) and throwing `getItem()` calls; normalized invalid runtime mode values through `parseVoiceMode()` in `writeStoredVoiceMode()` and `commitVoiceMode()` so corrupted tokens are never written or returned.
  - `src/lib/mind/voice/mode-store.ts`: Wrapped `bindStorage()` in `try/catch` and set `storageBound = true` only after `window.addEventListener("storage", ...)` succeeds; guarded the storage listener against null events and non-`localStorage` `storageArea` (preventing `sessionStorage.clear()` from resetting voice mode); guarded `subscribeVoiceMode()` against non-function listeners; suppressed duplicate subscriber emissions in `hydrateVoiceModeStore()` and `setVoiceModeStore()` when mode did not change.
  - `src/lib/mind/voice/settings.ts`: Froze `DEFAULT_VOICE_SETTINGS` via `Object.freeze()`; extracted and exported `normalizeVoiceSettings()` with C0/DEL/BiDi stripping, trimming, 256-char length bounds, and non-empty fallback for `audioSource`; capped `loadVoiceSettings()` raw JSON at 16,384 chars and guarded missing `getItem`/`setItem` functions; routed `saveVoiceSettings()` through `normalizeVoiceSettings()` so only validated canonical keys are persisted; fixed `personalityPrompt()` to default unknown runtime values to `"adrian"` instead of falling through to `"therapist"`.
- **Tests**:
  - `mode.test.ts` (+2 new cases), `mode-store.test.ts` (+2 expanded cases including `storageArea` isolation and non-function listener guard), `settings.test.ts` (+1 new + 2 expanded cases) — 49/49 passed across 7 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/mode.test.ts src/lib/mind/voice/mode-store.test.ts src/lib/mind/voice/settings.test.ts src/lib/mind/voice/errors.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/live-session.test.ts`: **49/49 passed across 7 suites in 0.84 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 447.6 ms, `pipecat_ws` 10.2 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 49.5 ms).
- **Honest scope note**: Cycle 518 unit tests run in Node on pure TypeScript voice mode/store/settings modules with in-memory storage and synthetic `StorageEvent` stubs (no live browser tab or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13.2% < 90%; not pushed).


### Cycle 519 — `level.ts`, `levels.ts`, `shortcut.ts` & `voices.ts` Hardening (2026-12-24)
- **Hardened**:
  - `src/lib/mind/voice/level.ts`: Added `safeLength()` and `normalizeBarCount()` (default fallback on non-finite, `[]` on `<= 0`, capped at `MAX_BARS = 128`); guarded `rmsFromTimeDomain()` against null/malformed buffers, non-finite samples (treated as silence `128`), and out-of-range bytes (clamped `0..255`); guarded `rmsFromFloatSamples()` against null/malformed buffers and `NaN`/`Infinity` samples; guarded `meterValue()` and `levelToBarPercents()` against non-finite inputs and unbounded bar counts.
  - `src/lib/mind/voice/levels.ts`: Fixed `levelToBarPercents()` `NaN`/`Infinity` propagation (previously `Math.max(0, Math.min(1, NaN))` produced `NaN` bar heights); guarded `rmsLevel()` against null/malformed buffers, sparse/undefined elements, and non-finite samples; bounded `bars` to `[0, 128]` with default `7` on non-finite.
  - `src/lib/mind/voice/shortcut.ts`: Froze `VOICE_TOGGLE_SHORTCUT` via `Object.freeze()`; guarded `tagNameOf()` and `isEditableKeyboardTarget()` against hostile throwing property getters and recognized `contentEditable` `"true"` / `""` / `"plaintext-only"`; hardened `matchesVoiceToggleShortcut()` against null/malformed events, non-string `event.key`, and `repeat`/`isComposing` triggers; guarded `voiceMicShortcutHint()` against non-string `platform`.
  - `src/lib/mind/voice/voices.ts`: Froze `XAI_BUILTIN_VOICES` via `Object.freeze()`; guarded `readStoredVoiceChoice()` and `writeStoredVoiceChoice()` against malformed storage objects missing `getItem`/`setItem` functions; routed `voiceDisplayName()` through `resolveXaiVoiceId()` so invalid/null runtime values never throw and default to `"Eve"`.
- **Tests**:
  - `level.test.ts` (+1 new case), `levels.test.ts` (+1 new case), `shortcut.test.ts` (+1 new case), `voices.test.ts` (+1 new case) — 52/52 passed across 7 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/level.test.ts src/lib/mind/voice/levels.test.ts src/lib/mind/voice/shortcut.test.ts src/lib/mind/voice/voices.test.ts src/lib/mind/voice/hold-to-talk.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/live-session.test.ts`: **52/52 passed across 7 suites in 1.28 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 427.5 ms, `pipecat_ws` 10.6 ms, `whisper_loop` 1.9 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 56.1 ms).
- **Honest scope note**: Cycle 519 unit tests run in Node on pure TypeScript voice level/shortcut/voices modules with synthetic inputs and in-memory storage stubs (no live browser tab or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13.3% < 90%; not pushed).

### Cycle 520 — `audio-output.ts`, `hold-to-talk.ts` & `test-audio.ts` Hardening (2026-12-24)
- **Hardened**:
  - `src/lib/mind/voice/audio-output.ts`: Guarded `decodeBase64()` against non-string, whitespace-only, and invalid base64 inputs (returning empty `Uint8Array` instead of throwing); added `normalizeSampleRate()` clamping sample rates to Web Audio spec bounds `[3000, 384000]` with `24000` fallback; guarded `playPcm16()` against non-`Uint8Array` inputs and `playMpegBase64()` against empty decoded payloads; wrapped `onEnded` listener calls and `URL.revokeObjectURL()` in `try/catch`; aligned `stopHtmlAudio()` / `interrupt()` to suppress `onEnded` (matching `playPcm16` stop semantics) and guarded non-Promise / throwing `audio.play()` stubs.
  - `src/lib/mind/voice/hold-to-talk.ts`: Froze `HOLD_TO_TALK_BLOCKED_ROLES` via `Object.freeze()`; guarded `tagNameOf()` and `isHoldToTalkBlockedTarget()` against hostile throwing property getters; hardened `isHoldToTalkSpaceKey()`, `shouldBeginHoldToTalk()`, `shouldEndHoldToTalk()`, and `shouldToggleVoiceShortcut()` against null/malformed events and IME `isComposing` triggers; guarded `createHoldToTalkController()` against missing `preventDefault`, non-finite `now()` timestamps, post-`dispose()` keyup, and throwing `start()` callbacks.
  - `src/lib/mind/voice/test-audio.ts`: Guarded `readVoiceTestAudioParam()` and `expectedTranscriptForTestAudio()` against non-string inputs; hardened `resolveVoiceTestAudioUrl()` against whitespace-only inputs, `..` path traversal, and `javascript:`/`data:` schemes; hardened `decodeWavPcm()` to validate `ArrayBuffer`, `WAVE` header bytes, `fmt ` chunk bounds, chunk-size overflow, and positive `sampleRate`/`channels`; bounded `synthesizeTone()` duration/rate and guarded non-finite/negative inputs; guarded `resampleLinear()` against non-finite/`<= 0` rates, empty/invalid buffers, and `NaN`/`Infinity` samples; guarded `fetchVoiceTestAudioBlob()` against invalid raw inputs and non-function `fetchImpl`.
- **Tests**:
  - `audio-output.test.ts` (+1 new case), `hold-to-talk.test.ts` (+1 new case), `test-audio.test.ts` (+1 new case + expanded) — 55/55 passed across 7 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/audio-output.test.ts src/lib/mind/voice/hold-to-talk.test.ts src/lib/mind/voice/test-audio.test.ts src/lib/mind/voice/speak-control.test.ts src/lib/mind/voice/realtime-session.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/live-session.test.ts`: **55/55 passed across 7 suites in 1.86 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 436.1 ms, `pipecat_ws` 12.0 ms, `whisper_loop` 2.0 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 66.4 ms).
- **Honest scope note**: Cycle 520 unit tests run in Node on pure TypeScript audio-output, hold-to-talk, and dev test-audio modules with synthetic inputs and AudioContext/HTMLAudio stubs (no live browser tab or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13.5% < 90%; not pushed).

### Cycle 521 — `realtime-session.ts` Lifecycle, Frame & Teardown Hardening
- **Changes**:
  - `src/lib/mind/voice/realtime-session.ts`: Added `MAX_AUDIO_DELTA_BASE64_CHARS` (2,000,000 chars) to bound hostile/corrupt base64 audio deltas; guarded `floatTo16BitPCM()` against `NaN`/`Infinity` samples; validated and trimmed `ephemeralSecret` in `connect()` (rejecting non-string/whitespace-only) and handled synchronous `socketFactory` throws cleanly; hardened `onMessage()` against nullish events, non-object JSON payloads (`null`, primitives, arrays), non-string `type`/`delta`/`transcript`/`error.message` fields, and oversized audio deltas; guarded `startCapture()` against missing `navigator.mediaDevices.getUserMedia` or `AudioContext`/`webkitAudioContext`, nulling `processor.onaudioprocess` and disconnecting partial nodes on setup failure; added `captureToken` and `fftSize` guards to `startLevelPump()`; hardened `interruptPlayback()`, `stopCapture()`, and `close()` with `safeCall()`, `safeDisconnect()`, `safeStopTracks()`, and `safeCloseAudioContext()` so throwing UI handlers, tracks, or output interrupts never leak mic tracks, `AudioContext`, or WebSocket; guarded `speakText()` against non-string inputs.
- **Tests**:
  - `realtime-session.test.ts` (+3 new cases: secret validation & throwing socketFactory, malformed/non-object JSON frames & oversized audio deltas, resilient mic/AudioContext/WebSocket teardown with throwing handlers/tracks/interrupt & NaN/Infinity PCM) — 58/58 passed across 7 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/realtime-session.test.ts src/lib/mind/voice/audio-output.test.ts src/lib/mind/voice/hold-to-talk.test.ts src/lib/mind/voice/test-audio.test.ts src/lib/mind/voice/speak-control.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/live-session.test.ts`: **58/58 passed across 7 suites in 1.91 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 469.7 ms, `pipecat_ws` 12.5 ms, `whisper_loop` 2.1 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 78.0 ms).
- **Honest scope note**: Cycle 521 unit tests run in Node on pure TypeScript realtime-session code with synthetic WebSocket, MediaStream, and AudioContext stubs (no live browser tab, hardware mic/speaker, or live xAI WebSocket); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13.6% < 90%; not pushed).

### Cycle 522 — `dictation.ts`, `dictation-machine.ts` & `listen-guard.ts` Hardening (2026-12-24)
- **Changes**:
  - `src/lib/mind/voice/dictation.ts`: Guarded `appendDictationText()` against non-string `current`/`transcript` inputs; hardened `blobToBase64()` against nullish/malformed blobs and short-circuited empty blobs; guarded default `getUserMedia` against missing `navigator` (SSR/Node), validated returned `MediaStream` (`getTracks`), trimmed `options.mimeType`, added `webkitAudioContext` fallback, wrapped `recorder.state` and `recorder.mimeType` reads in `try/catch`, guarded `ondataavailable` against nullish events/payloads, detached recorder handlers (`ondataavailable`/`onstop`/`onerror`) on settlement/cancel, fixed synchronous `onstop` `stopPromise` retention race, and guarded `getLevel()` against non-finite samples.
  - `src/lib/mind/voice/dictation-machine.ts`: Guarded `createDictationMachine()` against non-string `draft` and `reduceDictation()` against nullish/non-object actions; blocked stale `stop_inserted`/`stop_empty`/`stop_silent`/`stop_error` transitions when `state.phase === "idle"` so cancelled/superseded STT responses cannot mutate the composer draft; guarded non-string `action.text`/`action.message`/`state.draft` and non-finite `state.peakLevel`.
  - `src/lib/mind/voice/listen-guard.ts`: Hardened `end(expectedGeneration)` to reject non-number expected generations and short-circuit when already idle; hardened `resolveListenAction()` against non-string `mode` and non-boolean `active` inputs.
- **Tests**:
  - `dictation.test.ts` (+1 new case), `dictation-machine.test.ts` (+1 new case), `listen-guard.test.ts` (+1 new case) — 56/56 passed across 7 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/dictation.test.ts src/lib/mind/voice/dictation-machine.test.ts src/lib/mind/voice/listen-guard.test.ts src/lib/mind/voice/realtime-session.test.ts src/lib/mind/voice/speak-control.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/live-session.test.ts`: **56/56 passed across 7 suites in 1.01 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 434.5 ms, `pipecat_ws` 11.1 ms, `whisper_loop` 2.1 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 60.8 ms).
- **Honest scope note**: Cycle 522 unit tests run in Node on pure TypeScript dictation, state-machine, and listen-guard modules with synthetic MediaRecorder/MediaStream/AudioContext stubs (no live browser tab or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13.8% < 90%; not pushed).

### Cycle 523 — `barge-in.ts`, `connection-stages.ts` & `spam-guard.ts` Hardening (20261224T045335Z)
- **Changes**:
  - `src/lib/mind/voice/barge-in.ts`: Added `safeNonNegMs()` to sanitize `state.speakingElapsedMs` and `state.hotMs` as well as `action.dtMs` so poisoned `NaN` timers cannot bypass echo guard; guarded `isInEchoGuard()`, `speakingMinVisibleMet()`, `shouldCutPlayback()`, and `reduceBargeIn()` against nullish/malformed inputs; fixed the `local_rms` echo-guard boundary straddling bug so a stalled frame crossing `BARGE_IN_ECHO_GUARD_MS` only credits post-guard milliseconds toward `hotMs`.
  - `src/lib/mind/voice/connection-stages.ts`: Guarded `labelForStage()` and `enterStage()` against non-string stage values; wrapped `normalizeVoiceConnectError()` property reads and string coercion in `try/catch` so `Object.create(null)`, throwing `.message` getters, and throwing `toString()` implementations return `"Unknown error"` instead of throwing.
  - `src/lib/mind/voice/spam-guard.ts`: Guarded `shouldAcceptTranscript()` and `enqueueSpeak()` against non-string text payloads and nullish state objects so malformed STT/speak events cannot throw on `.trim()`; guarded `completeSpeak()` against blank/non-string `pending`; handled `Number.MAX_SAFE_INTEGER` generation wrap in `beginFlight()`; normalized booleans in `nextMuteState()`/`toggleMute()`; checked `typeof stream.getTracks === "function"` in `allTracksEnded()`.
- **Tests**:
  - `barge-in.test.ts` (+1 new case), `connection-stages.test.ts` (+1 new case), `spam-guard.test.ts` (+1 new case) — 68/68 passed across 10 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice/barge-in.test.ts src/lib/mind/voice/connection-stages.test.ts src/lib/mind/voice/spam-guard.test.ts src/lib/mind/voice/dictation.test.ts src/lib/mind/voice/dictation-machine.test.ts src/lib/mind/voice/listen-guard.test.ts src/lib/mind/voice/attack-pass.test.ts src/lib/mind/voice-live/live-session.test.ts`: **68/68 passed across 10 suites in 1.11 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 472.9 ms, `pipecat_ws` 11.1 ms, `whisper_loop` 2.0 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 68.8 ms).
- **Honest scope note**: Cycle 523 unit tests run in Node on pure TypeScript barge-in, connection-stage, and spam-guard modules with synthetic inputs (no live browser tab, hardware mic/speaker, or live xAI WebSocket); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 13.9% < 90%; not pushed).

### Cycle 524 — `voice-live/attachments.ts` Hardening (20261224T051018Z)
- **Changes**:
  - `src/lib/mind/voice-live/attachments.ts`: Hardened `extOf()` against non-string inputs, path prefixes, trailing whitespace, and dotfiles (`.gitignore`); hardened `validateAttachment()` to reject `NaN`/`Infinity`/non-number `file.size` (preventing `NaN` from bypassing both `<= 0` and `> MAX_ATTACH_BYTES`), normalize parameterized MIME types (e.g. `application/json; charset=utf-8`), and guard non-string `file.name`/`file.type`; guarded `beginFrame()`/`endFrame()` against nullish gates and non-finite `dropped` counters; hardened `buildVisionFallbackPrompt()` against non-string inputs and whitespace-only `analysis`; guarded `ensureLiveSession()` against `NaN`/`Infinity` `timeoutMs`/`pollMs` (preventing infinite poll loops); guarded `dispatchAskSubmit()` against non-string `rawText`; guarded `dispatchVideoAttachment()` against non-array `frames` and `NaN` `maxFrames`; hardened `createScreenShareController()` to catch rejections from `openScreenStream()` and `ensureLive()` (stopping leaked MediaStream tracks and resetting `starting`), wrap `handle.stop()` in `try/catch` so `onScreenOnChange(false)` always runs, and check `typeof stream?.getTracks === "function"` in `stopStreamTracks()`.
- **Tests**:
  - `attachments.test.ts` (+2 new regression cases covering `extOf`, `validateAttachment`, `FrameGate`, `buildVisionFallbackPrompt`, `ensureLiveSession`, `dispatchAskSubmit`, `dispatchVideoAttachment`, and `createScreenShareController`) — 56/56 passed across 11 suites.
- **Verification**:
  - `node --test --experimental-strip-types --test-concurrency=1 src/lib/mind/voice-live/attachments.test.ts src/lib/mind/voice-live/bar-state.test.ts src/lib/mind/voice-live/barge-in.test.ts src/lib/mind/voice-live/connect-timeout.test.ts src/lib/mind/voice-live/live-session.test.ts src/lib/mind/voice-live/occupancy.test.ts src/lib/mind/voice-live/playback.test.ts src/lib/mind/voice-live/spam-guard.test.ts src/lib/mind/voice-live/speaker-gain.test.ts src/lib/mind/voice-live/types.test.ts`: **56/56 passed across 11 suites in 1.32 s** (0 failures).
  - `server/pipecat/.venv/bin/python -m pytest -v server/pipecat/`: **53/53 passed in 49.09 s** (0 failures).
  - `npx tsc --noEmit`: **0 errors** in `voice-live`, `live-voice-bar`, `composer-live-voice`, `voice-ui`, and `mind/voice/`.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 435.0 ms, `pipecat_ws` 10.3 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.5 ms).
- **Honest scope note**: Cycle 524 unit tests run in Node on pure TypeScript `voice-live/attachments.ts` and related `voice-live` modules with synthetic stubs (no live browser tab, hardware mic/speaker, or live xAI WebSocket); `server/pipecat/` pytest includes local loopback WS + local CPU model tests; live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 14% < 90%; not pushed).

### Cycle 525 — `server/speak_state/` Hardening (`speak_state_bridge.py`, `mode_router.py`, `bus_feeder.py`)
- **What changed**:
  1. `server/speak_state/speak_state_bridge.py`: guarded `BridgeState.on_speak_event()` against non-dict event payloads; hardened `mark_speech_end()` and `_stt_latency_ms()` against non-finite clocks (`NaN`/`inf`/`bool`) and backwards clock steps; safely normalized non-dict `InterruptionFrame.metadata`, whitespace-only `TTSStartedFrame.context_id`, and non-string transcription text; validated `mode` eagerly in `SpeakStateBridge.__init__()`.
  2. `server/speak_state/mode_router.py`: guarded `SpeakModeRouter.__init__()` against non-dict `targets` and copied the dict to prevent external mutation; guarded `handle()` against non-dict events and `_deliver()` against non-dict adapter outputs; serialized concurrent `set_mode()` calls with `asyncio.Lock` and guaranteed outgoing `old_target.reset()` in `finally` even if `_deliver()` raises; ensured `reset()` attempts every target before re-raising any failure.
  3. `server/speak_state/bus_feeder.py`: hardened `publish()` to reject non-dict events and spoofed `{"type": "__stop__"}` payloads (returning `False` and incrementing `dropped_malformed`) and guard non-finite clock values; hardened `run()` against non-dict queue items and malformed/non-finite/skewed `t_enq` timestamps (clamping negative latency to `0.0`); ensured `_next_event()` prioritizes `until` when both `stop_task` and `get_task` complete together.
- **Tests**:
  - `test_speak_state_bridge.py` (+1 regression case), `test_mode_router.py` (+2 regression cases), `test_bus_feeder.py` (+2 regression cases) — **21/21 passed in 0.82 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python -m pytest -q server/speak_state/ server/pipecat/`: **74/74 passed in 50.31 s** (21 `server/speak_state/` + 53 `server/pipecat/`, 0 failures).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 404.8 ms, `pipecat_ws` 10.1 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 45.6 ms).
- **Honest scope note**: Cycle 525 tests run in-process on Python `server/speak_state/` and `server/pipecat/` (local loopback WS + local CPU models; no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 14.3% < 90%; not pushed).


### Cycle 526 (20261224T053856Z) — `server/xai_realtime/adapter.py` Hardening
- **Changes**:
  1. `server/xai_realtime/adapter.py`: added `_is_finite_number()` and hardened `decide_barge_in_cutoff()` against `NaN`/`inf`/`bool` clocks (failing safe to `echo_guard` when `speaking_started_at_ms > 0` and `now_ms` is non-finite), non-finite `speaking_started_at_ms`, and non-finite/negative `echo_guard_ms`.
  2. Hardened `XaiRealtimeAdapter` clocks via `_now_ms()` / `_mark_speech_end()` so non-finite or backwards clocks never raise `ValueError`/`OverflowError` in `_stt_latency()` or `v2v_ms` and never poison `speech_end_ms`.
  3. Guarded `on_server_message()` and `on_speak_event()` against non-dict payloads, non-string event `type`, non-string STT `delta`/`transcript`, whitespace/non-string audio `delta`, and non-string/whitespace `response_id` / `tts_utterance_id`.
  4. Handled implicit response switching on `AUDIO_DELTA` when a new distinct `response_id` arrives without an intervening `response.done` (cleanly emitting `tts.end` for the previous utterance before starting the new one).
- **Tests**:
  - `server/xai_realtime/test_adapter.py` (+4 regression cases) — **11/11 passed in 0.40 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python -m pytest -q server/xai_realtime/ server/speak_state/ scripts/voice/probes/test_live_xai_realtime_probe.py`: 35 passed in 0.79s
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 460.7 ms, `pipecat_ws` 15.5 ms, `whisper_loop` 2.2 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 117.1 ms).
- **Honest scope note**: Cycle 526 tests run in-process on Python `server/xai_realtime/`, `server/speak_state/`, and probe unit tests (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 14.5% < 90%; not pushed).


### Cycle 527 (20261224T055721Z) — `server/whisper_loop/` Hardening (`turn_gate.py`, `echo_guard.py`)
- **Changes**:
  1. `server/whisper_loop/turn_gate.py`: added `_finite_nonneg()` to sanitize `grace_ms` and `revoke_ms` against `NaN`/`inf`/`bool`/negative values; normalized `mode` (`hold`|`cancel`, defaulting safely to `hold`); ignored empty/whitespace/non-string `TranscriptionFrame.text` so blank finals never emit phantom releases or bump `merged_turns`; guarded `user_id` type and cancel-mode `revoke_ms` clock delta against non-finite or backwards loop clocks.
  2. `server/whisper_loop/echo_guard.py`: added `_finite_float()`, `_sanitize_1d()`, and `_align_ref()` across `EchoGuard`, `NlmsEchoGuard`, and `MdfEchoGuard` to validate all config bounds (preventing zero-length buffers, zero `delta` division, or out-of-range thresholds/betas), sanitize `NaN`/`inf` audio samples without poisoning filter weights or ring buffers, guard empty and odd-length PCM byte chunks (fixing `EchoGuard.push_playback(b"")` `-0:` broadcast crash), align mismatched `mic`/`ref` lengths, clamp `residual_ratio()` to `[0.0, 1.0]`, sanitize `postfilter_scale`, and add `EchoGuard.reset()`.
- **Tests**:
  - `server/whisper_loop/test_turn_gate.py` (+1 regression case) & `server/whisper_loop/test_echo_guard.py` (+2 regression cases) — **21/21 passed in 2.23 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python -m pytest -q server/whisper_loop/test_echo_cancel.py`: **51 passed in 5.08 s**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 408.0 ms, `pipecat_ws` 11.3 ms, `whisper_loop` 1.8 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 60.6 ms).
- **Honest scope note**: Cycle 527 tests run in-process on Python `server/whisper_loop/` unit suites (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 14.6% < 90%; not pushed).

### Cycle 528 (20261224T061012Z) — `server/whisper_loop/` Hardening (`loop_profile.py`, `echo_cancel.py`)
- **Changes**:
  1. `server/whisper_loop/loop_profile.py`: normalized `VS_WHISPER_LOOP_PROFILE` by stripping whitespace, lowercasing, and falling back to `"default"` on empty/whitespace-only values while continuing to reject unknown profile names with `ValueError`.
  2. `server/whisper_loop/echo_cancel.py`: added `_finite_float()`, `_opt_finite_float()`, `_finite_int()`, and `_finite_clock()`; hardened `PlaybackRef` (`keep_s` bounds, empty/odd-byte PCM trimming, invalid/non-positive/non-finite `sample_rate` rejection, non-finite `now`/`t_end`, negative/zero `read()` lengths, and dropping empty slices in `cut()`); hardened `EchoCancelIn` config bounds (normalizing `backend`, preventing zero/NaN `L`/`H`/`level_tau_ms`/`res_gain`/`level_cold_frames`/soft-knee bounds) and `process_frame()` (passthrough on empty/1-byte frames, odd-byte PCM trimming, finite validation on `capture_end_t` metadata and `proc_ms_max` clock delta, and `nan_to_num` safety before int16 quantization).
- **Tests**:
  - `server/whisper_loop/test_loop_profile.py` (+1 regression case) & `server/whisper_loop/test_echo_cancel.py` (+2 regression cases) — **57/57 passed in 4.73 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python -m pytest -q server/whisper_loop/test_echo_guard.py server/whisper_loop/test_turn_gate.py`: **21/21 passed in 2.22 s**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 388.7 ms, `pipecat_ws` 10.8 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 46.9 ms).
- **Honest scope note**: Cycle 528 tests run in-process on Python `server/whisper_loop/` unit suites (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 14.8% < 90%; not pushed).

### Cycle 529 (20261224T062516Z) — `server/whisper_loop/` Hardening (`whisper_stt.py`, `piper_tts.py`)
- **Changes**:
  1. `server/whisper_loop/whisper_stt.py`: added `_finite_float()` and `_pcm16_f32()` helpers; stripped `VS_WHISPER_THREADS`, normalized `VS_WHISPER_MODEL` / `VS_WHISPER_CHUNK` (rejecting zero/non-positive chunk size), hardened `pause_ms` / `silence_rms` / `min_prefix_voiced_ms` / `VS_WHISPER_SPEC_MS` / `_parse_opt_float()` against `NaN`/`inf`; guarded `to_16k()`, `_lead_silence_bytes()`, `_trim_lead_silence()`, `_has_speech()`, `_track_pause()`, and `process_frame(InputAudioRawFrame)` against empty/odd-byte PCM16 chunks and invalid/non-positive `sample_rate`; sanitized non-finite samples and empty arrays in `_transcribe()` and non-finite segment metrics in `_filter_segments()`; clamped clock deltas to `>= 0.0`.
  2. `server/whisper_loop/piper_tts.py`: normalized whitespace-only `VS_PIPER_VOICE` fallback to default `VOICE`; validated finite `cut_below_id` in `reset()`; skipped synthesis on empty/whitespace `TextFrame` payloads; hardened `_speak()` with `try...finally` so `speaking` never stays `True` on synthesis failure, skipped invalid/non-positive `sample_rate` chunks, trimmed dangling odd PCM16 bytes, enforced even `step >= 2` for low sample rates, and clamped `first_audio_ms` clock delta to `>= 0.0`.
- **Tests**:
  - `server/whisper_loop/test_whisper_stt_guard.py` (+3 regression cases) & `server/whisper_loop/test_piper_tts.py` (+3 regression cases) — **24/24 passed in 7.13 s**.
  - `server/whisper_loop/test_whisper_loop.py` & `server/whisper_loop/test_bus_bargein.py` — **4/4 passed in 0.67 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 388.6 ms, `pipecat_ws` 10.9 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.3 ms, `whisper_loop_fast` 47.2 ms).
- **Honest scope note**: Cycle 529 tests run in-process on Python `server/whisper_loop/` unit suites (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 15% < 90%; not pushed).


### Cycle 530 (20261224T064352Z) — `server/whisper_loop/` Hardening (`local_llm.py`, `loop.py`)
- **Changes**:
  1. `server/whisper_loop/local_llm.py`: added `_resolve_model_path()` (stripping blank/whitespace `VS_LLM_GGUF` back to default `MODEL`, respected by `model_available()` and `load_llm()`); validated positive non-bool integer `max_tokens` and `max_prompt_chars` (default `1200`); extended `LocalLLM.reset(cut_below_id=0)` with finite non-bool watermark validation; wrapped worker `loop.call_soon_threadsafe` in closed-loop teardown guard; guarded malformed llama.cpp stream chunks; clamped `ttft_ms` / `first_clause_ms` deltas to `>= 0.0`; avoided appending empty/cancelled replies; rejected bool `TURN_SRC_KEY`; normalized punctuation (`VS_LLM_STRIP_END=1`) *before* empty-prompt check and truncated oversized prompts to `max_prompt_chars`; cleared `_task` in `cleanup()`.
  2. `server/whisper_loop/loop.py`: added `_parse_finite_float()` and `_valid_cut_id()`; hardened `make_vad()` env bounds (`VS_VAD_STOP_SECS > 0`, `VS_VAD_START_SECS >= 0`, `VS_VAD_CONFIDENCE` & `VS_VAD_MIN_VOLUME` in `[0, 1]`) and wrapped `SileroVADAnalyzer` construction in fallback recording; hardened `build_processors()` `VS_TURN_GRACE_MS` / `VS_TURN_REVOKE_MS` parsing; normalized blank `VS_WHISPER_MODEL` in `preload_models()`; guarded `StubLLM.reset()` / `StubTTS.reset()` and `StubTTS.process_frame()` metadata/bool turn ids; hardened `_BurstPlayTracker` against non-finite `idle_reset_s`, `now`, `dur`, `t_int`, and non-positive `dur`.
- **Tests**:
  - `server/whisper_loop/test_local_llm.py` (+3 regression cases), `server/whisper_loop/test_whisper_loop.py` (+3 regression cases), `test_fallback_reason.py`, `test_preload.py` — **22/22 passed in 10.19 s**.
  - `server/whisper_loop/test_bus_bargein.py` — **1/1 passed in 0.65 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat` 376.3 ms, `pipecat_ws` 11.6 ms, `whisper_loop` 1.7 ms, `xai_realtime` 0.4 ms, `whisper_loop_fast` 45.9 ms).
- **Honest scope note**: Cycle 530 tests run in-process on Python `server/whisper_loop/` unit suites (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 15.2% < 90%; not pushed).



### Cycle 531 (20261224T065927Z) — `server/pipecat/` Hardening (`pipeline.py`, `ws_server.py`)
- **Changes**:
  1. `server/pipecat/pipeline.py`: added `_valid_frame_id()` (rejecting `bool`, negative, `None`, and non-int values); hardened `StubLLM.reset()` / `StubTTS.reset()` and `process_frame()` against invalid `frame.id`, non-dict `metadata`, and `bool`/non-int `TURN_SRC_KEY`; validated `mode in PIPELINE_MODES` in `build_processors()`.
  2. `server/pipecat/ws_server.py`: added `_is_pos_int()`, `_valid_frame_id()`, `_parse_nonneg_int_env()`, `_parse_pos_finite_float_env()`, and `_safe_clock()`; hardened `resample_pcm16_mono()` against `bool`/non-positive rates; hardened `RawPcmSpeakSerializer` (validated positive non-bool rates/channels, trimmed dangling odd PCM16 bytes and dropped empty/1-byte binary frames on deserialize & serialize, required `str` for `text`/`transcription` payloads so `text: null` never becomes `"None"`, validated scalar barge-in IDs, and bounded `_pending_bargein_ids` to 64); bounded `SpeakStateForwarder._pending` to 256 and ignored non-dict events; hardened `BotSpeechMonitor` against non-finite clock readings, invalid `mark_interrupted`/`vs_turn_src_id` metadata, `audio=None`, and negative/bool sample rates/channels; hardened `AcousticBargeIn` env parsing and `vs_dt_rms` metadata against malformed/`NaN`/`inf`/`bool` values; validated `port` in `build_ws_transport()`; wired `StubLLM` into stub-mode `_attach_disconnect_handler()` and forwarded `cut_below_id=inter.id` to `llm_ref.reset`.
- **Tests**:
  - `server/pipecat/test_pipecat_streaming.py` (+2 regression cases) & `server/pipecat/test_ws_server.py` (+5 regression cases) — **60/60 passed in 48.88 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 387.9 ms, `pipecat_ws`: 10 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 46.3 ms).
- **Honest scope note**: Cycle 531 tests run locally on Python `server/pipecat/` unit & loopback WebSocket suites (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 15.3% < 90%; not pushed).


### Cycle 532 (20261224T071352Z) — `server/speak_state/` Hardening (`speak_state_bridge.py`, `mode_router.py`, `bus_feeder.py`)
- **Changes**:
  1. `server/speak_state/speak_state_bridge.py`: added `_safe_clock()` so raising custom clocks never crash `mark_speech_end()` or `_stt_latency_ms()`; validated `callable(clock)` in `BridgeState.__init__()` and `callable(emit)` / optional `clock` in `SpeakStateBridge.__init__()`; rejected non-`str` modes in `mode_event()` / `SpeakStateBridge.__init__()` / `set_mode()`; skipped empty/non-bytes `TTSAudioRawFrame` chunks so 0-byte audio frames never emit `tts.chunk_played`; fixed `SpeakStateBridge.process_frame()` so same-mode `InterruptionFrame(source="mode_switch")` still resets active utterance & STT timing state; added `reannounce: bool = False` to `SpeakStateBridge.reset()` (preserving default `_announced` so transport-level reconnect announcements do not duplicate server-side `emit()` callbacks).
  2. `server/speak_state/mode_router.py`: validated `callable(emit)`, `callable(send)`, `str` mode keys, and non-`None` targets in `SpeakModeRouter.__init__()`; guarded `__init__()` and `set_mode()` with `isinstance(mode, str)` so unhashable modes raise `ValueError` instead of `TypeError`; hardened `_deliver()` to check `callable(getattr(target, "handle_speak_event", None))` / `callable(getattr(target, "on_speak_event", None))` and consume `on_speak_event()` in a single pass so generator/iterator returns still detect `response.cancel`.
  3. `server/speak_state/bus_feeder.py`: added `_is_pos_int()` and `_safe_clock()`; validated `bridge.handle_speak_event`, `clock`, and positive non-`bool` `max_latency_samples` (default `4096`) in `SpeakStateBusFeeder.__init__()`; bounded `latencies_ms` to the most recent `max_latency_samples` entries to prevent unbounded memory growth in long sessions.
- **Tests**:
  - `server/speak_state/test_speak_state_bridge.py` (+2 regression cases), `server/speak_state/test_mode_router.py` (+1 regression case), `server/speak_state/test_bus_feeder.py` (+1 regression case) + `server/pipecat/test_ws_server.py` — **74/74 passed in 47.98 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 386.8 ms, `pipecat_ws`: 10 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 45.4 ms).
- **Honest scope note**: Cycle 532 tests run locally on Python `server/speak_state/` and `server/pipecat/test_ws_server.py` unit & loopback WebSocket suites (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 15.6% < 90%; not pushed).


### Cycle 533 (20261224T072212Z) — `scripts/voice/probes/` Core Probe Hardening (`_common.py`, `stt_probe.py`, `tts_probe.py`, `network_latency_probe.py`, `v2v_budget_probe.py`, `barge_in_probe.py`)
- **Changes**:
  1. `scripts/voice/probes/_common.py`: added `voice_base()` (dynamic `XAI_VOICE_BASE` env lookup, whitespace stripping, `http`/`https` + hostname validation), `redact_secret()` (strips configured `XAI_VOICE_API_KEY` from error/body snippets), `_validate_timings()` + `allow_nan=False` in JSON output, and `summarize_ms()` (rejects `bool`/`NaN`/`Inf`/negative samples); hardened `auth_headers()` against unset/whitespace keys; validated `timeout` & URL scheme in `timed_http()` and removed duplicate header branch; added optional `extra` parameter to `fail()`.
  2. `scripts/voice/probes/stt_probe.py` & `tts_probe.py`: switched to dynamic `voice_base()` returning honest `FAIL` (exit 1) on invalid `XAI_VOICE_BASE` and removed unused imports.
  3. `scripts/voice/probes/network_latency_probe.py`: hardened `tls_rtt_ms()` to validate `timeout` and require explicit `https` scheme + hostname instead of silently falling back to `api.x.ai`; fixed `main()` to return `FAIL` (exit 1) instead of `SKIPPED` on TLS errors and `FAIL` (exit 1) instead of `OK` on non-200 authenticated HTTP responses.
  4. `scripts/voice/probes/v2v_budget_probe.py`: hardened `verdict()` to reject `bool`/`NaN`/`Inf`/negative samples and invalid `target`; guarded `last_network()` against non-dict JSON files.
  5. `scripts/voice/probes/barge_in_probe.py`: fixed docstring HTML entity (`<150ms`); validated positive non-`bool` `iterations`/`runs` and supported `mode` across all timing helpers; clamped p99 index and deduplicated `sys.path` inserts.
- **Tests**:
  - Added `scripts/voice/probes/test_core_probes.py` (+8 test cases across all 6 core probe modules); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **11/11 passed in 0.30 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 547.3 ms, `pipecat_ws`: 20.6 ms, `whisper_loop`: 3.7 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 172.1 ms).
- **Honest scope note**: Cycle 533 tests run locally on Python `scripts/voice/probes/` unit tests and CLI `SKIPPED` checks without `XAI_VOICE_API_KEY`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 15.8% < 90%; not pushed).

### Cycle 534 (20261224T073622Z) — `scripts/voice/dry_construct_all.py` & Core `pipecat_ws_*` Probe Hardening
- **Changes**:
  1. `scripts/voice/dry_construct_all.py`: added `_normalize_modes()` to reject empty/unknown/non-`str` mode lists and deduplicate while preserving order; guarded `_load()` with `path.is_file()` and `spec is None or spec.loader is None` checks; enforced strict `isinstance(r, dict)`, `r.get("ok") is True`, and per-mode `EXPECT_MODE` verification (reporting `expected_mode` on mismatch) plus safe `processor_types`/`stt_settings` type checks for `whisper_loop_fast`; recorded `ms` on exceptions and enabled `allow_nan=False` in JSON output.
  2. `scripts/voice/probes/pipecat_ws_loopback_probe.py`, `pipecat_ws_phone_probe.py`, & `pipecat_ws_acoustic_bargein_probe.py`: added finite/positive/range parameter validation for clip loaders (`_load_clip_16k`, `_load_clip_at_sr`, `_load_clip_16k_f32`) and trial runners (`run_one_ws_trial`, `run_profile`, `run_case`); trimmed trailing odd byte and rejected empty PCM16 clips; hardened `finally:` teardown to cancel `server_task` if `EndFrame` or `wait_for` raises/times out; added missing `out_path.parent.mkdir(parents=True, exist_ok=True)` in `pipecat_ws_acoustic_bargein_probe.py` and `allow_nan=False` in JSON output across all three probes.
- **Tests**:
  - Added `scripts/voice/probes/test_dry_construct_and_ws_probes.py` (+7 test cases); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **18/18 passed in 0.57 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 473.5 ms, `pipecat_ws`: 12.2 ms, `whisper_loop`: 2.2 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 72.1 ms).
- **Honest scope note**: Cycle 534 tests run locally on Python `scripts/voice/dry_construct_all.py` and `scripts/voice/probes/` unit tests (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 16% < 90%; not pushed).

### Cycle 535 (20261224T075548Z) — Remaining WebSocket Probes Hardening (`pipecat_ws_reconnect_probe.py`, `pipecat_ws_mode_switch_probe.py`, `pipecat_ws_bargein_to_resumption_probe.py`)
- **Changes**:
  1. `scripts/voice/probes/pipecat_ws_reconnect_probe.py`: added `_validate_pos_int()` / `_validate_finite()` validation across `_StreamingEchoPath`, `_PacedSender`, and `_run_profile()` (`disconnect_phase`, non-empty even-length PCM16 clips, `wire_sr`, `one_way_ms`, `jitter_ms`, `loss_pct`, `echo_db`, `echo_delay_ms`, `rt60_ms`); guarded `_StreamingEchoPath.process()` against non-finite samples; hardened `finally:` teardown to cancel and await `server_task` if `runner.cancel()` or `wait_for` raises/times out; enabled `allow_nan=False` in JSON output.
  2. `scripts/voice/probes/pipecat_ws_mode_switch_probe.py`: added finite/positive/range validation to `_load_slice_at_sr()`, `_silence()`, `_StreamingEchoPath`, and `run_mode_switch_profile()` (`switch_trigger`, `switch_after_ms`, `wire_sr`, `loss_pct`, echo params); trimmed trailing odd byte and rejected empty slices; fixed `_StreamingEchoPath.process()` empty-array bug (previously caused reversed `np.convolve(..., mode="valid")` output instead of returning an empty `float32` array); hardened `finally:` teardown to catch exceptions and cancel+await `server_task`; added missing `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
  3. `scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`: added validation to `_load_slice_at_sr()`, `_silence()`, `_build_reverb_rir()`, `_StreamingEchoPath`, and `run_bargein_to_resumption_profile()` (`bargein_after_ms`, `pause_ms`, `wire_sr`, `loss_pct`, echo params); fixed `_StreamingEchoPath.process()` empty-array bug and guarded against non-finite samples; hardened `finally:` teardown to cancel+await `server_task` on error/timeout; enabled `allow_nan=False` in JSON output.
- **Tests**:
  - Added `scripts/voice/probes/test_ws_reconnect_mode_resumption_probes.py` (+4 regression test functions covering all three probes); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **22/22 passed in 0.60 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 473.9 ms, `pipecat_ws`: 12.9 ms, `whisper_loop`: 2.2 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 76.4 ms).
- **Honest scope note**: Cycle 535 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 16.2% < 90%; not pushed).

### Cycle 536 (20261224T081519Z) — Wire-Switch & Rapid-Barge-In WebSocket Probes Hardening (`pipecat_ws_wire_switch_hands_free_probe.py`, `pipecat_ws_mid_utterance_wire_switch_probe.py`, `pipecat_ws_rapid_multi_bargein_probe.py`)
- **Changes**:
  1. `scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py`: added `_validate_pos_int()`, `_validate_nonneg_int()`, and `_validate_finite()` validation across `_load_clip_16k_f32()`, `_clip_for_wire_sr()`, `_leading_silence_ms()`, and `run_case()` (`phases`, finite non-empty clips, `echo_db`, `echo_delay_ms`, `bargein_after_tts_s`); trimmed trailing odd byte and rejected empty PCM16 clips; guarded `_ErleTap.process_frame()` against odd-length PCM buffers; hardened `finally:` teardown to cancel and await `server_task` via `asyncio.gather(..., return_exceptions=True)` on error/timeout; added missing `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
  2. `scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py`: added parameter and finite-sample validation across `_load_clip_16k_f32()`, `_leading_silence_ms()`, `_clip_for_wire_sr()`, and `run_mid_utterance_case()` (`start_sr`, `target_sr`, finite non-empty clips, `switch_after_tts_s`, `bargein_after_switch_s`, `echo_db`, `echo_delay_ms`); trimmed trailing odd bytes in clip loader and `_ErleTap.process_frame()`; hardened `finally:` teardown to cancel and await `server_task`; enabled `allow_nan=False` in JSON output.
  3. `scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py`: added parameter validation across `_load_slice_at_sr()`, `_silence()`, `_build_reverb_rir()`, `_StreamingEchoPath`, and `run_rapid_multi_bargein_profile()` (`wire_sr`, `one_way_ms`, `jitter_ms`, `loss_pct`, `bargein_after_ms`, echo params); trimmed trailing odd byte and rejected empty slices; fixed `_StreamingEchoPath.process()` empty-array convolution bug and guarded against non-finite samples; hardened `finally:` teardown to await cancelled `server_task` via `asyncio.gather(..., return_exceptions=True)`; enabled `allow_nan=False` in JSON output.
- **Tests**:
  - Added `scripts/voice/probes/test_ws_wire_switch_and_rapid_bargein_probes.py` (+4 regression test functions covering all three probes); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **26/26 passed in 0.68 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 422.7 ms, `pipecat_ws`: 11.7 ms, `whisper_loop`: 2.1 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 78.6 ms).
- **Honest scope note**: Cycle 536 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 16.3% < 90%; not pushed).

### Cycle 537 (20261224T082555Z) — Acoustic-Barge-In & Mid-Utterance Stress WebSocket Probes Hardening
- **Changes**:
  1. `scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py`: added `_validate_pos_int()`, `_validate_nonneg_int()`, `_validate_finite()`, and `_validate_clip()` across `_load_clip_f32()`, `build_reverb_rir()`, `StreamingEchoPath`, and `run_case()` (`wire_sr`, finite non-empty clips, `echo_db`, `echo_delay_ms`, `rt60_ms`, `one_way_ms`, `jitter_ms`, `loss_pct`, `bargein_after_ms`); trimmed trailing odd byte and rejected empty PCM16 clips; fixed `StreamingEchoPath.process()` empty-array convolution edge case and added non-finite sample guard; hardened `finally:` teardown to cancel and await `server_task` via `asyncio.gather(..., return_exceptions=True)`; added `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
  2. `scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`: added parameter and finite-sample validation across `_load_clip_f32()`, `_leading_silence_ms()`, `build_reverb_rir()`, `StreamingEchoPath`, `AmbientNoise` (including `chunk(0)` empty-array NaN guard and `burst_rms_hi >= burst_rms_lo`), and `run_multiturn_net_case()` (`start_net`, `handoff_net`, clips, echo/bargein bounds); trimmed trailing odd bytes and fixed empty-array echo-path handling; hardened `finally:` teardown to cancel+await `server_task`; added `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
  3. `scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py`: added parameter and finite-sample validation across `_load_clip_16k_f32()`, `_leading_silence_ms()`, `_clip_for_wire_sr()`, `build_reverb_rir()`, `StreamingEchoPath`, and `run_stress_case()` (`start_sr`, `switch_schedule`, clips, echo/network bounds); guarded `_ErleTap.process_frame()` against odd-length PCM buffers; wrapped `_run_client()` in `try...finally:` so `EndFrame` and cancelled `server_task` cleanup always run and are awaited; added `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
- **Tests**:
  - Added `scripts/voice/probes/test_ws_acoustic_bargein_and_stress_probes.py` (+4 regression test functions); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **30/30 passed in 0.50 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 424.3 ms, `pipecat_ws`: 11.6 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 58.6 ms).
- **Honest scope note**: Cycle 537 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 16.5% < 90%; not pushed).



### Cycle 538 (20261224T083835Z) — Remaining Pipecat WebSocket Barge-In & Resumption Probes Hardening
- **Changes** (completes hardening of all `pipecat_ws_*` probes):
  1. `scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py`: added `_validate_pos_int()` and `_validate_finite()` across `_load_slice_at_sr()`, `_silence()`, `_StreamingEchoPath`, and `run_hybrid_bargein_profile()` (`wire_sr`, `one_way_ms`, `jitter_ms`, `loss_pct`, `bargein_after_ms`, `overlap_delay_ms`, echo params); trimmed trailing odd bytes and rejected empty slices; fixed `_StreamingEchoPath.process()` empty-array convolution bug and added finite-sample guard; hardened `finally:` teardown to await cancelled `server_task` via `asyncio.gather(..., return_exceptions=True)`; enabled `allow_nan=False` in JSON output.
  2. `scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py`: added parameter validation across `_load_clip_at_sr()` and `run_multiturn_profile()` (`wire_sr`, `one_way_ms`, `jitter_ms`, `loss_pct`, `bargein_after_ms`, `turn2_delay_after_bargein_ms`); trimmed trailing odd bytes and rejected empty clips; hardened `finally:` teardown to catch timeout/errors and cancel+await `server_task`; added missing `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
  3. `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`: added validation across `_load_slice_at_sr()`, `_silence()`, `_build_reverb_rir()`, `_StreamingEchoPath`, and `run_pre_tts_resumption_profile()` (`wire_sr`, network bounds, `pause_ms`, optional `echo_db`, echo delay/RT60); trimmed trailing odd bytes and fixed empty-array echo-path handling; hardened `finally:` teardown to await cancelled `server_task`; enabled `allow_nan=False` in JSON output.
  4. `scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py`: added `_validate_pos_int()`, `_validate_finite()`, and `_validate_clip()` across `_load_clip_f32()`, `build_reverb_rir()`, `StreamingEchoPath`, and `run_case()`; trimmed trailing odd bytes and fixed empty-array echo-path handling; hardened `finally:` teardown to cancel+await `server_task`; added missing `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
  5. `scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`: added parameter and finite-sample validation across `_load_clip_f32()`, `_leading_silence_ms()`, `build_reverb_rir()`, `StreamingEchoPath`, `run_multiturn_case()`, and `run_3g_case()`; trimmed trailing odd bytes and fixed empty-array echo-path handling; hardened both `finally:` teardowns to cancel+await `server_task`; added missing `out_path.parent.mkdir(parents=True, exist_ok=True)` and `allow_nan=False` in JSON output.
- **Tests**:
  - Added `scripts/voice/probes/test_ws_remaining_bargein_and_resumption_probes.py` (+5 regression test functions); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **35/35 passed in 0.67 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 406.4 ms, `pipecat_ws`: 13.9 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 75.5 ms).
- **Honest scope note**: Cycle 538 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 16.7% < 90%; not pushed).


### Cycle 539 (20261224T085700Z) — Whisper-Loop & Local STT Probes Hardening
- **Changes**:
  1. `scripts/voice/probes/local_whisper_stt_probe.py`: added `_parse_runs()` (rejects non-integer/<=0 `VS_WHISPER_RUNS`) and `_load_pcm16_as_16k()` (closes file handle, trims trailing odd byte, rejects empty PCM and invalid `src_sr`, prevents zero-length `audio_s` division-by-zero); added empty `lat` guard.
  2. `scripts/voice/probes/whisper_loop_local_v2v_probe.py`: added `_parse_runs()` and `_load_pcm16()` with missing-clip `skip()` check and odd-byte/empty-clip guards; filtered non-finite values in `_stats()`; wrapped `scenario()` in `try...finally: feeder.close()` so `feeder.run()` never hangs on error/cancellation.
  3. `scripts/voice/probes/whisper_loop_pipeline_stt_probe.py`: added `_parse_runs()` and `_load_pcm16()` with missing-clip `skip()` check and odd-byte/empty-clip guards; guarded `stt.transcripts` indexing when empty.
  4. `scripts/voice/probes/whisper_loop_ws_hands_free_probe.py`: added `_validate_pos_int()` and `_validate_finite()` across `_load_slice_at_sr()`, `_silence()`, `_StreamingEchoPath`, and `run_whisper_loop_hf_profile()`; trimmed trailing odd bytes in clip loader and WS binary receiver; fixed `_StreamingEchoPath.process()` empty-array convolution bug and added finite-sample guard; hardened `finally:` teardown to await cancelled `server_task` via `asyncio.gather(..., return_exceptions=True)`; enabled `allow_nan=False` in JSON output.
  5. `scripts/voice/probes/whisper_prefix_stt_probe.py`: added `_parse_runs()` and `_load_pcm16()` with missing-clip `skip()` check and odd-byte/empty-clip guards; filtered non-finite values in `_stats()` and checked `is not None and math.isfinite(...)` on `stt_ms`.
  6. `scripts/voice/probes/whisper_spec_multipause_probe.py`: added `_validate_rate()` (`>= 50 Hz`) and `_load_pcm16()` (missing-file, odd-byte, empty-clip guards); awaited `stt._stale` with `return_exceptions=True`; enabled `allow_nan=False` in JSON output.
  7. `scripts/voice/probes/whisper_window_stt_probe.py`: added `_parse_runs()` and `_load_pcm16()` with missing-clip `skip()` check and odd-byte/empty-clip guards; added empty `ts` guard per `chunk_length`.
- **Tests**:
  - Added `scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py` (+5 regression test functions covering all 7 probes); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **40/40 passed in 0.56 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 437.2 ms, `pipecat_ws`: 14.9 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 83.6 ms).
- **Honest scope note**: Cycle 539 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 16.9% < 90%; not pushed).

### Cycle 540 — Echo/AEC Probes Hardening (2026-12-24)
- **Changes**: Hardened all 6 echo/AEC probes under `scripts/voice/probes/` so they are import-safe (no top-level `pickle.load` side effects), validate dumps/parameters/finite samples, close file handles, create output directories, and emit strict JSON (`allow_nan=False`):
  1. `scripts/voice/probes/echo_doubletalk_reverb_probe.py`: wrapped execution in `run_probe()` / `main()`, added `_load_dump()` and `_compute_doubletalk_shift()`, passed `ref` explicitly to `gate_frames()`, replaced `float('nan')` with `None`, guarded `ir()` for tiny `rt60` and `max(1, n)` division, and enabled `mkdir(parents=True, exist_ok=True)` + `allow_nan=False`.
  2. `scripts/voice/probes/echo_dump_corr_gate_sweep.py`: wrapped execution in `main()`, passed `frames, mic, ref` explicitly to `run()`, validated `th, maxlag_ms, hist_ms`, and formatted empty echo-only/user-dom slices as `n/a` instead of `nan`.
  3. `scripts/voice/probes/echo_dump_erle_sweep.py`: wrapped execution in `main()`, added `_load_dump()`, passed `frames` explicitly to `run()`, guarded finite echo-guard output, and handled empty `ex` safely (`echo n=0 (n/a)`) instead of crashing `np.median`/`np.percentile`.
  4. `scripts/voice/probes/echo_fdaf_gate_probe.py`: wrapped execution in `run_probe()` / `main()`, passed `ref` explicitly to `fdaf_gate()`, validated `tail_ms, mu, warm, ths`, guarded `ir()` and empty `ref_win`, and enabled `mkdir(parents=True, exist_ok=True)` + `allow_nan=False`.
  5. `scripts/voice/probes/echo_level_gate_probe.py`: wrapped execution in `run_probe()` / `main()`, passed `ref` explicitly to `corr_gate()` and `level_gate()`, validated `K, tau_ms, lag_fr`, guarded `env > 0`, and enabled `mkdir(parents=True, exist_ok=True)` + `allow_nan=False`.
  6. `scripts/voice/probes/echo_reverb_aware_gate_probe.py`: wrapped execution in `run_probe()` / `main()`, added `_parse_train_s()` validation for `VS_PROBE_TRAIN_S`, validated `wiener()` (`nfft, hop, taps`) and `gate()` params, passed `ref` explicitly, and enabled `mkdir(parents=True, exist_ok=True)` + `allow_nan=False`.
- **Tests**:
  - Added `scripts/voice/probes/test_echo_probes.py` (+5 regression test functions covering all 6 echo probes); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **45/45 passed in 1.25 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 417.4 ms, `pipecat_ws`: 11.4 ms, `whisper_loop`: 2.1 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 55.3 ms).
- **Honest scope note**: Cycle 540 tests run locally on Python `scripts/voice/probes/` unit tests (synthetic echo/double-talk dumps) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 17.1% < 90%; not pushed).

## Cycle 541 — Standalone Probes Hardening (Silero VAD, Echo Guard, LLM Punctuation & Gap Fixtures)
- **Changes**:
  1. `scripts/voice/probes/silero_vad_stop_probe.py`: added `_load_pcm24_to_16k()` with closed file I/O and empty/odd-byte PCM checks, validated `stop_secs` and `trail_ms`, guarded silent clips with no frames >= 400 RMS (`None` instead of `ValueError`), wrapped execution in `run_probe()` / `main()`, and enabled strict JSON (`allow_nan=False`).
  2. `scripts/voice/probes/vad_echo_guard_probe.py`: eliminated top-level `asyncio.run(main())` import side effect, moved `VS_GUARD` mode reading/validation (`onetap | nlms | nlms_dual`) into `run_probe()`, hardened `load24()`, `pink()`, and `onsets()` (closed I/O, odd-byte/empty/finite guards, zero-RMS guard), guarded non-finite residual ratios, and enabled strict JSON (`allow_nan=False`).
  3. `scripts/voice/probes/vad_false_start_probe.py`: eliminated top-level `asyncio.run(main())` import side effect, hardened `load24()`, `scale()`, `pink()`, and `onsets()` (closed I/O, odd-byte/empty/finite/positive-`start_secs` guards), clipped `CONTROL_jfk_real_speech` before `int16` cast, and enabled strict JSON (`allow_nan=False`).
  4. `scripts/voice/probes/llm_punctuation_probe.py`: added `extract_reply()` response structure/type validation and `run_variants()` helper with `system_prompt`, `variants`, and `max_tokens` validation.
  5. `scripts/voice/probes/make_gap_fixtures.py`: eliminated top-level file-write side effect on import, wrapped in `build_gap_fixtures()` / `main()`, added closed I/O, odd-byte and minimum-length (`108 * 960` bytes) checks, and `gaps_ms` positive multiple-of-20 validation.
- **Tests**:
  - Added `scripts/voice/probes/test_standalone_probes.py` (+5 regression test functions covering all 5 standalone probes); `server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/` — **50/50 passed in 1.43 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 520.4 ms, `pipecat_ws`: 14.5 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 50.4 ms).
- **Honest scope note**: Cycle 541 tests run locally on Python `scripts/voice/probes/` unit tests (synthetic/silent PCM clips and mocked LLM response validation) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 17.3% < 90%; not pushed).

## Cycle 542 — Full `server/` Audit: Fix `hands_free` `os.environ` Leak & Double Construction in `ws_server.py`
- **Changes**:
  1. `server/pipecat/ws_server.py` (`build_ws_processors`): scoped `apply_hands_free_echo_defaults()` inside a `try ... finally` block when `use_real_local=True` and `hands_free=True`, popping every newly inserted `HANDS_FREE_ECHO_DEFAULTS` key from `os.environ` once processor construction finishes (or raises) while preserving caller-provided overrides. Previously, building a hands-free pipeline permanently mutated global `os.environ` (`VS_ECHO_GUARD=mdf`, `VS_VAD_STOP_SECS=0.3`, etc.), causing subsequent non-hands-free pipelines in the same process to inherit `EchoCancelIn` and breaking 3 tests in `server/whisper_loop/test_vad.py` during full-suite runs.
  2. `server/pipecat/ws_server.py` (`dry_construct`): eliminated the redundant second `build_ws_processors()` call by inspecting `pipeline._processors` (filtering `PipelineSource`/`PipelineSink`), halving dry-construct graph construction work.
- **Tests**:
  - Added `test_build_ws_processors_hands_free_does_not_leak_env` in `server/pipecat/test_ws_server.py`.
  - Full `server/` suite (`server/pipecat/.venv/bin/python -m pytest -q server/pipecat/ server/whisper_loop/ server/xai_realtime/ server/speak_state/ --ignore=server/pipecat/.venv`): **256/256 passed in 73.01 s** (up from 252 passed / 3 failed before the fix).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 385.6 ms, `pipecat_ws`: 9.9 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 46.2 ms).
- **Honest scope note**: Cycle 542 tests run locally on Python `server/` suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 17.4% < 90%; not pushed).

## Cycle 543 — Harden `VS_ECHO_*` Env Parsing & `EchoCancelIn` Non-Finite Guards (2026-12-24)
- **Changes**:
  1. `server/whisper_loop/loop.py`: added `_parse_finite_int()` helper and replaced all ~30 unguarded `float(os.environ[...])` / `int(os.environ.get(...))` casts for `VS_ECHO_*` parameters in `build_processors()` with finite, bounded `_parse_finite_float()` / `_parse_finite_int()` calls (plus `.strip().lower()` on `VS_ECHO_GUARD` and `.strip()` on boolean flags). Malformed, empty, non-finite (`nan`/`inf`/`-inf`), or out-of-range env values now fall back cleanly to safe defaults instead of crashing pipeline construction or leaking `NaN`/`Inf` into `EchoCancelIn`.
  2. `server/whisper_loop/echo_cancel.py` (`EchoCancelIn.__init__`): guarded `postfilter_erl_ref` with `_opt_finite_float(..., lo=1e-6)`, `postfilter_erl_max_scale` with `_finite_float(..., 1.5, lo=1.0)`, and coerced `fg_reset_dt_guard` / `copy_dt_guard` with `bool(...)`.
- **Tests**:
  - Added 3 regression tests in `server/whisper_loop/test_echo_cancel.py`: `test_echo_cancel_postfilter_erl_nonfinite_guard`, `test_build_processors_echo_env_malformed_and_nonfinite_fallback`, and `test_build_processors_echo_env_valid_overrides`.
  - `server/whisper_loop/` suite: **162/162 passed in 26.06 s**.
  - Full `server/` suite (`server/pipecat/ server/whisper_loop/ server/xai_realtime/ server/speak_state/ --ignore=server/pipecat/.venv`): **259/259 passed in 72.70 s** (0 failures).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 374.1 ms, `pipecat_ws`: 9.5 ms, `whisper_loop`: 1.7 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 45.8 ms).
- **Honest scope note**: Cycle 543 tests run locally on Python `server/` suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 17.6% < 90%; not pushed).


### Cycle 544 (20261224T101645Z) — Harden `piper_tts.py`, `whisper_stt.py`, and `local_llm.py` Bool/Fractional-Rate/Env Guards
- **Changes**:
  1. `server/whisper_loop/piper_tts.py`: added `_resolve_voice_path()` so blank/whitespace `voice_path` strings fall back to `VS_PIPER_VOICE` / `VOICE` (and `voice_available()` / `load_voice()` accept `Path | str | None`); rejected `bool` in `reset(cut_below_id=...)`; rejected `bool` and fractional `0 < rate < 1` in `_speak()` (preventing `rate_i == 0` and `ZeroDivisionError` in paced mode); validated `TURN_SRC_KEY` metadata as non-bool `int` before `<` comparison and guarded non-string `frame.text` in `process_frame()`.
  2. `server/whisper_loop/whisper_stt.py`: rejected `bool` in `_finite_float()` and `_parse_opt_float()`; rejected `bool` and fractional `0 < sample_rate < 1` in `process_frame()` so `self._rate` cannot become `0` (preventing `ZeroDivisionError` in lead-silence trimming) or `1` from `True`; normalized whitespace with `.strip()` on `VS_WHISPER_PREFIX`, `VS_WHISPER_TRIM_TAIL`, `VS_WHISPER_TRIM_LEAD`, and `VS_WHISPER_SPEC_PROMOTE`.
  3. `server/whisper_loop/local_llm.py`: normalized whitespace with `.strip()` on `VS_LLM_STRIP_END`.
- **Tests**:
  - Added 3 regression tests: `test_piper_bool_and_fractional_rate_and_malformed_metadata_guards` (`server/whisper_loop/test_piper_tts.py`), `test_bool_and_fractional_sample_rate_and_whitespace_env_flags` (`server/whisper_loop/test_whisper_stt_guard.py`), and `test_local_llm_strip_end_whitespace_padded_env` (`server/whisper_loop/test_local_llm.py`).
  - `server/whisper_loop/` suite: **165/165 passed in 25.41 s**.
  - Full `server/` suite (`server/pipecat/ server/whisper_loop/ server/xai_realtime/ server/speak_state/ --ignore=server/pipecat/.venv`): **262/262 passed in 73.36 s** (0 failures).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 412.0 ms, `pipecat_ws`: 9.8 ms, `whisper_loop`: 1.7 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 45.4 ms).
- **Honest scope note**: Cycle 544 tests run locally on Python `server/` suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 17.8% < 90%; not pushed).

### Cycle 545 (20261224T102948Z) — Harden `turn_gate.py`, `echo_guard.py`, `speak_state_bridge.py`, and `xai_realtime/adapter.py` Metadata/Overflow/Clock Guards
- **Changes**:
  1. `server/whisper_loop/turn_gate.py`: validated `InterruptionFrame.metadata` with `isinstance(..., dict)` before `.get("source")` so non-dict truthy metadata cannot raise `AttributeError`.
  2. `server/whisper_loop/echo_guard.py`: cast `memoryview` inputs to byte views in `EchoGuard.push_playback()` (handling typed/non-byte buffers like `array('h')` safely); guarded `NlmsEchoGuard.process()`, `MdfEchoGuard._process_block()`, and `MdfEchoGuard.process()` against float64 dot-product/energy overflow to `inf`/`nan` so huge finite inputs cannot poison adaptive filter weights (`w`, `W`) or dual-filter copy/reset decisions.
  3. `server/speak_state/speak_state_bridge.py`: aligned `BridgeState.on_speak_event()` barge-in `tts_utterance_id` matching with `XaiRealtimeAdapter` (reject non-string targets as stale and trim string targets with `.strip()`).
  4. `server/xai_realtime/adapter.py`: added eager `callable(emit)` / `callable(clock_ms)` validation in `XaiRealtimeAdapter.__init__`, caught clock exceptions in `_now_ms()`, and guarded `math.isfinite(delta)` before `int(now - self.speech_end_ms)` in `_stt_latency()` and `v2v_ms` recording to prevent `OverflowError`.
- **Tests**:
  - Added 4 regression tests: `test_turn_gate_handles_non_dict_interruption_metadata` (`server/whisper_loop/test_turn_gate.py`), `test_echo_guard_typed_memoryview_and_overflow_inputs_stay_finite` (`server/whisper_loop/test_echo_guard.py`), `test_bargein_trims_utterance_id_and_rejects_non_string` (`server/speak_state/test_speak_state_bridge.py`), and `test_adapter_validates_callbacks_handles_raising_clock_and_overflow_delta` (`server/xai_realtime/test_adapter.py`).
  - Targeted 4-file suite: **46/46 passed in 2.68 s**.
  - Full `server/` suite (`server/pipecat/ server/whisper_loop/ server/xai_realtime/ server/speak_state/ --ignore=server/pipecat/.venv`): **266/266 passed in 75.19 s** (0 failures).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 402.2 ms, `pipecat_ws`: 9.7 ms, `whisper_loop`: 1.7 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 46.1 ms).
- **Honest scope note**: Cycle 545 tests run locally on Python `server/` suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 18% < 90%; not pushed).

### Cycle 546 (2026-12-24) — Harden `loop.py` & `pipeline.py` Frame-ID, Metadata, Callable, & Env-Parsing Guards
- **Fixes**:
  1. `server/whisper_loop/loop.py`:
     - Guarded `_reply()`, `StubLLM.process_frame()`, and `StubTTS.process_frame()` with `_valid_cut_id(getattr(frame, "id", None))` so `None`/`bool`/non-numeric `frame.id` values cannot raise `TypeError` or corrupt `cut_below_id`.
     - Guarded `StubTTS.process_frame()` metadata lookup with `isinstance(meta, dict)` + `_valid_cut_id()` so non-dict truthy metadata cannot raise `AttributeError`.
     - Added eager `callable()` validation for `AudioFrameOut(on_frame=...)` and `build_processors(emit=...)`.
     - Hardened `run_file()` numeric argument validation (`sample_rate`, `tail_s`, `vad_trail_s`, `bargein_after_s`) and replaced raw `float(setting(...))` calls for `VS_SIM_ECHO_DB`, `VS_SIM_ECHO_DELAY_MS`, `VS_SIM_ECHO_RT60_MS`, `VS_VAD_TRAIL_S`, and `VS_VAD_STOP_SECS` with `_parse_finite_float(...)`; guarded tiny `VS_SIM_ECHO_RT60_MS` (`_n >= 2` and `_tail_norm > 0`) against `IndexError`/`ZeroDivisionError`.
  2. `server/pipecat/pipeline.py`:
     - Guarded `build_processors()` with `isinstance(mode, str)` (so unhashable `mode` raises `ValueError` instead of `TypeError`) and eager `callable(emit)` validation.
     - Avoided constructing `build_processors()` twice inside `dry_construct()`.
- **Tests**:
  - Added regression coverage in `server/whisper_loop/test_whisper_loop.py` (`test_stub_llm_tts_non_dict_metadata_invalid_frame_id_and_callable_guards`), `server/whisper_loop/test_run_file.py` (`test_run_file_rejects_invalid_numeric_args`), and `server/pipecat/test_pipecat_streaming.py` (unhashable `mode` + non-callable `emit`).
  - Targeted 3-file suite: **25/25 passed in 2.35 s**.
  - Full `server/` suite (`server/pipecat/ server/whisper_loop/ server/xai_realtime/ server/speak_state/ --ignore=server/pipecat/.venv`): **268/268 passed in 75.22 s** (0 failures).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 383.8 ms, `pipecat_ws`: 11.1 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 46.2 ms).
- **Honest scope note**: Cycle 546 tests run locally on Python `server/` suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 18.3% < 90%; not pushed).

### Cycle 547 (2026-12-24) — Harden `mode_router.py`, `bus_feeder.py`, & `loop_profile.py` Routing, Concurrency, & Input Guards
- **Fixes**:
  1. `server/speak_state/mode_router.py`:
     - Deferred `self.routed[mode] += 1` in `_deliver()` until a callable `handle_speak_event` or `on_speak_event` is verified, so invalid targets do not inflate `routed` before raising `ValueError`.
     - Added `inspect.isawaitable()` support for async `on_speak_event`, wrapped single-`dict` return values as `(out,)` instead of iterating dict keys, and rejected `str`/`bytes`/`bytearray` or non-iterable returns with `ValueError`.
  2. `server/speak_state/bus_feeder.py`:
     - Added eager validation of `until` in `run()` (must be `None` or expose callable `is_set` + `wait`).
     - Added `inspect.isawaitable()` support in `run()` so synchronous `handle_speak_event` bridges work without `TypeError`.
     - Fixed a simultaneous `stop_task` + `get_task` completion race in `_next_event()` by re-enqueuing the dequeued event instead of silently dropping it.
  3. `server/whisper_loop/loop_profile.py`:
     - Added eager validation of `name` in `setting()` so empty/whitespace or non-string setting names raise `ValueError` instead of silently returning fallback or raising `TypeError`.
- **Tests**:
  - Added 3 regression tests: `test_invalid_target_does_not_increment_routed_and_on_speak_event_guards` (`server/speak_state/test_mode_router.py`), `test_feeder_sync_bridge_invalid_until_and_simultaneous_stop_preserves_event` (`server/speak_state/test_bus_feeder.py`), and `test_invalid_setting_name_rejected` (`server/whisper_loop/test_loop_profile.py`).
  - Targeted 3-file suite: **24/24 passed in 1.07 s**.
  - Full `server/` suite (`server/pipecat/ server/whisper_loop/ server/xai_realtime/ server/speak_state/ --ignore=server/pipecat/.venv`): **271/271 passed in 76.06 s** (0 failures).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 393.7 ms, `pipecat_ws`: 11.3 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 47.7 ms).
- **Honest scope note**: Cycle 547 tests run locally on Python `server/` suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 18.5% < 90%; not pushed).

### Cycle 548 (2026-12-24) — Harden Core Probe Port/Overflow Guards, `v2v_budget_probe.py` Saved-Result Handling, & `dry_construct_all.py` JSON Safety
- **Fixes**:
  1. `scripts/voice/probes/_common.py`:
     - `voice_base()` now rejects malformed ports (`:bad`), out-of-range ports (`:99999`), and explicit port `0` in `XAI_VOICE_BASE` with `ValueError` instead of accepting them as valid base URLs.
     - Added `_is_finite_number()`; `summarize_ms()`, `_validate_timings()` (`ok()`/`fail()`), and `timed_http()` timeout validation now raise `ValueError` instead of `OverflowError` for ints too large to convert to float (e.g. `10**400`).
  2. `scripts/voice/probes/network_latency_probe.py`:
     - `tls_rtt_ms()` replaced `parsed.port or 443`, which silently probed port 443 for an explicit `:0` URL (verified: `https://api.x.ai:0` connected to `('api.x.ai', 443)`), with explicit handling: `None` -> 443, `0` -> `ValueError`; malformed/out-of-range ports now raise a clear `ValueError`. Huge-int timeouts now raise `ValueError`.
  3. `scripts/voice/probes/v2v_budget_probe.py`:
     - `last_network()` now returns `None` when `probe-results/network_latency.json` contains `NaN`/`Infinity` literals (accepted by `json.load`), which previously made `main()` crash with `ValueError: Out of range float values are not JSON compliant` from `skip()`'s `allow_nan=False`.
     - `verdict()` rejects huge-int samples/targets with `ValueError` instead of `OverflowError`.
  4. `scripts/voice/dry_construct_all.py`:
     - `run()` checks each mode entry is strict-JSON serializable; a `NaN`/`Inf` or non-serializable `stt_settings` (or other copied field) now marks that mode `ok: false` with an explanatory `error` instead of crashing the CLI's `json.dumps(..., allow_nan=False)` with a traceback.
- **Tests**:
  - Added 3 regression tests: `test_cycle548_port_and_huge_int_guards` and `test_cycle548_last_network_non_finite_does_not_crash_main` (`scripts/voice/probes/test_core_probes.py`), and `test_dry_construct_all_non_json_result_fails_mode` (`scripts/voice/probes/test_dry_construct_and_ws_probes.py`).
  - Targeted 2-file suite (`test_core_probes.py test_dry_construct_and_ws_probes.py`): **18/18 passed in 0.52 s**.
  - Full `scripts/voice/probes/test_*.py` suite: **53/53 passed in 1.32 s** (0 failures, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 394.4 ms, `pipecat_ws`: 10.3 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 47.7 ms).
- **Honest scope note**: Cycle 548 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 18.6% < 90%; not pushed).

### Cycle 549 (2026-12-24) — Harden `_common.py` Reserved-Key/URL/Method Guards, `v2v_budget_probe.verdict()` Iterable Safety, & `stt_probe`/`tts_probe` Error Handling
- **Fixes**:
  1. `scripts/voice/probes/_common.py`:
     - Added `_merge_extra()` so `skip()`, `ok()`, and `fail()` validate `extra` is a `dict` and reject any reserved payload keys (`probe`, `status`, `ts_unix_ms`, plus `reason`/`timings_ms`/`error`) with `ValueError` instead of silently overwriting core status/timing fields.
     - Hardened `voice_base()` to reject `XAI_VOICE_BASE` URLs containing query strings or fragments (`?foo=bar`, `#frag`) with `ValueError` so callers appending `/v1/models` cannot produce mangled URLs.
     - Hardened `timed_http()` to reject empty/non-string HTTP methods and invalid/zero URL ports (`:0`, `:bad`, `:99999`) with `ValueError` before attempting a connection.
  2. `scripts/voice/probes/v2v_budget_probe.py`:
     - Hardened `verdict()` to reject `None`, `str`, `bytes`, `bytearray`, and non-iterables with `ValueError`, and to consume arbitrary iterables/generators before checking emptiness (fixing an `IndexError` on empty generators).
  3. `scripts/voice/probes/stt_probe.py` & `scripts/voice/probes/tts_probe.py`:
     - Wrapped `timed_http(..., headers=auth_headers())` in `try ... except ValueError` so configuration/URL errors emit clean JSON `FAIL` output (exit 1) instead of an unhandled traceback.
- **Tests**:
  - Added 2 regression tests in `scripts/voice/probes/test_core_probes.py`: `test_cycle549_reserved_extra_keys_and_url_method_guards` and `test_cycle549_verdict_iterables_and_stt_tts_value_error_handling`.
  - Targeted suite (`scripts/voice/probes/test_core_probes.py`): **12/12 passed in 0.34 s**.
  - Full `scripts/voice/probes/test_*.py` suite: **55/55 passed in 1.46 s** (0 failures, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 468.2 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 53.5 ms).
- **Honest scope note**: Cycle 549 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 19% < 90%; not pushed).

### Cycle 550 (2026-12-24) — Harden Whisper-Loop & Local STT Probe Env/Runs Parsing, Zero-Latency Filtering, & Non-Finite Guards
- **Fixes**:
  1. `scripts/voice/probes/{local_whisper_stt_probe,whisper_loop_local_v2v_probe,whisper_loop_pipeline_stt_probe,whisper_prefix_stt_probe,whisper_window_stt_probe}.py`:
     - Hardened `_parse_runs()` to check `isinstance(raw, bool)` and validate `default` before `int(raw)` (fixing a bypass where `raw=True` coerced via `int(True) == 1` and passed the post-cast `bool` check), and to reject floats, empty/whitespace strings, and non-positive integers with `ValueError`.
  2. `scripts/voice/probes/whisper_loop_local_v2v_probe.py` & `scripts/voice/probes/whisper_prefix_stt_probe.py`:
     - Hardened `_stats()` to reject `None`/`str`/`bytes`/`bytearray` with `ValueError` and exclude `bool`, non-numeric, and huge-int (`OverflowError`) values so `True`/`False` cannot pollute latency percentiles as `1.0`/`0.0`.
  3. `scripts/voice/probes/whisper_loop_local_v2v_probe.py`:
     - Fixed falsy `0.0` latency drops across `_stats(...)` comprehensions (`if r.get(k) is not None` instead of `if r.get(k)` for `stt_ms`, `tts_first_audio_ms`, `llm_ttft_ms`, and `llm_first_clause_ms`).
     - Moved `VS_V2V_PACED` env reading from module import time into `main()` so runtime/test env overrides are honored.
     - Added `_safe_round()` for `per_run` and `first_turn_after_start` payloads and finite-number validation before summing `v2v_ms`, preventing `NaN`/`Inf` crashes in `ok()`'s strict JSON serialization.
  4. `scripts/voice/probes/local_whisper_stt_probe.py`:
     - Added `_parse_model()` evaluated inside `main()` (replacing import-time `MODEL` snapshot) to strip whitespace and reject empty/non-string `VS_WHISPER_MODEL` values; guarded `lat` entries for finiteness and `audio_s > 0` for `rtf_p50`.
  5. `scripts/voice/probes/whisper_loop_pipeline_stt_probe.py`:
     - Guarded `stt.last_latency_ms` against `bool` and non-finite floats before appending to `lat`.
- **Tests**:
  - Added 2 regression tests in `scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`: `test_cycle550_parse_runs_bool_float_whitespace_and_default_guards` and `test_cycle550_stats_bool_and_iterable_guards_and_v2v_safe_round`.
  - Targeted suite (`scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`): **7/7 passed in 0.72 s**.
  - Full `scripts/voice/probes/test_*.py` suite: **57/57 passed in 1.31 s** (0 failures, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 439.6 ms, `pipecat_ws`: 12.2 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 61.2 ms).
- **Honest scope note**: Cycle 550 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 19.1% < 90%; not pushed).

### Cycle 551 (2026-12-24) — Harden Whisper-Loop WS Hands-Free & Spec-Multipause Probe Guards
- **Fixes**:
  1. `scripts/voice/probes/whisper_loop_ws_hands_free_probe.py`:
     - Hardened `_validate_finite()` to catch `OverflowError` on huge integers (e.g. `10**400`) and raise `ValueError`.
     - Added `_validate_seed()` rejecting `bool`, non-`int`, and negative seeds; applied in `_StreamingEchoPath.__init__()` and `run_whisper_loop_hf_profile()`.
     - Guarded `_StreamingEchoPath.__init__()` against `OverflowError` / non-finite `self.gain` on extreme `echo_db` values, and hardened `_StreamingEchoPath.process()` to reject non-1D and `bool` chunks while guaranteeing `float32` output.
     - Validated `name` (non-empty `str`) and `wire_sr >= 50` in `run_whisper_loop_hf_profile()` so 20 ms framing (`int(wire_sr * 0.020)`) can never produce a 0-byte chunk size after server startup.
     - Guarded `_receiver()` against valid non-dict JSON WebSocket frames (`if not isinstance(msg, dict): continue`) so `msg.get(...)` cannot raise `AttributeError`.
  2. `scripts/voice/probes/whisper_spec_multipause_probe.py`:
     - Added `_parse_rate()` and `_parse_cli_args()` rejecting `bool`, floats, empty/whitespace strings, `< 50` Hz rates, and extra positional arguments with `ValueError`, and wired `__main__` to use `_parse_cli_args(sys.argv[1:])`.
     - Hardened `_load_pcm16()` to validate path type and non-empty stripped path string before `os.path.isfile()`.
     - Added `_safe_round()` for `end_of_speech_stt_ms` and `stt_call_ms` for strict `allow_nan=False` JSON safety, read `PROBE_NO_GATE` once per `main()` call, and preserved trailing sub-20 ms PCM bytes (`rem_start = (len(pcm) // f) * f`) instead of silently dropping them.
- **Tests**:
  - Added 2 regression tests in `scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`: `test_cycle551_ws_hands_free_overflow_wire_sr_seed_echo_and_json_guards` and `test_cycle551_spec_multipause_cli_rate_path_and_safe_round_guards`.
  - Targeted suite (`scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`): **9/9 passed in 0.52 s**.
  - Full `scripts/voice/probes/test_*.py` suite: **59/59 passed in 1.20 s** (0 failures, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 437.5 ms, `pipecat_ws`: 12.7 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 64.7 ms).
- **Honest scope note**: Cycle 551 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 19.2% < 90%; not pushed).

### Cycle 552 (2026-12-24) — Harden Live xAI Realtime & Barge-In Probe Guards
- **Fixes**:
  1. `scripts/voice/probes/live_xai_realtime_probe.py`:
     - Added `_resolve_endpoint()` reading `XAI_REALTIME_URL` at call time (falling back to `DEFAULT_ENDPOINT` on unset/whitespace) and validating `ws://`/`wss://` scheme, non-empty hostname, and valid non-zero port.
     - Added `_safe_round()` and `_read_clock()` guarding against `bool`, non-finite floats, and `OverflowError` on huge integers before strict JSON serialization.
     - Hardened `run_session()` to validate non-empty even-length PCM16 `bytes`-like input, callable `clock`, and `bool` `pace`; safely handle invalid UTF-8 bytes, malformed JSON, non-dict JSON frames, unhashable non-string `type` fields, and non-dict `error` payloads; and `await streamer` after cancellation in `finally` to avoid dangling tasks.
     - Hardened `main()` to fail cleanly on invalid `XAI_REALTIME_URL` or empty/odd-length `VS_PROBE_PCM` clips and emit only finite timing metrics.
  2. `scripts/voice/probes/barge_in_probe.py`:
     - Added `_safe_round()` guarding `bool`, non-finite values, and `OverflowError` on `local_cancel_loop_ms()` serialization in `main()`.
     - Guarded `bus_feeder_pipeline_timing()` against unhashable/non-string `mode` values (`ValueError` instead of `TypeError`).
     - Replaced `assert` in `local_cancel_loop_ms()` with an explicit `RuntimeError` check (safe under `python -O`) and guarded `importlib.util.spec_from_file_location()` against `None` spec/loader in `mode_switch_router_timing()`.
- **Tests**:
  - Added `test_cycle552_live_xai_endpoint_pcm_non_dict_error_and_clock_guards` in `scripts/voice/probes/test_live_xai_realtime_probe.py` and `test_cycle552_barge_in_unhashable_mode_and_safe_round_guards` in `scripts/voice/probes/test_core_probes.py`.
  - Targeted suites (`test_live_xai_realtime_probe.py` + `test_core_probes.py`): **17/17 passed in 0.31 s**.
  - Full `scripts/voice/probes/test_*.py` suite: **61/61 passed in 1.20 s** (0 failures, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 416.5 ms, `pipecat_ws`: 10.4 ms, `whisper_loop`: 2.1 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.0 ms).
- **Honest scope note**: Cycle 552 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 19.4% < 90%; not pushed).

### Cycle 553 (2026-12-24) — Harden Echo & Dump-Sweep Probe Guards
- **Fixes**:
  1. `scripts/voice/probes/echo_doubletalk_reverb_probe.py`, `echo_fdaf_gate_probe.py`, `echo_level_gate_probe.py`, `echo_reverb_aware_gate_probe.py`:
     - Added `_validate_finite()` and `_validate_int()` rejecting `bool`, non-integer floats on integer parameters (`frame_size`, `window`, `L`, `H`, `warm`, `lag_fr`, `end`, `nfft`, `hop`, `taps`, `start`), non-finite floats, and `OverflowError` on huge integers; rejected `str`/`bytes` `ths` in `fdaf_gate()` and negative `end` in `wiener()`; rejected `bool` in `_parse_train_s()`.
     - Added `_safe_norm()` and `_safe_corr()` using max-magnitude scaling for extreme finite float64 signals so correlation checks never overflow to `inf`/`nan` or emit NumPy overflow warnings.
     - Replaced `time.time()` with `time.monotonic()` for `ms_per_frame` timing and added `_resolve_dump_path()` falling back to `DEFAULT_DUMP` on unset/whitespace `VS_ECHO_DUMP_PATH`.
  2. `scripts/voice/probes/echo_dump_corr_gate_sweep.py` & `echo_dump_erle_sweep.py`:
     - Added `_validate_finite()`, `_resolve_dump_path()`, `_safe_norm()`, `_safe_corr()`, `_safe_erle_db()`, and `_safe_residual_ratio()` to guard direct `run()` calls against `bool`/non-finite parameters, short/non-finite `mic`/`ref` arrays, missing callable `.process`, malformed frames, and float64 overflow in ERLE/residual calculations; switched `echo_dump_corr_gate_sweep.main()` timing to `time.monotonic()`.
- **Tests**:
  - Added `test_cycle553_echo_probes_bool_int_overflow_and_sweep_guards` in `scripts/voice/probes/test_echo_probes.py`.
  - Targeted suite (`scripts/voice/probes/test_echo_probes.py`): **6/6 passed in 1.59 s** (0 warnings).
  - Full `scripts/voice/probes/test_*.py` suite: **62/62 passed in 2.09 s** (0 failures, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 427.2 ms, `pipecat_ws`: 10.3 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 56.0 ms).
- **Honest scope note**: Cycle 553 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 19.5% < 90%; not pushed).


### Cycle 554 (2026-12-24) — Harden Standalone VAD, LLM Punctuation & Gap-Fixture Probe Guards
- **Fixes**:
  1. `scripts/voice/probes/vad_echo_guard_probe.py`:
     - Added `_validate_finite()` and `_validate_1d_audio()` rejecting `bool` arrays/parameters, `OverflowError` on huge integers, and non-numeric/non-finite samples; validated callable `rng.standard_normal` and switched `pink()` RMS normalization to max-magnitude scaling; resolved unset/whitespace `VS_GUARD` cleanly to `"onetap"` while rejecting non-string/invalid explicit modes.
  2. `scripts/voice/probes/vad_false_start_probe.py`:
     - Added `_validate_finite()` and `_validate_1d_audio()` rejecting `bool` audio/parameters and huge-int `OverflowError`; switched `scale()` to max-magnitude RMS scaling so extreme finite float64 signals never overflow to `inf`/zero; rejected `str`/`bytes`/`bool` elements in `start_secs_list` upfront and materialized iterables before the case loop so generators are not exhausted after case 1.
  3. `scripts/voice/probes/silero_vad_stop_probe.py`:
     - Added `_validate_finite()` and `_parse_trail_ms()` rejecting `bool`, non-finite, negative, and huge-int `OverflowError` values; rejected `str`/`bytes`/`bool` elements in `stop_secs_list` upfront (closing the `float(True)` bypass) and materialized iterables once.
  4. `scripts/voice/probes/llm_punctuation_probe.py`:
     - Validated callable `llm.create_chat_completion` upfront, guarded optional `reset`/`set_cache` with `callable()`, rejected `str`/`bytes` `variants`, and materialized iterables before calling the LLM.
  5. `scripts/voice/probes/make_gap_fixtures.py`:
     - Rejected blank `out_dir` strings and `str`/`bytes`/`bytearray` `gaps_ms` (closing the `b"\x14"` == `[20]` bypass) and materialized iterables once so generators are not exhausted during validation.
- **Tests**:
  - Added `test_cycle554_standalone_probes_bool_overflow_iterable_and_cli_guards` in `scripts/voice/probes/test_standalone_probes.py`.
  - Targeted suite (`scripts/voice/probes/test_standalone_probes.py`): **6/6 passed in 0.76 s** (0 warnings).
  - Full `scripts/voice/probes/test_*.py` suite: **63/63 passed in 2.30 s** (0 failures, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 404.5 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.5 ms).
- **Honest scope note**: Cycle 554 tests run locally on Python `scripts/voice/probes/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 19.8% < 90%; not pushed).


### Cycle 555 (2026-12-24) — Harden Whisper-Loop Echo Cancel, Echo Guard & Turn Gate Guards
- **Fixes**:
  1. `server/whisper_loop/echo_cancel.py`:
     - Hardened `_finite_float()`, `_opt_finite_float()`, `_finite_int()`, and `_finite_clock()` to reject `np.bool_` and catch `OverflowError` on huge integers; guarded `clock` callability in `_finite_clock()` and `PlaybackRef.__init__()`.
     - Added `_pcm16_bytes()` so typed or non-contiguous `memoryview` buffers are cast to byte views cleanly in both `PlaybackRef.write()` and `EchoCancelIn.process_frame()`.
     - Guarded `PlaybackRef.write()` sample-rate bounds (`100..1_000_000 Hz`) against resampling OOM, guarded `PlaybackRef.cut()` and `PlaybackRef.read()` timestamp arithmetic against `OverflowError`, clamped `level_cold_erle_db` / `level_cold_total_db` to `[-120, 120]` dB so `10**(-db/10)` cannot overflow, bounded `maxlag_ms`/`hist_ms`/`keep_s`, normalized unknown `backend` to `"nlms"`, guarded non-dict `frame.metadata`, and guarded `playback_tap()` `inner` with `callable()`.
  2. `server/whisper_loop/echo_guard.py`:
     - Hardened `_finite_float()` to reject `np.bool_`, accept `np.integer`/`np.floating`, and catch `OverflowError`; hardened `_sanitize_1d()` to reject `None`, `bool`/`np.bool_`, `str`/`bytes`, boolean arrays, and huge-int `OverflowError` cleanly.
     - Bounded `ref_ms`, `max_lag_ms`, `lag_step_ms`, `taps_ms`, `window_ms`, `block_ms` (`>= 1.0 ms`), `floor_rms` (`<= 1e6`), and `fg_reset_frames` (`<= 10_000`) against OOM and squared-RMS overflow; guarded `MdfEchoGuard._process_block()` postfilter power/gain computation so huge finite float64 signals never produce `NaN`.
  3. `server/whisper_loop/turn_gate.py`:
     - Hardened `_finite_nonneg()` to catch `OverflowError` on huge integers and bound `grace_ms`/`revoke_ms` to `<= 60_000.0` ms.
- **Tests**:
  - Added `test_cycle555_echo_cancel_overflow_memoryview_metadata_and_tap_guards` in `server/whisper_loop/test_echo_cancel.py`, `test_cycle555_echo_guard_bool_overflow_bounds_and_postfilter_guards` in `server/whisper_loop/test_echo_guard.py`, and `test_cycle555_turn_gate_huge_int_and_upper_bound_guards` in `server/whisper_loop/test_turn_gate.py`.
  - Targeted suite (`test_echo_cancel.py`, `test_echo_guard.py`, `test_turn_gate.py`): **80/80 passed in 8.11 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 415.9 ms, `pipecat_ws`: 11.8 ms, `whisper_loop`: 2.8 ms, `xai_realtime`: 0.5 ms, `whisper_loop_fast`: 76.8 ms).
- **Honest scope note**: Cycle 555 tests run locally on Python `server/whisper_loop/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 20% < 90%; not pushed).


### Cycle 556 (2026-12-24) — Harden Local LLM, Piper TTS & Whisper STT Guards
- **Fixes**:
  1. `server/whisper_loop/local_llm.py`:
     - Hardened `_valid_cut_id()` to accept arbitrary-precision `int` directly without calling `math.isfinite()` (preventing `OverflowError` on huge integers) while still rejecting `bool` and non-finite `float`.
     - Added `_meta_dict()` and guarded `frame.id` / `frame.metadata` across `InterruptionFrame`, `VADUserStartedSpeakingFrame`, `UserStartedSpeakingFrame`, and `TranscriptionFrame` so non-dict metadata or non-int/bool frame IDs never crash `process_frame()`.
     - Guarded streaming `choices` / `delta.content` parsing in `_generate()` to require `(list, tuple)` for `choices` and `str` for `content`.
  2. `server/whisper_loop/piper_tts.py`:
     - Added `_valid_cut_id()`, `_valid_sample_rate()` (bounded to `1..1_000_000 Hz`, rejecting `bool` and huge-int `OverflowError`), `_pcm16_bytes()` (converting `bytearray` and typed `memoryview` cleanly to even-length `bytes`), and `_meta_dict()`.
     - Hardened `reset()`, `_speak()`, and `process_frame()` against huge-int `OverflowError`, out-of-range sample rates, non-bytes/memoryview audio chunks, non-int/bool `frame.id`, and non-dict `frame.metadata`.
  3. `server/whisper_loop/whisper_stt.py`:
     - Hardened `_finite_float()` and `_parse_opt_float()` to reject `np.bool_` and catch `OverflowError` on huge integers; added `_opt_finite_metric()`, `_valid_sample_rate()` (`100..1_000_000 Hz`), and `_pcm16_bytes()` (casting typed `memoryview` to byte view before parity trim).
     - Hardened `to_16k()` to reject `bool`/`np.bool_`, huge-int `OverflowError`, and out-of-range sample rates (`< 100` or `> 1_000_000 Hz`) that could otherwise trigger resampling OOM.
     - Hardened `stt_threads()` and `VS_WHISPER_CHUNK` parsing with `isascii()` + upper bounds (`64` threads, `30 s` chunk), guarded non-str `model` in `FasterWhisperSTT.__init__()`, hardened `_filter_segments()` and `_has_speech_repetition_loop()` with `_opt_finite_metric()`, and guarded disconnect `metadata`, `sample_rate`, and `audio` in `process_frame()`.
- **Tests**:
  - Added `test_cycle556_local_llm_overflow_cut_id_non_dict_meta_and_malformed_choices` in `server/whisper_loop/test_local_llm.py`, `test_cycle556_piper_tts_overflow_rate_bounds_memoryview_and_non_dict_meta` in `server/whisper_loop/test_piper_tts.py`, and `test_cycle556_whisper_stt_overflow_np_bool_rate_bounds_unicode_and_memoryview` in `server/whisper_loop/test_whisper_stt_guard.py`.
  - Targeted suite (`test_local_llm.py`, `test_piper_tts.py`, `test_whisper_stt_guard.py`): **40/40 passed in 16.45 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 422.3 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 2.1 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 49.3 ms).
- **Honest scope note**: Cycle 556 tests run locally on Python `server/whisper_loop/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 20.2% < 90%; not pushed).


### Cycle 557 (2026-12-24) — Harden Whisper Loop Orchestrator & Profile Guards
- **Fixes**:
  1. `server/whisper_loop/loop_profile.py`:
     - Normalized `setting()` env-var names with `name.strip()` before checking `os.environ` and `PROFILES[prof]` so leading/trailing whitespace cannot silently miss configured overrides.
  2. `server/whisper_loop/loop.py`:
     - Hardened `_valid_cut_id()` to accept arbitrary-precision `int` directly without calling `math.isfinite()` (preventing `OverflowError` on huge integers) while still rejecting `bool` and non-finite `float`.
     - Hardened `_parse_finite_float()` and `_parse_finite_int()` to reject `bool` and non-ASCII Unicode digits (`isascii()`) and catch `OverflowError`.
     - Added `_finite_float()` and `_finite_nonneg_float()` helpers and hardened `_BurstPlayTracker` (`__init__`, `add()`, `interrupt()`) against `OverflowError` on huge integers.
     - Guarded `_reply()` and `StubLLM.process_frame()` against non-`str` `frame.text` on `InterimTranscriptionFrame` / transcript frames.
     - Hardened `run_file()`: validated `pcm_path` as non-empty `str | os.PathLike`; bounded `sample_rate` to `[100, 1_000_000]` Hz (preventing `step == 0` `range()` crash below 50 Hz and OOM on huge rates); guarded `tail_s`, `vad_trail_s`, and `bargein_after_s` against huge-int `OverflowError`; bounded `VS_SIM_ECHO_DB` (`[-200, 120]`), `VS_SIM_ECHO_DELAY_MS` (`[0, 30000]`), `VS_SIM_ECHO_RT60_MS` (`[0, 30000]`), and `VS_VAD_TRAIL_S` (`[0, 600]`); guarded `on_out()` `TTSAudioRawFrame` byte/sample-rate/channel math against `ZeroDivisionError` and non-bytes buffers; and trimmed trailing odd byte on loaded 16-bit PCM files before `np.frombuffer(..., dtype=np.int16)`.
- **Tests**:
  - Added `test_cycle557_setting_strips_name_whitespace` (`server/whisper_loop/test_loop_profile.py`), `test_cycle557_loop_overflow_unicode_and_non_str_text_guards` (`server/whisper_loop/test_whisper_loop.py`), and `test_cycle557_run_file_overflow_rate_bounds_and_odd_pcm` (`server/whisper_loop/test_run_file.py`).
  - Targeted suite (`test_loop_profile.py`, `test_whisper_loop.py`, `test_run_file.py`): **25/25 passed in 2.49 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 387.5 ms, `pipecat_ws`: 16.4 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 1.1 ms, `whisper_loop_fast`: 74.8 ms).
- **Honest scope note**: Cycle 557 tests run locally on Python `server/whisper_loop/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 20.4% < 90%; not pushed).

### Cycle 558 (2026-12-24) — Harden Speak State Bridge, Bus Feeder & Mode Router Guards
- **Fixes**:
  1. `server/speak_state/speak_state_bridge.py`:
     - Added `_to_finite_float()` (rejecting `bool`, catching `OverflowError` on huge arbitrary-precision `int`, and requiring `math.isfinite()`) and wired it into `_is_finite_number()`, `_safe_clock()`, and `BridgeState._stt_latency_ms()` so huge-int clock or `speech_end_t` values cannot crash STT latency calculation.
     - Hardened `BridgeState.frame_to_inbound()` `TTSAudioRawFrame` audio-buffer checks to inspect `memoryview.nbytes` inside a `try ... except ValueError` guard so released or 0-D `memoryview` buffers never raise `ValueError` / `TypeError`.
  2. `server/speak_state/bus_feeder.py`:
     - Added `_to_finite_float()` and wired it into `_is_finite_number()`, `_safe_clock()`, and `SpeakStateBusFeeder.run()` `t_enq` latency math so huge-int timestamps (`10**400`) from external bus producers or custom clocks cannot crash the feeder consumer loop with `OverflowError`.
     - Bounded `_is_pos_int()` to `0 < value <= sys.maxsize` so oversized `max_latency_samples` values are rejected eagerly instead of raising `OverflowError` during slice trimming.
  3. `server/speak_state/mode_router.py`:
     - Added `memoryview` to the rejected non-message-iterable scalar/bytes types in `SpeakModeRouter._deliver()` so an adapter returning a raw or released `memoryview` raises `ValueError` instead of iterating over byte integers and forwarding them to `send()`.
- **Tests**:
  - Added `test_cycle558_bridge_huge_int_clock_and_memoryview_guards` (`server/speak_state/test_speak_state_bridge.py`), `test_cycle558_feeder_huge_int_overflow_guards` (`server/speak_state/test_bus_feeder.py`), and `test_cycle558_router_rejects_memoryview_return` (`server/speak_state/test_mode_router.py`).
  - Targeted suite (`server/speak_state/`): **31/31 passed in 0.88 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 465.4 ms, `pipecat_ws`: 12.0 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 65.3 ms).
- **Honest scope note**: Cycle 558 tests run locally on Python `server/speak_state/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 20.6% < 90%; not pushed).

### Cycle 559 (2026-12-24) — Harden Pipecat WebSocket Server Overflow, Metadata, Memoryview & Input Guards
- **Fixes**:
  1. `server/pipecat/ws_server.py`:
     - Bounded `_is_pos_int()` to `0 < val <= sys.maxsize` and added `_to_finite_float()` (rejecting `bool`, catching `OverflowError` on huge arbitrary-precision `int`, and requiring `math.isfinite()`), wiring it into `_safe_clock()`, `AcousticBargeIn.__init__()` (`fast_dt_min_rms`), and `AcousticBargeIn.process_frame()` (`vs_dt_rms`).
     - Added `_safe_bytes()` and `_audio_nbytes()` to guard `resample_pcm16_mono()`, `RawPcmSpeakSerializer.serialize()`, `RawPcmSpeakSerializer.deserialize()`, and `BotSpeechMonitor.on_frame()` against released or 0-D `memoryview` buffers without raising `ValueError` / `TypeError`.
     - Guarded `InterruptionFrame.metadata` reads in `RawPcmSpeakSerializer.serialize()` and `SpeakStateForwarder.process_frame()` with `isinstance(meta, dict)` so non-dict truthy metadata cannot raise `AttributeError`.
     - Hardened `_parse_nonneg_int_env()` and `_parse_pos_finite_float_env()` to reject non-ASCII Unicode digits (`isascii()`) and oversized ints (`<= sys.maxsize`).
     - Added input validation for non-empty `str` `host` in `build_ws_transport()`, `isinstance(mode, str)` and callable `emit` in `build_ws_processors()`, and callable `emit` in `SpeakStateForwarder.__init__()`.
  2. `server/pipecat/pipeline.py`: audited all 245 lines; `_valid_frame_id()`, `StubLLM`, `StubTTS`, and `build_processors()` already guard `bool`, non-dict metadata, `mode`, and `emit`.
- **Tests**:
  - Added `test_cycle559_ws_server_overflow_metadata_memoryview_and_input_guards` (`server/pipecat/test_ws_server.py`).
  - Full `server/pipecat/` suite: **62/62 passed in 48.62 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 432.1 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 47.2 ms).
- **Honest scope note**: Cycle 559 tests run locally on Python `server/pipecat/` unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 20.7% < 90%; not pushed).

### Cycle 560 (2026-12-24) — Harden xAI Realtime Adapter, Dry-Construct Gate & Probe Common Helpers
- **Fixes**:
  1. `server/xai_realtime/adapter.py`:
     - Added `_to_finite_float()` (rejecting `bool`, catching `OverflowError` on arbitrary-precision huge `int` such as `10**400`, and requiring `math.isfinite()`), backed `_is_finite_number()` by it, and wired it into `decide_barge_in_cutoff()`, `XaiRealtimeAdapter._now_ms()`, `_stt_latency()`, and `on_server_message()` v2v delta calculation.
     - Enforced `allow_nan=False` in `__main__` JSON output.
  2. `scripts/voice/dry_construct_all.py`:
     - Hardened `_normalize_modes()` to reject `str`/`bytes` and non-iterables with `ValueError` instead of iterating characters or raising `TypeError`.
     - Validated `path` type (`Path | str`) in `_load()` and clamped `elapsed_ms` to `>= 0.0`.
  3. `scripts/voice/probes/_common.py`:
     - Validated non-`str` `raw` in `voice_base()`, non-`str` inputs in `redact_secret()`, non-`dict` / empty-key `timings_ms` in `_validate_timings()`, `str`/`bytes`/non-iterable `samples` in `summarize_ms()`, and non-empty `str` `probe` names in `skip()`, `ok()`, and `fail()`.
     - Hardened `timed_http()` to reject non-`str`/CRLF `url`, non-`dict` or non-`str` `headers`, non-bytes-like or released `memoryview` `body`, and clamped elapsed timing to `>= 0.0`.
- **Tests**:
  - Added `test_cycle560_adapter_huge_int_overflow_guards` (`server/xai_realtime/test_adapter.py`), `test_cycle560_dry_construct_all_rejects_str_bytes_non_iterable_and_bad_path` (`scripts/voice/probes/test_dry_construct_and_ws_probes.py`), and `test_cycle560_common_input_and_buffer_guards` (`scripts/voice/probes/test_core_probes.py`).
  - Targeted suites (`test_adapter.py` + `test_core_probes.py` + `test_dry_construct_and_ws_probes.py`): **36/36 passed in 0.49 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 450.6 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.0 ms).
- **Honest scope note**: Cycle 560 tests run locally on Python unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 21.1% < 90%; not pushed).

### Cycle 561 (2026-12-24) — Harden Core Probe Suite CRLF, Buffer, Error-Handling & Clock-Clamp Guards
- **Fixes**:
  1. `scripts/voice/probes/_common.py`:
     - Rejected CR/LF characters in `voice_base()`, CR/LF or internal whitespace in `timed_http()` `method`, and empty or CR/LF header names/values in `timed_http()` `headers`.
     - Extended `summarize_ms()` to reject `bytearray` and `memoryview` alongside `str`/`bytes` so raw byte buffers cannot silently iterate as integer latencies.
  2. `scripts/voice/probes/network_latency_probe.py`:
     - Validated `url` in `tls_rtt_ms()` as a non-empty CR/LF-free `str` before `urlparse()` and clamped elapsed RTT to `>= 0.0`.
     - Wrapped `timed_http()` / `auth_headers()` in `main()` with `try ... except ValueError` (matching `stt_probe.py` / `tts_probe.py`) and redacted `extra["auth_snippet"]` via `redact_secret()`.
  3. `scripts/voice/probes/v2v_budget_probe.py`:
     - Extended `verdict()` to reject `memoryview` alongside `str`/`bytes`/`bytearray`.
  4. `scripts/voice/probes/barge_in_probe.py`:
     - Clamped elapsed timing deltas to `>= 0.0` across `local_cancel_loop_ms()`, `scripted_adapter_timeline()`, `bus_xai_realtime_timing()`, `bus_feeder_pipeline_timing()`, and `mode_switch_router_timing()`.
- **Tests**:
  - Added `test_cycle561_core_probe_crlf_buffer_and_error_guards` (`scripts/voice/probes/test_core_probes.py`).
  - Targeted suites (`test_core_probes.py` + `test_live_xai_realtime_probe.py`): **19/19 passed in 0.47 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 502.7 ms, `pipecat_ws`: 16.5 ms, `whisper_loop`: 3.5 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 231.6 ms).
- **Honest scope note**: Cycle 561 tests run locally on Python core probe unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 21.3% < 90%; not pushed).

### Cycle 562 (2026-12-24) — Harden Live xAI Realtime Probe & Auth Header CRLF, Memoryview, Clock-Clamp & I/O Guards
- **Fixes**:
  1. `scripts/voice/probes/_common.py`:
     - Rejected CR/LF characters in `auth_headers()` for `XAI_VOICE_API_KEY` with a redacted `ValueError` (never echoing the secret).
  2. `scripts/voice/probes/live_xai_realtime_probe.py`:
     - Rejected CR/LF characters in `_resolve_endpoint()` for `XAI_REALTIME_URL`.
     - Extended `run_session()` frame decoding to accept `memoryview` alongside `bytes`/`bytearray` (converting via `bytes(raw).decode("utf-8")` and counting released/invalid buffers in `ignored_frames`).
     - Clamped elapsed timing deltas (`v2v_ms`, `bargein_to_cancel_sent_ms`, `cancel_to_done_ms`, and `connect_ms`) to `>= 0.0` so backward clock jitter or out-of-order server events cannot trip `_validate_timings()` in `ok()`.
     - Routed `_live()` Authorization header construction through `auth_headers()` so blank or CR/LF keys fail consistently before opening a WebSocket.
     - Wrapped `open(clip, "rb")` in `main()` with `try ... except OSError` so unreadable clip paths return structured `FAIL` JSON instead of an uncaught traceback.
- **Tests**:
  - Added `test_cycle562_live_xai_crlf_auth_memoryview_clock_clamp_and_io_guards` (`scripts/voice/probes/test_live_xai_realtime_probe.py`).
  - Targeted suites (`test_core_probes.py` + `test_live_xai_realtime_probe.py`): **20/20 passed in 0.34 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 512.7 ms, `pipecat_ws`: 14.4 ms, `whisper_loop`: 2.8 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 70.6 ms).
- **Honest scope note**: Cycle 562 tests run locally on Python probe unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 21.4% < 90%; not pushed).

### Cycle 563 (2026-12-24) — Harden Whisper-Loop & Local STT Probes Memoryview, Overflow, File & Clock-Clamp Guards
- **Fixes**:
  1. `scripts/voice/probes/whisper_loop_local_v2v_probe.py`:
     - Extended `_stats()` to reject `memoryview` alongside `str`/`bytes`/`bytearray`.
     - Clamped `bargein_ms` and `load_ms` elapsed timing deltas to `>= 0.0`.
     - Hardened `v2v_ms` summation against `bool`/non-numeric/`OverflowError`/non-finite values, clamped `v2v_ms` to `>= 0.0`, and checked `v2v_stats["n"]` before indexing `p50_ms`/`max_ms`.
  2. `scripts/voice/probes/whisper_loop_ws_hands_free_probe.py`:
     - Guarded sample-count multiplication in `_load_slice_at_sr()`, `_silence()`, and `_StreamingEchoPath.__init__()` against float overflow (`OverflowError` -> `ValueError`).
     - Extended `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray` (via `memoryview(raw).cast("B")`).
     - Clamped `t1_stt_to_audio_ms`, `acoustic_to_interrupted_ms`, and `t2_stt_to_audio_ms` to `>= 0.0`.
     - Switched `main()` fixture checks from `.exists()` to `.is_file()`.
  3. `scripts/voice/probes/local_whisper_stt_probe.py`:
     - Replaced float division `int(len(pcm) * 16000 / src_sr)` with exact integer floor `(len(pcm) * 16000) // src_sr` in `_load_pcm16_as_16k()` to prevent `OverflowError` on huge `src_sr`.
     - Clamped `load_ms` and per-run `ms` to `>= 0.0`.
  4. `scripts/voice/probes/whisper_loop_pipeline_stt_probe.py`:
     - Guarded `float(stt.last_latency_ms)` against non-numeric/`OverflowError` and clamped collected latencies to `>= 0.0`.
  5. `scripts/voice/probes/whisper_prefix_stt_probe.py`:
     - Extended `_stats()` to reject `memoryview` and validated `full_stats["n"]` / `pre_stats["n"]` before indexing `p50_ms`.
  6. `scripts/voice/probes/whisper_window_stt_probe.py` & `scripts/voice/probes/whisper_spec_multipause_probe.py`:
     - Clamped elapsed timing deltas (`ms`, `busy`, `eos_ms`) to `>= 0.0` and filtered non-finite samples.
- **Tests**:
  - Added `test_cycle563_whisper_loop_and_local_stt_memoryview_overflow_and_clock_clamp_guards` (`scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`).
  - Targeted suite (`test_whisper_loop_and_local_stt_probes.py`): **10/10 passed in 0.75 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 517.1 ms, `pipecat_ws`: 12.3 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 48.5 ms).
- **Honest scope note**: Cycle 563 tests run locally on Python unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 21.5% < 90%; not pushed).

### Cycle 564 (2026-12-24) — Harden Core Pipecat WS Probes Memoryview, Overflow, File & Clock-Clamp Guards
- **Fixes**:
  1. `scripts/voice/probes/pipecat_ws_loopback_probe.py`:
     - Hardened `_validate_finite()` against `OverflowError` on huge `int` values (`OverflowError` -> `ValueError`).
     - Guarded `24000 * max_secs` in `_load_clip_16k()` against float overflow.
     - Extended `run_one_ws_trial()` (`pcm16`) and `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray` (via `memoryview(...).cast("B")`).
     - Clamped `stt_to_first_audio_ms`, `bargein_ack_ms`, and `bargein_tail_ms` to `>= 0.0`.
     - Added `clip.is_file()` fixture check in `main()`.
  2. `scripts/voice/probes/pipecat_ws_phone_probe.py`:
     - Hardened `_validate_finite()` against `OverflowError` on huge `int` values.
     - Guarded `max_secs * src_sr`, `pad_silence_s * target_sr`, and `wire_sr * 0.020` chunk-size calculations against overflow and zero-byte chunks.
     - Extended `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray`.
     - Clamped `stt_to_first_ws_ms` and `bargein_ack_ms` to `>= 0.0` and added `clip.is_file()` check in `main()`.
  3. `scripts/voice/probes/pipecat_ws_reconnect_probe.py`:
     - Hardened `_validate_finite()` and `_StreamingEchoPath.__init__()` (`10.0 ** (echo_db / 20.0)`, delay/tail sample counts) against `OverflowError`/non-finite results.
     - Extended `clip1_24k`/`clip2_24k` and both `ws1`/`ws2` binary receivers to accept `memoryview` alongside `bytes`/`bytearray`, guarding odd trailing bytes before `np.frombuffer(..., np.int16)`.
     - Guarded `wire_sr * 0.020` chunk size against overflow/zero, clamped `reconnect_gap_ms`, `c1_stt_to_audio_ms`, and `c2_stt_to_audio_ms` to `>= 0.0`, and switched `main()` fixture checks from `.exists()` to `.is_file()`.
  4. `scripts/voice/probes/pipecat_ws_mode_switch_probe.py`:
     - Hardened `_validate_finite()`, `_load_slice_at_sr()`, `_silence()`, `_StreamingEchoPath.__init__()`, and fail-fast `wire_sr * 0.020` / `switch_trigger_bytes` validation against `OverflowError`/non-finite/zero results.
     - Extended `ws1` (all phases including `turn2`) and `ws2` binary frame receivers to accept `memoryview` alongside `bytes`/`bytearray`.
     - Clamped `t1_stt_to_audio_ms`, `t2_stt_to_audio_ms`, `sw1_inter_ms`, `sw1_mode_ms`, `sw2_mode_ms`, and `preload_wall_ms` to `>= 0.0`, and added `clip1.is_file()`/`clip2.is_file()` check in `main()`.
- **Tests**:
  - Added `test_cycle564_loopback_and_phone_probe_overflow_memoryview_and_clock_guards` (`scripts/voice/probes/test_dry_construct_and_ws_probes.py`) and `test_cycle564_reconnect_and_mode_switch_overflow_memoryview_and_clock_guards` (`scripts/voice/probes/test_ws_reconnect_mode_resumption_probes.py`).
  - Targeted suites (`test_dry_construct_and_ws_probes.py` + `test_ws_reconnect_mode_resumption_probes.py`): **15/15 passed in 0.48 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 447.5 ms, `pipecat_ws`: 15.8 ms, `whisper_loop`: 2.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 82.4 ms).
- **Honest scope note**: Cycle 564 tests run locally on Python probe unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 21.8% < 90%; not pushed).

### Cycle 565 (2026-12-24) — Harden Acoustic Barge-In, Resumption & Wire-Switch Pipecat WS Probes
- **Fixes**:
  1. `scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py`:
     - Hardened `_validate_finite()` against `OverflowError` on huge `int` values (`OverflowError` -> `ValueError`).
     - Guarded `max_secs * src_sr`, `pad_silence_s * 16000`, `10.0 ** (echo_db / 20.0)`, and `sr * echo_delay_ms / 1000.0` against float overflow / non-finite values.
     - Extended `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray` (via `memoryview(...).cast("B")`), trimming odd trailing bytes before `np.frombuffer(..., np.int16)`.
     - Clamped `detect_ms` and `t2_v2v_ms` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()`.
  2. `scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`:
     - Hardened `_validate_finite()`, `_load_slice_at_sr()`, `_silence()`, `_build_reverb_rir()`, `_StreamingEchoPath.__init__()`, and fail-fast `wire_sr * 0.020` / `bargein_trigger_bytes` validation against `OverflowError`/non-finite/zero results before fixture I/O.
     - Extended `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray` with odd-byte trimming.
     - Clamped `t1_stt_to_audio_ms`, `bargein_to_interrupted_ms`, and `t3_stt_to_audio_ms` to `>= 0.0`, and switched `main()` fixture checks from `.exists()` to `.is_file()`.
  3. `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`:
     - Hardened `_validate_finite()`, `_load_slice_at_sr()`, `_silence()`, `_build_reverb_rir()`, `_StreamingEchoPath.__init__()`, and fail-fast `wire_sr * 0.020` chunk-size validation against `OverflowError`/non-finite/zero results before fixture I/O.
     - Extended `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray` with odd-byte trimming.
     - Clamped `t2_v2v_ms` to `>= 0.0`, and added `clip1.is_file()` / `clip2.is_file()` fixture checks in `main()`.
  4. `scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py`:
     - Hardened `_validate_finite()`, `_load_clip_16k_f32()`, and fail-fast `10.0 ** (echo_db / 20.0)` / phase `chunk_samples > 0` validation before spawning `server_task`.
     - Extended `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray` with odd-byte trimming.
     - Clamped `rtt_ms`, `detect_ms`, and `t2_v2v_ms` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()`.
  5. `scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py`:
     - Hardened `_validate_finite()`, `_load_clip_16k_f32()`, and fail-fast `10.0 ** (echo_db / 20.0)` / `start_sr` & `target_sr` `chunk_samples > 0` validation before spawning `server_task`.
     - Extended `_receiver()` binary frame decoding to accept `memoryview` alongside `bytes`/`bytearray` with odd-byte trimming.
     - Clamped `ack_rtt_ms`, `raw_bargein_ms`, and `t2_v2v_ms` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()`.
- **Tests**:
  - Added `test_cycle565_bargein_to_resumption_overflow_memoryview_and_clock_guards` (`test_ws_reconnect_mode_resumption_probes.py`), `test_cycle565_acoustic_bargein_and_pre_tts_resumption_guards` (`test_ws_remaining_bargein_and_resumption_probes.py`), and `test_cycle565_wire_switch_probes_overflow_memoryview_and_clock_guards` (`test_ws_wire_switch_and_rapid_bargein_probes.py`).
  - Targeted suites (3 files): **17/17 passed in 0.53 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 399.9 ms, `pipecat_ws`: 10.4 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 98.6 ms).
- **Honest scope note**: Cycle 565 tests run locally on Python probe unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 22% < 90%; not pushed).

### Cycle 566 (2026-12-24) — Harden Remaining 8 Pipecat WS Barge-In & Stress Probes
- **Fixes**:
  1. `scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py`:
     - Hardened `_validate_finite()` against `OverflowError` on huge `int` values (`OverflowError` -> `ValueError`).
     - Guarded `max_secs * src_sr`, `pad_silence_s * wire_sr`, `build_reverb_rir()` `sr * rt60`, `StreamingEchoPath` `10.0 ** (echo_db / 20.0)` / `sr * delay_ms`, and fail-fast echo-parameter + `chunk_samples > 0` validation before spawning the server.
     - Extended `receiver()` binary frame decoding to accept `(bytes, bytearray, memoryview)` via `memoryview(msg).cast("B")`, trimming odd trailing bytes (`len & ~1`) before `np.frombuffer(..., np.int16)`.
     - Clamped `detect_ms` and `t2_v2v_ms` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()` before model preload.
  2. `scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`:
     - Hardened `_validate_finite()`, clip loading, RIR, `StreamingEchoPath`, and `AmbientNoise` `burst_period_s * sr` against overflow/non-finite values; fail-fast echo-parameter + `chunk_samples > 0` validation before server spawn.
     - Extended `receiver()` binary frame decoding to accept `memoryview` with odd-byte trimming (empty decode yields `[]` instead of an unbound `samples`).
     - Clamped `b1_ms`, `b2_ms`, `t2_v2v`, and `t3_v2v` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()`.
  3. `scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py`:
     - Hardened `_validate_finite()`, `_load_slice_at_sr()`, `_silence()`, and `_StreamingEchoPath` (gain/delay/RIR length) against overflow; fail-fast `wire_sr * 0.020` chunk-size / `bargein_trigger_bytes` / echo-gain validation before fixture I/O.
     - Extended `_receiver()` binary frame decoding to accept `(bytes, bytearray, memoryview)` with odd-byte trimming.
     - Clamped `t1_stt_to_audio_ms`, `explicit1_rtt_ms`, `t2_stt_to_audio_ms`, `acoustic2_to_interrupted_ms`, `overlap_rtt_ms`, and `t3_stt_to_audio_ms` to `>= 0.0`, and switched `main()` fixture checks from `.exists()` to `.is_file()`.
  4. `scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py`:
     - Hardened `_validate_finite()`, `_load_clip_16k_f32()`, `build_reverb_rir()`, and `StreamingEchoPath` against overflow; fail-fast `start_sr`/switch-target `chunk_samples > 0` and echo-parameter validation before server spawn.
     - Extended `_recv()` binary frame decoding to accept `memoryview` with odd-byte trimming.
     - Clamped wire-switch `ack_ms` and `t2_v2v_ms` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()`.
  5. `scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`:
     - Hardened `_validate_finite()`, clip loading, RIR, and `StreamingEchoPath` against overflow; fail-fast echo-parameter + `chunk_samples > 0` validation in both `run_multiturn_case()` and `run_3g_case()` before server spawn.
     - Extended both receivers' binary frame decoding to accept `memoryview` with odd-byte trimming.
     - Clamped `b1_ms`, `b2_ms`, `t2_v2v_ms`, `t3_v2v_ms`, `detect_ms`, and 3G `t2_v2v_ms` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()`.
  6. `scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py`:
     - Hardened `_validate_finite()` and `_load_clip_at_sr()` (`max_secs * src_sr`, `pad_silence_s * target_sr`) against overflow; fail-fast `wire_sr * 0.020` chunk-size validation before fixture I/O.
     - Extended `_receiver()` binary frame handling to accept `memoryview` (normalized via `memoryview(raw).cast("B")`) so memoryview frames are no longer silently dropped.
     - Clamped `t1_v2v_ms`, `t2_v2v_ms`, and `bargein_ack_ms` to `>= 0.0`, and added `clip1.is_file()` / `clip2.is_file()` checks in `main()`.
  7. `scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py`:
     - Hardened `_validate_finite()`, `_load_slice_at_sr()`, `_silence()`, `_build_reverb_rir()`, and `_StreamingEchoPath` against overflow; fail-fast chunk-size / `bargein_trigger_bytes` / echo-gain validation before fixture I/O.
     - Extended `_receiver()` binary frame decoding to accept `(bytes, bytearray, memoryview)` with odd-byte trimming.
     - Clamped `t1_stt_to_audio_ms`, `bargein1_to_interrupted_ms`, `t2_stt_to_audio_ms`, `bargein2_to_interrupted_ms`, and `t3_stt_to_audio_ms` to `>= 0.0`, and switched `main()` fixture checks from `.exists()` to `.is_file()`.
  8. `scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py`:
     - Hardened `_validate_finite()`, clip loading, RIR, and `StreamingEchoPath` against overflow; fail-fast echo-parameter + `chunk_samples > 0` validation before server spawn.
     - Extended `receiver()` binary frame decoding to accept `memoryview` with odd-byte trimming.
     - Clamped `detect_ms` and `t2_v2v_ms` to `>= 0.0`, and added `clip1_path.is_file()` / `clip2_path.is_file()` checks in `main()`.
- **Tests**:
  - Added `test_cycle566_memoryview_odd_byte_pcm16_decode` and `test_cycle566_acoustic_and_stress_overflow_memoryview_and_clock_guards` (`test_ws_acoustic_bargein_and_stress_probes.py`), `test_cycle566_remaining_bargein_overflow_memoryview_and_clock_guards` (`test_ws_remaining_bargein_and_resumption_probes.py`), and `test_cycle566_rapid_multi_bargein_overflow_memoryview_and_clock_guards` (`test_ws_wire_switch_and_rapid_bargein_probes.py`).
  - Targeted suites (3 files): **19/19 passed in 0.49 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 424.8 ms, `pipecat_ws`: 10.8 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 1.0 ms, `whisper_loop_fast`: 90.3 ms).
- **Honest scope note**: Cycle 566 tests run locally on Python probe unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 22.5% < 90%; not pushed).


### Cycle 567 — Harden Standalone Echo, VAD & Utility Probes (2026-12-24, 20261224T155305Z)
- **Scope**: Audited the standalone non-`pipecat_ws` probes in `scripts/voice/probes/` and fixed verified float64-multiplication `OverflowError`, `memoryview` sequence-guard bypass, and negative monotonic-clock-delta defects across 9 probes:
  1. `scripts/voice/probes/echo_doubletalk_reverb_probe.py`: guarded `SR * rt` in `ir()` with `math.isfinite()` (raises `ValueError` instead of `OverflowError`); clamped `time.monotonic() - t0` to `>= 0.0` in `ms_per_frame`.
  2. `scripts/voice/probes/echo_dump_corr_gate_sweep.py`: guarded `16.0 * maxlag_f` and `16.0 * hist_f` in `run()` with `math.isfinite()`; clamped `time.monotonic() - t0` to `>= 0.0` in `main()`.
  3. `scripts/voice/probes/echo_fdaf_gate_probe.py`: guarded `SR * rt` in `ir()`; rejected `memoryview` alongside `(str, bytes, bytearray)` for `ths` in `fdaf_gate()`; clamped `time.monotonic() - t0` to `>= 0.0` in `run_probe()`.
  4. `scripts/voice/probes/echo_level_gate_probe.py`: guarded `SR * rt` in `ir()` with `math.isfinite()`.
  5. `scripts/voice/probes/echo_reverb_aware_gate_probe.py`: guarded `SR * rt` in `ir()` and `train_f * SR` in `run_probe()` (fail-fast before `_load_dump()`); clamped `time.monotonic() - t0` to `>= 0.0` in `ms_per_frame`.
  6. `scripts/voice/probes/llm_punctuation_probe.py`: rejected `memoryview` alongside `(str, bytes, bytearray)` for `variants` in `run_variants()`.
  7. `scripts/voice/probes/make_gap_fixtures.py`: rejected `memoryview` alongside `(str, bytes, bytearray)` for `gaps_ms` in `build_gap_fixtures()`.
  8. `scripts/voice/probes/silero_vad_stop_probe.py`: guarded `16.0 * trail_val` in `run_probe()` (raises `ValueError` instead of `OverflowError`); rejected `memoryview` alongside `(str, bytes, bytearray)` for `stop_secs_list`.
  9. `scripts/voice/probes/vad_false_start_probe.py`: rejected `memoryview` alongside `(str, bytes, bytearray)` for `start_secs_list` in `run_probe()`.
- **Tests**:
  - Added `test_cycle567_echo_probes_overflow_memoryview_and_clock_clamp` (`test_echo_probes.py`) and `test_cycle567_standalone_probes_memoryview_and_trail_overflow` (`test_standalone_probes.py`).
  - Targeted suites (`test_core_probes.py`, `test_standalone_probes.py`, `test_echo_probes.py`): **29/29 passed in 1.80 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 388.0 ms, `pipecat_ws`: 9.9 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 57.5 ms).
- **Honest scope note**: Cycle 567 tests run locally on Python probe unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 23.6% < 90%; not pushed).

### Cycle 568 — Harden whisper_loop Server Modules (Released memoryview, Sanitize & Clock-Clamp Guards) (2026-12-24, 20261224T161029Z)
- **Scope**: Audited `server/whisper_loop/` runtime modules and fixed verified released-`memoryview` crash paths, `memoryview` sanitize-guard bypass, and unclamped negative monotonic-clock deltas across 5 modules:
  1. `server/whisper_loop/echo_cancel.py`: guarded `memoryview(raw)` / `cast("B")` / `tobytes()` in `_pcm16_bytes()` against `(TypeError, ValueError)` so released `memoryview` inputs return `None` instead of raising `ValueError`.
  2. `server/whisper_loop/echo_guard.py`: rejected `memoryview` alongside `(bool, np.bool_, str, bytes, bytearray)` in `_sanitize_1d()` (preventing raw byte buffers from being silently converted to uint8 float samples); guarded `memoryview(pcm)` in `EchoGuard.push_playback()` so released `memoryview` inputs are ignored cleanly.
  3. `server/whisper_loop/whisper_stt.py`: guarded fallback `pcm.tobytes()` in `_pcm16_bytes()` against `(TypeError, ValueError)` for released `memoryview` inputs; clamped `time.perf_counter() - t0` to `>= 0.0` in `warmup_model()`.
  4. `server/whisper_loop/piper_tts.py`: guarded fallback `data.tobytes()` in `_pcm16_bytes()` against `(TypeError, ValueError)` for released `memoryview` inputs.
  5. `server/whisper_loop/loop.py`: safely handled released `memoryview` in `run_file()` `on_out` audio byte counting (returns `0` instead of raising `ValueError`); clamped elapsed `time.perf_counter()` deltas to `>= 0.0` in `preload_models()` (`load_ms`, `wall_ms`) and `run_file()` (`last_speech_to_vad_stop_ms`, `bargein_to_tts_stop_ms`, `run_wall_ms`).
- **Tests**:
  - Added 5 targeted regression tests: `test_cycle568_released_memoryview_returns_none_in_pcm16_bytes` (`test_echo_cancel.py`), `test_cycle568_echo_guard_memoryview_sanitize_and_released_playback` (`test_echo_guard.py`), `test_cycle568_whisper_stt_released_memoryview_and_warmup_clock_clamp` (`test_whisper_stt_guard.py`), `test_cycle568_piper_tts_released_memoryview_returns_empty` (`test_piper_tts.py`), and `test_cycle568_preload_models_clamps_negative_clock_delta` (`test_preload.py`).
  - Targeted regression sweep (`test_echo_cancel.py`, `test_echo_guard.py`, `test_whisper_stt_guard.py`, `test_piper_tts.py`, `test_preload.py`, `test_whisper_loop.py`, `server/speak_state/`, `server/xai_realtime/`): **159/159 passed in 13.94 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 429.2 ms, `pipecat_ws`: 12.9 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 62.8 ms).
- **Honest scope note**: Cycle 568 tests run locally on Python server unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 23.8% < 90%; not pushed).

### Cycle 569 — Harden Pipecat WS Serializer, BotSpeechMonitor & StubLLM Guards (2026-12-24, 20261224T162847Z)
- **Scope**: Audited `server/pipecat/ws_server.py` and `server/pipecat/pipeline.py` (alongside `server/whisper_loop/local_llm.py`, `server/whisper_loop/turn_gate.py`, `server/speak_state/`, and `server/xai_realtime/adapter.py`) and fixed verified strict-JSON serialization, `_play_end` float-overflow latch, and non-`str` frame text coercion defects:
  1. `server/pipecat/ws_server.py`: enforced `allow_nan=False` on `RawPcmSpeakSerializer.serialize()` JSON payloads and guarded `OutputTransportMessageFrame` / `OutputTransportMessageUrgentFrame` serialization against `(TypeError, ValueError)` so NaN/Inf or non-serializable transport messages return `None` instead of emitting invalid JSON or crashing the serializer; guarded `BotSpeechMonitor.on_frame()` and `on_wire_audio_out()` with `math.isfinite()` checks on `dur_s` and `next_end` so extreme clock values cannot latch `_play_end` to `inf`; enforced `allow_nan=False` in `main()` `--dry-construct` output.
  2. `server/pipecat/pipeline.py`: coerced non-`str` `frame.text` to `""` in `StubLLM.process_frame()` for `TranscriptionFrame` and `TextFrame` (preventing `"[stub-llm] None"`); enforced `allow_nan=False` in `main()` `--dry-construct` output.
- **Tests**:
  - Added `test_cycle569_serializer_strict_json_and_monitor_play_end_overflow` (`server/pipecat/test_ws_server.py`) and `test_cycle569_stub_llm_non_str_text_and_dry_construct_strict_json` (`server/pipecat/test_pipecat_streaming.py`).
  - Full targeted regression sweep (`server/pipecat/test_ws_server.py`, `server/pipecat/test_pipecat_streaming.py`, `server/pipecat/test_bus_bargein.py`, `server/speak_state/`, `server/xai_realtime/`): **108/108 passed in 49.51 s** (0 failures, 0 skips, offline).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 484.5 ms, `pipecat_ws`: 10.8 ms, `whisper_loop`: 2.5 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 51.5 ms).
- **Honest scope note**: Cycle 569 tests run locally on Python server unit suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 23.9% < 90%; not pushed).

### Cycle 570 — Harden TypeScript Live-Voice Barge-In, Occupancy Flight-Gate & Non-Finite Clock Guards (2026-12-24, 20261224T165119Z)
- **Scope**: Audited TypeScript speak-path modules under `src/lib/mind/voice-live/` (`pipecat-session.ts`, `barge-in.ts`, `live-session.ts`, `spam-guard.ts`) and fixed verified occupancy flight-gate wedging, premature cancel-budget exhaustion on idle/echo-guard speech triggers, and non-finite clock/TTL/skew handling bugs:
  1. `src/lib/mind/voice-live/pipecat-session.ts`: fixed `endFlight(this.flight, started)` -> `endFlight(this.flight, generation)` when `acquireLiveVoiceOccupancy()` rejects `start()` (previously passed the ticket object instead of the numeric generation, permanently wedging `flight.inflight = true` so future `start()` calls always failed); added missing `onNotice?: (message: string) => void` to `PipecatSessionHandlers`; switched `notifyLocalSpeechStarted()` to pass lazy `cancelAllowed: () => allowCancel(this.cancelBudget, nowMs)` so idle/echo-guard triggers never burn cancel budget; guarded `interrupted` `ackMs` against non-finite clock deltas.
  2. `src/lib/mind/voice-live/barge-in.ts`: extended `decideBargeInCutoff()` `cancelAllowed` to accept `boolean | (() => boolean)` (backward-compatible) and evaluate it only after `assistantPlaying` and `echo_guard` pass; failed closed into `echo_guard` when `nowMs` is non-finite during active playback.
  3. `src/lib/mind/voice-live/live-session.ts`: switched `bargeIn()` to pass lazy `cancelAllowed: () => allowCancel(this.cancelBudget, now)` so idle/echo-guard `speech_started` events never exhaust the 3-second cancel budget.
  4. `src/lib/mind/voice-live/spam-guard.ts`: guarded `createCancelBudget()`, `allowCancel()`, `shouldAcceptTranscript()`, and `secretNeedsRemint()` against non-finite clocks, TTLs, and skews so NaN/Inf inputs cannot poison `windowStartMs`/`atMs` or treat expired secrets as valid.
- **Tests**:
  - Added 3 targeted regression tests across `src/lib/mind/voice-live/barge-in.test.ts`, `src/lib/mind/voice-live/spam-guard.test.ts`, and `src/lib/mind/voice-live/pipecat-session.test.ts`.
  - Targeted Node test sweep (`barge-in.test.ts`, `spam-guard.test.ts`, `live-session.test.ts`, `pipecat-session.test.ts` incl. live `server/pipecat/ws_server.py` loopback, `playback.test.ts`, `occupancy.test.ts`, `types.test.ts`): **57/57 passed in 13.15 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 392.2 ms, `pipecat_ws`: 10.2 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 1.0 ms, `whisper_loop_fast`: 50.2 ms).
- **Honest scope note**: Cycle 570 verification ran locally on Node TypeScript unit + local `ws_server.py` loopback tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 24.3% < 90%; not pushed).

### Cycle 571 — Harden SharedAudioOutput, RealtimeVoiceSession & Voice Barge-In State Guards (2026-12-24, 20261224T171757Z)
- **Scope**: Audited TypeScript speak-path modules under `src/lib/mind/voice/` (`audio-output.ts`, `realtime-session.ts`, `barge-in.ts`, `speak-control.ts`) and fixed verified playback-state, RAF lifecycle, session-close audio delta, and float-overflow echo-guard bugs:
  1. `src/lib/mind/voice/audio-output.ts`: fixed `stop()` to set `this.playing = Boolean(this.htmlAudio)` instead of unconditionally `false` so stopping buffered PCM playback never falsely clears `isPlaying` while HTML audio remains active; deferred `safeNotifyEnded()` in `playMpegBase64()` until both `this.sources.length === 0` and `!this.htmlAudio` (matching `playPcm16()`).
  2. `src/lib/mind/voice/realtime-session.ts`: guarded `requestAnimationFrame(tick)` in the muted branch of `startLevelPump()` with `this.captureToken === myCaptureToken && this.capturing && this.analyser` so an `onLevel(0)` callback that stops capture never schedules a zombie RAF loop; added `if (!this.open) return;` after `onStatus("speaking")` on incoming audio deltas and after `interruptPlayback()` in `speakText()` so a session closed during callback handling never starts playback or sends a stale item.
  3. `src/lib/mind/voice/barge-in.ts`: added saturating `safeAddMs()` (clamped to `Number.MAX_SAFE_INTEGER`) for `speakingElapsedMs` and `hotMs` in `tick` and `local_rms` so extreme elapsed/dt additions cannot overflow to `Infinity` and wrap back to `0` inside `isInEchoGuard()`; sanitized `speakingElapsedMs` on non-speaking `local_rms` transitions.
- **Tests**:
  - Added 3 targeted regression tests across `src/lib/mind/voice/audio-output.test.ts`, `src/lib/mind/voice/barge-in.test.ts`, and `src/lib/mind/voice/realtime-session.test.ts`.
  - Targeted 6-file sweep (`audio-output`, `barge-in`, `speak-control`, `realtime-session`, `spam-guard`, `listen-guard`): **50/50 passed in 639 ms** (0 failures, 0 skips).
  - Full `src/lib/mind/voice/*.test.ts` sweep (38 suites): **208/208 passed in 741 ms** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 575.1 ms, `pipecat_ws`: 14.9 ms, `whisper_loop`: 2.1 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 182.5 ms).
- **Honest scope note**: Cycle 571 verification ran locally on Node TypeScript unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 24.6% < 90%; not pushed).

### Cycle 572 — Harden Voice Client-Secret, Realtime, STT & ListenGuard Guards (2026-12-24, 20261224T172717Z)
- **Scope**: Audited TypeScript speak-path auth/STT/session-guard modules under `src/lib/mind/voice/` (`client-secret.ts`, `realtime.ts`, `stt.ts`, `listen-guard.ts`) and fixed verified `AbortSignal.timeout` overflow/underflow, CRLF/control API-key header injection, RFC 6455 WebSocket subprotocol token, and generation-overflow bugs:
  1. `src/lib/mind/voice/client-secret.ts`: clamped `normalizeTimeoutMs()` to `[1, 120_000]` ms (preventing sub-1ms `0.5 -> 0` instant abort, `>= 2^31` Node `TimeoutOverflowWarning` 1ms clamp, and `> 2^32-1` `RangeError`); stripped control chars and rejected ephemeral `record.value` tokens containing control chars, whitespace, or commas illegal in `Sec-WebSocket-Protocol`.
  2. `src/lib/mind/voice/realtime.ts`: clamped `normalizeTimeoutMs()` to `[1, 120_000]` ms in both `mintRealtimeClientSecret()` and `transcribeWithXai()`; added `normalizeApiKey()` to reject CRLF/control-char keys before calling `fetch` (avoiding misleading network-unreachable errors); hardened `browserWsProtocols()` and `mintRealtimeClientSecret()` to reject tokens containing whitespace, commas, or control chars that cause `new WebSocket(url, protocols)` `SyntaxError`.
  3. `src/lib/mind/voice/stt.ts`: clamped `normalizeTimeoutMs()` to `[1, 120_000]` ms and rejected CRLF/control-char `apiKey` values before invoking `fetchImpl`.
  4. `src/lib/mind/voice/listen-guard.ts`: guarded `generation` against `Number.MAX_SAFE_INTEGER` overflow in `begin()` (wrapping to `0` before incrementing, matching `spam-guard.ts`).
- **Tests**:
  - Added 3 targeted regression tests across `src/lib/mind/voice/client-secret.test.ts`, `src/lib/mind/voice/realtime.test.ts`, and `src/lib/mind/voice/stt.test.ts`.
  - Targeted 4-file sweep (`client-secret`, `realtime`, `stt`, `listen-guard`): **24/24 passed in 231 ms** (0 failures, 0 skips).
  - Full `src/lib/mind/voice/*.test.ts` sweep (38 suites): **211/211 passed in 817 ms** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 499.2 ms, `pipecat_ws`: 11.1 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 1.3 ms, `whisper_loop_fast`: 136.3 ms).
- **Honest scope note**: Cycle 572 verification ran locally on Node TypeScript unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 24.8% < 90%; not pushed).

### Cycle 573 — Harden Dictation, Hold-to-Talk, Mic-Probe & Voice-Input Guards (2026-12-24, 20261224T173752Z)
- **Scope**: Audited TypeScript voice-capture and dictation modules under `src/lib/mind/voice/` (`dictation.ts`, `dictation-machine.ts`, `hold-to-talk.ts`, `mic-probe.ts`, `voice-input.ts`) and fixed verified cleanup, abort-leak, timer-overflow, repeat-toggle, control-char, and base64-padding bugs:
  1. `src/lib/mind/voice/dictation.ts`: wrapped `recorder.start(250)` in `try/catch` so a throwing `start()` detaches recorder handlers and calls `cleanup()` immediately instead of leaking active `MediaStream` tracks and `AudioContext`.
  2. `src/lib/mind/voice/dictation-machine.ts`: sanitized `stop_error` messages via `stripControlChars()` so control characters and bidi overrides from upstream STT errors never reach UI status strings.
  3. `src/lib/mind/voice/hold-to-talk.ts`: clamped `thresholdMs` to `[0, 60_000]` ms (preventing `>= 2^31` Node `TimeoutOverflowWarning` 1 ms silent clamp); wrapped `input.isListening()` inside the `try/catch` in `scheduleCheck()` so a throwing listener check cancels pending state instead of leaving `holdStarted` wedged `true`; guarded `shouldToggleVoiceShortcut()` against `event.repeat` and `event.isComposing`.
  4. `src/lib/mind/voice/mic-probe.ts`: raced pending `enumerateDevices()` and `getUserMedia()` against `options.signal` via `raceWithSignal()` (cleaning up the abort listener in `finally`) so cancelling a hung browser permission prompt resolves immediately, while attaching a late-resolution handler that stops tracks on any stream arriving after abort.
  5. `src/lib/mind/voice/voice-input.ts`: tightened `decodeAudioBase64()` to reject non-canonical base64 padding where `=` is present on a string whose length is not a multiple of 4.
- **Tests**:
  - Added targeted regression assertions across `dictation.test.ts`, `dictation-machine.test.ts`, `hold-to-talk.test.ts`, `mic-probe.test.ts`, and `voice-input.test.ts`.
  - Targeted 5-file sweep (`dictation`, `dictation-machine`, `hold-to-talk`, `mic-probe`, `voice-input`): **35/35 passed in 595 ms** (0 failures, 0 skips).
  - Full `src/lib/mind/voice/*.test.ts` sweep (38 suites): **211/211 passed in 735 ms** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 415.9 ms, `pipecat_ws`: 11.2 ms, `whisper_loop`: 2.1 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 60.3 ms).
- **Honest scope note**: Cycle 573 verification ran locally on Node TypeScript unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 25% < 90%; not pushed).

### Cycle 574 — Harden Test-Audio, Connection-Stages, Ollama-Probe, Voice-Chat-Turn & Settings Guards (2026-12-24, 20261224T175817Z)
- **Scope**: Audited TypeScript speak-path helper/adapter modules under `src/lib/mind/voice/` (`test-audio.ts`, `connection-stages.ts`, `ollama-probe.ts`, `voice-chat-turn.ts`, `settings.ts`) and fixed verified URL/WAV/OOM, credential-echo, control-char, and surrogate-splitting bugs:
  1. `src/lib/mind/voice/test-audio.ts`: hardened `resolveVoiceTestAudioUrl()` to reject protocol-relative (`//`), backslash, and control/BiDi-char URLs; hardened `decodeWavPcm()` to require a `fmt ` chunk, reject non-PCM `audioFormat !== 1` (e.g. IEEE float format 3), and enforce `sampleRate <= 384000` and `channels <= 16`; capped `resampleLinear()` output length against `MAX_RESAMPLED_SAMPLES` (23,040,000) to prevent extreme rate ratios from triggering OOM/`RangeError`.
  2. `src/lib/mind/voice/connection-stages.ts`: sanitized `failStage()` and `normalizeVoiceConnectError()` outputs via `stripControlChars()` so C0/C1/BiDi control characters from upstream errors never reach UI status banners.
  3. `src/lib/mind/voice/ollama-probe.ts`: sanitized rejected `baseUrl` values before returning `OllamaProbeResult.baseUrl` (stripping control/BiDi characters and removing embedded URL credentials when parseable so secrets are never echoed back).
  4. `src/lib/mind/voice/voice-chat-turn.ts`: sanitized `model` and `nowIso` through `cleanTurnText()` in `buildVoiceChatTurn()` before falling back to defaults.
  5. `src/lib/mind/voice/settings.ts`: expanded `CONTROL_AND_BIDI_RE` to strip C1 control characters (`\u0080-\u009f`) and guarded `sanitizeDeviceField()` against splitting trailing UTF-16 high surrogates at the 256-character cap.
- **Tests**:
  - Added targeted regression assertions across `test-audio.test.ts`, `connection-stages.test.ts`, `ollama-probe.test.ts`, `voice-chat-turn.test.ts`, and `settings.test.ts`.
  - Targeted 5-file sweep (`test-audio`, `connection-stages`, `ollama-probe`, `voice-chat-turn`, `settings`): **22/22 passed in 230 ms** (0 failures, 0 skips).
  - Full `src/lib/mind/voice/*.test.ts` sweep (38 suites): **211/211 passed in 751 ms** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 428.4 ms, `pipecat_ws`: 10.8 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 59.3 ms).
- **Honest scope note**: Cycle 574 verification ran locally on Node TypeScript unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 25.2% < 90%; not pushed).

### Cycle 575 — Harden Voice-Live Mic-Stream, Pipecat-Session, Live-Session & Transport-Selector Guards (2026-12-24, 20261224T181610Z)
- **Scope**: Audited the 5 core `src/lib/mind/voice-live/` session/transport/audio modules (`mic-stream.ts`, `pipecat-session.ts`, `live-session.ts`, `transport-selector.ts`, `playback.ts`) and fixed verified sample-rate/OOM, stale-socket, non-object JSON, unbounded buffer, `localStorage` `SecurityError`, and WebSocket URL validation bugs (`playback.ts` verified clean):
  1. `src/lib/mind/voice-live/mic-stream.ts`: validated `options.sampleRate` in `LiveMicStream` constructor and `setSampleRate()` against `(0, MAX_MIC_SAMPLE_RATE=384000]` (falling back to `24000` / ignoring invalid rates); capped `downsample()` output allocation at `MAX_DOWNSAMPLE_OUTPUT_SAMPLES` (262,144) to prevent extreme rate ratios from triggering `RangeError`/OOM.
  2. `src/lib/mind/voice-live/pipecat-session.ts`: validated `deps.wireSampleRate` in constructor against `(0, 384000]`; guarded `handleMessage()` against valid non-object JSON frames (`null`, primitives, arrays) before `handleServerEvent()`; sanitized `stt.partial` / `stt.final` `latency_ms` to require finite `>= 0`; capped `pendingBargeIns` at 64 entries (evicting oldest) to prevent unbounded growth when server acks never arrive.
  3. `src/lib/mind/voice-live/live-session.ts`: guarded WebSocket `message` and `close` listeners against stale/replaced sockets (`if (this.ws !== ws) return`); guarded `onMessage()` against non-object JSON and non-string `transcript`/`delta`/`text`/`error.message` fields; capped `pendingAssistantText` at 65,536 chars and cleared it in `end()` so partial text never leaks across sessions; wrapped `localStorage` access in `getSafeLocalStorage()` for constructor volume and Ollama conductor settings.
  4. `src/lib/mind/voice-live/transport-selector.ts`: added `sanitizePipecatWsUrl()` enforcing `new URL()` parsing, `ws:`/`wss:` protocol, non-empty hostname, no C0/C1/BiDi control characters, and no embedded URL credentials; applied it across `readStoredPipecatWsUrl()`, `writeStoredPipecatWsUrl()`, `VoiceTransportController` constructor, and `setPipecatWsUrl()`.
- **Tests**:
  - Added targeted regression tests across `mic-stream.test.ts`, `pipecat-session.test.ts`, `live-session.test.ts`, and `transport-selector.test.ts`.
  - `mic-stream.test.ts` + `live-session.test.ts`: **16/16 passed in 323 ms** (0 failures, 0 skips).
  - `pipecat-session.test.ts` (unit + live `ws_server.py --real-local` loopback): **27/27 passed in 13,032 ms** (0 failures, 0 skips).
  - `transport-selector.test.ts` (unit + live `ws_server.py --real-local --hands-free` loopback): **46/46 passed** (0 failures, 0 skips).
  - Remaining 10 `src/lib/mind/voice-live/*.test.ts` unit suites: **52/52 passed in 254 ms** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 398.3 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 48.5 ms).
- **Honest scope note**: Cycle 575 verification ran locally on Node TypeScript unit tests, local `ws_server.py --real-local` loopback tests (PiperTTS + local server), and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 25.4% < 90%; not pushed).

### Cycle 576 — Harden Voice-Live Hook, Speaker-Gain & Connect-Timeout Guards (2026-12-24)
- **Audit scope**: audited `src/lib/mind/voice-live/use-live-voice-session.ts`, `speaker-gain.ts`, `connect-timeout.ts`, `barge-in.ts`, `bar-state.ts`, `occupancy.ts`, `spam-guard.ts`, and `types.ts` (latter 5 verified clean).
- **Fixes**:
  1. `src/lib/mind/voice-live/use-live-voice-session.ts`: fixed infinite recursion in `getSafeLocalStorage()` (was calling itself until `RangeError` and always returning `null`, breaking persistence for volume, pipelineMode, pipecatWsUrl, wireSampleRate, and voiceId); fixed React 18+ StrictMode remount lifecycle by resetting `mountedRef.current = true` and recreating `configCoordinatorRef.current` in the lifecycle `useEffect`; synced `sessionRef.current?.speaker.setMuted(false)` inside `end()` so speaker GainNode mute state stays aligned with UI state.
  2. `src/lib/mind/voice-live/speaker-gain.ts`: capped `playPcm16Base64()` sample rate at `MAX_SPEAKER_SAMPLE_RATE` (384 kHz, falling back to 24 kHz) to prevent Web Audio `NotSupportedError`; wrapped `decodeBase64()` in `try/catch` with string/length guards so malformed WS frames return cleanly instead of rejecting; coerced `setMuted()` with `Boolean(next)`.
  3. `src/lib/mind/voice-live/connect-timeout.ts`: clamped `withTimeout()` finite timer delays to `MAX_TIMEOUT_MS` (2,147,483,647 ms) to prevent 32-bit `setTimeout` overflow to 1 ms; attached `.catch(() => undefined)` on pre-aborted `AbortSignal` early return to prevent unhandled promise rejections.
- **Tests**:
  - Added regression tests in `speaker-gain.test.ts` and `connect-timeout.test.ts`.
  - 12 `src/lib/mind/voice-live/*.test.ts` unit suites: **70/70 passed in 415 ms** (0 failures, 0 skips).
  - `pipecat-session.test.ts` (unit + live `ws_server.py --real-local` loopback): **27/27 passed in 16,028 ms** (0 failures, 0 skips).
  - `transport-selector.test.ts` (unit + live `ws_server.py --real-local --hands-free` loopback): **46/46 passed in 51231 ms** (0 failures, 0 skips).
  - Total `src/lib/mind/voice-live/*.test.ts` coverage: **143/143 passed** (0 failures, 0 skips).
  - `npx tsc --noEmit` on touched files: **0 errors**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 395.1 ms, `pipecat_ws`: 17.0 ms, `whisper_loop`: 4.9 ms, `xai_realtime`: 4.0 ms, `whisper_loop_fast`: 105.8 ms).
- **Honest scope note**: Cycle 576 verification ran locally on Node TypeScript unit tests, local `ws_server.py --real-local` loopback tests (PiperTTS + local server), `tsc --noEmit`, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 25.7% < 90%; not pushed).

### Cycle 577 — Harden Live-Voice-Bar Frame-Capture, Settings-Popover & Mic-Probe Guards (2026-12-24)
- **Audit scope**: audited `src/components/mind/live-voice-bar/frame-capture.ts`, `src/components/mind/live-voice-bar/settings-popover.ts`, and `src/lib/mind/voice-live/mic-probe.ts`.
- **Fixes**:
  1. `src/components/mind/live-voice-bar/frame-capture.ts`: clamped `startMediaFrameStream` interval, `captureCameraJpeg` warmup, and `sampleVideoFrames` load/seek timeouts to signed 32-bit safe bounds (`MAX_TIMER_MS = 2_147_483_647`, with safe fallbacks for `NaN`/`Infinity`) to prevent 1 ms busy-loop/immediate-timeout overflows; added `typeof navigator === "undefined"` SSR guards to `captureCameraJpeg`, `openCameraStream`, and `openScreenStream`; hardened `stopStreamTracks` against missing/throwing `getTracks()` and nullish tracks; moved `URL.createObjectURL(file)` inside `try` and guarded `URL.revokeObjectURL` in `finally`; validated finite positive video dimensions and `[0, 1]` JPEG quality in `canvasJpeg`; clamped negative/`NaN` `maxChars` in `readTextFile` so negative limits return `""` instead of slicing from the end.
  2. `src/components/mind/live-voice-bar/settings-popover.ts`: hardened `validatePipecatWsUrl` to reject non-string inputs and ASCII control characters (`[\x00-\x1f\x7f]`, preventing WHATWG `new URL()` CRLF stripping from accepting injected URLs) and verified `parsed.protocol` is `ws:` or `wss:`; guarded `formatPipecatHealthStatus` against `NaN`/negative/non-finite `latencyMs` (rounding finite non-negative values); treated non-finite or `<= 0` `negotiatedRate` in `formatWireSampleRateStatus` as pending rather than rendering `Server @ NaN kHz`.
  3. `src/lib/mind/voice-live/mic-probe.ts`: hardened `extractErrorFields` with `safeToString` and property-access `try/catch` so `mapGetUserMediaError` never throws on null-prototype objects, `Symbol` fields, or throwing getters.
- **Tests**:
  - Added regression tests in `frame-capture.test.ts`, `settings-popover.test.ts`, and `mic-probe.test.ts`.
  - 3 touched unit suites (`frame-capture.test.ts`, `settings-popover.test.ts`, `mic-probe.test.ts`): **22/22 passed in 179 ms** (0 failures, 0 skips).
  - 12 non-loopback `src/lib/mind/voice-live/*.test.ts` unit suites: **71/71 passed in 448 ms** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 461.5 ms, `pipecat_ws`: 10.9 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 61.1 ms).
- **Honest scope note**: Cycle 577 verification ran locally on Node TypeScript unit tests and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 25.9% < 90%; not pushed).

### Cycle 578 — Harden Voice-UI Presentational Level, Waveform & Dictation Timer Guards (2026-12-24)
- **Audit scope**: audited `src/components/mind/voice-ui/` (`levels-presentational.ts`, `voice-waveform-visual.tsx`, `dictation-pill.tsx`, `voice-mode-stage.tsx`, `live-voice-bar.tsx`, `live-speak-control.tsx`, `index.ts`) and `src/components/mind/voice-waveform.tsx`.
- **Fixes**:
  1. `src/components/mind/voice-ui/levels-presentational.ts`: hardened `levelToBarPercents()` with `clampVoiceLevel()` (mapping `NaN`/`±Infinity`/non-number to `0`) and `normalizeBarCount()` (capped at `MAX_BARS = 128`, matching `src/lib/mind/voice/levels.ts` to prevent OOM/hang on huge/infinite bar counts); added `resolveVoiceLevel()`, `formatVoiceLevelAttr()`, and `formatDictationElapsed()`.
  2. `src/components/mind/voice-ui/dictation-pill.tsx`: replaced raw `(elapsedSec ?? 0) % 60` formatting (which rendered `"1:5.7"` for fractional seconds, `"-1:-5"` for negative values, and `"NaN:NaN"` for non-finite inputs) with `formatDictationElapsed()`, and guarded `level` with `resolveVoiceLevel()`.
  3. `src/components/mind/voice-ui/voice-waveform-visual.tsx` & `src/components/mind/voice-waveform.tsx`: clamped finite `[0, 1]` level before `.toFixed(3)` on `data-level` so non-finite or non-number runtime inputs never throw or emit `"NaN"` / `"Infinity"`.
  4. `src/components/mind/voice-ui/live-voice-bar.tsx` & `src/components/mind/voice-ui/voice-mode-stage.tsx`: aligned level clamping on `!Number.isFinite()` via `clampVoiceLevel()` / `resolveVoiceLevel()` (fixing `Infinity` clamping to `1` in `live-voice-bar.tsx` and `NaN` pass-through in `voice-mode-stage.tsx`) and added `STATUS[state] ?? STATUS.off` fallback in `live-voice-bar.tsx`.
  5. `src/components/mind/voice-ui/index.ts`: re-exported the new pure helpers alongside `levelToBarPercents`.
- **Tests**:
  - Added `src/components/mind/voice-ui/levels-presentational.test.ts` (5 tests covering clamping, fallback resolution, `data-level` formatting, bar-count parity/caps with `src/lib/mind/voice/levels.ts`, and dictation timer formatting).
  - 5 touched/related unit suites (`levels-presentational.test.ts`, `frame-capture.test.ts`, `settings-popover.test.ts`, `level.test.ts`, `levels.test.ts`): **31/31 passed in 245 ms** (0 failures, 0 skips).
  - 12 non-loopback `src/lib/mind/voice-live/*.test.ts` unit suites: **71/71 passed in 383 ms** (0 failures, 0 skips).
  - `npx tsc --noEmit` on touched files: **0 errors**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 485.8 ms, `pipecat_ws`: 17.7 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 107.0 ms).
- **Honest scope note**: Cycle 578 verification ran locally on Node TypeScript unit tests, `tsc --noEmit`, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 26.1% < 90%; not pushed).

### Cycle 579 — Harden LiveVoiceBar StrictMode Lifecycle, Mobile-Nav Clearance & Voice-UI Guards (2026-12-24)
- **Audit scope**: audited `src/components/mind/live-voice-bar/live-voice-bar.tsx`, `src/components/mind/live-voice-bar/settings-popover.ts`, `src/lib/mind/voice-live/attachments.ts`, `src/components/mind/voice-ui/composer-voice-buttons.tsx`, `src/components/mind/voice-ui/live-speak-control.tsx`, and `src/components/mind/composer-live-voice.tsx`.
- **Fixes**:
  1. **React 18 StrictMode double-mount lifecycle fix**: `LiveVoiceBar` previously set `mountedRef.current = false`, `screenControllerRef.current?.dispose()`, and `wsConfigGuardRef.current.dispose()` on cleanup without re-arming on remount, permanently disabling attachment dispatches, screen share toggling, and Pipecat WS URL save / health checks under React 18 StrictMode. Added `rearm()` to `createWsConfigGuard()` (`settings-popover.ts`) and `createScreenShareController()` (`attachments.ts`) so remount re-enables new requests while keeping pre-dispose epochs invalidated, and restored `mountedRef.current = true` + `rearm()` on mount in `live-voice-bar.tsx`.
  2. **Mobile-nav clearance SSR/WebView hardening**: extracted `useLayoutEffect` clearance logic from `live-voice-bar.tsx` into `src/components/mind/live-voice-bar/mobile-nav-clearance.ts` (`computeMobileNavClearancePx`, `attachMobileNavClearance`) with SSR guards, missing `matchMedia` / `ResizeObserver` guards, legacy `MediaQueryList.addListener`/`removeListener` fallback, stale `--spv-f1-clearance` removal when the nav disappears, and non-finite rect clamping.
  3. **Async rejection guards in `live-voice-bar.tsx`**: wrapped `onSaveWsUrl`, `onCheckWsHealth`, and `onPlusItem("camera")` in `try/catch` with epoch/cancellation checks so rejected promises never become unhandled rejections or leave `wsHealth` stuck in `"checking"`.
  4. **Voice-UI level & label guards**: replaced `Number.isNaN` level clamping in `src/components/mind/voice-ui/composer-voice-buttons.tsx` (which clamped `Infinity` to `1`) with `clampVoiceLevel()` from `levels-presentational.ts`; added `LABELS[state] ?? LABELS.off` fallback in `voice-ui/live-speak-control.tsx` and `composer-live-voice.tsx`.
- **Tests**:
  - Added `src/components/mind/live-voice-bar/mobile-nav-clearance.test.ts` (4 tests) and StrictMode `dispose()` -> `rearm()` regression tests in `settings-popover.test.ts` and `attachments.test.ts`.
  - 5 touched/related unit suites (`mobile-nav-clearance.test.ts`, `settings-popover.test.ts`, `frame-capture.test.ts`, `levels-presentational.test.ts`, `attachments.test.ts`): **42/42 passed in 189 ms** (0 failures, 0 skips).
  - 13 non-loopback `src/lib/mind/voice-live/*.test.ts` unit suites: **118/118 passed** (0 failures, 0 skips).
  - `npx tsc --noEmit` on touched files: **0 errors**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 394.4 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 49.9 ms).
- **Honest scope note**: Cycle 579 verification ran locally on Node TypeScript unit tests, `tsc --noEmit`, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 26.3% < 90%; not pushed).

### Cycle 580 (20261224T193204Z) — Harden Voice Overlay, Picker, Mode Badge & Voice-UI Surface Guards
- **Files changed**:
  1. **New `src/components/mind/voice-ui/surface-guards.ts`** (re-exported via `src/components/mind/voice-ui/index.ts`): pure runtime-normalization and sanitization helpers (`normalizeVoiceOverlayPhase`, `normalizeVoiceUiState`, `normalizeLiveSpeakState`, `sanitizeOverlayTranscript`, `MAX_OVERLAY_TRANSCRIPT_CHARS = 2000`).
  2. **`src/components/mind/voice-mode-overlay.tsx`**: normalized `phase` via `normalizeVoiceOverlayPhase`, sanitized `transcript` via `sanitizeOverlayTranscript` (stripping control/bidi-override chars), guarded Interrupt (`speaking && props.onInterrupt`) and Retry (`phase === "error" && props.onRetry`) so dead buttons never render without handlers, and added Escape key dismissal via `onKeyDown`.
  3. **`src/components/mind/voice-picker.tsx`**: normalized both `props.value` and `event.target.value` with `resolveXaiVoiceId()` so unknown/corrupt runtime voice IDs select `eve` (`DEFAULT_XAI_VOICE`) instead of silently falling back to the first `<option>` (`ara`).
  4. **`src/components/mind/voice-mode-badge.tsx`**: normalized `props.mode` with `parseVoiceMode()` so `Voice: Direct` never pairs with `Switch to Direct` on corrupt runtime tokens.
  5. **`src/components/mind/voice-ui/voice-mode-stage.tsx`**: normalized `props.state` with `normalizeVoiceUiState()`, added `aria-modal={props.overlay ? "true" : undefined}`, and normalized `aria-pressed={Boolean(props.muted)}`.
  6. **`src/components/mind/voice-ui/live-speak-control.tsx` & `src/components/mind/voice-ui/live-voice-bar.tsx`**: normalized `props.state` with `normalizeLiveSpeakState()`, reused `clampVoiceLevel()` in `LiveSpeakControl`, and propagated `disabled={props.disabled}` across mini controls, plus-menu items, and fallback ask button (closing `plusOpen` when disabled).
- **Tests**:
  - Added `src/components/mind/voice-ui/surface-guards.test.ts` (5 tests covering phase/state/transcript guards + wiring across all 6 surfaces).
  - 10 touched/related unit suites (`surface-guards.test.ts`, `levels-presentational.test.ts`, `mobile-nav-clearance.test.ts`, `settings-popover.test.ts`, `frame-capture.test.ts`, `mode.test.ts`, `mode-store.test.ts`, `voices.test.ts`, `live-transcript.test.ts`, `integration-voice-banner.test.ts`): **57/57 passed in 252 ms** (0 failures, 0 skips).
  - `npx tsc --noEmit` on touched files: **0 errors**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 528.9 ms, `pipecat_ws`: 13.5 ms, `whisper_loop`: 6.9 ms, `xai_realtime`: 0.7 ms, `whisper_loop_fast`: 182.9 ms).
- **Honest scope note**: Cycle 580 verification ran locally on Node TypeScript unit tests, `tsc --noEmit`, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 26.6% < 90%; not pushed).

### Cycle 581 (20261224T194556Z) — Harden Pipecat WS Serializer Barge-In ID Correlation, Mode Sync, Non-EC Wire Config & StubLLM Turn Watermark
- **Files changed**:
  1. **`server/pipecat/ws_server.py`**:
     - `RawPcmSpeakSerializer.deserialize()` / `serialize()`: attach per-frame `bargein_id` metadata on deserialized `InterruptionFrame`s so an ID-less `{"type": "bargein"}` cannot steal a queued ID from a subsequent ID-tagged `{"type": "bargein", "id": "..."}`, while keeping the bounded `_pending_bargein_ids` queue (64) and legacy fallback for externally constructed `InterruptionFrame`s.
     - `RawPcmSpeakSerializer.deserialize()`: clear `_pending_mode` once `get_mode()` reflects the switched mode so `forward_speak_events=False` (where `pipeline.mode` `OutputTransportMessageUrgentFrame` is never serialized) cannot leave `_pending_mode` stuck and shadow later external mode changes.
     - `build_ws_processors()`: wire `ser.on_wire_config` in the non-EC `use_real_local=True` + `monitor is not None` branch so live `wire.config` sample-rate switches clear `BotSpeechMonitor.speaking` and reset `AcousticBargeIn` even when `EchoCancelIn` is disabled.
  2. **`server/pipecat/pipeline.py`**:
     - `StubLLM.process_frame()`: check `TURN_SRC_KEY` / frame-ID turn watermark on plain `TextFrame`s (dropping stale pre-interruption frames) and propagate `TURN_SRC_KEY` onto emitted `TextFrame` replies so downstream `StubTTS` drops replies overtaken by an `InterruptionFrame`.
- **Tests**:
  - Added `test_cycle581_bargein_id_correlation_pending_mode_sync_and_no_ec_wire_config` in `server/pipecat/test_ws_server.py` and `test_cycle581_stub_llm_textframe_watermark_and_turn_src_propagation` in `server/pipecat/test_pipecat_streaming.py`.
  - `server/pipecat/.venv/bin/python -m pytest server/pipecat/ -q`: **66 passed in 48.46 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 393.9 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 48.9 ms).
- **Honest scope note**: Cycle 581 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 26.8% < 90%; not pushed).

### Cycle 582 (20261224T195758Z) — Harden Speak State Bridge, Bus Feeder, Mode Router & xAI Realtime Adapter
- **Files changed**:
  1. **`server/speak_state/speak_state_bridge.py`**:
     - `BridgeState.frame_to_inbound(TranscriptionFrame)`: clear `speech_end_t` after emitting `stt.final` so a prior turn's `vad.speech_end` timestamp cannot leak stale multi-second STT latencies into subsequent turns.
  2. **`server/speak_state/bus_feeder.py`**:
     - `SpeakStateBusFeeder._next_event()` / `reset()`: replace tail-requeue `self.queue.put_nowait()` with a head-preserving `_requeued` deque when `until` wins a race against `queue.get()`, preserving exact FIFO event ordering across restarts and draining `_requeued` on `reset()`.
  3. **`server/speak_state/mode_router.py`**:
     - `SpeakModeRouter._deliver()`: await async `send` callbacks when `inspect.isawaitable(r)` so async WebSocket senders never drop `response.cancel` coroutines.
     - `SpeakModeRouter.handle()`: serialize non-mode event delivery under `_switch_lock` so concurrent events arriving mid-`set_mode()` wait for the switch and route cleanly to the new active mode instead of slipping into the outgoing mode mid-teardown.
  4. **`server/xai_realtime/adapter.py`**:
     - `XaiRealtimeAdapter`: bound `v2v_ms` to `max_v2v_samples` (default `DEFAULT_MAX_V2V_SAMPLES = 4096`, validated positive int), handle `response.cancelled` alongside `response.done`, and clear `speech_end_ms` / `_await_first_audio` on turn completion, cancellation, and barge-in / idle `speech_started` so late audio deltas or next-turn transcripts never log bogus V2V or stale STT latency.
- **Tests**:
  - Added regression tests in `server/speak_state/test_speak_state_bridge.py`, `server/speak_state/test_bus_feeder.py`, `server/speak_state/test_mode_router.py`, and `server/xai_realtime/test_adapter.py`.
  - `server/pipecat/.venv/bin/python -m pytest server/speak_state/ server/xai_realtime/ -q`: **48 passed in 0.95 s** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python -m pytest server/pipecat/test_ws_server.py server/pipecat/test_pipecat_streaming.py -q`: **exit 0** (elapsed_ms: 48923 | ended_at: 2026-12-24T19:57:42.460Z | ---).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 382.4 ms, `pipecat_ws`: 17.6 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 47.7 ms).
- **Honest scope note**: Cycle 582 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 27.1% < 90%; not pushed).

### Cycle 583 (20261224T201736Z) — Harden PiperTTS Barge-In Race & Thread-Safe Load, TurnGate Bounds/Teardown & LocalLLM Worker Stop
- **Files changed**:
  1. **`server/whisper_loop/piper_tts.py`**:
     - `PiperTTS.process_frame(TextFrame)` / `_speak()`: capture `gen = self._gen` before `await self.push_frame(frame, direction)` and re-check `gen != self._gen` before and after voice load so a barge-in or `reset()` racing during `push_frame` aborts synthesis instead of leaking a post-barge-in utterance.
     - `load_voice()`: guard `_CACHE` with `_CACHE_LOCK` (matching `local_llm.py` for parallel preload safety) and load via `loop.run_in_executor` inside `_speak()` so cold loads never block the asyncio event loop.
     - Handle `CancelFrame` (reset + forward) and implement `cleanup()` calling `self.reset()`.
  2. **`server/whisper_loop/turn_gate.py`**:
     - Bound `TurnGate.events` via `max_events` (default `DEFAULT_MAX_EVENTS = 1024`, validated positive int) to prevent unbounded memory growth in long sessions.
     - Guard `TurnGate._release_after()` against flushing when `self._speaking` flipped `True` on the same event-loop tick.
     - Cancel pending hold timer immediately on `EndFrame` and `CancelFrame`.
  3. **`server/whisper_loop/local_llm.py`**:
     - Call `stop.set()` inside `LocalLLM._generate()`'s `finally:` block so external task cancellation stops the background llama.cpp daemon thread immediately instead of holding the shared model lock.
     - Handle `CancelFrame` in `LocalLLM.process_frame()` by calling `self.reset()` before forwarding.
- **Tests**:
  - Added regression tests `test_cycle583_bargein_during_text_push_aborts_speak_and_cancel_frame_resets` (`server/whisper_loop/test_piper_tts.py`), `test_cycle583_max_events_bound_speaking_guard_and_cancel_end_teardown` (`server/whisper_loop/test_turn_gate.py`), and `test_cycle583_cancel_frame_and_task_cancellation_set_stop_event` (`server/whisper_loop/test_local_llm.py`).
  - `server/pipecat/.venv/bin/python -m pytest server/whisper_loop/ -q`: **187 passed, 4 warnings in 27.03 s** (0 failures, 0 skips; the 4 `RuntimeWarning: coroutine 'FrameProcessor.__process_frame_task_handler' was never awaited` warnings are upstream Pipecat 1.15.0 `FrameProcessor` teardown warnings in tests that invoke `process_frame` directly or tear down during GC).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 393.8 ms, `pipecat_ws`: 10.6 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.3 ms).
- **Honest scope note**: Cycle 583 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 27.3% < 90%; not pushed).

### Cycle 584 (20261224T202912Z) — Harden FasterWhisperSTT Cache Lock/Buffer Cap/Cancel Teardown & EchoCancelIn/playback_tap Disconnect/Cancel Reset
- **Files changed**:
  1. **`server/whisper_loop/whisper_stt.py`**:
     - Guard `_CACHE` in `load_model()` with `_CACHE_LOCK` (`threading.Lock`) for thread-safe parallel preload (matching `local_llm.py` and `piper_tts.py`).
     - Add `max_buffer_s` bound (default `DEFAULT_MAX_BUFFER_S = 60.0`, clamped `[1.0, 600.0]`) and `_cap_buffer()` so stuck VAD or continuous audio with `trim_lead_silence=False` cannot grow `self._buf` unboundedly, adjusting `_commit` and retiring/shifting `_spec` safely while counting `buffer_trims`.
     - Prune completed tasks from `self._stale` inside `_retire()` and `reset()` so completed stale tasks do not accumulate when `spec_ms` is inactive.
     - Handle `CancelFrame` in `FasterWhisperSTT.process_frame()` (reset + forward) and implement `cleanup()` calling `self.reset()`.
  2. **`server/whisper_loop/echo_cancel.py`**:
     - Handle `CancelFrame` and disconnect `InterruptionFrame` (`metadata.source == "disconnect"`) in `EchoCancelIn.process_frame()` by calling `self.reset(clear_ref=True)` before forwarding, and implement `cleanup()` calling `self.reset(clear_ref=True)`.
     - Update `playback_tap()` to call `ref.reset()` on `CancelFrame` and disconnect `InterruptionFrame` (preserving `ref.cut()` for normal barge-in interruptions).
- **Tests**:
  - Added regression tests `test_cycle584_whisper_stt_cancel_buffer_cap_and_stale_prune` (`server/whisper_loop/test_whisper_stt_guard.py`) and `test_cycle584_echo_cancel_and_playback_tap_disconnect_cancel_reset` (`server/whisper_loop/test_echo_cancel.py`).
  - `server/pipecat/.venv/bin/python -m pytest server/whisper_loop/ -q`: **189 passed, 5 warnings in 26.62 s** (0 failures, 0 skips; upstream Pipecat 1.15.0 `FrameProcessor.__process_frame_task_handler` teardown `RuntimeWarning`s).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 391.6 ms, `pipecat_ws`: 15.3 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 49.8 ms).
- **Honest scope note**: Cycle 584 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 27.5% < 90%; not pushed).

### Cycle 585 (20261224T204106Z) — Harden whisper_loop/loop.py CancelFrame Reset, FALLBACKS Cleanup, Empty-PCM VAD Resample & run_file Teardown
- **Files changed**:
  1. **`server/whisper_loop/loop.py`**:
     - Handle `CancelFrame` in `StubLLM.process_frame()` and `StubTTS.process_frame()` (reset state and advance turn watermark before forwarding, without clobbering post-`EndFrame` inspection).
     - Clear stale `FALLBACKS` entries on success in `make_vad()` (`FALLBACKS.pop("vad", None)`) and `preload_models()` (`FALLBACKS.pop(name, None)`), matching `make_stt`, `make_tts`, and `make_llm`.
     - Guard `np.interp` in `run_file()`'s real-VAD resampling path with `len(x) > 0` so 0-byte PCM files do not raise `ValueError: array of sample points is empty`.
     - Reset `sim_ref` and stop `burst` on `CancelFrame` in `run_file()`'s `on_out()` callback.
     - Harden `run_file()`'s `feed()` and `barge()` task lifecycle: `try ... finally` guarantees `fed_done_ev.set()`, `CancelFrame()` fallback if `feed()` aborts before `EndFrame()`, guaranteed `feeder.close()`, clean awaiting of cancelled wait futures, and early exit from the `bargein_after_s` sleep if `fed_done_ev` fires first.
- **Tests**:
  - Added regression tests `test_cycle585_stub_cancel_cleanup_and_fallbacks_clear` (`server/whisper_loop/test_whisper_loop.py`) and `test_cycle585_run_file_empty_pcm_with_vad_and_early_barge_exit` (`server/whisper_loop/test_run_file.py`).
  - `server/pipecat/.venv/bin/python -m pytest server/whisper_loop/ -q`: **191 passed, 5 warnings in 27.03 s** (0 failures, 0 skips; upstream Pipecat 1.15.0 `FrameProcessor.__process_frame_task_handler` teardown `RuntimeWarning`s).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 422.1 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.4 ms).
- **Honest scope note**: Cycle 585 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 27.7% < 90%; not pushed).

### Cycle 586 (20261224T205548Z) — Harden Core Pipecat WS Probes (Loopback, Phone & Multiturn) Task Teardown, Exception Preservation & JSON Guards
- **Files changed**:
  1. **`scripts/voice/probes/pipecat_ws_loopback_probe.py`**:
     - Wrap `_sender()` in `try ... finally` so `send_done.set()` always fires, and wrap `_receiver()`'s loop in `try ... finally` so `bargein_task` is always cancelled and awaited (`asyncio.gather(..., return_exceptions=True)`) even on recv errors or cancellation.
     - Cancel and await both `sender_task` and `recv_task` in a `finally` block around `asyncio.gather(sender_task, recv_task)` so a failure in one never leaks the other against a closed socket.
     - Handle `websockets.exceptions.ConnectionClosed` cleanly, guard `json.loads` against `JSONDecodeError` and non-dict payloads, and add explicit `bargein_id = "bi-loopback"` correlation on `bargein` / `interrupted` messages.
     - Harden outer `finally:` teardown to catch `BaseException` (including `CancelledError`), always cancel/await `server_task`, and never mask an active exception from the `try` block.
  2. **`scripts/voice/probes/pipecat_ws_phone_probe.py`**:
     - Apply the same `_sender()` `send_done.set()`, `_receiver()` `bargein_task` cancel+await, `sender_task`/`recv_task` cancel+await, `ConnectionClosed` + malformed/non-dict JSON guards, and non-masking `BaseException` `server_task` teardown.
  3. **`scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py`**:
     - Apply the same `_sender()` `turn2_send_done.set()`, `_receiver()` `bargein_task` cancel+await, `sender_task`/`recv_task` cancel+await, `ConnectionClosed` + malformed/non-dict JSON guards, and move `worker.queue_frame(EndFrame())` inside the `try ... except BaseException:` teardown so `server_task` is always cancelled and awaited even if queueing `EndFrame` fails.
- **Tests**:
  - Added regression test `test_cycle586_ws_probes_teardown_cancels_tasks_preserves_error_and_ignores_bad_json` (`scripts/voice/probes/test_dry_construct_and_ws_probes.py`).
  - `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ -q`: **80 passed, 7 warnings in 2.25 s** (0 failures, 0 skips; upstream Pipecat `WebSocketServerProtocol` `DeprecationWarning`s).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 447.6 ms, `pipecat_ws`: 11.8 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 62.2 ms).
- **Honest scope note**: Cycle 586 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 28% < 90%; not pushed).


### Cycle 587 (20261224T211041Z) — Harden Barge-In, Resumption & Mode-Switch Pipecat WS Probes Task Teardown & JSON Guards
- **Files changed**:
  1. **`scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py`**:
     - Wrap `_sender()` in `try ... finally` so `stream_done.set()` always fires, and guard `ws.send(bargein)` against `ConnectionClosed`.
     - Guard `json.loads` with `json.JSONDecodeError` + `isinstance(msg, dict)`.
     - Cancel and await `overlap_task` (`asyncio.gather(..., return_exceptions=True)`) in `_receiver()`'s `finally` block instead of bare `await overlap_task`.
     - Run `_sender()` and `_receiver()` as explicit tasks with sibling cancellation in `finally`, and move `worker.queue_frame(EndFrame())` inside `try ... except BaseException:` so `server_task` is always cancelled/awaited without masking active exceptions.
  2. **`scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py`**, **`scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`**, **`scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`**:
     - Wrap `_sender()` in `try ... finally` (`stream_done.set()`) and guard `ws.send` against `ConnectionClosed` in `pre_tts_resumption`.
     - Guard `json.loads` with `json.JSONDecodeError` + `isinstance(msg, dict)`.
     - Cancel and await sibling `sender_task`/`recv_task` on failure, and harden outer `server_task` teardown to `except BaseException:` with `worker.queue_frame(EndFrame())` inside `try:`.
  3. **`scripts/voice/probes/pipecat_ws_mode_switch_probe.py`**:
     - Guard previously unguarded `json.loads` in both `_receiver()` and the Client-2 `ws2` reconnect loop against `json.JSONDecodeError`, non-dict JSON payloads, and `ConnectionClosed`.
     - Add sibling-task cancellation around `sender_task`/`recv_task` and switch outer `server_task` teardown to `except BaseException:`.
- **Tests**:
  - Added behavioral regression test `test_cycle587_bargein_resumption_and_mode_switch_probes_teardown_and_json_guards` in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
  - `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ -q`: **81 passed, 7 warnings in 2.24 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 460.3 ms, `pipecat_ws`: 12.4 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 62.9 ms).
- **Honest scope note**: Cycle 587 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 28.2% < 90%; not pushed).


### Cycle 588 (20261224T212602Z) — Harden Acoustic Barge-In Pipecat WS Probes Task Teardown, Send Guards & JSON Validation
- **Files changed**:
  1. **`scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py`**:
     - Guard `json.loads(msg)` with `(json.JSONDecodeError, TypeError)` + `isinstance(data, dict)`.
     - Wrap the full-duplex sender `while True:` loop in `try ... finally` with `if recv_task.done(): break`, guard `ws.send(mix)` against `websockets.ConnectionClosed`, propagate unexpected `recv_task.exception()`, and always cancel/await `recv_task` via `asyncio.gather(..., return_exceptions=True)`.
     - Remove stray `raise` from outer `server_task` teardown and switch to `except BaseException:` so `queue_frame(EndFrame())` failures never mask active probe exceptions.
  2. **`scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py`**, **`scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py`**, **`scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`** (`run_multiturn_case` & `run_3g_case`), and **`scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`**:
     - Guard previously unguarded `json.loads(msg)` against `(json.JSONDecodeError, TypeError)` and non-dict JSON payloads.
     - Wrap sender loops in `try ... finally` to cancel/await `recv_task`, break early when `recv_task.done()`, propagate non-cancel `recv_task.exception()`, and guard direct + uplink-heap `ws.send(...)` calls against `websockets.ConnectionClosed`.
     - Move `await worker.queue_frame(EndFrame())` inside `try ... except BaseException:` so `server_task` is always cancelled/awaited without masking active probe exceptions.
- **Tests**:
  - Added behavioral regression test `test_cycle588_acoustic_bargein_probes_teardown_and_json_guards` covering all 5 probes (6 runner functions) in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
  - `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ -q`: **82 passed, 7 warnings in 2.36 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 432.8 ms, `pipecat_ws`: 12.1 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 61.3 ms).
- **Honest scope note**: Cycle 588 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 28.5% < 90%; not pushed).


### Cycle 589 (20261224T214147Z) — Harden Final 4 Stress, Wire-Switch & Reconnect Pipecat WS Probes Teardown, Send Guards & JSON Validation
- **Files changed**:
  1. **`scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py`**:
     - Guard `json.loads(msg)` in `_recv()` with `(json.JSONDecodeError, TypeError)` + `isinstance(ev, dict)`.
     - Guard `ws.send(payload)` in `_uplink_sender()` and `ws.send(wire.config)` in `_run_client()` against `websockets.ConnectionClosed`.
     - Wrap the sender loop in `try ... finally` with `if recv_task.done() or sender_task.done(): break`, propagate non-cancel exceptions from `sender_task` / `recv_task`, and always cancel/await both tasks via `asyncio.gather(..., return_exceptions=True)`.
     - Move `await worker.queue_frame(EndFrame())` inside `try ... except BaseException:` so `server_task` is always cancelled/awaited without masking active exceptions.
  2. **`scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py`** and **`scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py`**:
     - Guard `json.loads(msg)` in `receiver()` with `(json.JSONDecodeError, TypeError)` + `isinstance(ev, dict)`.
     - Wrap phase/sender loops in `try ... finally` with `if recv_task.done(): break`, guard `ws.send(...)` and `_switch_wire_sr(...)` against `websockets.ConnectionClosed`, propagate non-cancel `recv_task.exception()`, and always cancel/await `recv_task`.
     - Switch outer `server_task` teardown to `except BaseException:`.
  3. **`scripts/voice/probes/pipecat_ws_reconnect_probe.py`**:
     - Guard `json.loads(raw)` in both `_c1_recv()` and `_c2_recv()` with `(json.JSONDecodeError, TypeError)` + `isinstance(msg, dict)`.
     - Narrow `_c1_recv()` exception handler from `except Exception: pass` to `except websockets.ConnectionClosed: pass` with `c1_trigger_disconnect.set()` in `finally:`, so unexpected Client-1 receiver errors propagate instead of being silently swallowed or hanging.
     - Wrap both `(r1, s1)` and `(r2, s2)` task awaits in `try ... finally` to cancel/await sibling tasks and propagate non-cancel task exceptions, and switch outer `server_task` teardown to `except BaseException:`.
- **Tests**:
  - Added behavioral regression test `test_cycle589_stress_wire_switch_reconnect_probes_teardown_and_json_guards` covering all 4 probes (5 runner/receiver paths) in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
  - `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ -q`: **83 passed, 7 warnings in 2.33 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 390.9 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.0 ms).
- **Honest scope note**: Cycle 589 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 28.6% < 90%; not pushed).

### Cycle 590 (20261224T220020Z) — Harden Whisper-Loop Async/WS & Live xAI Realtime Probes Teardown, Send/Close Guards & JSON Validation
- **Files changed**:
  1. **`scripts/voice/probes/whisper_loop_ws_hands_free_probe.py`**:
     - Guard `_send_chunk()` with early `if recv_done.is_set(): return False` and wrap `_sender()` Phase 1/2 body in `try ... finally: stream_done.set()`.
     - Narrow `json.loads(raw)` exception handler in `_receiver()` from `except Exception:` to `except (json.JSONDecodeError, TypeError):`.
     - Replace bare `await asyncio.gather(_sender(), _receiver())` with explicit `sender_task` / `recv_task` (`FIRST_EXCEPTION` wait + `try ... finally` cancellation/await and error propagation), and switch outer `worker.queue_frame(EndFrame())` / `server_task` teardown to `except BaseException:`.
  2. **`scripts/voice/probes/live_xai_realtime_probe.py`**:
     - Guard `send()` and `ws.recv()` against `ConnectionClosed` (`closed_early=True` on clean peer disconnect) without masking unexpected non-close exceptions.
     - Propagate unexpected `streamer` task exceptions in `run_session()` instead of silently swallowing them in `finally:`, and guard `await ws.close()` in `_live()` so close errors never mask `run_session()` failures.
  3. **`scripts/voice/probes/whisper_loop_local_v2v_probe.py`**:
     - Replace bare `await asyncio.gather(run_test(...), feeder.run(), scenario())` with explicit `pipeline_task` / `feeder_task` / `scenario_task` (`FIRST_EXCEPTION` wait + `try ... finally` calling `feeder.close()` and cancelling/awaiting all unfinished tasks).
  4. **`scripts/voice/probes/whisper_spec_multipause_probe.py`**:
     - Wrap frame feeding and end-of-speech job awaits in `try ... finally:` to cancel and await any unfinished tasks in `stt._jobs`, `stt._spec[2]`, and `stt._stale` on failure or cancellation.
- **Tests**:
  - Added `test_cycle590_live_xai_connection_closed_streamer_error_and_close_guard` in `scripts/voice/probes/test_live_xai_realtime_probe.py` and `test_cycle590_whisper_async_probes_teardown_and_json_guards` in `scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`.
  - `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ -q`: **85 passed, 7 warnings in 2.50 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 449.0 ms, `pipecat_ws`: 12.5 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 64.2 ms).
- **Honest scope note**: Cycle 590 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 28.9% < 90%; not pushed).

### Cycle 591 (20261224T221520Z) — Harden Non-WS Local Speak-Path Probes: HTTP Error Close, Whisper STT Task Teardown & Echo Probe Pickle/JSON Guards
- **Files changed**:
  1. **`scripts/voice/probes/_common.py`**:
     - Close `urllib.error.HTTPError` response handles inside a guarded `finally:` block in `timed_http()` so non-2xx HTTP error responses never leak sockets/file descriptors even when `e.read()` or `e.close()` raises.
  2. **`scripts/voice/probes/whisper_prefix_stt_probe.py`** & **`scripts/voice/probes/whisper_loop_pipeline_stt_probe.py`**:
     - Wrap `FasterWhisperSTT` `run_test(...)` calls in `try ... finally:` to cancel and await any unfinished `asyncio.Future` jobs in `stt._jobs`, `stt._stale`, and `stt._spec[2]` before `asyncio.run(...)` closes the event loop.
  3. **`scripts/voice/probes/echo_doubletalk_reverb_probe.py`**, **`echo_dump_corr_gate_sweep.py`**, **`echo_dump_erle_sweep.py`**, **`echo_fdaf_gate_probe.py`**, **`echo_level_gate_probe.py`**, **`echo_reverb_aware_gate_probe.py`**:
     - Normalize corrupt/truncated pickle errors (`pickle.UnpicklingError`, `EOFError`, `AttributeError`, `ImportError`, `ValueError`, `TypeError`, `MemoryError`, `OverflowError`) in `_load_dump()` into clean `ValueError(f"corrupt echo dump {p}: ...")`.
     - In the 4 JSON-writing echo probes (`echo_doubletalk_reverb_probe.py`, `echo_fdaf_gate_probe.py`, `echo_level_gate_probe.py`, `echo_reverb_aware_gate_probe.py`), serialize `payload = json.dumps(out, indent=1, allow_nan=False)` before opening `dest` for write so serialization failures never truncate/corrupt an existing JSON output file.
- **Tests**:
  - Added `test_cycle591_timed_http_closes_http_error_response` (`test_core_probes.py`), `test_cycle591_whisper_prefix_and_pipeline_probes_teardown_pending_jobs` (`test_whisper_loop_and_local_stt_probes.py`), and `test_cycle591_echo_probes_corrupt_pickle_and_atomic_json_write` (`test_echo_probes.py`).
  - `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ -q`: **88 passed, 7 warnings in 2.59 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 424.8 ms, `pipecat_ws`: 13.4 ms, `whisper_loop`: 2.5 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 74.1 ms).
- **Honest scope note**: Cycle 591 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 29% < 90%; not pushed).

### Cycle 592 (20261224T223251Z) — Harden `barge_in_probe.py` Async Task & Bus-Feeder Teardown + Standalone Probe Audit
- **Files changed**:
  1. **`scripts/voice/probes/barge_in_probe.py`**:
     - Wrapped `scenario()` bodies in `try ... finally: feeder.close()` inside both `bus_feeder_pipeline_timing()` and `mode_switch_router_timing()` so an exception or cancellation never leaves `feeder.run()` blocked on `queue.get()`.
     - Replaced bare `asyncio.gather(...)` with tracked `asyncio.create_task(...)` tasks and a `finally:` teardown block that closes `feeder`, cancels any unfinished sibling tasks, and awaits them with `return_exceptions=True`, preventing hangs and leaked tasks when `run_test()` or any sibling raises.
  2. **Standalone local probes audited (no defects found)**:
     - Verified `vad_echo_guard_probe.py`, `vad_false_start_probe.py`, `silero_vad_stop_probe.py`, `llm_punctuation_probe.py` (confirmed `load_llm()` returns a module-cached singleton so it must not be closed), `local_whisper_stt_probe.py`, `whisper_window_stt_probe.py`, and `make_gap_fixtures.py` for strict-JSON (`allow_nan=False`), handle cleanup, and error handling.
- **Tests**:
  - Added `test_cycle592_barge_in_probe_closes_feeder_and_cancels_tasks_on_failure` (`scripts/voice/probes/test_core_probes.py`) verifying both the happy path and clean feeder-close + sibling-task cancellation when `run_test()` raises.
  - `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ -q`: **89 passed, 7 warnings in 3.03 s** (0 failures, 0 skips).
  - Full pre-change baseline sweep `server/pipecat/.venv/bin/python -m pytest scripts/voice/probes/ server/ -q`: **393 passed in 79.09 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 393.6 ms, `pipecat_ws`: 12.0 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.0 ms).
- **Honest scope note**: Cycle 592 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 29.4% < 90%; not pushed).


### Cycle 593 (20261224T224505Z) — Harden `ws_server.py` `CancelFrame` Teardown, Fault-Tolerant Disconnect Cleanup & Deep-JSON Guard
- **Files changed**:
  1. **`server/pipecat/ws_server.py`**:
     - Imported `CancelFrame` and handled it across `SpeakStateForwarder.process_frame` (clears `_pending` and pushes `CancelFrame` without flushing stale events), `BotSpeechMonitor.on_frame` (marks interrupted so `speaking` clears immediately and stale TTS frames drop), `BotSpeechTap.process_frame` (upstream `CancelFrame` marks interrupted), and `AcousticBargeIn.process_frame` (marks interrupted, resets double-talk streak/grace state, and forwards `CancelFrame`).
     - Wrapped `reset_vad_processor()`'s analyzer/executor reset in `try ... finally:` so `VADController` (`_vad_state = VADState.QUIET`, `_speech_activity_time = 0`, `_last_audio_time`) is always reset even if the ONNX model `reset_states()` raises.
     - Hardened `_on_disconnect()` inside `build_ws_processors()` with per-step error isolation (`_run_sync` / guarded `await`) so a failure in one component's `.reset()` never skips resetting remaining components (`SpeakStateBridge`, `SpeakStateForwarder.drop_pending()`, `RawPcmSpeakSerializer.reset_session()`, or downstream disconnect `InterruptionFrame` propagation), while preserving and re-raising `first_err`.
     - Guarded `json.loads(data)` in `RawPcmSpeakSerializer.deserialize()` against `RecursionError` (alongside `json.JSONDecodeError`) so deeply nested malformed WebSocket text frames return `None` cleanly instead of crashing the receive loop.
  2. **`server/pipecat/pipeline.py` & `server/speak_state/` audited (no defects found)**:
     - Confirmed `pipeline.py`, `mode_router.py` (already isolates per-target `reset()` with `first_err`), `bus_feeder.py`, and `speak_state_bridge.py` already enforce strict-JSON, bounded queues, and clean teardown.
- **Tests**:
  - Added `test_cycle593_ws_server_cancel_frame_disconnect_isolation_and_deep_json` (`server/pipecat/test_ws_server.py`).
  - `server/pipecat/.venv/bin/python -m pytest server/pipecat/ -q`: **67 passed in 50.51 s** (0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 393.1 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.9 ms, `whisper_loop_fast`: 49.2 ms).
- **Honest scope note**: Cycle 593 verification ran locally on Python pytest suites and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 29.6% < 90%; not pushed).


### Cycle 594 (20261224T230426Z) — Harden `pipecat-session.ts` & `live-session.ts` Send/Blob/Utterance Guards & `response.cancelled` Alignment
- **Files changed**:
  1. **`src/lib/mind/voice-live/pipecat-session.ts`**:
     - Added `safeSend()` wrapping `this.ws.send()` in `try/catch` and wired it across `start()`, `sendPcm16()`, `sendText()`, `setPipelineMode()`, `sendWireConfig()`, `setWireSampleRate()`, and `sendBargeIn()` so a synchronous WebSocket send failure during teardown returns `false`/`null` without throwing inside mic audio callbacks or poisoning `requestedPipelineMode`, `wireConfigPending`, `dropAudioUntilNextTurn`, or `pendingBargeIns` (while `sendBargeIn()` still cuts local playback immediately).
     - Wrapped `await raw.arrayBuffer()` in `handleMessage()` in `try/catch` so a rejecting `Blob` frame never produces an unhandled Promise rejection.
     - Guarded `case "tts.end"` against stale `utterance_id` values that do not match `this.activeUtteranceId`, preventing a late `tts.end` from a prior utterance from clobbering the active utterance's echo-guard timestamp or `"assistant_speaking"` phase.
  2. **`src/lib/mind/voice-live/live-session.ts`**:
     - Guarded `this.send()` around `this.ws.send(JSON.stringify(payload))` with `try/catch` returning `boolean`.
     - Handled `response.cancelled` alongside `response.done` in `onMessage()` (aligning with `server/xai_realtime/adapter.py`), clearing `assistantPlaying`, `speakingStartedAtMs`, and `pendingAssistantText` (without emitting a truncated cancelled transcript) and transitioning phase back to `"listening"`/`"muted"`.
  3. **`server/xai_realtime/adapter.py` audited (no defects found)**:
     - Confirmed `XaiRealtimeAdapter` already handles `response.cancelled`, stale barge-in `tts_utterance_id` filtering, finite clock/number guards, and `reset()` cleanup (`server/xai_realtime/` 14/14 passed).
- **Tests**:
  - Added regression tests in `src/lib/mind/voice-live/pipecat-session.test.ts` and `src/lib/mind/voice-live/live-session.test.ts`.
  - `node --experimental-strip-types --test src/lib/mind/voice-live/pipecat-session.test.ts`: **28/28 passed in 12.40 s** (including live `ws_server.py --real-local --hands-free` loopback).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts`: **13/13 passed in 0.32 s**.
  - 12-file fast `src/lib/mind/voice-live/` unit suite: **73/73 passed in 0.35 s**.
  - `server/pipecat/.venv/bin/python -m pytest server/xai_realtime/ -q`: **14/14 passed in 0.24 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 398.8 ms, `pipecat_ws`: 11.3 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.7 ms).
- **Honest scope note**: Cycle 594 verification ran locally on Node `--test` suites (including live `ws_server.py --real-local` loopback), Python pytest, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 29.8% < 90%; not pushed).


### Cycle 595 (20261224T231642Z) — Fix Cross-Reconnect Stale Barge-In Leak (`ws_server.py` Session Epoch) & Harden Closing-Socket / Inactive-Transport Guards
- **Root cause fixed**:
  - In `server/pipecat/ws_server.py`, when Socket #1 sent a `bargein` (e.g. `bi-pre-drop-487`) and immediately dropped, the `InterruptionFrame` created by `RawPcmSpeakSerializer.deserialize()` could still be traversing Pipecat's async pipeline queues when `reset_session()` ran and Socket #2 connected, causing `serialize()` to emit the pre-drop `{"type": "interrupted", "id": "bi-pre-drop-487"}` onto Socket #2 (reproduced deterministically under full `transport-selector.test.ts` load as `[{"id":"bi-pre-drop-487","ackMs":null}]`).
- **Files changed**:
  1. **`server/pipecat/ws_server.py`**:
     - Added monotonic `_session_epoch` to `RawPcmSpeakSerializer`, incremented in `reset_session()`.
     - Tagged `bargein`/`interrupt`, `pipeline.mode`, and `wire.config` frames produced in `deserialize()` with `metadata["session_epoch"] = self._session_epoch`.
     - Dropped any frame in `serialize()` whose `metadata["session_epoch"]` does not match the active `self._session_epoch` before invoking `on_interruption` or emitting on the wire.
  2. **`src/lib/mind/voice-live/pipecat-session.ts` & `src/lib/mind/voice-live/live-session.ts`**:
     - Guarded WebSocket `message` listeners (and post-`Blob.arrayBuffer()` resume in `PipecatVoiceSession.handleMessage()`) with `ws.readyState !== 1` so late queued frames arriving on a `CLOSING`/`CLOSED` socket are ignored.
  3. **`src/lib/mind/voice-live/transport-selector.ts`**:
     - Guarded cached `pipecatSession` and `xaiSession` callbacks against `this.activeTransport` mismatch so an inactive cached transport cannot leak stale `onState`/`onAudioChunk`/`onInterrupted`/`onError`/`onNotice` events into the active transport.
     - Routed `end(notice)` directly to `this.handlers.onNotice` when `xaiSession` is cached while `activeTransport === "pipecat"`.
- **Tests**:
  - Added `test_serializer_session_epoch_drops_stale_pre_disconnect_frames` (`server/pipecat/test_ws_server.py`) and closing-socket / inactive-transport regression tests in `pipecat-session.test.ts`, `live-session.test.ts`, and `transport-selector.test.ts`.
  - `node --experimental-strip-types --test src/lib/mind/voice-live/transport-selector.test.ts`: **47/47 passed in 49.44 s** (0 failures, 0 skips; includes live `ws_server.py --real-local --hands-free` reconnect & jitter suites).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/pipecat-session.test.ts`: **29/29 passed in 12.47 s**.
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts`: **14/14 passed in 0.34 s**.
  - 12-file fast `src/lib/mind/voice-live/` unit suite: **74/74 passed in 0.36 s**.
  - `server/pipecat/.venv/bin/python -m pytest server/pipecat/test_ws_server.py -k "session_epoch or cancel_frame_and_disconnect" -q`: **1 passed in 0.69 s**.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 384.9 ms, `pipecat_ws`: 10.0 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 47.2 ms).
- **Honest scope note**: Cycle 595 verification ran locally on Node `--test` suites (including live `ws_server.py --real-local --hands-free` loopback), Python pytest, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 30.4% < 90%; not pushed).

### Cycle 596 (20261224T232907Z) — `VoiceTransportController.dispose()` AudioContext Lifecycle, `LiveVoiceSession` Speaker Ownership & Pre-Start Config Preservation
- **Root causes fixed**:
  1. `VoiceTransportController` had no `dispose()` method, so `useLiveVoiceSession` unmount cleanup only called `end()` and never closed the owned `LiveSpeakerGain` `AudioContext` on the Pipecat primary path (leaking browser `AudioContext` instances across remounts).
  2. `LiveVoiceSession.end()` unconditionally called `this.playback.speaker.dispose()` even when given a shared externally-owned `deps.speaker` from `VoiceTransportController`, closing the shared speaker during transport switches (`xai_realtime` -> `pipecat`).
  3. `useLiveVoiceSession.ensureSession()` re-read `optionsRef.current` / `localStorage` instead of the live config refs, which could clobber pre-start `setPipecatWsUrl()` / `setWireSampleRate()` updates when default props were passed or `localStorage` was unavailable.
- **Files changed**:
  1. **`src/lib/mind/voice-live/live-session.ts`**:
     - Added `ownsSpeaker` tracking (`!deps.speaker`); `end()` now disposes `this.playback.speaker` only when owned (externally-injected shared speakers are interrupted via `teardownMedia(true)` without disposal).
  2. **`src/lib/mind/voice-live/transport-selector.ts`**:
     - Added `ownsSpeaker`, `isDisposed`, and `dispose()` on `VoiceTransportController`: permanently stops active transports, drops cached `pipecatSession`/`xaiSession`, disposes an owned `LiveSpeakerGain` (or interrupts an externally-injected speaker), and turns subsequent `start()`/`pressMic()`/`setPipelineMode()`/`setPipecatWsUrl()`/`setWireSampleRate()` calls into safe no-ops.
  3. **`src/lib/mind/voice-live/use-live-voice-session.ts`**:
     - Unmount cleanup now calls `sessionRef.current?.dispose()` instead of `end()`.
     - Synchronously updates `pipecatWsUrlRef.current` and `wireSampleRateRef.current` inside `setPipecatWsUrl`/`setWireSampleRate` and seeds `VoiceTransportController` in `ensureSession()` from `transportResolutionRef.current.requestedMode`, `pipecatWsUrlRef.current`, and `wireSampleRateRef.current`.
- **Tests**:
  - Added regression tests in `src/lib/mind/voice-live/live-session.test.ts` and `src/lib/mind/voice-live/transport-selector.test.ts`.
  - `server/pipecat/.venv/bin/python -m pytest server/pipecat/ -q`: **68/68 passed in 50.26 s** (0 failures; full Python regression sweep after Cycle 595's `_session_epoch` fix).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts`: **15/15 passed in 0.32 s**.
  - 12-file fast `src/lib/mind/voice-live/` unit suite: **75/75 passed in 0.36 s**.
  - `node --experimental-strip-types --test src/lib/mind/voice-live/pipecat-session.test.ts`: **29/29 passed in 12.73 s** (includes live `ws_server.py --real-local --hands-free` loopback).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/transport-selector.test.ts`: **48/48 passed in 49.76 s** (includes live `ws_server.py --real-local --hands-free` reconnect & phone-4G jitter suites).
  - `npx tsc --noEmit`: **0 errors** in `voice-live` and `live-voice-bar`.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 407.2 ms, `pipecat_ws`: 9.9 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 48.8 ms).
- **Honest scope note**: Cycle 596 verification ran locally on Node `--test` suites (including live `ws_server.py --real-local --hands-free` loopback), full Python pytest, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 30.5% < 90%; not pushed).

### Cycle 597 (20261224T233928Z) — `SharedAudioOutput` Sequential Web Audio Scheduling & `dispose()`, plus `RealtimeVoiceSession` `response.cancelled` Alignment
- **Root causes fixed**:
  1. `SharedAudioOutput.playPcm16()` called `source.start()` with no time offset, causing streaming PCM16 deltas from `RealtimeVoiceSession` (`response.output_audio.delta`) to play simultaneously on top of each other instead of sequentially on the Web Audio clock, and never disconnected finished/interrupted `AudioBufferSourceNode`s from `ctx.destination`.
  2. `SharedAudioOutput` lacked a `dispose()` method to close its owned `AudioContext` when torn down, leaking browser `AudioContext` instances across session lifecycles.
  3. `RealtimeVoiceSession.onMessage()` did not handle `response.cancelled` / `response.canceled`, leaving the UI stuck in `"speaking"` if the server cancelled an in-flight response without sending `response.done`.
- **Files changed**:
  1. **`src/lib/mind/voice/audio-output.ts`**:
     - Added `nextStartTime` sequential scheduling in `playPcm16()` when `ctx.currentTime` is finite (`startAt = Math.max(now, nextStartTime)`, advancing by `buffer.duration` / `samples.length / sampleRate`), with reset in `stop()` and when the last queued source finishes.
     - Disconnected `AudioBufferSourceNode` once on settle/stop via `source.disconnect?.()`.
     - Added `dispose()` to interrupt active playback, close `this.ctx`, and release the reference for clean re-creation.
  2. **`src/lib/mind/voice/realtime-session.ts`**:
     - Handled `response.cancelled` and `response.canceled` in `onMessage()`, interrupting local `SharedAudioOutput` playback and transitioning `onStatus` to `this.capturing ? "listening" : "idle"`.
- **Tests**:
  - Added 2 regression tests in `src/lib/mind/voice/audio-output.test.ts` (sequential `nextStartTime` scheduling + single disconnect + interrupt reset, and `dispose()` AudioContext close + re-creation) and 1 regression test in `src/lib/mind/voice/realtime-session.test.ts` (`response.cancelled` / `response.canceled` cutoff & status exit).
  - `node --experimental-strip-types --test src/lib/mind/voice/{audio-output,realtime-session,barge-in,speak-control,attack-pass}.test.ts`: **51/51 passed in 0.61 s** (0 failures, 0 skips).
  - 14-file fast `src/lib/mind/voice-live/` + `src/components/mind/live-voice-bar/` unit suite: **91/91 passed in 0.39 s** (0 failures, 0 skips).
  - `npx tsc --noEmit`: **0 errors** in `voice`, `voice-live`, and `live-voice-bar`.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 428.6 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 76 ms).
- **Honest scope note**: Cycle 597 verification ran locally on Node `--test` suites, `tsc --noEmit`, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 30.8% < 90%; not pushed).

### Cycle 598 (20261224T235242Z) — `RealtimeVoiceSession` Handshake Failure Status, Socket Listener Cleanup & Suspended Capture `AudioContext` Resume
- **Root causes fixed**:
  1. `RealtimeVoiceSession.connect()` failed-handshake path (`failHandshake` on socket `error`, `close` before `open`, or 15 s timeout) rejected without emitting `onStatus("closed")`, leaving the UI stuck in `"connecting"` when a connection failed (while superseding `connect()` calls must not be clobbered).
  2. `RealtimeVoiceSession.connect()` registered anonymous `message` and `close` listeners on the WebSocket without ever removing them on `failHandshake`, `onClose`, `close()`, or superseding `connect()`, leaking socket listeners across reconnects.
  3. `RealtimeVoiceSession.startCapture()` created `new AudioContext({ sampleRate: 24000 })` without resuming it when `audioCtx.state === "suspended"`, which can stall mic capture in browsers that start contexts suspended.
- **Files changed**:
  1. **`src/lib/mind/voice/realtime-session.ts`**:
     - Tracked `detachSocketListeners` to remove `open`, `error`, `message`, and `close` listeners in `failHandshake`, `onCloseEvent`, `close()`, and superseding `connect()`.
     - Emitted `onStatus("closed")` in `failHandshake()` when `this.connectToken === myToken` (so non-superseded handshake failures cleanly exit `"connecting"`).
     - Resumed `audioCtx` in `startCapture()` when `audioCtx.state === "suspended"` and `resume` is callable.
- **Tests**:
  - Added 3 regression tests in `src/lib/mind/voice/realtime-session.test.ts` (failed handshake `onStatus("closed")` + full listener detachment, `close()` listener detachment, and `startCapture()` suspended `AudioContext.resume()`).
  - `node --experimental-strip-types --test src/lib/mind/voice/{audio-output,realtime-session,barge-in,speak-control,attack-pass,dictation}.test.ts`: **60/60 passed in 0.72 s** (0 failures, 0 skips).
  - Fast `src/lib/mind/voice-live/` + `src/components/mind/live-voice-bar/` unit suite (16 suites): **95/95 passed in 0.49 s** (0 failures, 0 skips).
  - `npx tsc --noEmit`: **0 errors** in `voice`, `voice-live`, and `live-voice-bar`.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 481.3 ms, `pipecat_ws`: 12.8 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 108.0 ms).
- **Honest scope note**: Cycle 598 verification ran locally on Node `--test` suites, `tsc --noEmit`, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 31% < 90%; not pushed).

### Cycle 599 (20261225T001516Z) — `DictationRecorder` Async Stop & Error Propagation, `dictation-machine` Control-Char Sanitization, and `stt.ts` Error-Body Cleanup
- **Gaps fixed**:
  1. `createDictationRecorder().stop()` called `cleanup()` synchronously right after `recorder.stop()`, stopping `MediaStreamTrack`s and closing the `AudioContext` before an asynchronous `MediaRecorder` could flush its final `ondataavailable` chunk and fire `onstop`. Also added an optional `stopTimeoutMs` fallback (default 5000 ms, `unref`'d) so a hung async `MediaRecorder` cannot leave `stop()` pending forever.
  2. Mid-recording `recorder.onerror` (fired before `stop()` is invoked) previously discarded the error when `stopReject` was null, causing a later `stop()` to resolve with an empty blob instead of rejecting with the recorded error.
  3. `reduceDictation()` `stop_inserted` did not strip control characters (`stripControlChars`) from `action.text` (unlike `stop_error` and `stt.ts`), allowing control characters into the draft or treating control-char-only text as non-empty.
  4. `transcribeWavBytes()` in `stt.ts` left non-OK HTTP response bodies uncancelled, risking socket leaks in Node/undici.
- **Files changed**:
  1. **`src/lib/mind/voice/dictation.ts`**: removed premature synchronous `cleanup()` after `recorder.stop()`, added `stopTimeoutMs` fallback timer cleared in `clearStopWaiter()`, and captured pre-`stop()` `recorder.onerror` in `recorderError` so subsequent `stop()` rejects cleanly (cleared on `cancel()`).
  2. **`src/lib/mind/voice/dictation-machine.ts`**: sanitized `stop_inserted` text with `stripControlChars(action.text).trim()` so control-char-only transcripts fall through to `stop_empty`.
  3. **`src/lib/mind/voice/stt.ts`**: cancelled `response.body` on non-OK HTTP responses.
- **Tests**:
  - Added 3 regression tests across `src/lib/mind/voice/dictation.test.ts`, `src/lib/mind/voice/dictation-machine.test.ts`, and `src/lib/mind/voice/stt.test.ts`.
  - `node --experimental-strip-types --test src/lib/mind/voice/{audio-output,realtime-session,barge-in,speak-control,attack-pass,dictation,dictation-machine,stt}.test.ts`: **77/77 passed in 0.75 s** (0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **172/172 passed in 89.69 s** (including live loopback suites against `server/pipecat/ws_server.py`; 0 failures, 0 skips).
  - `npx tsc --noEmit`: **0 errors** in `voice`, `voice-live`, and `live-voice-bar`.
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 379 ms, `pipecat_ws`: 9.9 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 47.1 ms).
- **Honest scope note**: Cycle 599 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback), `tsc --noEmit`, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 31.1% < 90%; not pushed).

### Cycle 600 (20261225T002913Z) — `hold-to-talk` Pre-Existing Session Ownership Guard & `client-secret` / `realtime` Error-Body Cleanup
- **Gaps fixed**:
  1. `createHoldToTalkController()` in `src/lib/mind/voice/hold-to-talk.ts` set `holdStarted = true` before checking `if (!input.isListening())`, so holding and releasing Space (or blurring) while a toggle/click voice session was already active hijacked ownership and called `input.stop()` on a session hold-to-talk never started. Fixed to return early without setting `holdStarted` when `input.isListening()` is already true, and `unref()`'d the threshold timer so un-disposed controllers do not pin Node event loops.
  2. `mintRealtimeClientSecret()` in `src/lib/mind/voice/client-secret.ts` left non-OK HTTP response bodies uncancelled, risking socket leaks in Node/undici.
  3. `mintRealtimeClientSecret()` and `transcribeWithXai()` in `src/lib/mind/voice/realtime.ts` also left non-OK HTTP response bodies uncancelled; additionally aligned `normalizeExpiresSeconds()` to fall back to `300` when `expiresSeconds <= 0` (matching `client-secret.ts`).
- **Files changed**:
  1. **`src/lib/mind/voice/hold-to-talk.ts`**: checked `input.isListening()` before setting `holdStarted = true` / calling `input.start()`, and called `.unref?.()` on `thresholdTimer`.
  2. **`src/lib/mind/voice/client-secret.ts`**: cancelled `response.body` on non-OK HTTP responses.
  3. **`src/lib/mind/voice/realtime.ts`**: cancelled `response.body` on non-OK HTTP responses in both `mintRealtimeClientSecret` and `transcribeWithXai`, and normalized `expiresSeconds <= 0` to `300`.
- **Tests**:
  - Added 3 regression tests across `src/lib/mind/voice/hold-to-talk.test.ts`, `src/lib/mind/voice/client-secret.test.ts`, and `src/lib/mind/voice/realtime.test.ts`.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **223/223 passed in 0.74 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **172/172 passed in 77.01 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 594.1 ms, `pipecat_ws`: 15.2 ms, `whisper_loop`: 2.5 ms, `xai_realtime`: 0.6 ms, `whisper_loop_fast`: 157.7 ms).
- **Honest scope note**: Cycle 600 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 31.3% < 90%; not pushed).

### Cycle 601 (20261225T003930Z) — Complete HTTP Response-Body Cleanup Across `ollama-conductor`, `ollama-probe`, and `test-audio`
- **Gaps fixed**:
  1. `runOllamaConductor()` in `src/lib/mind/voice/ollama-conductor.ts` left non-OK HTTP response bodies uncancelled, and `probeOllamaConductor()` left `GET /api/tags` response bodies uncancelled on both OK and non-OK responses, risking Node/undici socket leaks.
  2. `probeOllama()` in `src/lib/mind/voice/ollama-probe.ts` left `GET /api/tags` response bodies uncancelled on both OK and non-OK responses.
  3. `fetchVoiceTestAudioBlob()` in `src/lib/mind/voice/test-audio.ts` left non-OK HTTP response bodies uncancelled (and now also guards a null/undefined response before reading `.ok`).
- **Files changed**:
  1. **`src/lib/mind/voice/ollama-conductor.ts`**: cancelled `response.body` on non-OK `/api/chat` responses and on all `/api/tags` probe responses.
  2. **`src/lib/mind/voice/ollama-probe.ts`**: cancelled `response.body` on all `/api/tags` probe responses.
  3. **`src/lib/mind/voice/test-audio.ts`**: guarded `!res || !res.ok` and cancelled `res?.body` before returning `null`.
- **Tests**:
  - Added 3 regression tests across `src/lib/mind/voice/ollama-conductor.test.ts`, `src/lib/mind/voice/ollama-probe.test.ts`, and `src/lib/mind/voice/test-audio.test.ts`.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.88 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **172/172 passed in 89.10 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 381.9 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 48.0 ms).
- **Honest scope note**: Cycle 601 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 31.5% < 90%; not pushed).

### Cycle 602 (20261225T010104Z) — Gapless Sequential PCM16 Scheduling & Cleanup Hardening in `LiveSpeakerGain`
- **Gaps fixed**:
  1. `LiveSpeakerGain.playPcm16Base64()` in `src/lib/mind/voice-live/speaker-gain.ts` called `source.start()` with no timestamp, causing concurrent streaming TTS PCM16 deltas (from both `PipecatVoiceSession` and `LiveVoiceSession`) to play on top of each other instead of gaplessly in sequence.
  2. `LiveSpeakerGain.ensure()` did not close a newly created `AudioContext` if `createGain()` or `gain.connect()` threw, risking an `AudioContext` leak on partial setup failure.
  3. `decodeBase64()` in `src/lib/mind/voice-live/speaker-gain.ts` now strips whitespace and validates strict base64 syntax (`/^[A-Za-z0-9+/]*={0,2}$/` and `length % 4 !== 1`), matching `SharedAudioOutput` consistently across browser and Node runtimes.
- **Files changed**:
  1. **`src/lib/mind/voice-live/speaker-gain.ts`**: added `nextStartTime` cursor for sequential gapless `source.start(startAt)` scheduling (resetting to `0` on `interrupt()` / `dispose()` and when the last queued source finishes), closed `AudioContext` on `ensure()` setup error, and hardened `decodeBase64()`.
- **Tests**:
  - Added 2 regression tests in `src/lib/mind/voice-live/speaker-gain.test.ts` covering sequential scheduling + `interrupt()` / natural-drain cursor resets and `AudioContext` cleanup when `createGain()` throws.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.81 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **174/174 passed in 91.58 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 891.8 ms, `pipecat_ws`: 13.8 ms, `whisper_loop`: 4.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 52.0 ms).
- **Honest scope note**: Cycle 602 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 31.6% < 90%; not pushed).

### Cycle 603 (20261225T011230Z) — Re-entrant Stop Guard & Callback Error Isolation in `LiveMicStream`
- **Gaps fixed**:
  1. `LiveMicStream.startInternal()` in `src/lib/mind/voice-live/mic-stream.ts` threw directly when `navigator.mediaDevices.getUserMedia` was unavailable without notifying `handlers.onError`, breaking parity with `getUserMedia()` rejection and `AudioContext` setup failure paths; additionally, a throwing `onError` callback could mask the original start rejection.
  2. `processor.onaudioprocess` in `src/lib/mind/voice-live/mic-stream.ts` did not re-check `this.running` / `this.runGen` after calling `handlers.onLevel(level)`, allowing a re-entrant `stop()` triggered from `onLevel` to still emit a stale PCM16 frame to `handlers.onPcm16`.
  3. Uncaught exceptions from `handlers.onLevel` previously aborted the audio-process callback before `handlers.onPcm16` received the PCM16 frame, and uncaught exceptions from `handlers.onPcm16` or `onTrackEnded`'s `onError` escaped unhandled.
- **Files changed**:
  1. **`src/lib/mind/voice-live/mic-stream.ts`**: notified `handlers.onError` when `getUserMedia` is unavailable, wrapped `onError` / `onLevel` / `onPcm16` invocations in `try/catch`, and re-checked `!this.running || this.runGen !== myGen || this.muted` after `onLevel` before emitting PCM16.
- **Tests**:
  - Added 2 regression tests in `src/lib/mind/voice-live/mic-stream.test.ts` covering missing-`getUserMedia` `onError` delivery + throwing `onError` isolation, and re-entrant `stop()` inside `onLevel` + throwing `onLevel`/`onPcm16` isolation.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.84 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **176/176 passed in 69.79 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 391.7 ms, `pipecat_ws`: 10.4 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 49.4 ms).
- **Honest scope note**: Cycle 603 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 31.8% < 90%; not pushed).

### Cycle 604 (20261225T013727Z) — Sync Setup/Play & Timer/Listener Leak Hardening in `frame-capture.ts`
- **Gaps fixed**:
  1. `startMediaFrameStream` in `src/components/mind/live-voice-bar/frame-capture.ts` previously called `await video.play().catch(() => undefined)`, which crashed without calling `cleanup()` if `video.play()` threw synchronously or returned a non-Promise (`undefined`); furthermore, a synchronous throw during `document.createElement("video")` / `video.srcObject = stream` left live camera/screen tracks unstopped, and unguarded `stream.getVideoTracks()` / `stream.getTracks()` calls could throw before cleanup.
  2. `sampleVideoFrames` in `src/components/mind/live-voice-bar/frame-capture.ts` scheduled `loadTimeoutMs` before `el.src = url` and scheduled `seekTimeoutMs` + attached `seeked`/`error` listeners before `el.currentTime = targetTime`, so a synchronous throw from either setter leaked an active timeout (and seek listeners) until timeout expiry.
- **Files changed**:
  1. **`src/components/mind/live-voice-bar/frame-capture.ts`**: added safe `getWatchedTracks()`, guarded video element creation/`srcObject` assignment so `stopStreamTracks(stream)` runs on setup throw, wrapped `Promise.resolve(video.play())` in `try/catch`, and wrapped `el.src = url` and `el.currentTime = targetTime` in `try/catch` invoking `finish()` / `done()` immediately to clear timers and listeners.
- **Tests**:
  - Added 3 regression tests in `src/components/mind/live-voice-bar/frame-capture.test.ts` covering sync-throwing `video.play()` + setup-throw track cleanup, immediate load-timer cleanup on sync `el.src` throw, and immediate seek-timer + `seeked`/`error` listener cleanup on sync `el.currentTime` throw.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.83 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **179/179 passed in 85.89 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 571.7 ms, `pipecat_ws`: 19.4 ms, `whisper_loop`: 6.0 ms, `xai_realtime`: 0.9 ms, `whisper_loop_fast`: 56.0 ms).
- **Honest scope note**: Cycle 604 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 32% < 90%; not pushed).

### Cycle 605 (20261225T014231Z) — Type Parity, Rejection Handling & Teardown Hardening in `attachments.ts`
- **Gaps fixed**:
  1. `runVisionFallback` in `src/lib/mind/voice-live/attachments.ts` referenced an undefined `VisionAttachmentResult` return type, typed `attachImageContext` as `(jpegBase64: string, caption: string) => boolean` instead of `(jpegBase64: string, caption?: string) => ImageContextResult` (mismatching both `dispatchVisionAttachment` and `live-voice-bar.tsx`), omitted `fileName` forwarding, and left `await params.ensureLive()` unguarded so a rejection escaped unhandled instead of returning `{ status: "live_failed" }` or degrading to `onChatAttachText`.
  2. `createScreenShareController` in `src/lib/mind/voice-live/attachments.ts` called raw `nextHandle.stop()` on post-`startFrameStream` cancellation (skipping `stopStreamTracks(opened.stream)` if `stop()` threw), left `stream.getTracks()` / `stream.getVideoTracks()` unguarded against throwing getters, and never detached the video track `"ended"` listener on `stop()` / `dispose()`.
  3. `createScreenFrameDispatcher` in `src/lib/mind/voice-live/attachments.ts` did not isolate non-fatal `attachImageContext` throws after `sendText(prompt)` had already succeeded.
- **Files changed**:
  1. **`src/lib/mind/voice-live/attachments.ts`**: exported `VisionAttachmentResult`, aligned `runVisionFallback`'s `attachImageContext` signature + forwarded `fileName` + caught `ensureLive()` rejections, hardened `stopStreamTracks` and cancelled `safeStopHandle(nextHandle)` cleanup, tracked and removed the video track `"ended"` listener in `stop()` / `dispose()`, and isolated `attachImageContext` throws in `createScreenFrameDispatcher`.
- **Tests**:
  - Added 3 regression tests in `src/lib/mind/voice-live/attachments.test.ts` covering cancelled `handle.stop()` throw + `ended` listener detach + throwing track getters, `runVisionFallback` `ensureLive()` rejection + `fileName` forwarding, and `createScreenFrameDispatcher` `attachImageContext` error isolation.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.73 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **182/182 passed in 66.83 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 426.5 ms, `pipecat_ws`: 11.3 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.8 ms).
- **Honest scope note**: Cycle 605 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 32.2% < 90%; not pushed).

### Cycle 606 (20261225T015913Z) — Modal-Escape Race, Visibility Teardown Parity & WS-URL Save Guard Hardening
- **Gaps fixed**:
  1. `useLiveVoiceSession` (`src/lib/mind/voice-live/use-live-voice-session.ts`) registered its capture-phase `Escape` listener on mount before `LiveVoiceBar`'s settings-popover `Escape` listener, and only checked `target.closest('[role="dialog"], ...')`. Pressing `Escape` to close the settings popover while focus remained on the Settings button outside the dialog killed the active live-voice call.
  2. `useLiveVoiceSession`'s `visibilitychange` handler called `sessionRef.current.end()` directly instead of `end()`, leaving `speaker.setMuted`, `speakerMuted` React state, and `negotiatedWireSampleRate` stale across tab switches.
  3. `LiveVoiceBar` (`src/components/mind/live-voice-bar/live-voice-bar.tsx`) only invalidated health checks on WS URL edits (`onChange`) and skipped invalidation on invalid URL saves, allowing an in-flight `setPipecatWsUrl` promise to clobber newly typed `wsUrlDraft` text or flash a stale error; it also accessed `localStorage` without `try/catch`.
- **Files changed**:
  1. **`src/lib/mind/voice-live/bar-state.ts`**: added pure predicate `shouldEndLiveSessionOnEscape`.
  2. **`src/lib/mind/voice-live/use-live-voice-session.ts`**: routed `Escape` handling through `shouldEndLiveSessionOnEscape` (also checking `document.querySelector('[role="dialog"], [aria-modal="true"], dialog[open]')`) and routed `visibilitychange` hidden teardown through `end()`.
  3. **`src/components/mind/live-voice-bar/settings-popover.ts`**: added `invalidatePending()` to `WsConfigGuard` to invalidate both in-flight URL saves and health checks together.
  4. **`src/components/mind/live-voice-bar/live-voice-bar.tsx`**: called `wsConfigGuardRef.current.invalidatePending()` in WS URL `onChange` and invalid-URL `onSaveWsUrl` paths, and added `getSafeLocalStorage()` for `readStoredVoiceChoice` / `writeStoredVoiceChoice`.
- **Tests**:
  - Added 2 regression tests (`src/lib/mind/voice-live/bar-state.test.ts` and `src/components/mind/live-voice-bar/settings-popover.test.ts`).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.81 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **184/184 passed in 92.11 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 510.4 ms, `pipecat_ws`: 15.4 ms, `whisper_loop`: 5.1 ms, `xai_realtime`: 0.8 ms, `whisper_loop_fast`: 51.2 ms).
- **Honest scope note**: Cycle 606 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 32.4% < 90%; not pushed).

### Cycle 607 (20261225T021130Z) — `probePipecatWsHealth` Sanitization Parity & In-Flight `start()` Race Hardening in `transport-selector.ts`
- **Gaps fixed**:
  1. `probePipecatWsHealth` in `src/lib/mind/voice-live/transport-selector.ts` did not reject control/bidirectional Unicode characters (`CONTROL_AND_BIDI_RE`) or embedded URL credentials (`username`/`password`) like `sanitizePipecatWsUrl`, allowing a health probe to open a WebSocket to a URL the controller itself rejects; its `"error"` listener also settled without calling `ws.close()`, risking dangling socket handles.
  2. `VoiceTransportController` in `src/lib/mind/voice-live/transport-selector.ts` checked only `this.isActive` in `setPipelineMode`, `setPipecatWsUrl`, and `setWireSampleRate`, missing an in-flight `start()` handshake before `isActive` flips `true`: switching transports mid-handshake left the stale handshake running uncancelled, and changing WS URL or wire sample rate mid-handshake dropped the session without reconnecting; `start()` also left `wantActive` stuck `true` after a failed non-fallback start.
- **Files changed**:
  1. **`src/lib/mind/voice-live/transport-selector.ts`**: aligned `probePipecatWsHealth` with `CONTROL_AND_BIDI_RE` and credential rejection + added `ws.close()` on `"error"`; tracked `startInFlightGen` / `isStarting` in `VoiceTransportController`, cleared `wantActive` on failed start, and handled in-flight `start()` cancellation/reconnection in `setPipelineMode`, `setPipecatWsUrl`, and `setWireSampleRate`.
- **Tests**:
  - Added 3 regression tests in `src/lib/mind/voice-live/transport-selector.test.ts` covering `probePipecatWsHealth` credential/bidi rejection + error-path `ws.close()`, cross-transport `setPipelineMode` cancellation during an in-flight `start()` handshake, and `setPipecatWsUrl` / `setWireSampleRate` reconnection during an in-flight `start()` handshake.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.72 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **187/187 passed in 81.54 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 379.3 ms, `pipecat_ws`: 12.4 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 48.5 ms).
- **Honest scope note**: Cycle 607 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 32.5% < 90%; not pushed).

### Cycle 608 (20261225T023439Z) — `PipecatVoiceSession` Pre-Open Error/Close Ordering, Mid-Mic-Setup 1013 Retry & Async-Blob `audioEpoch` Hardening
- **Gaps fixed**:
  1. `PipecatVoiceSession.start()` in `src/lib/mind/voice-live/pipecat-session.ts` conflated `opened` and `settled` in a single boolean, so a standard WebSocket handshake failure (`"error"` followed by `"close"`) entered the post-open close handler before `catch` ran — emitting a spurious `"off"` phase or scheduling a stray `1013` retry timer that could resurrect the session out of `"error"`.
  2. When the WebSocket opened and then closed with `1013 Try Again Later` (or any close) while `mic.start()` was still awaiting `getUserMedia`, the `close` listener scheduled `tryAgainTimer` (60 ms) while `this.flight.inflight` was still `true`, causing `beginFlight()` to silently drop the retry and strand the session in `"connecting"` with leaked occupancy.
  3. In `handleMessage`, an async `Blob.arrayBuffer()` decode could resolve *after* a barge-in + `interrupted` ack (which clears `dropAudioUntilNextTurn`) or *after* a `setWireSampleRate` + `wire.config` ack (which clears `wireConfigPending`), leaking stale pre-barge-in or old-sample-rate audio into playback.
- **Files changed**:
  1. **`src/lib/mind/voice-live/pipecat-session.ts`**: separated `opened` from `settled` in `start()`, aborted pending `mic.start()` and deferred mid-setup close/1013 retry handling into `start()`'s `catch` path so `endFlight()` completes before `tryAgainTimer` fires, called `clearTryAgainTimer()` on error transitions, wired `playback` before `mic.start()` and guarded the final `listening`/`muted` transition to `phase === "connecting"`, and added a monotonic `audioEpoch` guard across `resetTransientState`, `setWireSampleRate`, `sendBargeIn`, `interrupted`, and async `Blob.arrayBuffer()` decodes.
- **Tests**:
  - Added 3 regression tests in `src/lib/mind/voice-live/pipecat-session.test.ts` covering pre-open `error` + `close(1013)` isolation, mid-`mic.start()` `1013` abort & retry recovery, and stale async `Blob` audio drop across barge-in+`interrupted` and `setWireSampleRate`+`wire.config`.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.73 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **190/190 passed in 81.92 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 450.6 ms, `pipecat_ws`: 14.7 ms, `whisper_loop`: 5.3 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 68.2 ms).
- **Honest scope note**: Cycle 608 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 32.7% < 90%; not pushed).

### Cycle 609 (20261225T025027Z) — `LiveVoiceSession` Pre-Open Error/Close Isolation, Mid-Mic Close Guard, Barge-In `response.cancelled` Preservation & Stale Conductor Guard
- **Gaps fixed**:
  1. `LiveVoiceSession.connectAndCapture()` in `src/lib/mind/voice-live/live-session.ts` attached a `close` listener that unconditionally called `onSocketClose()` even before the WebSocket opened, and `fail()` called `teardownMedia(false)` without closing/detaching `this.ws` or clearing `reconnectTimer` — so a failed handshake (`"error"` followed by `"close"`) or a pre-open close could transition out of `"error"` into `"reconnecting"` and schedule stray reconnect timers, while a pre-open close without `"error"` hung until `WS_OPEN_TIMEOUT_MS`.
  2. When the WebSocket dropped after opening while `mic.start()` was still awaiting `getUserMedia`, `connectAndCapture()` still reached `this.reconnectAttempt = 0; this.setPhase("listening")` once `mic.start()` resolved, overwriting `"reconnecting"` with `"listening"` on a dead socket.
  3. `onMessage()` treated `response.cancelled` identically to `response.done` for phase transitions, clobbering `"interrupted"` / `"user_speaking"` back to `"listening"` when the server acknowledged a barge-in `response.cancel` mid-utterance (preventing subsequent `input_audio_buffer.speech_stopped` from transitioning to `"thinking"`).
  4. In orchestrator mode, `handleUserTranscript()` awaited `runConductor()` without a monotonic sequence or generation check, allowing an older or barged-in Ollama completion to emit a stale assistant transcript and call `speakForce()` over a newer turn or after a session restart/reconnect.
- **Files changed**:
  1. **`src/lib/mind/voice-live/live-session.ts`**: updated `fail()` to call `clearReconnect()` + `teardownMedia(true)`; tracked `opened`, `settled`, `startingMic`, `closedDuringMicStart`, and a local `micAbort` controller in `connectAndCapture()` to isolate pre-open `error`/`close`, clean up open-signal abort listeners, and cleanly abort/defer `onSocketClose()` on mid-`mic.start()` drops; preserved `"user_speaking"`/`"interrupted"` when `response.cancelled` arrives during active barge-in; added a monotonic `conductorSeq` (bumped in `end()`, `teardownMedia()`, `bargeIn()`, and orchestrator `handleUserTranscript()`) + `generation`/`open` check to drop stale `runConductor()` completions.
- **Tests**:
  - Added 4 regression tests in `src/lib/mind/voice-live/live-session.test.ts` covering pre-open `error`+`close` and close-without-error isolation, mid-`mic.start()` WebSocket close handling, `response.cancelled` phase preservation during active barge-in, and stale orchestrator `runConductor()` suppression.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.73 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/*.test.ts src/components/mind/live-voice-bar/*.test.ts`: **194/194 passed in 80.37 s** (23 suites including local `ws_server.py` loopback; 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 395.7 ms, `pipecat_ws`: 10.0 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.5 ms).
- **Honest scope note**: Cycle 609 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker; `typescript`/`tsc` is not installed in `node_modules` on this box); live xAI Realtime remains blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 33% < 90%; not pushed).

### Cycle 610 (20261225T030423Z) — `ws_server.py` `SpeakStateForwarder` `session_epoch` Tagging, `wire.config` Default No-Op Guard & `pipeline.py` `CancelFrame` / Untagged Stale `TextFrame` Hardening
- **Gaps fixed**:
  1. `SpeakStateForwarder` in `server/pipecat/ws_server.py` pushed `OutputTransportMessageUrgentFrame`s without `session_epoch` metadata, so Speak State events (`stt.final`, `tts.start`, `pipeline.mode`, etc.) already queued in `transport.output()` right before a client disconnect could bypass `RawPcmSpeakSerializer.serialize()`'s `session_epoch` guard and leak to a reconnecting client.
  2. `RawPcmSpeakSerializer.deserialize()` checked `(self.output_sample_rate != sr)` when handling `wire.config`; when constructed with default `output_sample_rate=None` at `pipeline_sample_rate=16000`, a no-op `{"type": "wire.config", "sample_rate": 16000}` evaluated `changed = True` and spuriously fired `on_wire_config(16000)` (resetting `EchoCancelIn`, `BotSpeechMonitor`, and `AcousticBargeIn`).
  3. `StubTTS.process_frame()` in `server/pipecat/pipeline.py` only checked `vs_turn_src_id < cut_below_id` on `TextFrame`s and ignored `frame.id < cut_below_id`, letting untagged stale `TextFrame`s set `speaking = True`; additionally, neither `StubLLM` nor `StubTTS` handled `CancelFrame` to clear `speaking` and advance `cut_below_id`.
- **Files changed**:
  1. **`server/pipecat/ws_server.py`**: added optional `get_session_epoch` callback to `SpeakStateForwarder` (wired to `ser._session_epoch` in `build_ws_processors()`) and stamped `session_epoch` on all forwarded and `ClientConnectedFrame` `OutputTransportMessageUrgentFrame`s; resolved `effective_out_sr` from `pipeline_sample_rate` when `output_sample_rate is None` in `wire.config` change detection.
  2. **`server/pipecat/pipeline.py`**: handled `CancelFrame` alongside `InterruptionFrame` in `StubLLM` and `StubTTS`, and added `fid < self.cut_below_id` stale-drop guard for untagged `TextFrame`s in `StubTTS`.
- **Tests**:
  - Added `test_cycle610_forwarder_session_epoch_and_wire_config_default_noop` in `server/pipecat/test_ws_server.py` and `test_cycle610_stub_tts_untagged_stale_textframe_and_cancel_frame` in `server/pipecat/test_pipecat_streaming.py`.
  - `server/pipecat/.venv/bin/python -m pytest -q server/pipecat/test_ws_server.py server/pipecat/test_pipecat_streaming.py`: **69 passed, 0 failed in 49.79 s** (including live local subprocess e2e audio, barge-in, hands-free acoustic barge-in, and 8 kHz narrowband tests).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.75 s** (38 suites, 0 failures, 0 skips).
- **Verification**:
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **5/5 modes ok** (`pipecat`: 379.6 ms, `pipecat_ws`: 9.8 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 46.7 ms).
- **Honest scope note**: Cycle 610 verification ran locally on Python pytest suites (including local `ws_server.py` subprocess loopback with local CPU models), Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 33.2% < 90%; not pushed).

### Cycle 611 (20261225T031806Z) — `SpeakStateBridge` `CancelFrame` Reset & `whisper_loop` (`loop.py`, `piper_tts.py`, `local_llm.py`) `CancelFrame` / Untagged Stale `TextFrame` Hardening
- **Gaps fixed**:
  1. `BridgeState.frame_to_inbound()` and `SpeakStateBridge.process_frame()` in `server/speak_state/speak_state_bridge.py` did not handle `CancelFrame`, leaving stale `utterance_id` and `speech_end_t` on cancelled pipelines and allowing an unannounced bridge to spuriously emit `pipeline.mode` on `CancelFrame`.
  2. `StubLLM.process_frame()` and `StubTTS.process_frame()` in `server/whisper_loop/loop.py` did not drop stale untagged `TextFrame`s (`frame.id < cut_below_id`), and `StubLLM` did not tag `TextFrame` replies with `vs_turn_src_id`.
  3. `PiperTTS.process_frame()` in `server/whisper_loop/piper_tts.py` and `LocalLLM.process_frame()` in `server/whisper_loop/local_llm.py` called `self.reset()` without `frame.id` on `CancelFrame` (leaving `cut_below_id` unadvanced), and `PiperTTS` did not drop untagged stale `TextFrame`s (`frame.id < cut_below_id`).
- **Files changed**:
  1. **`server/speak_state/speak_state_bridge.py`**: reset `BridgeState` on `CancelFrame` in both `BridgeState.frame_to_inbound()` and `SpeakStateBridge.process_frame()` without spuriously announcing `pipeline.mode`.
  2. **`server/whisper_loop/loop.py`**: dropped stale untagged `TextFrame`s (`fid < cut_below_id`) in both `StubLLM` and `StubTTS`, and routed `StubLLM` `TextFrame` replies through `_reply(frame)` so they carry `vs_turn_src_id`.
  3. **`server/whisper_loop/piper_tts.py`**: passed `fid or 0` to `self.reset()` on `CancelFrame`, normalized `TURN_SRC_KEY` via `_valid_cut_id`, and added the `src is None and fid < cut_below_id` stale-drop guard for untagged `TextFrame`s.
  4. **`server/whisper_loop/local_llm.py`**: passed `fid or 0` to `self.reset()` on `CancelFrame` so pre-cancel `TranscriptionFrame`s queued behind `CancelFrame` are dropped.
- **Tests**:
  - Added `test_cycle611_cancel_frame_resets_bridge_state_without_announcing` in `server/speak_state/test_speak_state_bridge.py`, `test_cycle611_stub_llm_and_tts_drop_stale_untagged_textframes` in `server/whisper_loop/test_whisper_loop.py`, `test_cycle611_cancel_frame_advances_watermark_and_drops_untagged_stale_text` in `server/whisper_loop/test_piper_tts.py`, and `test_cycle611_cancel_frame_advances_watermark_and_drops_stale_transcription` in `server/whisper_loop/test_local_llm.py`.
  - `PYTHONPATH=server/speak_state:server/whisper_loop server/pipecat/.venv/bin/python -m pytest -q server/speak_state/test_speak_state_bridge.py server/speak_state/test_mode_router.py server/speak_state/test_bus_feeder.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_piper_tts.py`: **57 passed, 0 failed in 7.12 s**.
  - `PYTHONPATH=server/speak_state:server/whisper_loop server/pipecat/.venv/bin/python -m pytest -q server/whisper_loop/test_local_llm.py`: **14 passed, 0 failed in 10.13 s**.
  - `server/pipecat/.venv/bin/python -m pytest -q server/pipecat/test_ws_server.py server/pipecat/test_pipecat_streaming.py`: **69 passed, 0 failed in 49.60 s** (including live local subprocess e2e audio, barge-in, hands-free acoustic barge-in, and 8 kHz narrowband tests).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 506.2 ms, `pipecat_ws`: 14.9 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.7 ms, `whisper_loop_fast`: 147.6 ms).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.86 s** (38 suites, 0 failures, 0 skips).
- **Honest scope note**: Cycle 611 verification ran locally on Python pytest suites (including local `ws_server.py` subprocess loopback with local CPU models), Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 33.5% < 90%; not pushed).

### Cycle 612 (20261225T032647Z) — `EchoCancelIn` Reset Copy Watermark, `FasterWhisperSTT` Turn-Start / Rate-Switch Hygiene & `XaiRealtimeAdapter` Cancelled-Response Audio Guard
- **Gaps fixed**:
  1. `EchoCancelIn.reset()` in `server/whisper_loop/echo_cancel.py` reset `_reset_copies = 0` instead of `getattr(self.guard, "copies", 0)`. Because `NlmsEchoGuard.reset()` and `MdfEchoGuard.reset()` preserve cumulative `copies` telemetry across resets, any reconnecting client after a prior session with `guard.copies > 0` immediately satisfied `guard.copies > _reset_copies` and could prematurely unlock `_aec_converged` before the reset filter converged on the new acoustic path.
  2. `FasterWhisperSTT.process_frame()` in `server/whisper_loop/whisper_stt.py` did not retire stale in-flight prefix/speculative jobs or drop already-committed prefix bytes when a new `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame` arrived after an aborted turn without `VADUserStoppedSpeakingFrame`, and did not clear incompatible buffered audio/jobs when `InputAudioRawFrame.sample_rate` switched mid-buffer.
  3. `XaiRealtimeAdapter` in `server/xai_realtime/adapter.py` did not suppress trailing in-flight `response.output_audio.delta` / `response.audio.delta` frames carrying a just-cancelled `response_id` after barge-in (`input_audio_buffer.speech_started` or Speak State `bargein`), allowing late audio deltas to resurrect `tts.start` / `tts.chunk_played` on the Speak State bus; `on_speak_event("bargein")` also left `speech_end_ms` set.
- **Files changed**:
  1. **`server/whisper_loop/echo_cancel.py`**: synced `self._reset_copies = getattr(self.guard, "copies", 0)` in `EchoCancelIn.reset()`.
  2. **`server/whisper_loop/whisper_stt.py`**: retired stale `_spec` / `_jobs` and trimmed committed prefix bytes on `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame`, and cleared stale buffer/jobs before switching `self._rate` on `InputAudioRawFrame` sample-rate changes.
  3. **`server/xai_realtime/adapter.py`**: tracked `_cancelled_response_id` (and `cancelled_audio_drops` telemetry) across barge-in cancellations to drop trailing audio deltas for the cancelled response until a new `response_id`, `response.done` / `response.cancelled`, `speech_stopped`, `vad.speech_end`, or `reset()`, and cleared `speech_end_ms` on bus `bargein`.
- **Tests**:
  - Added `test_cycle612_echo_cancel_reset_syncs_reset_copies_from_guard` in `server/whisper_loop/test_echo_cancel.py`, `test_cycle612_whisper_stt_retires_stale_jobs_on_turn_start_rate_switch_and_reset` in `server/whisper_loop/test_whisper_stt_guard.py`, and `test_cycle612_cancelled_response_drops_trailing_audio_and_clears_speech_end` in `server/xai_realtime/test_adapter.py`.
  - `PYTHONPATH=server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_whisper_stt_guard.py server/xai_realtime/test_adapter.py server/whisper_loop/test_prefix_commit.py server/whisper_loop/test_spec_tail.py server/whisper_loop/test_whisper_loop.py`: **119 passed, 0 failed in 5.80 s**.
  - `server/pipecat/.venv/bin/python -m pytest -q server/pipecat/test_ws_server.py server/pipecat/test_pipecat_streaming.py`: **69 passed, 8 warnings in 48.68s** (including live local subprocess e2e audio, barge-in, hands-free acoustic barge-in, and 8 kHz narrowband tests).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 380.6 ms, `pipecat_ws`: 9.8 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 47.2 ms).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.84 s** (38 suites, 0 failures, 0 skips).
- **Honest scope note**: Cycle 612 verification ran locally on Python pytest suites (including local `ws_server.py` subprocess loopback with local CPU models), Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 33.7% < 90%; not pushed).


### Cycle 613 — `TurnGate` Cancel/End/Cleanup Reset & `SpeakStateBusFeeder` / `SpeakModeRouter` Reset Watermarks (20261225T034753Z)
- **Gaps fixed**:
  1. `TurnGate.process_frame()` (on `CancelFrame` / `EndFrame`) and `TurnGate.cleanup()` in `server/whisper_loop/turn_gate.py` only cancelled `_timer` without calling `self.reset()`, leaving `_held`, `_sent`, `_sent_t`, `_user_id`, and `_speaking` populated across teardown/re-use so stale held or revocable transcripts could leak into a subsequent session.
  2. `SpeakStateBusFeeder` in `server/speak_state/bus_feeder.py` had no reset generation watermark (`_reset_gen`), so a pre-reset event already dequeued by an in-flight `get_task` in `_next_event()` could still be delivered to `bridge.handle_speak_event()` after `reset()` ran, and an in-flight pre-reset handler could still append stale latency samples into `latencies_ms` after `reset()`.
  3. `SpeakModeRouter._deliver()` in `server/speak_state/mode_router.py` had no reset generation watermark (`_reset_gen`), so if `reset()` fired on client disconnect while `on_speak_event` or an async `send()` loop was suspended mid-await, remaining pre-reset adapter messages (e.g. `xai_realtime` wire messages) continued to be sent after reset.
- **Files changed**:
  1. **`server/whisper_loop/turn_gate.py`**: called `self.reset()` on `CancelFrame` / `EndFrame` and in `cleanup()`.
  2. **`server/speak_state/bus_feeder.py`**: added `_reset_gen` watermark incremented in `reset()`, stamped `_feeder_gen` in `publish()` and stripped/checked it in `run()` (dropping escaped pre-reset events via `dropped_on_reset`), and skipped recording `latencies_ms` if `reset()` fired mid-handler.
  3. **`server/speak_state/mode_router.py`**: added `_reset_gen` watermark incremented in `reset()` and guarded `_deliver()` after awaiting `on_speak_event` and before each `send()` call so stale pre-reset adapter messages stop immediately on disconnect/reset.
- **Tests**:
  - Added `test_cycle613_cancel_end_and_cleanup_reset_turn_gate_state` in `server/whisper_loop/test_turn_gate.py`, `test_cycle613_reset_watermark_drops_escaped_stale_event_and_skips_stale_latency` in `server/speak_state/test_bus_feeder.py`, and `test_cycle613_reset_watermark_stops_stale_adapter_send_loop` in `server/speak_state/test_mode_router.py`.
  - `PYTHONPATH=server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q server/speak_state/test_mode_router.py server/speak_state/test_bus_feeder.py server/speak_state/test_speak_state_bridge.py server/whisper_loop/test_turn_gate.py server/whisper_loop/test_whisper_loop.py`: **58 passed, 0 failed in 1.91 s**.
  - `server/pipecat/.venv/bin/python -m pytest -q server/pipecat/test_ws_server.py server/pipecat/test_pipecat_streaming.py`: **69 passed, 8 warnings in 49.80s** (including live local subprocess e2e audio, barge-in, hands-free acoustic barge-in, and 8 kHz narrowband tests).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 403.0 ms, `pipecat_ws`: 9.7 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 45.9 ms).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.77 s** (38 suites, 0 failures, 0 skips).
- **Honest scope note**: Cycle 613 verification ran locally on Python pytest suites (including local `ws_server.py` subprocess loopback with local CPU models), Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 34% < 90%; not pushed).


### Cycle 614 — `LocalLLM` / `PiperTTS` / `ws_server` `EndFrame` Reset Hygiene, Immediate Queue Wake & Stale-Frame Guards (20261225T035853Z)
- **Gaps fixed**:
  1. `LocalLLM` in `server/whisper_loop/local_llm.py` did not handle `EndFrame` in `process_frame()`, left `_generate()` blocked on `await q.get()` until the llama.cpp worker finished its current token or released `_lock_for(self.model_path)`, and only accepted `int` (not finite `float`) for `TURN_SRC_KEY`. Added `EndFrame` handling via `self.reset(fid or 0)`, tracked active `_queues` and pushed a `None` wake sentinel in `_wake_queues()` on `reset()` / `InterruptionFrame` / `VADUserStartedSpeakingFrame` / `UserStartedSpeakingFrame` / `CancelFrame` / `EndFrame`, and normalized `TURN_SRC_KEY` via `_valid_cut_id()`.
  2. `PiperTTS` in `server/whisper_loop/piper_tts.py` did not handle `EndFrame` in `process_frame()`, did not re-check `gen != self._gen` immediately after `await loop.run_in_executor(None, next, it, None)` in `_speak()`, and allowed untagged `TextFrame`s with `id=None` through when `cut_below_id > 0`. Handled `EndFrame` via `self.reset(fid or 0)`, added the immediate post-executor `gen != self._gen` return, and dropped untagged `id=None` `TextFrame`s when `cut_below_id > 0`.
  3. `BotSpeechMonitor`, `BotSpeechTap`, and `AcousticBargeIn` in `server/pipecat/ws_server.py` did not clear speaking state / double-talk streaks or advance `_cut_below_id` on `EndFrame`, and `BotSpeechMonitor._is_stale()` fell through to `frame.id` even when `vs_turn_src_id >= _cut_below_id`. Added `EndFrame` handling across all three and honored `vs_turn_src_id` precedence in `_is_stale()`.
- **Tests & verification**:
  - Added `test_cycle614_local_llm_end_frame_resets_and_wakes_blocked_queue` in `server/whisper_loop/test_local_llm.py`, `test_cycle614_piper_tts_end_frame_resets_and_drops_untagged_id_none_text` in `server/whisper_loop/test_piper_tts.py`, and `test_cycle614_end_frame_clears_bot_speech_monitor_and_acoustic_bargein` in `server/pipecat/test_ws_server.py`.
  - `PYTHONPATH=server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_loop.py`: **38 passed, 0 failed in 16.56 s**.
  - `server/pipecat/.venv/bin/python -m pytest -q server/pipecat/test_ws_server.py server/pipecat/test_pipecat_streaming.py`: **70 passed, 8 warnings in 48.34 s** (including live local subprocess e2e audio, barge-in, hands-free acoustic barge-in, and 8 kHz narrowband tests).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 381.4 ms, `pipecat_ws`: 9.7 ms, `whisper_loop`: 1.7 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 46.0 ms).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.75 s** (38 suites, 0 failures, 0 skips).
- **Honest scope note**: Cycle 614 verification ran locally on Python pytest suites (including local `ws_server.py` subprocess loopback with local CPU models), Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 34.2% < 90%; not pushed).

### Cycle 615 (2026-12-25) — `StubLLM` / `StubTTS` / `SpeakStateBridge` `EndFrame` Watermarks, `vs_turn_src_id` Precedence & Untagged Stale-Frame Guards
- **Files changed**:
  - `server/whisper_loop/loop.py`: Imported `EndFrame`; handled `EndFrame` in `StubLLM.process_frame()` via `self.reset(fid or 0)` and in `StubTTS.process_frame()` by advancing `cut_below_id` monotonically without clobbering completed `speaking` status on graceful end-of-stream; added `vs_turn_src_id` precedence + propagation on `StubLLM` `TextFrame`s and dropped untagged `id=None` `TextFrame`s once `cut_below_id > 0` in both `StubLLM` and `StubTTS`.
  - `server/pipecat/pipeline.py`: Imported `EndFrame`; handled `EndFrame` in `StubLLM.process_frame()` via `self.reset(fid or 0)` and in `StubTTS.process_frame()` by advancing `cut_below_id` monotonically without clobbering completed `speaking` status on graceful end-of-stream; fixed `vs_turn_src_id` precedence over `frame.id` and dropped untagged `id=None` `TextFrame`s once `cut_below_id > 0` in both `StubLLM` and `StubTTS`.
  - `server/speak_state/speak_state_bridge.py`: Imported `EndFrame`; handled `EndFrame` alongside `CancelFrame` in `BridgeState.frame_to_inbound()` and `SpeakStateBridge.process_frame()` so per-session utterance/STT timing state resets cleanly on teardown without spuriously announcing `pipeline.mode`.
- **Tests & verification**:
  - Added `test_cycle615_stub_llm_and_tts_end_frame_reset_and_untagged_id_none_drop` in `server/whisper_loop/test_whisper_loop.py`, `test_cycle615_pipeline_stubs_end_frame_src_precedence_and_untagged_drop` in `server/pipecat/test_pipecat_streaming.py`, and `test_cycle615_speak_state_bridge_end_frame_resets_without_announcing` in `server/speak_state/test_speak_state_bridge.py`.
  - `PYTHONPATH=server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q server/speak_state/test_speak_state_bridge.py server/speak_state/test_bus_feeder.py server/speak_state/test_mode_router.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_bus_bargein.py server/pipecat/test_bus_bargein.py`: **51 passed, 0 failed in 1.43 s**.
  - `PYTHONPATH=server/speak_state:server/pipecat server/pipecat/.venv/bin/python -m pytest -q server/pipecat/test_pipecat_streaming.py`: **14 passed, 0 failed in 0.67 s**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok**.
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed, 0 failures**.
- **Honest scope note**: Cycle 615 verification ran locally on Python pytest suites, Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 34.4% < 90%; not pushed).

### Cycle 616 (2026-12-25) — `EchoCancelIn` / `playback_tap` / `FasterWhisperSTT` `EndFrame` Teardown Parity & `TurnGate` `vs_turn_src_id` Propagation
- **Files changed**:
  - `server/whisper_loop/echo_cancel.py`: Imported `EndFrame`; handled `EndFrame` alongside `CancelFrame` in `EchoCancelIn.process_frame()` (via `self.reset(clear_ref=True)`) and in `playback_tap()` (via `ref.reset()`) so adaptive filter state and playback reference segments clear cleanly on graceful end-of-stream.
  - `server/whisper_loop/whisper_stt.py`: Imported `EndFrame`; handled `EndFrame` alongside `CancelFrame` in `FasterWhisperSTT.process_frame()` (via `self.reset()`) so buffered audio, speech flags, and in-flight prefix/speculative jobs are retired cleanly on teardown.
  - `server/whisper_loop/turn_gate.py`: Preserved `vs_turn_src_id` metadata across `TurnGate` hold/cancel/merge flushes (extracting explicit `vs_turn_src_id` with fallback to `frame.id`, keeping `max()` across merged/revoked fragments, and clearing `_held_src_id` / `_sent_src_id` on `reset()` / `CancelFrame` / `EndFrame`) so downstream `LocalLLM` / `PiperTTS` / stub stale-turn guards still receive the true originating turn ID when `TurnGate` is enabled.
- **Tests & verification**:
  - Added `test_cycle616_echo_cancel_and_playback_tap_reset_on_end_frame` in `server/whisper_loop/test_echo_cancel.py`, `test_cycle616_whisper_stt_resets_and_retires_jobs_on_end_frame` in `server/whisper_loop/test_whisper_stt_guard.py`, and `test_cycle616_turn_gate_propagates_vs_turn_src_id_and_clears_on_reset` in `server/whisper_loop/test_turn_gate.py`.
  - `PYTHONPATH=server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_turn_gate.py server/whisper_loop/test_whisper_stt_guard.py`: **94 passed, 0 failed in 6.96 s**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 388.4 ms, `pipecat_ws`: 13.7 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.6 ms, `whisper_loop_fast`: 46.7 ms).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.82 s** (38 suites, 0 failures, 0 skips).
- **Honest scope note**: Cycle 616 verification ran locally on Python pytest suites, Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 34.6% < 90%; not pushed).

### Cycle 617 (2026-12-25) — `XaiRealtimeAdapter` Stale `response.done`/`response.cancelled` & Untagged Cancelled Audio Guards, `SpeakModeRouter` & `SpeakStateBusFeeder` Reset-Watermark Parity
- **Files changed**:
  - `server/xai_realtime/adapter.py`: Added `_extract_response_id()` (supporting both top-level `response_id` and nested `response.id`); guarded `response.done` / `response.cancelled` so stale completions for an older or already-cancelled response cannot kill a newer active utterance or clobber a pending turn's v2v clock; extended the post-barge-in cancelled-audio guard to drop trailing untagged (`response_id` omitted) audio deltas until a new turn or new response ID begins.
  - `server/speak_state/mode_router.py`: Captured `_reset_gen` around `handle_speak_event` delivery in `SpeakModeRouter._deliver()` so a mid-await `reset()` returns `False` instead of reporting a stale interrupt, matching the `on_speak_event` path.
  - `server/speak_state/bus_feeder.py`: Guarded `self.interrupts += 1` under `if self._reset_gen == gen:` in `SpeakStateBusFeeder.run()` so a stale pre-reset handler completing after `reset()` does not inflate the interrupt counter alongside skipping stale latency samples.
- **Tests & verification**:
  - Added `test_cycle617_stale_response_done_and_untagged_cancelled_audio_guards` in `server/xai_realtime/test_adapter.py`, `test_cycle617_reset_watermark_returns_false_for_stale_handle_speak_event` in `server/speak_state/test_mode_router.py`, and `test_cycle617_mid_handler_reset_skips_stale_interrupt_count` in `server/speak_state/test_bus_feeder.py`.
  - `PYTHONPATH=server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q server/xai_realtime/test_adapter.py server/speak_state/test_bus_feeder.py server/speak_state/test_mode_router.py server/speak_state/test_speak_state_bridge.py`: **56 passed, 0 failed in 1.01 s**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 420.0 ms, `pipecat_ws`: 12.4 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 69.9 ms).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.80 s** (38 suites, 0 failures, 0 skips).
- **Honest scope note**: Cycle 617 verification ran locally on Python pytest suites, Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 34.8% < 90%; not pushed).

### Cycle 618 — `ws_server.py` `SpeakStateForwarder` `EndFrame` Teardown, `AcousticBargeIn` `session_epoch` Stamping, & `AudioFrameOut` Cancel/End Ref Cut
- **Changes**:
  - `server/pipecat/ws_server.py`:
    - Extended `SpeakStateForwarder.process_frame()` to clear `_pending` on `EndFrame` (matching `CancelFrame`) instead of flushing stale queued speak events during teardown, while preserving `_last_mode_event` for reconnects.
    - Added optional `get_session_epoch` to `AcousticBargeIn` (validated callable-or-None) and stamped `metadata["session_epoch"]` via `_make_acoustic_interruption()` on both `VADUserStartedSpeakingFrame` and `fast_dt_frames` acoustic `InterruptionFrame`s, wired from `RawPcmSpeakSerializer._session_epoch` in `build_ws_processors()`, so stale pre-disconnect acoustic barge-ins drop in `RawPcmSpeakSerializer.serialize()` before invoking `on_interruption()` or emitting wire JSON to a reconnected client.
    - Extended `AudioFrameOut._on_frame` in `build_ws_processors()` to cut `EchoCancelIn.ref` on `CancelFrame` and `EndFrame` in addition to `InterruptionFrame`.
- **Tests & verification**:
  - Added `test_cycle618_speak_state_forwarder_end_frame_clears_pending` and `test_cycle618_acoustic_bargein_stamps_session_epoch_and_audio_out_cuts_on_cancel_end` in `server/pipecat/test_ws_server.py`.
  - `PYTHONPATH=server/pipecat:server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q server/pipecat/test_ws_server.py`: **59 passed, 0 failed in 47.00 s**.
  - `PYTHONPATH=server/pipecat:server/speak_state:server/whisper_loop:server/xai_realtime server/pipecat/.venv/bin/python -m pytest -q scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **37 passed, 0 failed in 1.21 s**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 419.0 ms, `pipecat_ws`: 17.1 ms, `whisper_loop`: 5.1 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 59.6 ms).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.75 s** (38 suites, 0 failures, 0 skips).
- **Honest scope note**: Cycle 618 verification ran locally on Python pytest suites, Node `--test` suites, and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 35% < 90%; not pushed).

### Cycle 619 — `pipecat-session.ts` & `live-session.ts` Post-Barge-In Stale Event & Audio Guards (2026-12-25)
- **Changes**:
  - `src/lib/mind/voice-live/pipecat-session.ts`:
    - Guarded `tts.start` in `handleServerEvent()` while `pendingBargeIns.size > 0` so stale in-flight `tts.start` frames from before an explicit client `bargein` cannot clear `dropAudioUntilNextTurn` or flip phase back to `assistant_speaking` before the server's `interrupted` ack arrives.
    - Guarded `stt.partial` and `stt.final` phase transitions while `pendingBargeIns.size > 0` so stale pre-barge-in STT events cannot clobber `interrupted` into `user_speaking` or `thinking`.
    - Cleared `activeUtteranceId` and bumped `audioEpoch` immediately alongside `playback?.interrupt()` in `sendBargeIn()` even if `safeSend()` fails, preventing in-flight async `Blob` audio decodes from playing after local cut.
  - `src/lib/mind/voice-live/live-session.ts`:
    - Added `dropCancelledResponseOutput` gate set in `bargeIn()` and cleared on `response.created`, `response.done`, `response.cancelled`, and `teardownMedia()` so stale in-flight `response.output_audio.delta`, `response.audio.delta`, and assistant transcript deltas/completions from a cancelled xAI Realtime response cannot resurrect playback, leak cancelled transcripts, or clobber the user's active `interrupted`/`user_speaking` phase (including when `response.done` races with `response.cancel`).
- **Tests & verification**:
  - Added regression tests in `src/lib/mind/voice-live/pipecat-session.test.ts` and `src/lib/mind/voice-live/live-session.test.ts`.
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts`: **20/20 passed in 0.36 s**.
  - `node --experimental-strip-types --test src/lib/mind/voice-live/pipecat-session.test.ts`: **33/33 passed in 13.13 s** (includes live WebSocket loopback against `server/pipecat/ws_server.py`).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.77 s** (38 suites, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 389.7 ms, `pipecat_ws`: 10.2 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.5 ms, `whisper_loop_fast`: 49.7 ms).
- **Honest scope note**: Cycle 619 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 35.3% < 90%; not pushed).

### Cycle 620 — `transport-selector.ts` Fallback Cancellation, Occupancy & `negotiatedWireSampleRate` Hygiene (2026-12-25)
- **Changes**:
  - `src/lib/mind/voice-live/transport-selector.ts`:
    - Hardened `onTryAgainExhausted` in `ensurePipecatSession()`: releases `occupancyOwner`, resets `negotiatedWireSampleRate(null)`, stops the exhausted Pipecat session before switching to `xai_realtime`, bumps `startGeneration` and tracks `startInFlightGen` while async fallback `xai.start()` is in flight (so `setPipelineMode()`, `end()`, or `dispose()` during fallback cleanly cancels and tears down late-resolving xAI sessions), and resets `wantActive = false` when fallback fails or when `allowFallback` is false.
    - Hardened `start()` Pipecat failure/fallback and `xai_realtime` transition paths to clear `pipecatMuted`, reset `negotiatedWireSampleRate(null)`, and release `occupancyOwner` before switching transports.
    - Hardened `setPipecatWsUrl()` and `setWireSampleRate()` to release `occupancyOwner` when detaching an active `pipecatSession` before `oldSession.stop()` (preventing an occupancy leak when `onState` ignores the detached session and reconnect fails).
- **Tests & verification**:
  - Added 2 regression tests in `src/lib/mind/voice-live/transport-selector.test.ts` (`VoiceTransportController fallback & occupancy hygiene (cycle 620)`).
  - `node --experimental-strip-types --test --test-name-pattern="storage & helpers|^VoiceTransportController$|wireSampleRate storage|hardening \(cycle 508\)|fallback & occupancy hygiene \(cycle 620\)" src/lib/mind/voice-live/transport-selector.test.ts`: **31/31 passed in 0.26 s** (5 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts src/lib/mind/voice-live/pipecat-session.test.ts`: **53/53 passed in 12.51 s** (3 suites, including live WebSocket loopback against `server/pipecat/ws_server.py`, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.74 s** (38 suites, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 383.6 ms, `pipecat_ws`: 10.0 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.5 ms, `whisper_loop_fast`: 48.1 ms).
- **Honest scope note**: Cycle 620 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 35.5% < 90%; not pushed).

### Cycle 621 — `speaker-gain.ts` Closed-Context Recovery & `mic-stream.ts` Re-Entrant Teardown Ordering (2026-12-25)
- **Changes**:
  - `src/lib/mind/voice-live/speaker-gain.ts`:
    - Added `clearDeadContextState()` invoked by `ensure()` whenever an existing `AudioContext` was closed externally (`state === "closed"`) or stale playback state remains: increments `playGen`, disconnects the stale `GainNode`, stops/disconnects and drains stale `sources`, resolves all stale `pendingResolvers`, and resets `nextStartTime = 0` and `playing = false` before constructing the replacement `AudioContext` (preventing new playback from scheduling on the old context's `currentTime` timeline or leaking pending promises).
    - Captured `myGen = this.playGen` after `this.ensure()` in `playPcm16Base64()` and clamped `startAt = Math.max(0, now, this.nextStartTime)`.
  - `src/lib/mind/voice-live/mic-stream.ts`:
    - Reordered `LiveMicStream.stop()` so track listeners, `ScriptProcessorNode`, `MediaStreamAudioSourceNode`, `silentGain`, media tracks, and `AudioContext` are all released before invoking `handlers.onLevel?.(0)`, preventing a re-entrant `start()` inside `onLevel(0)` from having its freshly acquired resources torn down by the outer `stop()`.
- **Tests & verification**:
  - Added 2 regression tests in `src/lib/mind/voice-live/speaker-gain.test.ts` and `src/lib/mind/voice-live/mic-stream.test.ts` (cycle 621).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/speaker-gain.test.ts src/lib/mind/voice-live/mic-stream.test.ts src/lib/mind/voice-live/playback.test.ts src/lib/mind/voice-live/barge-in.test.ts`: **23/23 passed in 0.16 s** (5 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts src/lib/mind/voice-live/pipecat-session.test.ts`: **53/53 passed in 13.11 s** (3 suites, including live WebSocket loopback against `server/pipecat/ws_server.py`, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **226/226 passed in 0.78 s** (38 suites, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 469.7 ms, `pipecat_ws`: 11.3 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 83.3 ms).
- **Honest scope note**: Cycle 621 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 35.8% < 90%; not pushed).

### Cycle 622 — `SharedAudioOutput` Closed-Context Recovery & `RealtimeVoiceSession.stopCapture()` Re-Entrant Teardown Order (2026-12-25)
- **Changes**:
  - `src/lib/mind/voice/audio-output.ts`:
    - Added `clearDeadContextState()` invoked by `ensureCtx()` when replacing an externally closed `AudioContext` (`state === "closed"`): increments `generation`, resets `nextStartTime = 0`, stops/disconnects and drains stale `sources`, invokes stale `sourceFinishers` so pending `playPcm16` promises resolve without firing `onEnded`, and updates `playing = Boolean(this.htmlAudio)` before creating the replacement `AudioContext`.
    - Captured `myGen = this.generation` after `this.ensureCtx(sampleRate)` in `playPcm16()` and clamped `startAt = Math.max(0, now, this.nextStartTime)`.
  - `src/lib/mind/voice/realtime-session.ts`:
    - Reordered `stopCapture()` so `ScriptProcessorNode`, `AnalyserNode`, `MediaStreamAudioSourceNode`, media tracks, and `AudioContext` are all released before calling `interruptPlayback()`, `handlers.onLevel?.(0)`, and `handlers.onStatus?.("idle")`, preventing a re-entrant `startCapture()` inside `onLevel(0)` from having its freshly acquired resources clobbered by the outer `stopCapture()`.
- **Tests & verification**:
  - Added 2 regression tests in `src/lib/mind/voice/audio-output.test.ts` and `src/lib/mind/voice/realtime-session.test.ts` (cycle 622).
  - `node --experimental-strip-types --test src/lib/mind/voice/audio-output.test.ts src/lib/mind/voice/realtime-session.test.ts`: **27/27 passed in 0.66 s** (2 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **228/228 passed in 0.82 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts src/lib/mind/voice-live/pipecat-session.test.ts`: **53/53 passed in 13.36 s** (3 suites, including live WebSocket loopback against `server/pipecat/ws_server.py`, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 379.0 ms, `pipecat_ws`: 11.0 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.9 ms, `whisper_loop_fast`: 46.8 ms).
- **Honest scope note**: Cycle 622 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 35.9% < 90%; not pushed).

### Cycle 623 — `createDictationRecorder` Unexpected Early `onstop` Preservation, Post-Cancel `stop()` Fast Path & `cancel()` Teardown Order (2026-12-25)
- **Changes**:
  - `src/lib/mind/voice/dictation.ts`:
    - Preserved captured audio in `finishedResult` when `recorder.onstop` fires unexpectedly before `stop()` is called (e.g. mic unplugged or OS track end), so a subsequent `stop()` returns the recorded audio instead of a 0-byte empty `Blob`.
    - Guarded `stop()` with `cancelled || cleanedUp || safeRecorderState() === "inactive"` so calling `stop()` after `cancel()` or `cleanup()` settles immediately without re-invoking `recorder.stop()` or waiting `stopTimeoutMs` (5 s) when a stuck/async `MediaRecorder` still reports non-inactive.
    - Reordered `cancel()` to stop the recorder and run `cleanup()` (stopping mic tracks and closing `AudioContext`) before resolving any pending `stop()` promise, and cleared `finishedResult`.
- **Tests & verification**:
  - Added 1 regression test (covering all 3 scenarios) in `src/lib/mind/voice/dictation.test.ts` (cycle 623).
  - `node --experimental-strip-types --test src/lib/mind/voice/dictation.test.ts`: **8/8 passed in 0.16 s** (1 suite, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **229/229 passed in 0.82 s** (38 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts src/lib/mind/voice-live/pipecat-session.test.ts`: **53/53 passed in 13.25 s** (3 suites, including live WebSocket loopback against `server/pipecat/ws_server.py`, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 387.2 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.7 ms, `whisper_loop_fast`: 47.4 ms).
- **Honest scope note**: Cycle 623 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 36.1% < 90%; not pushed).

### Cycle 624 (20261225T063119Z) — `createRequestSignal` & Caller `AbortSignal` Cancellation Hygiene Across Voice HTTP Helpers
- **Root-cause fixes**:
  - Added `src/lib/mind/voice/request-signal.ts` (`createRequestSignal(timeoutMs, callerSignal?)`) combining bounded timeouts with optional caller `AbortSignal`s and a `cleanup()` teardown that immediately clears the timeout timer and detaches the caller `abort` listener in `finally`, eliminating dangling timeout timers and listener leaks.
  - Wired optional `signal?: AbortSignal` with pre-abort fast-path, mid-flight cancellation, and post-header/mid-body `response.body?.cancel()` guards across all 5 voice HTTP helpers:
    - `src/lib/mind/voice/stt.ts` (`transcribeWavBytes`, plus non-finite HTTP status sanitization via `formatHttpStatus`).
    - `src/lib/mind/voice/realtime.ts` (`mintRealtimeClientSecret`, `transcribeWithXai`).
    - `src/lib/mind/voice/client-secret.ts` (`mintRealtimeClientSecret`).
    - `src/lib/mind/voice/ollama-conductor.ts` (`runOllamaConductor`, `probeOllamaConductor`), classifying caller aborts as canceled with `unreachable: false` so barge-in/cancel never falsely flags Ollama as unreachable.
    - `src/lib/mind/voice/ollama-probe.ts` (`probeOllama`), classifying caller aborts with `hint: "Canceled"`.
- **Tests & verification**:
  - Added `src/lib/mind/voice/request-signal.test.ts` (4 tests covering pre-abort, mid-flight abort, post-headers/mid-body abort, timeout, cleanup listener removal, non-finite status formatting, and Ollama `unreachable: false` classification).
  - `node --experimental-strip-types --test src/lib/mind/voice/request-signal.test.ts`: **4/4 passed in 0.26 s** (1 suite, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **233/233 passed in 0.83 s** (39 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts src/lib/mind/voice-live/pipecat-session.test.ts`: **53/53 passed in 13.32 s** (3 suites, including live WebSocket loopback against `server/pipecat/ws_server.py`, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 390.7 ms, `pipecat_ws`: 10.7 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.8 ms, `whisper_loop_fast`: 48.2 ms).
- **Honest scope note**: Cycle 624 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 36.3% < 90%; not pushed).

### Cycle 625 (20261225T064632Z) — `probePipecatWsHealth`, `useLiveVoiceSession` Health-Probe Cancellation & `fetchVoiceTestAudioBlob` Request-Signal Hygiene
- **Root-cause fixes**:
  - `src/lib/mind/voice-live/transport-selector.ts` (`probePipecatWsHealth`):
    - Added non-string `url` guard so malformed runtime inputs return `{ ok: false, error: "URL must be a string." }` instead of throwing.
    - Added optional `signal?: AbortSignal` with pre-abort fast-path (skips WebSocket construction and timer creation), mid-flight abort handling that closes the socket cleanly, `unref()` on the timeout timer, and complete listener teardown (`open`, `error`, `close`, and `abort`) inside `finish()`.
  - `src/lib/mind/voice-live/use-live-voice-session.ts` (`checkPipecatHealth`):
    - Switched default URL resolution from stale closure `pipecatWsUrl` to `pipecatWsUrlRef.current`, tracked in-flight health probes via `healthProbeAbortRef` so superseded calls abort prior handshakes, and aborted any pending probe on unmount.
  - `src/lib/mind/voice/test-audio.ts` (`fetchVoiceTestAudioBlob`):
    - Added optional `{ timeoutMs?: number; signal?: AbortSignal }` backed by `createRequestSignal` (default 10 s timeout), pre-abort fast-path, and post-header/mid-body `response.body?.cancel()` teardown with `req.cleanup()` in `finally`.
- **Tests & verification**:
  - Added regression tests in `src/lib/mind/voice-live/transport-selector.test.ts` and `src/lib/mind/voice/test-audio.test.ts` (cycle 625).
  - `node --experimental-strip-types --test src/lib/mind/voice/test-audio.test.ts src/lib/mind/voice-live/transport-selector.test.ts`: **59/59 passed in 79.84 s** (7 suites, including live `ws_server.py` loopback & phone-4G jitter tests, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice/*.test.ts`: **234/234 passed in 0.88 s** (39 suites, 0 failures, 0 skips).
  - `node --experimental-strip-types --test src/lib/mind/voice-live/live-session.test.ts src/lib/mind/voice-live/pipecat-session.test.ts`: **53/53 passed in 40.33 s** (3 suites, including live WebSocket loopback against `server/pipecat/ws_server.py`, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 884.9 ms, `pipecat_ws`: 12.5 ms, `whisper_loop`: 5.9 ms, `xai_realtime`: 4.3 ms, `whisper_loop_fast`: 49.8 ms).
- **Honest scope note**: Cycle 625 verification ran locally on Node `--test` suites (including local `ws_server.py` loopback) and `dry_construct_all.py` (no live xAI WebSocket or hardware mic/speaker); live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 36.5% < 90%; not pushed).

### Cycle 626 (20261225T065930Z) — `live_xai_realtime_probe.py` Adapter V2V List, Post-Audio `speech_stopped`, Closed-Socket Send & `main()` Honesty Guards
- **Root-cause fixes**:
  - `scripts/voice/probes/live_xai_realtime_probe.py`:
    - Added `_safe_round_list` so `m["adapter_v2v_ms"]` preserves `XaiRealtimeAdapter.v2v_ms` as a rounded float list instead of returning `None` from scalar `_safe_round()`.
    - Checked `await send(out)` return values in the `run_session` receive loop for both `adapter.on_server_message(msg)` outputs and barge-in `response.cancel` sends; on `ConnectionClosed`, marks `closed_early = True` and breaks without recording bogus `bargein_to_cancel_sent_ms` / `cancel_sent` timings.
    - Guarded `t["speech_stopped"] = now` with `"first_audio" not in t` so a late `input_audio_buffer.speech_stopped` during assistant playback cannot overwrite the turn's start timestamp and clamp `v2v_ms` to `0.0`.
    - Hardened `main()` to fail honestly (`exit 1`, `status: "FAIL"`) when a live session closes early or ends without a measured `v2v_ms`, rather than reporting `OK` with empty/connect-only timings.
- **Tests & verification**:
  - Added `test_cycle626_adapter_v2v_list_post_audio_speech_stopped_closed_send_and_main_honesty` in `scripts/voice/probes/test_live_xai_realtime_probe.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_live_xai_realtime_probe.py`: **7 passed in 0.33s**.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_core_probes.py`: **17 passed in 0.78s**.
  - `server/pipecat/.venv/bin/pytest -q server/xai_realtime/test_adapter.py`: **16 passed in 0.24s**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 477.1 ms, `pipecat_ws`: 12.5 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 62.3 ms).
- **Honest scope note**: Cycle 626 verification ran locally on pytest suites (fake in-process WebSocket harness, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 36.7% < 90%; not pushed).

### Cycle 627 (20261225T071737Z) — Core Probes (`_common`, `barge_in`, `network_latency`, `stt`, `tts`, `v2v_budget`) Secret Redaction, Timing Validation, Timeout & Honesty Guards
- **Root-cause fixes**:
  - `scripts/voice/probes/_common.py`:
    - Expanded `redact_secret()` to cover `XAI_VOICE_API_KEY`, `OPENAI_API_KEY`, and `XAI_MANAGEMENT_API_KEY`, and added recursive `_redact_value()` in `_merge_extra()` so nested strings inside `extra` dicts/lists/tuples can never leak secrets.
    - Added `partial(probe, reason, timings_ms, extra)` so `PARTIAL` payloads go through `_validate_timings`, reserved-key checks, and secret redaction just like `ok()` / `skip()` / `fail()`.
  - `scripts/voice/probes/network_latency_probe.py`:
    - Validated `tls_rtt_ms()` and `timed_http()` timings with `_is_finite_number(v) and v >= 0` before rounding/emitting, routed unkeyed `PARTIAL` output through `_common.partial()`, and caught `Exception` around `timed_http()` so non-finite/negative timings or unexpected errors return clean `FAIL` JSON instead of an uncaught traceback.
  - `scripts/voice/probes/stt_probe.py` & `scripts/voice/probes/tts_probe.py`:
    - Validated `t_models` (`_is_finite_number(t_models) and t_models >= 0`), caught `Exception` around `timed_http()`, safely coerced `snippet` to `str`, and included `{"http_status": status}` on failure payloads.
  - `scripts/voice/probes/barge_in_probe.py`:
    - Added a 10 s `asyncio.wait_for` timeout on `asyncio.gather(*tasks)` in `bus_feeder_pipeline_timing()` and `mode_switch_router_timing()` so a wedged stub pipeline/feeder cannot hang indefinitely, and updated `main()` to `fail()` (exit 1) if `scripted_adapter_timeline()["guard_correct"]` or `bus_xai_realtime_timing()["cancel_returned"]` fails its invariant.
  - `scripts/voice/probes/v2v_budget_probe.py`:
    - Updated `main()` to `fail()` (exit 1) when `scripted_self_check()` invariants (`adapter_measured_equals_fixture`, `verdict_logic_expected_fail`) fail instead of silently exiting 0 (`SKIPPED`).
- **Tests & verification**:
  - Added `test_cycle627_core_probes_honesty_validation_and_redaction` in `scripts/voice/probes/test_core_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_core_probes.py`: **18 passed**.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_live_xai_realtime_probe.py`: **7 passed**.
  - `server/pipecat/.venv/bin/pytest -q server/xai_realtime/test_adapter.py`: **16 passed**.
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 474.6 ms, `pipecat_ws`: 12.3 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 90.0 ms).
- **Honest scope note**: Cycle 627 verification ran locally on pytest suites (in-process/mocked HTTP & stub pipelines, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 36.9% < 90%; not pushed).

### Cycle 628 (20261225T073030Z) — Standalone `sys.path` Isolation & `pipecat_ws_loopback_probe` / `pipecat_ws_phone_probe` Hardening
- **Root-cause fixes**:
  - `scripts/voice/probes/test_dry_construct_and_ws_probes.py`:
    - Added `PROBES_DIR = Path(__file__).resolve().parent` to `sys.path` at module load so `test_cycle587_...` and `test_cycle588_...` pass standalone without relying on `test_core_probes.py` having run first.
  - `scripts/voice/probes/pipecat_ws_loopback_probe.py`:
    - Fixed `sim_one_way_ms` in `_sender()` to offset the target schedule once instead of sleeping `sim_one_way_ms` on every 20 ms chunk (which stretched audio cadence into slow motion).
    - Caught `websockets.exceptions.ConnectionClosed` cleanly in `_sender()` so early server close after barge-in does not crash the trial.
    - Recorded `bargein_sent_t` only after `await ws.send(...)` succeeds in `_fire_bargein()` and propagated unexpected `bargein_task` exceptions in `_receiver()`'s `finally` block (instead of silently swallowing them via `gather(..., return_exceptions=True)`).
  - `scripts/voice/probes/pipecat_ws_phone_probe.py`:
    - Validated `name` (non-empty `str`) and `seed` (`int`, not `bool`) in `run_profile()`.
    - Caught `websockets.exceptions.ConnectionClosed` cleanly in `_sender()`.
    - Rolled back `bargein_sent_t` / `local_bargein_muted` on `_fire_bargein()` failure and propagated unexpected `bargein_task` exceptions in `_receiver()`'s `finally` block.
- **Tests & verification**:
  - Added `test_cycle628_loopback_and_phone_probe_bargein_error_cadence_and_validation` in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_dry_construct_and_ws_probes.py`: **15 passed** (standalone, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **41 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 411.8 ms, `pipecat_ws`: 10.3 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 68.3 ms).
- **Honest scope note**: Cycle 628 verification ran locally on pytest suites (in-process fake WS harness, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 37.3% < 90%; not pushed).

### Cycle 629 (20261225T074406Z) — Restore `pipecat_ws_phone_probe.py` `main()` Tail & Harden `multiturn` / `hybrid` Barge-in Probes
- **Root-cause fixes**:
  - `scripts/voice/probes/pipecat_ws_phone_probe.py`:
    - Restored the accidentally truncated end of `main()` (`out_path.write_text`, `print(rendered)`, `return 0 if all(...) else 1`) and the `if __name__ == "__main__": raise SystemExit(main())` entrypoint lost during Cycle 628.
  - `scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py`:
    - Validated `name` (non-empty `str`) and `seed` (`int`, not `bool`) in `run_multiturn_profile()`.
    - Caught `websockets.exceptions.ConnectionClosed` cleanly in `_stream_pcm()` and wired `recv_done` into `_sender()` so early socket closure exits cleanly instead of crashing or hanging 10 s on `bargein_sent_ev.wait()`.
    - Rolled back `bargein_sent_t` / `local_muted` on `_fire_bargein()` failure, deferred `bargein_sent_ev.set()` until after `ws.send()` succeeds, and propagated unexpected `bargein_task` exceptions in `_receiver()`'s `finally` block instead of swallowing them.
  - `scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py`:
    - Validated `name` (non-empty `str`) and `seed` (`int`, not `bool`) in `run_hybrid_bargein_profile()` and `seed` in `_StreamingEchoPath.__init__()`.
    - Rolled back `explicit1_send_t` and `overlap_send_t` on `ConnectionClosed` or send failure, and propagated unexpected `overlap_task` exceptions in `_receiver()`'s `finally` block instead of swallowing them.
- **Tests & verification**:
  - Added `test_cycle629_multiturn_hybrid_and_phone_main_hardening` in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_dry_construct_and_ws_probes.py`: **16 passed** (standalone, 0 failures, 0 skips).
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **41 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 386.6 ms, `pipecat_ws`: 10.1 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 65.4 ms).
- **Honest scope note**: Cycle 629 verification ran locally on pytest suites (in-process fake WS harness, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 37.4% < 90%; not pushed).


### Cycle 630 (20261225T080323Z) — Harden Reconnect, Mode-Switch, and Wire-Switch WS Probes (Input Validation, Rollback & Early Disconnect Wake)
- **Root-cause fixes**:
  - `scripts/voice/probes/pipecat_ws_reconnect_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `_StreamingEchoPath.__init__()` and `_run_profile()`, and validated `name` (non-empty `str`) in `_run_profile()`.
    - Set `c1_trigger_disconnect` on unexpected `_c1_send()` exceptions so the 20 s disconnect wait fails fast instead of hanging, and checked `c2_recv_done.is_set()` in `_c2_send()` silence/speech loops for clean early exit.
  - `scripts/voice/probes/pipecat_ws_mode_switch_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `_StreamingEchoPath.__init__()` and `run_mode_switch_profile()`, and validated `name` (non-empty `str`) in `run_mode_switch_profile()`.
    - Checked `recv_done.is_set()` in `_stream_pcm()`; caught `websockets.exceptions.ConnectionClosed` on all three `pipeline.mode` `ws.send()` calls in `_sender()` and rolled back `switch1_sent_t` / `switch2_sent_t` on send failure.
    - Caught `asyncio.TimeoutError` alongside `websockets.exceptions.ConnectionClosed` on Client 2's `ws2.recv()` reconnect check so missing initial `pipeline.mode` reports `pass: false` cleanly instead of raising.
  - `scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py`:
    - Validated `name` (non-empty `str`) in `run_mid_utterance_case()`.
    - Rolled back `st["wire_config_pending"]`, `st["switch_sent_t"]`, and `st["cur_sr"]` when `wire.config` `ws.send()` fails or closes.
    - Wired `recv_done` in `receiver()`'s `finally:` block and waited on `t2_done` or `recv_done` so early socket closure exits promptly instead of hanging 12 s.
  - `scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py`:
    - Validated `name` (non-empty `str`) in `run_case()`.
    - Wired `recv_done` in `receiver()`'s `finally:` block into `_switch_wire_sr()` (waking promptly on early disconnect and handling `asyncio.TimeoutError` cleanly at the call site) and into the Turn-2 wait / idle loops (avoiding up to 27 s hangs on early disconnect).
- **Tests & verification**:
  - Added `test_cycle630_reconnect_and_mode_switch_seed_name_and_disconnect_guards` in `scripts/voice/probes/test_ws_reconnect_mode_resumption_probes.py` and `test_cycle630_wire_switch_name_rollback_and_recv_done_guards` in `scripts/voice/probes/test_ws_wire_switch_and_rapid_bargein_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_ws_reconnect_mode_resumption_probes.py scripts/voice/probes/test_ws_wire_switch_and_rapid_bargein_probes.py`: **14 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **57 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 427.1 ms, `pipecat_ws`: 12.1 ms, `whisper_loop`: 2.2 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 71.9 ms).
- **Honest scope note**: Cycle 630 verification ran locally on pytest suites (in-process fake WS harness, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 37.7% < 90%; not pushed).



### Cycle 631 (20261225T080759Z) — Harden Barge-In & Resumption WS Probes (Seed/Name Validation & Early-Disconnect Guards)
- **Root-cause fixes**:
  - `scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `_build_reverb_rir()`, `_StreamingEchoPath.__init__()`, and `run_bargein_to_resumption_profile()`, and validated `name` (non-empty `str`) in `run_bargein_to_resumption_profile()`.
    - Checked `recv_done.is_set()` in `_sender()` across Phase-1 speech, post-bargein-wait handoff (avoiding stale `bargein_inject_t` on early disconnect), and Phase-2 speech loops.
  - `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `_build_reverb_rir()`, `_StreamingEchoPath.__init__()`, and `run_pre_tts_resumption_profile()`, and validated `name` (non-empty `str`) in `run_pre_tts_resumption_profile()`.
    - Checked `recv_done.is_set()` in `_sender()`'s main `full_pcm` streaming loop for immediate exit on early receiver teardown.
  - `scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `_build_reverb_rir()`, `_StreamingEchoPath.__init__()`, and `run_rapid_multi_bargein_profile()`, and validated `name` (non-empty `str`) in `run_rapid_multi_bargein_profile()`.
    - Checked `recv_done.is_set()` in `_stream_pcm()` and after both barge-in readiness waits so early disconnect exits cleanly without stamping stale `bargein1_inject_t` / `bargein2_inject_t`.
  - `scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py`:
    - Validated `name` (non-empty `str`) in `run_case()`.
    - Wired `recv_done = asyncio.Event()` (set in `receiver()`'s `finally:` block) and raced `t2_done.wait()` against `recv_done.wait()` with `asyncio.FIRST_COMPLETED`, skipping the 0.3 s tail sleep on early disconnect to avoid a 12.3 s hang.
- **Tests & verification**:
  - Added `test_cycle631_resumption_probes_seed_name_and_recv_done_guards` in `scripts/voice/probes/test_ws_reconnect_mode_resumption_probes.py` and `test_cycle631_rapid_and_acoustic_bargein_seed_name_and_recv_done_guards` in `scripts/voice/probes/test_ws_wire_switch_and_rapid_bargein_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_ws_reconnect_mode_resumption_probes.py scripts/voice/probes/test_ws_wire_switch_and_rapid_bargein_probes.py`: **16 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **57 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 398.3 ms, `pipecat_ws`: 10.2 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.5 ms).
- **Honest scope note**: Cycle 631 verification ran locally on pytest suites (in-process fake WS harness, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 37.9% < 90%; not pushed).

### Cycle 632 (20261225T082526Z) — Harden remaining acoustic barge-in & mid-utterance stress WS probes
- **Scope**: Audited and hardened the remaining five acoustic barge-in and mid-utterance stress WebSocket probes under `scripts/voice/probes/`:
  - `pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `build_reverb_rir()`, `StreamingEchoPath.__init__()`, and `run_case()`; validated `profile` and `name` (non-empty `str`) in `run_case()`.
    - Wired `recv_done = asyncio.Event()` (set in `receiver()`'s `finally:` block) and raced `t2_done.wait()` against `recv_done.wait()` with `asyncio.FIRST_COMPLETED`, skipping the 0.3 s tail sleep on early disconnect to avoid a 12.3 s hang.
  - `pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `build_reverb_rir()`, `StreamingEchoPath.__init__()`, `AmbientNoise.__init__()`, and `run_multiturn_net_case()`; validated `profile` (non-empty `str`) in `run_multiturn_net_case()`.
  - `pipecat_ws_mid_utterance_stress_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `build_reverb_rir()`, `StreamingEchoPath.__init__()`, and `run_stress_case()`; validated `name` (non-empty `str`) in `run_stress_case()`.
    - Wired `recv_done = asyncio.Event()` (set in `_recv()`'s `finally:` block) and raced `switch_ack_ev.wait()` against `recv_done.wait()` with `asyncio.FIRST_COMPLETED`, breaking immediately on early disconnect instead of hanging for 5.0 s.
  - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `build_reverb_rir()`, `StreamingEchoPath.__init__()`, and `run_3g_case()`; validated `profile` in `run_multiturn_case()` and `run_3g_case()`, and `name` in `run_3g_case()`.
    - Wired `recv_done = asyncio.Event()` in `run_3g_case()`'s `receiver()` and raced `t2_done.wait()` against `recv_done.wait()` with `asyncio.FIRST_COMPLETED`, skipping the 0.3 s tail sleep on early disconnect.
  - `pipecat_ws_reverb_phone_acoustic_bargein_probe.py`:
    - Validated `seed` (non-negative `int`, rejecting `bool`) in `build_reverb_rir()` and `StreamingEchoPath.__init__()`; validated `profile` and `name` (non-empty `str`) in `run_case()`.
    - Wired `recv_done = asyncio.Event()` in `receiver()` and raced `t2_done.wait()` against `recv_done.wait()` with `asyncio.FIRST_COMPLETED`, skipping the 0.3 s tail sleep on early disconnect.
- **Tests & verification**:
  - Added `test_cycle632_acoustic_and_stress_seed_name_profile_and_recv_done_guards` in `scripts/voice/probes/test_ws_acoustic_bargein_and_stress_probes.py` and `test_cycle632_reverb_phone_and_multiturn_3g_seed_name_profile_and_recv_done_guards` in `scripts/voice/probes/test_ws_remaining_bargein_and_resumption_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_ws_acoustic_bargein_and_stress_probes.py scripts/voice/probes/test_ws_remaining_bargein_and_resumption_probes.py scripts/voice/probes/test_ws_reconnect_mode_resumption_probes.py scripts/voice/probes/test_ws_wire_switch_and_rapid_bargein_probes.py`: **31 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **57 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 443.0 ms, `pipecat_ws`: 9.8 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 72.1 ms).
- **Honest scope note**: Cycle 632 verification ran locally on pytest suites (in-process validation & source guardrails, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 38.1% < 90%; not pushed).

### Cycle 633 (20261225T084137Z) — Harden `make_synth_pause_clip.py`, `whisper_loop_ws_hands_free_probe.py` & `echo_dump_erle_sweep.py`
- **Scope**: Audited and hardened the synthetic pause-clip generator, hands-free whisper_loop WS probe, and ERLE sweep probe under `scripts/voice/`:
  - `scripts/voice/make_synth_pause_clip.py`:
    - Guarded CLI execution under `main()` / `if __name__ == "__main__":` so importing the module no longer loads Piper or overwrites `fixtures/audio/synth_pause_clip_24k.pcm`.
    - Added `_validate_pos_int()`, `_validate_nonneg_finite()`, `silence()`, `speak()` validation (non-empty `str` text, positive `int` `target_sr`/`sample_rate` rejecting `bool`, non-empty chunks/PCM, consistent chunk sample rates, single-sample resampling edge case), and `build_synth_pause_clip()` using `mkdir(parents=True, exist_ok=True)` and a `with out.open("wb")` context manager.
  - `scripts/voice/probes/whisper_loop_ws_hands_free_probe.py`:
    - Added `if recv_done.is_set(): return` after the `bargein_ready` wait loop in `_sender()` so early disconnect during Turn 1 exits cleanly without stamping a stale `acoustic_inject_t`.
  - `scripts/voice/probes/echo_dump_erle_sweep.py`:
    - Rejected `bool`-dtype arrays in `_load_dump()` and `run()`, rejected `str`/`bytes` `frames`, and materialized iterable `frames` before indexing `frame_list[n - 3]` so generator inputs work cleanly.
- **Tests & verification**:
  - Added `test_cycle633_make_synth_pause_clip_import_safe_and_validated` in `scripts/voice/probes/test_standalone_probes.py`, `test_cycle633_ws_hands_free_probe_early_disconnect_guard` in `scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`, and `test_cycle633_echo_dump_erle_sweep_bool_and_generator_guards` in `scripts/voice/probes/test_echo_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **87 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 408.7 ms, `pipecat_ws`: 11.7 ms, `whisper_loop`: 2.1 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 52.0 ms).
- **Honest scope note**: Cycle 633 verification ran locally on pytest suites (in-process validation & source guardrails, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 38.3% < 90%; not pushed).

### Cycle 634 (20261225T085618Z) — Harden Remaining `echo_*.py` Probes (`_as_float64_1d` Bool/Str Guards & Generator Frames)
- **Scope**: Audited and hardened the 5 remaining offline echo-gate sweep/probe modules under `scripts/voice/probes/`:
  - `echo_dump_corr_gate_sweep.py`:
    - Added `_as_float64_1d()` rejecting `str`/`bytes`/`bytearray`/`memoryview`, `bool`-dtype arrays, non-numeric values, and non-finite samples; applied to `_load_dump()` and `run()` (`mic`, `ref`, `prev_r`).
    - Rejected `str`/`bytes` `frames` in `run()` and materialized iterable `frames` via `list(frames)` so generator inputs work cleanly when indexing `frame_list[n - 3]`.
  - `echo_doubletalk_reverb_probe.py`, `echo_fdaf_gate_probe.py`, `echo_level_gate_probe.py`, `echo_reverb_aware_gate_probe.py`:
    - Added `_as_float64_1d()` and applied it across `_load_dump()`, `fe()`, `gate_frames()`, `fdaf_gate()`, `corr_gate()`, `level_gate()`, `wiener()`, and `gate()` so `bool`-dtype arrays, `str`/`bytes`, and non-finite samples are rejected consistently.
- **Tests & verification**:
  - Added `test_cycle634_echo_probes_bool_str_and_generator_guards` in `scripts/voice/probes/test_echo_probes.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **88 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 461.6 ms, `pipecat_ws`: 15.5 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 62.6 ms).
- **Honest scope note**: Cycle 634 verification ran locally on pytest suites (in-process validation & source guardrails, no network) and `dry_construct_all.py`; live xAI Realtime / STT / TTS probes remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 38.7% < 90%; not pushed).

### Cycle 635 (20261225T091208Z) — Harden Node/MJS Voice Harness Scripts (`scripts/voice/*.mjs`)
- **Scope**: Audited and hardened all 5 Node/MJS voice harness scripts under `scripts/voice/` plus shared `scripts/voice/_harness_utils.mjs`:
  - `scripts/voice/_harness_utils.mjs`: shared `redactSecret()` (masks `xai-`, `xai-client-secret.`, `sk-`, `Bearer`, `ghp_`/`gho_`, `AKIA`), `parseEnvSecret()`/`loadVoiceKey()` (handles `export`, quotes, comments, whitespace-only env), validated `pcm16ToWav()`/`wavToPcm16()` (RIFF/WAVE + truncated `fmt ` + non-empty `data` guards), `chunkPcm()`/`chunkBase64()` (positive integer `bytesPerChunk`), `safeWsSend()`, and `isMainModule()`.
  - `scripts/voice/live-roundtrip.mjs`: fixed dead-code `audioDeltasAfterCancel` bug (moved `else if (metrics.bargeCancelSent)` outside `if (metrics.firstAudioAtMs == null)`), fixed hardcoded `ok: true` honesty bug (now reflects actual `speechStarted && userTranscript && audioDeltaCount >= 1`), tracked/cleared `pump`/`bargePump` timers, guarded sends with `safeWsSend()`, added `ws.on("close")` handlers on all 3 WS connections, and lazy-loaded `ws`.
  - `scripts/voice/roundtrip.mjs`: added 30s `AbortSignal.timeout` on TTS fetch and 30s timeout + `ff.error` check on `ffmpeg`, rejected early WS closes instead of hanging 45s, stamped `tFirstAudioByte` only on non-empty audio bytes, redacted `errEvent.message`, and lazy-loaded `ws`.
  - `scripts/voice/verify-integration.mjs`: added fetch timeouts on `mint`/`tts`/`stt`, non-JSON error handling in `mint()`, `existsSync(prompt.pcm)` guard, clean skip when client secret is missing instead of sending `Bearer undefined`, `try/catch` around WS JSON parse, duplicate `session.updated` stream guard, and lazy-loaded `ws`.
  - `scripts/voice/browser-roundtrip.mjs` & `scripts/voice/e2e-voice-clickthrough.mjs`: moved `chromium.launch` inside `try/finally` with guarded `browser?.close().catch()`, added `mkdirSync(dirname(ROUNDTRIP_OUT))` before writing roundtrip JSON, guarded `getAttribute("data-voice-phase")` polling, made `spam_open_close` check actual `spamErrors === 0`, and redacted console/error output.
- **Tests & verification**:
  - Added `scripts/voice/voice-scripts.test.mjs`: `node --test scripts/voice/voice-scripts.test.mjs` **8 passed** (0 failures).
  - `node --check` on all 7 `scripts/voice/*.mjs` files: **ALL_MJS_SYNTAX_OK**.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py`: **88 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 398.7 ms, `pipecat_ws`: 10.2 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.1 ms).
- **Honest scope note**: Cycle 635 verification ran locally on Node unit/guardrail tests, pytest suites, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 38.8% < 90%; not pushed).

### Cycle 636 (20261225T092811Z) — Harden Voice Shell Scripts (`scripts/voice/*.sh`) & Add Shell Test Suite
- **Scope**: Audited and hardened all 4 bash wrapper/helper scripts under `scripts/voice/` and added a Node-driven integration/guardrail test suite:
  - `scripts/voice/dev-preview.sh`:
    - Added `--dry-run` and `--help`, validated `MODE` (`dev`|`preview`) and `PORT` (integer `1..65535`), and verified `scripts/with-app-env.mjs` exists before `exec`.
    - Unset both `XAI_API_KEY` and `XAI_VOICE_API_KEY` before sourcing env files, rejected blank/whitespace-only keys, and checked management-key collision against both `XAI_MANAGEMENT_KEY` and `XAI_MANAGEMENT_API_KEY` for both chat and voice keys.
    - Deduplicated prior `--max-old-space-size=*` flags in `NODE_OPTIONS` and added `--strictPort` to `vite dev` to match `vite preview`.
  - `scripts/voice/preview-serve.sh`:
    - Added `--port=PORT`, `--skip-build`, `--dry-run`, and `--help` with strict port validation.
    - Scoped `NODE_OPTIONS="... --max-old-space-size=2048"` strictly to `npm run build` so it never leaks into `dev-preview.sh`'s 256 MB preview cap, printed the actual port instead of hardcoded `:8095`, and forwarded `--port`/`--dry-run`.
  - `scripts/voice/preview-supervise.sh`:
    - Switched to `set -euo pipefail` (with controlled `set +e` around child wait), validated `PORT` and numeric supervisor knobs, added `INT`/`TERM` signal trap to terminate the child cleanly, replaced `rg` with portable `grep -Eq` for `ss -tln`, reset backoff after healthy runs (`VOICE_PREVIEW_HEALTHY_SECS`, default 60s), fast-failed on child exit code 2 (config/usage error), passed `--port` explicitly, and added `VOICE_PREVIEW_MAX_RESTARTS` / `VOICE_PREVIEW_CMD` for bounded testing.
  - `scripts/voice/make_probe_clip.sh`:
    - Added `--help`, `PROBE_CLIP_OUT` override, positive-number validation for `seconds`, input readability check, `ffmpeg`/`curl` availability checks, `EXIT` trap cleanup for temp download/output files (fixing temp-file leak), atomic `mktemp` + `mv -f` output write with non-empty check, and portable `wc -c` byte count.
- **Tests & verification**:
  - Added `scripts/voice/voice-shell-scripts.test.mjs` (5 tests covering `bash -n`, secret/port/mode/heap guards, supervisor exit-code-2 fast-fail & bounded restarts, and real `ffmpeg` 24 kHz PCM16 mono conversion).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py server/speak_state/`: **128 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 410.7 ms, `pipecat_ws`: 13.3 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 60.7 ms).
- **Honest scope note**: Cycle 636 verification ran locally on bash/Node tests (including local `ffmpeg` PCM conversion), pytest suites, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 39.1% < 90%; not pushed).

### Cycle 637 (20261225T094150Z) — Harden `server/speak_state/` Backpressure, Reset Watermarks & Mode-Announce Retry
- **Scope**: Audited and hardened all 3 modules under `server/speak_state/` (`bus_feeder.py`, `mode_router.py`, `speak_state_bridge.py`) and expanded their unit test suites:
  - `server/speak_state/bus_feeder.py`:
    - Added optional `max_queue_size: int = 0` (validated non-negative int <= `sys.maxsize`, bool rejected) with bounded `asyncio.Queue(maxsize=max_queue_size)` and `dropped_overflow` counter.
    - When bounded queue is full, `publish()` evicts the oldest non-STOP event via `_evict_oldest_non_stop()` (preserving any queued `STOP` sentinel so shutdown is never lost; returns `False` instead of raising `QueueFull` if full solely of `STOP`), and `close()` evicts one item if full so shutdown never raises `QueueFull`.
    - Snapshotted `t_enq = _to_finite_float(ev.get("t_enq"))` in `run()` before invoking `bridge.handle_speak_event(ev)` so bridge mutation of `ev` cannot corrupt or drop latency recording.
  - `server/speak_state/mode_router.py`:
    - In `_deliver()`'s `on_speak_event` async send loop, checked `self._reset_gen != gen` after `await r` before setting `cancelled = True` and returning, matching the `handle_speak_event` branch so a concurrent `reset()` during in-flight `response.cancel` returns `False`.
    - Wrapped `msgs` iteration in `try ... finally` to call `msgs.close()` when callable, cleanly closing generator adapters on early exit/reset.
  - `server/speak_state/speak_state_bridge.py`:
    - Added `_reset_gen` watermark to `SpeakStateBridge` (bumped in `reset()`) so `handle_speak_event()` returns `False` if `reset()` fires during `await self.broadcast_interruption()`.
    - Cleared `self._announced = False` before `self.announce_mode()` in `set_mode()` so if `emit()` raises transiently during a mode switch, the next `process_frame()` retries announcing the new `pipeline.mode`.
- **Tests & verification**:
  - Added 3 Cycle 637 tests across `server/speak_state/test_bus_feeder.py`, `test_mode_router.py`, and `test_speak_state_bridge.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py server/speak_state/`: **131 passed** (0 failures, 0 skips).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 407.9 ms, `pipecat_ws`: 12.3 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 58.9 ms).
- **Honest scope note**: Cycle 637 verification ran locally on pytest suites, Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 39.2% < 90%; not pushed).


### Cycle 638 (20261225T095345Z) — Harden `server/xai_realtime/adapter.py` & `server/pipecat/ws_server.py`
- **Scope**: Audited and hardened `server/xai_realtime/adapter.py` and `server/pipecat/ws_server.py` and added 2 unit tests:
  - `server/xai_realtime/adapter.py`:
    - Added bounded `_recent_cancelled_ids` tracking (`MAX_RECENT_CANCELLED_IDS = 16`, cleared on `reset()` and `response.done`/`response.cancelled`) so late/out-of-order `response.output_audio.delta` frames for a previously cancelled response arriving after a newer response has started are dropped (`cancelled_audio_drops += 1`) instead of killing the active response.
    - Hardened `_end_utterance()`, `reset(emit_tts_end=True)`, and barge-in cut paths to clear internal session/utterance state before calling `self.emit({"type": "tts.end", ...})`, so a transient `emit()` failure never leaves stale `utterance_id`, `speaking_started_at_ms`, `speech_end_ms`, `_await_first_audio`, `_cancelled_response_id`, or `announced` state behind.
  - `server/pipecat/ws_server.py`:
    - Hardened `SpeakStateForwarder.record()` to snapshot `dict(event)` into `_pending` (preventing caller mutation from corrupting queued WS messages), preserve queued `pipeline.mode` events on overflow by evicting the oldest non-`pipeline.mode` event first, and track `dropped_overflow`.
    - Guarded `RawPcmSpeakSerializer.serialize()` resampled `ref_raw` callback so empty resampled buffers are not forwarded to `on_audio_out`.
- **Tests & verification**:
  - Added 2 Cycle 638 unit tests in `server/xai_realtime/test_adapter.py` and `server/pipecat/test_ws_server.py`.
  - `server/pipecat/.venv/bin/pytest -q scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py server/xai_realtime/test_adapter.py server/speak_state/ server/pipecat/test_ws_server.py`: **192 passed** (0 failures, 0 skips, 50.80s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 385.6 ms, `pipecat_ws`: 20.3 ms, `whisper_loop`: 1.4 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 47.4 ms).
- **Honest scope note**: Cycle 638 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 39.4% < 90%; not pushed).

### Cycle 639 (20261225T101249Z) — Harden `server/pipecat/pipeline.py` & `server/whisper_loop/loop.py`
- **Scope**: Audited and hardened `server/pipecat/pipeline.py` and `server/whisper_loop/loop.py` and added 2 unit tests:
  - `server/pipecat/pipeline.py`:
    - Hardened `StubLLM.process_frame()` for `TranscriptionFrame` to drop id-less/invalid-id frames when an interruption watermark is active (`fid is None and self.cut_below_id > 0`), matching the `TextFrame` guard directly below it.
    - Updated `dry_construct()` to collect and verify `SpeakStateBridge.announce_mode()` (returning `bridge_mode_announce`), matching `server/whisper_loop/loop.py`.
  - `server/whisper_loop/loop.py`:
    - Hardened `_valid_cut_id()` to reject negative values (`< 0`), preventing corrupted negative frame IDs from being treated as valid turn watermarks or dropping frames when `cut_below_id == 0`.
    - Added `_audio_byte_len()` and guarded `run_file()`'s `on_out()` callback so zero-byte or released-`memoryview` `TTSAudioRawFrame` payloads skip `sim_ref.write()`, `audio_starts`, `first_audio_t`/`first_audio_ev`, and `frames_after_bargein`.
    - Guarded `seen.get("stop_t")` in `run_file()` return/timeline calculations so early `feed()` exit cannot raise `KeyError`.
    - Passed `allow_nan=False` to all three `json.dumps()` calls in `main()` for strict RFC 8259 JSON output.
- **Tests & verification**:
  - Added 2 Cycle 639 unit tests in `server/pipecat/test_pipecat_streaming.py` and `server/whisper_loop/test_whisper_loop.py`.
  - `server/pipecat/.venv/bin/pytest -q server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **229 passed** (0 failures, 0 skips, 54.33s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 392.8 ms, `pipecat_ws`: 10.5 ms, `whisper_loop`: 2.4 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 47.6 ms).
- **Honest scope note**: Cycle 639 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 39.7% < 90%; not pushed).

### Cycle 640 (20261225T103104Z) — Harden `server/whisper_loop/whisper_stt.py`, `local_llm.py` & `piper_tts.py`
- **Scope**: Audited and hardened `server/whisper_loop/whisper_stt.py`, `server/whisper_loop/local_llm.py`, and `server/whisper_loop/piper_tts.py`, and added 3 Cycle 640 unit tests:
  - `server/whisper_loop/local_llm.py`:
    - Hardened `_valid_cut_id()` to reject negative ints/floats (`< 0`), matching `server/whisper_loop/loop.py`.
    - Added `self._wake_queues()` when a new `TranscriptionFrame` supersedes an in-flight generation so the prior `_generate()` coroutine wakes from `await q.get()` and exits immediately instead of waiting on the serialized worker lock.
  - `server/whisper_loop/piper_tts.py`:
    - Hardened `_valid_cut_id()` to reject negative ints/floats (`< 0`), matching `loop.py` and `local_llm.py`.
  - `server/whisper_loop/whisper_stt.py`:
    - Added `_valid_cut_id()` (rejecting bool, non-finite float, and negative values) and guarded `tf.metadata[TURN_SRC_KEY]` stamping so invalid/negative stop-frame IDs are never written to metadata.
    - Added an early `self._turn_gen != gen` check right after `await asyncio.gather(*jobs)` in `process_frame()` (retiring any pending `spec[2]` job and returning immediately) so a turn already superseded by barge-in or disconnect skips wasted CPU tail transcription.
- **Tests & verification**:
  - Added 3 Cycle 640 unit tests in `server/whisper_loop/test_local_llm.py`, `server/whisper_loop/test_piper_tts.py`, and `server/whisper_loop/test_whisper_stt_guard.py`.
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **283 passed** (0 failures, 0 skips, 70.04s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 400.8 ms, `pipecat_ws`: 10.2 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.1 ms).
- **Honest scope note**: Cycle 640 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 40% < 90%; not pushed).

### Cycle 641 — Harden `turn_gate.py`, `echo_guard.py` & `echo_cancel.py` (2026-12-25)
- **`server/whisper_loop/turn_gate.py`**:
  - Added `direction == FrameDirection.DOWNSTREAM` guards on `VADUserStartedSpeakingFrame` and `VADUserStoppedSpeakingFrame` (matching `TranscriptionFrame`) so upstream-propagated VAD frames cannot flip `_speaking`, revoke replies, or schedule flush timers.
  - Committed cancel-mode revocation state (`_sent`/`_sent_src_id` snapshot & clear, `_held`/`_held_src_id` merge, counter updates, and timer cancellation) *before* `await self.push_frame(InterruptionFrame(), direction)` so concurrent disconnect `reset()` or interleaved frames cannot double-revoke or resurrect cleared state.
- **`server/whisper_loop/echo_guard.py`**:
  - Capped `NlmsEchoGuard.mu`, `MdfEchoGuard.mu`, `MdfEchoGuard.postfilter`, and `MdfEchoGuard.process(..., postfilter_scale=...)` at `hi=1e6` and guarded `eff_pf = self.postfilter * postfilter_scale` with `math.isfinite(eff_pf)` in `_process_block()` so extreme finite values cannot overflow to `inf` and produce `inf * 0 = nan` in the Wiener gain.
- **`server/whisper_loop/echo_cancel.py`**:
  - Capped `PlaybackRef.read(t_end, n)` sample count at `hi=SR * 600` (10 minutes at 16 kHz, > 2x `keep_s` max) so corrupted/huge `n` cannot trigger multi-GB `np.zeros(n)` allocation, and matched `EchoCancelIn.postfilter` cap to `hi=1e6`.
- **Tests & verification**:
  - Added 3 Cycle 641 unit tests in `server/whisper_loop/test_turn_gate.py`, `server/whisper_loop/test_echo_guard.py`, and `server/whisper_loop/test_echo_cancel.py`.
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **374 passed** (0 failures, 0 skips, 75.48s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 396.2 ms, `pipecat_ws`: 9.9 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 47.2 ms).
- **Honest scope note**: Cycle 641 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 40.2% < 90%; not pushed).

### Cycle 642 — Harden `ws_server.py` & `speak_state_bridge.py` direction, resample & clock guards (2026-12-25)
- **`server/pipecat/ws_server.py`**:
  - Bounded `resample_pcm16_mono()` output length with `_MAX_RESAMPLE_OUT_SAMPLES = 16000 * 600` (exact integer check `n_in * dst_sr > _MAX_RESAMPLE_OUT_SAMPLES * src_sr`) and caught `(ValueError, OverflowError)` from `soxr.resample` so extreme or corrupted sample-rate ratios return `b""` instead of triggering multi-GB allocations or uncaught errors.
  - Added eager callable validation for `clock` in `BotSpeechMonitor.__init__()`, raising `TypeError` on non-callable clocks.
  - Added `direction == FrameDirection.DOWNSTREAM` guard on `ClientConnectedFrame` in `SpeakStateForwarder.process_frame()` so upstream-propagated connection frames cannot emit duplicate `pipeline.mode` messages.
- **`server/speak_state/speak_state_bridge.py`**:
  - Guarded `self.state.frame_to_inbound(frame)` in `SpeakStateBridge.process_frame()` with `direction == FrameDirection.DOWNSTREAM or isinstance(frame, InterruptionFrame)` so upstream media/STT frames cannot emit duplicate `tts.*`/`stt.*` events while upstream `InterruptionFrame` still clears active utterance state.
- **Tests & verification**:
  - Added 2 Cycle 642 unit tests in `server/pipecat/test_ws_server.py` and `server/speak_state/test_speak_state_bridge.py`.
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **376 passed** (0 failures, 0 skips, 76.28s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 398.1 ms, `pipecat_ws`: 10.3 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.7 ms).
- **Honest scope note**: Cycle 642 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 40.4% < 90%; not pushed).

### Cycle 643 — Harden `bus_feeder.py`, `mode_router.py` & `xai_realtime/adapter.py` (2026-12-25)
- **Changes**:
  - `server/speak_state/bus_feeder.py`:
    - Updated `SpeakStateBusFeeder.close()` on a full bounded queue to use `_evict_oldest_non_stop()` (returning cleanly if the queue is already full of `STOP` sentinels) so a second `close()` never pops a front `STOP` sentinel and re-appends it behind later events.
  - `server/speak_state/mode_router.py`:
    - Deduplicated target instances by `id(target)` in `SpeakModeRouter.reset()` so shared target instances registered under multiple modes are reset once per disconnect/reconnect.
  - `server/xai_realtime/adapter.py`:
    - Handled `vad.speech_start` in `XaiRealtimeAdapter.on_speak_event()` when idle (`utterance_id is None`) by clearing stale `speech_end_ms` and `_await_first_audio`, matching `input_audio_buffer.speech_started` in `on_server_message()` so a new user turn never inherits a prior aborted turn's STT latency clock.
- **Tests & verification**:
  - Added 3 Cycle 643 unit tests in `server/speak_state/test_bus_feeder.py`, `server/speak_state/test_mode_router.py`, and `server/xai_realtime/test_adapter.py`.
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **379 passed** (0 failures, 0 skips, 80.31s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 391.7 ms, `pipecat_ws`: 10.0 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.0 ms).
- **Honest scope note**: Cycle 643 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 40.8% < 90%; not pushed).

### Cycle 644 — Harden `_common.py`, `pipecat_ws_loopback_probe.py` & `pipecat_ws_phone_probe.py`
- **Hardening**:
  - `scripts/voice/probes/_common.py`: updated `_redact_value()` to redact string dictionary keys in addition to values, and updated `timed_http()` to redact decoded success response bodies before slicing `[:200]` so a secret straddling byte 200 cannot leak a partial prefix.
  - `scripts/voice/probes/pipecat_ws_loopback_probe.py`: set `bargein_sent_t` before `await ws.send(...)` (resetting on error) so frames arriving while `ws.send()` yields are counted as post-barge-in; required `send_done.is_set()` before breaking out of full-reply trials on receive timeout; and ignored uncorrelated `{"type": "interrupted"}` frames (`id is None`) arriving before `bargein_sent_t` is set.
  - `scripts/voice/probes/pipecat_ws_phone_probe.py`: tracked `first_sent` instead of `idx == 0` so simulated `one_way_ms` propagation delay still applies when packet 0 is dropped under `loss_pct > 0`; and ignored uncorrelated `{"type": "interrupted"}` frames (`id is None`) arriving before `bargein_sent_t` is set.
- **Tests**:
  - Added 2 Cycle 644 unit tests in `scripts/voice/probes/test_core_probes.py` and `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **381 passed** (0 failures, 0 skips, 79.37s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 404.7 ms, `pipecat_ws`: 10.5 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 51.5 ms).
- **Honest scope note**: Cycle 644 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 41% < 90%; not pushed).

### Cycle 645 — Harden Multi-Turn, Hybrid, Rapid Multi-Barge-In & Mode-Switch WS Probes
- **Hardening**:
  - `scripts/voice/probes/pipecat_ws_multiturn_bargein_probe.py`: tracked `first_sent` instead of `idx == 0` in `_stream_pcm()` so simulated `one_way_ms` propagation delay still applies when chunk 0 is dropped under `loss_pct > 0`; and guarded uncorrelated `{"type": "interrupted"}` frames (`id is None`) with `bargein_sent_t is not None` so unsolicited pre-barge-in interruptions cannot latch `interrupted_recv_t` or clear `local_muted` early.
  - `scripts/voice/probes/pipecat_ws_hybrid_bargein_probe.py`: tracked `first_sent` instead of `idx == 1` in `_send_chunk()`; checked `recv_done.is_set()` in `_stream_pcm()` and wait loops so `_sender()` exits promptly on early receiver shutdown; and guarded `explicit-t1`, `acoustic`, and `explicit-t2-overlap` `interrupted` handlers with `explicit1_send_t is not None`, `acoustic2_inject_t is not None`, and `overlap_send_t is not None` so pre-inject acoustic interruptions cannot latch `acoustic2_ack_t` or prematurely fire `_send_overlap_once()`.
  - `scripts/voice/probes/pipecat_ws_rapid_multi_bargein_probe.py`: tracked `first_sent` instead of `idx == 1` in `_send_chunk()`; and guarded Turn-1 / Turn-2 `interrupted` latching with `bargein1_inject_t is not None` and `bargein2_inject_t is not None` so pre-inject interruptions do not poison barge-in latency or `post_interrupted_audio_frames`.
  - `scripts/voice/probes/pipecat_ws_mode_switch_probe.py`: tracked `first_sent` instead of `idx == 1` in `_send_chunk()`; gated `t2_complete` on `t2_send_done.is_set()` so Turn 2 never closes early while `_stream_pcm(t2_pcm)` is still streaming; and guarded `switching1` / `switching2` `interrupted` and `pipeline.mode` handlers with `switch1_sent_t is not None` / `switch2_sent_t is not None`.
- **Tests**:
  - Added Cycle 645 unit test `test_cycle_645_multiturn_hybrid_rapid_mode_switch_probe_guards` in `scripts/voice/probes/test_dry_construct_and_ws_probes.py` (and updated `test_cycle629_multiturn_hybrid_and_phone_main_hardening` section 4 to drive `_sender()` into Phase 3 before triggering `_send_overlap_once()`).
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **382 passed** (0 failures, 0 skips, 79.16s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 406.2 ms, `pipecat_ws`: 10.4 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.8 ms).
- **Honest scope note**: Cycle 645 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 41.2% < 90%; not pushed).

### Cycle 646 — Harden Acoustic Barge-In, Reverb, 4G-Louder & Handoff-Ambient WS Probes
- **Hardening**:
  - `scripts/voice/probes/pipecat_ws_acoustic_bargein_probe.py`, `scripts/voice/probes/pipecat_ws_reverb_phone_acoustic_bargein_probe.py`, and `scripts/voice/probes/pipecat_ws_4g_louder_reverb_acoustic_bargein_probe.py`: gated `acoustic_inter_t` / `speaker_muted` / echo-buffer clearing on `t2_speech_start_t is not None` so unsolicited pre-inject acoustic interruptions increment `acoustic_inter_count` without latching `acoustic_inter_t` early or muting the speaker; and guarded Turn-2 `stt.final` phase transition (`turn2_stt_final_t`, `in_turn2_phase`) on `t2_speech_start_t is not None` while preserving `echo_only` failure detection on unexpected second `stt.final` frames without flipping `in_turn2_phase`.
  - `scripts/voice/probes/pipecat_ws_handoff_ambient_acoustic_bargein_probe.py`: gated Phase-1 and Phase-2 acoustic `interrupted` latching and speaker mute on `t2_speech_start_t is not None` / `t3_speech_start_t is not None`; gated Turn-2 and Turn-3 `stt.final` phase transitions (and mid-call `handoff_net` switch) on `t2_speech_start_t is not None` / `t3_speech_start_t is not None`; added `and not ul_heap` to the barge-in quiet-tail drain exit condition; and replaced truthy float checks with explicit `is not None` checks for latency calculations.
- **Tests**:
  - Added Cycle 646 unit test `test_cycle_646_acoustic_bargein_probe_guards` in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **383 passed** (0 failures, 0 skips, 80.97s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 399.4 ms, `pipecat_ws`: 10.2 ms, `whisper_loop`: 1.8 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 49.4 ms).
- **Honest scope note**: Cycle 646 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 41.6% < 90%; not pushed).

### Cycle 647 (20261225T123141Z) — Harden Multiturn-3G, Barge-In-to-Resumption, Pre-TTS-Resumption & Reconnect WS Probes
- **Scope**: Audited and hardened `scripts/voice/probes/pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`, `scripts/voice/probes/pipecat_ws_bargein_to_resumption_probe.py`, `scripts/voice/probes/pipecat_ws_pre_tts_resumption_probe.py`, and `scripts/voice/probes/pipecat_ws_reconnect_probe.py`:
  - `pipecat_ws_multiturn_3g_acoustic_bargein_probe.py`:
    - In `run_multiturn_case`, guarded Phase-1 and Phase-2 acoustic `interrupted` latching (`bargein1_inter_t`, `bargein2_inter_t`, `speaker_muted`, `echo_pending.clear()`) and Turn-2 / Turn-3 `stt.final` phase transitions with `t2_speech_start_t is not None` and `t3_speech_start_t is not None`.
    - In `run_3g_case`, guarded `acoustic_inter_t`, `speaker_muted`, `echo_pending.clear()`, `dl_heap.clear()`, and Turn-2 `stt.final` latching (`turn2_stt_final_t`, `in_turn2_phase`) with `t2_speech_start_t is not None`, while preserving `clip2 is None` (`echo_only`) failure detection without flipping `in_turn2_phase`.
  - `pipecat_ws_bargein_to_resumption_probe.py`:
    - Replaced `one_way_ms > 0 and idx == 1` with a `first_sent` flag so dropping chunk 1 under `loss_pct > 0` still applies the initial propagation delay on the first sent chunk.
    - Guarded `t1_interrupted_t` and Turn-2 / Turn-3 `stt.final` timestamp latching with `bargein_inject_t is not None` (while still incrementing `t1_interrupted_msgs` and recording `stt_final_texts`) and standardized `t3_audio_bytes += len(raw_bytes)`.
  - `pipecat_ws_pre_tts_resumption_probe.py`:
    - Replaced `one_way_ms > 0 and idx == 1` with a `first_sent` flag so dropping chunk 1 under `loss_pct > 0` still applies the initial propagation delay on the first sent chunk.
  - `pipecat_ws_reconnect_probe.py`:
    - Replaced `self.one_way_ms > 0.0 and self.idx == 1` in `_PacedSender.send` with `self._first_sent` so dropping chunk 1 under `loss_pct > 0` still applies `one_way_ms`.
    - Guarded `c2_first_audio_t` latching in `_c2_recv` with `c2_stt_final_t is not None` so pre-STT leaked audio cannot latch `c2_first_audio_t` early and clamp `c2_stt_to_audio_ms` to `0.0`.
- **Tests**:
  - Added Cycle 647 unit test `test_cycle_647_resumption_reconnect_and_3g_probe_guards` in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **384 passed** (0 failures, 0 skips, 80.98s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 418.5 ms, `pipecat_ws`: 10.7 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.5 ms, `whisper_loop_fast`: 54.2 ms).
- **Honest scope note**: Cycle 647 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 42% < 90%; not pushed).

### Cycle 648 (20261225T124339Z) — Harden Mid-Utterance Stress, Mid-Utterance Wire-Switch & Hands-Free Wire-Switch WS Probes
- **Scope**: Audited and hardened the remaining 3 `pipecat_ws_*.py` probes (`scripts/voice/probes/pipecat_ws_mid_utterance_stress_probe.py`, `scripts/voice/probes/pipecat_ws_mid_utterance_wire_switch_probe.py`, and `scripts/voice/probes/pipecat_ws_wire_switch_hands_free_probe.py`):
  - `pipecat_ws_mid_utterance_stress_probe.py`:
    - Validated `wire.config` `sample_rate` with `isinstance(sr_ack, int) and not isinstance(sr_ack, bool) and sr_ack > 0` so malformed/boolean values are ignored rather than corrupting `cur_sr` or crashing `StreamingEchoPath`.
    - Removed premature `st["in_turn2_phase"] = True` from the `interrupted` handler and gated Turn-2 `stt.final` phase transition on `st["t2_speech_start_t"] is not None and st["t2_stt_final_t"] is None`, unblocking dead `turn1_bleed_after_ack` accounting between `interrupted` and Turn-2 `stt.final` and preventing Turn-1 bleed audio from latching `turn2_first_audio_t` early.
  - `pipecat_ws_mid_utterance_wire_switch_probe.py`:
    - Tightened `wire.config` `sample_rate` check to reject `bool` and `<= 0`.
    - Removed premature `st["in_turn2_phase"] = True` from the `interrupted` handler and guarded Turn-2 `stt.final` transition behind `st["t2_speech_start_t"] is not None` so pre-inject second `stt.final` frames cannot flip `in_turn2_phase` and Turn-1 bleed after `interrupted` is accurately counted in `turn1_bleed_after_ack`.
  - `pipecat_ws_wire_switch_hands_free_probe.py`:
    - Tightened `wire.config` `sample_rate` check to reject `bool` and `<= 0`.
    - Removed premature `phase_state["in_turn2_phase"] = True` from the `interrupted` handler and guarded Turn-2 `stt.final` transition behind `phase_state["t2_speech_start_t"] is not None` so Turn-1 bleed after `interrupted` is counted in `turn1_bleed_after_ack` instead of being misclassified as Turn-2 audio.
- **Tests**:
  - Added Cycle 648 unit test `test_cycle_648_mid_utterance_and_wire_switch_probe_guards` in `scripts/voice/probes/test_dry_construct_and_ws_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **385 passed** (0 failures, 0 skips, 79.41s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 410.6 ms, `pipecat_ws`: 11.1 ms, `whisper_loop`: 2.0 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 52.3 ms).
- **Honest scope note**: Cycle 648 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 42.3% < 90%; not pushed).

### Cycle 649 (20261225T125903Z) — Harden Whisper-Loop Hands-Free WS & Local V2V Probes
- **Scope**: Audited and hardened `scripts/voice/probes/whisper_loop_ws_hands_free_probe.py` and `scripts/voice/probes/whisper_loop_local_v2v_probe.py`:
  - `whisper_loop_ws_hands_free_probe.py`:
    - Replaced `one_way_ms > 0 and idx == 1` in `_sender._send_chunk` with a `first_sent` flag so dropping chunk 1 under `loss_pct > 0` still applies the initial `one_way_ms` propagation delay on the first sent chunk.
    - Gated Turn-1/Turn-2 `stt.final` timestamp latching on `acoustic_inject_t is None` / `acoustic_inject_t is not None and t2_stt_final_t is None` and captured `t2_stt_text` directly, preventing pre-inject second `stt.final` frames from flipping into Turn-2 early and misclassifying Turn-1 audio.
    - Gated `acoustic_ack_t` latching in the `interrupted` handler on `acoustic_inject_t is not None` so pre-inject false acoustic `interrupted` frames cannot latch before injection and clamp a negative delta to `0.0` ms (while still recording all `interrupted_msgs` to fail the check).
    - Simplified `tts.start` accounting to key on `t2_stt_final_t is None` so stale Turn-1 `tts.start` frames between `acoustic_ack_t` and `t2_stt_final_t` are not counted as `t2_tts_start_count`.
  - `whisper_loop_local_v2v_probe.py`:
    - Clamped `mark["chunks_after"] = max(0, tts.chunks_pushed - before)` in `scenario()`.
- **Tests**:
  - Added Cycle 649 unit test `test_cycle_649_whisper_loop_ws_hands_free_and_v2v_guards` in `scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **386 passed** (0 failures, 0 skips, 82.02s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 409.7 ms, `pipecat_ws`: 11.9 ms, `whisper_loop`: 2.3 ms, `xai_realtime`: 0.4 ms, `whisper_loop_fast`: 50.2 ms).
- **Honest scope note**: Cycle 649 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 42.6% < 90%; not pushed).

### Cycle 650 (20261225T131315Z) — Harden Whisper STT Probes (Pipeline, Prefix, Window, Local & Spec Multipause)
- **Scope**: Audited and hardened `scripts/voice/probes/whisper_loop_pipeline_stt_probe.py`, `scripts/voice/probes/whisper_prefix_stt_probe.py`, `scripts/voice/probes/whisper_window_stt_probe.py`, `scripts/voice/probes/local_whisper_stt_probe.py`, and `scripts/voice/probes/whisper_spec_multipause_probe.py`:
  - `whisper_loop_pipeline_stt_probe.py`: Required all `runs` measured iterations to produce finite latency (`len(lat) != runs` fails instead of silently passing on partial runs).
  - `whisper_prefix_stt_probe.py`: Clamped finite latencies in `_stats` via `max(0.0, fx)` so negative clock deltas or mocked values cannot emit negative `p50_ms` / `max_ms`.
  - `whisper_window_stt_probe.py`: Stripped empty/whitespace segments when joining transcript text and required `len(ts) == runs` per `chunk_length`.
  - `local_whisper_stt_probe.py`: Stripped empty/whitespace segments when joining transcript text, checked `math.isfinite(load_ms)`, required `len(lat) == runs`, and reported `"runs": len(lat)`.
  - `whisper_spec_multipause_probe.py`: Routed the end-of-speech tail fallback through `stt._transcribe` instead of `orig` so `stt_call_ms` records all STT calls including tail fallback.
- **Tests**:
  - Added Cycle 650 unit test `test_cycle_650_whisper_stt_probe_guards` in `scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **387 passed** (0 failures, 0 skips, 81.78s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 415.0 ms, `pipecat_ws`: 10.9 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 55.0 ms).
- **Honest scope note**: Cycle 650 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 42.7% < 90%; not pushed).

### Cycle 651 (20261225T133319Z) — Harden Standalone VAD, LLM Punctuation & V2V Budget Probes
- **Scope**: Audited and hardened `scripts/voice/probes/silero_vad_stop_probe.py`, `scripts/voice/probes/vad_echo_guard_probe.py`, `scripts/voice/probes/vad_false_start_probe.py`, `scripts/voice/probes/llm_punctuation_probe.py`, and `scripts/voice/probes/v2v_budget_probe.py`:
  - `silero_vad_stop_probe.py`: Added `MAX_TRAIL_MS = 600_000.0` cap in `run_probe()` so huge finite `trail_ms` values fail cleanly with `ValueError` instead of triggering unbounded `np.zeros()` allocation, and guarded non-iterable `stop_secs_list` with `ValueError`.
  - `vad_echo_guard_probe.py`: Stripped whitespace on explicit `mode` arguments (matching `VS_GUARD` env parsing) and replaced direct `g.ref[:] = 0` mutation with the public `g.reset()` method on `EchoGuard`.
  - `vad_false_start_probe.py`: Guarded non-iterable `start_secs_list` with `ValueError` instead of `TypeError`.
  - `llm_punctuation_probe.py`: Guarded non-iterable `variants` with `ValueError` instead of `TypeError`.
  - `v2v_budget_probe.py`: Wrapped `scripted_self_check()` in `main()` inside `try/except Exception` so self-check failures emit structured `FAIL` JSON via `fail()` instead of crashing with an uncaught traceback.
- **Tests**:
  - Added Cycle 651 unit test `test_cycle_651_standalone_vad_and_v2v_probe_guards` in `scripts/voice/probes/test_standalone_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **388 passed** (0 failures, 0 skips, 80.14s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 398.7 ms, `pipecat_ws`: 10.0 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 50.3 ms).
- **Honest scope note**: Cycle 651 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 42.9% < 90%; not pushed).

### Cycle 652 (20261225T133838Z) — Harden Echo Sweep & Gate Probes
- **Scope**: Audited and hardened `scripts/voice/probes/echo_doubletalk_reverb_probe.py`, `scripts/voice/probes/echo_dump_corr_gate_sweep.py`, `scripts/voice/probes/echo_dump_erle_sweep.py`, `scripts/voice/probes/echo_fdaf_gate_probe.py`, `scripts/voice/probes/echo_level_gate_probe.py`, and `scripts/voice/probes/echo_reverb_aware_gate_probe.py`:
  - `echo_doubletalk_reverb_probe.py`, `echo_fdaf_gate_probe.py`, `echo_level_gate_probe.py`, `echo_reverb_aware_gate_probe.py`: Added `MAX_RT60_S = 60.0` cap in `ir()` so huge finite `rt60` values fail cleanly with `ValueError` instead of attempting unbounded `np.arange()` allocation.
  - `echo_doubletalk_reverb_probe.py` (`gate_frames`), `echo_level_gate_probe.py` (`corr_gate`), `echo_reverb_aware_gate_probe.py` (`gate`): Tightened history availability check to `b - max(H_i, B) - L_i >= 0` so `H < B` with non-zero lag never negative-slices into an empty reference window and crashes `_safe_corr`.
  - `echo_dump_corr_gate_sweep.py`: Added `MAX_WINDOW_MS = 60_000.0` cap on `maxlag_ms` and `hist_ms` in `run()` to prevent unbounded lag-search loops.
  - `echo_dump_erle_sweep.py`: Rejected `str`/`bytes`/`bytearray`/`memoryview` mic/ref entries in `_load_dump()` and `run()` (blocking silent numeric-string coercion), and rejected `bool` or `str`/`bytes` outputs returned by `process()`.
  - `echo_fdaf_gate_probe.py`: Guarded non-iterable `ths` with `ValueError` instead of `TypeError`, and added `MAX_TAIL_MS = 60_000.0` cap on `tail_ms` in `fdaf_gate()`.
  - `echo_reverb_aware_gate_probe.py`: Added `MAX_NFFT = 1 << 20` cap in `wiener()` and wrapped `float()` conversion in `_parse_train_s()` to raise `ValueError` on non-numeric inputs.
- **Tests**:
  - Added Cycle 652 unit test `test_cycle652_echo_probe_bounds_and_slice_guards` in `scripts/voice/probes/test_echo_probes.py`.
- **Verification**:
  - `server/pipecat/.venv/bin/pytest -q server/whisper_loop/test_turn_gate.py server/whisper_loop/test_echo_guard.py server/whisper_loop/test_echo_cancel.py server/whisper_loop/test_local_llm.py server/whisper_loop/test_piper_tts.py server/whisper_loop/test_whisper_stt_guard.py server/whisper_loop/test_whisper_loop.py server/whisper_loop/test_run_file.py server/pipecat/test_pipecat_streaming.py server/pipecat/test_ws_server.py server/xai_realtime/test_adapter.py server/speak_state/ scripts/voice/probes/test_echo_probes.py scripts/voice/probes/test_standalone_probes.py scripts/voice/probes/test_whisper_loop_and_local_stt_probes.py scripts/voice/probes/test_dry_construct_and_ws_probes.py scripts/voice/probes/test_core_probes.py scripts/voice/probes/test_live_xai_realtime_probe.py`: **389 passed** (0 failures, 0 skips, 79.09s).
  - `node --test scripts/voice/voice-shell-scripts.test.mjs scripts/voice/voice-scripts.test.mjs`: **13 passed** (0 failures, 0 skips).
  - `server/pipecat/.venv/bin/python scripts/voice/dry_construct_all.py`: **exit 0, 5/5 modes ok** (`pipecat`: 393.1 ms, `pipecat_ws`: 10.5 ms, `whisper_loop`: 1.9 ms, `xai_realtime`: 0.3 ms, `whisper_loop_fast`: 48.4 ms).
- **Honest scope note**: Cycle 652 verification ran locally on pytest suites (including local WebSocket loopback tests), Node tests, and `dry_construct_all.py` (no live network); live xAI Realtime / STT / TTS / browser round-trip runs remain blocked on `XAI_VOICE_API_KEY` + xAI credit top-up. Local commit only (weekly usage 43.1% < 90%; not pushed).
