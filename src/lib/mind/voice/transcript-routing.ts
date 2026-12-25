/** Where a voice-overlay transcript should go (not dictation). */

export type VoiceTranscriptRouting = {
  /** Overlay / notice copy of what was heard. */
  overlayTranscript: string;
  /** Composer draft must stay empty — voice turns belong in chat. */
  composerDraft: string;
  /** True when Direct/Orchestrator should create chat turns. */
  sendAsChatTurn: boolean;
};

export const MAX_VOICE_TRANSCRIPT_CHARS = 4_000;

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
  const cleaned = typeof transcript === "string" ? transcript.replace(CONTROL_AND_BIDI_RE, "").trim() : "";
  const text = sliceWithoutSplitSurrogate(cleaned, MAX_VOICE_TRANSCRIPT_CHARS).trim();
  return {
    overlayTranscript: text,
    composerDraft: "",
    sendAsChatTurn: Boolean(text),
  };
}
