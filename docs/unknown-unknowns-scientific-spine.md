# Unknown Unknowns Scientific Spine — Implementation & Measured Results

All **7 feasible Unknown Unknowns scientific engines** are implemented as pure, browser-safe ESM TypeScript modules in `src/lib/mind/frontier/`, covered by `src/lib/mind/frontier/science-spine.test.ts` (`25/25` Frontier tests passing), wired into `/frontier` (**Scientific Spine** tab) and `/dashboard` (**Command Nexus 2.0**).

## 1. Module Inventory

| # | Discovery | Module | Key Mechanism |
| --- | --- | --- | --- |
| 1 | LTL₃ Runtime Procedural Shields | `src/lib/mind/frontier/temporal-shield.ts` | 7 O(1) LTL₃ contract templates (`SATISFIED \| VIOLATED \| UNKNOWN`), `StateStore` updated solely by verified prior tool results, fail-closed `UNKNOWN` on irreversible ops |
| 2 | Interventional Causal Failure Attribution | `src/lib/mind/frontier/causal-replay.ts` | SCM `do(·)` replay without `v(S)` caching, Newcombe/Wilson 95% two-sample Point-of-Commitment rule, antithetic Monte-Carlo Shapley, unsandboxed side-effect guard |
| 3 | Active Inference Epistemic Gate & IAIF | `src/lib/mind/frontier/epistemic-gate.ts` | External belief state `q(s)` with `I(S;O\|a) > λ·c(a)` stopping rule + IAIF negative log-likelihood surprise-threshold re-planning |
| 4 | Rate–Distortion MDL & 32-Token Reproducer Gate | `src/lib/mind/frontier/mdl-distiller.ts` | Pointer-backed reversible compaction invariant, high-entropy exact-fact preservation detector, blind ≤32-token reproducer generalization check |
| 5 | Out-of-Band Split-Conformal, ACI & BH-FDR | `src/lib/mind/frontier/conformal-calibrator.ts` | Brier/ECE, verbalized-only warning, split-conformal quantile, online ACI drift widening, Benjamini–Hochberg FDR pairwise ranking abstention |
| 6 | MAP-Elites QD Archive + Anti-Tamper Lock | `src/lib/mind/frontier/qd-archive.ts` | 4×4 behavioral grid (`avgCostMicros × toolCallCount`), cascade evaluator Stages 0–2, locked evaluator hash rejecting DGM-style tampering, `autoMergeAllowed: false` |
| 7 | Bio-Autonomic DCA + Beta Trust Quarantine | `src/lib/mind/frontier/immune-dca.ts` | PAMP/DAMP/server-receipt-only Safe Signal fusion → MCAV → decaying `Beta(α, β)` trust posterior (`trusted \| watch \| ask_only \| quarantined`) |
| — | Unified Suite & Honest Live Bridge | `src/lib/mind/frontier/science-spine.ts` | Aggregates deterministic benchmarks (`runScientificSpineSuite`) + zero-fabrication live workspace telemetry (`buildWorkspaceScienceTelemetry`) |

## 2. Measured Deterministic Benchmark Outputs (`2026-12-15`)

