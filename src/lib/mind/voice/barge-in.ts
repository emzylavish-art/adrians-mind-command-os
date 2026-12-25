/** Pure barge-in / interruption cutoff state machine for voice overlay. */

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

function safeNonNegMs(ms: number): number {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return 0;
  return ms > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : ms;
}

function safeAddMs(a: number, b: number): number {
  const sum = safeNonNegMs(a) + safeNonNegMs(b);
  return Number.isFinite(sum) && sum <= Number.MAX_SAFE_INTEGER ? sum : Number.MAX_SAFE_INTEGER;
}

export function createBargeInState(): BargeInState {
  return { phase: "idle", status: "Voice mode", hotMs: 0, speakingElapsedMs: 0 };
}

export function isInEchoGuard(state: BargeInState): boolean {
  if (!state || typeof state !== "object") return false;
  return state.phase === "speaking" && safeNonNegMs(state.speakingElapsedMs) < BARGE_IN_ECHO_GUARD_MS;
}

export function speakingMinVisibleMet(state: BargeInState): boolean {
  if (!state || typeof state !== "object") return false;
  return state.phase === "speaking" && safeNonNegMs(state.speakingElapsedMs) >= SPEAKING_MIN_VISIBLE_MS;
}

export function reduceBargeIn(state: BargeInState, action: BargeInAction): BargeInState {
  if (!state || typeof state !== "object") return createBargeInState();
  if (!action || typeof action !== "object") return state;

  switch (action.type) {
    case "session_listening":
      return { phase: "listening", status: "Listening…", hotMs: 0, speakingElapsedMs: 0 };
    case "session_speaking":
      return { phase: "speaking", status: "Speaking…", hotMs: 0, speakingElapsedMs: 0 };
    case "session_idle":
      return { phase: "idle", status: "Voice mode", hotMs: 0, speakingElapsedMs: 0 };
    case "tick": {
      if (state.phase !== "speaking") return state;
      const speakingElapsedMs = safeAddMs(state.speakingElapsedMs, action.dtMs);
      return {
        ...state,
        hotMs: safeNonNegMs(state.hotMs),
        speakingElapsedMs,
      };
    }
    case "speech_started":
      if (state.phase !== "speaking") {
        // Never resurrect an idle session or clobber an active interrupted state on late VAD events.
        if (state.phase === "idle" || state.phase === "interrupted") return state;
        return { phase: "listening", status: "Listening…", hotMs: 0, speakingElapsedMs: 0 };
      }
      // Server VAD during playback — honor only after echo-guard so TTS does not barge itself in.
      if (isInEchoGuard(state)) return state;
      return { phase: "interrupted", status: "Interrupted — listening", hotMs: 0, speakingElapsedMs: 0 };
    case "manual_interrupt":
      if (state.phase !== "speaking" && state.phase !== "interrupted") return state;
      if (
        state.phase === "interrupted" &&
        state.hotMs === 0 &&
        state.speakingElapsedMs === 0 &&
        state.status === "Interrupted — listening"
      ) {
        return state;
      }
      return { phase: "interrupted", status: "Interrupted — listening", hotMs: 0, speakingElapsedMs: 0 };
    case "local_rms": {
      if (state.phase !== "speaking") {
        if (state.hotMs === 0 && state.speakingElapsedMs === 0) return state;
        return { ...state, hotMs: 0, speakingElapsedMs: 0 };
      }
      const prevElapsed = safeNonNegMs(state.speakingElapsedMs);
      const dt = safeNonNegMs(action.dtMs);
      const speakingElapsedMs = safeAddMs(prevElapsed, dt);
      const nextBase = { ...state, speakingElapsedMs };
      if (isInEchoGuard(nextBase)) return { ...nextBase, hotMs: 0 };
      if (typeof action.level !== "number" || !Number.isFinite(action.level) || action.level < BARGE_IN_RMS_THRESHOLD) {
        return { ...nextBase, hotMs: 0 };
      }
      // Only count time spent after the echo-guard window toward the barge-in hold.
      const postGuardDt =
        prevElapsed < BARGE_IN_ECHO_GUARD_MS
          ? Math.max(0, speakingElapsedMs - BARGE_IN_ECHO_GUARD_MS)
          : dt;
      const hotMs = safeAddMs(state.hotMs, postGuardDt);
      if (hotMs >= BARGE_IN_HOLD_MS) {
        return { phase: "interrupted", status: "Interrupted — listening", hotMs: 0, speakingElapsedMs: 0 };
      }
      return { ...nextBase, hotMs };
    }
    case "resume_listening":
      if (state.phase === "idle") return state;
      return { phase: "listening", status: "Listening…", hotMs: 0, speakingElapsedMs: 0 };
    default:
      return state;
  }
}

/** True when the machine just crossed into interrupted and playback must be cut. */
export function shouldCutPlayback(prev: BargeInState, next: BargeInState): boolean {
  if (!prev || typeof prev !== "object" || !next || typeof next !== "object") return false;
  return prev.phase === "speaking" && next.phase === "interrupted";
}
