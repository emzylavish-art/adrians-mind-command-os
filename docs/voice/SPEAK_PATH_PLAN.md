

## Cycle 929 (quiet-box rerun: spec vs rmv)
Probe A/B: 2 paired lanes only (to cut self-load), fresh offsets 32010-32030, shared_box, base.en, box load1 2.5-3.1. spec (SPEC_MS=120 PROMOTE=1) vs rmv (+ TAIL_MIN_VOICED_MS=60 + SPEC_RESUME_MIN_MS=60). Simulated network/room; real local CPU models. Script scripts/voice/probes/run_cycle929.sh; summary docs/voice/probe-runs/cycle929_summary.txt; raw JSON docs/voice/probe-runs/c929_json/.
  ok: spec 12/12, rmv 12/12. 0 false barge-ins.
  Spec hits per STT turn: spec 24/30, rmv 30/30 (misses 6 vs 0). "spec retire why=resumed": 6 vs 0.
  VAD-stop->first-audio (c925 extractor): spec p50 692 p90 1200 max 1472, 6 turns over 1 s; rmv p50 620 p90 776 max 896, 0 over 1 s.
  v2v p50 313 vs 310, p90 456 vs 402. WER t2 0.032 (7/9 exact) vs 0.079 (8/9 exact); t3 0.244 vs 0.178.
Repro of c928 seed 31176 (b1=None): seed = offset+156, so the right offset is 31020 (lane S), not 31170 (lane R ran seeds 31326-31328). Both ran under rmv on a quiet box: 4/4 ok each. Seed 31176 b1 105.94 ms, t2 v2v 297.65 ms, t3 364.14 ms. The c928 failure does not reproduce and looks like a load artefact.
Verdict: misses, ok, and the latency tail all pass the c928 stop condition. t2 mean WER is worse (0.032 -> 0.079, n=9; one bad transcript, exact-match is better 8/9 vs 7/9), so under the strict "WER no worse" rule rmv stays opt-in for one more run.
Next: a larger quiet 2-lane rerun (N=6, fresh offsets) to settle t2 WER. If t2 WER is no worse there, make rmv the default.
