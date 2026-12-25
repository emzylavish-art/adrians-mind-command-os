/** Bounds for voice transcripts and Speak text. Oversized input is refused with visible errors. */

export const MAX_VOICE_TRANSCRIPT_CHARS = 4_000;
export const MAX_RAW_VOICE_TRANSCRIPT_CHARS = 65_536;
export const MAX_SPEAK_CHARS = 500;
export const MAX_OLLAMA_TRANSCRIPT_CHARS = 2_000;

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

export function clampWithoutSplitSurrogate(text: string, max: number): string {
  if (typeof text !== "string") return "";
  if (typeof max !== "number" || !Number.isFinite(max) || max <= 0) return "";
  const limit = Math.floor(max);
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end).trimEnd();
}

/** Strip NULs, C0/DEL/C1 controls (except tab/newline/CR), and BiDi override/isolate controls. */
export function stripControlChars(raw: string): string {
  if (typeof raw !== "string") return "";
  return raw.replace(CONTROL_CHARS_RE, "");
}

export function clampSpeakText(text: string): string {
  return clampWithoutSplitSurrogate(stripControlChars(text).trim(), MAX_SPEAK_CHARS);
}

export function sanitizeVoiceTranscript(raw: unknown):
  | { ok: true; text: string }
  | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "The transcript was not readable. Nothing was sent." };
  }
  if (raw.length > MAX_RAW_VOICE_TRANSCRIPT_CHARS) {
    return {
      ok: false,
      error: `That transcript is too long (${raw.length} characters). Speak a shorter phrase and try again.`,
    };
  }
  const text = stripControlChars(raw).trim();
  if (!text) return { ok: false, error: "No words were recognized. Nothing was sent." };
  if (text.length > MAX_VOICE_TRANSCRIPT_CHARS) {
    return {
      ok: false,
      error: `That transcript is too long (${text.length} characters). Speak a shorter phrase and try again.`,
    };
  }
  return { ok: true, text };
}

export function clampOllamaTranscript(text: string): string {
  return clampWithoutSplitSurrogate(stripControlChars(text).trim(), MAX_OLLAMA_TRANSCRIPT_CHARS);
}
