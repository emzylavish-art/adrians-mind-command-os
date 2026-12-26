/** Adversarial mic/overlay spam guards — pure helpers for session lifecycle. */
import { clampWithoutSplitSurrogate } from "./limits.ts";

export type FlightGate = { inflight: boolean; generation: number };

export const MAX_SPAM_GUARD_TEXT_CHARS = 8_192;
export const MAX_MEDIA_TRACKS = 64;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeBoundedText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const bounded =
    raw.length > MAX_SPAM_GUARD_TEXT_CHARS
      ? clampWithoutSplitSurrogate(raw, MAX_SPAM_GUARD_TEXT_CHARS)
      : raw;
  return bounded.trim();
}

export function createFlightGate(): FlightGate {
  return { inflight: false, generation: 0 };
}

/** Begin a single-flight operation. Returns null if already inflight. */
export function beginFlight(gate: FlightGate): { generation: number } | null {
  if (!isPlainRecord(gate)) return null;
  try {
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
  } catch {
    return null;
  }
}

export function endFlight(gate: FlightGate, generation: number): void {
  if (!isPlainRecord(gate)) return;
  if (!Number.isSafeInteger(generation) || generation <= 0) return;
  try {
    if (gate.generation === generation) gate.inflight = false;
  } catch {
    /* ignore hostile/frozen gate */
  }
}

export function isCurrentFlight(gate: FlightGate, generation: number): boolean {
  if (!isPlainRecord(gate)) return false;
  if (!Number.isSafeInteger(generation) || generation <= 0) return false;
  try {
    return gate.generation === generation;
  } catch {
    return false;
  }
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
  try {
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
  } catch {
    return false;
  }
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
  const trimmed = normalizeBoundedText(text);
  if (!trimmed) return false;
  try {
    const safeNow = Number.isFinite(now) ? now : Date.now();
    const safeTtlMs = Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : TRANSCRIPT_DEDUPE_TTL_MS;
    const prevLast = dedupe.last;
    const prevAtMs = dedupe.atMs;
    if (
      typeof prevLast === "string" &&
      prevLast.length <= MAX_SPAM_GUARD_TEXT_CHARS &&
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
  } catch {
    return false;
  }
}

/** Speak queue: coalesce overlapping force_message — only one pending speak at a time besides active. */
export type SpeakQueue = { active: string | null; pending: string | null };

export function createSpeakQueue(): SpeakQueue {
  return { active: null, pending: null };
}

export function enqueueSpeak(queue: SpeakQueue, text: string): "start" | "replace_pending" | "ignore" {
  if (!isPlainRecord(queue) || typeof text !== "string") return "ignore";
  const trimmed = normalizeBoundedText(text);
  if (!trimmed) return "ignore";
  try {
    const active = normalizeBoundedText(queue.active);
    const pending = normalizeBoundedText(queue.pending);
    if (!active) {
      queue.active = trimmed;
      return "start";
    }
    if (trimmed === active || trimmed === pending) return "ignore";
    queue.pending = trimmed;
    return "replace_pending";
  } catch {
    return "ignore";
  }
}

export function completeSpeak(queue: SpeakQueue): string | null {
  if (!isPlainRecord(queue)) return null;
  try {
    queue.active = null;
    const rawNext = queue.pending;
    queue.pending = null;
    const next = normalizeBoundedText(rawNext);
    if (next) {
      queue.active = next;
      return next;
    }
    return null;
  } catch {
    return null;
  }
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
    if (!Array.isArray(tracks) || tracks.length > MAX_MEDIA_TRACKS) return false;
    for (let i = 0; i < tracks.length; i++) {
      if (!(i in tracks)) return false;
      const t = tracks[i];
      if (t == null || typeof t !== "object" || t.readyState !== "ended") return false;
    }
    return true;
  } catch {
    return false;
  }
}
