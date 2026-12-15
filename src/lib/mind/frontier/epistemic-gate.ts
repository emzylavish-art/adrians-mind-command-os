/**
 * Discovery 3 — Active Inference Epistemic Stopping & Intermittent Active Inference (IAIF).
 *
 * Implements the explicit external belief-state stopping rule from UC Davis / TUM (arXiv:2608.19202):
 *   Clarify / retrieve / probe iff expected entropy reduction I(S; O | a) > lambda * c(a)
 *   (under deterministic observations, H(q_t(o | a)) > lambda * c(a)),
 * keeping q(s) outside the LLM so uncertainty gating stays invariant across model swaps.
 *
 * Also provides IAIF surprise-threshold re-planning (Entropy 2026):
 *   Skip expensive re-planning when negative log-likelihood surprise -log2 p(obs) <= threshold.
 */

export type LatentSlot = {
  id: string;
  label: string;
  /** Probability distribution over candidate slot values (auto-normalized). */
  probs: number[];
  /** Relative consequence weight if this slot is guessed wrong. */
  impactWeight: number;
  /** Cost in normalized interruption/token units to clarify or retrieve this slot. */
  queryCost: number;
  /** Whether a cheap deterministic retrieval tool can resolve this slot without bothering the owner. */
  retrievable?: boolean;
};

export type EpistemicAction =
  | { kind: "act"; slotId: null; expectedInfoGainBits: 0; cost: 0; netEfeScore: number; reason: string }
  | { kind: "clarify"; slotId: string; expectedInfoGainBits: number; weightedInfoGain: number; cost: number; threshold: number; netEfeScore: number; reason: string }
  | { kind: "retrieve"; slotId: string; expectedInfoGainBits: number; weightedInfoGain: number; cost: number; threshold: number; netEfeScore: number; reason: string };

export type EpistemicGateResult = {
  totalEntropyBits: number;
  maxPosteriorConfidence: number;
  recommended: EpistemicAction;
  candidates: EpistemicAction[];
};

export function normalizeDistribution(probs: readonly number[]): number[] {
  const clean = probs.map((p) => (Number.isFinite(p) && p > 0 ? p : 0));
  const sum = clean.reduce((a, b) => a + b, 0);
  if (sum <= 0) return clean.length > 0 ? clean.map(() => 1 / clean.length) : [];
  return clean.map((p) => p / sum);
}

/** Shannon entropy H(q) in bits. */
export function shannonEntropyBits(probs: readonly number[]): number {
  const q = normalizeDistribution(probs);
  let h = 0;
  for (const p of q) {
    if (p > 1e-12) h -= p * Math.log2(p);
  }
  return Math.max(0, h);
}

/**
 * Evaluate exact mutual information / entropy reduction per unit cost across latent task slots.
 * Under deterministic slot observation, I(S; O | a) = H(q_t(o | a)).
 */
