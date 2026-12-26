/** Live interim/final transcript chip helpers (voice UI only). */
import { MAX_RAW_VOICE_TRANSCRIPT_CHARS, MAX_VOICE_TRANSCRIPT_CHARS } from "./limits.ts";

export const MAX_LIVE_TRANSCRIPT_CHARS = 240;
export const LIVE_TRANSCRIPT_DOCS_NOTE =
  "Live transcript is plain text, capped, cleared on stop and mode switch, and announced via aria-live.";

const CONTROL_AND_BIDI_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function safeRead(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return undefined;
  try {
    return (obj as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

function boundRawText(raw: string): string {
  if (raw.length <= MAX_RAW_VOICE_TRANSCRIPT_CHARS) return raw;
  let end = MAX_RAW_VOICE_TRANSCRIPT_CHARS;
  const code = raw.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return raw.slice(0, end);
}

/** Strip controls and hard-cap length for on-screen live text. */
export function clampLiveTranscript(raw: unknown, max = MAX_LIVE_TRANSCRIPT_CHARS): string {
  if (typeof raw !== "string") return "";
  const rawMax = typeof max === "number" && Number.isFinite(max) ? Math.floor(max) : MAX_LIVE_TRANSCRIPT_CHARS;
  if (rawMax <= 0) return "";
  const effectiveMax = Math.min(rawMax, MAX_VOICE_TRANSCRIPT_CHARS);
  const cleaned = boundRawText(raw).replace(CONTROL_AND_BIDI_RE, "").trim();
  if (!cleaned) return "";
  if (cleaned.length <= effectiveMax) return cleaned;
  let sliced = cleaned.slice(0, effectiveMax);
  // Avoid splitting a UTF-16 surrogate pair at the cap boundary.
  if (sliced.length > 0) {
    const lastCode = sliced.charCodeAt(sliced.length - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      sliced = sliced.slice(0, -1);
    }
  }
  return sliced.trimEnd();
}

/** Decide display text: prefer final, else interim; never HTML. */
export function resolveLiveTranscriptDisplay(input?: {
  interim?: string | null;
  final?: string | null;
  max?: number;
} | null): string {
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const rawMax = safeRead(input, "max");
  const max = typeof rawMax === "number" ? rawMax : undefined;
  const rawFinal = safeRead(input, "final");
  const finalText = clampLiveTranscript(rawFinal ?? "", max);
  if (finalText) return finalText;
  const rawInterim = safeRead(input, "interim");
  return clampLiveTranscript(rawInterim ?? "", max);
}

export function shouldClearLiveTranscriptOnModeSwitch(
  previousMode: string | null | undefined,
  nextMode: string | null | undefined,
): boolean {
  const prev = typeof previousMode === "string" ? boundRawText(previousMode).replace(CONTROL_AND_BIDI_RE, "").trim() : "";
  const next = typeof nextMode === "string" ? boundRawText(nextMode).replace(CONTROL_AND_BIDI_RE, "").trim() : "";
  if (!prev || !next) return false;
  return prev !== next;
}
