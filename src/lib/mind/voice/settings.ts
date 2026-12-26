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

export const MAX_SETTINGS_JSON_CHARS = 16_384;
export const MAX_DEVICE_FIELD_CHARS = 256;
export const MAX_RAW_DEVICE_FIELD_CHARS = 4_096;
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

function safeReadProp(obj: Record<string, unknown>, key: string): unknown {
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

function sliceWithoutSplitSurrogate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

function sanitizeDeviceField(raw: unknown, fallback: string, allowEmpty: boolean): string {
  if (typeof raw !== "string") return fallback;
  const bounded = sliceWithoutSplitSurrogate(raw, MAX_RAW_DEVICE_FIELD_CHARS);
  const stripped = bounded.replace(CONTROL_AND_BIDI_RE, "").trim();
  const cleaned =
    stripped.length > MAX_DEVICE_FIELD_CHARS
      ? sliceWithoutSplitSurrogate(stripped, MAX_DEVICE_FIELD_CHARS).trimEnd()
      : stripped;
  if (cleaned.length === 0 && !allowEmpty) return fallback;
  return cleaned;
}

export function normalizeVoiceSettings(input: unknown): Readonly<VoiceSettings> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return Object.freeze({ ...DEFAULT_VOICE_SETTINGS });
  }
  const obj = input as Record<string, unknown>;
  const rawPersonality = safeReadProp(obj, "personality");
  const rawActivation = safeReadProp(obj, "activation");
  const rawSpeed = safeReadProp(obj, "speed");
  const rawAudioSource = safeReadProp(obj, "audioSource");
  const rawMicrophoneId = safeReadProp(obj, "microphoneId");
  const rawOpenInVoiceMode = safeReadProp(obj, "openInVoiceMode");
  const rawVoiceId = safeReadProp(obj, "voiceId");

  return Object.freeze({
    personality:
      typeof rawPersonality === "string" && VALID_PERSONALITIES.has(rawPersonality as VoicePersonality)
        ? (rawPersonality as VoicePersonality)
        : DEFAULT_VOICE_SETTINGS.personality,
    activation:
      typeof rawActivation === "string" && VALID_ACTIVATIONS.has(rawActivation as VoiceActivation)
        ? (rawActivation as VoiceActivation)
        : DEFAULT_VOICE_SETTINGS.activation,
    speed:
      typeof rawSpeed === "string" && VALID_SPEEDS.has(rawSpeed as VoiceSpeed)
        ? (rawSpeed as VoiceSpeed)
        : DEFAULT_VOICE_SETTINGS.speed,
    audioSource: sanitizeDeviceField(rawAudioSource, DEFAULT_VOICE_SETTINGS.audioSource, false),
    microphoneId: sanitizeDeviceField(rawMicrophoneId, DEFAULT_VOICE_SETTINGS.microphoneId, true),
    openInVoiceMode:
      typeof rawOpenInVoiceMode === "boolean" ? rawOpenInVoiceMode : DEFAULT_VOICE_SETTINGS.openInVoiceMode,
    voiceId:
      typeof rawVoiceId === "string" && VALID_VOICE_IDS.has(rawVoiceId as VoiceSettings["voiceId"])
        ? (rawVoiceId as VoiceSettings["voiceId"])
        : DEFAULT_VOICE_SETTINGS.voiceId,
  });
}

export function loadVoiceSettings(storage: Pick<Storage, "getItem"> | null | undefined): Readonly<VoiceSettings> {
  try {
    if (!storage || typeof storage !== "object") return Object.freeze({ ...DEFAULT_VOICE_SETTINGS });
    const getItem = storage.getItem;
    if (typeof getItem !== "function") return Object.freeze({ ...DEFAULT_VOICE_SETTINGS });
    const raw = getItem.call(storage, VOICE_SETTINGS_KEY);
    if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SETTINGS_JSON_CHARS) {
      return Object.freeze({ ...DEFAULT_VOICE_SETTINGS });
    }
    const parsed: unknown = JSON.parse(raw);
    return normalizeVoiceSettings(parsed);
  } catch {
    return Object.freeze({ ...DEFAULT_VOICE_SETTINGS });
  }
}

export function saveVoiceSettings(storage: Pick<Storage, "setItem"> | null | undefined, next: VoiceSettings): void {
  try {
    if (!storage || typeof storage !== "object") return;
    const setItem = storage.setItem;
    if (typeof setItem !== "function") return;
    setItem.call(storage, VOICE_SETTINGS_KEY, JSON.stringify(normalizeVoiceSettings(next)));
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
