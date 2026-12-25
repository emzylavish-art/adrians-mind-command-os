/** Pure helpers for persisting voice-mode turns into the chat thread. */

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

export type VoiceChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  at: string;
  model?: string;
};

function cleanTurnText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(CONTROL_CHARS_RE, "").trim();
}

export function buildVoiceChatTurn(input: {
  userText: string;
  assistantText: string;
  model?: string;
  nowIso?: string;
  idFactory?: () => string;
}): { user: VoiceChatMessage; assistant: VoiceChatMessage } | null {
  if (!input || typeof input !== "object") return null;
  const userText = cleanTurnText(input.userText);
  const assistantText = cleanTurnText(input.assistantText);
  if (!userText || !assistantText) return null;
  const cleanNowIso = cleanTurnText(input.nowIso);
  const at = cleanNowIso || new Date().toISOString();
  const cleanModel = cleanTurnText(input.model);
  const model = cleanModel || "voice-direct";
  const nextId = (): string => {
    if (typeof input.idFactory === "function") {
      try {
        const cleaned = cleanTurnText(input.idFactory());
        if (cleaned) return cleaned;
      } catch {
        /* fall back to randomUUID */
      }
    }
    return crypto.randomUUID();
  };
  return {
    user: { id: nextId(), role: "user", content: userText, at },
    assistant: {
      id: nextId(),
      role: "assistant",
      content: assistantText,
      at,
      model,
    },
  };
}

/** PCM16 mono duration from raw byte length. */
export function pcm16MonoDurationMs(byteLength: number, sampleRate: number): number {
  if (!Number.isFinite(byteLength) || !Number.isFinite(sampleRate)) return 0;
  if (byteLength <= 0 || sampleRate <= 0) return 0;
  const samples = Math.floor(byteLength / 2);
  return Math.round((samples / sampleRate) * 1000);
}
