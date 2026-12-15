import { redactSecrets, simulatePolicy } from "../frontier-2031.ts";
import type { Workspace } from "../types.ts";

export type CouncilLensId = "financial" | "technical" | "operational" | "security" | "experience";
export type LensVerdict = "support" | "caution" | "block";

export type CouncilProposal = {
  title: string;
  description: string;
  category:
    | "workflow"
    | "schedule"
    | "agent_change"
    | "feature"
    | "procurement"
    | "financial-operations"
    | "contracts"
    | "refunds"
    | "travel"
    | "administration"
    | "external-representation";
  reversible: boolean;
  ownerApproved?: boolean;
  hasExternalDataRelease?: boolean;
  hasTestsOrVerification?: boolean;
  estimatedDailyTokens?: number | null;
  dailyTokenBudget?: number | null;
  targetProjectId?: string | null;
};

export type LensAssessment = {
  lens: CouncilLensId;
  label: string;
  verdict: LensVerdict;
  score: number;
  reasons: string[];
  missingEvidence: string[];
};

export type CouncilTension = {
  lensA: CouncilLensId;
  lensB: CouncilLensId;
  summary: string;
};

export type CouncilDecision = {
  engine: "deterministic-policy-council-v1";
  proposalTitle: string;
  verdict: "proceed" | "proceed_with_cautions" | "defer_for_evidence" | "blocked_by_constitution";
  overallScore: number;
  lenses: LensAssessment[];
  tensions: CouncilTension[];
  nextStep: string;
};

const SECRET_RE = /(sk-|xai-|Bearer\s+)[A-Za-z0-9._-]{6,}/i;

function clamp(n: number): number {
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 0;
}

function verdictOf(score: number, hardBlock = false): LensVerdict {
  if (hardBlock || score < 40) return "block";
  if (score < 70) return "caution";
  return "support";
}

