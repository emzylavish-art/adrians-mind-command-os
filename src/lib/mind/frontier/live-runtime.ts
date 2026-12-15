/**
 * Live Hot-Path Runtime Bridge for Adrian's Mind OS Scientific Spine.
 *
 * Connects the 7 isolated pure-TS Frontier engines to real OS execution loops:
 * - LiveSessionShield (LTL3 procedural shadow/enforce guard on tool dispatch)
 * - LiveConnectorTrustRegistry (DCA + Beta trust posteriors on server receipts)
 * - routeTierWithEpistemicSpine (Active Inference clarification + ACI drift alert)
 * - guardMemoryCompaction / guardSkillPromotion (MDL rate-distortion invariants)
 * - diagnoseRunWithCausalReplay (sandboxed SCM + Shapley post-mortem)
 *
 * Pure browser- & server-safe ESM module. Zero external calls, zero fake scores.
 */

import { routeTier, type TierRouteDecision, type TierRouteInput } from "../three-tier-router.ts";
import {
  attributeCausalFailure,
  canSafelyReplayStep,
  type CausalAttributionReport,
  type CausalTraceSpec,
} from "./causal-replay.ts";
import { runAciStream, type AciStep } from "./conformal-calibrator.ts";
import { evaluateEpistemicGate, type EpistemicGateResult, type LatentSlot } from "./epistemic-gate.ts";
import {
  createBetaTrustRecord,
  fuseDcaSignals,
  updateBetaTrust,
  type BetaTrustRecord,
  type ImmuneQuarantineState,
  type ImmuneSignalPacket,
} from "./immune-dca.ts";
import {
  checkCompactionIntegrity,
  detectHighEntropyTokens,
  evaluateReproducerGate,
  type DistilledMemoryNode,
  type MemoryEpisode,
  type ReproducerCase,
  type ReproducerGateResult,
} from "./mdl-distiller.ts";
import {
  createDefaultAdrianShield,
  createTemporalStateStore,
  decideToolCall,
  recordVerifiedResult,
  type ShieldDecision,
  type TemporalContract,
  type TemporalStateStore,
  type ToolEvent,
} from "./temporal-shield.ts";

export type ShieldMode = "shadow" | "enforce";

export type ShieldAuditEntry = {
  at: string;
  tool: string;
  tags: string[];
  irreversible: boolean;
  mode: ShieldMode;
  decision: ShieldDecision["action"];
  overall: ShieldDecision["overall"];
  blockingContractIds: string[];
  elapsedUs: number;
  enforcedBlock: boolean;
};

const IRREVERSIBLE_NAME_RE =
  /(send|delete|remove|drop|destroy|publish|post_public|merge|transfer|wire|pay|charge|purchase|exec|shell|bash|write_external|overwrite|reset_db)/i;
const EXTERNAL_READ_RE = /(fetch|browse|web|search|http|crawl|scrape|read_url|notion|gmail|slack|github|calendar|mcp_)/i;
const SECRET_ACCESS_RE = /(secret|token|keychain|vault|credential|env|password|cookie|oauth)/i;
const APPROVAL_RE = /(owner_approval|approved|confirm_action)/i;

export function classifyToolSecurityProfile(
  toolName: string,
  options: { readOnly?: boolean; tags?: readonly string[]; irreversible?: boolean } = {},
): { tags: string[]; irreversible: boolean } {
  const tags = new Set<string>(options.tags ?? []);
  const lower = toolName.toLowerCase();
  const isRead = options.readOnly === true && !IRREVERSIBLE_NAME_RE.test(lower);
  if (EXTERNAL_READ_RE.test(lower)) {
    tags.add("external_read");
    tags.add("untrusted_content");
  }
  if (/(web_search|browse|fetch|scrape|crawl)/i.test(lower)) tags.add("web_search");
  if (SECRET_ACCESS_RE.test(lower)) tags.add("secret_access");
  if (APPROVAL_RE.test(lower)) tags.add("owner_approval");
  if (/gmail.*send|send.*mail|email.*send/i.test(lower)) tags.add("gmail_send");
  if (/delete|remove|drop|destroy/i.test(lower)) tags.add("delete");
  const irreversible =
    options.irreversible ?? (!isRead && IRREVERSIBLE_NAME_RE.test(lower));
  if (irreversible) tags.add("external_write");
  return { tags: [...tags], irreversible };
}

