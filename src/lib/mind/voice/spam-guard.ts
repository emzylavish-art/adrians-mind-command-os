/** Adversarial mic/overlay spam guards — pure helpers for session lifecycle. */

export type FlightGate = { inflight: boolean; generation: number };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function createFlightGate(): FlightGate {
  return { inflight: false, generation: 0 };
}

/** Begin a single-flight operation. Returns null if already inflight. */
export function beginFlight(gate: FlightGate): { generation: number } | null {
  if (!isPlainRecord(gate)) return null;
  if (gate.inflight) return null;
  const rawGen = gate.generation;
  const nextGen =
    typeof rawGen === "number" &&
    Number.isSafeInteger(rawGen) &&
    rawGen >= 0 &&
    rawGen < Number.MAX_SAFE_INTEGER
      ? rawGen + 1
      : 1;
  gate.inflight = true;
  gate.generation = nextGen;
  return Object.freeze({ generation: nextGen });
}

export function endFlight(gate: FlightGate, generation: number): void {
  if (!isPlainRecord(gate)) return;
  if (!Number.isSafeInteger(generation) || generation <= 0) return;
  if (gate.generation === generation) gate.inflight = false;
}

export function isCurrentFlight(gate: FlightGate, generation: number): boolean {
  if (!isPlainRecord(gate)) return false;
  if (!Number.isSafeInteger(generation) || generation <= 0) return false;
  return gate.generation === generation;
}

/** Idempotent mute: only apply when value changes. */
export function nextMuteState(current: boolean, desired: boolean): { changed: boolean; muted: boolean } {
  const cur = Boolean(current);
  const des = Boolean(desired);
  if (cur === des) return Object.freeze({ changed: false, muted: cur });
  return Object.freeze({ changed: true, muted: des });
}

/** Toggle mute idempotently from spam clicks. */
export function toggleMute(current: boolean): boolean {
  return !Boolean(current);
}

export type CancelBudget = { windowStartMs: number; count: number };
export const CANCEL_BUDGET_WINDOW_MS = 3_000;
export const CANCEL_BUDGET_MAX = 4;

export function createCancelBudget(now = Date.now()): CancelBudget {
  const safeNow = Number.isFinite(now) ? now : Date.now();
  return { windowStartMs: safeNow, count: 0 };
}

/** Returns whether another cancel/barge-in is allowed in the window. */
export function allowCancel(budget: CancelBudget, now = Date.now()): boolean {
  if (!isPlainRecord(budget)) return false;
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const windowStart = budget.windowStartMs;
  const rawCount = budget.count;
  const windowValid =
    typeof windowStart === "number" &&
    Number.isFinite(windowStart) &&
    typeof rawCount === "number" &&
    Number.isSafeInteger(rawCount) &&
    rawCount >= 0 &&
    safeNow >= windowStart &&
    safeNow - windowStart <= CANCEL_BUDGET_WINDOW_MS;
  let count = windowValid ? rawCount : 0;
  if (!windowValid) {
    budget.windowStartMs = safeNow;
    budget.count = 0;
  }
  if (count >= CANCEL_BUDGET_MAX) return false;
  count += 1;
  budget.count = count;
  return true;
}

/** Transcript dedupe: ignore identical transcript within TTL. */
export type TranscriptDedupe = { last: string; atMs: number };
export const TRANSCRIPT_DEDUPE_TTL_MS = 2_000;

export function createTranscriptDedupe(): TranscriptDedupe {
  return { last: "", atMs: 0 };
}

export function shouldAcceptTranscript(
  dedupe: TranscriptDedupe,
  text: string,
  now = Date.now(),
  ttlMs = TRANSCRIPT_DEDUPE_TTL_MS,
): boolean {
  if (!isPlainRecord(dedupe) || typeof text !== "string") return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const safeNow = Number.isFinite(now) ? now : Date.now();
  const safeTtlMs = Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : TRANSCRIPT_DEDUPE_TTL_MS;
  const prevLast = dedupe.last;
  const prevAtMs = dedupe.atMs;
  if (
    trimmed === prevLast &&
    typeof prevAtMs === "number" &&
    Number.isFinite(prevAtMs) &&
    safeNow >= prevAtMs &&
    safeNow - prevAtMs < safeTtlMs
  ) {
    return false;
  }
  dedupe.last = trimmed;
  dedupe.atMs = safeNow;
  return true;
}

/** Speak queue: coalesce overlapping force_message — only one pending speak at a time besides active. */
export type SpeakQueue = { active: string | null; pending: string | null };

export function createSpeakQueue(): SpeakQueue {
  return { active: null, pending: null };
}

export function enqueueSpeak(queue: SpeakQueue, text: string): "start" | "replace_pending" | "ignore" {
  if (!isPlainRecord(queue) || typeof text !== "string") return "ignore";
  const trimmed = text.trim();
  if (!trimmed) return "ignore";
  const rawActive = queue.active;
  const rawPending = queue.pending;
  const active = typeof rawActive === "string" ? rawActive.trim() : "";
  const pending = typeof rawPending === "string" ? rawPending.trim() : "";
  if (!active) {
    queue.active = trimmed;
    return "start";
  }
  if (trimmed === active || trimmed === pending) return "ignore";
  queue.pending = trimmed;
  return "replace_pending";
}

export function completeSpeak(queue: SpeakQueue): string | null {
  if (!isPlainRecord(queue)) return null;
  queue.active = null;
  const rawNext = queue.pending;
  queue.pending = null;
  const next = typeof rawNext === "string" ? rawNext.trim() : "";
  if (next) {
    queue.active = next;
    return next;
  }
  return null;
}

/** Client secret expiry: re-mint when within skew of expiresAt. */
export const SECRET_EXPIRY_SKEW_MS = 15_000;

export function secretNeedsRemint(expiresAtMs: number, now = Date.now(), skewMs = SECRET_EXPIRY_SKEW_MS): boolean {
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) return true;
  if (!Number.isFinite(now)) return true;
  const safeSkewMs = Number.isFinite(skewMs) ? Math.max(0, skewMs) : SECRET_EXPIRY_SKEW_MS;
  return now >= expiresAtMs - safeSkewMs;
}

/** Assert media tracks ended after cleanup. */
export function allTracksEnded(stream: { getTracks(): { readyState: string }[] } | null | undefined): boolean {
  if (!stream) return true;
  try {
    if (typeof stream !== "object") return false;
    const getTracks = stream.getTracks;
    if (typeof getTracks !== "function") return false;
    const tracks = getTracks.call(stream);
    if (!Array.isArray(tracks)) return false;
    return tracks.every((t) => t != null && typeof t === "object" && t.readyState === "ended");
  } catch {
    return false;
  }
}
