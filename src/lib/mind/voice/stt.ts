/** Server-side xAI speech-to-text (POST /v1/stt). Never log the API key. */

import { clampWithoutSplitSurrogate, MAX_RAW_VOICE_TRANSCRIPT_CHARS, MAX_VOICE_TRANSCRIPT_CHARS, stripControlChars } from "./limits.ts";
import { createRequestSignal } from "./request-signal.ts";
import { audioMimeBase, isAllowedAudioMime, MAX_AUDIO_DECODED_BYTES, sanitizeAudioFilename } from "./voice-input.ts";

export const STT_URL = "https://api.x.ai/v1/stt";
export const STT_MODEL = "grok-voice-transcribe-2.0";
const DEFAULT_STT_TIMEOUT_MS = 30_000;
const MAX_STT_TIMEOUT_MS = 120_000;
export const MAX_STT_API_KEY_CHARS = 4_096;
const INVALID_HEADER_KEY_RE = /[\u0000-\u0020\u007F-\uFFFF]/;

export type SttResult =
  | { ok: true; text: string; duration: number | null }
  | { ok: false; error: string };

function safeReadProp<T>(obj: unknown, key: string): T | undefined {
  if (!obj || (typeof obj !== "object" && typeof obj !== "function")) return undefined;
  try {
    return (obj as Record<string, unknown>)[key] as T;
  } catch {
    return undefined;
  }
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return safeReadProp<boolean>(signal, "aborted") === true;
}

function freezeResult<T extends SttResult>(result: T): T {
  return Object.freeze(result);
}

function normalizeTimeoutMs(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return DEFAULT_STT_TIMEOUT_MS;
  }
  return Math.max(1, Math.min(MAX_STT_TIMEOUT_MS, Math.trunc(raw)));
}

function formatHttpStatus(status: number): string {
  return typeof status === "number" && Number.isFinite(status) && status >= 100 && status <= 599
    ? String(Math.floor(status))
    : "an unexpected status";
}

function safeCancelBody(response: Response | null | undefined): void {
  try {
    const body = safeReadProp<ReadableStream<Uint8Array> | null>(response, "body");
    const cancel = safeReadProp<() => unknown>(body, "cancel");
    if (typeof cancel === "function") {
      void Promise.resolve(cancel.call(body)).catch(() => undefined);
    }
  } catch {
    /* ignore */
  }
}

