/** Pure barge-in / interruption cutoff state machine for voice overlay. */

import { clampWithoutSplitSurrogate, stripControlChars } from "./limits.ts";

export type BargeInPhase = "idle" | "listening" | "speaking" | "interrupted";

export type BargeInState = {
  phase: BargeInPhase;
  status: string;
  /** ms of continuous local RMS above threshold while speaking */
  hotMs: number;
  /** ms elapsed since speaking started (for echo-guard + min visible) */
  speakingElapsedMs: number;
};

export type BargeInAction =
  | { type: "session_listening" }
  | { type: "session_speaking" }
  | { type: "session_idle" }
  | { type: "speech_started" }
  | { type: "local_rms"; level: number; dtMs: number }
  | { type: "manual_interrupt" }
  | { type: "resume_listening" }
  | { type: "tick"; dtMs: number };

export const BARGE_IN_RMS_THRESHOLD = 0.12;
export const BARGE_IN_HOLD_MS = 150;
/** Ignore mic/VAD barge-in briefly so TTS echo cannot cut itself off. */
export const BARGE_IN_ECHO_GUARD_MS = 900;
/** Keep Speaking visible long enough for testers to hit Interrupt. */
export const SPEAKING_MIN_VISIBLE_MS = 900;
export const MAX_BARGE_IN_STATUS_CHARS = 160;

function safeNonNegMs(ms: unknown): number {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return 0;
  return ms > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : ms;
}

