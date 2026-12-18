import type { Sql } from "../db.ts";
import {
  INITIATIVE_EXECUTION_CONFIG,
  buildClassificationLogRecord,
  classifyMessageLocal,
  type PersonaRouteLabel,
  type PersonaRouteReceipt,
} from "./persona-router.ts";

export type PriorMessageLike = { role?: string; content?: unknown };

function textOfMessageContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((part) =>
      part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string"
        ? [(part as { text: string }).text]
        : [],
    )
    .join(" ");
}

/**
 * Derive rolling prior_labels from the latest user turns in conversation history
 * without extra database reads. Capped at config.prior_labels_window (2).
 */
export function derivePriorPersonaLabels(
  history: readonly PriorMessageLike[],
  explicit?: unknown,
): PersonaRouteLabel[] {
  const max = Math.max(0, INITIATIVE_EXECUTION_CONFIG.prior_labels_window);
  if (max === 0) return [];
  const valid = new Set<PersonaRouteLabel>(["execution", "initiative", "hybrid", "silent"]);
  if (Array.isArray(explicit)) {
    const filtered = explicit.filter(
      (item): item is PersonaRouteLabel =>
        typeof item === "string" && valid.has(item as PersonaRouteLabel),
    );
    if (filtered.length > 0) return filtered.slice(-max);
  }
  const userTexts = history
    .filter((entry) => entry && entry.role === "user")
    .map((entry) => textOfMessageContent(entry.content).trim())
    .filter(Boolean)
    .slice(-max);
  const labels: PersonaRouteLabel[] = [];
  for (const snippet of userTexts) {
    labels.push(classifyMessageLocal(snippet, { priorLabels: labels }).label);
  }
  return labels.slice(-max);
}

/**
 * Persist a privacy-preserving classification log row (16-char SHA-256 hash only).
 * Fail-soft: never interrupts or breaks a user turn when the DB is unconfigured
 * or migration 0042_router_classifications.sql has not yet been applied.
 */
export async function recordRouterClassification(
  ownerId: string,
  message: string,
  receipt: PersonaRouteReceipt | undefined,
  db?: Sql,
): Promise<{ logged: boolean; messageHash?: string }> {
  if (!ownerId?.trim() || !receipt) return { logged: false };
  try {
    const record = await buildClassificationLogRecord(message, {
      label: receipt.label,
      confidence: receipt.confidence,
      modules: receipt.modules,
      reason: receipt.reason,
      flags: receipt.flags,
      manualOverride: receipt.manualOverride,
      uncertain: receipt.uncertain,
      needsReview: receipt.needsReview,
      degraded: receipt.degraded,
      priorLabels: receipt.priorLabels,
      effectiveMessage: message,
    });
    const sql = db ?? (await (await import("../db.ts")).getSql());
    await sql.query(
      `insert into router_classifications (
        owner_id, message_hash, label, confidence, modules, flags,
        manual_override, uncertain, needs_review, degraded, prior_labels, created_at
      ) values ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10,$11::jsonb,$12::timestamptz)`,
      [
        ownerId,
        record.messageHash,
        record.label,
        record.confidence,
        JSON.stringify(record.modules),
        JSON.stringify(record.flags),
        record.manualOverride,
        record.uncertain,
        record.needsReview,
        record.degraded,
        JSON.stringify(record.priorLabels),
        record.timestamp,
      ],
    );
    return { logged: true, messageHash: record.messageHash };
  } catch {
    return { logged: false };
  }
}
