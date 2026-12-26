/**
 * Barge-in cutoff helpers for live voice.
 * Echo-guard idea credited to Voice Integration Bot barge-in.ts.
 */

export const BARGE_IN_ECHO_GUARD_MS = 400;

export type BargeInCutoffResult = {
  cut: boolean;
  sendCancel: boolean;
  reason: "speech_started" | "echo_guard" | "budget_exhausted" | "idle";
};

function safeReadProp(obj: unknown, key: string): unknown {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function freezeResult<T extends object>(value: T): T {
  return Object.freeze(value);
}

/**
 * Decide whether speech_started should cut assistant playback.
 * While within echo-guard after assistant audio began, ignore (TTS echo).
 */
export function decideBargeInCutoff(input: {
  assistantPlaying: boolean;
  speakingStartedAtMs: number | null;
  nowMs: number;
  cancelAllowed: boolean | (() => boolean);
  echoGuardMs?: number;
}): BargeInCutoffResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return freezeResult({ cut: false, sendCancel: false, reason: "idle" });
  }
  const assistantPlaying = safeReadProp(input, "assistantPlaying") === true;
  if (!assistantPlaying) {
    return freezeResult({ cut: false, sendCancel: false, reason: "idle" });
  }
  const rawGuard = safeReadProp(input, "echoGuardMs");
  const guard =
    typeof rawGuard === "number" && Number.isFinite(rawGuard)
      ? Math.max(0, rawGuard)
      : BARGE_IN_ECHO_GUARD_MS;
  const rawStarted = safeReadProp(input, "speakingStartedAtMs");
  const started =
    typeof rawStarted === "number" && Number.isFinite(rawStarted)
      ? rawStarted
      : 0;
  if (started > 0 && guard > 0) {
    const rawNow = safeReadProp(input, "nowMs");
    if (typeof rawNow !== "number" || !Number.isFinite(rawNow) || rawNow - started < guard) {
      return freezeResult({ cut: false, sendCancel: false, reason: "echo_guard" });
    }
  }
  let allowed = false;
  try {
    const cancelAllowed = safeReadProp(input, "cancelAllowed");
    const rawAllowed =
      typeof cancelAllowed === "function" ? (cancelAllowed as () => unknown)() : cancelAllowed;
    allowed = rawAllowed === true;
  } catch {
    allowed = false;
  }
  if (!allowed) {
    return freezeResult({ cut: false, sendCancel: false, reason: "budget_exhausted" });
  }
  return freezeResult({ cut: true, sendCancel: true, reason: "speech_started" });
}
