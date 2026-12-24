/** Pure state-normalization & transcript-sanitization guards for speak-path UI surfaces. */

import { clampLiveTranscript } from "../../../lib/mind/voice/live-transcript.ts";

export type VoiceOverlayPhase =
  | "idle"
  | "requesting_mic"
  | "getting_session"
  | "connecting"
  | "listening"
  | "processing"
  | "speaking"
  | "interrupted"
  | "error";

export type VoiceUiState = "idle" | "listening" | "thinking" | "speaking" | "interrupted";

export type LiveSpeakState =
  | "off"
  | "connecting"
  | "listening"
  | "user-speaking"
  | "assistant-speaking"
  | "interrupted"
  | "muted"
  | "error";

const OVERLAY_PHASES = new Set<string>([
  "idle",
  "requesting_mic",
  "getting_session",
  "connecting",
  "listening",
  "processing",
  "speaking",
  "interrupted",
  "error",
]);

const VOICE_UI_STATES = new Set<string>(["idle", "listening", "thinking", "speaking", "interrupted"]);

const LIVE_SPEAK_STATES = new Set<string>([
  "off",
  "connecting",
  "listening",
  "user-speaking",
  "assistant-speaking",
  "interrupted",
  "muted",
  "error",
]);

export const MAX_OVERLAY_TRANSCRIPT_CHARS = 2000;

/** Normalize an untrusted overlay phase token to a valid VoiceOverlayPhase (fallback: "idle"). */
export function normalizeVoiceOverlayPhase(raw: unknown): VoiceOverlayPhase {
  return typeof raw === "string" && OVERLAY_PHASES.has(raw) ? (raw as VoiceOverlayPhase) : "idle";
}

/** Normalize an untrusted stage state token to a valid VoiceUiState (fallback: "idle"). */
export function normalizeVoiceUiState(raw: unknown): VoiceUiState {
  return typeof raw === "string" && VOICE_UI_STATES.has(raw) ? (raw as VoiceUiState) : "idle";
}

/** Normalize an untrusted live-speak state token to a valid LiveSpeakState (fallback: "off"). */
export function normalizeLiveSpeakState(raw: unknown): LiveSpeakState {
  return typeof raw === "string" && LIVE_SPEAK_STATES.has(raw) ? (raw as LiveSpeakState) : "off";
}

/** Sanitize overlay transcript text (strip control/bidi override chars, clamp length, preserve surrogate pairs). */
export function sanitizeOverlayTranscript(raw: unknown, max = MAX_OVERLAY_TRANSCRIPT_CHARS): string {
  return clampLiveTranscript(raw, max);
}
