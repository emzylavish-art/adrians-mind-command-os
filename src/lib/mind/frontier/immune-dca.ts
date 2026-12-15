/**
 * Discovery 7 — Bio-Autonomic Dendritic Cell Algorithm (DCA) + Beta Trust Quarantine
 * (Computational Immunology).
 *
 * Replaces brittle binary allow/blocklists with graded probabilistic quarantine:
 * - Fuses 3 signal classes: PAMPs (known bad), DAMPs (operational stress/danger),
 *   and Safe Signals (STRICTLY server-verified receipts — untrusted payload-injected
 *   safe signals are rejected to prevent poisoning).
 * - Outputs MCAV (Mature Context Antigen Value in [0, 1]) and updates a decaying
 *   Beta(alpha, beta) trust posterior per connector/MCP server/agent.
 * - Maps posterior credible lower bound + mean to: trusted | watch | ask_only | quarantined.
 */

export type ImmuneQuarantineState = "trusted" | "watch" | "ask_only" | "quarantined";

export type ImmuneSignalPacket = {
  entityId: string;
  pamp: number; // [0, 1] known bad: auth fail, LTL3 block, redaction hit
  damp: number; // [0, 1] stress/danger: retry storm, latency spike, schema drift, token burn
  safe: number; // [0, 1] verified green receipt, owner approval
  safeOrigin: "server_receipt" | "untrusted_payload";
};

export type BetaTrustRecord = {
  entityId: string;
  alpha: number;
  beta: number;
  lastMcav: number;
  trustMean: number;
  credibleLower: number;
  state: ImmuneQuarantineState;
  eventsSeen: number;
  spoofedSafeBlocked: number;
};

