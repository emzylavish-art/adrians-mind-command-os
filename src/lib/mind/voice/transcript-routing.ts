/** Where a voice-overlay transcript should go (not dictation). */
import { MAX_RAW_VOICE_TRANSCRIPT_CHARS, MAX_VOICE_TRANSCRIPT_CHARS } from "./limits.ts";

export { MAX_VOICE_TRANSCRIPT_CHARS };

export type VoiceTranscriptRouting = {
  /** Overlay / notice copy of what was heard. */
  readonly overlayTranscript: string;
  /** Composer draft must stay empty — voice turns belong in chat. */
  readonly composerDraft: string;
  /** True when Direct/Orchestrator should create chat turns. */
  readonly sendAsChatTurn: boolean;
};

const CONTROL_AND_BIDI_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

function sliceWithoutSplitSurrogate(text: string, max: number): string {
  if (max <= 0 || text.length <= max) return max <= 0 ? "" : text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

export function routeVoiceModeTranscript(transcript: string | null | undefined): VoiceTranscriptRouting {
  const bounded =
    typeof transcript === "string"
      ? sliceWithoutSplitSurrogate(transcript, MAX_RAW_VOICE_TRANSCRIPT_CHARS)
      : "";
  const cleaned = bounded ? bounded.replace(CONTROL_AND_BIDI_RE, "").trim() : "";
  const text = sliceWithoutSplitSurrogate(cleaned, MAX_VOICE_TRANSCRIPT_CHARS).trim();
  return Object.freeze({
    overlayTranscript: text,
    composerDraft: "",
    sendAsChatTurn: Boolean(text),
  });
}