function safeAddMs(a: number, b: number): number {
  const sum = safeNonNegMs(a) + safeNonNegMs(b);
  return Number.isFinite(sum) && sum <= Number.MAX_SAFE_INTEGER ? sum : Number.MAX_SAFE_INTEGER;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeRead<T>(obj: unknown, key: string): T | undefined {
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function sanitizeStatus(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const bounded = clampWithoutSplitSurrogate(raw, MAX_BARGE_IN_STATUS_CHARS * 4);
  const cleaned = clampWithoutSplitSurrogate(stripControlChars(bounded).trim(), MAX_BARGE_IN_STATUS_CHARS);
  return cleaned || fallback;
}

function freezeState(
  phase: BargeInPhase,
  status: string,
  hotMs: number,
  speakingElapsedMs: number,
): BargeInState {
  return Object.freeze({ phase, status, hotMs, speakingElapsedMs });
}

export function createBargeInState(): BargeInState {
  return freezeState("idle", "Voice mode", 0, 0);
}

export function isInEchoGuard(state: BargeInState): boolean {
  if (!isPlainObject(state)) return false;
  return safeRead<unknown>(state, "phase") === "speaking" &&
    safeNonNegMs(safeRead<unknown>(state, "speakingElapsedMs")) < BARGE_IN_ECHO_GUARD_MS;
}

export function speakingMinVisibleMet(state: BargeInState): boolean {
  if (!isPlainObject(state)) return false;
  return safeRead<unknown>(state, "phase") === "speaking" &&
    safeNonNegMs(safeRead<unknown>(state, "speakingElapsedMs")) >= SPEAKING_MIN_VISIBLE_MS;
}

export function reduceBargeIn(state: BargeInState, action: BargeInAction): BargeInState {
  if (!isPlainObject(state)) return createBargeInState();
  if (!isPlainObject(action)) return state;

  const actionType = safeRead<unknown>(action, "type");
  const phase = safeRead<unknown>(state, "phase");

  switch (actionType) {
    case "session_listening":
      return freezeState("listening", "Listening…", 0, 0);
    case "session_speaking":
      return freezeState("speaking", "Speaking…", 0, 0);
    case "session_idle":
      return freezeState("idle", "Voice mode", 0, 0);
    case "tick": {
      if (phase !== "speaking") return state;
      const status = sanitizeStatus(safeRead<unknown>(state, "status"), "Speaking…");
      const hotMs = safeNonNegMs(safeRead<unknown>(state, "hotMs"));
      const speakingElapsedMs = safeAddMs(
        safeNonNegMs(safeRead<unknown>(state, "speakingElapsedMs")),
        safeNonNegMs(safeRead<unknown>(action, "dtMs")),
      );
      return freezeState("speaking", status, hotMs, speakingElapsedMs);
    }
    case "speech_started": {
      if (phase !== "speaking") {
        // Never resurrect an idle session or clobber an active interrupted state on late VAD events.
        if (phase === "idle" || phase === "interrupted") return state;
        return freezeState("listening", "Listening…", 0, 0);
      }
      // Server VAD during playback — honor only after echo-guard so TTS does not barge itself in.
      if (safeNonNegMs(safeRead<unknown>(state, "speakingElapsedMs")) < BARGE_IN_ECHO_GUARD_MS) {
        return state;
      }
      return freezeState("interrupted", "Interrupted — listening", 0, 0);
    }
    case "manual_interrupt": {
      if (phase !== "speaking" && phase !== "interrupted") return state;
      const hotMs = safeRead<unknown>(state, "hotMs");
      const speakingElapsedMs = safeRead<unknown>(state, "speakingElapsedMs");
      const status = safeRead<unknown>(state, "status");
      if (
        phase === "interrupted" &&
        hotMs === 0 &&
        speakingElapsedMs === 0 &&
        status === "Interrupted — listening"
      ) {
        return state;
      }
      return freezeState("interrupted", "Interrupted — listening", 0, 0);
    }
    case "local_rms": {
      const rawHot = safeRead<unknown>(state, "hotMs");
      const rawElapsed = safeRead<unknown>(state, "speakingElapsedMs");
      if (phase !== "speaking") {
        if (rawHot === 0 && rawElapsed === 0) return state;
        const safePhase: BargeInPhase =
          phase === "idle" || phase === "listening" || phase === "interrupted" ? phase : "idle";
        const status = sanitizeStatus(safeRead<unknown>(state, "status"), "Voice mode");
        return freezeState(safePhase, status, 0, 0);
      }
      const status = sanitizeStatus(safeRead<unknown>(state, "status"), "Speaking…");
      const prevElapsed = safeNonNegMs(rawElapsed);
      const dt = safeNonNegMs(safeRead<unknown>(action, "dtMs"));
      const speakingElapsedMs = safeAddMs(prevElapsed, dt);
      if (speakingElapsedMs < BARGE_IN_ECHO_GUARD_MS) {
        return freezeState("speaking", status, 0, speakingElapsedMs);
      }
      const level = safeRead<unknown>(action, "level");
      if (typeof level !== "number" || !Number.isFinite(level) || level < BARGE_IN_RMS_THRESHOLD) {
        return freezeState("speaking", status, 0, speakingElapsedMs);
      }
      // Only count time spent after the echo-guard window toward the barge-in hold.
      const postGuardDt =
        prevElapsed < BARGE_IN_ECHO_GUARD_MS
          ? Math.max(0, speakingElapsedMs - BARGE_IN_ECHO_GUARD_MS)
          : dt;
      const hotMs = safeAddMs(safeNonNegMs(rawHot), postGuardDt);
      if (hotMs >= BARGE_IN_HOLD_MS) {
        return freezeState("interrupted", "Interrupted — listening", 0, 0);
      }
      return freezeState("speaking", status, hotMs, speakingElapsedMs);
    }
    case "resume_listening":
      if (phase === "idle") return state;
      return freezeState("listening", "Listening…", 0, 0);
    default:
      return state;
  }
}

/** True when the machine just crossed into interrupted and playback must be cut. */
export function shouldCutPlayback(prev: BargeInState, next: BargeInState): boolean {
  if (!isPlainObject(prev) || !isPlainObject(next)) return false;
  return safeRead<unknown>(prev, "phase") === "speaking" && safeRead<unknown>(next, "phase") === "interrupted";
}