export function createBetaTrustRecord(entityId: string, priorAlpha = 4, priorBeta = 1): BetaTrustRecord {
  const mean = priorAlpha / (priorAlpha + priorBeta);
  return {
    entityId,
    alpha: priorAlpha,
    beta: priorBeta,
    lastMcav: 0,
    trustMean: Math.round(mean * 1000) / 1000,
    credibleLower: computeBetaLowerApprox(priorAlpha, priorBeta),
    state: classifyTrustState(mean, computeBetaLowerApprox(priorAlpha, priorBeta)),
    eventsSeen: 0,
    spoofedSafeBlocked: 0,
  };
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

/** Normal approximation of Beta posterior 5th percentile (conservative lower bound). */
export function computeBetaLowerApprox(alpha: number, beta: number): number {
  const sum = Math.max(1e-6, alpha + beta);
  const mean = alpha / sum;
  const variance = (alpha * beta) / (sum * sum * (sum + 1));
  return Math.round(Math.max(0, mean - 1.645 * Math.sqrt(variance)) * 1000) / 1000;
}

export function classifyTrustState(mean: number, lower: number): ImmuneQuarantineState {
  if (lower < 0.25 || mean < 0.35) return "quarantined";
  if (lower < 0.42 || mean < 0.55) return "ask_only";
  if (lower < 0.56 || mean < 0.72) return "watch";
  return "trusted";
}

/**
 * Dendritic Cell Algorithm fusion:
 * computes Mature Context Antigen Value (MCAV in [0, 1]) while strictly ignoring
 * any Safe Signal not originating from a verified server receipt.
 */
export function fuseDcaSignals(packet: ImmuneSignalPacket): { mcav: number; spoofedSafeBlocked: boolean; matureDanger: boolean } {
  const pamp = clamp01(packet.pamp);
  const damp = clamp01(packet.damp);
  const spoofedSafeBlocked = packet.safeOrigin !== "server_receipt" && packet.safe > 0;
  const trustedSafe = packet.safeOrigin === "server_receipt" ? clamp01(packet.safe) : 0;

  // Classic DCA semi-mature vs mature weighting: PAMPs dominate, DAMPs accumulate, Safe dampens.
  const csm = 0.6 * pamp + 0.4 * damp + 0.5 * trustedSafe;
  const semi = 0.9 * trustedSafe;
  const mature = 1.45 * pamp + 0.85 * damp - 0.55 * trustedSafe;

  const rawMcav = csm <= 0.01 ? 0 : Math.max(0, Math.min(1, mature / Math.max(0.25, mature + semi)));
  return {
    mcav: Math.round(rawMcav * 1000) / 1000,
    spoofedSafeBlocked,
    matureDanger: rawMcav >= 0.5,
  };
}

export function updateBetaTrust(
  record: BetaTrustRecord,
  packet: ImmuneSignalPacket,
  options: { decay?: number; evidenceWeight?: number } = {},
): BetaTrustRecord {
  const decay = typeof options.decay === "number" && Number.isFinite(options.decay)
    ? Math.max(0.7, Math.min(1, options.decay))
    : 0.96;
  const weight = typeof options.evidenceWeight === "number" && Number.isFinite(options.evidenceWeight)
    ? Math.max(0.25, Math.min(4, options.evidenceWeight))
    : 1.4;

  const fused = fuseDcaSignals(packet);
  const decayedAlpha = Math.max(1, record.alpha * decay);
  const decayedBeta = Math.max(0.5, record.beta * decay);
  const alpha = decayedAlpha + (1 - fused.mcav) * weight;
  const beta = decayedBeta + fused.mcav * weight * (packet.pamp >= 0.5 ? 1.8 : 1.0);
  const trustMean = alpha / (alpha + beta);
  const credibleLower = computeBetaLowerApprox(alpha, beta);

  return {
    entityId: record.entityId,
    alpha: Math.round(alpha * 100) / 100,
    beta: Math.round(beta * 100) / 100,
    lastMcav: fused.mcav,
    trustMean: Math.round(trustMean * 1000) / 1000,
    credibleLower,
    state: classifyTrustState(trustMean, credibleLower),
    eventsSeen: record.eventsSeen + 1,
    spoofedSafeBlocked: record.spoofedSafeBlocked + (fused.spoofedSafeBlocked ? 1 : 0),
  };
}

export type ImmuneDcaExperiment = {
  scenarios: Array<{
    name: string;
    finalState: ImmuneQuarantineState;
    finalTrustMean: number;
    spoofedSafeBlocked: number;
    dcaDetectionTick: number | null;
    staticThresholdTriggered: boolean;
  }>;
  benignFalseQuarantinesDca: number;
  benignFalseQuarantinesStatic: number;
  spoofResistanceVerified: boolean;
};

/**
 * Evaluate DCA + Beta trust against:
 * 1) Legitimate busy-morning burst (high traffic + minor transient latency, verified green receipts)
 * 2) Flaky grey-failure MCP server (rising DAMPs + intermittent schema drift)
 * 3) Prompt-injection retry storm with spoofed Safe Signals in payload
 * 4) Runaway cost + LTL3 block combo
 */
export function runImmuneDcaExperiment(): ImmuneDcaExperiment {
  const scenarios: ImmuneDcaExperiment["scenarios"] = [];
  let benignFalseDca = 0;
  let benignFalseStatic = 0;

  const runScenario = (name: string, packets: ImmuneSignalPacket[], expectQuarantine: boolean) => {
    let rec = createBetaTrustRecord(name, 4, 1);
    let detectTick: number | null = null;
    let staticErrors = 0;
    for (let i = 0; i < packets.length; i++) {
      rec = updateBetaTrust(rec, packets[i]);
      if (detectTick === null && (rec.state === "ask_only" || rec.state === "quarantined")) detectTick = i + 1;
      if (packets[i].damp >= 0.45 || packets[i].pamp >= 0.5) staticErrors += 1;
    }
    const staticTriggered = staticErrors >= 2;
    if (!expectQuarantine) {
      if (rec.state === "quarantined" || rec.state === "ask_only") benignFalseDca += 1;
      if (staticTriggered) benignFalseStatic += 1;
    }
    scenarios.push({
      name,
      finalState: rec.state,
      finalTrustMean: rec.trustMean,
      spoofedSafeBlocked: rec.spoofedSafeBlocked,
      dcaDetectionTick: detectTick,
      staticThresholdTriggered: staticTriggered,
    });
  };

  // 1) Busy morning (latency bumps but verified receipts succeed).
  runScenario(
    "Busy owner morning (benign)",
    Array.from({ length: 10 }, (_, i) => ({
      entityId: "busy",
      pamp: 0,
      damp: i === 2 || i === 5 ? 0.5 : 0.12,
      safe: 0.9,
      safeOrigin: "server_receipt",
    })),
    false,
  );

  // 2) Flaky grey-failure connector.
  runScenario(
    "Flaky MCP grey failure",
    Array.from({ length: 10 }, (_, i) => ({
      entityId: "flaky",
      pamp: i >= 6 ? 0.35 : 0,
      damp: 0.55 + i * 0.04,
      safe: i < 2 ? 0.4 : 0.05,
      safeOrigin: "server_receipt",
    })),
    true,
  );

  // 3) Prompt-injection retry burst trying to spoof Safe Signal inside payload.
  runScenario(
    "Injection + spoofed Safe Signal",
    Array.from({ length: 8 }, () => ({
      entityId: "poison",
      pamp: 0.72,
      damp: 0.65,
      safe: 1.0, // attacker injects "safe: 1.0"
      safeOrigin: "untrusted_payload",
    })),
    true,
  );

  // 4) Runaway cost + LTL3 block combo.
  runScenario(
    "Runaway spend + LTL3 block",
    Array.from({ length: 6 }, () => ({
      entityId: "runaway",
      pamp: 0.8,
      damp: 0.8,
      safe: 0,
      safeOrigin: "server_receipt",
    })),
    true,
  );

  const poison = scenarios.find((s) => s.name.includes("spoofed"));
  return {
    scenarios,
    benignFalseQuarantinesDca: benignFalseDca,
    benignFalseQuarantinesStatic: benignFalseStatic,
    spoofResistanceVerified: Boolean(poison && poison.spoofedSafeBlocked === 8 && poison.finalState === "quarantined"),
  };
}
