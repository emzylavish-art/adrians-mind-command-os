import { redactSecrets } from "../frontier-2031.ts";
import type { FrontierSnapshot } from "./index.ts";

export type VoiceBrief = {
  engine: "deterministic-voice-brief-v1";
  spoken: false;
  charCount: number;
  text: string;
};

/** Build a concise, secret-redacted spoken brief ready for the existing TTS/voice surface. */
export function buildFrontierVoiceBrief(snapshot: FrontierSnapshot, maxChars = 850): VoiceBrief {
  const limit = Number.isFinite(maxChars) ? Math.max(160, Math.min(1500, Math.floor(maxChars))) : 850;
  const g = snapshot.graph.stats;
  const t = snapshot.twin.baseline;
  const p = snapshot.predictive.metrics;
  const parts: string[] = [
    `Frontier status brief. Your workspace graph tracks ${g.nodeCount} active entities and ${g.edgeCount} links, with ${g.bridgeCount} cross-project bridges.`,
  ];
  if (p.criticalCount > 0) {
    const top = snapshot.predictive.opportunities.find((o) => o.severity === "critical");
    parts.push(`${p.criticalCount} critical signal${p.criticalCount === 1 ? "" : "s"} need attention${top ? `: ${top.title}` : ""}.`);
  } else if (p.warnCount > 0) {
    parts.push(`No critical alerts. ${p.warnCount} warning signal${p.warnCount === 1 ? "" : "s"} are ready for review.`);
  } else {
    parts.push("No critical or warning anomalies were detected.");
  }
  parts.push(
    `Over the next ${t.horizonHours} hours, the digital twin projects ${t.simulatedRuns} scheduled run${t.simulatedRuns === 1 ? "" : "s"} with risk score ${t.riskScore} out of 100${t.halted ? " while workspace halt is active" : ""}.`,
  );
  if (t.tokenProjection.confidence === "observed" && t.tokenProjection.projectedTokens !== null) {
    parts.push(`Based on ${t.tokenProjection.sampleCount} actual receipts, projected token load is ${t.tokenProjection.projectedTokens}.`);
  } else {
    parts.push("Token spend projection is withheld until at least three actual receipts exist.");
  }
  const topOpp = snapshot.predictive.opportunities[0];
  if (topOpp) parts.push(`Top recommended action: ${topOpp.recommendedAction}`);
  parts.push("Temporary chats were excluded and no live workspace data was changed.");

  const safe = redactSecrets(parts.join(" ")).replace(/\s+/g, " ").trim();
  const text = safe.length > limit ? `${safe.slice(0, limit - 1).trimEnd()}…` : safe;
  return { engine: "deterministic-voice-brief-v1", spoken: false, charCount: text.length, text };
}
