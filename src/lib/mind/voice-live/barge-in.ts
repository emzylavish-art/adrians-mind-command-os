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
  if (input.assistantPlaying !== true) {
    return { cut: false, sendCancel: false, reason: "idle" };
  }
  const guard =
    typeof input.echoGuardMs === "number" && Number.isFinite(input.echoGuardMs)
      ? Math.max(0, input.echoGuardMs)
      : BARGE_IN_ECHO_GUARD_MS;
  const started =
    typeof input.speakingStartedAtMs === "number" && Number.isFinite(input.speakingStartedAtMs)
      ? input.speakingStartedAtMs
      : 0;
  if (started > 0 && guard > 0) {
    if (typeof input.nowMs !== "number" || !Number.isFinite(input.nowMs) || input.nowMs - started < guard) {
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
