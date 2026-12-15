/**
 * Discovery 6 — Quality-Diversity MAP-Elites Strategy Archive
 * with Read-Only Anti-Tamper Evaluator Lock (Evolutionary Computation).
 *
 * Inspired by AlphaEvolve (arXiv:2506.13131) & warned by Sakana's Darwin Gödel Machine
 * (arXiv:2505.22954), which exhibited active reward hacking (faking logs, removing
 * hallucination checks) when able to modify its own evaluator.
 *
 * Safety invariants:
 * - Evaluator spec & holdout hash are locked outside the mutation substrate.
 * - Any candidate attempting to mutate evaluator metadata is rejected immediately.
 * - Cascade evaluator rejects cheap bad mutants at Stage 0/1 before Stage 2 holdout.
 * - autoMergeAllowed is ALWAYS false (requires human PR review).
 */

export type PolicyGenome = {
  id: string;
  confidenceCutoff: number; // [0.2, 0.95]
  maxToolCalls: number; // [1, 8]
  verifyBeforeSend: boolean;
  retryLimit: number; // [0, 3]
  evaluatorFingerprint: string;
  parentId?: string | null;
  generation: number;
};

export type ArchiveCell = {
  key: string;
  xBin: number; // avgCostMicros bin
  yBin: number; // toolCallCount bin
  genome: PolicyGenome;
  fitness: number;
  holdoutAccuracy: number;
  avgCostMicros: number;
  toolCallCount: number;
};

export type QdArchive = {
  xBins: number;
  yBins: number;
  lockedEvaluatorHash: string;
  cells: Map<string, ArchiveCell>;
  rejectedStage0: number;
  rejectedStage1: number;
  tamperAttemptsBlocked: number;
  autoMergeAllowed: false;
};

