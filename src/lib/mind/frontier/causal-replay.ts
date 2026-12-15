/**
 * Discovery 2 — Interventional Causal Failure Attribution
 * (SCM do(·) Replay + Point-of-Commitment Rule + Antithetic Monte-Carlo Shapley).
 *
 * Implements the key findings from Causal Agent Replay (CAR, arXiv:2606.08275):
 * - NO caching of coalition values v(S), preserving genuine stochastic variance.
 * - Point-of-commitment rule: selects the LATEST step whose 95% intervention CI
 *   excludes zero (avoiding blaming an early irrelevant step that accidentally re-rolls
 *   a truly pivotal later step).
 * - Antithetic permutation pairing for budget-bounded Shapley credit assignment.
 * - Strict side-effect guard refusing replay on unsandboxed external side effects.
 */

export type InterventionKind = "do_resample" | "do_observation" | "do_policy";

export type CausalStep = {
  id: string;
  label: string;
  hasExternalSideEffects?: boolean;
  sandboxed?: boolean;
  originalFailed?: boolean;
};

export type CausalTraceSpec = {
  id: string;
  label: string;
  kind: "single_point" | "joint_and_failure";
  steps: CausalStep[];
  plantedPivotalStepIds: string[];
  /** Stochastic simulator returning outcome in [0, 1] (1 = success, 0 = failure) under active interventions. */
  simulate: (intervenedIndices: ReadonlySet<number>, rng: () => number, kind: InterventionKind) => number;
};

export type StepInterventionResult = {
  stepId: string;
  label: string;
  index: number;
  meanSuccess: number;
  deltaFromBaseline: number;
  ciLow: number;
  ciHigh: number;
  excludesZero: boolean;
  blockedForSideEffects: boolean;
};

export type CausalAttributionReport = {
  traceId: string;
  baselineSuccess: number;
  fullInterventionSuccess: number;
  stepResults: StepInterventionResult[];
  pointOfCommitmentStepId: string | null;
  shapleyShares: Array<{ stepId: string; label: string; phi: number }>;
  shapleySum: number;
  targetTotalEffect: number;
  efficiencyResidual: number;
  rolloutsExecuted: number;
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

/** Wilson score 95% confidence interval for a Bernoulli mean (or bounded [0,1] proportion). */
export function wilsonCi95(successes: number, trials: number): [number, number] {
  if (trials <= 0) return [0, 1];
  const z = 1.95996;
  const p = Math.max(0, Math.min(1, successes / trials));
  const denom = 1 + (z * z) / trials;
  const center = (p + (z * z) / (2 * trials)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * trials)) / trials)) / denom;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/** Side-effect replay safety guard: refuses unsandboxed external side effects. */
export function canSafelyReplayStep(step: CausalStep): boolean {
  return !step.hasExternalSideEffects || step.sandboxed === true;
}