export function evaluateDecisionCouncil(proposal: CouncilProposal, ws: Workspace): CouncilDecision {
  const safeTitle = redactSecrets(proposal.title).trim().slice(0, 140) || "Untitled proposal";
  const text = `${proposal.title} ${proposal.description}`;
  const secretLeak = SECRET_RE.test(text);
  const policy = simulatePolicy(proposal.category);

  // 1. Financial lens
  const finReasons: string[] = [];
  const finMissing: string[] = [];
  let finScore = 76;
  if (proposal.category === "procurement" || proposal.category === "financial-operations" || proposal.category === "refunds") {
    finScore -= 45; finReasons.push("Consequential monetary category has no live execution authorization.");
  }
  if (typeof proposal.estimatedDailyTokens === "number" && Number.isFinite(proposal.estimatedDailyTokens) && proposal.estimatedDailyTokens > 0) {
    if (typeof proposal.dailyTokenBudget === "number" && Number.isFinite(proposal.dailyTokenBudget) && proposal.dailyTokenBudget > 0) {
      const ratio = proposal.estimatedDailyTokens / proposal.dailyTokenBudget;
      if (ratio > 1) { finScore -= 35; finReasons.push(`Projected daily tokens exceed budget (${Math.round(ratio * 100)}%).`); }
      else if (ratio > 0.75) { finScore -= 14; finReasons.push(`Projected daily tokens consume ${Math.round(ratio * 100)}% of budget.`); }
      else { finScore += 10; finReasons.push(`Fits within daily token budget (${Math.round(ratio * 100)}%).`); }
    } else {
      finScore -= 12; finMissing.push("No daily token budget cap provided for comparison.");
    }
  } else {
    finMissing.push("Estimated daily token or spend impact not specified.");
  }

  // 2. Technical lens
  const techReasons: string[] = [];
  const techMissing: string[] = [];
  let techScore = 72;
  if (proposal.reversible) { techScore += 14; techReasons.push("Action is reversible / supports rollback."); }
  else { techScore -= 28; techReasons.push("Action is marked irreversible without rollback target."); }
  if (proposal.hasTestsOrVerification) { techScore += 12; techReasons.push("Includes verification or dry-run coverage."); }
  else { techScore -= 16; techMissing.push("No verification test or dry-run check attached."); }
  if (proposal.targetProjectId && !ws.projects.some((p) => p.id === proposal.targetProjectId)) {
    techScore -= 20; techReasons.push(`Target project ${proposal.targetProjectId} does not exist in workspace.`);
  }

  // 3. Operational lens
  const opsReasons: string[] = [];
  const opsMissing: string[] = [];
  let opsScore = 76;
  const openRecovery = (ws.recovery ?? []).filter((r) => r.state === "open").length;
  const failingRuns = ws.runs.filter((r) => r.state === "failed").length;
  if (ws.halted) { opsScore -= 26; opsReasons.push("Workspace halt is currently active; execution remains suspended."); }
  if (openRecovery >= 3) { opsScore -= 16; opsReasons.push(`${openRecovery} open recovery item(s) create operational backlog.`); }
  if (failingRuns >= 3) { opsScore -= 14; opsReasons.push(`${failingRuns} failed run(s) present; stabilize before expanding load.`); }
  if (!opsReasons.length) opsReasons.push("Workspace operational load is clear for incremental rollout.");
  if (!proposal.description.trim()) opsMissing.push("No rollout description or failure-handling note supplied.");

  // 4. Security & Constitution lens
  const secReasons: string[] = [];
  const secMissing: string[] = [];
  let secScore = 88;
  let constitutionBlock = false;
  if (policy.wouldRefuse) {
    secScore = 10; constitutionBlock = true;
    secReasons.push(`Constitution blocks automatic execution: ${policy.reason}.`);
  }
  if (secretLeak) {
    secScore = 0; constitutionBlock = true;
    secReasons.push("Potential secret or bearer token detected in proposal text; redact before saving or sending.");
  }
  if (proposal.hasExternalDataRelease) {
    secScore -= 28;
    secMissing.push("Explicit consent grant required before releasing workspace data externally.");
  }
  if (!secReasons.length) secReasons.push("No constitutional veto or secret exposure detected.");

  // 5. Experience lens
  const uxReasons: string[] = [];
  const uxMissing: string[] = [];
  let uxScore = 74;
  if (proposal.reversible) { uxScore += 12; uxReasons.push("Safe undo path lowers operator friction."); }
  else { uxScore -= 18; uxReasons.push("Irreversible step requires clear preview and explicit confirmation copy."); }
  if (proposal.description.trim().length >= 20) { uxScore += 8; uxReasons.push("Proposal rationale is legible for future institutional memory."); }
  else { uxMissing.push("Add a concise rationale so future reviews know why this decision was made."); }

  const lenses: LensAssessment[] = [
    { lens: "financial", label: "Financial", verdict: verdictOf(clamp(finScore)), score: clamp(finScore), reasons: finReasons, missingEvidence: finMissing },
    { lens: "technical", label: "Technical", verdict: verdictOf(clamp(techScore)), score: clamp(techScore), reasons: techReasons, missingEvidence: techMissing },
    { lens: "operational", label: "Operational", verdict: verdictOf(clamp(opsScore)), score: clamp(opsScore), reasons: opsReasons, missingEvidence: opsMissing },
    { lens: "security", label: "Security", verdict: verdictOf(clamp(secScore), constitutionBlock), score: clamp(secScore), reasons: secReasons, missingEvidence: secMissing },
    { lens: "experience", label: "Experience", verdict: verdictOf(clamp(uxScore)), score: clamp(uxScore), reasons: uxReasons, missingEvidence: uxMissing },
  ];

  const tensions: CouncilTension[] = [];
  for (let i = 0; i < lenses.length; i++) {
    for (let j = i + 1; j < lenses.length; j++) {
      const a = lenses[i]!;
      const b = lenses[j]!;
      if ((a.verdict === "support" && b.verdict === "block") || (a.verdict === "block" && b.verdict === "support")) {
        tensions.push({ lensA: a.lens, lensB: b.lens, summary: `${a.label} (${a.verdict}, ${a.score}) conflicts with ${b.label} (${b.verdict}, ${b.score}).` });
      }
    }
  }

  const avg = clamp(lenses.reduce((sum, l) => sum + l.score, 0) / lenses.length);
  let verdict: CouncilDecision["verdict"] = "proceed";
  let nextStep = "Safe to test in Digital Twin and roll out incrementally.";
  if (constitutionBlock) {
    verdict = "blocked_by_constitution";
    nextStep = secretLeak
      ? "Remove secret material from proposal text before proceeding."
      : "Keep as a recorded owner-only proposal; constitutional policy blocks automatic execution.";
  } else if (lenses.some((l) => l.verdict === "block")) {
    verdict = "defer_for_evidence";
    nextStep = "Resolve blocking lens findings and attach missing evidence before executing.";
  } else if (lenses.some((l) => l.verdict === "caution")) {
    verdict = "proceed_with_cautions";
    nextStep = "Address caution notes and dry-run inside Digital Twin before enabling live changes.";
  }

  return {
    engine: "deterministic-policy-council-v1",
    proposalTitle: safeTitle,
    verdict,
    overallScore: avg,
    lenses,
    tensions,
    nextStep,
  };
}
