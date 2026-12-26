/** Map thrown / returned voice failures to always-visible user text. Never silent. */

import { clampWithoutSplitSurrogate, stripControlChars } from "./limits.ts";

export const MAX_VOICE_ERROR_CHARS = 500;
export const MAX_RAW_VOICE_ERROR_CHARS = 4_096;

export const VOICE_SIGN_IN_REQUIRED =
  "Sign in is required. Open Sign in, then try Start voice again.";

export const VOICE_START_FAILED = "Voice capture could not start.";

export const VOICE_MIC_DENIED =
  "Microphone permission was denied. Allow the mic for this site, then try Start voice again.";

export const VOICE_MIC_MISSING =
  "No microphone was found. Connect a mic, then try Start voice again.";

export const VOICE_CONNECTION_DROPPED =
  "Voice connection dropped. The mic was released. Press Start voice to try again.";

function safeReadProp(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function sanitizeRawErrorText(raw: string): string {
  const bounded =
    raw.length > MAX_RAW_VOICE_ERROR_CHARS
      ? clampWithoutSplitSurrogate(raw, MAX_RAW_VOICE_ERROR_CHARS)
      : raw;
  return stripControlChars(bounded).trim();
}

function extractErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  const msg = safeReadProp(err, "message");
  return typeof msg === "string" ? msg : "";
}

function matchMicCaptureError(rawName: unknown, rawMessage: string): string | null {
  const name = typeof rawName === "string" ? sanitizeRawErrorText(rawName) : "";
  const message = sanitizeRawErrorText(rawMessage);
  if (
    name === "NotAllowedError" ||
    name === "PermissionDeniedError" ||
    /permission|not allowed|denied/i.test(message)
  ) {
    return VOICE_MIC_DENIED;
  }
  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    /not found|no device|Requested device not found/i.test(message)
  ) {
    return VOICE_MIC_MISSING;
  }
  return null;
}

export function formatVoiceClientError(err: unknown): string {
  if (safeReadProp(err, "ok") === false) {
    const rawError = safeReadProp(err, "error");
    const message = typeof rawError === "string" ? sanitizeRawErrorText(rawError) : "";
    if (/^unauthorized\b/i.test(message)) return VOICE_SIGN_IN_REQUIRED;
    if (message) {
      const micFromError = matchMicCaptureError(undefined, message);
      if (micFromError) return micFromError;
      return clampWithoutSplitSurrogate(message, MAX_VOICE_ERROR_CHARS);
    }
  }
  const rawName = safeReadProp(err, "name");
  const rawMessage = extractErrorMessage(err);
  const mic = matchMicCaptureError(rawName, rawMessage);
  if (mic) return mic;
  const trimmed = sanitizeRawErrorText(rawMessage);
  if (!trimmed) return VOICE_START_FAILED;
  if (/^unauthorized\b/i.test(trimmed)) return VOICE_SIGN_IN_REQUIRED;
  return clampWithoutSplitSurrogate(trimmed, MAX_VOICE_ERROR_CHARS);
}

export function formatMicCaptureError(err: unknown): string | null {
  return matchMicCaptureError(safeReadProp(err, "name"), extractErrorMessage(err));
}

/** Only persist after the first client hydrate so the SSR default cannot clobber localStorage. */
export function shouldPersistVoiceMode(hydrated: boolean): boolean {
  return hydrated === true;
}
