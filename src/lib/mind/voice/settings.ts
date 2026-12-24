export type VoicePersonality = "new" | "adrian" | "assistant" | "therapist";
export type VoiceActivation = "default" | "isolation" | "push_to_talk";
export type VoiceSpeed = "slow" | "normal" | "fast";

export type VoiceSettings = {
  personality: VoicePersonality;
  activation: VoiceActivation;
  speed: VoiceSpeed;
  audioSource: string;
  microphoneId: string;
  openInVoiceMode: boolean;
  /** Documented xAI voice id when provider path is available. */
  voiceId: "eve" | "ara" | "default";
};

export const VOICE_SETTINGS_KEY = "amcos.voice.settings.v1";

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  personality: "adrian",
  activation: "default",
  speed: "normal",
  audioSource: "default",
  microphoneId: "",
  openInVoiceMode: false,
  voiceId: "eve",
};

const VALID_PERSONALITIES = new Set<VoicePersonality>(["new", "adrian", "assistant", "therapist"]);
const VALID_ACTIVATIONS = new Set<VoiceActivation>(["default", "isolation", "push_to_talk"]);
const VALID_SPEEDS = new Set<VoiceSpeed>(["slow", "normal", "fast"]);
const VALID_VOICE_IDS = new Set<VoiceSettings["voiceId"]>(["eve", "ara", "default"]);

export function loadVoiceSettings(storage: Pick<Storage, "getItem"> | null | undefined): VoiceSettings {
  try {
    const raw = storage?.getItem(VOICE_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_VOICE_SETTINGS };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ...DEFAULT_VOICE_SETTINGS };
    }
    const obj = parsed as Record<string, unknown>;
    return {
      personality:
        typeof obj.personality === "string" && VALID_PERSONALITIES.has(obj.personality as VoicePersonality)
          ? (obj.personality as VoicePersonality)
          : DEFAULT_VOICE_SETTINGS.personality,
      activation:
        typeof obj.activation === "string" && VALID_ACTIVATIONS.has(obj.activation as VoiceActivation)
          ? (obj.activation as VoiceActivation)
          : DEFAULT_VOICE_SETTINGS.activation,
      speed:
        typeof obj.speed === "string" && VALID_SPEEDS.has(obj.speed as VoiceSpeed)
          ? (obj.speed as VoiceSpeed)
          : DEFAULT_VOICE_SETTINGS.speed,
      audioSource: typeof obj.audioSource === "string" ? obj.audioSource : DEFAULT_VOICE_SETTINGS.audioSource,
      microphoneId: typeof obj.microphoneId === "string" ? obj.microphoneId : DEFAULT_VOICE_SETTINGS.microphoneId,
      openInVoiceMode:
        typeof obj.openInVoiceMode === "boolean" ? obj.openInVoiceMode : DEFAULT_VOICE_SETTINGS.openInVoiceMode,
      voiceId:
        typeof obj.voiceId === "string" && VALID_VOICE_IDS.has(obj.voiceId as VoiceSettings["voiceId"])
          ? (obj.voiceId as VoiceSettings["voiceId"])
          : DEFAULT_VOICE_SETTINGS.voiceId,
    };
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

export function saveVoiceSettings(storage: Pick<Storage, "setItem"> | null | undefined, next: VoiceSettings): void {
  try {
    storage?.setItem(VOICE_SETTINGS_KEY, JSON.stringify(next));
  } catch {
    /* private mode may refuse */
  }
}

export function personalityPrompt(personality: VoicePersonality): string {
  if (personality === "new") return "You are a fresh assistant with no assumed history.";
  if (personality === "adrian") return "You are Adrian's Mind. Speak as Adrian's personal command assistant.";
  if (personality === "assistant") return "You are a concise helpful assistant.";
  return "You are a calm, supportive therapist-style listener. You do not diagnose.";
}

/** Fields stored for later live-voice wiring. Not consumed by browser speech. */
export const VOICE_SETTINGS_UNUSED_UNTIL_LIVE = [
  "personality",
  "activation",
  "speed",
  "openInVoiceMode",
  "voiceId",
  "audioSource",
] as const;

export function unusedUntilLiveNotice(): string {
  return "Saved; not used until live voice is connected.";
}

export function liveVoiceMissingNotice(hasServerKey: boolean): string {
  if (!hasServerKey) {
    return "No XAI_API_KEY is configured on the server. Live voice was not started. Nothing was invented.";
  }
  return "No live voice session is available. Live voice was not started.";
}
