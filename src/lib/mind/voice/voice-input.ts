/** Shared runtime validators for voice server fns (H11). No network. */

export const MAX_AUDIO_BASE64_CHARS = 5_400_000; // ~4 MiB decoded
export const MAX_AUDIO_DECODED_BYTES = 4_000_000;
export const MIN_AUDIO_DECODED_BYTES = 32;
export const SPEAK_TEXT_HARD_MAX = 8_000; // reject before trim
export const SPEAK_TEXT_SEND_MAX = 500;
export const MAX_FILENAME_CHARS = 64;
export const MAX_RAW_FILENAME_CHARS = 1_024;
export const MAX_AUDIO_MIME_CHARS = 256;

const CONTROL_CHARS_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** Base types only; parameters (e.g. codecs=) are stripped before matching. */
export const ALLOWED_AUDIO_MIME_BASES = Object.freeze([
  "audio/webm",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
] as const);

export type VoiceInputOk<T> = { ok: true } & T;
export type VoiceInputErr = { ok: false; error: string };
export type VoiceInputResult<T> = VoiceInputOk<T> | VoiceInputErr;

function freezeResult<T>(res: VoiceInputResult<T>): VoiceInputResult<T> {
  return Object.freeze(res);
}

function sliceWithoutSplitSurrogate(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  let end = max;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

export function audioMimeBase(mime: string): string {
  if (typeof mime !== "string") return "";
  const bounded = mime.length > MAX_AUDIO_MIME_CHARS ? mime.slice(0, MAX_AUDIO_MIME_CHARS) : mime;
  return bounded.replace(CONTROL_CHARS_RE, "").trim().toLowerCase().split(";", 1)[0]!.trim();
}

export function isAllowedAudioMime(mime: unknown): mime is string {
  if (typeof mime !== "string") return false;
  const base = audioMimeBase(mime);
  return Boolean(base) && (ALLOWED_AUDIO_MIME_BASES as readonly string[]).includes(base);
}

/** Strip paths/control chars; keep a short safe basename. */
export function sanitizeAudioFilename(filename: unknown, mimeFallback: string): string {
  const extFromMime = (() => {
    const base = audioMimeBase(mimeFallback);
    if (base.includes("webm")) return "webm";
    if (base.includes("ogg")) return "ogg";
    if (base.includes("mpeg") || base.includes("mp3")) return "mp3";
    if (base.includes("mp4") || base.includes("m4a")) return "m4a";
    return "wav";
  })();
  const fallback = `dictation.${extFromMime}`;
  if (typeof filename !== "string") return fallback;
  const boundedFilename =
    filename.length > MAX_RAW_FILENAME_CHARS ? filename.slice(-MAX_RAW_FILENAME_CHARS) : filename;
  const stripped = boundedFilename.replace(CONTROL_CHARS_RE, "").trim();
  if (!stripped) return fallback;
  const base = stripped.replace(/\\/g, "/").split("/").pop() || fallback;
  const cleaned = base
    .replace(/[^\w.\-]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._]+/, "")
    .replace(/\.+$/, "");
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  const extMatch = cleaned.match(/(\.[A-Za-z0-9]{1,8})$/);
  const ext = extMatch ? extMatch[1]! : `.${extFromMime}`;
  const stemRaw = extMatch ? cleaned.slice(0, -ext.length) : cleaned;
  const maxStem = Math.max(1, MAX_FILENAME_CHARS - ext.length);
  const stem = stemRaw.slice(0, maxStem).replace(/\.+$/, "");
  if (!stem) return fallback;
  return `${stem}${ext}`;
}

export function validateSpeakTextInput(text: unknown): VoiceInputResult<{ text: string }> {
  if (typeof text !== "string") {
    return freezeResult({ ok: false, error: "Nothing to read. Text must be a short string." });
  }
  if (text.length > SPEAK_TEXT_HARD_MAX) {
    return freezeResult({ ok: false, error: "Text is too long to read aloud. Nothing was played." });
  }
  const cleaned = text.replace(CONTROL_CHARS_RE, "").trim();
  const clamped = sliceWithoutSplitSurrogate(cleaned, SPEAK_TEXT_SEND_MAX).trim();
  if (!clamped) return freezeResult({ ok: false, error: "Nothing to read." });
  return freezeResult({ ok: true, text: clamped });
}

export function validateTranscribeAudioInput(input: unknown): VoiceInputResult<{
  audioBase64: string;
  mime: string;
  filename: string;
}> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return freezeResult({ ok: false, error: "No audio was recorded. Nothing was transcribed." });
  }
  let audioBase64Val: unknown;
  let mimeVal: unknown;
  let filenameVal: unknown;
  try {
    const data = input as { audioBase64?: unknown; mime?: unknown; filename?: unknown };
    audioBase64Val = data.audioBase64;
    mimeVal = data.mime;
    filenameVal = data.filename;
  } catch {
    return freezeResult({ ok: false, error: "Recorded audio could not be read." });
  }
  if (typeof audioBase64Val !== "string") {
    return freezeResult({ ok: false, error: "Recorded audio was not a string. Nothing was transcribed." });
  }
  // Cap encoded length BEFORE any trim/decode so huge payloads never hit Buffer.from.
  if (audioBase64Val.length > MAX_AUDIO_BASE64_CHARS) {
    return freezeResult({ ok: false, error: "Recorded audio was too large. Nothing was transcribed." });
  }
  const raw = audioBase64Val.trim();
  if (!raw) return freezeResult({ ok: false, error: "No audio was recorded. Nothing was transcribed." });
  if (raw.length > MAX_AUDIO_BASE64_CHARS) {
    return freezeResult({ ok: false, error: "Recorded audio was too large. Nothing was transcribed." });
  }

  let mime = "audio/webm";
  if (mimeVal !== undefined && mimeVal !== null && mimeVal !== "") {
    if (!isAllowedAudioMime(mimeVal)) {
      return freezeResult({
        ok: false,
        error: "That audio type is not supported. Use webm, wav, ogg, mpeg, or mp4. Nothing was transcribed.",
      });
    }
    mime = audioMimeBase(mimeVal);
  }

  const filename = sanitizeAudioFilename(filenameVal, mime);
  return freezeResult({ ok: true, audioBase64: raw, mime, filename });
}

export function decodeAudioBase64(audioBase64: string): VoiceInputResult<{ bytes: Buffer }> {
  if (typeof audioBase64 !== "string") {
    return freezeResult({ ok: false, error: "Recorded audio was not a string. Nothing was transcribed." });
  }
  if (audioBase64.length > MAX_AUDIO_BASE64_CHARS) {
    return freezeResult({ ok: false, error: "Recorded audio was too large. Nothing was transcribed." });
  }
  const compact = audioBase64.replace(/\s+/g, "");
  if (
    !compact ||
    compact.length % 4 === 1 ||
    (compact.includes("=") && compact.length % 4 !== 0) ||
    !STRICT_BASE64_RE.test(compact)
  ) {
    return freezeResult({ ok: false, error: "Recorded audio could not be read." });
  }
  let bytes: Buffer;
  try {
    bytes = Buffer.from(compact, "base64");
  } catch {
    return freezeResult({ ok: false, error: "Recorded audio could not be read." });
  }
  if (bytes.length < MIN_AUDIO_DECODED_BYTES || bytes.length > MAX_AUDIO_DECODED_BYTES) {
    return freezeResult({ ok: false, error: "Recorded audio was empty or too large. Nothing was transcribed." });
  }
  return freezeResult({ ok: true, bytes });
}
