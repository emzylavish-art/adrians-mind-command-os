export type SpeechProviderChoice = "xai" | "openai" | `custom:${string}`;
export type VoiceStages = { inputProvider: SpeechProviderChoice | "handy"; answerProvider: "chat"; outputProvider: SpeechProviderChoice | "browser"; outputFallbackProvider: "browser" | null };
export const VOICE_STAGES_KEY = "amcos.voice.stages.v1";
export const DEFAULT_VOICE_STAGES: VoiceStages = { inputProvider: "xai", answerProvider: "chat", outputProvider: "xai", outputFallbackProvider: null };
export function isSpeechProviderChoice(value: unknown): value is SpeechProviderChoice {
  return value === "xai" || value === "openai" || (typeof value === "string" && /^custom:[a-f0-9-]{36}$/i.test(value));
}

/** Pass the account-owned preference adapter, not global browser storage. */
export function loadVoiceStages(storage: Pick<Storage, "getItem"> | null | undefined): VoiceStages {
  try {
    const raw = storage?.getItem(VOICE_STAGES_KEY);
    const value = raw ? JSON.parse(raw) : {};
    const outputProvider = value.outputProvider === "browser" || isSpeechProviderChoice(value.outputProvider) ? value.outputProvider : "xai";
    return { inputProvider: value.inputProvider === "handy" || isSpeechProviderChoice(value.inputProvider) ? value.inputProvider : "xai", answerProvider: "chat", outputProvider, outputFallbackProvider: outputProvider !== "browser" && value.outputFallbackProvider === "browser" ? "browser" : null };
  } catch { return { ...DEFAULT_VOICE_STAGES }; }
}

export function shouldUseBrowserSpeechFallback(input: { primaryProvider: string; fallbackProvider: string | null | undefined; freeOnly: boolean; aborted: boolean }): boolean {
  return input.primaryProvider !== "browser" && input.fallbackProvider === "browser" && !input.freeOnly && !input.aborted;
}

export type SelectedSpeechCredential = { ok: true; provider: "xai" | "openai"; key: string } | { ok: false; error: string };
