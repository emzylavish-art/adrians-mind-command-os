

## Cycle 929 (quiet-box rerun: spec vs rmv)
Probe A/B: 2 paired lanes only (to cut self-load), fresh offsets 32010-32030, shared_box, base.en, box load1 2.5-3.1. spec (SPEC_MS=120 PROMOTE=1) vs rmv (+ TAIL_MIN_VOICED_MS=60 + SPEC_RESUME_MIN_MS=60). Simulated network/room; real local CPU models. Script scripts/voice/probes/run_cycle929.sh; summary docs/voice/probe-runs/cycle929_summary.txt; raw JSON docs/voice/probe-runs/c929_json/.
  ok: spec 12/12, rmv 12/12. 0 false barge-ins.
  Spec hits per STT turn: spec 24/30, rmv 30/30 (misses 6 vs 0). "spec retire why=resumed": 6 vs 0.
  VAD-stop->first-audio (c925 extractor): spec p50 692 p90 1200 max 1472, 6 turns over 1 s; rmv p50 620 p90 776 max 896, 0 over 1 s.
  v2v p50 313 vs 310, p90 456 vs 402. WER t2 0.032 (7/9 exact) vs 0.079 (8/9 exact); t3 0.244 vs 0.178.
Repro of c928 seed 31176 (b1=None): seed = offset+156, so the right offset is 31020 (lane S), not 31170 (lane R ran seeds 31326-31328). Both ran under rmv on a quiet box: 4/4 ok each. Seed 31176 b1 105.94 ms, t2 v2v 297.65 ms, t3 364.14 ms. The c928 failure does not reproduce and looks like a load artefact.
Verdict: misses, ok, and the latency tail all pass the c928 stop condition. t2 mean WER is worse (0.032 -> 0.079, n=9; one bad transcript, exact-match is better 8/9 vs 7/9), so under the strict "WER no worse" rule rmv stays opt-in for one more run.
Next: a larger quiet 2-lane rerun (N=6, fresh offsets) to settle t2 WER. If t2 WER is no worse there, make rmv the default.

## Cycle 930 (N=6 quiet rerun; rmv promoted into the "accurate" profile)
Probe A/B: 2 paired lanes, N=6, fresh offsets 33010-33060, shared_box, base.en, load1 1.4-4.4 (r1 started at 7.0 from an outside process). spec vs rmv as in c929. Simulated network/room; real local CPU models. Script scripts/voice/probes/run_cycle930.sh; summary docs/voice/probe-runs/cycle930_summary.txt; raw JSON docs/voice/probe-runs/c930_json/.
  ok 24/24 both. 0 false barge-ins. Spec hits 48/60 vs 59/60; why=resumed 12 vs 1.
  VAD-stop->first-audio: spec p50 577 p90 1159 max 1298, over 1 s 10; rmv p50 552 p90 807 max 1140, over 1 s 2.
  v2v p50 288 vs 297, p90 344 vs 372.
  WER t2 0.048 (14/18 exact) vs 0.008 (17/18 exact). t3 0.267 vs 0.367: the same sentence with base.en word noise ("am I" / "America(ns)"), and its direction flips run to run (c929 t3 0.244 vs 0.178).
Verdict: the c929 stop condition (t2 WER no worse at N=6) is met. VS_WHISPER_SPEC_TAIL_MIN_VOICED_MS=60 and VS_WHISPER_SPEC_RESUME_MIN_MS=60 now ship in the "accurate" profile (server/whisper_loop/loop_profile.py), the profile that already carries SPEC_MS=120 + PROMOTE. Explicit env still wins (0 = old behaviour). Test test_cycle930_accurate_profile_spec_hold added. whisper_loop suite 304 passed.
Next: watch t3 WER on later runs; then the next speak-path gap.
