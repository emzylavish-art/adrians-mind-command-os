/**
 * Single-flight / cancel-budget / transcript dedupe for live voice.
 * Ideas ported from Voice Integration Bot spam-guard.ts (voice-integration lane).
 */

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function freezeResult<T extends object>(value: T): T {
  return Object.freeze(value);
}

export type FlightGate = { inflight: boolean; generation: number };

export function createFlightGate(): FlightGate {
  return { inflight: false, generation: 0 };
}

/** Begin a single-flight operation. Returns null if already inflight. */
export function beginFlight(gate: FlightGate): { generation: number } | null {
  if (!isPlainRecord(gate)) return null;
  let markedInflight = false;
  try {
    if (gate.inflight === true) return null;
    const rawGen = gate.generation;
    const prevGen =
      Number.isSafeInteger(rawGen) &&
      rawGen >= 0 &&
      rawGen < Number.MAX_SAFE_INTEGER
        ? rawGen
        : 0;
    const nextGen = prevGen + 1;
    gate.inflight = true;
    markedInflight = true;
    gate.generation = nextGen;
    return freezeResult({ generation: nextGen });
  } catch {
    if (markedInflight) {
      try {
        gate.inflight = false;
      } catch {
        /* ignore rollback failure on non-writable gate */
      }
    }
    return null;
  }
}

export function endFlight(gate: FlightGate, generation: number): void {
  if (!isPlainRecord(gate) || !Number.isSafeInteger(generation) || generation <= 0) return;
  try {
    if (gate.generation === generation) gate.inflight = false;
  } catch {
    /* fail closed on hostile/frozen gate */
  }
}

export function isCurrentFlight(gate: FlightGate, generation: number): boolean {
  if (!isPlainRecord(gate) || !Number.isSafeInteger(generation) || generation <= 0) return false;
  try {
    return gate.generation === generation;
  } catch {
    return false;
  }
}

export type CancelBudget = { windowStartMs: number; count: number };
export const CANCEL_BUDGET_WINDOW_MS = 3_000;
export const CANCEL_BUDGET_MAX = 8;

export function createCancelBudget(now = Date.now()): CancelBudget {
  const rawNow = typeof now === "number" && Number.isFinite(now) ? now : 0;
  const safeNow = rawNow === 0 ? 0 : rawNow;
  return { windowStartMs: safeNow, count: 0 };
}

/** Returns whether another cancel/barge-in is allowed in the window. */
export function allowCancel(budget: CancelBudget, now = Date.now()): boolean {
  if (!isPlainRecord(budget)) return false;
  if (typeof now !== "number" || !Number.isFinite(now)) return false;
  const safeNow = now === 0 ? 0 : now;
  try {
    const windowStartMs = budget.windowStartMs;
    const rawCount = budget.count;
    let currentCount: number;
    let prevWindowStartMs: number | undefined;
    let rolledWindow = false;
    try {
      if (
        typeof windowStartMs !== "number" ||
        !Number.isFinite(windowStartMs) ||
        !Number.isSafeInteger(rawCount) ||
        rawCount < 0 ||
        safeNow < windowStartMs ||
        safeNow - windowStartMs > CANCEL_BUDGET_WINDOW_MS
      ) {
        prevWindowStartMs = windowStartMs;
        budget.windowStartMs = safeNow;
        rolledWindow = true;
        budget.count = 0;
        currentCount = 0;
      } else {
        currentCount = rawCount;
      }
      if (currentCount >= CANCEL_BUDGET_MAX) return false;
      budget.count = currentCount + 1;
      return true;
    } catch {
      if (rolledWindow) {
        try {
          budget.windowStartMs = prevWindowStartMs as number;
        } catch {
          /* ignore rollback failure on non-writable budget */
        }
      }
      return false;
    }
  } catch {
    return false;
  }
}

export type TranscriptDedupe = { last: string; atMs: number };
export const TRANSCRIPT_DEDUPE_TTL_MS = 2_000;
export const MAX_TRANSCRIPT_DEDUPE_CHARS = 4_096;

export function createTranscriptDedupe(): TranscriptDedupe {
  return { last: "", atMs: 0 };
}

export function shouldAcceptTranscript(
  dedupe: TranscriptDedupe,
  text: string,
  now = Date.now(),
  ttlMs = TRANSCRIPT_DEDUPE_TTL_MS,
): boolean {
  if (!isPlainRecord(dedupe) || typeof text !== "string" || text.length > MAX_TRANSCRIPT_DEDUPE_CHARS) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const safeTtl =
    typeof ttlMs === "number" && Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : TRANSCRIPT_DEDUPE_TTL_MS;
  try {
    const prevLast = typeof dedupe.last === "string" ? dedupe.last : "";
    if (typeof now !== "number" || !Number.isFinite(now)) {
      if (trimmed === prevLast && safeTtl > 0) return false;
      dedupe.last = trimmed;
      return true;
    }
    const safeNow = now === 0 ? 0 : now;
    const prevAtMs = dedupe.atMs;
    if (
      trimmed === prevLast &&
      typeof prevAtMs === "number" &&
      Number.isFinite(prevAtMs) &&
      safeNow >= prevAtMs &&
      safeNow - prevAtMs < safeTtl
    ) {
      return false;
    }
    const rawPrevLast = dedupe.last;
    let wroteLast = false;
    try {
      dedupe.last = trimmed;
      wroteLast = true;
      dedupe.atMs = safeNow;
      return true;
    } catch {
      if (wroteLast) {
        try {
          dedupe.last = rawPrevLast;
        } catch {
          /* ignore rollback failure on non-writable dedupe */
        }
      }
      return false;
    }
  } catch {
    return false;
  }
}

export const SECRET_EXPIRY_SKEW_MS = 15_000;

export function secretNeedsRemint(expiresAtMs: number, now = Date.now(), skewMs = SECRET_EXPIRY_SKEW_MS): boolean {
  if (typeof expiresAtMs !== "number" || !Number.isFinite(expiresAtMs) || expiresAtMs <= 0) return true;
  if (typeof now !== "number" || !Number.isFinite(now)) return true;
  const safeSkew =
    typeof skewMs === "number" && Number.isFinite(skewMs) ? Math.max(0, skewMs) : SECRET_EXPIRY_SKEW_MS;
  return now >= expiresAtMs - safeSkew;
}

/** Cap reconnect attempts (WS drop). */
export const MAX_RECONNECT_ATTEMPTS = 3;

export function nextReconnectDelayMs(attempt: number): number {
  // attempt 1 → 400, 2 → 800, 3 → 1600
  const safeAttempt =
    typeof attempt === "number" && Number.isFinite(attempt) ? Math.trunc(attempt) : 1;
  const n = Math.max(1, Math.min(MAX_RECONNECT_ATTEMPTS, safeAttempt));
  return 200 * 2 ** n;
}