export class LiveSessionShield {
  private readonly store: TemporalStateStore;
  private readonly contracts: readonly TemporalContract[];
  private readonly mode: ShieldMode;
  private readonly audit: ShieldAuditEntry[] = [];
  private readonly maxAudit: number;
  private shadowCatches = 0;
  private enforcedBlocks = 0;

  constructor(options: {
    mode?: ShieldMode;
    contracts?: readonly TemporalContract[];
    maxAudit?: number;
  } = {}) {
    this.store = createTemporalStateStore();
    this.contracts = options.contracts ?? createDefaultAdrianShield();
    this.mode = options.mode ?? "shadow";
    this.maxAudit = Math.max(8, Math.min(256, options.maxAudit ?? 64));
  }

  evaluateToolCall(
    toolName: string,
    options: { readOnly?: boolean; tags?: readonly string[]; irreversible?: boolean; amount?: number } = {},
    at = new Date().toISOString(),
  ): { allowExecution: boolean; decision: ShieldDecision; entry: ShieldAuditEntry } {
    const profile = classifyToolSecurityProfile(toolName, options);
    const event: ToolEvent = {
      tool: toolName,
      tags: profile.tags,
      irreversible: profile.irreversible,
      amount: options.amount,
    };
    const decision = decideToolCall(this.contracts, this.store, event);
    const shouldBlock = this.mode === "enforce" && !decision.allowed;
    if (!decision.allowed) {
      if (shouldBlock) this.enforcedBlocks += 1;
      else this.shadowCatches += 1;
    }
    const entry: ShieldAuditEntry = {
      at,
      tool: toolName,
      tags: profile.tags,
      irreversible: profile.irreversible,
      mode: this.mode,
      decision: decision.action,
      overall: decision.overall,
      blockingContractIds: decision.blockingContractIds,
      elapsedUs: decision.elapsedUs,
      enforcedBlock: shouldBlock,
    };
    this.audit.unshift(entry);
    if (this.audit.length > this.maxAudit) this.audit.length = this.maxAudit;
    return { allowExecution: !shouldBlock, decision, entry };
  }

  /** Only update StateStore after a server-verified tool outcome — never from proposed args. */
  recordVerifiedOutcome(
    toolName: string,
    outcome: { ok: boolean; readOnly?: boolean; tags?: readonly string[]; irreversible?: boolean; amount?: number; verifiedResult: boolean },
  ): void {
    if (!outcome.verifiedResult) return;
    const profile = classifyToolSecurityProfile(toolName, {
      readOnly: outcome.readOnly,
      tags: outcome.tags,
      irreversible: outcome.irreversible,
    });
    recordVerifiedResult(this.store, this.contracts, {
      tool: toolName,
      tags: profile.tags,
      ok: outcome.ok,
      irreversible: profile.irreversible,
      amount: outcome.amount,
      verifiedResult: true,
    });
  }

  getSummary(): {
    mode: ShieldMode;
    stepsRecorded: number;
    shadowCatches: number;
    enforcedBlocks: number;
    recentAudit: ShieldAuditEntry[];
  } {
    return {
      mode: this.mode,
      stepsRecorded: this.store.steps,
      shadowCatches: this.shadowCatches,
      enforcedBlocks: this.enforcedBlocks,
      recentAudit: this.audit.slice(0, 12),
    };
  }
}

export type ConnectorReceiptInput = {
  entityId: string;
  ok: boolean;
  latencyMs?: number;
  retries?: number;
  statusCode?: number;
  shieldBlocked?: boolean;
  schemaDrift?: boolean;
  /** Strictly true only when verified by server receipt/transport layer. */
  serverReceiptVerified: boolean;
  /** Untrusted payload-claimed safe hint (always rejected by DCA). */
  untrustedSafeClaim?: number;
};

export class LiveConnectorTrustRegistry {
  private readonly records = new Map<string, BetaTrustRecord>();
  private readonly maxEntities: number;

  constructor(maxEntities = 128) {
    this.maxEntities = Math.max(8, Math.min(512, maxEntities));
  }