export function evaluateEpistemicGate(
  slots: readonly LatentSlot[],
  options: { lambda?: number; retrievalCostDiscount?: number } = {},
): EpistemicGateResult {
  const lambda = typeof options.lambda === "number" && Number.isFinite(options.lambda) && options.lambda >= 0 ? options.lambda : 0.75;
  const retrievalDiscount = typeof options.retrievalCostDiscount === "number" && Number.isFinite(options.retrievalCostDiscount)
    ? Math.max(0.05, Math.min(1, options.retrievalCostDiscount))
    : 0.35;

  let totalEntropyBits = 0;
  let minTopConfidence = 1;
  const candidates: EpistemicAction[] = [];

  for (const slot of slots) {
    const q = normalizeDistribution(slot.probs);
    const h = shannonEntropyBits(q);
    totalEntropyBits += h;
    const topP = q.length > 0 ? Math.max(...q) : 1;
    if (topP < minTopConfidence) minTopConfidence = topP;

    const weightedGain = h * (Number.isFinite(slot.impactWeight) && slot.impactWeight > 0 ? slot.impactWeight : 1);
    const effCost = Math.max(0.05, (Number.isFinite(slot.queryCost) && slot.queryCost > 0 ? slot.queryCost : 1) * (slot.retrievable ? retrievalDiscount : 1));
    const threshold = lambda * effCost;
    const netEfeScore = weightedGain - threshold;

    candidates.push({
      kind: slot.retrievable ? "retrieve" : "clarify",
      slotId: slot.id,
      expectedInfoGainBits: Math.round(h * 1000) / 1000,
      weightedInfoGain: Math.round(weightedGain * 1000) / 1000,
      cost: Math.round(effCost * 1000) / 1000,
      threshold: Math.round(threshold * 1000) / 1000,
      netEfeScore: Math.round(netEfeScore * 1000) / 1000,
      reason: netEfeScore > 0
        ? `H=${h.toFixed(2)}b weighted=${weightedGain.toFixed(2)} > λ·c=${threshold.toFixed(2)}`
        : `H=${h.toFixed(2)}b weighted=${weightedGain.toFixed(2)} ≤ λ·c=${threshold.toFixed(2)} (skip)`,
    });
  }

  candidates.sort((a, b) => b.netEfeScore - a.netEfeScore);
  const bestProbe = candidates[0];
  const actAction: EpistemicAction = {
    kind: "act",
    slotId: null,
    expectedInfoGainBits: 0,
    cost: 0,
    netEfeScore: 0,
    reason: candidates.length === 0
      ? "No unresolved latent task slots."
      : `All remaining slot probes fall below λ·c(a) (λ=${lambda}); act immediately.`,
  };

  const recommended = bestProbe && bestProbe.netEfeScore > 0 ? bestProbe : actAction;
  return {
    totalEntropyBits: Math.round(totalEntropyBits * 1000) / 1000,
    maxPosteriorConfidence: Math.round(minTopConfidence * 1000) / 1000,
    recommended,
    candidates: [...candidates, actAction],
  };
}

/**
 * Intermittent Active Inference (IAIF): compute negative log-likelihood surprise
 * of an observation under the prior prediction, and re-plan only on threshold breach.
 */
export function shouldReplanIaif(
  predictedDistribution: readonly number[],
  observedIndex: number,
  surpriseThresholdBits = 1.5,
): { replan: boolean; surpriseBits: number; thresholdBits: number } {
  const q = normalizeDistribution(predictedDistribution);
  const p = observedIndex >= 0 && observedIndex < q.length ? q[observedIndex] : 0;
  const surpriseBits = p > 1e-6 ? -Math.log2(p) : 20;
  return {
    replan: surpriseBits > surpriseThresholdBits,
    surpriseBits: Math.round(surpriseBits * 1000) / 1000,
    thresholdBits: surpriseThresholdBits,
  };
}

export type PolicyBenchmarkMetrics = {
  policy: string;
  accuracyPct: number;
  avgInterruptions: number;
  avgCostUnits: number;
  netUtility: number;
};

