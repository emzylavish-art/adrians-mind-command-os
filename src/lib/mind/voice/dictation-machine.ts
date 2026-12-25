/** Pure dictation UI state machine — no DOM, no MediaRecorder. */

import { MAX_VOICE_ERROR_CHARS } from "./errors.ts";
import {
  MAX_VOICE_TRANSCRIPT_CHARS,
  clampWithoutSplitSurrogate,
  stripControlChars,
} from "./limits.ts";

export type DictationPhase = "idle" | "recording" | "transcribing";

export type DictationMachineState = {
  phase: DictationPhase;
  draft: string;
  status: string | null;
  peakLevel: number;
};

export type DictationAction =
  | { type: "start" }
  | { type: "toggle" }
  | { type: "level"; level: number }
  | { type: "stop_begin" }
  | { type: "stop_inserted"; text: string }
  | { type: "stop_empty" }
  | { type: "stop_silent" }
  | { type: "stop_error"; message: string }
  | { type: "cancel" }
  | { type: "overlay_open" };

function safeDraft(draft: unknown): string {
  return typeof draft === "string" ? draft : "";
}

function clampPeak(level: unknown): number {
  if (typeof level !== "number" || !Number.isFinite(level)) return 0;
  return Math.max(0, Math.min(1, level));
}

export function createDictationMachine(draft = ""): DictationMachineState {
  return {
    phase: "idle",
    draft: safeDraft(draft),
    status: null,
    peakLevel: 0,
  };
}

export function reduceDictation(
  state: DictationMachineState,
  action: DictationAction,
): DictationMachineState {
  if (!state || typeof state !== "object") return createDictationMachine();
  if (!action || typeof action !== "object") return state;
  switch (action.type) {
    case "start":
      if (state.phase !== "idle") return state;
      return {
        ...state,
        draft: safeDraft(state.draft),
        phase: "recording",
        status: "Dictation recording… Stop to insert text into the composer (nothing is sent).",
        peakLevel: 0,
      };
    case "toggle":
      if (state.phase === "idle") return reduceDictation(state, { type: "start" });
      if (state.phase === "recording") return reduceDictation(state, { type: "stop_begin" });
      return state;
    case "level": {
      if (state.phase !== "recording") return state;
      if (typeof action.level !== "number" || !Number.isFinite(action.level)) return state;
      const clamped = clampPeak(action.level);
      const currentPeak = clampPeak(state.peakLevel);
      return { ...state, draft: safeDraft(state.draft), peakLevel: Math.max(currentPeak, clamped) };
    }
    case "stop_begin":
      if (state.phase !== "recording") return state;
      return {
        ...state,
        draft: safeDraft(state.draft),
        phase: "transcribing",
        status: "Transcribing dictation…",
        peakLevel: clampPeak(state.peakLevel),
      };
    case "stop_inserted": {
      if (state.phase === "idle") return state;
      const stripped = typeof action.text === "string" ? stripControlChars(action.text).trim() : "";
      if (!stripped) return reduceDictation(state, { type: "stop_empty" });
      const text = clampWithoutSplitSurrogate(stripped, MAX_VOICE_TRANSCRIPT_CHARS);
      const base = safeDraft(state.draft).trimEnd();
      const nextDraft = !base ? text : `${base} ${text}`;
      return {
        phase: "idle",
        draft: nextDraft,
        status: "Dictation inserted into the composer. Nothing was sent.",
        peakLevel: 0,
      };
    }
    case "stop_empty":
      if (state.phase === "idle") return state;
      return {
        phase: "idle",
        draft: safeDraft(state.draft),
        status: "No speech detected. Nothing was inserted.",
        peakLevel: 0,
      };
    case "stop_silent":
      if (state.phase === "idle") return state;
      return {
        phase: "idle",
        draft: safeDraft(state.draft),
        status: "No speech detected. Nothing was inserted.",
        peakLevel: 0,
      };
    case "stop_error": {
      if (state.phase === "idle") return state;
      const rawMessage =
        typeof action.message === "string" ? stripControlChars(action.message).trim() : "";
      const message = rawMessage
        ? clampWithoutSplitSurrogate(rawMessage, MAX_VOICE_ERROR_CHARS)
        : "Dictation failed. Nothing was inserted.";
      return {
        phase: "idle",
        draft: safeDraft(state.draft),
        status: message,
        peakLevel: 0,
      };
    }
    case "cancel":
      if (state.phase === "idle") return state;
      return {
        phase: "idle",
        draft: safeDraft(state.draft),
        status: "Dictation cancelled. Nothing was inserted.",
        peakLevel: 0,
      };
    case "overlay_open":
      return {
        phase: "idle",
        draft: safeDraft(state.draft),
        status: null,
        peakLevel: 0,
      };
    default:
      return state;
  }
}

/** Peak RMS below this after a stop is treated as silence. */
export const DICTATION_SILENCE_PEAK = 0.02;
