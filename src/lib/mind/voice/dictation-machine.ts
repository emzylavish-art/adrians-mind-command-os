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

function safeRead<T>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T | undefined;
  } catch {
    return undefined;
  }
}

function safePhase(phase: unknown): DictationPhase | null {
  return phase === "idle" || phase === "recording" || phase === "transcribing" ? phase : null;
}

function safeDraft(draft: unknown): string {
  return typeof draft === "string" ? draft : "";
}

function safeStatus(status: unknown): string | null {
  return typeof status === "string" ? status : null;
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
  const actionType = safeRead<unknown>(action, "type");
  if (typeof actionType !== "string") return state;
  const phase = safePhase(safeRead<unknown>(state, "phase"));
  const draft = safeDraft(safeRead<unknown>(state, "draft"));
  const status = safeStatus(safeRead<unknown>(state, "status"));
  const peakLevel = clampPeak(safeRead<unknown>(state, "peakLevel"));

  switch (actionType) {
    case "start":
      if (phase !== "idle") return state;
      return {
        phase: "recording",
        draft,
        status: "Dictation recording… Stop to insert text into the composer (nothing is sent).",
        peakLevel: 0,
      };
    case "toggle":
      if (phase === "idle") return reduceDictation({ phase, draft, status, peakLevel }, { type: "start" });
      if (phase === "recording") {
        return reduceDictation({ phase, draft, status, peakLevel }, { type: "stop_begin" });
      }
      return state;
    case "level": {
      if (phase !== "recording") return state;
      const rawLevel = safeRead<unknown>(action, "level");
      if (typeof rawLevel !== "number" || !Number.isFinite(rawLevel)) return state;
      const clamped = clampPeak(rawLevel);
      return { phase: "recording", draft, status, peakLevel: Math.max(peakLevel, clamped) };
    }
    case "stop_begin":
      if (phase !== "recording") return state;
      return {
        phase: "transcribing",
        draft,
        status: "Transcribing dictation…",
        peakLevel,
      };
    case "stop_inserted": {
      if (phase !== "recording" && phase !== "transcribing") return state;
      const rawText = safeRead<unknown>(action, "text");
      const stripped = typeof rawText === "string" ? stripControlChars(rawText).trim() : "";
      if (!stripped) return reduceDictation({ phase, draft, status, peakLevel }, { type: "stop_empty" });
      const text = clampWithoutSplitSurrogate(stripped, MAX_VOICE_TRANSCRIPT_CHARS);
      const base = draft.trimEnd();
      const nextDraft = !base ? text : `${base} ${text}`;
      return {
        phase: "idle",
        draft: nextDraft,
        status: "Dictation inserted into the composer. Nothing was sent.",
        peakLevel: 0,
      };
    }
    case "stop_empty":
      if (phase !== "recording" && phase !== "transcribing") return state;
      return {
        phase: "idle",
        draft,
        status: "No speech detected. Nothing was inserted.",
        peakLevel: 0,
      };
    case "stop_silent":
      if (phase !== "recording" && phase !== "transcribing") return state;
      return {
        phase: "idle",
        draft,
        status: "No speech detected. Nothing was inserted.",
        peakLevel: 0,
      };
    case "stop_error": {
      if (phase !== "recording" && phase !== "transcribing") return state;
      const rawMessageInput = safeRead<unknown>(action, "message");
      const rawMessage =
        typeof rawMessageInput === "string" ? stripControlChars(rawMessageInput).trim() : "";
      const message = rawMessage
        ? clampWithoutSplitSurrogate(rawMessage, MAX_VOICE_ERROR_CHARS)
        : "Dictation failed. Nothing was inserted.";
      return {
        phase: "idle",
        draft,
        status: message,
        peakLevel: 0,
      };
    }
    case "cancel":
      if (phase !== "recording" && phase !== "transcribing") return state;
      return {
        phase: "idle",
        draft,
        status: "Dictation cancelled. Nothing was inserted.",
        peakLevel: 0,
      };
    case "overlay_open":
      return {
        phase: "idle",
        draft,
        status: null,
        peakLevel: 0,
      };
    default:
      return state;
  }
}

/** Peak RMS below this after a stop is treated as silence. */
export const DICTATION_SILENCE_PEAK = 0.02;