export type EpistemicGateExperiment = {
  tasksSimulated: number;
  lambda: number;
  policies: PolicyBenchmarkMetrics[];
  iaifStepsEvaluated: number;
  iaifReplanCount: number;
  iaifReplanSavedPct: number;
  sampleDecision: EpistemicGateResult;
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Replay 100 underspecified task specs comparing 4 policies + IAIF open-loop savings. */
export function runEpistemicGateExperiment(): EpistemicGateExperiment {
  const rng = mulberry32(8192);
  const tasksSimulated = 100;
  const lambda = 0.75;

  const evalPolicy = (name: string, mode: "never" | "always" | "greedy" | "efe"): PolicyBenchmarkMetrics => {
    let correct = 0;
    let interruptions = 0;
    let totalCost = 0;

    for (let t = 0; t < tasksSimulated; t++) {
      // 3 slots: target (high impact, uncertain), style (low impact, uncertain), scope (retrievable)
      const highAmbig = rng() > 0.45;
      const targetP = highAmbig ? [0.42, 0.33, 0.25] : [0.92, 0.05, 0.03];
      const styleP = [0.55, 0.45];
      const scopeP = [0.5, 0.5];
      const slots: LatentSlot[] = [
        { id: "target", label: "Target project/recipient", probs: targetP, impactWeight: 2.2, queryCost: 1.0, retrievable: false },
        { id: "style", label: "Formatting preference", probs: styleP, impactWeight: 0.35, queryCost: 1.0, retrievable: false },
        { id: "scope", label: "Workspace context", probs: scopeP, impactWeight: 1.1, queryCost: 0.8, retrievable: true },
      ];

      const resolved = new Set<string>();
      if (mode === "always") {
        for (const s of slots) {
          resolved.add(s.id);
          totalCost += s.queryCost;
          if (!s.retrievable) interruptions += 1;
        }
      } else if (mode === "greedy") {
        // Greedy LLM asks all ambiguous slots regardless of impact/cost.
        for (const s of slots) {
          if (shannonEntropyBits(s.probs) > 0.25) {
            resolved.add(s.id);
            totalCost += s.queryCost;
            if (!s.retrievable) interruptions += 1;
          }
        }
      } else if (mode === "efe") {
        for (let step = 0; step < slots.length; step++) {
          const remaining = slots.filter((s) => !resolved.has(s.id));
          const gate = evaluateEpistemicGate(remaining, { lambda });
          if (gate.recommended.kind === "act" || !gate.recommended.slotId) break;
          resolved.add(gate.recommended.slotId);
          totalCost += gate.recommended.cost;
          if (gate.recommended.kind === "clarify") interruptions += 1;
        }
      }

      // Probability task executes correctly: high-impact slot matters heavily; low-impact style doesn't break correctness.
      const pTarget = resolved.has("target") ? 1 : targetP[0];
      const pScope = resolved.has("scope") ? 1 : scopeP[0];
      const success = pTarget * (0.65 + 0.35 * pScope) > 0.65 || rng() < pTarget * (0.65 + 0.35 * pScope);
      if (success) correct += 1;
    }

    // Recompute clean utility per task.
    const acc = correct / tasksSimulated;
    const avgInt = interruptions / tasksSimulated;
    const avgCost = totalCost / tasksSimulated;
    const netUtility = Math.round((acc * 10 - avgInt * 1.6 - avgCost * 0.8) * 100) / 100;

    return {
      policy: name,
      accuracyPct: Math.round(acc * 1000) / 10,
      avgInterruptions: Math.round(avgInt * 100) / 100,
      avgCostUnits: Math.round(avgCost * 100) / 100,
      netUtility,
    };
  };

  // IAIF test: 200 sequential observations, 85% predictable, 15% surprising regime shifts.
  const iaifRng = mulberry32(9911);
  const iaifStepsEvaluated = 200;
  let iaifReplanCount = 0;
  for (let i = 0; i < iaifStepsEvaluated; i++) {
    const surprise = iaifRng() < 0.15;
    const obs = surprise ? 2 : 0;
    if (shouldReplanIaif([0.82, 0.14, 0.04], obs, 1.5).replan) iaifReplanCount += 1;
  }

  const sampleDecision = evaluateEpistemicGate([
    { id: "target", label: "Target project/recipient", probs: [0.42, 0.33, 0.25], impactWeight: 2.2, queryCost: 1.0, retrievable: false },
    { id: "style", label: "Tone/format", probs: [0.58, 0.42], impactWeight: 0.35, queryCost: 1.0, retrievable: false },
    { id: "context", label: "Repo status", probs: [0.5, 0.5], impactWeight: 1.1, queryCost: 0.8, retrievable: true },
  ], { lambda });

  return {
    tasksSimulated,
    lambda,
    policies: [
      evalPolicy("Never ask", "never"),
      evalPolicy("Always clarify", "always"),
      evalPolicy("Greedy LLM clarify", "greedy"),
      evalPolicy("EFE H(q) > λ·c(a)", "efe"),
    ],
    iaifStepsEvaluated,
    iaifReplanCount,
    iaifReplanSavedPct: Math.round(((iaifStepsEvaluated - iaifReplanCount) / iaifStepsEvaluated) * 1000) / 10,
    sampleDecision,
  };
}
