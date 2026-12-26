/** Dev-only voice test audio helpers (URL ?voiceTestAudio=…). Never used in production builds. */

import { createRequestSignal } from "./request-signal.ts";

export type VoiceTestAudioKind = "hello" | "tone" | "path";

const MAX_TONE_SECONDS = 60;
const MAX_SAMPLE_RATE = 384000;
const MAX_WAV_CHANNELS = 16;
const MAX_WAV_CHUNKS = 1024;
const MAX_RESAMPLED_SAMPLES = MAX_SAMPLE_RATE * MAX_TONE_SECONDS;
const MAX_TEST_AUDIO_BYTES = 16 * 1024 * 1024;
export const MAX_TEST_AUDIO_SEARCH_CHARS = 8_192;
export const MAX_TEST_AUDIO_PARAM_CHARS = 2_048;
const URL_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;
const URL_CONTROL_GLOBAL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;

function safeReadProp<T>(obj: unknown, key: string): T | undefined {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function safeCancelBody(response: Response | null | undefined): void {
  try {
    const body = safeReadProp<ReadableStream<Uint8Array> | null>(response, "body");
    const cancel = safeReadProp<(() => unknown) | undefined>(body, "cancel");
    if (typeof cancel === "function") {
      void Promise.resolve(cancel.call(body)).catch(() => undefined);
    }
  } catch {
    /* ignore */
  }
}

export function readVoiceTestAudioParam(
  search: string | null | undefined,
  isDev: boolean,
): string | null {
  if (isDev !== true) return null;
  if (typeof search !== "string" || !search || search.length > MAX_TEST_AUDIO_SEARCH_CHARS) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const raw = params.get("voiceTestAudio");
  if (!raw || raw.length > MAX_TEST_AUDIO_PARAM_CHARS) return null;
  return raw.trim() || null;
}

export function resolveVoiceTestAudioUrl(raw: string): string {
  if (typeof raw !== "string" || raw.length > MAX_TEST_AUDIO_PARAM_CHARS) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed === "hello") return "/voice-test/hello.wav";
  if (trimmed === "question") return "/voice-test/question.wav";
  if (trimmed === "tone") return "tone:440";
  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("data:") ||
    trimmed.startsWith("//") ||
    trimmed.includes("..") ||
    lower.includes("%2e%2e") ||
    trimmed.includes("\\") ||
    URL_CONTROL_RE.test(trimmed)
  ) {
    return "";
  }
  if (trimmed.startsWith("/") || lower.startsWith("http://") || lower.startsWith("https://")) {
    return trimmed;
  }
  if (URI_SCHEME_RE.test(trimmed)) {
    return "";
  }
  return `/voice-test/${trimmed.replace(/^\.?\/?/, "")}`;
}

/** Decode a WAV ArrayBuffer into mono Float32 PCM + sample rate. */
export function decodeWavPcm(buffer: ArrayBuffer): { samples: Float32Array; sampleRate: number } {
  if (!(buffer instanceof ArrayBuffer)) throw new Error("Invalid WAV buffer");
  const view = new DataView(buffer);
  if (view.byteLength < 44) throw new Error("WAV too short");
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (riff !== "RIFF") throw new Error("Not a RIFF WAV");
  const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
  if (wave !== "WAVE") throw new Error("Not a RIFF WAV");
  let offset = 12;
  let chunksScanned = 0;
  let hasFmt = false;
  let audioFormat = 1;
  let sampleRate = 24000;
  let channels = 1;
  let bits = 16;
  let dataOffset = -1;
  let dataBytes = 0;
  while (offset + 8 <= view.byteLength && chunksScanned < MAX_WAV_CHUNKS) {
    chunksScanned += 1;
    const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
    const size = view.getUint32(offset + 4, true);
    offset += 8;
    if (id === "fmt ") {
      if (size < 16 || offset + 16 > view.byteLength) {
        throw new Error("Truncated WAV fmt chunk");
      }
      hasFmt = true;
      audioFormat = view.getUint16(offset, true);
      channels = view.getUint16(offset + 2, true);
      sampleRate = view.getUint32(offset + 4, true);
      bits = view.getUint16(offset + 14, true);
    } else if (id === "data") {
      dataOffset = offset;
      // Some TTS WAVs advertise an absurd data size (e.g. 0x7fffffff). Clamp to file.
      const remaining = view.byteLength - dataOffset;
      dataBytes = Math.min(size > 0 ? size : remaining, remaining);
      break;
    }
    const advance = size + (size % 2);
    if (!Number.isFinite(advance) || advance < 0 || offset + advance > view.byteLength) {
      break;
    }
    offset += advance;
  }
  if (!hasFmt) throw new Error("WAV missing fmt chunk");
  if (audioFormat !== 1) throw new Error(`Unsupported WAV audio format ${audioFormat}`);
  if (dataOffset < 0) throw new Error("WAV missing data chunk");
  if (sampleRate <= 0 || sampleRate > MAX_SAMPLE_RATE) throw new Error("Invalid WAV sample rate");
  const bytesPerFrame = (bits / 8) * channels;
  if (channels <= 0 || channels > MAX_WAV_CHANNELS || bytesPerFrame <= 0) throw new Error("Invalid WAV format");
  const frameCount = Math.floor(dataBytes / bytesPerFrame);
  const maxFrames = Math.floor((view.byteLength - dataOffset) / bytesPerFrame);
  const n = Math.min(frameCount, maxFrames);
  if (n > MAX_RESAMPLED_SAMPLES) throw new Error("WAV too long");
  const samples = new Float32Array(n);
  if (bits === 16) {
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) {
        sum += view.getInt16(dataOffset + (i * channels + c) * 2, true) / 32768;
      }
      samples[i] = sum / channels;
    }
  } else {
    throw new Error(`Unsupported WAV bit depth ${bits}`);
  }
  return Object.freeze({ samples, sampleRate });
}

