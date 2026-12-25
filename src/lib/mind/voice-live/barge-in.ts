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
    return { cut: false, sendCancel: false, reason: "idle" };
  }
  let assistantPlaying = false;
  try {
    assistantPlaying = input.assistantPlaying === true;
  } catch {
    assistantPlaying = false;
  }
  if (!assistantPlaying) {
    return { cut: false, sendCancel: false, reason: "idle" };
  }
  let rawGuard: unknown;
  try {
    rawGuard = input.echoGuardMs;
  } catch {
    rawGuard = undefined;
  }
  const guard =
    typeof rawGuard === "number" && Number.isFinite(rawGuard)
      ? Math.max(0, rawGuard)
      : BARGE_IN_ECHO_GUARD_MS;
  let rawStarted: unknown;
  try {
    rawStarted = input.speakingStartedAtMs;
  } catch {
    rawStarted = 0;
  }
  const started =
    typeof rawStarted === "number" && Number.isFinite(rawStarted)
      ? rawStarted
      : 0;
  if (started > 0 && guard > 0) {
    let rawNow: unknown;
    try {
      rawNow = input.nowMs;
    } catch {
      rawNow = Number.NaN;
    }
    if (typeof rawNow !== "number" || !Number.isFinite(rawNow) || rawNow - started < guard) {
      return { cut: false, sendCancel: false, reason: "echo_guard" };
    }
  }
  let allowed = false;
  try {
    const rawAllowed =
      typeof input.cancelAllowed === "function" ? input.cancelAllowed() : input.cancelAllowed;
    allowed = rawAllowed === true;
  } catch {
    allowed = false;
  }
  if (!allowed) {
    return { cut: false, sendCancel: false, reason: "budget_exhausted" };
  }
  return { cut: true, sendCancel: true, reason: "speech_started" };
}
