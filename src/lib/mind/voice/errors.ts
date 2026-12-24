/** Map thrown / returned voice failures to always-visible user text. Never silent. */

import { stripControlChars } from "./limits.ts";

export const VOICE_SIGN_IN_REQUIRED =
  "Sign in is required. Open Sign in, then try Start voice again.";

export const VOICE_START_FAILED = "Voice capture could not start.";

export const VOICE_MIC_DENIED =
  "Microphone permission was denied. Allow the mic for this site, then try Start voice again.";

export const VOICE_MIC_MISSING =
  "No microphone was found. Connect a mic, then try Start voice again.";

export const VOICE_CONNECTION_DROPPED =
  "Voice connection dropped. The mic was released. Press Start voice to try again.";

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err && typeof (err as { message?: unknown }).message === "string") {
    return (err as { message: string }).message;
  }
  return "";
}

export function formatVoiceClientError(err: unknown): string {
  if (err && typeof err === "object" && "ok" in err && (err as { ok?: unknown }).ok === false) {
    const rawError = (err as { error?: unknown }).error;
    const message = typeof rawError === "string" ? stripControlChars(rawError).trim() : "";
    if (/^unauthorized\b/i.test(message)) return VOICE_SIGN_IN_REQUIRED;
    if (message) {
      const micFromError = formatMicCaptureError(message);
      if (micFromError) return micFromError;
      return message;
    }
  }
  const mic = formatMicCaptureError(err);
  if (mic) return mic;
  const trimmed = stripControlChars(extractErrorMessage(err)).trim();
  if (!trimmed) return VOICE_START_FAILED;
  if (/^unauthorized\b/i.test(trimmed)) return VOICE_SIGN_IN_REQUIRED;
  return trimmed;
}

export function formatMicCaptureError(err: unknown): string | null {
  const name =
    err && typeof err === "object" && "name" in err && typeof (err as { name?: unknown }).name === "string"
      ? (err as { name: string }).name.trim()
      : "";
  const message = stripControlChars(extractErrorMessage(err)).trim();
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

/** Only persist after the first client hydrate so the SSR default cannot clobber localStorage. */
export function shouldPersistVoiceMode(hydrated: boolean): boolean {
  return hydrated;
}
