import type { PredictiveOpportunity } from "./predictive-intelligence.ts";

export type SignalFeedbackAction = "accepted" | "snoozed" | "dismissed";

export type SignalFeedbackRecord = {
  signalId: string;
  category: string;
  action: SignalFeedbackAction;
  updatedAt: string;
  snoozeUntil?: string;
};

export type SignalFeedbackStore = {
  version: 1;
  records: Record<string, SignalFeedbackRecord>;
};

export function emptySignalFeedback(): SignalFeedbackStore {
  return { version: 1, records: {} };
}

export function signalFeedbackKey(ownerId: string | null): string {
  return `adrians-mind:frontier-signal-feedback:v1:${ownerId ?? "anon"}`;
}

const VALID_ACTIONS = new Set<SignalFeedbackAction>(["accepted", "snoozed", "dismissed"]);

function sanitizeFeedbackRecords(raw: unknown): Record<string, SignalFeedbackRecord> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean: Record<string, SignalFeedbackRecord> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const rec = value as Partial<SignalFeedbackRecord>;
    if (typeof rec.signalId !== "string" || typeof rec.category !== "string" || typeof rec.updatedAt !== "string") continue;
    if (typeof rec.action !== "string" || !VALID_ACTIONS.has(rec.action as SignalFeedbackAction)) continue;
    clean[key] = {
      signalId: rec.signalId,
      category: rec.category,
      action: rec.action as SignalFeedbackAction,
      updatedAt: rec.updatedAt,
      ...(typeof rec.snoozeUntil === "string" ? { snoozeUntil: rec.snoozeUntil } : {}),
    };
  }
  return clean;
}

export function loadSignalFeedback(ownerId: string | null): SignalFeedbackStore {
  if (typeof window === "undefined") return emptySignalFeedback();
  try {
    const raw = window.localStorage.getItem(signalFeedbackKey(ownerId));
    if (!raw) return emptySignalFeedback();
    const parsed = JSON.parse(raw) as Partial<SignalFeedbackStore>;
    if (parsed.version !== 1 || !parsed.records || typeof parsed.records !== "object") {
      return emptySignalFeedback();
    }
    return { version: 1, records: sanitizeFeedbackRecords(parsed.records) };
  } catch {
    return emptySignalFeedback();
  }
}

export function saveSignalFeedback(ownerId: string | null, store: SignalFeedbackStore): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(signalFeedbackKey(ownerId), JSON.stringify(store));
  } catch {
    /* ignore quota errors */
  }
}

export function recordSignalFeedback(
  store: SignalFeedbackStore,
  signal: Pick<PredictiveOpportunity, "id" | "category">,
  action: SignalFeedbackAction,
  options: { now?: string; snoozeDays?: number } = {},
): SignalFeedbackStore {
  const parsed = options.now ? Date.parse(options.now) : Date.now();
  const nowMs = Number.isFinite(parsed) ? parsed : Date.now();
  const snoozeDays = Number.isFinite(options.snoozeDays) ? Math.max(1, Math.min(90, Math.floor(options.snoozeDays ?? 7))) : 7;
  return {
    version: 1,
    records: {
      ...store.records,
      [signal.id]: {
        signalId: signal.id,
        category: signal.category,
        action,
        updatedAt: new Date(nowMs).toISOString(),
        ...(action === "snoozed" ? { snoozeUntil: new Date(nowMs + snoozeDays * 86_400_000).toISOString() } : {}),
      },
    },
  };
}

/** Apply owner feedback to filter suppressed items and adjust category preference weights. */
export function applySignalFeedback(
  opportunities: readonly PredictiveOpportunity[],
  store: SignalFeedbackStore,
  now = new Date().toISOString(),
): {
  visible: PredictiveOpportunity[];
  suppressedCount: number;
  acceptedIds: string[];
  categoryBias: Record<string, number>;
} {
  const parsedNow = Date.parse(now);
  const nowMs = Number.isFinite(parsedNow) ? parsedNow : Date.now();
  const categoryBias: Record<string, number> = Object.create(null);
  for (const rec of Object.values(store.records)) {
    const delta = rec.action === "accepted" ? 6 : rec.action === "dismissed" ? -8 : -2;
    const prev = Object.hasOwn(categoryBias, rec.category) ? categoryBias[rec.category] : 0;
    categoryBias[rec.category] = Math.max(-24, Math.min(18, prev + delta));
  }

  const visible: PredictiveOpportunity[] = [];
  const acceptedIds: string[] = [];
  let suppressedCount = 0;

  for (const opp of opportunities) {
    const rec = Object.hasOwn(store.records, opp.id) ? store.records[opp.id] : undefined;
    if (rec?.action === "dismissed") {
      suppressedCount++;
      continue;
    }
    if (rec?.action === "snoozed" && rec.snoozeUntil) {
      const untilMs = Date.parse(rec.snoozeUntil);
      if (Number.isFinite(untilMs) && untilMs > nowMs) {
        suppressedCount++;
        continue;
      }
    }
    if (rec?.action === "accepted") acceptedIds.push(opp.id);
    const bias = categoryBias[opp.category] ?? 0;
    visible.push({
      ...opp,
      score: {
        ...opp.score,
        composite: Math.max(0, Math.min(100, Math.round(opp.score.composite + bias))),
      },
    });
  }

  visible.sort((a, b) => b.score.composite - a.score.composite || a.id.localeCompare(b.id));
  return { visible, suppressedCount, acceptedIds, categoryBias };
}
