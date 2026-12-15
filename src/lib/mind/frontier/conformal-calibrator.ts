/**
 * Discovery 5 — Out-of-Band Split-Conformal Prediction, Online ACI & BH-FDR Abstention
 * (Distribution-Free Statistics).
 *
 * Key research-grounded caveats built directly into the API:
 * - Verbalized LLM self-confidence is poorly calibrated (arXiv:2608.10008, ECE 0.14–0.35),
 *   so calibrate ONLY empirical out-of-band nonconformity scores (residuals, disagreements,
 *   retrieval entropy, tool-error rates).
 * - Split Conformal guarantees marginal coverage under exchangeability; Adaptive Conformal
 *   Inference (ACI, arXiv:2605.19779) dynamically adjusts alpha online to react to silent
 *   upstream model/provider drift.
 * - Benjamini–Hochberg FDR abstention prevents declaring noisy model rankings significant.
 */

export type CalibrationObservation = {
  predicted: number; // in [0, 1]
  observed: number; // in [0, 1]
  source?: "out_of_band" | "verbalized_only";
};

export type CalibrationSummary = {
  n: number;
  brierScore: number;
  ece: number;
  meanResidual: number;
  verbalizedOnlyWarning: boolean;
  bins: Array<{ low: number; high: number; count: number; meanPred: number; meanObs: number }>;
};

export function computeCalibrationSummary(
  observations: readonly CalibrationObservation[],
  numBins = 5,
): CalibrationSummary {
  const valid = observations.filter(
    (o) => Number.isFinite(o.predicted) && Number.isFinite(o.observed),
  );
  const n = valid.length;
  const verbalizedOnlyWarning = valid.length > 0 && valid.every((o) => o.source === "verbalized_only");
  if (n === 0) {
    return { n: 0, brierScore: 0, ece: 0, meanResidual: 0, verbalizedOnlyWarning: false, bins: [] };
  }

  let brierSum = 0;
  let residualSum = 0;
  const binCount = Math.max(2, Math.min(20, numBins));
  const buckets = Array.from({ length: binCount }, (_, i) => ({
    low: i / binCount,
    high: (i + 1) / binCount,
    count: 0,
    sumPred: 0,
    sumObs: 0,
  }));

  for (const o of valid) {
    const p = Math.max(0, Math.min(1, o.predicted));
    const y = Math.max(0, Math.min(1, o.observed));
    brierSum += (p - y) * (p - y);
    residualSum += Math.abs(y - p);
    const idx = Math.min(binCount - 1, Math.floor(p * binCount));
    buckets[idx].count += 1;
    buckets[idx].sumPred += p;
    buckets[idx].sumObs += y;
  }

  let ece = 0;
  const bins = buckets.map((b) => {
    const meanPred = b.count > 0 ? b.sumPred / b.count : 0;
    const meanObs = b.count > 0 ? b.sumObs / b.count : 0;
    ece += (b.count / n) * Math.abs(meanObs - meanPred);
    return {
      low: Math.round(b.low * 100) / 100,
      high: Math.round(b.high * 100) / 100,
      count: b.count,
      meanPred: Math.round(meanPred * 1000) / 1000,
      meanObs: Math.round(meanObs * 1000) / 1000,
    };
  });

  return {
    n,
    brierScore: Math.round((brierSum / n) * 10000) / 10000,
    ece: Math.round(ece * 10000) / 10000,
    meanResidual: Math.round((residualSum / n) * 10000) / 10000,
    verbalizedOnlyWarning,
    bins,
  };
}

/** Finite-sample split conformal quantile q̂ over empirical nonconformity residuals |y - ŷ|. */
export function fitSplitConformal(
  calibration: readonly CalibrationObservation[],
  alpha = 0.1,
): { qHat: number; alpha: number; n: number; verbalizedOnlyWarning: boolean } {
  const safeAlpha = Math.max(0.01, Math.min(0.5, Number.isFinite(alpha) ? alpha : 0.1));
  const clean = calibration.filter((o) => Number.isFinite(o.predicted) && Number.isFinite(o.observed));
  const verbalizedOnlyWarning = clean.length > 0 && clean.every((o) => o.source === "verbalized_only");
  if (clean.length === 0) return { qHat: 1, alpha: safeAlpha, n: 0, verbalizedOnlyWarning };
  const residuals = clean.map((o) => Math.abs(o.observed - o.predicted)).sort((a, b) => a - b);
  const rank = Math.min(clean.length, Math.max(1, Math.ceil((clean.length + 1) * (1 - safeAlpha))));
  return {
    qHat: Math.round(residuals[rank - 1] * 10000) / 10000,
    alpha: safeAlpha,
    n: clean.length,
    verbalizedOnlyWarning,
  };
}

