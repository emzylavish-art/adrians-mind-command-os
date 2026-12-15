import { redactSecrets } from "../frontier-2031.ts";
import type { MemoryItem } from "../types.ts";
import type { CouncilDecision } from "./decision-council.ts";

/** Build an institutional-memory draft from a Decision Council review. Never persists automatically. */
export function buildDecisionMemoryDraft(
  decision: CouncilDecision,
  options: {
    now?: string;
    ownerRationale?: string;
    projectId?: string | null;
    authority?: MemoryItem["authority"];
    reviewDays?: number;
  } = {},
): MemoryItem {
  const parsed = options.now ? Date.parse(options.now) : Date.now();
  const nowMs = Number.isFinite(parsed) ? parsed : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const reviewDays = Number.isFinite(options.reviewDays) ? Math.max(1, Math.min(365, Math.floor(options.reviewDays ?? 30))) : 30;
  const reviewAt = new Date(nowMs + reviewDays * 86_400_000).toISOString();

  const lensSummary = decision.lenses.map((l) => `${l.label}: ${l.verdict} (${l.score})`).join("; ");
  const tensionNote = decision.tensions.length ? ` Tensions: ${decision.tensions.map((t) => t.summary).join(" ")}` : "";
  const rationale = options.ownerRationale?.trim() ? ` Why: ${redactSecrets(options.ownerRationale.trim()).slice(0, 240)}.` : "";
  const text = redactSecrets(
    `Decision "${decision.proposalTitle}" → ${decision.verdict} (${decision.overallScore}/100). Lenses: ${lensSummary}.${tensionNote}${rationale} Next: ${decision.nextStep}`,
  ).slice(0, 1200);

  return {
    id: `decision-draft-${nowMs}`,
    scope: options.projectId ? "project" : "global",
    projectId: options.projectId ?? null,
    chatId: null,
    text,
    source: "frontier-decision-council",
    createdAt: nowIso,
    updatedAt: nowIso,
    archived: false,
    versions: [],
    authority: options.authority ?? "unreviewed",
    tags: ["decision", decision.verdict],
    reviewAt,
    reviewReason: "Verify whether assumptions behind this council review still hold.",
  };
}
