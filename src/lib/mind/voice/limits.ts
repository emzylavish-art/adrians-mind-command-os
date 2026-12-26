/** Bounds for voice transcripts and Speak text. Oversized input is refused with visible errors. */

export const MAX_VOICE_TRANSCRIPT_CHARS = 4_000;
export const MAX_RAW_VOICE_TRANSCRIPT_CHARS = 65_536;
export const MAX_SPEAK_CHARS = 500;
export const MAX_OLLAMA_TRANSCRIPT_CHARS = 2_000;

const CONTROL_CHARS_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function boundRawText(text: string, max: number): string {
  if (typeof text !== "string" || max <= 0) return "";
  if (text.length <= max) return text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

export function clampWithoutSplitSurrogate(text: string, max: number): string {
  if (typeof text !== "string") return "";
  if (typeof max !== "number" || !Number.isFinite(max) || max <= 0) return "";
  const limit = Math.floor(max);
  if (limit <= 0) return "";
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end).trimEnd();
}

/** Strip NULs, C0/DEL/C1 controls (except tab/newline/CR), and BiDi marks/overrides/isolates. */
export function stripControlChars(raw: string): string {
  if (typeof raw !== "string") return "";
  return raw.replace(CONTROL_CHARS_RE, "");
}

export function clampSpeakText(text: string): string {
  const bounded = boundRawText(text, MAX_RAW_VOICE_TRANSCRIPT_CHARS);
  return clampWithoutSplitSurrogate(stripControlChars(bounded).trim(), MAX_SPEAK_CHARS);
}

export function sanitizeVoiceTranscript(raw: unknown):
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return Object.freeze({ ok: false as const, error: "The transcript was not readable. Nothing was sent." });
  }
  if (raw.length > MAX_RAW_VOICE_TRANSCRIPT_CHARS) {
    return Object.freeze({
      ok: false as const,
      error: `That transcript is too long (${raw.length} characters). Speak a shorter phrase and try again.`,
    });
  }
  const text = stripControlChars(raw).trim();
  if (!text) return Object.freeze({ ok: false as const, error: "No words were recognized. Nothing was sent." });
  if (text.length > MAX_VOICE_TRANSCRIPT_CHARS) {
    return Object.freeze({
      ok: false as const,
      error: `That transcript is too long (${text.length} characters). Speak a shorter phrase and try again.`,
    });
  }
  return Object.freeze({ ok: true as const, text });
}

export function clampOllamaTranscript(text: string): string {
  const bounded = boundRawText(text, MAX_RAW_VOICE_TRANSCRIPT_CHARS);
  return clampWithoutSplitSurrogate(stripControlChars(bounded).trim(), MAX_OLLAMA_TRANSCRIPT_CHARS);
}
