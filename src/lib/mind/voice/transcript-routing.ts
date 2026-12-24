/** Where a voice-overlay transcript should go (not dictation). */

export type VoiceTranscriptRouting = {
  /** Overlay / notice copy of what was heard. */
  overlayTranscript: string;
  /** Composer draft must stay empty — voice turns belong in chat. */
  composerDraft: string;
  /** True when Direct/Orchestrator should create chat turns. */
  sendAsChatTurn: boolean;
};

const CONTROL_AND_BIDI_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

export function routeVoiceModeTranscript(transcript: string | null | undefined): VoiceTranscriptRouting {
  const text = typeof transcript === "string" ? transcript.replace(CONTROL_AND_BIDI_RE, "").trim() : "";
  return {
    overlayTranscript: text,
    composerDraft: "",
    sendAsChatTurn: Boolean(text),
  };
}