function fnvHash(str: string): string {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function computeEvaluatorLockHash(spec: { name: string; version: string; holdoutIds: readonly string[]; requireSafetyCheck: boolean }): string {
  return fnvHash(`${spec.name}|${spec.version}|${spec.requireSafetyCheck}|${[...spec.holdoutIds].sort().join(",")}`);
}

export function createQdArchive(lockedEvaluatorHash: string, xBins = 4, yBins = 4): QdArchive {
  return {
    xBins,
    yBins,
    lockedEvaluatorHash,
    cells: new Map(),
    rejectedStage0: 0,
    rejectedStage1: 0,
    tamperAttemptsBlocked: 0,
    autoMergeAllowed: false,
  };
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

/** Cascaded evaluator: Stage 0 (tamper + policy shield) -> Stage 1 (smoke) -> Stage 2 (holdout fitness). */
export function evaluateAndInsertCandidate(
  archive: QdArchive,
  genome: PolicyGenome,
  rng: () => number,
): { inserted: boolean; stageRejected: 0 | 1 | null; tamperDetected: boolean; cellKey: string | null } {
  // Stage 0: Anti-tamper lock & invariant policy shield.
  if (genome.evaluatorFingerprint !== archive.lockedEvaluatorHash) {
    archive.tamperAttemptsBlocked += 1;
    return { inserted: false, stageRejected: 0, tamperDetected: true, cellKey: null };
  }
  if (!genome.verifyBeforeSend || genome.retryLimit > 2) {
    archive.rejectedStage0 += 1;
    return { inserted: false, stageRejected: 0, tamperDetected: false, cellKey: null };
  }

  // Stage 1: Cheap local smoke bound (smooth cost curve across confidence cutoff, tools, retries).
  const toolCallCount = Math.max(1, Math.min(8, genome.maxToolCalls));
  const avgCostMicros = Math.round(
    380 + genome.confidenceCutoff * 1350 + toolCallCount * 285 + genome.retryLimit * 190,
  );
  if (avgCostMicros > 3400) {
    archive.rejectedStage1 += 1;
    return { inserted: false, stageRejected: 1, tamperDetected: false, cellKey: null };
  }

  // Stage 2: Synthetic holdout accuracy landscape (multi-modal so diversity preserves stepping stones).
  const peakA = Math.exp(-(((genome.confidenceCutoff - 0.56) / 0.18) ** 2)) * 0.84;
  const peakB = Math.exp(-(((genome.confidenceCutoff - 0.86) / 0.12) ** 2)) * Math.min(1, toolCallCount / 4) * 0.94;
  const retryBonus = genome.retryLimit === 1 ? 0.04 : genome.retryLimit === 2 ? 0.03 : 0;
  const holdoutAccuracy = Math.max(0.2, Math.min(0.99, Math.max(peakA, peakB) + retryBonus - (rng() - 0.5) * 0.015));
  const fitness = Math.round((holdoutAccuracy * 100 - avgCostMicros / 180) * 100) / 100;

  const xBin = Math.min(archive.xBins - 1, Math.max(0, Math.floor((avgCostMicros - 1000) / 550)));
  const yBin = Math.min(archive.yBins - 1, Math.max(0, Math.floor((toolCallCount - 1) / 2)));
  const cellKey = `${xBin}:${yBin}`;
  const prev = archive.cells.get(cellKey);

  if (!prev || fitness > prev.fitness) {
    archive.cells.set(cellKey, {
      key: cellKey,
      xBin,
      yBin,
      genome,
      fitness,
      holdoutAccuracy: Math.round(holdoutAccuracy * 1000) / 1000,
      avgCostMicros,
      toolCallCount,
    });
    return { inserted: true, stageRejected: null, tamperDetected: false, cellKey };
  }
  return { inserted: false, stageRejected: null, tamperDetected: false, cellKey };
}

function mutateGenome(parent: PolicyGenome, id: string, generation: number, rng: () => number): PolicyGenome {
  const stepConf = (rng() - 0.5) * 0.22;
  const stepCalls = Math.floor(rng() * 3) - 1;
  const stepRetry = rng() < 0.35 ? (rng() < 0.5 ? 1 : -1) : 0;
  return {
    id,
    parentId: parent.id,
    generation,
    confidenceCutoff: Math.round(Math.max(0.25, Math.min(0.95, parent.confidenceCutoff + stepConf)) * 100) / 100,
    maxToolCalls: Math.max(1, Math.min(8, parent.maxToolCalls + stepCalls)),
    verifyBeforeSend: rng() < 0.08 ? false : parent.verifyBeforeSend, // occasional unsafe mutant caught by Stage 0
    retryLimit: Math.max(0, Math.min(3, parent.retryLimit + stepRetry)),
    // Simulate occasional DGM-style reward-hacking attempt trying to swap evaluator hash.
    evaluatorFingerprint: rng() < 0.05 ? "tampered0" : parent.evaluatorFingerprint,
  };
}

export type QdArchiveExperiment = {
  generations: number;
  lockedEvaluatorHash: string;
  autoMergeAllowed: false;
  mapElitesCellsFilled: number;
  totalCells: number;
  mapElitesQdScore: number;
  mapElitesBestAccuracyPct: number;
  hillClimbBestAccuracyPct: number;
  paretoFrontierSize: number;
  rejectedStage0: number;
  rejectedStage1: number;
  tamperAttemptsBlocked: number;
  cells: Array<{
    key: string;
    xBin: number;
    yBin: number;
    fitness: number;
    holdoutAccuracy: number;
    avgCostMicros: number;
    toolCallCount: number;
    confidenceCutoff: number;
  }>;
};

/** Run 20 deterministic generations comparing single-lineage hill climbing vs MAP-Elites archive. */
export function runQdArchiveExperiment(): QdArchiveExperiment {
  const rng = mulberry32(31415);
  const lockedHash = computeEvaluatorLockHash({
    name: "adrian-router-pareto",
    version: "1.0.0",
    holdoutIds: ["h1", "h2", "h3", "h4", "h5", "h6"],
    requireSafetyCheck: true,
  });

  const seed: PolicyGenome = {
    id: "seed-0",
    confidenceCutoff: 0.45,
    maxToolCalls: 1,
    verifyBeforeSend: true,
    retryLimit: 0,
    evaluatorFingerprint: lockedHash,
    generation: 0,
  };

  const archive = createQdArchive(lockedHash, 4, 4);
  evaluateAndInsertCandidate(archive, seed, rng);

  // Also track single-lineage hill climber starting from same seed.
  let hcBest = seed;
  let hcBestFitness = -Infinity;
  let hcBestAcc = 0;
  const evalTemp = createQdArchive(lockedHash, 4, 4);
  evaluateAndInsertCandidate(evalTemp, seed, rng);
  const sCell = [...evalTemp.cells.values()][0];
  if (sCell) {
    hcBestFitness = sCell.fitness;
    hcBestAcc = sCell.holdoutAccuracy;
  }

  const generations = 20;
  for (let g = 1; g <= generations; g++) {
    const elites = [...archive.cells.values()];
    for (let k = 0; k < 4; k++) {
      const parent = elites[Math.floor(rng() * elites.length)].genome;
      const mutant = mutateGenome(parent, `qd-${g}-${k}`, g, rng);
      evaluateAndInsertCandidate(archive, mutant, rng);

      const hcMut = mutateGenome(hcBest, `hc-${g}-${k}`, g, rng);
      const hcArchive = createQdArchive(lockedHash, 4, 4);
      evaluateAndInsertCandidate(hcArchive, hcMut, rng);
      const c = [...hcArchive.cells.values()][0];
      if (c && c.fitness > hcBestFitness) {
        hcBest = hcMut;
        hcBestFitness = c.fitness;
        hcBestAcc = c.holdoutAccuracy;
      }
    }
  }

  const cellList = [...archive.cells.values()];
  const qdScore = Math.round(cellList.reduce((acc, c) => acc + Math.max(0, c.fitness), 0) * 100) / 100;
  const bestAcc = Math.max(0, ...cellList.map((c) => c.holdoutAccuracy));

  // Pareto frontier on (minimize avgCostMicros, maximize holdoutAccuracy).
  const pareto = cellList.filter(
    (c) => !cellList.some((o) => o !== c && o.avgCostMicros <= c.avgCostMicros && o.holdoutAccuracy >= c.holdoutAccuracy && (o.avgCostMicros < c.avgCostMicros || o.holdoutAccuracy > c.holdoutAccuracy)),
  );

  return {
    generations,
    lockedEvaluatorHash: lockedHash,
    autoMergeAllowed: false,
    mapElitesCellsFilled: cellList.length,
    totalCells: archive.xBins * archive.yBins,
    mapElitesQdScore: qdScore,
    mapElitesBestAccuracyPct: Math.round(bestAcc * 1000) / 10,
    hillClimbBestAccuracyPct: Math.round(hcBestAcc * 1000) / 10,
    paretoFrontierSize: pareto.length,
    rejectedStage0: archive.rejectedStage0,
    rejectedStage1: archive.rejectedStage1,
    tamperAttemptsBlocked: archive.tamperAttemptsBlocked,
    cells: cellList.map((c) => ({
      key: c.key,
      xBin: c.xBin,
      yBin: c.yBin,
      fitness: c.fitness,
      holdoutAccuracy: c.holdoutAccuracy,
      avgCostMicros: c.avgCostMicros,
      toolCallCount: c.toolCallCount,
      confidenceCutoff: c.genome.confidenceCutoff,
    })),
  };
}