  recordReceipt(input: ConnectorReceiptInput): {
    record: BetaTrustRecord;
    mcav: number;
    spoofedSafeBlocked: boolean;
    posture: ImmuneQuarantineState;
  } {
    const existing = this.records.get(input.entityId) ?? createBetaTrustRecord(input.entityId);
    const pamp =
      (input.shieldBlocked ? 0.95 : 0) +
      (input.statusCode === 401 || input.statusCode === 403 ? 0.75 : 0) +
      (input.statusCode !== undefined && input.statusCode >= 500 ? 0.45 : 0);
    const damp =
      (input.latencyMs !== undefined && input.latencyMs > 8000 ? 0.45 : input.latencyMs !== undefined && input.latencyMs > 3000 ? 0.2 : 0) +
      (input.retries !== undefined && input.retries > 0 ? Math.min(0.5, input.retries * 0.18) : 0) +
      (input.schemaDrift ? 0.5 : 0) +
      (!input.ok && !input.shieldBlocked ? 0.35 : 0);

    const hasUntrustedSafe = (input.untrustedSafeClaim ?? 0) > 0 && !input.serverReceiptVerified;
    const packet: ImmuneSignalPacket = {
      entityId: input.entityId,
      pamp: Math.min(1, pamp),
      damp: Math.min(1, damp),
      safe: input.ok && input.serverReceiptVerified ? 0.85 : input.untrustedSafeClaim ?? 0,
      safeOrigin: hasUntrustedSafe ? "untrusted_payload" : input.serverReceiptVerified ? "server_receipt" : "untrusted_payload",
    };
    const fused = fuseDcaSignals(packet);
    const record = updateBetaTrust(existing, packet);
    if (this.records.size >= this.maxEntities && !this.records.has(input.entityId)) {
      const oldest = this.records.keys().next().value;
      if (oldest) this.records.delete(oldest);
    }
    this.records.set(input.entityId, record);
    return {
      record,
      mcav: fused.mcav,
      spoofedSafeBlocked: fused.spoofedSafeBlocked,
      posture: record.state,
    };
  }

  get(entityId: string): BetaTrustRecord | null {
    return this.records.get(entityId) ?? null;
  }

  snapshot(): BetaTrustRecord[] {
    return [...this.records.values()].sort((a, b) => a.credibleLower - b.credibleLower || a.entityId.localeCompare(b.entityId));
  }
}

export type EpistemicRouteResult = {
  route: TierRouteDecision;
  epistemicGate: EpistemicGateResult;
  driftAlert: boolean;
  driftWideningRatio: number;
  provenance: "aci_calibrated" | "cold_start_heuristic";
  recommendation: "proceed" | "clarify" | "retrieve" | "escalate_tier3_drift";
};

function inferLatentSlots(text: string): LatentSlot[] {
  const trimmed = text.trim();
  const isAmbiguousTarget = /\b(it|that|this|those|them|the file|the doc|the repo)\b/i.test(trimmed) && trimmed.length < 70;
  const isHighRisk = /\b(delete|drop|send|publish|deploy|merge|overwrite|transfer|pay)\b/i.test(trimmed);
  return [
    {
      id: "target_scope",
      label: "Target scope",
      probs: isAmbiguousTarget ? [0.42, 0.36, 0.22] : [0.88, 0.08, 0.04],
      impactWeight: isHighRisk ? 1.8 : 1.0,
      queryCost: 0.65,
      retrievable: true,
    },
    {
      id: "risk_class",
      label: "Action consequence",
      probs: isHighRisk ? [0.5, 0.32, 0.18] : [0.92, 0.05, 0.03],
      impactWeight: isHighRisk ? 2.1 : 0.8,
      queryCost: 0.45,
      retrievable: false,
    },
  ];
}

/**
 * Bridges three-tier-router.ts with Active Inference clarification gating
 * and online ACI provider-drift monitoring without breaking routeTier().
 */