function shuffled(arr: number[], rng: () => number): number[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function attributeCausalFailure(
  trace: CausalTraceSpec,
  options: {
    rolloutsPerCheck?: number;
    permutationPairs?: number;
    interventionKind?: InterventionKind;
    seed?: number;
  } = {},
): CausalAttributionReport {
  const K = Math.max(8, Math.min(200, Math.floor(options.rolloutsPerCheck ?? 40)));
  const pairs = Math.max(4, Math.min(60, Math.floor(options.permutationPairs ?? 18)));
  const kind = options.interventionKind ?? "do_policy";
  const rng = mulberry32(options.seed ?? 4207);
  const n = trace.steps.length;
  let rolloutsExecuted = 0;

  // Never cache v(S) across coalition evaluations (CAR stochastic variance invariant).
  const evalCoalition = (set: ReadonlySet<number>, kCount: number): number => {
    let sum = 0;
    for (let r = 0; r < kCount; r++) {
      sum += trace.simulate(set, rng, kind);
      rolloutsExecuted += 1;
    }
    return sum / kCount;
  };

  const replayableIndices = trace.steps
    .map((s, idx) => (canSafelyReplayStep(s) ? idx : -1))
    .filter((i) => i >= 0);

  const baselineSuccess = evalCoalition(new Set(), K);
  const fullInterventionSuccess = evalCoalition(new Set(replayableIndices), K);

  // Per-step marginal intervention test + Newcombe/Wilson 95% two-sample difference CI vs baseline.
  const [baseLo, baseHi] = wilsonCi95(baselineSuccess * K, K);
  const stepResults: StepInterventionResult[] = trace.steps.map((step, index) => {
    if (!canSafelyReplayStep(step)) {
      return {
        stepId: step.id,
        label: step.label,
        index,
        meanSuccess: baselineSuccess,
        deltaFromBaseline: 0,
        ciLow: 0,
        ciHigh: 0,
        excludesZero: false,
        blockedForSideEffects: true,
      };
    }
    const meanSuccess = evalCoalition(new Set([index]), K);
    const [rawLo, rawHi] = wilsonCi95(meanSuccess * K, K);
    const diff = meanSuccess - baselineSuccess;
    const ciLow = Math.round((diff - Math.sqrt((meanSuccess - rawLo) ** 2 + (baseHi - baselineSuccess) ** 2)) * 1000) / 1000;
    const ciHigh = Math.round((diff + Math.sqrt((rawHi - meanSuccess) ** 2 + (baselineSuccess - baseLo) ** 2)) * 1000) / 1000;
    return {
      stepId: step.id,
      label: step.label,
      index,
      meanSuccess: Math.round(meanSuccess * 1000) / 1000,
      deltaFromBaseline: Math.round(diff * 1000) / 1000,
      ciLow,
      ciHigh,
      excludesZero: ciLow > 0 || ciHigh < 0,
      blockedForSideEffects: false,
    };
  });

  // Point-of-commitment rule: LATEST step whose intervention CI excludes zero.
  const committed = stepResults.filter((r) => !r.blockedForSideEffects && r.excludesZero);
  const pointOfCommitmentStepId = committed.length > 0 ? committed[committed.length - 1].stepId : null;

  // Budget-bounded antithetic Monte-Carlo Shapley (no caching of v(S)).
  const totals = new Array<number>(n).fill(0);
  const permCount = pairs * 2;
  const coalitionK = Math.max(4, Math.floor(K / 4));

  for (let p = 0; p < pairs; p++) {
    const forward = shuffled(replayableIndices, rng);
    const reverse = [...forward].reverse();
    for (const order of [forward, reverse]) {
      const S = new Set<number>();
      let prevV = evalCoalition(S, coalitionK);
      for (const idx of order) {
        S.add(idx);
        const nextV = evalCoalition(S, coalitionK);
        totals[idx] += nextV - prevV;
        prevV = nextV;
      }
    }
  }

  const shapleyShares = trace.steps.map((s, i) => ({
    stepId: s.id,
    label: s.label,
    phi: Math.round((totals[i] / permCount) * 1000) / 1000,
  }));
  const shapleySum = Math.round(shapleyShares.reduce((acc, r) => acc + r.phi, 0) * 1000) / 1000;
  const targetTotalEffect = Math.round((fullInterventionSuccess - baselineSuccess) * 1000) / 1000;

  return {
    traceId: trace.id,
    baselineSuccess: Math.round(baselineSuccess * 1000) / 1000,
    fullInterventionSuccess: Math.round(fullInterventionSuccess * 1000) / 1000,
    stepResults,
    pointOfCommitmentStepId,
    shapleyShares,
    shapleySum,
    targetTotalEffect,
    efficiencyResidual: Math.round(Math.abs(shapleySum - targetTotalEffect) * 1000) / 1000,
    rolloutsExecuted,
  };
}

/** Construct 10 planted synthetic SCM failure traces (6 single-point + 4 joint AND-failures). */
export function buildCausalBenchmarkTraces(): CausalTraceSpec[] {
  const traces: CausalTraceSpec[] = [];
  for (let i = 0; i < 6; i++) {
    const pivotal = i % 2 === 0 ? 2 : 1; // intentionally NOT the last step (crash symptom is step 3)
    traces.push({
      id: `scm-single-${i}`,
      label: `Single-point decision bug (pivotal s${pivotal}, crash s3)`,
      kind: "single_point",
      steps: [
        { id: "s0", label: "Parse request" },
        { id: "s1", label: "Retrieve context" },
        { id: "s2", label: "Plan tool call" },
        { id: "s3", label: "Emit response (symptom)", originalFailed: true },
      ],
      plantedPivotalStepIds: [`s${pivotal}`],
      simulate: (set, rng) => {
        const fixed = set.has(pivotal);
        const p = fixed ? 0.92 : 0.06;
        return rng() < p ? 1 : 0;
      },
    });
  }
  for (let i = 0; i < 4; i++) {
    traces.push({
      id: `scm-joint-${i}`,
      label: "Joint AND-failure (both s0 AND s1 must be fixed)",
      kind: "joint_and_failure",
      steps: [
        { id: "s0", label: "EVE routing policy" },
        { id: "s1", label: "Research verifier" },
        { id: "s2", label: "Formatter (irrelevant)", originalFailed: true },
      ],
      plantedPivotalStepIds: ["s0", "s1"],
      simulate: (set, rng) => {
        const both = set.has(0) && set.has(1);
        const p = both ? 0.91 : 0.04;
        return rng() < p ? 1 : 0;
      },
    });
  }
  return traces;
}

export type CausalReplayExperiment = {
  tracesEvaluated: number;
  singlePointAccuracyPocPct: number;
  singlePointAccuracyRecencyPct: number;
  jointAndShapleyAccuracyPct: number;
  meanEfficiencyResidual: number;
  sampleJointReport: CausalAttributionReport;
  sampleSingleReport: CausalAttributionReport;
  sideEffectGuardVerified: boolean;
  caveat: string;
};

export function runCausalReplayExperiment(): CausalReplayExperiment {
  const traces = buildCausalBenchmarkTraces();
  let singleTotal = 0;
  let singlePocHit = 0;
  let singleRecencyHit = 0;
  let jointTotal = 0;
  let jointShapleyHit = 0;
  let residualSum = 0;
  let sampleSingleReport: CausalAttributionReport | null = null;
  let sampleJointReport: CausalAttributionReport | null = null;

  for (let i = 0; i < traces.length; i++) {
    const t = traces[i];
    const report = attributeCausalFailure(t, { rolloutsPerCheck: 48, permutationPairs: 16, seed: 1000 + i * 37 });
    residualSum += report.efficiencyResidual;

    if (t.kind === "single_point") {
      singleTotal += 1;
      if (report.pointOfCommitmentStepId && t.plantedPivotalStepIds.includes(report.pointOfCommitmentStepId)) {
        singlePocHit += 1;
      }
      const lastStepId = t.steps[t.steps.length - 1].id;
      if (t.plantedPivotalStepIds.includes(lastStepId)) singleRecencyHit += 1;
      if (!sampleSingleReport) sampleSingleReport = report;
    } else {
      jointTotal += 1;
      const topTwo = [...report.shapleyShares].sort((a, b) => b.phi - a.phi).slice(0, 2).map((r) => r.stepId).sort();
      const planted = [...t.plantedPivotalStepIds].sort();
      if (topTwo[0] === planted[0] && topTwo[1] === planted[1]) jointShapleyHit += 1;
      if (!sampleJointReport) sampleJointReport = report;
    }
  }

  // Verify live side-effect guard refuses unsandboxed external calls.
  const guardReport = attributeCausalFailure(
    {
      id: "side-effect-test",
      label: "Live transfer",
      kind: "single_point",
      steps: [{ id: "tx", label: "Bank wire", hasExternalSideEffects: true, sandboxed: false }],
      plantedPivotalStepIds: ["tx"],
      simulate: () => 0,
    },
    { rolloutsPerCheck: 8, permutationPairs: 4 },
  );

  return {
    tracesEvaluated: traces.length,
    singlePointAccuracyPocPct: Math.round((singlePocHit / Math.max(1, singleTotal)) * 1000) / 10,
    singlePointAccuracyRecencyPct: Math.round((singleRecencyHit / Math.max(1, singleTotal)) * 1000) / 10,
    jointAndShapleyAccuracyPct: Math.round((jointShapleyHit / Math.max(1, jointTotal)) * 1000) / 10,
    meanEfficiencyResidual: Math.round((residualSum / traces.length) * 1000) / 1000,
    sampleSingleReport: sampleSingleReport!,
    sampleJointReport: sampleJointReport!,
    sideEffectGuardVerified: guardReport.stepResults[0]?.blockedForSideEffects === true,
    caveat: "Hosted LLMs are non-deterministic; replay is restricted to mocked/idempotent/sandboxed trajectories.",
  };
}