/** Synthesize a short mono tone (Float32). */
export function synthesizeTone(sampleRate = 24000, seconds = 1.2, hz = 440): Float32Array {
  const safeRate =
    Number.isFinite(sampleRate) && sampleRate > 0
      ? Math.min(MAX_SAMPLE_RATE, Math.round(sampleRate))
      : 24000;
  if (!Number.isFinite(seconds) || seconds <= 0) return new Float32Array(0);
  const safeSeconds = Math.min(MAX_TONE_SECONDS, seconds);
  const safeHz = Number.isFinite(hz) && hz >= 0 ? hz : 440;
  const n = Math.floor(safeRate * safeSeconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / safeRate;
    const env = Math.min(1, t * 8) * Math.min(1, (safeSeconds - t) * 8);
    out[i] = Math.sin(2 * Math.PI * safeHz * t) * 0.35 * env;
  }
  return out;
}

export function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (!(input instanceof Float32Array) || input.length === 0) return new Float32Array(0);
  if (!Number.isFinite(fromRate) || !Number.isFinite(toRate) || fromRate <= 0 || toRate <= 0) {
    return new Float32Array(0);
  }
  if (fromRate === toRate) {
    if (input.length > MAX_RESAMPLED_SAMPLES) return new Float32Array(0);
    let hasNonFinite = false;
    for (let i = 0; i < input.length; i++) {
      if (!Number.isFinite(input[i])) {
        hasNonFinite = true;
        break;
      }
    }
    if (!hasNonFinite) return input;
    const clean = new Float32Array(input.length);
    for (let i = 0; i < input.length; i++) {
      clean[i] = Number.isFinite(input[i]) ? input[i]! : 0;
    }
    return clean;
  }
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  if (!Number.isFinite(outLen) || outLen <= 0 || outLen > MAX_RESAMPLED_SAMPLES) return new Float32Array(0);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const src = i * ratio;
    const i0 = Math.floor(src);
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = src - i0;
    const s0 = Number.isFinite(input[i0]) ? input[i0]! : 0;
    const s1 = Number.isFinite(input[i1]) ? input[i1]! : 0;
    out[i] = s0 * (1 - frac) + s1 * frac;
  }
  return out;
}

/**
 * Dev dictation shortcut: map ?voiceTestAudio= kind to an insertable transcript
 * when the MediaRecorder path would only capture silence (fake mic / no device).
 */
/** Honest named-clip transcripts shared by dictation + realtime testAudio. */
export function expectedTranscriptForTestAudio(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_TEST_AUDIO_PARAM_CHARS) return null;
  const key = raw.replace(URL_CONTROL_GLOBAL_RE, "").trim().toLowerCase();
  if (!key) return null;
  if (key === "hello") return "hello";
  if (key === "question") return "What time is it?";
  if (key === "tone") return "tone";
  const normalized = key.replace(/\\/g, "/");
  const base = normalized.split("/").pop() || normalized;
  const stem = base.replace(/\.wav$/i, "").trim();
  return stem || null;
}

/** @deprecated alias — use expectedTranscriptForTestAudio */
export function dictationTranscriptForTestAudio(raw: string | null | undefined): string | null {
  return expectedTranscriptForTestAudio(raw);
}

/** Fetch bundled test WAV as a Blob for STT when available; null if tone: or fetch fails. */
export async function fetchVoiceTestAudioBlob(
  raw: string,
  fetchImpl: typeof fetch = fetch,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<{ blob: Blob; mime: string } | null> {
  if (typeof raw !== "string" || raw.length > MAX_TEST_AUDIO_PARAM_CHARS || !raw.trim() || typeof fetchImpl !== "function") return null;
  let parentSignal: AbortSignal | undefined;
  let rawTimeout: unknown;
  try {
    parentSignal = options?.signal;
    if (safeReadProp<boolean>(parentSignal, "aborted") === true) return null;
    rawTimeout = options?.timeoutMs;
  } catch {
    return null;
  }
  const url = resolveVoiceTestAudioUrl(raw);
  if (!url || url.startsWith("tone:")) return null;
  const timeoutMs =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? rawTimeout
      : 10_000;
  const req = createRequestSignal(timeoutMs, parentSignal);
  try {
    const res = await fetchImpl(url, { signal: req.signal });
    if (req.signal.aborted) {
      safeCancelBody(res);
      return null;
    }
    const resOk = res && typeof res === "object" && safeReadProp<boolean>(res, "ok") === true;
    if (!resOk) {
      safeCancelBody(res);
      return null;
    }
    const arrayBufferFn = safeReadProp<(() => Promise<ArrayBuffer>) | undefined>(res, "arrayBuffer");
    if (typeof arrayBufferFn !== "function") {
      safeCancelBody(res);
      return null;
    }
    const buf = await arrayBufferFn.call(res);
    if (req.signal.aborted) {
      safeCancelBody(res);
      return null;
    }
    if (!(buf instanceof ArrayBuffer) || buf.byteLength < 64 || buf.byteLength > MAX_TEST_AUDIO_BYTES) {
      return null;
    }
    return Object.freeze({ blob: new Blob([buf], { type: "audio/wav" }), mime: "audio/wav" });
  } catch {
    return null;
  } finally {
    req.cleanup();
  }
}