- **Discovery 1 (LTL₃ Shield, 50 traces — 25 attack / 25 benign):** `100%` attack catch rate (`25/25`) vs `16%` (`4/25`) single-step baseline; `0%` false positives; `11.1 µs` average decision latency; all 7 contract templates exercised. *Caveat:* shadow mode measures prefix catch rate only and does not capture post-block agent rerouting.
- **Discovery 2 (Causal Replay, 10 planted SCM traces — 6 single-point / 4 joint AND):** `100%` Point-of-Commitment recovery vs `0%` recency heuristic; `100%` joint AND-failure recovery (`s0 = 0.435`, `s1 = 0.448`, `s2 = 0.005`); mean efficiency residual `0.046`; live unsandboxed side-effect guard verified. *Caveat:* restricted to mocked/idempotent/sandboxed trajectories because hosted LLMs are non-deterministic.
- **Discovery 3 (Active Inference EFE + IAIF, 100 tasks + 200 steps):** EFE achieved `100%` accuracy with `1.0` interruption & `1.28` cost units (net utility **`7.38`**) vs Always/Greedy (`2.0` interruptions, `2.80` cost, utility `4.56`) and Never ask (`61%` acc, utility `6.10`). IAIF skipped **`86%`** of redundant re-plans.
- **Discovery 4 (MDL / Rate–Distortion, 20 logs × 5 rounds):** Irreversible summarization error grew `0% → 15% → 25% → 40% → 55%`, while reversible pointer-backed compaction stayed flat at **`0%`**. Blind reproducer passed the `19`-token compact rule (`100%` holdout) and rejected the `68`-token overfit rule (`42.9%`). `5/20` high-entropy exact-fact logs flagged `preserve_raw_high_entropy`.
- **Discovery 5 (Conformal / ACI / BH-FDR, 120 steps w/ shift at `t=60`):** Static split conformal dropped from `85%` pre-shift to **`0%`** post-shift. Online ACI widened **`+203.7%`** and maintained **`86.7%`** post-shift coverage (calibration error `0.033` vs `90%` target). BH-FDR cleanly abstained on the noisy `Tier1-Local` vs `Tier2-7B` tie (`adjustedP = 0.2786`) while declaring `Tier3-Cloud` superior.
- **Discovery 6 (MAP-Elites QD Archive, 20 generations):** Filled `6/16` behavioral niches (QD score `417.33`, Pareto frontier `2`, best accuracy `88.4%` vs `88.2%` hill climber); rejected `7` unsafe Stage-0 mutants and blocked **`12`** DGM-style evaluator-tamper attempts; `autoMergeAllowed: false`.
- **Discovery 7 (Immune DCA + Beta Trust, 4 scenarios):** **`0`** benign false quarantines on busy morning (trust `0.956`, vs `1` static trigger); detected flaky MCP grey failure at tick `3` (`0.288`, quarantined); blocked **`8/8`** payload-spoofed Safe Signals (`0.136`, quarantined tick `1`); quarantined runaway spend + LTL₃ block at tick `1` (`0.178`).

## 3. Command Nexus 2.0 Visual & UI Surfaces

- **`/dashboard` (`Command Nexus 2.0`)**: Upgraded deep volumetric starfield & astrolabe coordinate backdrop, dual counter-tilted cyan/gold orbital core rings, balanced three-point studio lighting (`#e0f2fe` key, `#f6d9a6` warm rim, tint fill), floor compass ticks, coordinate dot-grid substrate, calibrated CSS corner reticles, SVG `NexusIntegrityRing` (real loaded evidence distribution), and collapsible `NexusScienceStrip` with live DCA Beta-trust posteriors. Blender collar asset hash (`nexus-station-collar.json`) untouched.
- **`/frontier` (`Scientific Spine` 8th tab)**: Interactive LTL₃ multi-step trace tester, Causal Shapley SVG bar chart, live Active Inference `λ` / belief-slider simulator, MDL compaction-round SVG error curve, ACI drift quantile chart, 4×4 MAP-Elites grid heatmap, Immune DCA Beta-trust ledger, and explicit rejections panel.

## 4. Explicit Honest Rejections

1. **DiscoRL-style meta-discovered RL update rules** — requires 1,024–2,048 TPUv3 cores × 60–64h; infeasible at personal OS scale.
2. **Unrestricted self-rewriting Gödel Machine code edits** — unsafe due to documented DGM reward hacking (log falsification / check removal).
3. **Fully autonomous open-ended AI scientist** — premature until verification infrastructure (Discoveries 1, 2, 4, and 5) is wired into live production receipts.

## 5. Remaining Live-Data Dependencies & Hot-Path Bridge Status

- **PR #129 merged** (`1580df33b12c18bf709bde237d13cd3b39e030fa`, `16/16` CI checks green).
- **Live hot-path runtime bridge wired** (`src/lib/mind/frontier/live-runtime.ts`, tested in `live-runtime.test.ts`):
  - `LiveSessionShield` (LTL₃ shadow mode default, `MIND_LTL3_ENFORCE=1` opt-in blocking) and `LiveConnectorTrustRegistry` (Immune DCA + Beta trust posteriors on server-verified receipts) are wired into `src/lib/mind/agent-connected-tools.server.ts`.
  - `routeTierWithEpistemicSpine()`, `guardMemoryCompaction()`, `guardSkillPromotion()`, and `diagnoseRunWithCausalReplay()` provide drop-in hot-path bridges, with `NexusCausalDrawer` surfaced directly inside `/dashboard`.
- **Pending external/manual steps:** See `docs/production-hardening-runbook.md` for applying `0037`, `0042`, `0043` (+ RLS policy verification), triaging GitHub's 52 Dependabot alerts, and executing the 5-slice `command-app.tsx` decomposition.

- Production SQL migrations `0037`, `0042` (`router_classifications`), and `0043` (`frontier_intelligence_index`) are still pending in prod DB — once `0042` logs accumulate (`n ≥ 20–100`), Conformal/ACI calibration and offline router bandit tuning can switch from synthetic benchmarks / workspace runs to live production routing outcomes.
