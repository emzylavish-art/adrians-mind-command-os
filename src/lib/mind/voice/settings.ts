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

const MAX_SETTINGS_JSON_CHARS = 16_384;
const MAX_DEVICE_FIELD_CHARS = 256;
const CONTROL_AND_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

export const DEFAULT_VOICE_SETTINGS: Readonly<VoiceSettings> = Object.freeze({
  personality: "adrian",
  activation: "default",
  speed: "normal",
  audioSource: "default",
  microphoneId: "",
  openInVoiceMode: false,
  voiceId: "eve",
});

const VALID_PERSONALITIES = new Set<VoicePersonality>(["new", "adrian", "assistant", "therapist"]);
const VALID_ACTIVATIONS = new Set<VoiceActivation>(["default", "isolation", "push_to_talk"]);
const VALID_SPEEDS = new Set<VoiceSpeed>(["slow", "normal", "fast"]);
const VALID_VOICE_IDS = new Set<VoiceSettings["voiceId"]>(["eve", "ara", "default"]);

function sanitizeDeviceField(raw: unknown, fallback: string, allowEmpty: boolean): string {
  if (typeof raw !== "string") return fallback;
  const stripped = raw.replace(CONTROL_AND_BIDI_RE, "").trim();
  let cleaned = stripped;
  if (cleaned.length > MAX_DEVICE_FIELD_CHARS) {
    let end = MAX_DEVICE_FIELD_CHARS;
    const lastCode = cleaned.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
    cleaned = cleaned.slice(0, end).trimEnd();
  }
  if (cleaned.length === 0 && !allowEmpty) return fallback;
  return cleaned;
}

export function normalizeVoiceSettings(input: unknown): VoiceSettings {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
  const obj = input as Record<string, unknown>;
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
    audioSource: sanitizeDeviceField(obj.audioSource, DEFAULT_VOICE_SETTINGS.audioSource, false),
    microphoneId: sanitizeDeviceField(obj.microphoneId, DEFAULT_VOICE_SETTINGS.microphoneId, true),
    openInVoiceMode:
      typeof obj.openInVoiceMode === "boolean" ? obj.openInVoiceMode : DEFAULT_VOICE_SETTINGS.openInVoiceMode,
    voiceId:
      typeof obj.voiceId === "string" && VALID_VOICE_IDS.has(obj.voiceId as VoiceSettings["voiceId"])
        ? (obj.voiceId as VoiceSettings["voiceId"])
        : DEFAULT_VOICE_SETTINGS.voiceId,
  };
}

export function loadVoiceSettings(storage: Pick<Storage, "getItem"> | null | undefined): VoiceSettings {
  try {
    if (!storage || typeof storage.getItem !== "function") return { ...DEFAULT_VOICE_SETTINGS };
    const raw = storage.getItem(VOICE_SETTINGS_KEY);
    if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SETTINGS_JSON_CHARS) {
      return { ...DEFAULT_VOICE_SETTINGS };
    }
    const parsed: unknown = JSON.parse(raw);
    return normalizeVoiceSettings(parsed);
  } catch {
    return { ...DEFAULT_VOICE_SETTINGS };
  }
}

export function saveVoiceSettings(storage: Pick<Storage, "setItem"> | null | undefined, next: VoiceSettings): void {
  try {
    if (!storage || typeof storage.setItem !== "function") return;
    storage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(normalizeVoiceSettings(next)));
  } catch {
    /* private mode may refuse */
  }
}

export function personalityPrompt(personality: VoicePersonality): string {
  if (personality === "new") return "You are a fresh assistant with no assumed history.";
  if (personality === "assistant") return "You are a concise helpful assistant.";
  if (personality === "therapist") return "You are a calm, supportive therapist-style listener. You do not diagnose.";
  return "You are Adrian's Mind. Speak as Adrian's personal command assistant.";
}

/** Fields stored for later live-voice wiring. Not consumed by browser speech. */
export const VOICE_SETTINGS_UNUSED_UNTIL_LIVE = Object.freeze([
  "personality",
  "activation",
  "speed",
  "openInVoiceMode",
  "voiceId",
  "audioSource",
] as const);

export function unusedUntilLiveNotice(): string {
  return "Saved; not used until live voice is connected.";
}

export function liveVoiceMissingNotice(hasServerKey: boolean): string {
  if (hasServerKey !== true) {
    return "No XAI_API_KEY is configured on the server. Live voice was not started. Nothing was invented.";
  }
  return "No live voice session is available. Live voice was not started.";
}