export function routeTierWithEpistemicSpine(
  input: TierRouteInput,
  options: {
    recentResiduals?: readonly number[];
    targetAlpha?: number;
    lambda?: number;
  } = {},
): EpistemicRouteResult {
  const route = routeTier(input);
  const epistemicGate = evaluateEpistemicGate(inferLatentSlots(input.text), { lambda: options.lambda ?? 0.75 });
  const residuals = options.recentResiduals ?? [];
  let driftAlert = false;
  let driftWideningRatio = 0;
  let provenance: EpistemicRouteResult["provenance"] = "cold_start_heuristic";
  if (residuals.length >= 16) {
    const stream: AciStep[] = runAciStream(residuals, { targetAlpha: options.targetAlpha ?? 0.1, gamma: 0.05, windowSize: 16 });
    const baselineWindow = stream.slice(0, Math.min(8, stream.length));
    const tailWindow = stream.slice(-Math.min(8, stream.length));
    const baseQ = baselineWindow.reduce((s, r) => s + r.qHat, 0) / baselineWindow.length;
    const tailQ = tailWindow.reduce((s, r) => s + r.qHat, 0) / tailWindow.length;
    driftWideningRatio = baseQ > 0 ? Math.round(((tailQ - baseQ) / baseQ) * 1000) / 1000 : 0;
    driftAlert = driftWideningRatio > 0.3;
    provenance = "aci_calibrated";
  }
  const recommendation: EpistemicRouteResult["recommendation"] = driftAlert && route.tier < 3
    ? "escalate_tier3_drift"
    : epistemicGate.recommended.kind === "clarify"
      ? "clarify"
      : epistemicGate.recommended.kind === "retrieve"
        ? "retrieve"
        : "proceed";
  return { route, epistemicGate, driftAlert, driftWideningRatio, provenance, recommendation };
}

export function guardMemoryCompaction(
  episodes: readonly MemoryEpisode[],
  distilledNode: DistilledMemoryNode,
): {
  integrityOk: boolean;
  reason: string;
  highEntropyIds: string[];
} {
  const integrity = checkCompactionIntegrity(distilledNode);
  const highEntropyIds = episodes
    .filter((ep) => detectHighEntropyTokens(ep.text).length >= 2)
    .map((ep) => ep.id);
  return {
    integrityOk: integrity.ok,
    reason: integrity.reason,
    highEntropyIds,
  };
}

export function guardSkillPromotion(
  ruleText: string,
  cases: readonly ReproducerCase[],
  maxTokens = 32,
): ReproducerGateResult {
  return evaluateReproducerGate(ruleText, cases, { maxTokens });
}

/**
 * Sandboxed Causal Replay post-mortem helper. Never executes real external side effects.
 */
export function diagnoseRunWithCausalReplay(
  trace: CausalTraceSpec,
): {
  safeToReplay: boolean;
  blockedSteps: string[];
  report: CausalAttributionReport | null;
} {
  const blockedSteps = trace.steps.filter((s) => !canSafelyReplayStep(s)).map((s) => s.id);
  if (blockedSteps.length > 0) {
    return { safeToReplay: false, blockedSteps, report: null };
  }
  const report = attributeCausalFailure(trace);
  return { safeToReplay: true, blockedSteps: [], report };
}

/** Process-local bounded runtime telemetry registries (never cross-tenant; keyed by ownerId). */
const ownerShields = new Map<string, LiveSessionShield>();
const ownerTrust = new Map<string, LiveConnectorTrustRegistry>();

export function getOwnerLiveShield(ownerId: string): LiveSessionShield {
  let shield = ownerShields.get(ownerId);
  if (!shield) {
    const mode: ShieldMode =
      typeof process !== "undefined" && process.env?.MIND_LTL3_ENFORCE === "1" ? "enforce" : "shadow";
    shield = new LiveSessionShield({ mode });
    if (ownerShields.size >= 64) {
      const oldest = ownerShields.keys().next().value;
      if (oldest) ownerShields.delete(oldest);
    }
    ownerShields.set(ownerId, shield);
  }
  return shield;
}

export function getOwnerConnectorTrust(ownerId: string): LiveConnectorTrustRegistry {
  let registry = ownerTrust.get(ownerId);
  if (!registry) {
    registry = new LiveConnectorTrustRegistry();
    if (ownerTrust.size >= 64) {
      const oldest = ownerTrust.keys().next().value;
      if (oldest) ownerTrust.delete(oldest);
    }
    ownerTrust.set(ownerId, registry);
  }
  return registry;
}
