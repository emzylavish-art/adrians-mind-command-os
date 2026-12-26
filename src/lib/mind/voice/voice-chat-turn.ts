/** Pure helpers for persisting voice-mode turns into the chat thread. */

import {
  MAX_RAW_VOICE_TRANSCRIPT_CHARS,
  clampWithoutSplitSurrogate,
  stripControlChars,
} from "./limits.ts";

export const MAX_VOICE_TURN_META_CHARS = 256;

let fallbackIdSeq = 0;

export type VoiceChatMessage = {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly at: string;
  readonly model?: string;
};

function cleanTurnText(value: unknown, maxRawChars = MAX_RAW_VOICE_TRANSCRIPT_CHARS): string {
  if (typeof value !== "string") return "";
  const bounded =
    value.length > maxRawChars ? clampWithoutSplitSurrogate(value, maxRawChars) : value;
  return stripControlChars(bounded).trim();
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
}): Readonly<{ user: VoiceChatMessage; assistant: VoiceChatMessage }> | null {
  if (!input || typeof input !== "object") return null;
  const userText = cleanTurnText(safeReadField(() => input.userText, ""));
  const assistantText = cleanTurnText(safeReadField(() => input.assistantText, ""));
  if (!userText || !assistantText) return null;
  const cleanNowIso = cleanTurnText(
    safeReadField(() => input.nowIso, ""),
    MAX_VOICE_TURN_META_CHARS,
  );
  const at = cleanNowIso || new Date().toISOString();
  const cleanModel = cleanTurnText(
    safeReadField(() => input.model, ""),
    MAX_VOICE_TURN_META_CHARS,
  );
  const model = cleanModel || "voice-direct";
  const idFactory = safeReadField(() => {
    const fn = input.idFactory;
    return typeof fn === "function" ? fn : undefined;
  }, undefined);
  const nextId = (avoid?: string): string => {
    if (idFactory) {
      try {
        const cleaned = cleanTurnText(idFactory(), MAX_VOICE_TURN_META_CHARS);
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
  return Object.freeze({
    user: Object.freeze({ id: userId, role: "user" as const, content: userText, at }),
    assistant: Object.freeze({
      id: assistantId,
      role: "assistant" as const,
      content: assistantText,
      at,
      model,
    }),
  });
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