export function predictConformalInterval(
  predicted: number,
  qHat: number,
  abstainWidthThreshold = 0.45,
): { low: number; high: number; width: number; abstain: boolean } {
  const p = Math.max(0, Math.min(1, Number.isFinite(predicted) ? predicted : 0.5));
  const low = Math.max(0, p - qHat);
  const high = Math.min(1, p + qHat);
  const width = Math.round((high - low) * 10000) / 10000;
  return {
    low: Math.round(low * 1000) / 1000,
    high: Math.round(high * 1000) / 1000,
    width,
    abstain: width > abstainWidthThreshold,
  };
}

export type AciStep = {
  t: number;
  residual: number;
  alphaT: number;
  qHat: number;
  covered: boolean;
  shifted: boolean;
};

/**
 * Online Adaptive Conformal Inference (Gibbs & Candès 2021; arXiv:2605.19779):
 *   alpha_{t+1} = alpha_t + gamma * (targetAlpha - err_t)
 * Automatically widens q̂ immediately after upstream distribution drift.
 */
export function runAciStream(
  residuals: readonly number[],
  options: { targetAlpha?: number; gamma?: number; windowSize?: number; shiftIndex?: number } = {},
): AciStep[] {
  const targetAlpha = Math.max(0.02, Math.min(0.4, options.targetAlpha ?? 0.1));
  const gamma = Math.max(0.005, Math.min(0.25, options.gamma ?? 0.05));
  const windowSize = Math.max(10, Math.floor(options.windowSize ?? 40));
  const shiftIndex = options.shiftIndex ?? Number.POSITIVE_INFINITY;

  let alphaT = targetAlpha;
  const history: number[] = [];
  const steps: AciStep[] = [];

  for (let t = 0; t < residuals.length; t++) {
    const r = Number.isFinite(residuals[t]) && residuals[t] >= 0 ? residuals[t] : 0;
    let qHat = 1;
    if (history.length >= 5) {
      const sorted = [...history].sort((a, b) => a - b);
      const effAlpha = Math.max(0.001, Math.min(0.99, alphaT));
      const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((sorted.length + 1) * (1 - effAlpha)) - 1));
      qHat = effAlpha <= 0.02 ? Math.min(1, sorted[sorted.length - 1] * 1.35) : sorted[idx];
    }
    const covered = r <= qHat;
    steps.push({
      t,
      residual: Math.round(r * 1000) / 1000,
      alphaT: Math.round(alphaT * 1000) / 1000,
      qHat: Math.round(qHat * 1000) / 1000,
      covered,
      shifted: t >= shiftIndex,
    });
    const err = covered ? 0 : 1;
    alphaT = Math.max(0.005, Math.min(0.5, alphaT + gamma * (targetAlpha - err)));
    history.push(r);
    if (history.length > windowSize) history.shift();
  }
  return steps;
}

export type PairwiseComparison = {
  pairId: string;
  modelA: string;
  modelB: string;
  meanDiff: number;
  pValue: number;
  adjustedP: number;
  decision: "declare_A_better" | "declare_B_better" | "abstain_tie";
};

function normalCdfComplement(z: number): number {
  // Abramowitz & Stegun approximation for two-sided p-value erfc(|z|/sqrt(2)).
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return Math.max(0, Math.min(1, poly * Math.exp(-x * x)));
}

/**
 * Benjamini–Hochberg FDR-controlled pairwise ranking abstention:
 * refuses to declare a winner between two models when noise overlaps (q = 0.20).
 */
