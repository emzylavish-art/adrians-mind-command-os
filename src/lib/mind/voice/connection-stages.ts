/** Explicit Direct/Orchestrator voice connection stages with per-stage timeouts. */
import { MAX_VOICE_ERROR_CHARS } from "./errors.ts";
import { clampWithoutSplitSurrogate, stripControlChars } from "./limits.ts";

export type VoiceConnectStage =
  | "idle"
  | "requesting_mic"
  | "getting_session"
  | "connecting"
  | "listening"
  | "error";

export type VoiceConnectState = {
  readonly stage: VoiceConnectStage;
  readonly status: string;
  readonly error: string | null;
};

export const VOICE_STAGE_TIMEOUT_MS = 10_000;
export const MAX_VOICE_STAGE_TIMEOUT_MS = 3_600_000;
export const MAX_RAW_CONNECT_ERROR_CHARS = 4_096;

export const VOICE_STAGE_LABEL: Readonly<Record<VoiceConnectStage, string>> = Object.freeze({
  idle: "Voice mode",
  requesting_mic: "Requesting mic…",
  getting_session: "Getting session…",
  connecting: "Connecting…",
  listening: "Listening…",
  error: "Connection failed",
});

function labelForStage(stage: VoiceConnectStage, fallback: string): string {
  return typeof stage === "string" && Object.prototype.hasOwnProperty.call(VOICE_STAGE_LABEL, stage)
    ? VOICE_STAGE_LABEL[stage]
    : fallback;
}

function sanitizeRawConnectError(raw: string): string {
  const bounded =
    raw.length > MAX_RAW_CONNECT_ERROR_CHARS
      ? clampWithoutSplitSurrogate(raw, MAX_RAW_CONNECT_ERROR_CHARS)
      : raw;
  return stripControlChars(bounded).trim();
}

export function createVoiceConnectState(): VoiceConnectState {
  return Object.freeze({ stage: "idle", status: VOICE_STAGE_LABEL.idle, error: null });
}

export function enterStage(stage: Exclude<VoiceConnectStage, "error">): VoiceConnectState {
  const safeStage: Exclude<VoiceConnectStage, "error"> =
    typeof stage === "string" &&
    Object.prototype.hasOwnProperty.call(VOICE_STAGE_LABEL, stage) &&
    stage !== ("error" as string)
      ? stage
      : "idle";
  return Object.freeze({ stage: safeStage, status: VOICE_STAGE_LABEL[safeStage], error: null });
}

export function failStage(stage: VoiceConnectStage, error: string): VoiceConnectState {
  const stageLabel = stage === "error" ? VOICE_STAGE_LABEL.idle : labelForStage(stage, VOICE_STAGE_LABEL.idle);
  const cleaned = typeof error === "string" ? sanitizeRawConnectError(error) : "";
  const cleanError = cleaned
    ? clampWithoutSplitSurrogate(cleaned, MAX_VOICE_ERROR_CHARS)
    : "Unknown error";
  return Object.freeze({
    stage: "error",
    status: VOICE_STAGE_LABEL.error,
    error: `${stageLabel} failed: ${cleanError}`,
  });
}

export function stageTimeoutMessage(stage: VoiceConnectStage, timeoutMs = VOICE_STAGE_TIMEOUT_MS): string {
  const label = labelForStage(stage, "Voice");
  const safeMs =
    typeof timeoutMs === "number" &&
    Number.isFinite(timeoutMs) &&
    timeoutMs >= 1 &&
    timeoutMs <= MAX_VOICE_STAGE_TIMEOUT_MS
      ? timeoutMs
      : VOICE_STAGE_TIMEOUT_MS;
  const seconds = Number((safeMs / 1000).toFixed(3));
  return `${label.replace(/…$/, "")} timed out after ${seconds}s. Check mic permission, sign-in, and the voice key, then Retry.`;
}

export function normalizeVoiceConnectError(caught: unknown): string {
  let raw = "";
  try {
    if (caught instanceof Error) {
      const msg = caught.message;
      raw = typeof msg === "string" ? msg : "";
    } else if (typeof caught === "string") {
      raw = caught;
    } else if (caught && typeof caught === "object" && "message" in caught) {
      const msg = (caught as { message: unknown }).message;
      if (typeof msg === "string") raw = msg;
    } else if (caught != null) {
      const str = String(caught);
      raw = str === "[object Object]" ? "" : str;
    }
  } catch {
    raw = "";
  }
  const message = sanitizeRawConnectError(raw) || "Unknown error";
  if (message === "Unauthorized" || /unauthorized/i.test(message)) {
    return "Sign in is required to start voice (local preview: set VITE_AUTH_ENABLED=false in .grok/app-env.json).";
  }
  return clampWithoutSplitSurrogate(message, MAX_VOICE_ERROR_CHARS);
}