export async function transcribeWavBytes(input: {
  bytes: Uint8Array;
  apiKey: string;
  filename?: string;
  mime?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<SttResult> {
  if (!input || typeof input !== "object") {
    return freezeResult({ ok: false, error: "No audio was recorded. Nothing was transcribed." });
  }
  const signal = safeReadProp<AbortSignal>(input, "signal");
  if (isSignalAborted(signal)) {
    return freezeResult({ ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." });
  }
  const rawApiKey = safeReadProp<unknown>(input, "apiKey");
  const apiKey =
    typeof rawApiKey === "string" && rawApiKey.length <= MAX_STT_API_KEY_CHARS ? rawApiKey.trim() : "";
  if (!apiKey || INVALID_HEADER_KEY_RE.test(apiKey)) {
    return freezeResult({ ok: false, error: "No speech key is configured. Nothing was transcribed." });
  }
  const bytes = safeReadProp<unknown>(input, "bytes");
  const byteLength = bytes instanceof Uint8Array ? safeReadProp<number>(bytes, "byteLength") : undefined;
  if (!(bytes instanceof Uint8Array) || typeof byteLength !== "number" || byteLength === 0) {
    return freezeResult({ ok: false, error: "No audio was recorded. Nothing was transcribed." });
  }
  if (byteLength > MAX_AUDIO_DECODED_BYTES) {
    return freezeResult({ ok: false, error: "Recorded audio was too large. Nothing was transcribed." });
  }
  const customFetch = safeReadProp<typeof fetch>(input, "fetchImpl");
  const fetchImpl = customFetch ?? (typeof fetch === "function" ? fetch : undefined);
  if (typeof fetchImpl !== "function") {
    return freezeResult({ ok: false, error: "Speech-to-text is unavailable in this environment. Nothing was transcribed." });
  }
  let form: FormData;
  try {
    form = new FormData();
    const rawMimeVal = safeReadProp<unknown>(input, "mime");
    const rawMime = typeof rawMimeVal === "string" && rawMimeVal ? rawMimeVal : "audio/wav";
    const mime = isAllowedAudioMime(rawMime) ? audioMimeBase(rawMime) : "audio/wav";
    const filename = sanitizeAudioFilename(safeReadProp<string>(input, "filename"), mime);
    // Uint8Array → ArrayBuffer copy so BlobPart typing is happy across runtimes.
    const copy = new Uint8Array(bytes);
    form.append("file", new Blob([copy], { type: mime }), filename);
    form.append("model", STT_MODEL);
  } catch {
    return freezeResult({ ok: false, error: "Recorded audio could not be prepared. Nothing was transcribed." });
  }
  const reqSignal = createRequestSignal(normalizeTimeoutMs(safeReadProp<number>(input, "timeoutMs")), signal);
  try {
    let response: Response;
    try {
      response = await fetchImpl(STT_URL, {
        method: "POST",
        signal: reqSignal.signal,
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
      });
    } catch {
      if (isSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." });
      }
      return freezeResult({ ok: false, error: "Speech-to-text did not answer in time. Nothing was transcribed." });
    }
    if (!response || typeof response !== "object") {
      if (isSignalAborted(signal)) {
        return freezeResult({ ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." });
      }
      return freezeResult({ ok: false, error: "Speech-to-text returned a response that could not be read." });
    }
    if (isSignalAborted(signal)) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." });
    }
    let responseOk: unknown;
    let responseStatus: unknown;
    try {
      responseOk = response.ok;
      responseStatus = response.status;
    } catch {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: "Speech-to-text returned a response that could not be read." });
    }
    if (responseOk !== true) {
      safeCancelBody(response);
      return freezeResult({ ok: false, error: `Speech-to-text returned ${formatHttpStatus(responseStatus as number)}. Nothing was transcribed.` });
    }
    let payload: unknown;
    try {
      const jsonFn = response.json;
      if (typeof jsonFn !== "function") {
        safeCancelBody(response);
        return freezeResult({ ok: false, error: "Speech-to-text returned a response that could not be read." });
      }
      payload = await jsonFn.call(response);
    } catch {
      if (isSignalAborted(signal)) {
        safeCancelBody(response);
        return freezeResult({ ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." });
      }
      return freezeResult({ ok: false, error: "Speech-to-text returned a response that could not be read." });
    }
    if (isSignalAborted(signal)) {
      return freezeResult({ ok: false, error: "Speech-to-text was canceled. Nothing was transcribed." });
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return freezeResult({ ok: false, error: "Speech-to-text returned a response that could not be read." });
    }
    const rawText = safeReadProp<unknown>(payload, "text");
    const boundedRawText =
      typeof rawText === "string" ? clampWithoutSplitSurrogate(rawText, MAX_RAW_VOICE_TRANSCRIPT_CHARS) : "";
    const cleanedText = boundedRawText ? stripControlChars(boundedRawText).trim() : "";
    const text = cleanedText ? clampWithoutSplitSurrogate(cleanedText, MAX_VOICE_TRANSCRIPT_CHARS) : "";
    if (!text) return freezeResult({ ok: false, error: "No words were recognized. Nothing was inserted." });
    const rawDuration = safeReadProp<unknown>(payload, "duration");
    const duration =
      typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration >= 0
        ? rawDuration
        : null;
    return freezeResult({ ok: true, text, duration });
  } finally {
    reqSignal.cleanup();
  }
}