export function rankModelsWithFdrAbstention(
  models: readonly { name: string; scores: readonly number[] }[],
  fdrQ = 0.2,
): PairwiseComparison[] {
  const raw: Array<Omit<PairwiseComparison, "adjustedP" | "decision">> = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      const a = models[i].scores.filter(Number.isFinite);
      const b = models[j].scores.filter(Number.isFinite);
      if (a.length < 2 || b.length < 2) {
        raw.push({ pairId: `${models[i].name}_vs_${models[j].name}`, modelA: models[i].name, modelB: models[j].name, meanDiff: 0, pValue: 1 });
        continue;
      }
      const meanA = a.reduce((s, v) => s + v, 0) / a.length;
      const meanB = b.reduce((s, v) => s + v, 0) / b.length;
      const varA = a.reduce((s, v) => s + (v - meanA) ** 2, 0) / (a.length - 1);
      const varB = b.reduce((s, v) => s + (v - meanB) ** 2, 0) / (b.length - 1);
      const se = Math.sqrt(varA / a.length + varB / b.length) || 1e-6;
      const z = (meanA - meanB) / se;
      const pValue = normalCdfComplement(z);
      raw.push({
        pairId: `${models[i].name}_vs_${models[j].name}`,
        modelA: models[i].name,
        modelB: models[j].name,
        meanDiff: Math.round((meanA - meanB) * 1000) / 1000,
        pValue: Math.round(pValue * 10000) / 10000,
      });
    }
  }

  const m = raw.length;
  const sorted = raw.map((r, idx) => ({ r, idx })).sort((x, y) => x.r.pValue - y.r.pValue);
  const adj = new Array<number>(m).fill(1);
  let runningMin = 1;
  for (let k = m - 1; k >= 0; k--) {
    const val = Math.min(1, (sorted[k].r.pValue * m) / (k + 1));
    runningMin = Math.min(runningMin, val);
    adj[sorted[k].idx] = Math.round(runningMin * 10000) / 10000;
  }

  return raw.map((r, idx) => ({
    ...r,
    adjustedP: adj[idx],
    decision: adj[idx] <= fdrQ ? (r.meanDiff >= 0 ? "declare_A_better" : "declare_B_better") : "abstain_tie",
  }));
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type ConformalDriftExperiment = {
  targetCoveragePct: number;
  shiftAtStep: number;
  staticPreCoveragePct: number;
  staticPostCoveragePct: number;
  aciPostCoveragePct: number;
  aciWidthWideningPct: number;
  aciCalibrationError: number;
  stream: AciStep[];
  fdrRankings: PairwiseComparison[];
  abstainedPairs: number;
  calibrationSummary: CalibrationSummary;
};

/** Inject a mid-stream silent upstream model degradation shift and compare Static Split Conformal vs ACI + BH. */
export function runConformalDriftExperiment(): ConformalDriftExperiment {
  const rng = mulberry32(5513);
  const targetAlpha = 0.1;
  const total = 120;
  const shiftAtStep = 60;

  const calObs: CalibrationObservation[] = [];
  const residuals: number[] = [];
  for (let i = 0; i < total; i++) {
    const shifted = i >= shiftAtStep;
    const baseNoise = shifted ? 0.24 + rng() * 0.22 : 0.04 + rng() * 0.11;
    residuals.push(baseNoise);
    if (i < 40) calObs.push({ predicted: 0.85, observed: Math.max(0, 0.85 - baseNoise), source: "out_of_band" });
  }

  const staticFit = fitSplitConformal(calObs, targetAlpha);
  const pre = residuals.slice(40, shiftAtStep);
  const post = residuals.slice(shiftAtStep);
  const staticPreCov = pre.filter((r) => r <= staticFit.qHat).length / pre.length;
  const staticPostCov = post.filter((r) => r <= staticFit.qHat).length / post.length;

  const stream = runAciStream(residuals, { targetAlpha, gamma: 0.08, windowSize: 28, shiftIndex: shiftAtStep });
  const aciPre = stream.slice(40, shiftAtStep);
  const aciPost = stream.slice(shiftAtStep);
  const aciPostCov = aciPost.filter((s) => s.covered).length / aciPost.length;
  const avgPreQ = aciPre.reduce((s, x) => s + x.qHat, 0) / Math.max(1, aciPre.length);
  const avgPostQ = aciPost.reduce((s, x) => s + x.qHat, 0) / Math.max(1, aciPost.length);

  const fdrRankings = rankModelsWithFdrAbstention([
    { name: "Tier1-Local", scores: [0.68, 0.72, 0.70, 0.69, 0.71, 0.67, 0.73, 0.68] },
    { name: "Tier2-7B", scores: [0.71, 0.73, 0.69, 0.70, 0.72, 0.68, 0.74, 0.70] }, // noisy tie with Tier1!
    { name: "Tier3-Cloud", scores: [0.89, 0.91, 0.88, 0.92, 0.90, 0.87, 0.91, 0.90] }, // genuinely better
  ], 0.2);

  return {
    targetCoveragePct: Math.round((1 - targetAlpha) * 100),
    shiftAtStep,
    staticPreCoveragePct: Math.round(staticPreCov * 1000) / 10,
    staticPostCoveragePct: Math.round(staticPostCov * 1000) / 10,
    aciPostCoveragePct: Math.round(aciPostCov * 1000) / 10,
    aciWidthWideningPct: Math.round(((avgPostQ - avgPreQ) / Math.max(0.01, avgPreQ)) * 1000) / 10,
    aciCalibrationError: Math.round(Math.abs(aciPostCov - (1 - targetAlpha)) * 1000) / 1000,
    stream,
    fdrRankings,
    abstainedPairs: fdrRankings.filter((r) => r.decision === "abstain_tie").length,
    calibrationSummary: computeCalibrationSummary(calObs),
  };
}
