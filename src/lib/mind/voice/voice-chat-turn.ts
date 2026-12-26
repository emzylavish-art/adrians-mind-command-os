/** Pure helpers for persisting voice-mode turns into the chat thread. */

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

let fallbackIdSeq = 0;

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

function safeReadField<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function generateFallbackId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall back to monotonic id */
  }
  fallbackIdSeq = (fallbackIdSeq + 1) % 1_000_000;
  return `voice-${Date.now()}-${fallbackIdSeq}-${Math.random().toString(36).slice(2, 10)}`;
}

export function buildVoiceChatTurn(input: {
  userText: string;
  assistantText: string;
  model?: string;
  nowIso?: string;
  idFactory?: () => string;
}): { user: VoiceChatMessage; assistant: VoiceChatMessage } | null {
  if (!input || typeof input !== "object") return null;
  const userText = cleanTurnText(safeReadField(() => input.userText, ""));
  const assistantText = cleanTurnText(safeReadField(() => input.assistantText, ""));
  if (!userText || !assistantText) return null;
  const cleanNowIso = cleanTurnText(safeReadField(() => input.nowIso, ""));
  const at = cleanNowIso || new Date().toISOString();
  const cleanModel = cleanTurnText(safeReadField(() => input.model, ""));
  const model = cleanModel || "voice-direct";
  const idFactory = safeReadField(
    () => (typeof input.idFactory === "function" ? input.idFactory : undefined),
    undefined,
  );
  const nextId = (avoid?: string): string => {
    if (idFactory) {
      try {
        const cleaned = cleanTurnText(idFactory());
        if (cleaned && cleaned !== avoid) return cleaned;
      } catch {
        /* fall back to generated UUID */
      }
    }
    let generated = generateFallbackId();
    if (generated === avoid) {
      generated = `${generated}-2`;
    }
    return generated;
  };
  const userId = nextId();
  const assistantId = nextId(userId);
  return {
    user: { id: userId, role: "user", content: userText, at },
    assistant: {
      id: assistantId,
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
  const ms = Math.round((samples / sampleRate) * 1000);
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return ms;
}
