/** Explicit Direct/Orchestrator voice connection stages with per-stage timeouts. */
import { stripControlChars } from "./limits.ts";

export type VoiceConnectStage =
  | "idle"
  | "requesting_mic"
  | "getting_session"
  | "connecting"
  | "listening"
  | "error";

export type VoiceConnectState = {
  stage: VoiceConnectStage;
  status: string;
  error: string | null;
};

export const VOICE_STAGE_TIMEOUT_MS = 10_000;

export const VOICE_STAGE_LABEL: Record<VoiceConnectStage, string> = {
  idle: "Voice mode",
  requesting_mic: "Requesting mic…",
  getting_session: "Getting session…",
  connecting: "Connecting…",
  listening: "Listening…",
  error: "Connection failed",
};

function labelForStage(stage: VoiceConnectStage, fallback: string): string {
  return typeof stage === "string" && Object.prototype.hasOwnProperty.call(VOICE_STAGE_LABEL, stage)
    ? VOICE_STAGE_LABEL[stage]
    : fallback;
}

export function createVoiceConnectState(): VoiceConnectState {
  return { stage: "idle", status: VOICE_STAGE_LABEL.idle, error: null };
}

export function enterStage(stage: Exclude<VoiceConnectStage, "error">): VoiceConnectState {
  const safeStage: Exclude<VoiceConnectStage, "error"> =
    typeof stage === "string" &&
    Object.prototype.hasOwnProperty.call(VOICE_STAGE_LABEL, stage) &&
    stage !== ("error" as string)
      ? stage
      : "idle";
  return { stage: safeStage, status: VOICE_STAGE_LABEL[safeStage], error: null };
}

export function failStage(stage: VoiceConnectStage, error: string): VoiceConnectState {
  const stageLabel = stage === "error" ? VOICE_STAGE_LABEL.idle : labelForStage(stage, VOICE_STAGE_LABEL.idle);
  const cleaned = typeof error === "string" ? stripControlChars(error).trim() : "";
  const cleanError = cleaned || "Unknown error";
  return {
    stage: "error",
    status: VOICE_STAGE_LABEL.error,
    error: `${stageLabel} failed: ${cleanError}`,
  };
}

export function stageTimeoutMessage(stage: VoiceConnectStage, timeoutMs = VOICE_STAGE_TIMEOUT_MS): string {
  const label = labelForStage(stage, "Voice");
  const safeMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : VOICE_STAGE_TIMEOUT_MS;
  return `${label.replace(/…$/, "")} timed out after ${safeMs / 1000}s. Check mic permission, sign-in, and the voice key, then Retry.`;
}

export function normalizeVoiceConnectError(caught: unknown): string {
  let raw = "";
  try {
    if (caught instanceof Error) {
      raw = typeof caught.message === "string" ? caught.message : "";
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
  const message = stripControlChars(raw).trim() || "Unknown error";
  if (message === "Unauthorized" || /unauthorized/i.test(message)) {
    return "Sign in is required to start voice (local preview: set VITE_AUTH_ENABLED=false in .grok/app-env.json).";
  }
  return message;
}
